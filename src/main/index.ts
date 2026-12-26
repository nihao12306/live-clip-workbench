import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  Notification,
  net,
  powerMonitor,
  protocol,
  shell,
  session,
} from "electron";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { parse } from "csv-parse/sync";
import type {
  AccountProfile,
  AppSettings,
  BatchTaskRow,
  Candidate,
  ClipTask,
  CreateTaskInput,
  FeedbackRecord,
  ModelConnectionInput,
  PerformanceRecord,
  RejectionReason,
  UpdateInfo,
  UpdateInstallRequest,
} from "../shared/types";
import { DatabaseService } from "./database";
import {
  candidatePolicyTexts,
  findPolicyMatches,
  policyMatchMessage,
} from "./content-policy";
import { ExportService } from "./exporter";
import { MediaService, resolveBundledFfmpeg } from "./media";
import { DeepSeekModelAdapter } from "./model-adapter";
import { SettingsService } from "./settings";
import { SourceAdapterRegistry, TingwuSourceAdapter, providerFromUrl } from "./source-adapters";
import { buildTextJobNotification, TextWorkbench } from "./text-workbench";
import { TextSources } from "./text-sources";
import { createSourceFetch } from "./source-http";
import { originalTextSource } from "../shared/text-selection";
import type { TextAnalysisRange, TextJobInput } from "../shared/text-selection";
import { TextFeishuExporter } from "./text-feishu-export";
import {
  DEFAULT_FEISHU_BITABLE_CONFIG,
  FEISHU_BITABLE_TARGETS_SETTING_KEY,
  resolveFeishuBitableTargetUrl,
  syncExportToFeishuBitables,
  type ResolvedBitableConfig,
} from "./text-feishu-bitable";
import { repairCandidateOpening, TaskProcessor } from "./task-processor";
import { buildTopicContext } from "./topic-context";
import { parseTranscriptFile } from "./transcript";
import { SampleLearningService } from "./sample-learning";
import { ensureCandidateWordTimings } from "./word-alignment";
import { prepareCandidateSubtitleSync } from "../shared/subtitle-sync";
import { assessSelectionPrinciples, assertSelectionPrinciples } from "./selection-principles";
import { assessContentDensity, assertContentDensity } from "./content-density";
import {
  checkGithubUpdate,
  downloadGithubUpdate,
  GITHUB_RELEASES_PAGE_URL,
} from "./github-update";
import { migrateLegacyUserDataIfNeeded } from "./user-data-migration";
import {
  FeishuDriveService,
  isFeishuDocUrl,
} from "./feishu-drive";
import { FeishuReplayWatcher } from "./feishu-replay-watcher";
import { PublisherService } from "./publisher-service";
import { AutoProductionService } from "./auto-production";
import { JianyingReviewService } from "./jianying-review-service";
import { LocalMediaServer } from "./local-media-server";
import { ShareStorageService } from "./share-storage";
import type {
  AutoProductionRequest,
  DueSlotActionRequest,
  PublisherPlatform,
  ReserveSlotsRequest,
  StartPublishRequest,
} from "../shared/publisher";
import type {
  JianyingReviewPatchV1,
  PollJianyingTaskInput,
  TeacherBeautyProfile,
} from "../shared/jianying-review";
import { TeacherRulesService } from "./teacher-rules-service";
import type {
  TeacherRuleProposalChange,
  TeacherRuleSnapshot,
} from "../shared/teacher-rules";

if (process.platform === "win32") {
  app.setAppUserModelId("cn.liveclip.workbench");
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: "local-media",
    privileges: {
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
    },
  },
]);

let mainWindow: BrowserWindow | undefined;
let quitting = false;
app.on("before-quit", () => { quitting = true; });
let database: DatabaseService;
let settings: SettingsService;
let sources: SourceAdapterRegistry;
let processor: TaskProcessor;
let exporter: ExportService;
let model: DeepSeekModelAdapter;
let sampleLearning: SampleLearningService;
let feishu: FeishuDriveService;
let textWorkbench: TextWorkbench;
let textFeishuExporter: TextFeishuExporter;
let teacherRulesService: TeacherRulesService;
let feishuReplayWatcher: FeishuReplayWatcher;
let publisherService: PublisherService;
let autoProductionService: AutoProductionService;
let jianyingReviewService: JianyingReviewService;
let localMediaServer: LocalMediaServer;
let shareStorage: ShareStorageService;

function mediaUrlToPath(url: string): string {
  // Support query-based `local-media://file?path=<encodedPath>` (Review Studio)
  // as well as legacy `local-media://<path>?rev=...`.
  try {
    const parsed = new URL(url);
    const queryPath = parsed.searchParams.get("path");
    if (queryPath) return queryPath;
  } catch {
    // Fall through to legacy path parsing.
  }
  const resourceUrl = url.replace(/[?#].*$/u, "");
  let raw = decodeURI(resourceUrl.replace(/^local-media:\/\//, ""));
  raw = raw.replace(/^([A-Za-z])\//, "$1:/");
  return raw;
}

function mediaContentType(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  return (
    {
      ".mp4": "video/mp4",
      ".m4v": "video/mp4",
      ".mov": "video/quicktime",
      ".mkv": "video/x-matroska",
      ".webm": "video/webm",
      ".mp3": "audio/mpeg",
      ".wav": "audio/wav",
      ".m4a": "audio/mp4",
    }[extension] ?? "application/octet-stream"
  );
}

function localMediaResponse(request: Request): Response {
  try {
    const filePath = mediaUrlToPath(request.url);
    const stat = fsSync.statSync(filePath);
    const totalSize = stat.size;
    const baseHeaders = {
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store, max-age=0",
      "Content-Type": mediaContentType(filePath),
      "Last-Modified": stat.mtime.toUTCString(),
    };
    if (request.method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: { ...baseHeaders, "Content-Length": String(totalSize) },
      });
    }

    const rangeHeader = request.headers.get("range");
    let start = 0;
    let end = Math.max(0, totalSize - 1);
    let status = 200;
    if (rangeHeader) {
      const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
      if (match) {
        if (match[1]) start = Number(match[1]);
        if (match[2]) end = Number(match[2]);
        if (!match[1] && match[2]) {
          const suffixLength = Number(match[2]);
          start = Math.max(0, totalSize - suffixLength);
        }
        end = Math.min(end, totalSize - 1);
        if (start >= totalSize || start > end) {
          return new Response(null, {
            status: 416,
            headers: {
              ...baseHeaders,
              "Content-Range": `bytes */${totalSize}`,
            },
          });
        }
        status = 206;
      }
    }
    const contentLength = end - start + 1;
    const stream = Readable.toWeb(
      fsSync.createReadStream(filePath, { start, end }),
    ) as unknown as ReadableStream<Uint8Array>;
    return new Response(stream, {
      status,
      headers: {
        ...baseHeaders,
        "Content-Length": String(contentLength),
        ...(status === 206
          ? { "Content-Range": `bytes ${start}-${end}/${totalSize}` }
          : {}),
      },
    });
  } catch {
    return new Response("媒体文件不存在", { status: 404 });
  }
}

function createWindow(): void {
  const smokeTest = process.argv.includes("--smoke-test");
  if (process.platform === "win32") {
    Menu.setApplicationMenu(null);
  }
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 960,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: "#eef2f7",
    show: !smokeTest,
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 16, y: 18 },
        }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  if (process.platform === "darwin") {
    mainWindow.on("close", event => {
      if (quitting || smokeTest) return;
      event.preventDefault();
      mainWindow?.hide();
    });
  }
  if (process.env.VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, "../../dist/index.html"));
  }
  if (smokeTest) {
    mainWindow.webContents.once("did-finish-load", () => {
      setTimeout(async () => {
        const screenshotArg = process.argv.find((value) =>
          value.startsWith("--screenshot="),
        );
        if (screenshotArg && mainWindow) {
          const image = await mainWindow.webContents.capturePage();
          fsSync.writeFileSync(
            screenshotArg.slice("--screenshot=".length),
            image.toPNG(),
          );
        }
        console.log("SMOKE_TEST_READY");
        app.quit();
      }, 650);
    });
  }
}

