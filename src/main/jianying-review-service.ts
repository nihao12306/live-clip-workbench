import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { shell } from "electron";
import type {
  ApplyJianyingBeautyInput,
  BeautyWorkerState,
  JianyingBeautyJobStatus,
  JianyingClientStatus,
  JianyingReviewPatchV1,
  PollJianyingTaskInput,
  PollJianyingTaskResult,
  PreviewCoverCutoutInput,
  PreviewCoverCutoutResult,
  RerenderReviewClipInput,
  RerenderReviewClipResult,
  RerenderReviewCoversInput,
  RerenderReviewCoversResult,
  ReviewAiEditInput,
  ReviewAiEditResult,
  ReviewAssetSourceItem,
  ReviewBackdropOption,
  ReviewContext,
  ReviewCoverState,
  ReviewEditableProject,
  ReviewWordTiming,
  SubmitJianyingResult,
  TeacherBeautyProfile,
} from "../shared/jianying-review";
import { ReviewJobs } from "./review-jobs";
import {
  listKnownCrestNames,
  teacherPortraits,
  storeTeacherPortrait,
  listAvailableBackdrops,
  scanSharedAssetWhitelist,
} from "./asset-library";
import { launchCrossPlatformChromium, resolveFfmpegBin, resolveFfprobeBin } from "./auto-production";
import { resolveLiveClipAssetsDir } from "./auto-production-visuals";
import {
  cutoutPersonCrossPlatformInBrowser,
  cutoutPersonWithWhiteOutline,
} from "./auto-production-cover";
import { defaultTopTitleSpec, type LiveClipProjectData } from "./auto-production-liveclip";
import {
  resolveJianyingMcpEndpoint,
  runJianyingMcpBeautyOnBase,
} from "./jianying-mcp-client";
import { runReviewAiEdit } from "./review-ai-agent";
import {
  rerenderReviewClipInPlace,
  rerenderReviewCoversInPlace,
  type ReviewCoverConfig,
} from "./review-rerender";
import type { DatabaseService } from "./database";
import type { LocalMediaServer } from "./local-media-server";
import type { SettingsService } from "./settings";
import type { ShareStorageService } from "./share-storage";
import { resolveClipMediaFiles, VIDEO_EXTENSIONS } from "./publisher-media";
import {
  createLocalJianyingDraft,
  detectJianyingDraftsRoot,
} from "./jianying-draft-builder";
import type { PublisherService } from "./publisher-service";

const execFileAsync = promisify(execFile);

const BEAUTY_PROFILES_SETTING_KEY = "teacher-beauty-profiles-v1";
const BEAUTY_WORKER_SETTING_KEY = "beauty-worker-enabled-v1";
const REVIEW_DRAFT_PREFIX = "review-draft-v1:";
const REVIEW_TASK_PREFIX = "review-task-v1:";

const DEFAULT_ZENG_BEAUTY_PROFILE: TeacherBeautyProfile = {
  teacher_id: "zeng",
  teacher_name: "曾老师",
  profile_name: "曾老师_默认精修档",
  updated_at: "2026-12-23T00:00:00.000Z",
  verified_notes:
    "磨皮、美白、匀肤、丰盈、祛斑祛痘、祛法令纹、祛黑眼圈、肤色档位/冷暖/程度（共9项数值）以及脸型总开关已在剪映 12.0.0 实测生效；瘦脸/下颌/下巴/小头等脸型子滑块待首次真机补测。",
  params: {
    smooth: 22,
    whiten: 25,
    even_skin: 44,
    plump: 25,
    remove_blemish: 27,
    remove_nasolabial: 26,
    remove_dark_circles: 24,
    skin_tone_preset: 2,
    skin_tone_temp: 0,
    skin_tone_intensity: 60,
    face_shape_enabled: true,
    slim_face: undefined,
    jawline: undefined,
    chin: undefined,
    head_size: undefined,
  },
  tweak_steps: {
    whiten_more: 8,
    whiten_less: -8,
    smooth_more: 6,
    smooth_less: -6,
    slim_face_more: 8,
    slim_face_less: -8,
  },
};

export interface ReviewableClipSummary {
  candidateId: string;
  title: string;
  teacher: string;
  contentCode: string;
  videoPath: string;
  srtPath?: string;
  hasDraft: boolean;
  mtimeMs?: number;
}

const SKIP_SCAN_DIRS = new Set([
  "_review_queue",
  "_editable",
  "_素材库",
  "_tmp",
  "tmp",
  "temp",
  "node_modules",
  ".git",
  ".Spotlight-V100",
  ".Trashes",
  "$RECYCLE.BIN",
  "System Volume Information",
]);

function normalizePathKey(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function findMatchingSrtPath(videoPath: string): string | undefined {
  const dir = path.dirname(videoPath);
  const stem = path
    .basename(videoPath, path.extname(videoPath))
    .replace(/_成片$/i, "");
  const exactCandidates = [
    path.join(dir, `${stem}_字幕.srt`),
    path.join(dir, `${stem}.srt`),
  ];
  const exact = exactCandidates.find((p) => fs.existsSync(p));
  if (exact) return exact;

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const usableFiles = entries.filter(
      (e) => e.isFile() && !e.name.startsWith(".") && !e.name.startsWith("~$"),
    );
    const srts = usableFiles
      .filter((e) => e.name.toLowerCase().endsWith(".srt"))
      .map((e) => path.join(dir, e.name));
    const prefixMatched = srts.find((p) => path.basename(p).startsWith(stem));
    if (prefixMatched) return prefixMatched;
    const videoCount = usableFiles.filter((e) =>
      VIDEO_EXTENSIONS.has(path.extname(e.name).toLowerCase()),
    ).length;
    if (videoCount === 1 && srts.length === 1) return srts[0];
  } catch {
    // Ignore unreadable directory.
  }
  return undefined;
}

export interface ScannedShareClip {
  candidateId: string;
  title: string;
  teacher: string;
  contentCode: string;
  videoPath: string;
  srtPath?: string;
  mtimeMs: number;
}

export function parseClipMetadataFromPath(
  videoPath: string,
  rootPath: string,
): Omit<ScannedShareClip, "videoPath" | "srtPath" | "mtimeMs"> {
  const baseNoExt = path
    .basename(videoPath, path.extname(videoPath))
    .replace(/_成片$/i, "")
    .trim();

  let contentCode = "";
  let candidateId = "";
  let title = baseNoExt;

  const clipUidMatch = /^(clip_[a-zA-Z0-9]+)[_-]+(.+)$/.exec(baseNoExt);
  if (clipUidMatch) {
    candidateId = clipUidMatch[1]!;
    contentCode = clipUidMatch[1]!;
    title = clipUidMatch[2]!.trim() || baseNoExt;
  } else {
    const codeMatch = /^([A-Z]{2,6}-[A-Za-z0-9-]+)_+(.+)$/.exec(baseNoExt);
    if (codeMatch) {
      contentCode = codeMatch[1]!;
      candidateId = codeMatch[1]!;
      title = codeMatch[2]!.trim() || baseNoExt;
    }
  }

  const relDir = path
    .relative(path.resolve(rootPath), path.dirname(path.resolve(videoPath)))
    .replace(/\\/g, "/");
  const segments = relDir
    .split("/")
    .map((s) => s.trim())
    .filter((s) => Boolean(s) && s !== "." && s !== "..");

  // Infer teacher from path segments like `<YYYY-MM>/<teacher>/<optional-clip-folder>`.
  let teacher = "未分老师";
  for (const seg of segments) {
    if (/^\d{4}[-_年]\d{1,2}(?:[-_月]\d{1,2}日?)?$/.test(seg)) continue;
    if (contentCode && seg.startsWith(contentCode)) continue;
    if (baseNoExt && seg === baseNoExt) continue;
    teacher = seg;
    break;
  }

  if (!candidateId) {
    const hash = crypto
      .createHash("sha1")
      .update(path.relative(path.resolve(rootPath), path.resolve(videoPath)).replace(/\\/g, "/"))
      .digest("hex")
      .slice(0, 12);
    candidateId = `share_${hash}`;
  }
  if (!contentCode) {
    contentCode = candidateId;
  }

  return {
    candidateId,
    title: title || "未命名成片",
    teacher,
    contentCode,
  };
}

/**
 * Directly scans a share or local export root for playable video files (up to depth 5),
 * returning them newest-first so freshly produced clips appear immediately in Review Studio
 * even before they are exported to the Feishu schedule table.
 */
export function scanShareClipsForReview(rootPath: string, maxDepth = 5): ScannedShareClip[] {
  const root = String(rootPath || "").trim();
  if (!root || !fs.existsSync(root)) return [];

  const found: ScannedShareClip[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  let visitedDirs = 0;

  while (queue.length > 0 && visitedDirs < 500) {
    const current = queue.shift()!;
    visitedDirs += 1;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.name || entry.name.startsWith(".") || entry.name.startsWith("~$")) continue;
      const fullPath = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth < maxDepth && !SKIP_SCAN_DIRS.has(entry.name)) {
          queue.push({ dir: fullPath, depth: current.depth + 1 });
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!VIDEO_EXTENSIONS.has(ext)) continue;

      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
        if (!stat.isFile() || stat.size <= 0) continue;
      } catch {
        continue;
      }

      const meta = parseClipMetadataFromPath(fullPath, root);
      found.push({
        ...meta,
        videoPath: fullPath,
        srtPath: findMatchingSrtPath(fullPath),
        mtimeMs: stat.mtimeMs,
      });
    }
  }

  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found;
}

async function findMatchingSrtPathAsync(videoPath: string): Promise<string | undefined> {
  const dir = path.dirname(videoPath);
  const stem = path
    .basename(videoPath, path.extname(videoPath))
    .replace(/_成片$/i, "");
  for (const cand of [path.join(dir, `${stem}_字幕.srt`), path.join(dir, `${stem}.srt`)]) {
    try {
      await fsp.access(cand);
      return cand;
    } catch {
      // continue
    }
  }
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const usable = entries.filter(
      (e) => e.isFile() && !e.name.startsWith(".") && !e.name.startsWith("~$"),
    );
    const srts = usable
      .filter((e) => e.name.toLowerCase().endsWith(".srt"))
      .map((e) => path.join(dir, e.name));
    const prefixHit = srts.find((p) => path.basename(p).startsWith(stem));
    if (prefixHit) return prefixHit;
    const videoCount = usable.filter((e) =>
      VIDEO_EXTENSIONS.has(path.extname(e.name).toLowerCase()),
    ).length;
    if (videoCount === 1 && srts.length === 1) return srts[0];
  } catch {
    // Ignore
  }
  return undefined;
}

/**
 * Pure async SMB/local directory scanner (never blocks the Electron main event loop!).
 */
