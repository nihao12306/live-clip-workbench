import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { app, dialog, nativeImage, shell, type BrowserWindow } from "electron";
import type {
  DownloadClipResult,
  DueSlotActionRequest,
  GeneratedPublishCopy,
  PublisherAccountView,
  PublisherBrowserSessionView,
  PublisherCheckView,
  PublisherPlatform,
  PublisherRunView,
  PublisherStateSnapshot,
  PublisherTeacherView,
  ReserveSlotsRequest,
  SchedulePublishItem,
  StartPublishRequest,
} from "../shared/publisher";
import { formatBeijingDateTimeInput } from "../shared/publisher";
import type { FeishuDriveService } from "./feishu-drive";
import type { SettingsService } from "./settings";
import type { ShareStorageService } from "./share-storage";
import type { ShareConnectionStatus } from "../shared/types";
import { computeNextPublishSlot, type ResolvedBitableConfig } from "./text-feishu-bitable";
import {
  copyFilesSafelyToDir,
  IMAGE_EXTENSIONS,
  resolveClipMediaFiles,
  VIDEO_EXTENSIONS,
} from "./publisher-media";

const nodeRequire = require;

interface PublisherCoreModules {
  JsonStore: new (file: string, initial: unknown) => {
    load(): Record<string, any>;
    update(mutator: (state: Record<string, any>) => void): void;
  };
  domain: Record<string, any>;
  managedAccounts: Record<string, any>;
  ManagedBrowsers: new (options: Record<string, any>) => Record<string, any>;
  ManagedPublisher: new (options: Record<string, any>) => Record<string, any>;
  buildManagedJob: (draft: any, state: any, inspectFile?: any) => any;
  startManagedPlan: (options: Record<string, any>) => { runs: any[]; batchId: string };
  loadPilotAccess: (options: Record<string, any>) => any;
  assertPilotAccess: (access: any, job: any) => void;
  inspectManagedResult: (options: Record<string, any>) => Promise<any>;
  workReference: (url: string, platform: string) => any;
}

interface RunMetaRecord {
  runId: string;
  batchId?: string;
  recordId: string;
  clipUid: string;
  contentCode: string;
  teacherName: string;
  title: string;
  platform: PublisherPlatform;
  scheduleAt?: string;
  scheduleMode?: "immediate" | "scheduled";
  syncedToFeishu?: boolean;
  syncedStatus?: string;
}

function readPlainText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          return String((item as Record<string, unknown>).text ?? (item as Record<string, unknown>).name ?? "");
        }
        return "";
      })
      .join("")
      .trim();
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (typeof obj.link === "string") return obj.link.trim();
    if (typeof obj.text === "string") return obj.text.trim();
    if (typeof obj.name === "string") return obj.name.trim();
    if (Array.isArray(obj.value)) return readPlainText(obj.value);
  }
  return "";
}

function readTimestampMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function readTagList(value: unknown): string[] {
  const raw = readPlainText(value);
  if (!raw) return [];
  return [...new Set(raw.split(/[\s,，;；#]+/).map((t) => t.trim()).filter(Boolean))].slice(0, 20);
}

function resolveVendorCoreDir(): string {
  const candidates = [
    path.join(process.resourcesPath ?? "", "publisher-core", "core"),
    path.join(app.getAppPath(), "vendor", "publisher-core", "core"),
    path.join(process.cwd(), "vendor", "publisher-core", "core"),
  ];
  const found = candidates.find((candidate) => candidate && fs.existsSync(candidate));
  if (!found) {
    throw new Error("未找到内置视频发布台核心模块（vendor/publisher-core）");
  }
  return found;
}

function loadPublisherCore(): PublisherCoreModules {
  const coreDir = resolveVendorCoreDir();
  return {
    JsonStore: nodeRequire(path.join(coreDir, "store.cjs")).JsonStore,
    domain: nodeRequire(path.join(coreDir, "domain.cjs")),
    managedAccounts: nodeRequire(path.join(coreDir, "accounts.cjs")),
    ManagedBrowsers: nodeRequire(path.join(coreDir, "managed-browser.cjs")).ManagedBrowsers,
    ManagedPublisher: nodeRequire(path.join(coreDir, "managed-publisher.cjs")).ManagedPublisher,
    buildManagedJob: nodeRequire(path.join(coreDir, "managed-publish-job.cjs")).buildManagedJob,
    startManagedPlan: nodeRequire(path.join(coreDir, "managed-plan.cjs")).startManagedPlan,
    loadPilotAccess: nodeRequire(path.join(coreDir, "pilot-access.cjs")).loadPilotAccess,
    assertPilotAccess: nodeRequire(path.join(coreDir, "pilot-access.cjs")).assertPilotAccess,
    inspectManagedResult: nodeRequire(path.join(coreDir, "managed-result.cjs")).inspectManagedResult,
    workReference: nodeRequire(path.join(coreDir, "managed-receipt.cjs")).workReference,
  };
}

function sanitizeFileSegment(value: string): string {
  return String(value || "")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

function formatPublishDisplay(ms?: number): string {
  if (!ms) return "未排时间";
  return formatBeijingDateTimeInput(ms).replace("T", " ");
}

function isSameBeijingDay(ms: number, nowMs = Date.now()): boolean {
  const a = new Date(ms + 8 * 3600_000);
  const b = new Date(nowMs + 8 * 3600_000);
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate()
  );
}

const SLOT_CN_NUMS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];

export class PublisherService {
  private readonly dataDir: string;
  private readonly runMetaPath: string;
  private readonly commonTagsPath: string;
  private readonly core: PublisherCoreModules;
  private readonly store: ReturnType<PublisherCoreModules["JsonStore"]["prototype"]["load"]> extends never ? never : InstanceType<PublisherCoreModules["JsonStore"]>;
  private readonly browsers: InstanceType<PublisherCoreModules["ManagedBrowsers"]>;
  private readonly managedPublisher: InstanceType<PublisherCoreModules["ManagedPublisher"]>;
  private readonly pilotAccess: any;
  private runMeta: Record<string, RunMetaRecord> = {};
  private commonTagsByTeacher: Record<string, string[]> = {};
  private scheduleItems: SchedulePublishItem[] = [];
  private lastSyncedAt?: string;
  private lastError?: string;
  private lastFeishuConnected = false;
  private lastShareStatus?: ShareConnectionStatus;
  private syncInFlight: Promise<PublisherStateSnapshot> | null = null;
  private readonly onNotify: () => void;
  private readonly getMainWindow: () => BrowserWindow | null;
  private readonly getBitableConfig: () => ResolvedBitableConfig;
  private readonly shareStorage?: ShareStorageService;

  constructor(
    userDataPath: string,
    private readonly settings: SettingsService,
    private readonly feishu: FeishuDriveService,
    options: {
      onNotify?: () => void;
      getMainWindow?: () => BrowserWindow | null;
      getBitableConfig: () => ResolvedBitableConfig;
      shareStorage?: ShareStorageService;
    },
  ) {
    this.dataDir = path.join(userDataPath, "publisher");
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    this.runMetaPath = path.join(this.dataDir, "run-meta.json");
    this.commonTagsPath = path.join(this.dataDir, "common-tags.json");
    this.loadRunMeta();
    this.loadCommonTags();
    this.onNotify = options.onNotify ?? (() => {});
    this.getMainWindow = options.getMainWindow ?? (() => null);
    this.getBitableConfig = options.getBitableConfig;
    this.shareStorage = options.shareStorage;

    this.core = loadPublisherCore();
    this.store = new this.core.JsonStore(
      path.join(this.dataDir, "library.json"),
      this.core.domain.emptyState(),
    );
    this.core.domain.checkState(this.store.load());
    this.core.managedAccounts.ensureAccountState(this.store);
    const currentState = this.store.load();
    if (!currentState.accountEnvironmentVersion) {
      this.store.update((state) => {
        state.accountEnvironmentVersion = 2;
      });
    }
    this.core.domain.recoverRuns(this.store);

    this.pilotAccess = this.core.loadPilotAccess({
      productionEnabled: true,
      isPackaged: app.isPackaged,
      file: path.join(this.dataDir, "pilot-access.json"),
    });

    const handleCoreUpdate = (event: any) => {
      if (event?.type === "run" && event.run) {
        void this.maybeSyncRunBackToFeishu(event.run);
      }
      this.onNotify();
    };

    const buildPilotJob = (draft: any, state: any) => {
      const job = this.core.buildManagedJob(draft, state);
      this.core.assertPilotAccess(this.pilotAccess, job);
      return job;
    };

    this.browsers = new this.core.ManagedBrowsers({
      store: this.store,
      profilesRoot: path.join(this.dataDir, "browser-profiles"),
      diagnosticsRoot: path.join(this.dataDir, "connection-diagnostics"),
      onUpdate: handleCoreUpdate,
    });

    this.managedPublisher = new this.core.ManagedPublisher({
      store: this.store,
      appVersion: app.getVersion(),
      onUpdate: handleCoreUpdate,
      buildJob: buildPilotJob,
      getExecutor: async (job: any) => {
        const refreshed = buildPilotJob(job.draft, this.store.load());
        if (refreshed.fingerprint !== job.fingerprint) {
          throw new Error("开始执行前任务或账号绑定已改变。");
        }
        return this.browsers.publisherFor(refreshed, {
          diagnosticsRoot: path.join(this.dataDir, "live-diagnostics", job.fingerprint),
          onVerifyFiles: async (input: any) => {
            const latest = buildPilotJob(input.draft, this.store.load());
            if (latest.fingerprint !== job.fingerprint) {
              throw new Error("素材或账号绑定已改变，已停止真实操作。");
            }
          },
        });
      },
    });
  }

  private loadRunMeta(): void {
    try {
      if (!fs.existsSync(this.runMetaPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.runMetaPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        this.runMeta = parsed as Record<string, RunMetaRecord>;
      }
    } catch {
      this.runMeta = {};
    }
  }

  private saveRunMeta(): void {
    try {
      const tmp = `${this.runMetaPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.runMeta, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.runMetaPath);
    } catch {
      // Non-fatal; run state remains inside library.json.
    }
  }

  private loadCommonTags(): void {
    try {
      if (!fs.existsSync(this.commonTagsPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.commonTagsPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        this.commonTagsByTeacher = parsed as Record<string, string[]>;
      }
    } catch {
      this.commonTagsByTeacher = {};
    }
  }

  private saveCommonTagsFile(): void {
    try {
      const tmp = `${this.commonTagsPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.commonTagsByTeacher, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.commonTagsPath);
    } catch {
      // Ignore non-fatal tag cache write failure.
    }
  }

  saveTeacherCommonTags(teacher: string, tags: string[]): PublisherStateSnapshot {
    const key = String(teacher || "").trim();
    if (!key) return this.buildStateSnapshot();
    const cleaned = [...new Set(tags.map((t) => String(t || "").replace(/^#+/, "").trim()).filter(Boolean))].slice(0, 30);
    this.commonTagsByTeacher[key] = cleaned;
    this.saveCommonTagsFile();
    this.onNotify();
    return this.buildStateSnapshot();
  }

  async generateCopyWithAi(input: {
    teacher: string;
    title: string;
    transcript?: string;
  }): Promise<GeneratedPublishCopy> {
    const title = String(input.title || "").trim();
    const teacher = String(input.teacher || "").trim();
    const transcript = String(input.transcript || "").trim().slice(0, 1500);
    const saved = this.commonTagsByTeacher[teacher] ?? [];

    const fallbackTags = [...new Set([
      ...saved.slice(0, 2),
      ...(title.includes("校招") || transcript.includes("校招") ? ["校招", "大学生就业"] : []),
      ...(title.includes("法学") || transcript.includes("法学") ? ["法学专业", "考研法学"] : []),
      ...(title.includes("文科") || transcript.includes("文科") ? ["文科生"] : []),
      "升学规划",
      "志愿填报",
      "职场干货",
    ])].slice(0, 5);
    const fallbackDesc = `${title}${teacher ? `｜${teacher}干货拆解` : ""}，建议家长和同学先收藏再细看。`;

    const apiKey = this.settings.getApiKey();
    if (!apiKey) {
      return { description: fallbackDesc, tags: fallbackTags, source: "fallback" };
    }

    try {
      const cfg = this.settings.get();
      const baseUrl = (cfg.deepseekBaseUrl || "https://api.deepseek.com").replace(/\/+$/, "");
      const url = baseUrl.endsWith("/chat/completions") ? baseUrl : `${baseUrl}/chat/completions`;
      const response = await fetch(url, {
        method: "POST",
        signal: AbortSignal.timeout(20_000),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.deepseekModel || "deepseek-chat",
          temperature: 0.4,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content:
                "你是升学与就业短视频运营专家。根据切片标题与口播文字稿，输出严格 JSON：{\"description\":\"不超过80字的吸引人短视频简介，不带话题#号\",\"tags\":[\"3到5个精准中文短话题，不带#号，每词2-8字\"]}。",
            },
            {
              role: "user",
              content: `老师：${teacher || "升学老师"}\n标题：${title}\n口播文字稿：${transcript || "无"}\n参考常用标签：${saved.slice(0, 6).join("、") || "无"}`,
            },
          ],
        }),
      });
      if (!response.ok) {
        return { description: fallbackDesc, tags: fallbackTags, source: "fallback" };
      }
      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const raw = payload.choices?.[0]?.message?.content?.trim() || "";
      const parsed = JSON.parse(raw) as { description?: unknown; tags?: unknown };
      const description = String(parsed.description ?? "").trim().slice(0, 160) || fallbackDesc;
      const tags = Array.isArray(parsed.tags)
        ? [...new Set(parsed.tags.map((t) => String(t ?? "").replace(/^#+/, "").trim()).filter(Boolean))].slice(0, 6)
        : fallbackTags;
      return {
        description,
        tags: tags.length > 0 ? tags : fallbackTags,
        source: "ai",
      };
    } catch {
      return { description: fallbackDesc, tags: fallbackTags, source: "fallback" };
    }
  }

  async reserveScheduleSlots(input: ReserveSlotsRequest): Promise<{
    createdCount: number;
    labels: string[];
    state: PublisherStateSnapshot;
  }> {
    const teacher = String(input.teacher || "").trim();
    const count = Math.max(1, Math.min(7, Math.floor(Number(input.count) || 3)));
    if (!teacher) throw new Error("请先选择要提前占坑的老师");
    if (!(await this.feishu.getStatus()).connected) {
      throw new Error("请先在「本地设置」完成飞书授权");
    }
    const cfg = this.getBitableConfig();
    const existing = await this.feishu.listBitableRecords(cfg.scheduleAppToken, cfg.scheduleTableId);
    const simulated = [...existing];
    const labels: string[] = [];

    for (let i = 0; i < count; i += 1) {
      const slot = computeNextPublishSlot(simulated, teacher, [], Date.now(), { fallbackDaily: true });
      if (!slot) break;
      const slotTitle = `【占坑】切片${SLOT_CN_NUMS[i] ?? String(i + 1)}`;
      const fields: Record<string, unknown> = {
        出镜老师: teacher,
        内容类型: "切片",
        视频标题: slotTitle,
        排期占用状态: "已占坑",
        计划发布时间: slot.publishMs,
      };
      const created = await this.feishu.createBitableRecord(
        cfg.scheduleAppToken,
        cfg.scheduleTableId,
        fields,
      );
      simulated.push({ record_id: created.record_id, fields });
      labels.push(`${slotTitle}（${slot.formattedDate}）`);
    }

    const state = await this.syncScheduleFromFeishu();
    return { createdCount: labels.length, labels, state };
  }

  async handleDueMissingSlot(input: DueSlotActionRequest): Promise<PublisherStateSnapshot> {
    if (!input.recordId) throw new Error("缺少排期记录编号");
    if (!(await this.feishu.getStatus()).connected) {
      throw new Error("请先在「本地设置」完成飞书授权");
    }
    const cfg = this.getBitableConfig();
    const item = this.scheduleItems.find((i) => i.recordId === input.recordId);
    const fields: Record<string, unknown> = {};
    if (input.action === "defer_1d") {
      const baseMs = item?.publishTimeMs ?? Date.now();
      fields["计划发布时间"] = baseMs + 24 * 3600_000;
    } else if (input.action === "mark_urgent") {
      fields["备注"] = "【当天缺片·已标加急】";
    } else if (input.action === "cancel_slot") {
      fields["排期占用状态"] = "已取消";
    }
    await this.feishu.updateBitableRecord(
      cfg.scheduleAppToken,
      cfg.scheduleTableId,
      input.recordId,
      fields,
    );
    return this.syncScheduleFromFeishu();
  }

  private readImageDimensions(filePath: string): { width: number; height: number } | null {
    try {
      const img = nativeImage.createFromPath(filePath);
      if (img.isEmpty()) return null;
      const size = img.getSize();
      return size.width > 0 && size.height > 0 ? size : null;
    } catch {
      return null;
    }
  }

  private registerAssetFile(rawPath: string, forcedKind?: "video" | "landscape" | "portrait"): any {
    if (!rawPath || !fs.existsSync(rawPath)) {
      throw new Error(`找不到素材文件：${rawPath || "未提供路径"}`);
    }
    const realPath = fs.realpathSync(rawPath);
    const ext = path.extname(realPath).toLowerCase();
    const isVideo = VIDEO_EXTENSIONS.has(ext);
    const isImage = IMAGE_EXTENSIONS.has(ext);
    if (!isVideo && !isImage) {
      throw new Error(`不支持的素材格式：${path.basename(realPath)}`);
    }
    const stat = fs.statSync(realPath);
    if (!stat.isFile() || stat.size <= 0) {
      throw new Error(`素材文件为空或不可读：${path.basename(realPath)}`);
    }
    let kind: "video" | "landscape" | "portrait" = forcedKind ?? (isVideo ? "video" : "portrait");
    let sizeMeta: { width: number; height: number } | null = null;
    if (isImage) {
      sizeMeta = this.readImageDimensions(realPath);
      if (!sizeMeta) {
        throw new Error(`无法读取封面图片尺寸：${path.basename(realPath)}`);
      }
      if (!forcedKind) {
        kind = sizeMeta.width >= sizeMeta.height ? "landscape" : "portrait";
      }
    }
    const id = randomUUID();
    const asset: Record<string, any> = {
      id,
      kind,
      path: realPath,
      name: path.basename(realPath),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      url: `asset://local/${id}`,
    };
    if (sizeMeta) Object.assign(asset, sizeMeta);
    this.store.update((state) => {
      state.assets.push(asset);
    });
    return asset;
  }

  private getShareRootPath(): string {
    return String(this.settings.get().clipShareRootPath ?? "").trim();
  }

  async getState(): Promise<PublisherStateSnapshot> {
    try {
      this.lastFeishuConnected = (await this.feishu.getStatus()).connected;
    } catch {
      this.lastFeishuConnected = false;
    }
    if (this.shareStorage) {
      this.lastShareStatus = await this.shareStorage.ensureConnected({
        allowReconnect: true,
        force: false,
      });
    }
    return this.buildStateSnapshot();
  }

  private buildStateSnapshot(): PublisherStateSnapshot {
    const currentSettings = this.settings.get();
    const shareRootPath = String(currentSettings.clipShareRootPath ?? "").trim();
    const shareRemoteUrl = String(currentSettings.clipShareRemoteUrl ?? "").trim();
    const shareRootExists = Boolean(
      shareRootPath &&
        (this.shareStorage
          ? this.lastShareStatus?.connected === true
          : fs.existsSync(shareRootPath)),
    );
    const state = this.store.load();
    const browserData = this.browsers.snapshot();

    const refreshedItems = this.scheduleItems.map((item) => {
      const media = shareRootExists
        ? resolveClipMediaFiles({
            shareRootPath,
            relativePathHint: item.relativePathHint,
            contentCode: item.contentCode,
            clipUid: item.clipUid,
            teacher: item.teacher,
            title: item.title,
            publishTimeMs: item.publishTimeMs,
            readImageSize: (fp) => this.readImageDimensions(fp),
          })
        : item.media;
      const doneOrCanceled =
        item.scheduleStatus === "已取消" ||
        item.douyinStatus === "已发布" ||
        item.douyinStatus === "已定时" ||
        item.tencentStatus === "已发布" ||
        item.tencentStatus === "已定时";
      const isDueTodayMissingMedia = Boolean(
        item.publishTimeMs &&
        isSameBeijingDay(item.publishTimeMs) &&
        !media.videoPath &&
        !doneOrCanceled,
      );
      return { ...item, media, isDueTodayMissingMedia };
    });

    const runs: PublisherRunView[] = (state.runs || [])
      .filter((r: any) => r.mode === "managed_prepare")
      .slice(0, 60)
      .map((r: any) => {
        const meta = this.runMeta[r.id];
        return {
          id: r.id,
          requestId: r.requestId,
          batchId: meta?.batchId,
          platform: r.platform,
          accountId: r.accountId,
          teacherId: r.teacherId,
          status: r.status,
          progress: r.progress,
          detail: r.detail || r.step || "",
          error: r.error || "",
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          schedule: r.schedule || r.snapshot?.schedule,
          recordId: meta?.recordId,
          clipUid: meta?.clipUid,
          contentCode: meta?.contentCode,
          title: meta?.title || r.snapshot?.common?.title || "",
          workId: r.result?.workId || "",
          workUrl: r.result?.workUrl || "",
          events: (r.events || []).slice(-12).map((e: any) => ({
            at: e.at,
            status: e.status,
            message: e.message || e.detail || "",
          })),
        };
      });

    return {
      shareRootPath,
      shareRootExists,
      shareRemoteUrl,
      shareStatus: this.lastShareStatus,
      browserAvailability: browserData.browserAvailability || [],
      teachers: (state.teachers || []).map((t: any): PublisherTeacherView => ({
        id: t.id,
        name: t.name,
        defaultPlatforms: t.defaultPlatforms || [],
      })),
      accounts: (state.accounts || []).map((a: any): PublisherAccountView => ({
        id: a.id,
        teacherId: a.teacherId || "",
        platform: a.platform,
        label: a.label,
        status: a.status,
        browserEnvironmentId: a.browserEnvironmentId,
        binding: a.binding,
      })),
      browserSessions: (browserData.browserSessions || {}) as Record<string, PublisherBrowserSessionView>,
      browserChecks: (browserData.browserChecks || {}) as Record<string, PublisherCheckView>,
      runs,
      scheduleItems: refreshedItems,
      commonTagsByTeacher: { ...this.commonTagsByTeacher },
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError,
      feishuConnected: this.lastFeishuConnected,
    };
  }

  async setShareRoot(folderPath: string): Promise<PublisherStateSnapshot> {
    const trimmed = String(folderPath || "").trim();
    const detectedRemote =
      trimmed && this.shareStorage
        ? await this.shareStorage.detectRemoteUrl(trimmed)
        : "";
    this.settings.save({
      clipShareRootPath: trimmed,
      ...(detectedRemote ? { clipShareRemoteUrl: detectedRemote } : {}),
    });
    if (this.shareStorage) {
      this.lastShareStatus = await this.shareStorage.ensureConnected({
        allowReconnect: false,
      });
    }
    if (this.scheduleItems.length > 0 && trimmed && fs.existsSync(trimmed)) {
      this.scheduleItems = this.scheduleItems.map((item) => ({
        ...item,
        media: resolveClipMediaFiles({
          shareRootPath: trimmed,
          relativePathHint: item.relativePathHint,
          contentCode: item.contentCode,
          clipUid: item.clipUid,
          teacher: item.teacher,
          title: item.title,
          publishTimeMs: item.publishTimeMs,
          readImageSize: (fp) => this.readImageDimensions(fp),
        }),
      }));
    }
    this.onNotify();
    return this.buildStateSnapshot();
  }

  async syncScheduleFromFeishu(): Promise<PublisherStateSnapshot> {
    if (this.syncInFlight) return this.syncInFlight;
    this.syncInFlight = this.doSyncSchedule().finally(() => {
      this.syncInFlight = null;
    });
    return this.syncInFlight;
  }

  private async doSyncSchedule(): Promise<PublisherStateSnapshot> {
    try {
      if (!(await this.feishu.getStatus()).connected) {
        this.lastFeishuConnected = false;
        this.lastError = "请先在「本地设置」完成飞书授权，再刷新排期队列。";
        this.onNotify();
        return this.buildStateSnapshot();
      }
      this.lastFeishuConnected = true;
      const cfg = this.getBitableConfig();
      const records = await this.feishu.listBitableRecords(
        cfg.scheduleAppToken,
        cfg.scheduleTableId,
      );
      if (this.shareStorage) {
        this.lastShareStatus = await this.shareStorage.ensureConnected({
          allowReconnect: true,
          force: true,
        });
      }
      const shareRootPath = this.getShareRootPath();
      const shareRootExists = Boolean(
        shareRootPath &&
          (this.shareStorage
            ? this.lastShareStatus?.connected === true
            : fs.existsSync(shareRootPath)),
      );
      const items: SchedulePublishItem[] = [];

      for (const row of records) {
        const f = row.fields || {};
        const contentType = readPlainText(f["内容类型"]);
        if (contentType && !contentType.includes("切片")) continue;
        const title = readPlainText(f["视频标题"]);
        const teacher = readPlainText(f["出镜老师"]);
        if (!title && !teacher) continue;

        const clipUid = readPlainText(f["clip_uid"]);
        const contentCode = readPlainText(f["内容编号"]);
        const publishTimeMs = readTimestampMs(f["计划发布时间"]);
        const relativePathHint = readPlainText(f["成片相对路径"] ?? f["相对路径"] ?? "");
        const legacyLocalDir = readPlainText(f["本地素材目录"]);

        const media = shareRootExists
          ? resolveClipMediaFiles({
              shareRootPath,
              relativePathHint,
              contentCode,
              clipUid,
              teacher,
              title,
              publishTimeMs,
              readImageSize: (fp) => this.readImageDimensions(fp),
            })
          : {};

        const scheduleStatus = readPlainText(f["排期占用状态"]);
        const douyinStatus = readPlainText(f["抖音发布状态"]);
        const tencentStatus = readPlainText(f["视频号发布状态"]);
        const isPlaceholderSlot =
          !clipUid && (scheduleStatus === "已占坑" || /^【占坑】|^切片[一二三四五六七八九十\d]+$/.test(title));
        const doneOrCanceled =
          scheduleStatus === "已取消" ||
          douyinStatus === "已发布" ||
          douyinStatus === "已定时" ||
          tencentStatus === "已发布" ||
          tencentStatus === "已定时";

        items.push({
          recordId: row.record_id,
          clipUid,
          contentCode,
          teacher,
          title,
          description: readPlainText(f["视频简介"] ?? f["私域推荐文案"] ?? ""),
          transcript: readPlainText(f["文字稿"]),
          tags: readTagList(f["话题标签"]),
          publishTimeMs,
          publishTimeLabel: formatPublishDisplay(publishTimeMs),
          scheduleStatus,
          clipProgress: readPlainText(f["剪辑进度"]),
          douyinStatus,
          tencentStatus,
          xhsStatus: readPlainText(f["小红书状态"]),
          douyinWorkId: readPlainText(f["抖音作品ID"]),
          tencentWorkId: readPlainText(f["视频号作品ID"]),
          docUrl: readPlainText(f["文档链接"]),
          relativePathHint,
          legacyLocalDir,
          isPlaceholderSlot,
          isDueTodayMissingMedia: Boolean(
            publishTimeMs && isSameBeijingDay(publishTimeMs) && !media.videoPath && !doneOrCanceled,
          ),
          media,
        });
      }

      // Sort: items with local matched video first, then upcoming publish time, then newest.
      items.sort((a, b) => {
        const aReady = a.media.videoPath ? 0 : 1;
        const bReady = b.media.videoPath ? 0 : 1;
        if (aReady !== bReady) return aReady - bReady;
        const aTime = a.publishTimeMs ?? Number.MAX_SAFE_INTEGER;
        const bTime = b.publishTimeMs ?? Number.MAX_SAFE_INTEGER;
        if (aTime !== bTime) return aTime - bTime;
        return b.recordId.localeCompare(a.recordId);
      });

      this.scheduleItems = items;
      this.lastSyncedAt = new Date().toISOString();
      this.lastError = undefined;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
    }
    this.onNotify();
    return this.buildStateSnapshot();
  }

  ensureAccount(input: {
    teacherName: string;
    platform: PublisherPlatform;
    label?: string;
  }): PublisherStateSnapshot {
    const teacherName = String(input.teacherName || "").trim();
    if (!teacherName) throw new Error("请填写老师名称");
    const state = this.store.load();
    let teacher = (state.teachers || []).find(
      (t: any) => String(t.name || "").trim() === teacherName,
    );
    if (!teacher) {
      teacher = this.core.managedAccounts.saveTeacher(this.store, {
        name: teacherName,
        defaultPlatforms: [input.platform],
      });
    }
    const existingAccount = (this.store.load().accounts || []).find(
      (a: any) => a.teacherId === teacher.id && a.platform === input.platform,
    );
    if (!existingAccount) {
      const label =
        input.label?.trim() ||
        `${teacherName}-${input.platform === "douyin" ? "抖音" : input.platform === "tencent" ? "视频号" : input.platform}`;
      this.core.managedAccounts.saveManagedAccount(this.store, {
        teacherId: teacher.id,
        platform: input.platform,
        label,
      });
    }
    this.onNotify();
    return this.buildStateSnapshot();
  }

  async openAccountBrowser(accountId: string): Promise<PublisherBrowserSessionView> {
    const view = await this.browsers.open({ accountId });
    this.onNotify();
    return view as PublisherBrowserSessionView;
  }

  async confirmAccountBinding(accountId: string): Promise<PublisherStateSnapshot> {
    await this.browsers.confirm(accountId);
    this.onNotify();
    return this.buildStateSnapshot();
  }

  async inspectAccount(accountId: string): Promise<PublisherCheckView> {
    const result = await this.browsers.inspect(accountId);
    this.onNotify();
    return result as PublisherCheckView;
  }

  async closeAccountBrowser(accountId: string): Promise<PublisherStateSnapshot> {
    await this.browsers.close(accountId);
    this.onNotify();
    return this.buildStateSnapshot();
  }

  async unbindAccount(accountId: string): Promise<PublisherStateSnapshot> {
    await this.browsers.unbind(accountId);
    this.onNotify();
    return this.buildStateSnapshot();
  }

  async startPublish(input: StartPublishRequest): Promise<{ batchId: string; runs: PublisherRunView[] }> {
    if (!input.platforms?.length) throw new Error("请至少勾选一个要发布的平台");
    if (!input.videoPath) throw new Error("请先确保已匹配到成片视频文件");
    if (!fs.existsSync(input.videoPath) && this.shareStorage) {
      this.lastShareStatus = await this.shareStorage.ensureConnected({
        allowReconnect: true,
        force: true,
      });
      if (!fs.existsSync(input.videoPath) && this.lastShareStatus && !this.lastShareStatus.connected) {
        throw new Error(this.lastShareStatus.message);
      }
    }

    const state = this.store.load();
    const teacherName = String(input.teacherName || "").trim();
    const teacher = (state.teachers || []).find(
      (t: any) => String(t.name || "").trim() === teacherName,
    );
    if (!teacher) {
      throw new Error(`请先在本机发布账号中添加「${teacherName || "该老师"}」的平台账号并扫码绑定`);
    }

    const videoAsset = this.registerAssetFile(input.videoPath, "video");
    const landscapeAsset = input.landscapeCoverPath
      ? this.registerAssetFile(input.landscapeCoverPath, "landscape")
      : null;
    const portraitAsset = input.portraitCoverPath
      ? this.registerAssetFile(input.portraitCoverPath, "portrait")
      : null;

    const latestState = this.store.load();
    const targets = input.platforms.map((platform) => {
      const accountId =
        input.accountIds?.[platform] ||
        (latestState.accounts || []).find(
          (a: any) => a.teacherId === teacher.id && a.platform === platform && a.status === "bound",
        )?.id ||
        "";
      if (!accountId) {
        const label = platform === "douyin" ? "抖音" : platform === "tencent" ? "视频号" : platform;
        throw new Error(`请先为「${teacher.name}」扫码绑定${label}账号`);
      }
      return {
        platform,
        enabled: true,
        accountId,
        inherit: true,
        ...(platform === "douyin"
          ? { specialSettings: { visibility: input.douyinVisibility || "public" } }
          : {}),
        ...(platform === "tencent" ? { location: { mode: "none", name: "" } } : {}),
        declaration: { mode: "inherit", required: false, text: "" },
        collection: { required: false, name: "" },
      };
    });

    const draft = this.core.domain.saveDraft(this.store, {
      name: `${input.contentCode || input.title}`.slice(0, 120),
      teacherId: teacher.id,
      schedule:
        input.scheduleMode === "scheduled"
          ? { mode: "scheduled", at: input.scheduleAt, timeZone: "Asia/Shanghai" }
          : { mode: "immediate", at: "", timeZone: "Asia/Shanghai" },
      video: videoAsset,
      covers: {
        landscape: landscapeAsset,
        portrait: portraitAsset,
      },
      common: {
        title: input.title,
        description: input.description || "",
        tags: input.tags || [],
      },
      sharedDeclaration: { intent: "none" },
      targets,
    });

    const planState = this.store.load();
    const jobs = input.platforms.map((platform) =>
      this.core.buildManagedJob(
        {
          ...draft,
          targets: draft.targets.map((t: any) => ({ ...t, enabled: t.platform === platform })),
        },
        planState,
      ),
    );
    const fingerprint = this.core.domain.snapshotHash({
      jobs: jobs.map((j: any) => ({ platform: j.platform, fingerprint: j.fingerprint })),
    });
    const requestId = `pub_${randomUUID().replace(/-/g, "").slice(0, 24)}`;

    const started = this.core.startManagedPlan({
      draft,
      fingerprint,
      requestId,
      executionMode: "automatic",
      authorization: { action: "publish", fingerprint },
      store: this.store,
      publisher: this.managedPublisher,
    });

    for (const run of started.runs) {
      this.runMeta[run.id] = {
        runId: run.id,
        batchId: started.batchId,
        recordId: input.recordId,
        clipUid: input.clipUid,
        contentCode: input.contentCode,
        teacherName: teacher.name,
        title: input.title,
        platform: run.platform,
        scheduleAt: input.scheduleAt,
        scheduleMode: input.scheduleMode,
      };
    }
    if (input.tags?.length && teacher.name) {
      const merged = [...new Set([...input.tags, ...(this.commonTagsByTeacher[teacher.name] ?? [])])].slice(0, 20);
      this.commonTagsByTeacher[teacher.name] = merged;
      this.saveCommonTagsFile();
    }
    this.saveRunMeta();
    this.onNotify();

    return {
      batchId: started.batchId,
      runs: started.runs.map((r: any) => ({
        id: r.id,
        requestId: r.requestId,
        batchId: started.batchId,
        platform: r.platform,
        accountId: r.accountId,
        teacherId: r.teacherId,
        status: r.status,
        progress: r.progress,
        detail: r.detail || r.step || "",
        error: r.error || "",
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        schedule: r.schedule,
        recordId: input.recordId,
        clipUid: input.clipUid,
        contentCode: input.contentCode,
        title: input.title,
        events: [],
      })),
    };
  }

  private async maybeSyncRunBackToFeishu(run: any): Promise<void> {
    if (!run?.id || !["submitted", "awaiting_verification"].includes(run.status)) return;
    const meta = this.runMeta[run.id];
    if (!meta || !meta.recordId || !(await this.feishu.getStatus()).connected) return;
    const desiredStatus =
      run.status === "submitted"
        ? meta.scheduleMode === "scheduled"
          ? "已定时"
          : "已发布"
        : "待核查";
    if (meta.syncedToFeishu && meta.syncedStatus === desiredStatus) return;

    try {
      const cfg = this.getBitableConfig();
      const fields: Record<string, unknown> = {};
      if (meta.platform === "douyin") {
        fields["抖音发布状态"] = desiredStatus;
        if (run.result?.workId) fields["抖音作品ID"] = String(run.result.workId);
      } else if (meta.platform === "tencent") {
        fields["视频号发布状态"] = desiredStatus;
        if (run.result?.workId) fields["视频号作品ID"] = String(run.result.workId);
      }
      if (meta.scheduleMode === "scheduled" && meta.scheduleAt) {
        const parsed = Date.parse(`${meta.scheduleAt}:00+08:00`);
        if (Number.isFinite(parsed)) {
          fields["计划发布时间"] = parsed;
        }
      }
      if (Object.keys(fields).length === 0) return;
      await this.feishu.updateBitableRecord(
        cfg.scheduleAppToken,
        cfg.scheduleTableId,
        meta.recordId,
        fields,
      );
      meta.syncedToFeishu = true;
      meta.syncedStatus = desiredStatus;
      this.saveRunMeta();
      const target = this.scheduleItems.find((i) => i.recordId === meta.recordId);
      if (target) {
        if (meta.platform === "douyin") target.douyinStatus = desiredStatus;
        if (meta.platform === "tencent") target.tencentStatus = desiredStatus;
      }
      this.onNotify();
    } catch (error) {
      console.warn("回标排期表失败（不影响发布任务本身）：", error);
    }
  }

  async cancelRun(runId: string): Promise<PublisherStateSnapshot> {
    await this.managedPublisher.stop(runId);
    this.onNotify();
    return this.buildStateSnapshot();
  }

  async inspectRunResult(runId: string): Promise<PublisherStateSnapshot> {
    await this.core.inspectManagedResult({
      id: runId,
      store: this.store,
      onUpdate: (event: any) => {
        if (event?.type === "run" && event.run) {
          void this.maybeSyncRunBackToFeishu(event.run);
        }
        this.onNotify();
      },
      trackOperation: (id: string, operation: Promise<any>) =>
        this.managedPublisher.trackExternalOperation(id, operation),
      checkAccess: (job: any) => {
        this.core.assertPilotAccess(this.pilotAccess, job);
        this.managedPublisher.assertAccountAvailable(job, runId);
      },
      getReader: (job: any) =>
        this.browsers.publisherFor(job, {
          diagnosticsRoot: path.join(this.dataDir, "live-diagnostics", job.fingerprint),
          onVerifyFiles: async () => {},
        }),
    });
    this.onNotify();
    return this.buildStateSnapshot();
  }

  async openWorkUrl(runId: string): Promise<void> {
    const run = (this.store.load().runs || []).find((r: any) => r.id === runId);
    const ref = this.core.workReference(run?.result?.workUrl, run?.platform || "douyin");
    if (!ref || ref.workId !== run?.result?.workId) {
      throw new Error("原记录暂无可靠的作品链接，请先点「核查作品」");
    }
    await shell.openExternal(ref.workUrl);
  }

  async downloadClipToLocal(input: {
    contentCode?: string;
    title: string;
    videoPath?: string;
    landscapeCoverPath?: string;
    portraitCoverPath?: string;
  }): Promise<DownloadClipResult> {
    const candidates = [
      input.videoPath,
      input.portraitCoverPath,
      input.landscapeCoverPath,
    ].filter((p): p is string => Boolean(p));
    if (candidates.length > 0 && !candidates.some((p) => fs.existsSync(p)) && this.shareStorage) {
      this.lastShareStatus = await this.shareStorage.ensureConnected({
        allowReconnect: true,
        force: true,
      });
    }
    const sources = candidates.filter((p) => fs.existsSync(p));
    if (sources.length === 0) {
      const reason =
        this.lastShareStatus && !this.lastShareStatus.connected
          ? this.lastShareStatus.message
          : "当前切片尚未匹配到本地/共享盘文件，请先确认共享盘已连接";
      throw new Error(reason);
    }
    const win = this.getMainWindow();
    const defaultFolder = path.join(
      app.getPath("downloads"),
      sanitizeFileSegment(`切片_${input.contentCode || input.title}`),
    );
    const dialogOptions = {
      title: "选择「下载到本地」保存文件夹（默认取消将不复制）",
      defaultPath: app.getPath("downloads"),
      properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory">,
    };
    const choice = win
      ? await dialog.showOpenDialog(win, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (choice.canceled || !choice.filePaths[0]) {
      return { canceled: true, copiedFiles: [] };
    }
    const targetDir = path.join(
      choice.filePaths[0],
      sanitizeFileSegment(`切片_${input.contentCode || input.title}`) || defaultFolder,
    );
    const copiedFiles = copyFilesSafelyToDir(sources, targetDir);
    if (copiedFiles.length > 0) {
      void shell.openPath(targetDir);
    }
    return { canceled: false, folderPath: targetDir, copiedFiles };
  }

  async shutdown(): Promise<void> {
    try {
      await this.managedPublisher?.shutdown();
    } catch {
      // Ignore shutdown cleanup errors.
    }
    try {
      await this.browsers?.closeAll();
    } catch {
      // Ignore browser cleanup errors.
    }
  }
}