function ensureWindowsDesktopShortcut(): void {
  if (!app.isPackaged || process.platform !== "win32") return;
  try {
    const shortcutPath = path.join(
      app.getPath("desktop"),
      "直播切片工作台.lnk",
    );
    shell.writeShortcutLink(shortcutPath, "replace", {
      target: process.execPath,
      cwd: path.dirname(process.execPath),
      description: "直播回放智能切片工作台",
      icon: process.execPath,
      iconIndex: 0,
      appUserModelId: "cn.liveclip.workbench",
    });
  } catch (error) {
    // A locked-down desktop or a missing desktop folder must not prevent the
    // workbench from starting. The installer still recreates the shortcut.
    console.warn("更新桌面快捷方式失败", error);
  }
}

async function copyIntoWorkDir(
  sourcePath: string | undefined,
  destinationDir: string,
  prefix: string,
): Promise<string | undefined> {
  if (!sourcePath) return undefined;
  await fs.mkdir(destinationDir, { recursive: true });
  const destination = path.join(
    destinationDir,
    `${prefix}${path.extname(sourcePath).toLowerCase()}`,
  );
  if (path.resolve(sourcePath) !== path.resolve(destination))
    await fs.copyFile(sourcePath, destination);
  return destination;
}

function isPathInside(rootPath: string, targetPath: string): boolean {
  const root = path.resolve(rootPath);
  const target = path.resolve(targetPath);
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function removeTaskWorkDir(task: ClipTask): Promise<void> {
  const workspaceRoot = settings.get().workspacePath;
  if (!isPathInside(workspaceRoot, task.workDir)) {
    throw new Error("任务目录不在工作台工作区内，为保护原始文件未执行删除");
  }
  await fs.rm(task.workDir, { recursive: true, force: true });
}

async function removeCandidatePreview(candidate: Candidate, task: ClipTask): Promise<void> {
  if (!candidate.previewPath || !isPathInside(task.workDir, candidate.previewPath)) return;
  await fs.rm(candidate.previewPath, { force: true });
}

function assertCandidatePolicy(candidate: Candidate, account: AccountProfile): void {
  const matches = findPolicyMatches(account, candidatePolicyTexts(candidate));
  if (matches.length) throw new Error(policyMatchMessage(matches));
}

function candidateHasManualEdits(candidate: Candidate): boolean {
  if ((candidate.editHistory?.length ?? 0) > 1) return true;
  return Boolean(
    candidate.originalRenderPlan
    && JSON.stringify(candidate.originalRenderPlan) !== JSON.stringify(candidate.renderPlan),
  );
}

function repairPersistedCandidateOpenings(): void {
  let repairedCount = 0;
  for (const task of database.listTasks()) {
    for (const candidate of database.listCandidates(task.id)) {
      const repaired = repairCandidateOpening(candidate);
      if (repaired === candidate) continue;
      database.saveCandidate(repaired);
      repairedCount += 1;
    }
  }
  if (repairedCount > 0) {
    console.info(`已修复 ${repairedCount} 条旧候选的真实开头音频顺序`);
  }
}

function assertCandidateSelection(
  candidate: Candidate,
  account: AccountProfile,
  allowManualEditOverride = false,
): void {
  // Automatic quality gates decide which candidates enter the review feed.
  // Once a reviewer deliberately edits a candidate, density/selection gates
  // must not prevent saving that human decision; policy and valid timecodes
  // remain hard safety checks below.
  if (allowManualEditOverride && candidateHasManualEdits(candidate)) return;
  assertSelectionPrinciples(
    account,
    candidate.title,
    candidate.hookText,
    candidate.transcriptText,
  );
  assertContentDensity(
    candidate.title,
    candidate.hookText,
    candidate.transcriptText,
  );
}

function isRunningUnderRosetta(): boolean {
  return Boolean((app as { runningUnderARM64Translation?: boolean }).runningUnderARM64Translation);
}

async function readUpdateInfo(): Promise<UpdateInfo> {
  const currentVersion = app.getVersion();
  const platform = process.platform === "darwin" || process.platform === "win32"
    ? process.platform
    : undefined;
  if (!platform) {
    return {
      currentVersion,
      platform: "win32",
      source: "github",
      available: false,
      releaseUrl: GITHUB_RELEASES_PAGE_URL,
      message: `当前平台（${process.platform}）暂不支持自动更新`,
    };
  }
  const update = await checkGithubUpdate(
    currentVersion,
    platform,
    process.arch,
    (url, init) => net.fetch(url, init),
    { runningUnderARM64Translation: isRunningUnderRosetta() },
  );
  return update.info;
}

async function downloadGithubInstaller(assetId: number): Promise<string> {
  const platform = process.platform;
  if (platform !== "darwin" && platform !== "win32") {
    throw new Error("当前系统不支持自动安装更新");
  }
  const update = await checkGithubUpdate(
    app.getVersion(),
    platform,
    process.arch,
    (url, init) => net.fetch(url, init),
    { runningUnderARM64Translation: isRunningUnderRosetta() },
  );
  if (!update.download || update.info.githubAssetId !== assetId) {
    throw new Error(update.download ? "GitHub 版本已变化，请重新检查更新" : update.info.message);
  }
  return downloadGithubUpdate(
    update.download,
    path.join(app.getPath("userData"), "updates"),
    (url, init) => net.fetch(url, init),
    (progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("updates:download-progress", progress);
      }
    },
  );
}

async function createTask(input: CreateTaskInput): Promise<ClipTask> {
  const account = database.getAccount(input.accountId);
  if (!account) throw new Error("请先选择有效账号");
  const id = crypto.randomUUID();
  const workDir = path.join(settings.get().workspacePath, "tasks", id);
  const inputDir = path.join(workDir, "input");
  const now = new Date().toISOString();
  const task: ClipTask = {
    id,
    accountId: account.id,
    name: input.name.trim() || `直播任务 ${now.slice(0, 10)}`,
    sourceType: input.sourceUrl ? "link" : "file",
    sourceUrl: input.sourceUrl?.trim() || undefined,
    sourceVideoPath: await copyIntoWorkDir(input.videoPath, inputDir, "source"),
    transcriptPath: await copyIntoWorkDir(
      input.transcriptPath,
      inputDir,
      "transcript",
    ),
    status: "imported",
    progress: 0,
    statusMessage: "等待开始处理",
    workDir,
    createdAt: now,
    updatedAt: now,
  };
  return database.saveTask(task);
}