export async function scanShareClipsForReviewAsync(
  rootPath: string,
  maxDepth = 5,
): Promise<ScannedShareClip[]> {
  const root = String(rootPath || "").trim();
  if (!root) return [];
  try {
    await fsp.access(root);
  } catch {
    return [];
  }

  const found: ScannedShareClip[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  let visitedDirs = 0;

  while (queue.length > 0 && visitedDirs < 500) {
    const current = queue.shift()!;
    visitedDirs += 1;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.name || entry.name.startsWith(".") || entry.name.startsWith("~$")) continue;
      const fullPath = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth < maxDepth && !SKIP_SCAN_DIRS.has(entry.name)) {
          queue.push({ dir: fullPath, depth: current.depth + 1 });
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!VIDEO_EXTENSIONS.has(ext)) continue;

      let stat: fs.Stats;
      try {
        stat = await fsp.stat(fullPath);
        if (!stat.isFile() || stat.size <= 0) continue;
      } catch {
        continue;
      }

      const meta = parseClipMetadataFromPath(fullPath, root);
      found.push({
        ...meta,
        videoPath: fullPath,
        srtPath: await findMatchingSrtPathAsync(fullPath),
        mtimeMs: stat.mtimeMs,
      });
    }
  }

  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found;
}

function parseSrtTimeToSec(raw: string): number {
  const m = /^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/.exec(raw.trim());
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

export function parseSrtCaptions(
  srtContent: string,
): Array<{ start: number; end: number; text: string; highlight?: string }> {
  const blocks = String(srtContent || "")
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}(?=(?:\d+[ \t]*\n)?[ \t]*\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->)/)
    .map((b) => b.trim())
    .filter(Boolean);
  const items: Array<{ start: number; end: number; text: string; highlight?: string }> = [];
  for (const block of blocks) {
    const lines = block.split("\n");
    const timeLineIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeLineIdx < 0) continue;
    const [startRaw, endRaw] = lines[timeLineIdx].split("-->").map((s) => s.trim());
    const text = lines.slice(timeLineIdx + 1).join("\n").trim();
    if (!text) continue;
    items.push({
      start: Number(parseSrtTimeToSec(startRaw).toFixed(3)),
      end: Number(parseSrtTimeToSec(endRaw).toFixed(3)),
      text,
    });
  }
  return items;
}

/**
 * Generates a deterministic Chinese editing instruction for Jianying 12.0.0 Agent
 * enforcing the 4 hard guardrails from the leader's spec:
 * 1) Explicit 1080x1920 vertical canvas lock
 * 2) Stop at draft (never auto-export video)
 * 3) Explicit absolute beauty values + lock untouched params
 * 4) Relative media paths converted cleanly on editing machine
 */
export function buildJianyingPromptFromPatch(
  patch: JianyingReviewPatchV1,
  profile?: TeacherBeautyProfile | null,
): string {
  const lines: string[] = [
    `请基于剪映草稿「${patch.jianying_target.project_name}」（工程ID：${patch.jianying_target.project_id || "自动绑定"}）执行以下精确修改：`,
    "【硬性约束】",
    "1. 画布分辨率严格保持 1080×1920 竖屏，不得改为 608×1080 或其他分辨率。",
    "2. 修改完成后停留在草稿状态，不要自动导出成片。",
  ];

  if (patch.text_edits.length > 0) {
    lines.push("\n【一、标题与字幕修改】");
    for (const edit of patch.text_edits) {
      if (edit.scope === "title") {
        const fieldLabel =
          edit.field === "main" ? "主标题" : edit.field === "sub1" ? "副标题1" : "副标题2";
        lines.push(`- 顶部${fieldLabel}：由「${edit.old_text}」改为「${edit.new_text}」`);
      } else {
        lines.push(
          `- 第 ${edit.index + 1} 句（${edit.start.toFixed(1)}s–${edit.end.toFixed(1)}s）：由「${edit.old_text}」改为「${edit.new_text}」${edit.new_highlight ? `，标黄词改为「${edit.new_highlight}」` : ""}`,
        );
      }
    }
  }

  if (patch.cut_segments.length > 0) {
    lines.push("\n【二、视频轨波纹删片】");
    for (const seg of patch.cut_segments) {
      lines.push(
        `- 删除区间 ${seg.start.toFixed(2)}s–${seg.end.toFixed(2)}s（${seg.kind === "segment" ? `第 ${(seg.index ?? 0) + 1} 镜头` : "自定义区间"}${seg.text ? `：${seg.text}` : ""}），删除后自动波纹前移消除黑屏`,
      );
    }
  }

  if (patch.beauty_adjustments && patch.beauty_adjustments.length > 0) {
    lines.push("\n【三、老师美颜绝对数值微调（其余参数必须锁死不变）】");
    for (const adj of patch.beauty_adjustments) {
      lines.push(
        `- 仅将「${adj.label || adj.param}」从 ${adj.old_value} 改为绝对值 ${adj.new_value}`,
      );
    }
    if (profile) {
      const p = profile.params;
      const faceExtras = [
        typeof p.slim_face === "number" ? `瘦脸 ${p.slim_face}` : "",
        typeof p.big_eye === "number" ? `大眼 ${p.big_eye}` : "",
      ]
        .filter(Boolean)
        .join("、");
      lines.push(
        `- 其余底表参数全部保持原值不变：磨皮 ${p.smooth}、美白 ${p.whiten}、匀肤 ${p.even_skin}、丰盈 ${p.plump}、祛斑祛痘 ${p.remove_blemish}、祛法令纹 ${p.remove_nasolabial}、祛黑眼圈 ${p.remove_dark_circles}、肤色第 ${p.skin_tone_preset} 档（冷暖 ${p.skin_tone_temp}、程度 ${p.skin_tone_intensity}）、脸型开关${p.face_shape_enabled ? "开启" : "关闭"}${faceExtras ? `（${faceExtras}）` : ""}。`,
      );
    }
  }

  if (patch.visual_annotations.length > 0) {
    lines.push("\n【四、画面批注与精修意见】");
    for (const note of patch.visual_annotations) {
      const boxText = note.box
        ? `（${note.box.mode === "circle" ? "红圈" : "红框"}位置 x=${note.box.x.toFixed(2)}, y=${note.box.y.toFixed(2)}, w=${note.box.w.toFixed(2)}, h=${note.box.h.toFixed(2)}）`
        : "";
      lines.push(`- ${note.t.toFixed(1)}s${boxText}：${note.comment}`);
    }
  }

  return lines.join("\n");
}

function detectJianyingAppPath(): string | null {
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/VideoFusion-macOS.app",
          "/Applications/剪映专业版.app",
          "/Applications/JianyingPro.app",
        ]
      : [
          path.join(process.env.LOCALAPPDATA || "", "JianyingPro", "Apps", "JianyingPro.exe"),
          "C:\\Program Files\\JianyingPro\\JianyingPro.exe",
        ];
  return candidates.find((p) => p && fs.existsSync(p)) ?? null;
}

export class JianyingReviewService {
  readonly jobs = new ReviewJobs();
  private readonly pickedPortraits = new Map<string, {id: string; file: string}>();

  selectPortrait(candidateId: string, file: string) {
    const id = "local:" + crypto.randomUUID();
    this.pickedPortraits.set(candidateId, {id, file});
    return id;
  }

  async storePortrait(candidateId: string) {
    const clip = (await this.listReviewableClips()).find(x => x.candidateId === candidateId);
    if (!clip || this.jobs.list(candidateId).some(j => j.state === "running")) {
      throw new Error("请等待重出完成，再保存人像。");
    }
    const root = this.settings.get().clipShareRootPath || "";
    const dir = path.join(path.dirname(clip.videoPath), "_editable");
    const cfg = JSON.parse(await fsp.readFile(path.join(dir,"liveclip_project.json"),"utf8")).coverConfig;
    const person = path.join(dir,"person.png");
    if (!cfg?.portraitComplete || !(await fsp.lstat(person)).isFile()) throw new Error("请先重出双封面并确认人像完整。");
    const name = await storeTeacherPortrait(root, clip.teacher, person);
    const file = path.join(root, "_素材库", "老师形象库", clip.teacher, name);
    return {id: name, url: this.mediaServer ? await this.mediaServer.registerFileUrl(file) : ""};
  }

  private readonly activeTasks = new Map<
    string,
    PollJianyingTaskResult & { candidateId?: string; queueFileName?: string; queueBaseRoot?: string }
  >();
  private readonly beautyJobs = new Map<string, JianyingBeautyJobStatus & { queueFileName?: string }>();
  private beautyWorkerTimer: ReturnType<typeof setInterval> | null = null;
  private beautyWorkerBusy = false;
  private beautyWorkerProcessedCount = 0;
  private beautyWorkerLastMessage = "";

  constructor(
    private readonly database: DatabaseService,
    private readonly settings: SettingsService,
    private readonly publisher: PublisherService,
    private readonly shareStorage?: ShareStorageService,
    private readonly mediaServer?: LocalMediaServer,
  ) {
    this.seedDefaultBeautyProfilesOnce();
  }

  private async isShareHealthyQuick(allowReconnect = false): Promise<string | null> {
    const shareRoot = String(this.settings.get().clipShareRootPath ?? "").trim();
    if (!shareRoot) return null;
    if (this.shareStorage) {
      const st = await this.shareStorage
        .ensureConnected({ allowReconnect, force: false })
        .catch(() => null);
      return st?.connected ? shareRoot : null;
    }
    try {
      await fsp.access(shareRoot);
      return shareRoot;
    } catch {
      return null;
    }
  }

  /**
   * Non-blocking sync of teacher beauty profiles with `<shareRoot>/_素材库/老师美颜底表.json`
   * (merges by newest `updated_at` so all team members share presets automatically).
   */
  private async syncSharedBeautyProfiles(pushLocal = false): Promise<void> {
    const shareRoot = await this.isShareHealthyQuick(false);
    if (!shareRoot) return;
    const libDir = path.join(shareRoot, "_素材库");
    const sharedFile = path.join(libDir, "老师美颜底表.json");
    const localList = this.listTeacherBeautyProfiles();
    let remoteList: TeacherBeautyProfile[] = [];
    try {
      const raw = await fsp.readFile(sharedFile, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) remoteList = parsed as TeacherBeautyProfile[];
    } catch {
      // File may not exist yet
    }

    const merged = new Map<string, TeacherBeautyProfile>();
    const keyOf = (p: TeacherBeautyProfile) => (p.teacher_name || p.teacher_id || "").trim().toLowerCase();
    for (const p of [...localList, ...remoteList]) {
      const k = keyOf(p);
      if (!k) continue;
      const prev = merged.get(k);
      if (!prev || String(p.updated_at || "") >= String(prev.updated_at || "")) {
        merged.set(k, p);
      }
    }
    const finalList = [...merged.values()];
    if (finalList.length > 0) {
      this.database.setSetting(BEAUTY_PROFILES_SETTING_KEY, finalList);
    }
    if (pushLocal || remoteList.length === 0) {
      try {
        await fsp.mkdir(libDir, { recursive: true });
        await fsp.writeFile(sharedFile, JSON.stringify(finalList, null, 2), "utf8");
      } catch {
        // Non-fatal if share is temporarily read-only
      }
    }
  }

  /**
   * Robust clip resolver that checks an explicit `hintVideoPath` directly FIRST (avoiding
   * false "未找到对应的成片文件" failures when full SMB scanning briefly hiccups).
   */
  private async resolveClipTarget(
    candidateId: string,
    hintVideoPath?: string,
  ): Promise<ReviewableClipSummary | null> {
    const cleanHint = String(hintVideoPath || "").trim();
    const buildFromHint = async (): Promise<ReviewableClipSummary | null> => {
      if (!cleanHint) return null;
      try {
        const st = await fsp.stat(cleanHint);
        if (!st.isFile() || st.size <= 0) return null;
        const shareRoot = String(this.settings.get().clipShareRootPath ?? "").trim();
        const rootBase = shareRoot && cleanHint.startsWith(shareRoot) ? shareRoot : path.dirname(path.dirname(cleanHint));
        const meta = parseClipMetadataFromPath(cleanHint, rootBase);
        return {
          candidateId: candidateId || meta.candidateId,
          title: meta.title,
          teacher: meta.teacher,
          contentCode: meta.contentCode,
          videoPath: cleanHint,
          srtPath: await findMatchingSrtPathAsync(cleanHint),
          hasDraft: Boolean(
            this.database.getSetting<JianyingReviewPatchV1 | null>(`${REVIEW_DRAFT_PREFIX}${candidateId}`, null),
          ),
          mtimeMs: st.mtimeMs,
        };
      } catch {
        return null;
      }
    };

    const directHit = await buildFromHint();
    if (directHit) return directHit;

    // Retry once after forced reconnect if shareStorage is available
    if (cleanHint && this.shareStorage) {
      await this.shareStorage.ensureConnected({ allowReconnect: true, force: true }).catch(() => null);
      const retryHit = await buildFromHint();
      if (retryHit) return retryHit;
    }

    const clips = await this.listReviewableClips();
    return clips.find((c) => c.candidateId === candidateId) ?? null;
  }

  private seedDefaultBeautyProfilesOnce(): void {
    const existing = this.database.getSetting<TeacherBeautyProfile[]>(
      BEAUTY_PROFILES_SETTING_KEY,
      [],
    );
    if (!existing || existing.length === 0) {
      this.database.setSetting(BEAUTY_PROFILES_SETTING_KEY, [DEFAULT_ZENG_BEAUTY_PROFILE]);
    }
  }

  listTeacherBeautyProfiles(): TeacherBeautyProfile[] {
    const list = this.database.getSetting<TeacherBeautyProfile[]>(
      BEAUTY_PROFILES_SETTING_KEY,
      [],
    );
    return list.length > 0 ? list : [DEFAULT_ZENG_BEAUTY_PROFILE];
  }

  getTeacherBeautyProfile(teacherName: string): TeacherBeautyProfile | null {
    const target = String(teacherName || "").trim();
    if (!target) return null;
    const list = this.listTeacherBeautyProfiles();
    return (
      list.find(
        (p) =>
          p.teacher_name === target ||
          p.teacher_name.includes(target) ||
          target.includes(p.teacher_name),
      ) ?? null
    );
  }

  saveTeacherBeautyProfile(profile: TeacherBeautyProfile): TeacherBeautyProfile {
    const list = this.listTeacherBeautyProfiles();
    const updated: TeacherBeautyProfile = {
      ...profile,
      updated_at: new Date().toISOString(),
    };
    const idx = list.findIndex(
      (item) =>
        item.teacher_id === updated.teacher_id || item.teacher_name === updated.teacher_name,
    );
    if (idx >= 0) list[idx] = updated;
    else list.push(updated);
    this.database.setSetting(BEAUTY_PROFILES_SETTING_KEY, list);
    void this.syncSharedBeautyProfiles(true).catch(() => undefined);
    return updated;
  }

  async listReviewableClips(): Promise<ReviewableClipSummary[]> {
    const shareRoot = String(this.settings.get().clipShareRootPath ?? "").trim();
    let shareHealthy = false;
    if (shareRoot && this.shareStorage) {
      const status = await this.shareStorage
        .ensureConnected({ allowReconnect: true, force: false })
        .catch(() => null);
      shareHealthy = Boolean(status?.connected);
    } else if (shareRoot) {
      shareHealthy = fs.existsSync(shareRoot);
    }

    const pubState = await this.publisher.getState();
    const byRealPath = new Map<string, ReviewableClipSummary>();
    const scheduleByPath = new Map<string, (typeof pubState.scheduleItems)[number]>();
    const scheduleByKey = new Map<string, (typeof pubState.scheduleItems)[number]>();

    for (const item of pubState.scheduleItems) {
      if (item.clipUid) scheduleByKey.set(item.clipUid.toLowerCase(), item);
      if (item.contentCode) scheduleByKey.set(item.contentCode.toLowerCase(), item);
      if (shareHealthy && item.media.videoPath && fs.existsSync(item.media.videoPath)) {
        scheduleByPath.set(normalizePathKey(item.media.videoPath), item);
      }
    }

    // 1. Scan configured shared drive directly ONLY when shareStorage confirmed it is healthy
    //    (NEVER touch a frozen zombie SMB mount synchronously!).
    const scanRoots: string[] = [];
    if (shareRoot && shareHealthy) {
      scanRoots.push(shareRoot);
    }
    const localFallbackDir = path.join(this.settings.get().workspacePath, "auto_exports");
    if (fs.existsSync(localFallbackDir)) {
      scanRoots.push(localFallbackDir);
    }

    for (const rootDir of scanRoots) {
      const scannedList = await scanShareClipsForReviewAsync(rootDir);
      for (const scanned of scannedList) {
        const realKey = normalizePathKey(scanned.videoPath);
        if (byRealPath.has(realKey)) continue;

        const matchedSchedule =
          scheduleByPath.get(realKey) ??
          scheduleByKey.get(scanned.candidateId.toLowerCase()) ??
          scheduleByKey.get(scanned.contentCode.toLowerCase());

        const candidateId = matchedSchedule
          ? matchedSchedule.clipUid || matchedSchedule.recordId
          : scanned.candidateId;
        const draft = this.database.getSetting<JianyingReviewPatchV1 | null>(
          `${REVIEW_DRAFT_PREFIX}${candidateId}`,
          null,
        );

        byRealPath.set(realKey, {
          candidateId,
          title: matchedSchedule?.title || scanned.title,
          teacher: matchedSchedule?.teacher || scanned.teacher,
          contentCode: matchedSchedule?.contentCode || scanned.contentCode,
          videoPath: scanned.videoPath,
          srtPath: scanned.srtPath,
          hasDraft: Boolean(draft),
          mtimeMs: scanned.mtimeMs,
        });
      }
    }

    // 2. Also merge any schedule-matched clips whose video lives outside the scanned roots.
    for (const item of pubState.scheduleItems) {
      if (!item.media.videoPath || !fs.existsSync(item.media.videoPath)) continue;
      const realKey = normalizePathKey(item.media.videoPath);
      if (byRealPath.has(realKey)) continue;

      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(item.media.videoPath).mtimeMs;
      } catch {
        mtimeMs = 0;
      }
      const candidateId = item.clipUid || item.recordId;
      const draft = this.database.getSetting<JianyingReviewPatchV1 | null>(
        `${REVIEW_DRAFT_PREFIX}${candidateId}`,
        null,
      );
      byRealPath.set(realKey, {
        candidateId,
        title: item.title,
        teacher: item.teacher,
        contentCode: item.contentCode || candidateId,
        videoPath: item.media.videoPath,
        srtPath: findMatchingSrtPath(item.media.videoPath),
        hasDraft: Boolean(draft),
        mtimeMs,
      });
    }