function registerIpc(): void {
  ipcMain.handle("snapshot:get", () => database.snapshot());
  ipcMain.handle("text:list", () => textWorkbench.list());
  ipcMain.handle("text:learning-summary", () => textWorkbench.learningSummary());
  ipcMain.handle("text:export-destinations", () => textFeishuExporter.destinations());
  ipcMain.handle("text:start", (_event, inputs: TextJobInput[]) => textWorkbench.start(inputs));
  ipcMain.handle("text:retry", (_event, jobId: string, maxCandidates?: number) => textWorkbench.retry(jobId, undefined, maxCandidates));
  ipcMain.handle("text:reslice", (_event, jobId: string, ranges: TextAnalysisRange[], maxCandidates?: number) => textWorkbench.reslice(jobId, ranges, maxCandidates));
  ipcMain.handle("text:dismiss", (_event, jobId: string) => textWorkbench.dismiss(jobId));
  ipcMain.handle("text:delete", async (_event, jobId: string) => {
    const job = textWorkbench.list().find(item => item.id === jobId);
    if (!job) throw new Error("找不到这场直播的历史记录");
    if (job.status === "running") throw new Error("这场直播正在处理，请完成后再删除");
    const options: Electron.MessageBoxOptions = {
      type: "warning",
      title: "删除场次记录",
      message: `删除「${job.name || job.teacher || "此场回放"}」？`,
      detail: "将删除这条回放记录、本机稿件和选题反馈。没有其他版本共用时，也会删除本机整场逐字稿。已确认的改稿经验默认保留。原始字幕文件和已交付的飞书文档会保留。此操作无法撤销。",
      checkboxLabel: "同时删除这场已确认的改稿经验",
      checkboxChecked: false,
      buttons: ["取消", "删除"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const { response, checkboxChecked } = mainWindow ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options);
    if (response !== 1) return false;
    textWorkbench.delete(jobId, checkboxChecked);
    return true;
  });
  ipcMain.handle("text:transcript", (_event, jobId: string) => textWorkbench.transcript(jobId));
  ipcMain.handle("text:supplement", (_event, jobId: string, startMs: number, endMs: number) => textWorkbench.supplement(jobId, startMs, endMs));
  ipcMain.handle("text:subtitle", async (_event, jobId: string) => {
    const job = textWorkbench.list().find(item => item.id === jobId);
    if (!job || job.status === 'running') throw new Error('请先等待这场直播处理完成');
    const options: Electron.OpenDialogOptions = { title: '选择同一场直播的带时间码字幕', properties: ['openFile'], filters: [{ name: '字幕', extensions: ['srt', 'vtt'] }] };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : textWorkbench.retry(jobId, result.filePaths[0]);
  });
  const syncTextDelivery = async (jobId: string, clipId: string) => {
    const { job, clip } = textWorkbench.get(jobId, clipId);
    const delivery = job.deliveries?.find(item => item.clipId === clipId);
    if (!delivery || delivery.formatVersion === 3) return;
    try {
      const synced = structuredClone(clip);
      await textFeishuExporter.sync(job, synced, delivery);
      textWorkbench.recordSync(jobId, delivery.documentId, synced.title, undefined, synced);
    } catch (error) {
      textWorkbench.recordSync(jobId, delivery.documentId, clip.title, error instanceof Error ? error.message : String(error));
    }
  };
  ipcMain.handle("text:rename", (_event, jobId: string, name: string, teacher?: string) => {
    const job = textWorkbench.rename(jobId, name, teacher);
    for (const clipId of new Set(job.deliveries?.map(delivery => delivery.clipId))) {
      void syncTextDelivery(jobId, clipId);
    }
    return job;
  });
  ipcMain.handle('text:topic-feedback', (_event, jobId: string, clipId: string, verdict: import('../shared/text-selection').TextTopicVerdict, reason: string) =>
    textWorkbench.rateTopic(jobId, clipId, verdict, reason));
  ipcMain.handle('text:clear-topic-feedback', (_event, jobId: string, clipId: string) => textWorkbench.clearTopicFeedback(jobId, clipId));
  ipcMain.handle('text:confirm-final', (_event, jobId: string, clipId: string, note: string, expectedEdit: import('../shared/text-selection').TextEdit) => {
    if (!expectedEdit) throw new Error('请刷新后确认当前版本');
    return textWorkbench.confirmFinal(jobId, clipId, note, expectedEdit);
  });
  ipcMain.handle('text:withdraw-final', (_event, jobId: string, clipId: string) => textWorkbench.withdrawFinal(jobId, clipId));
  ipcMain.handle("text:save", (_event, jobId: string, clipId: string, edit: unknown) => {
    const clip = textWorkbench.save(jobId, clipId, edit);
    void syncTextDelivery(jobId, clipId);
    return clip;
  });
  ipcMain.handle("text:review", async (_event, jobId: string, clipId: string) => {
    const clip = await textWorkbench.review(jobId, clipId);
    void syncTextDelivery(jobId, clipId);
    return clip;
  });
  ipcMain.handle("text:sync", (_event, jobId: string, clipId: string) => syncTextDelivery(jobId, clipId));
  ipcMain.handle("text:open-source", (_event, jobId: string) => {
    const job = textWorkbench.list().find(item => item.id === jobId);
    if (!job) throw new Error('文字任务不存在');
    return shell.openExternal(originalTextSource(job));
  });
  ipcMain.handle("text:connect-feishu", () => feishu.connect(true));
  ipcMain.handle("text:open-feishu-document", (_event, url: string) => {
    if (!isFeishuDocUrl(url)) throw new Error('飞书文档链接无效');
    return shell.openExternal(url);
  });
  const loadBitableTargetsState = (): import("../shared/types").FeishuBitableTargetsState => {
    const stored = database.getSetting<{
      schedule?: import("../shared/types").FeishuBitableTargetSpec;
      performance?: import("../shared/types").FeishuBitableTargetSpec;
    }>(FEISHU_BITABLE_TARGETS_SETTING_KEY, {});
    const schedule = stored.schedule?.appToken && stored.schedule?.tableId
      ? { ...stored.schedule, enabled: true, isDefault: false }
      : {
          appToken: DEFAULT_FEISHU_BITABLE_CONFIG.appToken,
          tableId: DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableId,
          tableName: DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableName,
          enabled: true,
          isDefault: true,
        };
    const performance = stored.performance?.enabled === false
      ? {
          appToken: DEFAULT_FEISHU_BITABLE_CONFIG.appToken,
          tableId: DEFAULT_FEISHU_BITABLE_CONFIG.performanceTableId,
          tableName: "已关闭联动",
          enabled: false,
          isDefault: false,
        }
      : stored.performance?.appToken && stored.performance?.tableId
        ? { ...stored.performance, enabled: true, isDefault: false }
        : {
            appToken: DEFAULT_FEISHU_BITABLE_CONFIG.appToken,
            tableId: DEFAULT_FEISHU_BITABLE_CONFIG.performanceTableId,
            tableName: DEFAULT_FEISHU_BITABLE_CONFIG.performanceTableName,
            enabled: true,
            isDefault: true,
          };
    return { schedule, performance };
  };

  const toBitableSyncConfig = (): Partial<ResolvedBitableConfig> => {
    const state = loadBitableTargetsState();
    return {
      scheduleAppToken: state.schedule.appToken,
      scheduleTableId: state.schedule.tableId,
      scheduleTableName: state.schedule.tableName || DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableName,
      performanceAppToken: state.performance.appToken,
      performanceTableId: state.performance.tableId,
      performanceTableName: state.performance.tableName || DEFAULT_FEISHU_BITABLE_CONFIG.performanceTableName,
      performanceEnabled: state.performance.enabled !== false,
    };
  };

  ipcMain.handle("feishu:get-bitable-targets", () => loadBitableTargetsState());
  ipcMain.handle(
    "feishu:save-bitable-targets",
    async (
      _event,
      input: { scheduleUrl?: string; performanceUrl?: string; disablePerformance?: boolean; reset?: boolean },
    ) => {
      if (input?.reset) {
        database.setSetting(FEISHU_BITABLE_TARGETS_SETTING_KEY, {});
        return loadBitableTargetsState();
      }
      const current = database.getSetting<{
        schedule?: import("../shared/types").FeishuBitableTargetSpec;
        performance?: import("../shared/types").FeishuBitableTargetSpec;
      }>(FEISHU_BITABLE_TARGETS_SETTING_KEY, {});
      const next = { ...current };
      if (typeof input?.scheduleUrl === "string") {
        const trimmed = input.scheduleUrl.trim();
        if (!trimmed) {
          delete next.schedule;
        } else {
          const resolved = await resolveFeishuBitableTargetUrl(feishu, trimmed, "schedule");
          next.schedule = { ...resolved, enabled: true };
        }
      }
      if (input?.disablePerformance) {
        next.performance = {
          appToken: DEFAULT_FEISHU_BITABLE_CONFIG.appToken,
          tableId: DEFAULT_FEISHU_BITABLE_CONFIG.performanceTableId,
          enabled: false,
        };
      } else if (typeof input?.performanceUrl === "string") {
        const trimmed = input.performanceUrl.trim();
        if (!trimmed) {
          delete next.performance;
        } else {
          const resolved = await resolveFeishuBitableTargetUrl(feishu, trimmed, "performance");
          next.performance = { ...resolved, enabled: true };
        }
      }
      database.setSetting(FEISHU_BITABLE_TARGETS_SETTING_KEY, next);
      return loadBitableTargetsState();
    },
  );

  ipcMain.handle("text:export", async (_event, jobId: string, clipId: string, folder: string, teacher: string) => {
    const { job, clip } = textWorkbench.get(jobId, clipId);
    const exported = structuredClone(clip);
    const result = await textFeishuExporter.export(job, exported, folder, teacher);
    const bitableSync = await syncExportToFeishuBitables(feishu, {
      clip: exported,
      teacher: teacher.trim(),
      docUrl: result.url,
      accounts: database.listAccounts(),
      config: toBitableSyncConfig(),
    });
    const combined = {
      ...result,
      bitableSync: {
        scheduleSynced: bitableSync.scheduleSynced,
        transcriptSynced: bitableSync.transcriptBackfilled > 0,
        message: bitableSync.message,
      },
    };
    textWorkbench.recordDelivery(jobId, clipId, teacher.trim(), exported, combined);
    return combined;
  });
  ipcMain.handle("text:sync-bitable", async (_event, jobId: string, clipId: string) => {
    const { job, clip } = textWorkbench.get(jobId, clipId);
    const delivery = job.deliveries?.find(item => item.clipId === clipId);
    const teacher = (delivery?.teacher || job.teacher || "").trim();
    if (!teacher) throw new Error("请先填写老师姓名，再回填表现明细文字稿");
    const bitableSync = await syncExportToFeishuBitables(feishu, {
      clip,
      teacher,
      docUrl: delivery?.url,
      accounts: database.listAccounts(),
      config: toBitableSyncConfig(),
    });
    textWorkbench.recordBitableSync(
      jobId,
      clipId,
      bitableSync.scheduleSynced,
      bitableSync.message,
      bitableSync.transcriptBackfilled,
    );
    return {
      scheduleSynced: bitableSync.scheduleSynced,
      transcriptSynced: bitableSync.transcriptBackfilled > 0,
      message: bitableSync.message,
    };
  });
  ipcMain.handle("accounts:list", () => database.listAccounts());
  ipcMain.handle(
    "accounts:save",
    (_event, input: Partial<AccountProfile> & Pick<AccountProfile, "name">) =>
      database.saveAccount(input),
  );
  ipcMain.handle(
    "accounts:learn-samples",
    async (_event, input: { accountId: string; samplePaths?: string[] }) => {
      const account = database.getAccount(input.accountId);
      if (!account) throw new Error("老师账号不存在");
      const report = await sampleLearning.learn(account, input.samplePaths ?? account.samplePaths);
      database.saveSampleLearning(account.id, report.transcript, report.state);
      return report;
    },
  );
  ipcMain.handle("accounts:delete", (_event, id: string) =>
    database.deleteAccount(id),
  );
  ipcMain.handle("rules:get-global", () => teacherRulesService.getGlobalRules());
  ipcMain.handle(
    "rules:save-global",
    (_event, input: { snapshot: TeacherRuleSnapshot; summary?: string }) =>
      teacherRulesService.saveGlobalRules(input.snapshot, "manual", input.summary),
  );
  ipcMain.handle("rules:rollback-global", (_event, version: number) =>
    teacherRulesService.rollbackGlobalRules(version),
  );
  ipcMain.handle(
    "rules:save-teacher",
    (_event, input: { accountId?: string; snapshot: TeacherRuleSnapshot; summary?: string }) =>
      teacherRulesService.saveTeacherRuleProfile(input.accountId, input.snapshot, "manual", input.summary),
  );
  ipcMain.handle("rules:rollback-teacher", (_event, accountId: string, version: number) =>
    teacherRulesService.rollbackTeacherRuleVersion(accountId, version),
  );
  ipcMain.handle("rules:list-feedbacks", (_event, targetId: string) =>
    teacherRulesService.listFeedbackEntries(targetId),
  );
  ipcMain.handle("rules:toggle-feedback-muted", (_event, targetId: string, feedbackKey: string, muted: boolean) =>
    teacherRulesService.toggleFeedbackMuted(targetId, feedbackKey, muted),
  );
  ipcMain.handle("rules:distill-feedback", (_event, targetId: string) =>
    teacherRulesService.distillFeedbackProposals(targetId),
  );
  ipcMain.handle(
    "rules:import-external",
    (_event, input: { targetId: string; rawText?: string; filePath?: string; sourceLabel?: string }) =>
      teacherRulesService.importExternalProposal(input),
  );
  ipcMain.handle(
    "rules:apply-proposal",
    (_event, input: { targetId: string; batchId: string; changes: TeacherRuleProposalChange[] }) =>
      teacherRulesService.applyProposalBatch(input.targetId, input.batchId, input.changes),
  );
  ipcMain.handle("rules:dismiss-proposal", (_event, targetId: string, batchId: string) =>
    teacherRulesService.dismissProposalBatch(targetId, batchId),
  );
  ipcMain.handle(
    "rules:add-short-example",
    (
      _event,
      input: {
        teacherName: string;
        kind: "positive" | "negative";
        title: string;
        hook?: string;
        excerpt: string;
        note?: string;
        sourceLabel?: string;
      },
    ) => teacherRulesService.addShortExampleFromClip(input),
  );
  ipcMain.handle(
    "files:select",
    async (
      _event,
      options: {
        type: "video" | "transcript" | "media" | "binary" | "csv" | "directory" | "document";
        multiple?: boolean;
      },
    ) => {
      if (!mainWindow) return [];
      if (options.type === "directory") {
        const result = await dialog.showOpenDialog(mainWindow, {
          properties: ["openDirectory", "createDirectory"],
        });
        return result.canceled ? [] : result.filePaths;
      }
      const filters =
        options.type === "video"
          ? [{ name: "视频", extensions: ["mp4", "mov", "mkv", "webm", "m4v"] }]
          : options.type === "transcript"
            ? [{ name: "逐字稿", extensions: ["srt", "vtt", "txt", "docx"] }]
            : options.type === "document"
              ? [{ name: "复盘文档", extensions: ["docx", "md", "markdown", "txt", "json"] }]
              : options.type === "csv"
                ? [{ name: "批量任务表", extensions: ["csv"] }]
                : options.type === "binary"
                  ? undefined
                  : [
                      {
                        name: "媒体与图片",
                        extensions: [
                          "mp4",
                          "mov",
                          "mkv",
                          "mp3",
                          "wav",
                          "m4a",
                          "png",
                          "jpg",
                          "jpeg",
                        ],
                      },
                    ];
      const result = await dialog.showOpenDialog(mainWindow, {
        properties: options.multiple
          ? ["openFile", "multiSelections"]
          : ["openFile"],
        ...(filters ? { filters } : {}),
      });
      return result.canceled ? [] : result.filePaths;
    },
  );
  ipcMain.handle("tasks:create", (_event, input: CreateTaskInput) =>
    createTask(input),
  );
  ipcMain.handle(
    "tasks:attach-files",
    async (
      _event,
      input: { taskId: string; videoPath?: string; transcriptPath?: string },
    ) => {
      const task = database.getTask(input.taskId);
      if (!task) throw new Error("任务不存在");
      const inputDir = path.join(task.workDir, "input");
      task.sourceVideoPath =
        (await copyIntoWorkDir(input.videoPath, inputDir, "source")) ??
        task.sourceVideoPath;
      task.transcriptPath =
        (await copyIntoWorkDir(input.transcriptPath, inputDir, "transcript")) ??
        task.transcriptPath;
      task.status = "imported";
      task.statusMessage = "补充文件完成，可以重新处理";
      task.error = undefined;
      return database.saveTask(task);
    },
  );
  ipcMain.handle("tasks:import-batch", async (_event, csvPath: string) => {
    const content = await fs.readFile(csvPath, "utf8");
    const rows = parse(content, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
    }) as Record<string, string>[];
    const accounts = database.listAccounts();
    const created: ClipTask[] = [];
    for (const raw of rows) {
      const row: BatchTaskRow = {
        accountName: raw.accountName || raw["账号"] || raw["老师账号"],
        taskName: raw.taskName || raw["任务名称"] || raw["直播名称"],
        sourceUrl: raw.sourceUrl || raw["分享链接"],
        videoPath: raw.videoPath || raw["视频路径"],
        transcriptPath: raw.transcriptPath || raw["逐字稿路径"],
      };
      const account = accounts.find((item) => item.name === row.accountName);
      if (!account) continue;
      created.push(
        await createTask({
          accountId: account.id,
          name: row.taskName,
          sourceUrl: row.sourceUrl,
          videoPath: row.videoPath,
          transcriptPath: row.transcriptPath,
        }),
      );
    }
    return created;
  });
  ipcMain.handle("sources:inspect", async (_event, url: string) => {
    let provider: Parameters<DatabaseService["recordSourceStat"]>[0] = "unknown";
    try {
      provider = providerFromUrl(url);
      const result = await sources.inspect(url);
      database.recordSourceStat(
        provider,
        !result.requiresFallback,
        result.requiresFallback ? result.message : undefined,
      );
      return result;
    } catch (error) {
      database.recordSourceStat(
        provider,
        false,
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }
  });
  ipcMain.handle("sources:login", async (_event, url: string) => {
    if (!mainWindow) return;
    const loginWindow = new BrowserWindow({
      width: 1180,
      height: 820,
      parent: mainWindow,
      title: "登录分享平台后关闭此窗口",
      webPreferences: { contextIsolation: true, sandbox: true },
    });
    await loginWindow.loadURL(url);
  });
  ipcMain.handle("tasks:run", (_event, taskId: string) => {
    const task = database.getTask(taskId);
    if (!task) throw new Error("任务不存在");
    // Queue work in the main process and return immediately so a long download
    // or DeepSeek request never blocks the creator modal or the dashboard.
    void processor
      .enqueue(taskId)
      .then(() => {
        const latest = database.getTask(taskId);
        if (latest?.status === "awaiting_review" && Notification.isSupported())
          new Notification({
            title: "直播切片工作台",
            body: "候选已生成，可以开始审核",
          }).show();
      })
      .catch((error) => {
        if (Notification.isSupported())
          new Notification({
            title: "直播切片处理失败",
            body: error instanceof Error ? error.message : String(error),
          }).show();
        console.error("后台任务失败", error);
      });
    task.status = "queued";
    task.statusMessage = "已进入本地处理队列";
      task.error = undefined;
    return database.saveTask(task);
  });
  ipcMain.handle("tasks:pause", (_event, taskId: string) =>
    processor.pauseTask(taskId),
  );
  ipcMain.handle("tasks:rebuild-candidates", (_event, taskId: string) =>
    processor.rebuildCandidates(taskId),
  );
  ipcMain.handle("tasks:delete", async (_event, taskId: string) => {
    const task = database.getTask(taskId);
    if (!task) throw new Error("任务不存在");
    const processing = ["queued", "validating", "analyzing", "generating_candidates", "generating_previews"].includes(task.status);
    if (processing) await processor.cancelTask(taskId);
    const latest = database.getTask(taskId);
    if (!latest) return;
    const candidates = database.listCandidates(taskId);
    const deletable =
      processing ||
      latest.status === "paused" ||
      latest.status === "imported" ||
      latest.status === "failed" ||
      (latest.status === "awaiting_review" && candidates.length === 0) ||
      (candidates.length > 0 && candidates.every((candidate) => candidate.decision === "rejected"));
    if (!deletable) {
      throw new Error("只允许删除未开始、已暂停、失败或全部已驳回候选的任务");
    }
    await removeTaskWorkDir(latest);
    database.deleteTask(taskId);
  });
  ipcMain.handle("candidates:list", async (_event, taskId: string) => {
    const task = database.getTask(taskId);
    const account = task ? database.getAccount(task.accountId) : undefined;
    if (!task || !account) return [];
    // Do not show stale candidates generated before the account policy was
    // enforced. They remain in the database for auditability, but cannot be
    // reviewed, approved, or exported.
    const candidates = database
      .listCandidates(taskId)
      .filter(
        (candidate) =>
          findPolicyMatches(account, candidatePolicyTexts(candidate)).length ===
          0
          && (
            candidateHasManualEdits(candidate)
            || (
              assessSelectionPrinciples(
                account,
                candidate.title,
                candidate.hookText,
                candidate.transcriptText,
              ).accepted
              && assessContentDensity(
                candidate.title,
                candidate.hookText,
                candidate.transcriptText,
              ).accepted
            )
          ),
      );
    for (let index = 0; index < candidates.length; index += 1) {
      const candidate = candidates[index];
      if (!candidate) continue;
      const repaired = repairCandidateOpening(candidate);
      if (repaired !== candidate) candidates[index] = database.saveCandidate(repaired);
    }
    // Candidates generated before the context-review feature do not have the
    // surrounding transcript persisted. Hydrate that view lazily so old
    // tasks can still be audited without downloading or re-analyzing them.
    if (task.transcriptPath && candidates.some((candidate) => !candidate.contextSegments?.length)) {
      try {
        const transcript = await parseTranscriptFile(
          task.transcriptPath,
          task.duration ?? 0,
        );
        for (const candidate of candidates) {
          if (candidate.contextSegments?.length) continue;
          candidate.contextSegments = buildTopicContext(
            transcript,
            candidate.renderPlan.segments,
            account,
          );
        }
      } catch (error) {
        console.warn("加载候选话题前后文失败", error);
      }
    }
    return candidates;
  });
  ipcMain.handle("candidates:preview", (_event, candidateId: string) =>
    processor.generateCandidatePreview(candidateId),
  );
  ipcMain.handle("candidates:delete", async (_event, candidateId: string) => {
    const candidate = database.getCandidate(candidateId);
    if (!candidate) throw new Error("候选不存在");
    if (candidate.decision !== "rejected") {
      throw new Error("只有已经驳回的候选可以删除");
    }
    const task = database.getTask(candidate.taskId);
    if (!task) throw new Error("任务不存在");
    await removeCandidatePreview(candidate, task);
    database.deleteCandidate(candidateId);
  });
  const saveCandidateInput = (input: Candidate): Candidate => {
    const candidate = repairCandidateOpening(input);
    if (!candidate.renderPlan.segments.length)
      throw new Error("剪辑方案至少需要一个片段");
    const task = database.getTask(candidate.taskId);
    if (!task) throw new Error("任务不存在");
    const account = database.getAccount(task.accountId);
    if (!account) throw new Error("账号不存在");
    assertCandidatePolicy(candidate, account);
    assertCandidateSelection(candidate, account, true);
    candidate.renderPlan.platformSafeAreas ??= account.platformSafeAreas;
    for (const segment of candidate.renderPlan.segments) {
      if (
        !Number.isFinite(segment.sourceStart) ||
        !Number.isFinite(segment.sourceEnd) ||
        segment.sourceStart < 0 ||
        segment.sourceEnd <= segment.sourceStart
      ) {
        throw new Error("片段入点或出点无效，请确保出点晚于入点");
      }
    }
    candidate.renderPlan.segments.sort(
      (left, right) => left.order - right.order,
    );
    candidate.duration = candidate.renderPlan.segments.reduce(
      (sum, segment) => sum + segment.sourceEnd - segment.sourceStart,
      0,
    );
    candidate.transcriptText = candidate.renderPlan.segments
      .map((segment) => segment.text)
      .join(" ");
    return database.saveCandidate(candidate);
  };
  const prepareCandidateForSave = async (input: Candidate): Promise<Candidate> => {
    const aligned = await ensureCandidateWordTimings(input);
    const prepared = prepareCandidateSubtitleSync(aligned);
    if (prepared.result.unmatched.length) {
      throw new Error("字幕中仍有无法对应原始音频的文字，尚未保存");
    }
    if (prepared.result.needsWordAlignment || !prepared.canSave) {
      throw new Error("字幕切口尚未通过词级时间轴校验，尚未保存");
    }
    return prepared.nextCandidate;
  };
  ipcMain.handle("candidates:save", async (_event, input: Candidate) =>
    saveCandidateInput(await prepareCandidateForSave(input)),
  );
  ipcMain.handle("candidates:ensure-word-timings", async (_event, input: Candidate) => {
    const stored = database.getCandidate(input.id);
    if (!stored) throw new Error("候选不存在");
    const candidate: Candidate = {
      ...input,
      taskId: stored.taskId,
      contextSegments: input.contextSegments?.length
        ? input.contextSegments
        : stored.contextSegments,
      renderPlan: {
        ...input.renderPlan,
        sourceVideoPath: stored.renderPlan.sourceVideoPath,
      },
    };
    return ensureCandidateWordTimings(candidate);
  });
  ipcMain.handle("candidates:save-and-preview", async (_event, input: Candidate) => {
    const saved = saveCandidateInput(await prepareCandidateForSave(input));
    try {
      return await processor.generateCandidatePreview(saved.id);
    } catch {
      // The edit itself is already durable. Return the persisted candidate so
      // the review page can show the actual preview error and offer a retry.
      return database.getCandidate(saved.id) ?? saved;
    }
  });
  ipcMain.handle(
    "candidates:review",
    (
      _event,
      input: {
        candidateId: string;
        decision: "approved" | "rejected";
        reason?: RejectionReason;
        note?: string;
      },
    ) => {
      const candidate = database.getCandidate(input.candidateId);
      if (!candidate) throw new Error("候选不存在");
      const task = database.getTask(candidate.taskId);
      if (!task) throw new Error("任务不存在");
      const account = database.getAccount(task.accountId);
      if (!account) throw new Error("账号不存在");
      assertCandidatePolicy(candidate, account);
      assertCandidateSelection(candidate, account, true);
      candidate.decision = input.decision;
      candidate.rejectionReason = input.reason;
      candidate.rejectionNote = input.note;
      database.saveCandidate(candidate);
      const feedback: FeedbackRecord = {
        id: crypto.randomUUID(),
        accountId: task.accountId,
        taskId: task.id,
        candidateId: candidate.id,
        decision: input.decision,
        rejectionReason: input.reason,
        note: input.note,
        originalPlan:
          candidate.originalRenderPlan ?? candidate.renderPlan,
        finalPlan: candidate.renderPlan,
        createdAt: new Date().toISOString(),
      };
      database.saveFeedback(feedback);
      return candidate;
    },
  );
  ipcMain.handle(
    "candidates:ack-risk",
    (_event, input: { candidateId: string; index: number }) => {
      const candidate = database.getCandidate(input.candidateId);
      if (!candidate) throw new Error("候选不存在");
      if (!candidate.riskFlags[input.index]) throw new Error("风险项不存在");
      candidate.riskFlags[input.index].acknowledged = true;
      return database.saveCandidate(candidate);
    },
  );
  ipcMain.handle("export:candidate", (_event, candidateId: string) =>
    exporter.exportCandidate(candidateId),
  );
  ipcMain.handle("export:candidates", (_event, candidateIds: string[]) =>
    exporter.exportCandidates(candidateIds),
  );
  ipcMain.handle("settings:get", () => settings.get());
  ipcMain.handle(
    "settings:save",
    (_event, input: Partial<AppSettings> & { apiKey?: string; feishuAppSecret?: string }) =>
      settings.save(input),
  );
  ipcMain.handle("model:test-connection", async (_event, input?: ModelConnectionInput) => {
    if (!model) throw new Error("模型尚未初始化");
    return model.testConnection(input);
  });
  ipcMain.handle("updates:check", () => readUpdateInfo());
  ipcMain.handle("feishu:status", () => feishu.getStatus());
  ipcMain.handle("feishu:connect", async () => {
    const status = await feishu.connect();
    if (status.connected) {
      void feishuReplayWatcher?.syncNow({ silentWhenDisconnected: true }).catch(() => undefined);
    }
    return status;
  });
  ipcMain.handle("feishu:cancel-connect", () => {
    feishu.cancelConnect();
  });
  ipcMain.handle("feishu:disconnect", () => feishu.disconnect());
  ipcMain.handle("feishu-watch:state", () => feishuReplayWatcher.getState());
  ipcMain.handle("feishu-watch:set-enabled", (_event, enabled: boolean) =>
    feishuReplayWatcher.setEnabled(enabled),
  );
  ipcMain.handle(
    "feishu-watch:add-source",
    (_event, input: { url: string; teacher?: string }) =>
      feishuReplayWatcher.addSource(input),
  );
  ipcMain.handle(
    "feishu-watch:update-source",
    (_event, input: { id: string; teacher?: string; enabled?: boolean }) =>
      feishuReplayWatcher.updateSource(input),
  );
  ipcMain.handle("feishu-watch:remove-source", (_event, id: string) =>
    feishuReplayWatcher.removeSource(id),
  );
  ipcMain.handle("feishu-watch:sync-now", () => feishuReplayWatcher.syncNow());
  ipcMain.handle("feishu-watch:import-latest", (_event, id: string) =>
    feishuReplayWatcher.importLatestFromSource(id),
  );
  ipcMain.handle("publisher:state", () => publisherService.getState());
  ipcMain.handle("publisher:sync", () => publisherService.syncScheduleFromFeishu());
  ipcMain.handle("publisher:set-root", (_event, folderPath: string) =>
    publisherService.setShareRoot(folderPath),
  );
  ipcMain.handle("share:status", () => shareStorage.getStatus());
  ipcMain.handle("share:reconnect", (_event, remoteUrlOverride?: string) =>
    shareStorage.reconnect(remoteUrlOverride),
  );
  ipcMain.handle("share:detect-remote", (_event, localPath: string) =>
    shareStorage.detectRemoteUrl(localPath),
  );
  ipcMain.handle(
    "publisher:ensure-account",
    (_event, input: { teacherName: string; platform: PublisherPlatform; label?: string }) =>
      publisherService.ensureAccount(input),
  );
  ipcMain.handle("publisher:open-browser", (_event, accountId: string) =>
    publisherService.openAccountBrowser(accountId),
  );
  ipcMain.handle("publisher:confirm-binding", (_event, accountId: string) =>
    publisherService.confirmAccountBinding(accountId),
  );
  ipcMain.handle("publisher:inspect-account", (_event, accountId: string) =>
    publisherService.inspectAccount(accountId),
  );
  ipcMain.handle("publisher:close-browser", (_event, accountId: string) =>
    publisherService.closeAccountBrowser(accountId),
  );
  ipcMain.handle("publisher:unbind-account", (_event, accountId: string) =>
    publisherService.unbindAccount(accountId),
  );
  ipcMain.handle("publisher:start", (_event, input: StartPublishRequest) =>
    publisherService.startPublish(input),
  );
  ipcMain.handle("publisher:cancel", (_event, runId: string) =>
    publisherService.cancelRun(runId),
  );
  ipcMain.handle("publisher:inspect-run", (_event, runId: string) =>
    publisherService.inspectRunResult(runId),
  );
  ipcMain.handle("publisher:open-work", (_event, runId: string) =>
    publisherService.openWorkUrl(runId),
  );
  ipcMain.handle(
    "publisher:download-local",
    (
      _event,
      input: {
        contentCode?: string;
        title: string;
        videoPath?: string;
        landscapeCoverPath?: string;
        portraitCoverPath?: string;
      },
    ) => publisherService.downloadClipToLocal(input),
  );
  ipcMain.handle(
    "publisher:generate-copy",
    (_event, input: { teacher: string; title: string; transcript?: string }) =>
      publisherService.generateCopyWithAi(input),
  );
  ipcMain.handle(
    "publisher:save-common-tags",
    (_event, input: { teacher: string; tags: string[] }) =>
      publisherService.saveTeacherCommonTags(input.teacher, input.tags),
  );
  ipcMain.handle("publisher:reserve-slots", (_event, input: ReserveSlotsRequest) =>
    publisherService.reserveScheduleSlots(input),
  );
  ipcMain.handle("publisher:due-action", (_event, input: DueSlotActionRequest) =>
    publisherService.handleDueMissingSlot(input),
  );
  ipcMain.handle("auto-produce:run", (event, input: AutoProductionRequest) =>
    autoProductionService.produceClip(input, (progress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send("auto-produce:progress", progress);
      }
    }),
  );
  ipcMain.handle("auto-produce:cancel", () => ({
    canceled: autoProductionService.cancelActiveProduction(),
  }));
  ipcMain.handle("auto-produce:enqueue", (_event, input: AutoProductionRequest) =>
    autoProductionService.enqueueProduction(input),
  );
  ipcMain.handle("auto-produce:list-tasks", () =>
    autoProductionService.listTasks(),
  );
  ipcMain.handle("auto-produce:cancel-task", (_event, taskId: string) => ({
    canceled: autoProductionService.cancelTask(taskId),
  }));
  ipcMain.handle("auto-produce:clear-finished", () =>
    autoProductionService.clearFinishedTasks(),
  );
  ipcMain.handle("review:list-clips", () => jianyingReviewService.listReviewableClips());
  ipcMain.handle("review:get-context", (_event, candidateId: string) =>
    jianyingReviewService.getReviewContext(candidateId),
  );
  ipcMain.handle("review:save-draft", (_event, patch: JianyingReviewPatchV1) =>
    jianyingReviewService.saveReviewDraft(patch),
  );
  ipcMain.handle("review:jianying-status", () => jianyingReviewService.getJianyingStatus());
  ipcMain.handle(
    "review:submit-jianying",
    (
      _event,
      input: {
        patch: JianyingReviewPatchV1;
        request_id: string;
        export_after_edit?: false;
        attachment_paths?: string[];
      },
    ) => jianyingReviewService.submitReviewToJianying(input),
  );
  ipcMain.handle("review:poll-task", (_event, input: PollJianyingTaskInput) =>
    jianyingReviewService.pollJianyingTask(input),
  );
  ipcMain.handle("review:open-jianying", (_event, projectId: string) =>
    jianyingReviewService.openInJianying(projectId),
  );
  ipcMain.handle("review:list-beauty-profiles", () =>
    jianyingReviewService.listTeacherBeautyProfiles(),
  );
  ipcMain.handle("review:save-beauty-profile", (_event, profile: TeacherBeautyProfile) =>
    jianyingReviewService.saveTeacherBeautyProfile(profile),
  );
  ipcMain.handle("review:sync-patch", (_event, patch: JianyingReviewPatchV1) =>
    jianyingReviewService.syncPatchToEditMachine(patch),
  );
  ipcMain.handle("review:jobs", (_event, id: string) => jianyingReviewService.jobs.list(id));
  ipcMain.handle("review:store-portrait", (_event, id: string) => jianyingReviewService.storePortrait(id));
  ipcMain.handle("review:choose-portrait", async (_event, id: string) => {
    if (!mainWindow) return null;
    const choice = await dialog.showOpenDialog(mainWindow, {
      properties: ["openFile"], filters: [{name:"人像", extensions:["png", "jpg", "jpeg", "webp"]}],
    });
    return choice.canceled || !choice.filePaths[0] ? null : jianyingReviewService.selectPortrait(id, choice.filePaths[0]);
  });
  ipcMain.handle(
    "review:rerender-clip",
    (_event, input: import("../shared/jianying-review").RerenderReviewClipInput) =>
      jianyingReviewService.rerenderReviewClip(input),
  );
  ipcMain.handle(
    "review:rerender-covers",
    (_event, input: import("../shared/jianying-review").RerenderReviewCoversInput) =>
      jianyingReviewService.rerenderReviewCovers(input),
  );
  ipcMain.handle(
    "review:ai-edit",
    (_event, input: import("../shared/jianying-review").ReviewAiEditInput) =>
      jianyingReviewService.aiEditReviewClip(input),
  );
  ipcMain.handle(
    "review:preview-cover-cutout",
    (_event, input: import("../shared/jianying-review").PreviewCoverCutoutInput) =>
      jianyingReviewService.previewCoverCutout(input),
  );
  ipcMain.handle(
    "review:apply-jianying-beauty",
    (_event, input: import("../shared/jianying-review").ApplyJianyingBeautyInput) =>
      jianyingReviewService.applyJianyingBeauty(input),
  );
  ipcMain.handle(
    "review:poll-beauty-status",
    (_event, candidateId: string) =>
      jianyingReviewService.pollJianyingBeautyStatus(candidateId),
  );
  ipcMain.handle("review:beauty-worker-state", () =>
    jianyingReviewService.getBeautyWorkerState(),
  );
  ipcMain.handle("review:set-beauty-worker", (_event, enabled: boolean) =>
    jianyingReviewService.setBeautyWorkerEnabled(enabled),
  );
  ipcMain.handle("shell:reveal-file", (_event, filePath: string) => {
    const clean = String(filePath || "").trim();
    if (clean && fsSync.existsSync(clean)) {
      shell.showItemInFolder(clean);
      return { ok: true };
    }
    return { ok: false };
  });
  ipcMain.handle("updates:install", async (_event, request: UpdateInstallRequest) => {
    let installerPath = request?.installerPath?.trim() || "";
    if (request?.githubAssetId !== undefined) {
      installerPath = await downloadGithubInstaller(request.githubAssetId);
    }
    const allowed = process.platform === "win32"
      ? /\.exe$/i
      : process.platform === "darwin"
        ? /\.(?:dmg|zip)$/i
        : /\.(?:exe|dmg|zip)$/i;
    if (!installerPath || !allowed.test(installerPath)) {
      throw new Error(`当前平台不支持此更新安装包：${installerPath || "未提供路径"}`);
    }
    await fs.access(installerPath);
    const openError = await shell.openPath(installerPath);
    if (openError) throw new Error(`打开更新安装包失败：${openError}`);
    if (process.platform === "win32") {
      // Flush and close SQLite handles cleanly and wait before quitting so the
      // NSIS installer does not hit file-lock errors while replacing binaries.
      try {
        database?.close();
      } catch {
        // Ignore close errors during shutdown.
      }
      setTimeout(() => {
        mainWindow?.close();
        app.quit();
      }, 1000);
    }
  });
  ipcMain.handle("shell:open-path", (_event, targetPath: string) =>
    shell.openPath(targetPath),
  );
  ipcMain.handle("shell:open-external", (_event, rawUrl: string) => {
    const trimmed = String(rawUrl || "").trim();
    if (!/^https:\/\/[a-z0-9.-]+/i.test(trimmed)) {
      throw new Error("仅支持打开安全的 HTTPS 链接");
    }
    return shell.openExternal(trimmed);
  });
  ipcMain.handle(
    "performance:save",
    (
      _event,
      input: Omit<PerformanceRecord, "id" | "createdAt" | "relativeScore">,
    ) =>
      database.savePerformance({
        ...input,
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
      }),
  );
  ipcMain.handle("performance:list", (_event, candidateId?: string) =>
    database.listPerformance(candidateId),
  );
  ipcMain.handle("blind-test:snapshot", () => database.blindTestSnapshot());
  ipcMain.handle("blind-test:save-session", (_event, input) =>
    database.saveBlindTestSession(input),
  );
  ipcMain.handle("backup:now", () => {
    const syncPath = settings.get().feishuSyncPath;
    if (!syncPath) throw new Error("请先在设置中选择飞书同步目录");
    const destination = path.join(
      syncPath,
      "直播切片工作台备份",
      `workbench-${new Date().toISOString().slice(0, 10)}.sqlite`,
    );
    return database.exportCopy(destination);
  });
}

async function cleanupExpiredWork(): Promise<void> {
  const current = settings.get();
  const taskRoot = path.join(current.workspacePath, "tasks");
  if (!fsSync.existsSync(taskRoot)) return;
  const threshold = Date.now() - current.retentionDays * 24 * 60 * 60 * 1000;
  for (const entry of await fs.readdir(taskRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidateDir = path.join(taskRoot, entry.name);
    const stat = await fs.stat(candidateDir);
    if (stat.mtimeMs < threshold) {
      await fs.rm(path.join(candidateDir, "previews"), {
        recursive: true,
        force: true,
      });
      await fs.rm(path.join(candidateDir, "input"), {
        recursive: true,
        force: true,
      });
      // Older link-imported tasks stored these files beside the checkpoint;
      // remove them too so long recordings do not bypass retention cleanup.
      const legacyFiles = await fs.readdir(candidateDir);
      for (const fileName of legacyFiles) {
        if (
          /^(?:source\.(?:mp4|webm|mov|mkv)(?:\.download)?|transcript\.(?:srt|vtt|txt|docx|json))$/i.test(
            fileName,
          )
        ) {
          await fs.rm(path.join(candidateDir, fileName), { force: true });
        }
      }
    }
  }
}

function backupDatabaseIfConfigured(): void {
  const syncPath = settings.get().feishuSyncPath;
  if (!syncPath) return;
  const destination = path.join(
    syncPath,
    "直播切片工作台备份",
    `workbench-${new Date().toISOString().slice(0, 10)}.sqlite`,
  );
  try {
    database.exportCopy(destination);
  } catch (error) {
    console.error("自动备份失败", error);
  }
}

const notifiedReminderKeys = new Set<string>();
function notifyDueReminders(): void {
  if (!Notification.isSupported()) return;
  const allPerformance = database.listPerformance();
  for (const publication of database.dueReminders()) {
    const ageDays = (Date.now() - new Date(publication.publishedAt).getTime()) / 86_400_000;
    const matching = allPerformance.filter(
      (item) => item.candidateId === publication.candidateId && item.platform === publication.platform,
    );
    const windows = [
      ...(ageDays >= 3 && !matching.some((item) => item.window === "day3") ? ["day3"] : []),
      ...(ageDays >= 7 && !matching.some((item) => item.window === "day7") ? ["day7"] : []),
    ];
    for (const window of windows) {
      const key = `${publication.candidateId}:${publication.platform}:${window}`;
      if (notifiedReminderKeys.has(key)) continue;
      notifiedReminderKeys.add(key);
      new Notification({
        title: "发布数据待回填",
        body: `有一条内容已到 ${window === "day3" ? "T+3" : "T+7"} 数据窗口，请回填表现`,
      }).show();
    }
  }
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  protocol.handle("local-media", (request) => localMediaResponse(request));
  try {
    const migration = migrateLegacyUserDataIfNeeded(app.getPath("userData"));
    if (migration.migrated) {
      console.info(
        `Migrated legacy userData from ${migration.sourceDir}: ${migration.copiedFiles.join(", ")}`,
      );
    }
  } catch (error) {
    console.warn("Legacy userData migration skipped:", error);
  }
  const binaries = resolveBundledFfmpeg();
  database = new DatabaseService(
    path.join(app.getPath("userData"), "workbench.sqlite"),
  );
  await database.initialize();
  settings = new SettingsService(
    database,
    app.getPath("userData"),
    binaries.ffmpeg,
    binaries.ffprobe,
  );
  const sourceRequest = createSourceFetch(
    (input, init) => net.fetch(input instanceof URL ? input.href : input, init),
    (input, init) => fetch(input, init),
  );
  feishu = new FeishuDriveService(settings, app.getPath("userData"), sourceRequest);
  textFeishuExporter = new TextFeishuExporter(database, feishu);
  const sourceCookies = async (url: string) => {
    const cookies = await session.defaultSession.cookies.get({ url });
    const value = cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
    return value || undefined;
  };
  sources = new SourceAdapterRegistry(sourceCookies, feishu, feishu, sourceRequest);
  const media = new MediaService(
    () => settings.get().ffmpegPath,
    () => settings.get().ffprobePath,
  );
  sampleLearning = new SampleLearningService(
    () => settings.get().ffmpegPath,
    () => settings.get().ffprobePath,
  );
  const modelConfig = async () => ({
    apiKey: settings.getApiKey(),
    baseUrl: settings.get().deepseekBaseUrl,
    model: settings.get().deepseekModel,
  });
  model = new DeepSeekModelAdapter(modelConfig, { request: (input, init) => net.fetch(input instanceof URL ? input.href : input, init) });
  teacherRulesService = new TeacherRulesService(database, model, feishu);
  teacherRulesService.seedDefaultsOnce();
  const tingwuAdapter = new TingwuSourceAdapter(sourceCookies, sourceRequest);
  textWorkbench = new TextWorkbench(
    database,
    new TextSources(tingwuAdapter, feishu, sourceCookies, sourceRequest),
    new DeepSeekModelAdapter(modelConfig, { request: (input, init) => net.fetch(input instanceof URL ? input.href : input, init) }),
    (settledJob) => {
      const payload = buildTextJobNotification(settledJob);
      if (payload && Notification.isSupported()) {
        const notice = new Notification({
          title: payload.title,
          body: payload.body,
        });
        notice.on("click", () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
          } else {
            createWindow();
          }
        });
        notice.show();
      }
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) {
        if (process.platform === "darwin") {
          app.dock?.bounce("informational");
        } else if (process.platform === "win32") {
          mainWindow.flashFrame(true);
        }
      }
      feishuReplayWatcher?.drainQueue();
    },
  );
  feishuReplayWatcher = new FeishuReplayWatcher(database, feishu, textWorkbench);
  feishuReplayWatcher.start();
  const resolveActiveBitableConfig = (): ResolvedBitableConfig => {
    const stored = database.getSetting<{
      schedule?: import("../shared/types").FeishuBitableTargetSpec;
      performance?: import("../shared/types").FeishuBitableTargetSpec;
    }>(FEISHU_BITABLE_TARGETS_SETTING_KEY, {});
    const schedule = stored.schedule?.appToken && stored.schedule?.tableId
      ? stored.schedule
      : {
          appToken: DEFAULT_FEISHU_BITABLE_CONFIG.appToken,
          tableId: DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableId,
          tableName: DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableName,
        };
    const perf = stored.performance?.appToken && stored.performance?.tableId
      ? stored.performance
      : {
          appToken: DEFAULT_FEISHU_BITABLE_CONFIG.appToken,
          tableId: DEFAULT_FEISHU_BITABLE_CONFIG.performanceTableId,
          tableName: DEFAULT_FEISHU_BITABLE_CONFIG.performanceTableName,
        };
    return {
      scheduleAppToken: schedule.appToken,
      scheduleTableId: schedule.tableId,
      scheduleTableName: schedule.tableName ?? DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableName,
      performanceAppToken: perf.appToken,
      performanceTableId: perf.tableId,
      performanceTableName: perf.tableName ?? DEFAULT_FEISHU_BITABLE_CONFIG.performanceTableName,
      transcriptFieldName: DEFAULT_FEISHU_BITABLE_CONFIG.transcriptFieldName,
      performanceEnabled: stored.performance?.enabled !== false,
    };
  };
  shareStorage = new ShareStorageService(settings);
  publisherService = new PublisherService(app.getPath("userData"), settings, feishu, {
    onNotify: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("publisher:update");
      }
    },
    getMainWindow: () => mainWindow && !mainWindow.isDestroyed() ? mainWindow : null,
    getBitableConfig: resolveActiveBitableConfig,
    shareStorage,
  });
  autoProductionService = new AutoProductionService(
    settings,
    feishu,
    textWorkbench,
    resolveActiveBitableConfig,
    tingwuAdapter,
    shareStorage,
    {
      getTeacherBeautyProfile: (teacherName) =>
        jianyingReviewService?.getTeacherBeautyProfile(teacherName) ?? null,
      onTasksChange: (tasks) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("auto-produce:tasks-update", tasks);
        }
      },
      onNotifyComplete: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("publisher:update");
        }
      },
    },
  );
  localMediaServer = new LocalMediaServer();
  shareStorage?.startKeepAlive();
  jianyingReviewService = new JianyingReviewService(
    database,
    settings,
    publisherService,
    shareStorage,
    localMediaServer,
  );
  jianyingReviewService.startBeautyWorkerIfEnabled();
  powerMonitor.on("suspend", () => {
    feishuReplayWatcher?.suspend();
  });
  powerMonitor.on("resume", () => {
    feishuReplayWatcher?.resume(20_000);
    setTimeout(() => {
      void shareStorage
        ?.ensureConnected({ allowReconnect: true, force: true })
        .catch(() => undefined);
    }, 4_500);
  });
  processor = new TaskProcessor(database, media, model, sources);
  exporter = new ExportService(database, media, model, settings);
  repairPersistedCandidateOpenings();
  const interruptedTasks = database.recoverInterruptedTasks();
  // Resume processing tasks automatically. The persisted checkpoint means a
  // restart continues from the last successful stage instead of re-downloading
  // or creating duplicate candidates. Export jobs remain reviewable and can be
  // started again explicitly because their destination may have changed.
  for (const task of interruptedTasks.filter((item) => item.status === "imported")) {
    void processor.enqueue(task.id).catch((error) => {
      console.error("恢复任务失败", error);
    });
  }
  registerIpc();
  await cleanupExpiredWork();
  backupDatabaseIfConfigured();
  setInterval(backupDatabaseIfConfigured, 6 * 60 * 60 * 1000).unref();
  if (!process.argv.includes("--smoke-test")) ensureWindowsDesktopShortcut();
  createWindow();
  app.on("activate", () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    else { mainWindow.show(); mainWindow.focus(); }
  });
});

app.on("window-all-closed", () => {
  feishuReplayWatcher?.stop();
  shareStorage?.stopKeepAlive();
  jianyingReviewService?.stopBeautyWorker();
  void publisherService?.shutdown();
  void localMediaServer?.close();
  database?.close();
  if (process.platform !== "darwin") app.quit();
});