    return [...byRealPath.values()].sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0));
  }

  async getReviewContext(candidateId: string): Promise<ReviewContext> {
    const clips = await this.listReviewableClips();
    const found = clips.find((c) => c.candidateId === candidateId) ?? clips[0];
    if (!found) {
      const shareRoot = String(this.settings.get().clipShareRootPath ?? "").trim();
      if (!shareRoot) {
        throw new Error("尚未配置共享盘目录，请先在「本地设置」或「发布」页选好共享盘目录。");
      }
      if (this.shareStorage) {
        const st = await this.shareStorage.getStatus().catch(() => null);
        if (st && !st.connected) {
          throw new Error(st.message || `共享盘暂未连通（${shareRoot}），请先检查网络或代理直连设置后重试。`);
        }
      } else if (!fs.existsSync(shareRoot)) {
        throw new Error(`共享盘暂未连通（${shareRoot}），请先检查网络连接或在「本地设置」点击重连共享盘。`);
      }
      throw new Error("共享盘里暂无可审阅的成片，请先在「文字选稿」生成成片。");
    }

    let captions: ReviewContext["captions"] = [];
    if (found.srtPath && fs.existsSync(found.srtPath)) {
      captions = parseSrtCaptions(fs.readFileSync(found.srtPath, "utf8"));
    }
    if (captions.length === 0) {
      // Synthesize a clean editable timeline from schedule transcript if no .srt sidecar exists yet.
      const pubState = await this.publisher.getState();
      const item = pubState.scheduleItems.find(
        (s) => (s.clipUid || s.recordId) === found.candidateId,
      );
      const sentences = (item?.transcript || found.title)
        .split(/[。！？!?；;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 24);
      let cursor = 0;
      captions = sentences.map((text) => {
        const dur = Math.max(1.8, Math.min(5.0, text.length * 0.22));
        const row = {
          start: Number(cursor.toFixed(2)),
          end: Number((cursor + dur).toFixed(2)),
          text,
        };
        cursor += dur;
        return row;
      });
    }

    await this.syncSharedBeautyProfiles(false).catch(() => undefined);
    const profiles = this.listTeacherBeautyProfiles();
    const teacherProfile =
      profiles.find(
        (p) =>
          p.teacher_name === found.teacher ||
          found.teacher.includes(p.teacher_name) ||
          p.teacher_name.includes(found.teacher),
      ) ?? null;

    const draftPatch = this.database.getSetting<JianyingReviewPatchV1 | null>(
      `${REVIEW_DRAFT_PREFIX}${found.candidateId}`,
      null,
    );
    const savedTask = this.database.getSetting<
      (PollJianyingTaskResult & { candidateId?: string; queueFileName?: string; queueBaseRoot?: string }) | null
    >(`${REVIEW_TASK_PREFIX}${found.candidateId}`, null);
    let latestTask: PollJianyingTaskResult | null = null;
    if (savedTask) {
      this.activeTasks.set(savedTask.task_id, savedTask);
      latestTask = await this.pollJianyingTask({ task_id: savedTask.task_id });
    }
    const jianyingStatus = await this.getJianyingStatus();
    const duration = captions.length > 0 ? captions[captions.length - 1]!.end : 60;
    const appendVersion = (url: string, ver: number | string): string =>
      `${url}${url.includes("?") ? "&" : "?"}v=${ver}`;
    const registerMedia = async (fp: string): Promise<string> => {
      const st = await fsp.stat(fp).catch(() => null);
      const ver = st ? Math.round(st.mtimeMs) : Date.now();
      if (this.mediaServer) {
        const base = await this.mediaServer.registerFileUrl(fp);
        return appendVersion(base, ver);
      }
      return `local-media://file?path=${encodeURIComponent(fp)}&v=${ver}`;
    };

    const cacheLocalVideo = async (srcPath: string, kind: "base" | "beauty" | "final"): Promise<string> => {
      try {
        const st = await fsp.stat(srcPath);
        const cacheDir = path.join(os.tmpdir(), "liveclip-review-cache");
        await fsp.mkdir(cacheDir, { recursive: true });
        const safeId = found.candidateId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
        const cachedPath = path.join(cacheDir, `${safeId}_${kind}_${Math.round(st.mtimeMs)}.mp4`);
        const existing = await fsp.stat(cachedPath).catch(() => null);
        if (existing && existing.size === st.size) {
          return cachedPath;
        }
        const tmpCache = `${cachedPath}.${process.pid}.tmp`;
        await fsp.copyFile(srcPath, tmpCache);
        await fsp.rename(tmpCache, cachedPath);
        // Keep cache tidy (max 8 recent preview files)
        const files = await fsp.readdir(cacheDir).catch(() => [] as string[]);
        if (files.length > 8) {
          const stats = await Promise.all(
            files.map(async (f) => ({
              p: path.join(cacheDir, f),
              mt: (await fsp.stat(path.join(cacheDir, f)).catch(() => null))?.mtimeMs ?? 0,
            })),
          );
          stats.sort((a, b) => b.mt - a.mt);
          for (const old of stats.slice(8)) {
            await fsp.rm(old.p, { force: true }).catch(() => undefined);
          }
        }
        return cachedPath;
      } catch {
        return srcPath;
      }
    };

    const cachedFinalPath = await cacheLocalVideo(found.videoPath, "final");
    const videoUrl = await registerMedia(cachedFinalPath);

    // Load `_editable/` companion assets (prefer Jianying-beautified base_beauty.mp4 over base_clean.mp4!)
    const clipDir = path.dirname(found.videoPath);
    const editableDir = path.join(clipDir, "_editable");
    const beautyBasePath = path.join(editableDir, "base_beauty.mp4");
    const cleanBasePath = path.join(editableDir, "base_clean.mp4");
    const hasBeautyBase = fs.existsSync(beautyBasePath) && fs.statSync(beautyBasePath).size > 10_000;
    const hasCleanBase = hasBeautyBase || fs.existsSync(cleanBasePath);
    const activeBasePath = hasBeautyBase ? beautyBasePath : cleanBasePath;
    const cachedBasePath = hasCleanBase
      ? await cacheLocalVideo(activeBasePath, hasBeautyBase ? "beauty" : "base")
      : undefined;
    const baseVideoUrl = cachedBasePath ? await registerMedia(cachedBasePath) : undefined;

    let editableProject: ReviewEditableProject | null = null;
    let savedCoverCfg: Partial<ReviewCoverConfig> | null = null;
    const projFile = path.join(editableDir, "liveclip_project.json");
    if (fs.existsSync(projFile)) {
      try {
        const raw = JSON.parse(await fsp.readFile(projFile, "utf8")) as Record<string, unknown>;
        if (raw.coverConfig && typeof raw.coverConfig === "object") {
          savedCoverCfg = raw.coverConfig as Partial<ReviewCoverConfig>;
        }
        if (Array.isArray(raw.cues)) {
          editableProject = raw as unknown as ReviewEditableProject;
        }
      } catch {
        // Ignore malformed JSON
      }
    }

    if (!editableProject) {
      const mainT = found.title.slice(0, 12);
      const subT = found.title.length > 12 ? found.title.slice(12, 24) : "";
      editableProject = {
        version: 2,
        duration,
        fps: "30/1",
        blackBandMode: true,
        fontFamily: "puhuiti",
        title: [],
        topTitle: defaultTopTitleSpec(mainT, subT, true),
        fonts: {},
        logos: {},
        assetSources: [],
        revision: 1,
        cues: captions.map((c, idx) => ({
          id: idx + 1,
          start: c.start,
          stop: c.end,
          end: c.end,
          raw: c.text,
          upper: "",
          caption: c.text,
          style: "plain",
          motion: "still",
          x: 540,
          y: 1475,
          size: 62,
          ux: 540,
          uy: 1285,
          us: 72,
          highlight: c.highlight || "",
          delay: 0,
          zoom: 1,
        })),
      };
    }

    let wordTimings: ReviewWordTiming[] = [];
    const wordTimingFile = path.join(editableDir, "word_timings.json");
    if (fs.existsSync(wordTimingFile)) {
      try {
        const parsedWt = JSON.parse(await fsp.readFile(wordTimingFile, "utf8")) as {
          words?: ReviewWordTiming[];
        };
        if (Array.isArray(parsedWt.words)) {
          wordTimings = parsedWt.words;
        }
      } catch {
        // Ignore
      }
    }
    if (wordTimings.length === 0) {
      wordTimings = captions.map((c) => ({
        text: c.text,
        startSec: c.start,
        endSec: c.end,
      }));
    }

    // Locate sibling portrait & landscape covers + 6 cover candidate frames
    const dirEntries = await fsp.readdir(clipDir).catch(() => [] as string[]);
    const portraitFile = dirEntries.find((n) => /竖封面\.(png|jpg|jpeg)$/i.test(n));
    const landscapeFile = dirEntries.find((n) => /横封面\.(png|jpg|jpeg)$/i.test(n));
    const stem = path
      .basename(found.videoPath, path.extname(found.videoPath))
      .replace(/_成片$/i, "");
    const portraitPath = portraitFile
      ? path.join(clipDir, portraitFile)
      : path.join(clipDir, `${stem}_竖封面.png`);
    const landscapePath = landscapeFile
      ? path.join(clipDir, landscapeFile)
      : path.join(clipDir, `${stem}_横封面.png`);

    const candDir = path.join(editableDir, "cover_candidates");
    const candidates: Array<{ file: string; url: string }> = [];
    if (fs.existsSync(candDir)) {
      const candFiles = (await fsp.readdir(candDir).catch(() => [] as string[]))
        .filter((f) => /\.(jpg|jpeg|png)$/i.test(f))
        .sort();
      for (const cf of candFiles) {
        candidates.push({
          file: cf,
          url: await registerMedia(path.join(candDir, cf)),
        });
      }
    }

    const shareRoot = String(this.settings.get().clipShareRootPath ?? "").trim();
    const backdropInfo = listAvailableBackdrops({ shareRootPath: shareRoot });
    const availableBackdrops: ReviewBackdropOption[] = [];
    for (const bg of backdropInfo.backdrops) {
      availableBackdrops.push({
        ...bg,
        previewUrl: await registerMedia(bg.filePath),
      });
    }

    let libraryWarning: string | undefined;
    const library = await teacherPortraits(shareRoot, found.teacher).catch(error => {
      libraryWarning = error instanceof Error ? error.message : "共享盘不可用，请选择本地图片。";
      return [];
    });
    const portraits = await Promise.all(library.map(async file => ({
      id: path.basename(file), url: await registerMedia(file),
    })));
    const outlinePngPath = path.join(editableDir, "person_outline.png");
    const rawPersonPngPath = path.join(editableDir, "person.png");
    const existingCutoutFile = fs.existsSync(outlinePngPath)
      ? outlinePngPath
      : fs.existsSync(rawPersonPngPath)
        ? rawPersonPngPath
        : undefined;
    const cutoutUrl = existingCutoutFile ? await registerMedia(existingCutoutFile) : undefined;

    const coverState: ReviewCoverState = {
      portraits, libraryWarning, portraitWarning: savedCoverCfg?.portraitWarning,
      canStore: !!savedCoverCfg?.portraitComplete && fs.existsSync(rawPersonPngPath),
      cutoutUrl,
      personScale: savedCoverCfg?.personScale, personOffset: savedCoverCfg?.personOffset,
      mainSizeDelta: savedCoverCfg?.mainSizeDelta, subSizeDelta: savedCoverCfg?.subSizeDelta,
      portraitId: savedCoverCfg?.portraitId,
      portraitUrl: fs.existsSync(portraitPath) ? await registerMedia(portraitPath) : undefined,
      landscapeUrl: fs.existsSync(landscapePath) ? await registerMedia(landscapePath) : undefined,
      portraitPath,
      landscapePath,
      mainHeadline: savedCoverCfg?.mainHeadline || editableProject.topTitle?.main || found.title.slice(0, 10),
      subHeadline: savedCoverCfg?.subHeadline || editableProject.topTitle?.sub || "",
      beautyStrength: savedCoverCfg?.beautyStrength ?? 0.68,
      maskOpacity: savedCoverCfg?.maskOpacity ?? 0.42,
      backdropPath: savedCoverCfg?.backdropPath || availableBackdrops[0]?.filePath || "",
      backdropName: savedCoverCfg?.backdropName || availableBackdrops[0]?.name || "",
      backdropSource: savedCoverCfg?.backdropSource || availableBackdrops[0]?.source,
      backdropSourceLabel: savedCoverCfg?.backdropSourceLabel || availableBackdrops[0]?.sourceLabel,
      selectedFrameFile: savedCoverCfg?.selectedFrameFile || candidates[0]?.file || "",
      candidates,
    };

    const assetSources: ReviewAssetSourceItem[] = Array.isArray(editableProject.assetSources)
      ? editableProject.assetSources
      : [];
    const sharedDriveWarning =
      backdropInfo.warning || editableProject.sharedDriveWarning || undefined;

    const assetsDir = resolveLiveClipAssetsDir();
    const assetsDirReg =
      this.mediaServer && fs.existsSync(assetsDir)
        ? await this.mediaServer.registerDirectoryUrl(assetsDir)
        : undefined;
    const logoUrls: Record<string, string> = {};
    try {
      const wl = scanSharedAssetWhitelist({ shareRootPath: shareRoot, assetsDir });
      for (const logo of wl.companyLogos) {
        if (fs.existsSync(logo.filePath)) {
          logoUrls[logo.name] = await registerMedia(logo.filePath);
        }
      }
    } catch {
      // Non-fatal
    }

    return {
      candidate_id: found.candidateId,
      teacher_name: found.teacher,
      video_url: videoUrl,
      video_path: found.videoPath,
      schoolNames: listKnownCrestNames(),
      assets_base_url: assetsDirReg?.baseUrl,
      assets_token: assetsDirReg?.token,
      logo_urls: logoUrls,
      base_video_url: baseVideoUrl,
      has_editable_layers: hasCleanBase,
      editable_project: editableProject,
      word_timings: wordTimings,
      cover: coverState,
      available_backdrops: availableBackdrops,
      asset_sources: assetSources,
      shared_drive_warning: sharedDriveWarning,
      top_title: {
        main: editableProject.topTitle?.main || found.title.slice(0, 14),
        sub1: editableProject.topTitle?.sub || (found.title.length > 14 ? found.title.slice(14, 28) : ""),
        sub2: "",
      },
      duration: editableProject.duration || duration,
      captions,
      jianying_target: {
        project_name: `${found.contentCode}_${found.title}`.slice(0, 80),
        project_id: latestTask?.draft_name || draftPatch?.jianying_target?.project_id || `auto_${found.contentCode}`,
        teacher_id: teacherProfile?.teacher_id || found.teacher,
        teacher_beauty_profile: teacherProfile?.profile_name,
      },
      teacher_beauty_profile: teacherProfile,
      draft_patch: draftPatch,
      latest_task: latestTask,
      jianying_available: jianyingStatus.available,
    };
  }

  private resolveFfmpegBin(): string {
    return resolveFfmpegBin(this.settings);
  }

  private resolveFfprobeBin(ffmpegBin: string): string {
    return resolveFfprobeBin(this.settings, ffmpegBin);
  }

  rerenderReviewClip(input: RerenderReviewClipInput) {
    return this.jobs.run(input.candidate_id, "clip", () => this.renderClip(input));
  }

  private async renderClip(input: RerenderReviewClipInput): Promise<RerenderReviewClipResult> {
    const found = await this.resolveClipTarget(input.candidate_id, input.video_path);
    if (!found) {
      throw new Error("未找到对应的成片文件，请确认共享盘连通后点「刷新」重试");
    }
    const ffmpegBin = this.resolveFfmpegBin();
    const ffprobeBin = this.resolveFfprobeBin(ffmpegBin);
    const shareRoot = String(this.settings.get().clipShareRootPath ?? "").trim();

    const res = await rerenderReviewClipInPlace({
      clipVideoPath: found.videoPath,
      srtPath: found.srtPath,
      projectData: input.project as unknown as LiveClipProjectData,
      cutSegments: input.cut_segments || [],
      annotations: input.visual_annotations || [],
      beautyParams: input.beauty_params,
      ffmpegBin,
      ffprobeBin,
      shareRootPath: shareRoot && fs.existsSync(shareRoot) ? shareRoot : undefined,
    });

    const parts: string[] = [];
    if (res.appliedCutCount > 0) parts.push(`已平滑删掉 ${res.appliedCutCount} 处字词片段`);
    if (res.appliedMosaicCount > 0) parts.push(`已自动打码/模糊 ${res.appliedMosaicCount} 处区域`);
    return {
      ok: true,
      duration_sec: res.durationSec,
      elapsed_sec: res.elapsedSec,
      applied_mosaic_count: res.appliedMosaicCount,
      applied_cut_count: res.appliedCutCount,
      message: parts.join("，") || "最新成片已保存。",
    };
  }

  rerenderReviewCovers(input: RerenderReviewCoversInput) {
    return this.jobs.run(input.candidate_id, "cover", () => this.renderCovers(input));
  }

  private async renderCovers(input: RerenderReviewCoversInput): Promise<RerenderReviewCoversResult> {
    const found = await this.resolveClipTarget(input.candidate_id, input.video_path);
    if (!found) {
      throw new Error("未找到对应的成片文件夹，请确认共享盘连通后点「刷新」重试");
    }
    const clipDir = path.dirname(found.videoPath);
    const dirEntries = await fsp.readdir(clipDir).catch(() => [] as string[]);
    const stem = path
      .basename(found.videoPath, path.extname(found.videoPath))
      .replace(/_成片$/i, "");
    const portraitFile = dirEntries.find((n) => /竖封面\.(png|jpg|jpeg)$/i.test(n));
    const landscapeFile = dirEntries.find((n) => /横封面\.(png|jpg|jpeg)$/i.test(n));
    const portraitCoverPath = portraitFile
      ? path.join(clipDir, portraitFile)
      : path.join(clipDir, `${stem}_竖封面.png`);
    const landscapeCoverPath = landscapeFile
      ? path.join(clipDir, landscapeFile)
      : path.join(clipDir, `${stem}_横封面.png`);

    const ffmpegBin = this.resolveFfmpegBin();
    const shareRoot = String(this.settings.get().clipShareRootPath ?? "").trim();

    const editableDir = path.join(clipDir, "_editable");
    const previous = await fsp.readFile(path.join(editableDir, "liveclip_project.json"), "utf8")
      .then(s => JSON.parse(s).coverConfig as ReviewCoverConfig | undefined).catch(() => undefined);
    let portraitOverride: {source: "library" | "local"; filePath: string} | undefined;
    if (input.portraitId) {
      const local = this.pickedPortraits.get(found.candidateId);
      if (input.portraitId === "current") {
        portraitOverride = {source: "library", filePath: path.join(editableDir, "person.png")};
      } else if (local?.id === input.portraitId) {
        portraitOverride = {source: "local", filePath: local.file};
      } else {
        const file = (await teacherPortraits(shareRoot, found.teacher)).find(p => path.basename(p) === input.portraitId);
        if (!file) throw new Error("未找到该老师的人像，请重新选择库内人像或本地图片。");
        portraitOverride = {source: "library", filePath: file};
      }
    }
    const res = await rerenderReviewCoversInPlace({
      teacher: found.teacher,
      portraitOverride,
      clipVideoPath: found.videoPath,
      portraitCoverPath,
      landscapeCoverPath,
      coverConfig: {
        framingPreset: previous?.framingPreset,
        personScale: input.personScale, personOffset: input.personOffset,
        mainSizeDelta: input.mainSizeDelta, subSizeDelta: input.subSizeDelta,
        mainHeadline: input.mainHeadline,
        subHeadline: input.subHeadline,
        beautyStrength: input.beautyStrength,
        maskOpacity: input.maskOpacity,
        backdropPath: input.backdropPath,
        backdropName: path.basename(input.backdropPath || "", path.extname(input.backdropPath || "")),
        selectedFrameFile: input.selectedFrameFile,
        candidateFiles: [],
      },
      ffmpegBin,
      shareRootPath: shareRoot && fs.existsSync(shareRoot) ? shareRoot : undefined,
    });

    const ver = Date.now();
    const appendVer = (u: string) => `${u}${u.includes("?") ? "&" : "?"}v=${ver}`;
    const portraitUrl = this.mediaServer
      ? appendVer(await this.mediaServer.registerFileUrl(res.portraitCoverPath))
      : `local-media://file?path=${encodeURIComponent(res.portraitCoverPath)}&v=${ver}`;
    const landscapeUrl = this.mediaServer
      ? appendVer(await this.mediaServer.registerFileUrl(res.landscapeCoverPath))
      : `local-media://file?path=${encodeURIComponent(res.landscapeCoverPath)}&v=${ver}`;

    return {
      ok: true,
      elapsed_sec: res.elapsedSec,
      portraitUrl,
      landscapeUrl,
      canStore: res.coverConfig.portraitComplete,
      portraitWarning: res.coverConfig.portraitWarning,
      portraitId: res.coverConfig.portraitId,
      message: `已重新生成竖/横双封面${res.coverConfig.portraitSource === "library" ? "，已采用完整透明人像" : ""}。`,
    };
  }

  async aiEditReviewClip(input: ReviewAiEditInput): Promise<ReviewAiEditResult> {
    const clips = await this.listReviewableClips();
    const found = clips.find((c) => c.candidateId === input.candidate_id);
    const appSettings = this.settings.get();
    const apiKey = this.settings.getApiKey();
    const llm = apiKey
      ? {
          baseUrl: appSettings.deepseekBaseUrl || "https://api.deepseek.com/v1",
          apiKey,
          model: appSettings.deepseekModel || "deepseek-chat",
        }
      : undefined;
    return runReviewAiEdit({
      ...input,
      teacherName: found?.teacher,
      llm,
    });
  }

  async previewCoverCutout(input: PreviewCoverCutoutInput): Promise<PreviewCoverCutoutResult> {
    const found = await this.resolveClipTarget(input.candidate_id, input.video_path);
    if (!found) throw new Error("未找到对应的成片文件夹，请确认共享盘已连通后重试");

    const clipDir = path.dirname(found.videoPath);
    const editableDir = path.join(clipDir, "_editable");
    const candDir = path.join(editableDir, "cover_candidates");
    const shareRoot = String(this.settings.get().clipShareRootPath ?? "").trim();
    const assetsDir = resolveLiveClipAssetsDir();
    const beauty = input.beautyStrength !== undefined ? Math.max(0, Math.min(1, input.beautyStrength)) : 0.68;

    let srcFile = "";
    let isTransparentLib = false;
    if (input.portraitId) {
      const local = this.pickedPortraits.get(found.candidateId);
      if (input.portraitId === "current") {
        srcFile = path.join(editableDir, "person.png");
        isTransparentLib = true;
      } else if (local?.id === input.portraitId) {
        srcFile = local.file;
      } else {
        const lib = await teacherPortraits(shareRoot, found.teacher).catch(() => []);
        const matched = lib.find((p) => path.basename(p) === input.portraitId);
        if (matched) {
          srcFile = matched;
          isTransparentLib = true;
        }
      }
    }
    if (!srcFile && input.selectedFrameFile) {
      const cand = path.join(candDir, path.basename(input.selectedFrameFile));
      if (fs.existsSync(cand)) srcFile = cand;
    }
    if (!srcFile || !fs.existsSync(srcFile)) {
      throw new Error("未找到所选人物画面");
    }

    const st = await fsp.stat(srcFile);
    const hash = crypto
      .createHash("sha256")
      .update(`${srcFile}:${st.mtimeMs}:${beauty.toFixed(2)}:${isTransparentLib}`)
      .digest("hex")
      .slice(0, 16);
    const previewDir = path.join(os.tmpdir(), "liveclip-cover-preview");
    await fsp.mkdir(previewDir, { recursive: true });
    const outPng = path.join(previewDir, `cutout_${hash}.png`);

    if (!fs.existsSync(outPng)) {
      let done = false;
      if (!isTransparentLib) {
        done = await cutoutPersonWithWhiteOutline({
          assetsDir,
          sourceFramePath: srcFile,
          outputPngPath: outPng,
          strokePx: 14,
          beautyStrength: beauty,
        });
      }
      if (!done) {
        const browser = await launchCrossPlatformChromium();
        if (!browser) throw new Error("未检测到 Chrome 或 Edge，无法预览抠图");
        try {
          await cutoutPersonCrossPlatformInBrowser({
            browser,
            sourceFramePath: srcFile,
            outputPngPath: outPng,
            strokePx: 14,
            beautyStrength: isTransparentLib ? 0 : beauty,
            requireTransparent: isTransparentLib,
            localPicture: Boolean(input.portraitId),
          });
        } finally {
          await browser.close();
        }
      }
    }

    const ver = Date.now();
    const base = this.mediaServer
      ? await this.mediaServer.registerFileUrl(outPng)
      : `local-media://file?path=${encodeURIComponent(outPng)}`;
    return {
      ok: true,
      cutoutUrl: `${base}${base.includes("?") ? "&" : "?"}v=${ver}`,
    };
  }

  private async enqueueRemoteBeautyJob(
    found: ReviewableClipSummary,
    input: ApplyJianyingBeautyInput,
    extraReason?: string,
  ): Promise<JianyingBeautyJobStatus> {
    const shareRoot = await this.isShareHealthyQuick(true);
    if (!shareRoot) {
      return {
        ok: false,
        candidate_id: input.candidate_id,
        mode: "unavailable",
        status: "failed",
        message: "本机未就绪剪映 MCP，且当前共享盘未连通，无法派单给云端电脑（192.168.12.2）。请先连好共享盘后重试。",
        updated_at: new Date().toISOString(),
      };
    }

    const relPath = path.relative(path.resolve(shareRoot), path.resolve(found.videoPath)).replace(/\\/g, "/");
    if (!relPath || relPath.startsWith("..")) {
      return {
        ok: false,
        candidate_id: input.candidate_id,
        mode: "unavailable",
        status: "failed",
        message: "当前片子不在共享盘目录内，云端电脑无法读取；请确保片子保存在共享盘后再点「用剪映加美颜」。",
        updated_at: new Date().toISOString(),
      };
    }

    const pendingDir = path.join(shareRoot, "_review_queue", "beauty_pending");
    await fsp.mkdir(pendingDir, { recursive: true });
    const safeId = input.candidate_id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
    const jobId = `beauty_${safeId}_${Date.now()}`;
    const fileName = `${jobId}.json`;
    const payload = {
      schema: "liveclip-jianying-beauty-job/v1",
      job_id: jobId,
      candidate_id: input.candidate_id,
      teacher_name: input.teacher_name || found.teacher,
      relative_video_path: relPath,
      beauty_params: input.beauty_params,
      project: input.project,
      cut_segments: input.cut_segments || [],
      created_at: new Date().toISOString(),
    };
    await fsp.writeFile(path.join(pendingDir, fileName), JSON.stringify(payload, null, 2), "utf8");

    const statusObj: JianyingBeautyJobStatus & { queueFileName?: string } = {
      ok: true,
      candidate_id: input.candidate_id,
      mode: "remote_queue",
      status: "queued",
      job_id: jobId,
      queueFileName: fileName,
      message: extraReason
        ? `${extraReason}，已自动转交云端电脑（192.168.12.2）排队套用剪映原生美颜…`
        : "已自动派给云端电脑（192.168.12.2）排队套用剪映原生美颜，完成后会自动刷新预览。",
      updated_at: new Date().toISOString(),
    };
    this.beautyJobs.set(input.candidate_id, statusObj);
    const { queueFileName: _q, ...clean } = statusObj;
    return clean;
  }

  /**
   * Dual-channel Jianying Native Beauty:
   * - Machine WITH Jianying + MCP: runs local `jianying-mcp` in background on `_editable/base_clean.mp4`
   *   -> writes `_editable/base_beauty.mp4` -> re-composites crisp subtitles/boards/mosaics on top.
   * - Machine WITHOUT Jianying (or older Jianying): enqueues job to `<shareRoot>/_review_queue/beauty_pending/`
   *   for the always-on office PC (192.168.12.2) to process automatically!
   */
  async applyJianyingBeauty(input: ApplyJianyingBeautyInput): Promise<JianyingBeautyJobStatus> {
    const found = await this.resolveClipTarget(input.candidate_id, input.video_path);
    if (!found) {
      return {
        ok: false,
        candidate_id: input.candidate_id,
        mode: "unavailable",
        status: "failed",
        message: "未找到对应的成片文件，请确认共享盘连通后点「刷新」重试。",
        updated_at: new Date().toISOString(),
      };
    }

    const editableDir = path.join(path.dirname(found.videoPath), "_editable");
    const cleanBasePath = path.join(editableDir, "base_clean.mp4");
    const baseSource = fs.existsSync(cleanBasePath) ? cleanBasePath : found.videoPath;
    const beautyOutPath = path.join(editableDir, "base_beauty.mp4");

    const hasLocalApp = Boolean(detectJianyingAppPath());
    const hasLocalMcp = Boolean(resolveJianyingMcpEndpoint());

    if (!hasLocalApp || !hasLocalMcp) {
      return this.enqueueRemoteBeautyJob(found, input);
    }

    const jobId = `local_beauty_${Date.now()}`;
    const initial: JianyingBeautyJobStatus = {
      ok: true,
      candidate_id: input.candidate_id,
      mode: "local_mcp",
      status: "running",
      job_id: jobId,
      message: "正在连接本机剪映专业版套用原生美颜…",
      updated_at: new Date().toISOString(),
    };
    this.beautyJobs.set(input.candidate_id, initial);

    // Run asynchronously so UI stays 100% responsive and polls progress smoothly
    void (async () => {
      try {
        await fsp.mkdir(editableDir, { recursive: true });
        const safeId = input.candidate_id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
        const workDir = path.join(os.tmpdir(), "liveclip-jy-beauty", safeId);
        const res = await runJianyingMcpBeautyOnBase({
          baseVideoPath: baseSource,
          outputVideoPath: beautyOutPath,
          beautyParams: input.beauty_params,
          teacherName: input.teacher_name || found.teacher,
          workDir,
          onStatus: (msg) => {
            this.beautyJobs.set(input.candidate_id, {
              ok: true,
              candidate_id: input.candidate_id,
              mode: "local_mcp",
              status: "running",
              job_id: jobId,
              message: msg,
              updated_at: new Date().toISOString(),
            });
          },
        });

        if (res.status === "needs_upgrade") {
          // If local Jianying is too old for MCP AND shared drive is connected, seamlessly route to 192.168.12.2!
          const shareRoot = await this.isShareHealthyQuick(false);
          if (shareRoot && path.resolve(found.videoPath).startsWith(path.resolve(shareRoot))) {
            await this.enqueueRemoteBeautyJob(found, input, "本机剪映需升级才支持直连");
            return;
          }
          this.beautyJobs.set(input.candidate_id, {
            ok: false,
            candidate_id: input.candidate_id,
            mode: "local_mcp",
            status: "needs_upgrade",
            job_id: jobId,
            message: res.message,
            updated_at: new Date().toISOString(),
          });
          return;
        }

        if (!res.ok) {
          this.beautyJobs.set(input.candidate_id, {
            ok: false,
            candidate_id: input.candidate_id,
            mode: "local_mcp",
            status: "failed",
            job_id: jobId,
            message: res.message,
            updated_at: new Date().toISOString(),
          });
          return;
        }

        // Re-composite crisp subtitles/boards/mosaics on top of newly beautified base_beauty.mp4!
        this.beautyJobs.set(input.candidate_id, {
          ok: true,
          candidate_id: input.candidate_id,
          mode: "local_mcp",
          status: "running",
          job_id: jobId,
          message: "剪映美颜底片已回传，正在合成高清成片…",
          updated_at: new Date().toISOString(),
        });
        const ffmpegBin = this.resolveFfmpegBin();
        const ffprobeBin = this.resolveFfprobeBin(ffmpegBin);
        const shareRoot = String(this.settings.get().clipShareRootPath ?? "").trim();
        await rerenderReviewClipInPlace({
          clipVideoPath: found.videoPath,
          srtPath: found.srtPath,
          projectData: { ...input.project, beautyParams: input.beauty_params } as unknown as LiveClipProjectData,
          cutSegments: input.cut_segments || [],
          annotations: [],
          beautyParams: input.beauty_params,
          ffmpegBin,
          ffprobeBin,
          shareRootPath: shareRoot && fs.existsSync(shareRoot) ? shareRoot : undefined,
        });

        this.beautyJobs.set(input.candidate_id, {
          ok: true,
          candidate_id: input.candidate_id,
          mode: "local_mcp",
          status: "done",
          job_id: jobId,
          message: "剪映原生美颜已完成，成片与左侧预览已自动更新！",
          updated_at: new Date().toISOString(),
        });
      } catch (error) {
        this.beautyJobs.set(input.candidate_id, {
          ok: false,
          candidate_id: input.candidate_id,
          mode: "local_mcp",
          status: "failed",
          job_id: jobId,
          message: error instanceof Error ? error.message : String(error),
          updated_at: new Date().toISOString(),
        });
      }
    })();

    return initial;
  }

  async pollJianyingBeautyStatus(candidateId: string): Promise<JianyingBeautyJobStatus> {
    const existing = this.beautyJobs.get(candidateId);
    if (existing && existing.mode === "local_mcp") {
      const { queueFileName: _q, ...clean } = existing;
      return clean;
    }

    const shareRoot = await this.isShareHealthyQuick(false);
    if (shareRoot) {
      const qRoot = path.join(shareRoot, "_review_queue");
      const safeId = candidateId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
      const targetName = existing?.queueFileName;
      const checkDir = async (sub: string): Promise<{ file: string; path: string } | null> => {
        const dir = path.join(qRoot, sub);
        if (targetName) {
          const p = path.join(dir, targetName);
          try {
            await fsp.access(p);
            return { file: targetName, path: p };
          } catch {
            // fall through
          }
        }
        try {
          const files = (await fsp.readdir(dir))
            .filter((f) => f.endsWith(".json") && f.includes(`beauty_${safeId}_`))
            .sort();
          const last = files[files.length - 1];
          return last ? { file: last, path: path.join(dir, last) } : null;
        } catch {
          return null;
        }
      };

      const doneHit = await checkDir("beauty_done");
      if (doneHit) {
        let msg = "云端电脑已完成剪映原生美颜，预览与成片已自动更新！";
        try {
          const j = JSON.parse(await fsp.readFile(doneHit.path, "utf8")) as { message?: string };
          if (j.message) msg = j.message;
        } catch {
          // ignore
        }
        const res: JianyingBeautyJobStatus = {
          ok: true,
          candidate_id: candidateId,
          mode: "remote_queue",
          status: "done",
          message: msg,
          updated_at: new Date().toISOString(),
        };
        this.beautyJobs.set(candidateId, { ...res, queueFileName: doneHit.file });
        return res;
      }

      const failHit = await checkDir("beauty_failed");
      if (failHit) {
        let msg = "云端电脑处理剪映美颜时出错，请稍后重试。";
        try {
          const j = JSON.parse(await fsp.readFile(failHit.path, "utf8")) as { message?: string };
          if (j.message) msg = j.message;
        } catch {
          // ignore
        }
        const res: JianyingBeautyJobStatus = {
          ok: false,
          candidate_id: candidateId,
          mode: "remote_queue",
          status: "failed",
          message: msg,
          updated_at: new Date().toISOString(),
        };
        this.beautyJobs.set(candidateId, { ...res, queueFileName: failHit.file });
        return res;
      }

      const procHit = await checkDir("beauty_processing");
      if (procHit) {
        return {
          ok: true,
          candidate_id: candidateId,
          mode: "remote_queue",
          status: "running",
          message: "云端电脑（192.168.12.2）已接单，正在剪映中精修人像美颜…",
          updated_at: new Date().toISOString(),
        };
      }

      const pendHit = await checkDir("beauty_pending");
      if (pendHit) {
        return {
          ok: true,
          candidate_id: candidateId,
          mode: "remote_queue",
          status: "queued",
          message: "美颜单已送达共享盘，等待云端电脑（192.168.12.2）自动接单…",
          updated_at: new Date().toISOString(),
        };
      }
    }

    if (existing) {
      const { queueFileName: _q, ...clean } = existing;
      return clean;
    }

    return {
      ok: true,
      candidate_id: candidateId,
      mode: detectJianyingAppPath() && resolveJianyingMcpEndpoint() ? "local_mcp" : "remote_queue",
      status: "idle",
      message: "",
    };
  }

  getBeautyWorkerState(): BeautyWorkerState {
    const enabled = Boolean(this.database.getSetting<boolean>(BEAUTY_WORKER_SETTING_KEY, false));
    return {
      enabled,
      mcpInstalled: Boolean(resolveJianyingMcpEndpoint()),
      jianyingInstalled: Boolean(detectJianyingAppPath()),
      busy: this.beautyWorkerBusy,
      lastMessage: this.beautyWorkerLastMessage || undefined,
      processedCount: this.beautyWorkerProcessedCount,
    };
  }

  setBeautyWorkerEnabled(enabled: boolean): BeautyWorkerState {
    this.database.setSetting(BEAUTY_WORKER_SETTING_KEY, Boolean(enabled));
    if (enabled) {
      this.startBeautyWorkerIfEnabled();
    } else {
      this.stopBeautyWorker();
    }
    return this.getBeautyWorkerState();
  }

  startBeautyWorkerIfEnabled(): void {
    const enabled = Boolean(this.database.getSetting<boolean>(BEAUTY_WORKER_SETTING_KEY, false));
    if (!enabled) return;
    if (this.beautyWorkerTimer) return;
    void this.pollCloudBeautyQueueOnce();
    this.beautyWorkerTimer = setInterval(() => {
      void this.pollCloudBeautyQueueOnce();
    }, 15_000);
    this.beautyWorkerTimer.unref?.();
  }

  stopBeautyWorker(): void {
    if (this.beautyWorkerTimer) {
      clearInterval(this.beautyWorkerTimer);
      this.beautyWorkerTimer = null;
    }
  }

  private async pollCloudBeautyQueueOnce(): Promise<void> {
    if (this.beautyWorkerBusy) return;
    if (!detectJianyingAppPath() || !resolveJianyingMcpEndpoint()) {
      this.beautyWorkerLastMessage = "本机未检测到剪映专业版或剪映 MCP，等待就绪。";
      return;
    }
    const shareRoot = await this.isShareHealthyQuick(false);
    if (!shareRoot) return;

    const qRoot = path.join(shareRoot, "_review_queue");
    const pendingDir = path.join(qRoot, "beauty_pending");
    const procDir = path.join(qRoot, "beauty_processing");
    const doneDir = path.join(qRoot, "beauty_done");
    const failDir = path.join(qRoot, "beauty_failed");

    let files: string[] = [];
    try {
      files = (await fsp.readdir(pendingDir)).filter((f) => f.endsWith(".json")).sort();
    } catch {
      return;
    }
    if (files.length === 0) return;

    const targetFile = files[0]!;
    this.beautyWorkerBusy = true;
    try {
      await fsp.mkdir(procDir, { recursive: true });
      await fsp.mkdir(doneDir, { recursive: true });
      await fsp.mkdir(failDir, { recursive: true });

      const pendPath = path.join(pendingDir, targetFile);
      const procPath = path.join(procDir, targetFile);
      try {
        await fsp.rename(pendPath, procPath);
      } catch {
        return; // Picked up by another worker
      }

      const job = JSON.parse(await fsp.readFile(procPath, "utf8")) as {
        job_id?: string;
        candidate_id: string;
        teacher_name?: string;
        relative_video_path: string;
        beauty_params: TeacherBeautyProfile["params"];
        project: ReviewEditableProject;
        cut_segments?: ApplyJianyingBeautyInput["cut_segments"];
      };

      this.beautyWorkerLastMessage = `正在用剪映处理「${job.teacher_name || "老师"}」美颜单…`;
      const clipVideoPath = path.join(shareRoot, job.relative_video_path);
      if (!fs.existsSync(clipVideoPath)) {
        throw new Error(`未找到共享盘成片：${job.relative_video_path}`);
      }
      const editableDir = path.join(path.dirname(clipVideoPath), "_editable");
      await fsp.mkdir(editableDir, { recursive: true });
      const cleanBasePath = path.join(editableDir, "base_clean.mp4");
      const baseSource = fs.existsSync(cleanBasePath) ? cleanBasePath : clipVideoPath;
      const beautyOutPath = path.join(editableDir, "base_beauty.mp4");
      const workDir = path.join(os.tmpdir(), "liveclip-jy-beauty", job.job_id || "worker");

      const res = await runJianyingMcpBeautyOnBase({
        baseVideoPath: baseSource,
        outputVideoPath: beautyOutPath,
        beautyParams: job.beauty_params,
        teacherName: job.teacher_name,
        workDir,
        onStatus: (m) => {
          this.beautyWorkerLastMessage = m;
        },
      });
      if (!res.ok) {
        throw new Error(res.message);
      }

      const ffmpegBin = this.resolveFfmpegBin();
      const ffprobeBin = this.resolveFfprobeBin(ffmpegBin);
      await rerenderReviewClipInPlace({
        clipVideoPath,
        srtPath: await findMatchingSrtPathAsync(clipVideoPath),
        projectData: { ...job.project, beautyParams: job.beauty_params } as unknown as LiveClipProjectData,
        cutSegments: job.cut_segments || [],
        annotations: [],
        beautyParams: job.beauty_params,
        ffmpegBin,
        ffprobeBin,
        shareRootPath: shareRoot,
      });

      const doneReceipt = {
        ...job,
        status: "done",
        message: "云端电脑已完成剪映原生美颜，预览与成片已自动更新！",
        finished_at: new Date().toISOString(),
      };
      await fsp.writeFile(path.join(doneDir, targetFile), JSON.stringify(doneReceipt, null, 2), "utf8");
      await fsp.rm(procPath, { force: true }).catch(() => undefined);
      this.beautyWorkerProcessedCount += 1;
      this.beautyWorkerLastMessage = `已完成 ${this.beautyWorkerProcessedCount} 单（最近：${job.teacher_name || "老师"}）`;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.beautyWorkerLastMessage = `接单失败：${msg}`;
      try {
        const procPath = path.join(procDir, targetFile);
        const failReceipt = {
          status: "failed",
          message: msg,
          finished_at: new Date().toISOString(),
        };
        await fsp.writeFile(path.join(failDir, targetFile), JSON.stringify(failReceipt, null, 2), "utf8");
        await fsp.rm(procPath, { force: true }).catch(() => undefined);
      } catch {
        // ignore
      }
    } finally {
      this.beautyWorkerBusy = false;
    }
  }

  saveReviewDraft(patch: JianyingReviewPatchV1): { ok: boolean; saved_at: string } {
    const key = `${REVIEW_DRAFT_PREFIX}${patch.candidate_id || "default"}`;
    const savedAt = new Date().toISOString();
    this.database.setSetting(key, { ...patch, exported_at: savedAt });
    return { ok: true, saved_at: savedAt };
  }

  async getJianyingStatus(): Promise<JianyingClientStatus> {
    const appPath = detectJianyingAppPath();
    if (!appPath) {
      return {
        available: false,
        ready: false,
        agent_ready: false,
        agent_session_ready: false,
        reason: "本机未检测到剪映专业版，提交修改时将自动通过共享盘同步给剪辑机处理。",
      };
    }
    return {
      available: true,
      ready: true,
      agent_ready: true,
      agent_session_ready: true,
      logged_in: true,
      reason: `已检测到本机剪映（${path.basename(appPath)}）`,
    };
  }

  private saveTaskRecord(
    candidateId: string | undefined,
    record: PollJianyingTaskResult & { candidateId?: string; queueFileName?: string; queueBaseRoot?: string },
  ): void {
    this.activeTasks.set(record.task_id, record);
    if (candidateId) {
      this.database.setSetting(`${REVIEW_TASK_PREFIX}${candidateId}`, record);
    }
  }

  async submitReviewToJianying(input: {
    patch: JianyingReviewPatchV1;
    request_id: string;
    export_after_edit?: false;
    attachment_paths?: string[];
  }): Promise<SubmitJianyingResult> {
    const status = await this.getJianyingStatus();
    const profile = this.listTeacherBeautyProfiles().find(
      (p) =>
        p.profile_name === input.patch.jianying_target.teacher_beauty_profile ||
        p.teacher_id === input.patch.jianying_target.teacher_id,
    );
    const prompt = buildJianyingPromptFromPatch(input.patch, profile);
    this.saveReviewDraft(input.patch);

    const taskId = `jy_${input.request_id}`;
    const nowIso = new Date().toISOString();

    // Case 1: Local Jianying installed -> create a REAL openable Jianying 12.0.0 draft directly
    // in the local drafts folder (never dumps junk files into shared drive `_review_queue`!).
    if (status.available) {
      const clips = await this.listReviewableClips();
      const matchedClip = clips.find((c) => c.candidateId === input.patch.candidate_id);
      const draftsRoot = detectJianyingDraftsRoot();

      if (matchedClip && draftsRoot) {
        const draftBaseName = `${matchedClip.teacher}_${matchedClip.title}`.slice(0, 48);
        const cleanBasePath = path.join(path.dirname(matchedClip.videoPath), "_editable", "base_clean.mp4");
        let captionsForDraft: Array<{ start: number; end: number; text: string }> = [];
        if (matchedClip.srtPath && fs.existsSync(matchedClip.srtPath)) {
          captionsForDraft = parseSrtCaptions(await fsp.readFile(matchedClip.srtPath, "utf8"));
        }
        // Apply any text edits from the patch directly into the Jianying editable subtitle track!
        for (const te of input.patch.text_edits || []) {
          if (te.scope === "caption" && captionsForDraft[te.index]) {
            captionsForDraft[te.index]!.text = te.new_text;
          }
        }
        const titleMainEdit = (input.patch.text_edits || []).find(
          (te) => te.scope === "title" && te.field === "main",
        );
        const titleSubEdit = (input.patch.text_edits || []).find(
          (te) => te.scope === "title" && te.field === "sub1",
        );

        const created = await createLocalJianyingDraft({
          draftsRoot,
          draftBaseName,
          sourceVideoPath: matchedClip.videoPath,
          cleanBaseVideoPath: fs.existsSync(cleanBasePath) ? cleanBasePath : undefined,
          captions: captionsForDraft,
          topTitle: {
            main:
              titleMainEdit && titleMainEdit.scope === "title"
                ? titleMainEdit.new_text
                : matchedClip.title.slice(0, 12),
            sub:
              titleSubEdit && titleSubEdit.scope === "title"
                ? titleSubEdit.new_text
                : matchedClip.title.length > 12
                  ? matchedClip.title.slice(12, 24)
                  : "",
          },
          cutSegments: input.patch.cut_segments || [],
          promptText: prompt,
          ffmpegBin: this.settings.get().ffmpegPath,
          ffprobeBin: this.settings.get().ffprobePath,
        });

        const hasExtraManualEdits =
          (input.patch.visual_annotations?.length ?? 0) > 0 ||
          (input.patch.beauty_adjustments?.length ?? 0) > 0 ||
          (input.patch.text_edits?.length ?? 0) > 0;

        const stageLabel = hasExtraManualEdits
          ? "已在本机剪映建好草稿 · 待粘贴精修指令"
          : "已在本机剪映建好草稿（删段已生效）";
        const summary = hasExtraManualEdits
          ? `已在本机剪映新建草稿「${created.draftName}」（视频与删段已导入，1080×1920 竖屏）。因本机尚未接剪映官方 MCP，请点「在剪映中打开」并「一键复制精修指令」贴给剪映 AI 助手执行打码与美颜。`
          : `已在本机剪映新建草稿「${created.draftName}」（已按你的标删切好时间轴，打开剪映就能直接看到）。`;

        const taskRecord: PollJianyingTaskResult & { candidateId?: string } = {
          task_id: taskId,
          candidateId: input.patch.candidate_id,
          status: hasExtraManualEdits ? "needs_user_action" : "completed",
          mode: "local_draft",
          stage_label: stageLabel,
          draft_name: created.draftName,
          draft_path: created.draftPath,
          prompt_text: prompt,
          updated_at: nowIso,
          summary,
        };
        this.saveTaskRecord(input.patch.candidate_id, taskRecord);

        return {
          ok: true,
          request_id: input.request_id,
          task_id: taskId,
          project_id: created.draftId,
          mode: "local_draft",
          draft_name: created.draftName,
          draft_path: created.draftPath,
          prompt_text: prompt,
          stage_label: stageLabel,
          status: hasExtraManualEdits ? "needs_user_action" : "completed",
          message: summary,
        };
      }
    }

    // Case 2: No local Jianying installed -> sync lightweight patch to shared drive queue for editing machine
    const synced = await this.syncPatchToEditMachine(input.patch, prompt);
    const taskRecord: PollJianyingTaskResult & {
      candidateId?: string;
      queueFileName?: string;
      queueBaseRoot?: string;
    } = {
      task_id: taskId,
      candidateId: input.patch.candidate_id,
      status: "pending",
      mode: "remote_queue",
      stage_label: "待剪辑机接单",
      prompt_text: prompt,
      updated_at: nowIso,
      heartbeat_seconds: 5,
      summary: "已发送给剪辑机队列，正在等待剪辑机接单处理…",
      queueFileName: synced.queue_file_name,
      queueBaseRoot: synced.queue_base_root,
    };
    this.saveTaskRecord(input.patch.candidate_id, taskRecord);

    return {
      ok: true,
      request_id: input.request_id,
      task_id: taskId,
      project_id: input.patch.jianying_target.project_id,
      mode: "remote_queue",
      prompt_text: prompt,
      stage_label: "待剪辑机接单",
      status: "queued",
      message: taskRecord.summary,
    };
  }

  async pollJianyingTask(input: PollJianyingTaskInput): Promise<PollJianyingTaskResult> {
    const existing = this.activeTasks.get(input.task_id);
    if (!existing) {
      return {
        task_id: input.task_id,
        status: "completed",
        heartbeat_seconds: 5,
        summary: "请打开剪映草稿确认。",
      };
    }

    if (existing.mode === "remote_queue" && existing.queueBaseRoot && existing.queueFileName) {
      const qRoot = path.join(existing.queueBaseRoot, "_review_queue");
      const fname = existing.queueFileName;
      const donePath = path.join(qRoot, "done", fname);
      const failPath = path.join(qRoot, "failed", fname);
      const procPath = path.join(qRoot, "processing", fname);
      const pendPath = path.join(qRoot, "pending", fname);

      let nextStatus = existing.status;
      let nextStage = existing.stage_label;
      let nextSummary = existing.summary;

      if (fs.existsSync(donePath)) {
        nextStatus = "completed";
        nextStage = "剪辑机已修改完成（停在草稿）";
        nextSummary = "剪辑机已完成修改并停在剪映草稿，请确认最终效果。";
      } else if (fs.existsSync(failPath)) {
        nextStatus = "failed";
        nextStage = "剪辑机处理失败";
        nextSummary = "剪辑机处理该修改单时出错，可重新提交或联系剪辑同事查看。";
      } else if (fs.existsSync(procPath)) {
        nextStatus = "running";
        nextStage = "剪辑机正在剪映中执行…";
        nextSummary = "剪辑机已接单，正在剪映里执行你的修改单…";
      } else if (fs.existsSync(pendPath)) {
        nextStatus = "pending";
        nextStage = "待剪辑机接单";
        nextSummary = "修改单已送达共享盘，等待剪辑机自动接单…";
      }

      if (nextStatus !== existing.status || nextStage !== existing.stage_label) {
        existing.status = nextStatus;
        existing.stage_label = nextStage;
        existing.summary = nextSummary;
        existing.updated_at = new Date().toISOString();
        this.saveTaskRecord(existing.candidateId, existing);
      }
    }

    const { candidateId: _c, queueFileName: _f, queueBaseRoot: _r, ...clean } = existing;
    return clean;
  }

  async openInJianying(_projectId: string): Promise<{ ok: boolean; message?: string }> {
    const appPath = detectJianyingAppPath();
    if (!appPath) {
      return { ok: false, message: "本机未安装剪映专业版，请在装有剪映的剪辑机打开草稿。" };
    }
    if (process.platform === "darwin") {
      await execFileAsync("open", ["-a", appPath]);
    } else {
      await shell.openPath(appPath);
    }
    return { ok: true, message: "已打开剪映专业版（如草稿列表未立刻刷新，切一下首页或重开剪映即可看到）" };
  }

  async syncPatchToEditMachine(
    patch: JianyingReviewPatchV1,
    prebuiltPrompt?: string,
  ): Promise<{
    ok: boolean;
    sync_target?: string;
    message?: string;
    queue_file_name?: string;
    queue_base_root?: string;
  }> {
    const shareRoot = String(this.settings.get().clipShareRootPath ?? "").trim();
    let reconnectHint = "";
    if (shareRoot && this.shareStorage) {
      const shareStatus = await this.shareStorage.ensureConnected({
        allowReconnect: true,
        force: true,
        requireWrite: true,
      });
      if (!shareStatus.connected) {
        reconnectHint = shareStatus.message;
      }
    }
    const baseRoot =
      shareRoot && fs.existsSync(shareRoot)
        ? shareRoot
        : path.join(this.settings.get().workspacePath, "review_queue_fallback");

    const queueDir = path.join(baseRoot, "_review_queue", "pending");
    fs.mkdirSync(queueDir, { recursive: true });

    const safeId = String(patch.candidate_id || patch.jianying_target.project_id || "clip")
      .replace(/[^A-Za-z0-9_-]+/g, "_")
      .slice(0, 60);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

    let relativeVideoPath = "";
    if (shareRoot && fs.existsSync(shareRoot)) {
      const matched = resolveClipMediaFiles({
        shareRootPath: shareRoot,
        clipUid: patch.candidate_id,
        contentCode: patch.jianying_target.project_name.split("_")[0],
      });
      if (matched.videoPath) {
        relativeVideoPath = path.relative(shareRoot, matched.videoPath).replace(/\\/g, "/");
      }
    }

    const profile = this.listTeacherBeautyProfiles().find(
      (p) =>
        p.profile_name === patch.jianying_target.teacher_beauty_profile ||
        p.teacher_id === patch.jianying_target.teacher_id,
    );
    const promptText = prebuiltPrompt || buildJianyingPromptFromPatch(patch, profile);

    const payload = {
      ...patch,
      exported_at: new Date().toISOString(),
      relative_media_path: relativeVideoPath || undefined,
      jianying_prompt: promptText,
    };

    const queueFileName = `${stamp}_${safeId}.json`;
    const jsonPath = path.join(queueDir, queueFileName);
    const txtPath = path.join(queueDir, `${stamp}_${safeId}_可读指令.txt`);
    const tmpJson = `${jsonPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpJson, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(tmpJson, jsonPath);
    fs.writeFileSync(txtPath, promptText, "utf8");

    const relTarget =
      shareRoot && fs.existsSync(shareRoot)
        ? path.relative(shareRoot, jsonPath).replace(/\\/g, "/")
        : jsonPath;

    return {
      ok: true,
      sync_target: relTarget,
      queue_file_name: queueFileName,
      queue_base_root: baseRoot,
      message:
        shareRoot && fs.existsSync(shareRoot)
          ? "已发送给共享盘剪辑机队列，工作台将自动跟踪进度。"
          : reconnectHint
            ? `${reconnectHint}；修改单已暂存本机。`
            : "未配置共享盘，修改单已暂存本机。",
    };
  }
}
