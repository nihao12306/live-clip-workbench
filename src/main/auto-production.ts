import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { app, Notification } from "electron";
import type { TeacherBeautyParams, TeacherBeautyProfile } from "../shared/jianying-review";
import type {
  AutoProductionFramingPreset,
  AutoProductionProgress,
  AutoProductionRequest,
  AutoProductionResult,
  AutoProductionTaskItem,
} from "../shared/publisher";
import type { TextClip, TextJob } from "../shared/text-selection";
import { formatAssetUsageSummary, type AssetProvenance } from "./asset-library";
import { renderRouteACovers } from "./auto-production-cover";
import {
  buildTimedSubtitleCues,
  buildWordAccurateCutSegments,
  type AccurateCutSegment,
  type WordTimingToken,
} from "./auto-production-cut";
import {
  buildVideoBeautyFilter,
  computeCoverBeautyStrength,
  pickHardwareVideoEncoderArgs,
  planLiveClipDisplayJson,
  renderWithLiveClipEngine,
} from "./auto-production-liveclip";
import type { VisualPlannerLlmConfig } from "./auto-production-visuals";
import type { FeishuDriveService } from "./feishu-drive";
import type { SettingsService } from "./settings";
import type { ShareStorageService } from "./share-storage";
import type { TingwuSourceAdapter } from "./source-adapters";
import { stableClipUid, type ResolvedBitableConfig } from "./text-feishu-bitable";
import type { TextWorkbench } from "./text-workbench";

const execFileAsync = promisify(execFile);

export interface CutSegmentPlan {
  startSec: number;
  endSec: number;
  text: string;
  isHook?: boolean;
  hasWordTimings?: boolean;
  sourceWords?: Array<{ startSec: number; endSec: number; text: string }>;
}

function sanitizeFileSegment(value: string): string {
  return String(value || "")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 50);
}

/**
 * Word- and character-range-accurate segment builder:
 * respects every in-sentence deletion so deleted speech never leaks into output clips.
 */
export function buildCutSegmentsFromTextClip(
  clip: TextClip,
  wordTokens: WordTimingToken[] = [],
): CutSegmentPlan[] {
  return buildWordAccurateCutSegments(clip, wordTokens).map((seg) => ({
    startSec: seg.startSec,
    endSec: seg.endSec,
    text: seg.text,
    isHook: seg.isHook,
    hasWordTimings: seg.hasWordTimings,
    sourceWords: seg.sourceWords,
  }));
}

/**
 * Balanced Chinese subtitle splitter & word-aligned zero-drift SRT generator.
 */
export function buildSrtFromCutSegments(
  segments: CutSegmentPlan[],
  actualDurationsSec?: number[],
): { srt: string; totalDurationSec: number } {
  const accurate: AccurateCutSegment[] = segments.map((seg, idx) => ({
    unitId: `seg_${idx}`,
    startSec: seg.startSec,
    endSec: seg.endSec,
    text: seg.text,
    isHook: Boolean(seg.isHook),
    hasWordTimings: Boolean(seg.hasWordTimings),
    sourceWords: seg.sourceWords ?? [
      { startSec: seg.startSec, endSec: seg.endSec, text: seg.text },
    ],
  }));
  const { srt, totalDurationSec } = buildTimedSubtitleCues(accurate, actualDurationsSec);
  return { srt, totalDurationSec: Number(totalDurationSec.toFixed(2)) };
}

export function resolveFfmpegBin(settings?: SettingsService): string {
  const isWin = process.platform === "win32";
  const binName = isWin ? "ffmpeg.exe" : "ffmpeg";
  const configured = settings?.get().ffmpegPath;
  const resBase = process.resourcesPath || "";
  const candidates = [
    configured,
    resBase ? path.join(resBase, "ffmpeg-bin", binName) : "",
    path.join(process.cwd(), "vendor", "ffmpeg-bin", binName),
    path.join(os.homedir(), ".local", "bin", binName),
    ...(isWin
      ? [
          "C:\\ffmpeg\\bin\\ffmpeg.exe",
          path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
        ]
      : ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"]),
    binName,
  ].filter((x): x is string => Boolean(x));
  for (const candidate of candidates) {
    if (candidate === binName || fs.existsSync(candidate)) return candidate;
  }
  throw new Error("本机尚未检测到内置视频处理组件（ffmpeg），请重新安装最新版工作台。");
}

export function resolveFfprobeBin(settings: SettingsService | undefined, ffmpegBin: string): string {
  const isWin = process.platform === "win32";
  const binName = isWin ? "ffprobe.exe" : "ffprobe";
  const configured = settings?.get().ffprobePath;
  const resBase = process.resourcesPath || "";
  const sibling =
    ffmpegBin !== "ffmpeg" && ffmpegBin !== "ffmpeg.exe"
      ? path.join(path.dirname(ffmpegBin), binName)
      : "";
  const candidates = [
    configured,
    sibling,
    resBase ? path.join(resBase, "ffmpeg-bin", binName) : "",
    path.join(process.cwd(), "vendor", "ffmpeg-bin", binName),
    path.join(os.homedir(), ".local", "bin", binName),
    ...(isWin ? ["C:\\ffmpeg\\bin\\ffprobe.exe"] : ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe"]),
    binName,
  ].filter((x): x is string => Boolean(x));
  for (const candidate of candidates) {
    if (candidate === binName || fs.existsSync(candidate)) return candidate;
  }
  return binName;
}

async function probeMediaDurationSec(ffprobeBin: string, filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      ffprobeBin,
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        filePath,
      ],
      { timeout: 15_000 },
    );
    const val = Number.parseFloat(stdout.trim());
    return Number.isFinite(val) && val > 0 ? val : null;
  } catch {
    return null;
  }
}

export function resolvePlaywrightChromium(): {
  chromium: any;
  chromeChannel: "chrome" | "msedge" | undefined;
} | null {
  try {
    const candidates = [
      path.join(process.resourcesPath ?? "", "publisher-core", "node_modules", "playwright-core"),
      path.join(app?.getAppPath?.() ?? process.cwd(), "vendor", "publisher-core", "node_modules", "playwright-core"),
      path.join(process.cwd(), "vendor", "publisher-core", "node_modules", "playwright-core"),
    ];
    const found = candidates.find((p) => p && fs.existsSync(p));
    if (!found) return null;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pw = require(found);
    const hasChrome =
      process.platform === "darwin"
        ? fs.existsSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
        : process.platform === "win32"
          ? fs.existsSync("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe") ||
            fs.existsSync("C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe")
          : true;
    return { chromium: pw.chromium, chromeChannel: hasChrome ? "chrome" : "msedge" };
  } catch {
    return null;
  }
}

/**
 * Launch a headless Chromium browser across macOS & Windows:
 * Automatically tries Google Chrome -> Microsoft Edge (pre-installed on every Windows 10/11 PC) -> explicit install paths.
 */
export async function launchCrossPlatformChromium(): Promise<any | null> {
  const pw = resolvePlaywrightChromium();
  if (!pw) return null;

  const channelOrder: Array<"chrome" | "msedge"> =
    pw.chromeChannel === "msedge" ? ["msedge", "chrome"] : ["chrome", "msedge"];
  for (const ch of channelOrder) {
    try {
      return await pw.chromium.launch({ channel: ch, headless: true });
    } catch {
      // Try next browser channel
    }
  }

  const exeCandidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
        ]
      : [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ];

  for (const exe of exeCandidates) {
    if (!exe || !fs.existsSync(exe)) continue;
    try {
      return await pw.chromium.launch({ executablePath: exe, headless: true });
    } catch {
      // Try next path
    }
  }

  return null;
}

function extractFeishuMinuteToken(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const m = parsed.pathname.match(/(?:^|\/)minutes\/([A-Za-z0-9_-]+)/i);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export class AutoProductionCanceledError extends Error {
  constructor(message = "出片任务已取消") {
    super(message);
    this.name = "AutoProductionCanceledError";
  }
}

export interface RemotePrefetchWindow {
  startSec: number;
  endSec: number;
}

/**
 * Merges nearby micro-segments (gap <= 20s) into compact remote prefetch windows
 * with 2s safety padding so remote streams avoid redundant HTTP seeks.
 */
export function planRemotePrefetchWindows(
  segments: Array<{ startSec: number; endSec: number }>,
  maxGapSec = 20,
  padSec = 2,
): RemotePrefetchWindow[] {
  if (!segments.length) return [];
  const sorted = [...segments]
    .filter((s) => Number.isFinite(s.startSec) && Number.isFinite(s.endSec) && s.endSec > s.startSec)
    .sort((a, b) => a.startSec - b.startSec);
  if (!sorted.length) return [];

  const merged: RemotePrefetchWindow[] = [
    { startSec: sorted[0]!.startSec, endSec: sorted[0]!.endSec },
  ];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i]!;
    const prev = merged[merged.length - 1]!;
    if (cur.startSec - prev.endSec <= maxGapSec) {
      prev.endSec = Math.max(prev.endSec, cur.endSec);
    } else {
      merged.push({ startSec: cur.startSec, endSec: cur.endSec });
    }
  }
  return merged.map((w) => ({
    startSec: Number(Math.max(0, w.startSec - padSec).toFixed(3)),
    endSec: Number((w.endSec + padSec).toFixed(3)),
  }));
}

/**
 * Spawns a child process (e.g. ffmpeg) with hard timeout & AbortSignal cancellation,
 * escalating from SIGTERM to SIGKILL if the process ignores SIGTERM.
 */
export function runFfmpegWithGuard(
  bin: string,
  args: string[],
  options: { timeoutMs?: number; signal?: AbortSignal; cwd?: string } = {},
): Promise<{ stdout: string; stderr: string }> {
  const timeoutMs = options.timeoutMs ?? 300_000;
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new AutoProductionCanceledError());
      return;
    }
    const child = spawn(bin, args, {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let killEscalationTimer: ReturnType<typeof setTimeout> | null = null;

    const forceTerminate = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      killEscalationTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 300);
    };

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      if (killEscalationTimer) clearTimeout(killEscalationTimer);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      forceTerminate();
      cleanup();
      reject(new AutoProductionCanceledError());
    };

    const timeoutTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      forceTerminate();
      cleanup();
      reject(new Error(`视频处理超时（超过 ${Math.max(1, Math.round(timeoutMs / 1000))} 秒）`));
    }, timeoutMs);

    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 2 * 1024 * 1024) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 2 * 1024 * 1024) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const brief = stderr.split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 240);
        reject(new Error(`处理进程异常退出（${code ?? "unknown"}）：${brief || "未知错误"}`));
      }
    });
  });
}

/**
 * Local 127.0.0.1 HTTP Range proxy backed by Node's native TLS stack.
 */
export async function startLocalRangeProxy(
  targetUrl: string,
  extraHeaders: Record<string, string> = {},
  options: { upstreamTimeoutMs?: number } = {},
): Promise<{ url: string; close: () => Promise<void> }> {
  const upstreamTimeoutMs = options.upstreamTimeoutMs ?? 60_000;
  const forward = (
    currentUrl: string,
    method: string,
    rangeHeader: string | undefined,
    res: http.ServerResponse,
    redirectsLeft: number,
  ): void => {
    const parsed = new URL(currentUrl);
    const client = parsed.protocol === "http:" ? http : https;
    const headers: Record<string, string> = {
      ...extraHeaders,
      ...(rangeHeader ? { Range: rangeHeader } : {}),
      "Accept-Encoding": "identity",
    };
    const upstream = client.request(
      parsed,
      { method, headers, timeout: upstreamTimeoutMs },
      (upRes) => {
        const status = upRes.statusCode ?? 502;
        if (
          status >= 300 &&
          status < 400 &&
          upRes.headers.location &&
          redirectsLeft > 0
        ) {
          upRes.resume();
          const nextUrl = new URL(upRes.headers.location, parsed).toString();
          forward(nextUrl, method, rangeHeader, res, redirectsLeft - 1);
          return;
        }
        const outHeaders: http.OutgoingHttpHeaders = {};
        for (const key of [
          "content-type",
          "content-length",
          "content-range",
          "accept-ranges",
          "etag",
          "last-modified",
        ]) {
          if (upRes.headers[key] !== undefined) outHeaders[key] = upRes.headers[key];
        }
        res.writeHead(status, outHeaders);
        if (method === "HEAD") {
          upRes.resume();
          res.end();
          return;
        }
        upRes.on("aborted", () => {
          if (!res.writableEnded) res.destroy();
        });
        upRes.on("error", () => {
          if (!res.writableEnded) res.destroy();
        });
        upRes.pipe(res);
      },
    );
    upstream.setTimeout(upstreamTimeoutMs, () => {
      upstream.destroy(new Error("上游响应超时"));
    });
    upstream.on("error", (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(err.message);
      } else if (!res.writableEnded) {
        res.destroy();
      }
    });
    res.once("close", () => {
      if (!res.writableEnded) upstream.destroy();
    });
    upstream.end();
  };

  const server = http.createServer((req, res) => {
    const method = req.method === "HEAD" ? "HEAD" : "GET";
    const range = typeof req.headers.range === "string" ? req.headers.range : undefined;
    forward(targetUrl, method, range, res, 5);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    server.close();
    throw new Error("启动本地读取服务失败");
  }
  return {
    url: `http://127.0.0.1:${addr.port}/source.mp4`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

export interface StandaloneProduceInput {
  clip: TextClip;
  teacher: string;
  sourceInput: string;
  sourceHeaders?: Record<string, string>;
  usedLocalFallback: boolean;
  wordTokens: WordTimingToken[];
  blackBandMode: boolean;
  framingPreset?: AutoProductionFramingPreset;
  beautyParams?: Partial<TeacherBeautyParams> | null;
  headline?: string;
  subHeadline?: string;
  outputDir: string;
  filePrefix: string;
  ffmpegBin: string;
  ffprobeBin: string;
  shareRootPath?: string;
  llm?: VisualPlannerLlmConfig;
  signal?: AbortSignal;
  onProgress?: (p: AutoProductionProgress) => void;
}

/**
 * Production pipeline uniting:
 * 1. Word-exact rough cut (honors every in-sentence deletion) + 3-way parallel pull + GPU encoding
 * 2. Sample-exact concatenation & measured-duration zero-drift balanced Chinese subtitles
 * 3. Video editor's LiveClip-0.3.0 full engine (full-width black-band vertical poster crop + animated cards + -15 LUFS)
 * 4. Route A Portrait (3:4) & Landscape (4:3) covers with native person cutout + pure-white contour stroke
 */
export async function runUpgradedProductionPipeline(
  opts: StandaloneProduceInput,
): Promise<{
  videoPath: string;
  portraitCoverPath: string;
  landscapeCoverPath: string;
  srtPath: string;
  durationSec: number;
  usedPersonCutout: boolean;
  planSource: "ai" | "fallback";
  assetUsageSummary?: string;
}> {
  const {
    clip,
    teacher,
    sourceInput,
    sourceHeaders,
    usedLocalFallback,
    wordTokens,
    blackBandMode,
    headline,
    subHeadline,
    outputDir,
    filePrefix,
    ffmpegBin,
    ffprobeBin,
    shareRootPath,
    llm,
    signal,
    onProgress,
  } = opts;

  if (signal?.aborted) throw new Error("出片任务已取消");

  const segments = buildWordAccurateCutSegments(clip, wordTokens);
  if (segments.length === 0) {
    throw new Error("当前切片没有保留的正文时间段，请先在选稿页保留内容再出片");
  }

  const title = (clip.title || clip.name || "未命名切片").trim();
  const titleSafe = sanitizeFileSegment(title);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "live-clip-prod-v3-"));
  const rangeProxy = usedLocalFallback
    ? null
    : await startLocalRangeProxy(sourceInput, sourceHeaders);
  const effectiveInput = rangeProxy ? rangeProxy.url : sourceInput;

  try {
    // 1. Cut each kept word-accurate segment with PCM audio (zero AAC drift!)
    //    and GPU hardware encoding on macOS, running 3 segments concurrently.
    const partPaths = new Array<string>(segments.length);
    const actualDurations = new Array<number>(segments.length);
    let completedParts = 0;
    let nextPartIdx = 0;
    const workerCount = Math.min(segments.length, usedLocalFallback ? 2 : 3);
    const encoderArgs = pickHardwareVideoEncoderArgs();

    const cutOne = async (i: number, useCpuFallback = false): Promise<void> => {
      if (signal?.aborted) throw new Error("出片任务已取消");
      const seg = segments[i]!;
      const partPath = path.join(workDir, `part_${String(i).padStart(3, "0")}.mkv`);
      const dur = Math.max(0.28, seg.endSec - seg.startSec);
      const inputArgs = usedLocalFallback
        ? ["-ss", seg.startSec.toFixed(3), "-i", effectiveInput]
        : [
            "-reconnect",
            "1",
            "-reconnect_streamed",
            "1",
            "-reconnect_delay_max",
            "5",
            "-ss",
            seg.startSec.toFixed(3),
            "-i",
            effectiveInput,
          ];
      const vEnc = useCpuFallback
        ? ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]
        : encoderArgs;
      try {
        await execFileAsync(
          ffmpegBin,
          [
            "-y",
            "-loglevel",
            "error",
            ...inputArgs,
            "-t",
            dur.toFixed(3),
            "-vf",
            "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,setsar=1",
            "-af",
            "aresample=async=1:first_pts=0",
            ...vEnc,
            "-c:a",
            "pcm_s16le",
            "-ar",
            "48000",
            "-ac",
            "2",
            partPath,
          ],
          { timeout: 300_000, maxBuffer: 10 * 1024 * 1024, signal },
        );
      } catch (err) {
        if (signal?.aborted) throw new Error("出片任务已取消");
        if (!useCpuFallback && process.platform === "darwin") {
          return cutOne(i, true);
        }
        const detail =
          err instanceof Error ? (err as { stderr?: string }).stderr || err.message : String(err);
        const brief = detail.split("\n").filter(Boolean).slice(-2).join(" | ").slice(0, 180);
        throw new Error(`裁切第 ${i + 1}/${segments.length} 段失败：${brief}`);
      }
      const measured = (await probeMediaDurationSec(ffprobeBin, partPath)) ?? dur;
      partPaths[i] = partPath;
      actualDurations[i] = measured;
    };

    const cutWorker = async (): Promise<void> => {
      while (true) {
        if (signal?.aborted) return;
        const i = nextPartIdx;
        nextPartIdx += 1;
        if (i >= segments.length) return;
        await cutOne(i);
        completedParts += 1;
        onProgress?.({
          stage: "cutting",
          percent: Math.round(10 + (34 * completedParts) / segments.length),
          message: `正在按定稿精准裁切（${completedParts}/${segments.length} 段）…`,
        });
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => cutWorker()));
    if (signal?.aborted) throw new Error("出片任务已取消");

    // 2. Sample-exact, frame-exact concatenation via concat filter (ZERO drift!)
    onProgress?.({ stage: "cutting", percent: 48, message: "正在无损拼接成片时间轴…" });
    const roughMp4 = path.join(workDir, "rough.mp4");
    const concatVideo = async (useCpuFallback = false): Promise<void> => {
      const vEnc = useCpuFallback
        ? ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]
        : encoderArgs;
      if (partPaths.length === 1) {
        await execFileAsync(
          ffmpegBin,
          [
            "-y",
            "-loglevel",
            "error",
            "-i",
            partPaths[0]!,
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-movflags",
            "+faststart",
            roughMp4,
          ],
          { timeout: 120_000, signal },
        );
        return;
      }
      const concatInputs = partPaths.flatMap((p) => ["-i", p]);
      const streamLabels = partPaths.map((_, idx) => `[${idx}:v][${idx}:a]`).join("");
      await execFileAsync(
        ffmpegBin,
        [
          "-y",
          "-loglevel",
          "error",
          ...concatInputs,
          "-filter_complex",
          `${streamLabels}concat=n=${partPaths.length}:v=1:a=1[v][a]`,
          "-map",
          "[v]",
          "-map",
          "[a]",
          ...vEnc,
          "-c:a",
          "aac",
          "-b:a",
          "192k",
          "-ar",
          "48000",
          "-ac",
          "2",
          "-movflags",
          "+faststart",
          roughMp4,
        ],
        { timeout: 240_000, maxBuffer: 10 * 1024 * 1024, signal },
      );
    };
    try {
      await concatVideo(false);
    } catch (err) {
      if (signal?.aborted) throw new Error("出片任务已取消");
      if (process.platform === "darwin") {
        await concatVideo(true);
      } else {
        throw err;
      }
    }

    // 3. Build zero-drift balanced subtitle cues using measured per-segment durations
    const { cues, srt, totalDurationSec } = buildTimedSubtitleCues(segments, actualDurations);
    const workSrt = path.join(workDir, "subtitles.srt");
    fs.writeFileSync(workSrt, srt, "utf8");

    // 4. Plan LiveClip-0.3.0 display choreography (AI or smart deterministic fallback)
    onProgress?.({
      stage: "planning",
      percent: 56,
      message: "正在编排动效字幕、重点词卡与双封面标题…",
    });
    const plan = await planLiveClipDisplayJson({
      title,
      teacher,
      cues,
      blackBandMode,
      explicitMain: headline,
      explicitSub: subHeadline,
      shareRootPath,
      llm,
    });
    if (signal?.aborted) throw new Error("出片任务已取消");

    // 5. Render LiveClip-0.3.0 animated overlays + GPU composite + Route A white-outlined beauty covers!
    const portraitPng = path.join(workDir, "cover_portrait.png");
    const landscapePng = path.join(workDir, "cover_landscape.png");
    const finalWorkMp4 = path.join(workDir, "final.mp4");
    const coverCandidatesWorkDir = path.join(workDir, "cover_candidates");

    const browser = await launchCrossPlatformChromium();
    let usedPersonCutout = false;
    let baseCleanVideoPath: string | null = null;
    let projectDataToSave: Record<string, unknown> | null = null;
    let coverMetaToSave: Record<string, unknown> | null = null;

    const framingPreset: AutoProductionFramingPreset =
      opts.framingPreset || (blackBandMode ? "standard" : "clean_full");
    const beautyFilter = buildVideoBeautyFilter(opts.beautyParams);
    const coverBeautyStrength = computeCoverBeautyStrength(opts.beautyParams);

    if (browser) {
      try {
        onProgress?.({
          stage: "rendering",
          percent: 68,
          message: "正在合成成片动效字幕、校徽图表与播音级音量均衡…",
        });
        const renderRes = await renderWithLiveClipEngine({
          browser,
          ffmpegBin,
          ffprobeBin,
          workDir,
          roughVideoPath: roughMp4,
          srtPath: workSrt,
          cues,
          totalDurationSec,
          plan,
          blackBandMode,
          framingPreset,
          beautyFilter,
          outputMp4Path: finalWorkMp4,
          shareRootPath,
          fontFamily: "puhuiti",
          signal,
        });
        baseCleanVideoPath = renderRes.baseCleanVideoPath;
        projectDataToSave = renderRes.projectData as unknown as Record<string, unknown>;

        onProgress?.({
          stage: "covers",
          percent: 86,
          message: "正在自动人像美颜抠图、匹配实景底图并生成竖/横双封面…",
        });
        const coverRes = await renderRouteACovers({
          browser,
          ffmpegBin,
          videoPath: roughMp4,
          totalDurationSec,
          workDir,
          mainHeadline: plan.coverMain,
          subHeadline: plan.coverSub,
          portraitOutPath: portraitPng,
          landscapeOutPath: landscapePng,
          shareRootPath,
          beautyStrength: coverBeautyStrength,
          maskOpacity: 0.42,
          saveCandidatesDir: coverCandidatesWorkDir,
        });
        usedPersonCutout = coverRes.usedPersonCutout;
        coverMetaToSave = {
          mainHeadline: plan.coverMain,
          subHeadline: plan.coverSub,
          beautyStrength: coverRes.beautyStrength,
          maskOpacity: coverRes.maskOpacity,
          backdropPath: coverRes.backdropUsed?.filePath || "",
          backdropName: coverRes.backdropUsed?.name || "",
          backdropSource: coverRes.backdropUsed?.source || "builtin",
          backdropSourceLabel: coverRes.backdropUsed?.sourceLabel || "工作台内置库",
          selectedFrameFile: path.basename(coverRes.sourceFramePath),
          candidateFiles: coverRes.candidatePaths.map((p) => path.basename(p)),
          sharedDriveWarning: coverRes.sharedDriveWarning,
        };
        if (projectDataToSave && coverRes.backdropProvenance) {
          const existing = Array.isArray(projectDataToSave.assetSources)
            ? projectDataToSave.assetSources
            : [];
          projectDataToSave.assetSources = [...existing, coverRes.backdropProvenance];
          if (coverRes.sharedDriveWarning && !projectDataToSave.sharedDriveWarning) {
            projectDataToSave.sharedDriveWarning = coverRes.sharedDriveWarning;
          }
        }
      } finally {
        await browser.close();
      }
    }

    // Fallback if browser unavailable
    if (!fs.existsSync(finalWorkMp4)) {
      const escapedSrt = workSrt.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
      const fallbackFont = process.platform === "win32" ? "Microsoft YaHei" : "PingFang SC";
      const subtitleStyle = `FontName=${fallbackFont},FontSize=14,Bold=1,PrimaryColour=&H00FAFAFA,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=0,Alignment=2,MarginV=72,MarginL=48,MarginR=48`;
      const vf = blackBandMode
        ? `crop=1080:1104:0:816,pad=1080:1920:0:420:color=black,subtitles='${escapedSrt}':force_style='${subtitleStyle}'`
        : `subtitles='${escapedSrt}':force_style='${subtitleStyle}'`;
      await execFileAsync(
        ffmpegBin,
        [
          "-y",
          "-loglevel",
          "error",
          "-i",
          roughMp4,
          "-vf",
          vf,
          "-af",
          "loudnorm=I=-15:TP=-2:LRA=11",
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-crf",
          "18",
          "-c:a",
          "aac",
          "-b:a",
          "192k",
          "-movflags",
          "+faststart",
          finalWorkMp4,
        ],
        { timeout: 300_000, signal },
      );
      const rawFrame = path.join(workDir, "fallback_frame.jpg");
      await execFileAsync(ffmpegBin, ["-y", "-ss", "1.5", "-i", roughMp4, "-frames:v", "1", rawFrame]);
      await execFileAsync(ffmpegBin, ["-y", "-i", rawFrame, "-vf", "scale=1080:1440:force_original_aspect_ratio=increase,crop=1080:1440", portraitPng]);
      await execFileAsync(ffmpegBin, ["-y", "-i", rawFrame, "-vf", "scale=1440:1080:force_original_aspect_ratio=increase,crop=1440:1080", landscapePng]);
    }

    // 6. Save all 4 files cleanly inside this clip's dedicated folder
    onProgress?.({ stage: "saving", percent: 95, message: "正在写入专属成片文件夹…" });
    fs.mkdirSync(outputDir, { recursive: true });
    const atomicCopy = (src: string, destName: string): string => {
      const dest = path.join(outputDir, destName);
      const tmp = `${dest}.${process.pid}.tmp`;
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, dest);
      return dest;
    };

    const videoPath = atomicCopy(finalWorkMp4, `${filePrefix}_${titleSafe}_成片.mp4`);
    const portraitCoverPath = atomicCopy(portraitPng, `${filePrefix}_${titleSafe}_竖封面.png`);
    const landscapeCoverPath = atomicCopy(landscapePng, `${filePrefix}_${titleSafe}_横封面.png`);
    const srtPath = atomicCopy(workSrt, `${filePrefix}_${titleSafe}_字幕.srt`);

    // 7. Persist clean unburned base video, editable LiveClip project, word timings & 6 cover candidates
    //    inside `_editable/` so Review Studio supports interactive text/size/drag/word-cut/cover editing!
    try {
      const editableDir = path.join(outputDir, "_editable");
      fs.mkdirSync(editableDir, { recursive: true });
      if (baseCleanVideoPath && fs.existsSync(baseCleanVideoPath)) {
        const dstBase = path.join(editableDir, "base_clean.mp4");
        const tmpBase = `${dstBase}.${process.pid}.tmp`;
        fs.copyFileSync(baseCleanVideoPath, tmpBase);
        fs.renameSync(tmpBase, dstBase);
      }
      if (projectDataToSave) {
        const enriched = {
          ...projectDataToSave,
          ...(coverMetaToSave ? { coverConfig: coverMetaToSave } : {}),
        };
        fs.writeFileSync(
          path.join(editableDir, "liveclip_project.json"),
          JSON.stringify(enriched, null, 2),
          "utf8",
        );
      }
      // Build timeline-mapped word timings for precise 1-N character deletion in Review Studio
      const timelineWords: Array<{ text: string; startSec: number; endSec: number }> = [];
      let segOffset = 0;
      for (let idx = 0; idx < segments.length; idx += 1) {
        const seg = segments[idx]!;
        const actualDur = actualDurations[idx] ?? Math.max(0.28, seg.endSec - seg.startSec);
        const rawSpan = Math.max(0.05, seg.endSec - seg.startSec);
        const ratio = actualDur / rawSpan;
        const words = seg.sourceWords?.length
          ? seg.sourceWords
          : [{ startSec: seg.startSec, endSec: seg.endSec, text: seg.text }];
        for (const w of words) {
          const ws = segOffset + Math.max(0, (w.startSec - seg.startSec) * ratio);
          const we = segOffset + Math.min(actualDur, Math.max(w.startSec - seg.startSec + 0.04, (w.endSec - seg.startSec) * ratio));
          timelineWords.push({
            text: w.text,
            startSec: Number(ws.toFixed(3)),
            endSec: Number(Math.max(ws + 0.04, we).toFixed(3)),
          });
        }
        segOffset += actualDur;
      }
      fs.writeFileSync(
        path.join(editableDir, "word_timings.json"),
        JSON.stringify({ version: 1, totalDurationSec, words: timelineWords }, null, 2),
        "utf8",
      );

      if (fs.existsSync(coverCandidatesWorkDir)) {
        const dstCandDir = path.join(editableDir, "cover_candidates");
        fs.mkdirSync(dstCandDir, { recursive: true });
        for (const fn of fs.readdirSync(coverCandidatesWorkDir)) {
          if (/\.(jpg|jpeg|png)$/i.test(fn)) {
            fs.copyFileSync(path.join(coverCandidatesWorkDir, fn), path.join(dstCandDir, fn));
          }
        }
      }
    } catch {
      // Non-fatal: primary deliverables are already safely written
    }

    const finalDuration = (await probeMediaDurationSec(ffprobeBin, videoPath)) ?? totalDurationSec;
    const allAssets = Array.isArray(projectDataToSave?.assetSources)
      ? (projectDataToSave.assetSources as AssetProvenance[])
      : [];
    const shareWarn =
      typeof projectDataToSave?.sharedDriveWarning === "string"
        ? projectDataToSave.sharedDriveWarning
        : undefined;
    const assetUsageSummary = formatAssetUsageSummary(allAssets, shareWarn);

    return {
      videoPath,
      portraitCoverPath,
      landscapeCoverPath,
      srtPath,
      durationSec: Number(finalDuration.toFixed(2)),
      usedPersonCutout,
      planSource: plan.source,
      assetUsageSummary,
    };
  } finally {
    if (rangeProxy) {
      await rangeProxy.close().catch(() => {});
    }
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup failures
    }
  }
}

interface QueuedTaskEntry {
  item: AutoProductionTaskItem;
  request: AutoProductionRequest;
  abortController?: AbortController;
}

export class AutoProductionService {
  private readonly tasks: QueuedTaskEntry[] = [];
  private isDraining = false;
  private activeDirectAbort: AbortController | null = null;

  constructor(
    private readonly settings: SettingsService,
    private readonly feishu: FeishuDriveService,
    private readonly textWorkbench: TextWorkbench,
    private readonly getBitableConfig: () => ResolvedBitableConfig,
    private readonly tingwu?: Pick<TingwuSourceAdapter, "canHandle" | "getVideoUrl" | "readTranscript">,
    private readonly shareStorage?: ShareStorageService,
    private readonly hooks?: {
      onTasksChange?: (tasks: AutoProductionTaskItem[]) => void;
      onNotifyComplete?: (task: AutoProductionTaskItem) => void;
      getTeacherBeautyProfile?: (teacherName: string) => TeacherBeautyProfile | null;
    },
  ) {}

  listTasks(): AutoProductionTaskItem[] {
    return this.tasks.map((entry) => ({ ...entry.item }));
  }

  private emitTasks(): void {
    this.hooks?.onTasksChange?.(this.listTasks());
  }

  /**
   * Non-blocking background queue: returns immediately so the UI modal closes right away
   * and the operator can keep editing other clips without waiting!
   */
  enqueueProduction(input: AutoProductionRequest): AutoProductionTaskItem {
    const jobs = this.textWorkbench.list();
    const job = jobs.find((j) => j.id === input.jobId);
    if (!job) throw new Error("未找到对应的选稿场次，请刷新后重试");
    const clip = job.clips.find((c) => c.id === input.clipId);
    if (!clip) throw new Error("未找到对应的候选切片");

    const now = new Date().toISOString();
    const item: AutoProductionTaskItem = {
      id: `prod_${crypto.randomUUID().slice(0, 8)}`,
      jobId: input.jobId,
      clipId: input.clipId,
      title: (clip.title || clip.name || "未命名切片").trim(),
      teacher: (job.teacher || "未分老师").trim(),
      templateId: input.templateId || "black_gold",
      status: "queued",
      percent: 0,
      message: "已加入后台队列，准备开始…",
      createdAt: now,
      updatedAt: now,
    };

    this.tasks.unshift({ item, request: { ...input } });
    // Keep at most 20 recent tasks in memory
    if (this.tasks.length > 20) {
      const removableIdx = this.tasks.findIndex(
        (t) => t.item.status === "done" || t.item.status === "failed" || t.item.status === "canceled",
      );
      if (removableIdx >= 0) this.tasks.splice(removableIdx, 1);
    }

    this.emitTasks();
    void this.drainQueue();
    return { ...item };
  }

  cancelTask(taskId: string): boolean {
    const entry = this.tasks.find((t) => t.item.id === taskId);
    if (!entry) return false;
    if (entry.item.status === "queued") {
      entry.item.status = "canceled";
      entry.item.message = "已取消";
      entry.item.updatedAt = new Date().toISOString();
      this.emitTasks();
      return true;
    }
    if (entry.item.status === "running" && entry.abortController) {
      entry.abortController.abort();
      entry.item.status = "canceled";
      entry.item.message = "正在取消…";
      entry.item.updatedAt = new Date().toISOString();
      this.emitTasks();
      return true;
    }
    return false;
  }

  clearFinishedTasks(): AutoProductionTaskItem[] {
    for (let i = this.tasks.length - 1; i >= 0; i -= 1) {
      const st = this.tasks[i]!.item.status;
      if (st === "done" || st === "failed" || st === "canceled") {
        this.tasks.splice(i, 1);
      }
    }
    this.emitTasks();
    return this.listTasks();
  }

  cancelActiveProduction(): boolean {
    let canceled = false;
    if (this.activeDirectAbort) {
      this.activeDirectAbort.abort();
      canceled = true;
    }
    for (const entry of this.tasks) {
      if (entry.item.status === "running" && entry.abortController) {
        entry.abortController.abort();
        entry.item.status = "canceled";
        entry.item.message = "已取消";
        entry.item.updatedAt = new Date().toISOString();
        canceled = true;
      }
    }
    if (canceled) this.emitTasks();
    return canceled;
  }

  private async drainQueue(): Promise<void> {
    if (this.isDraining) return;
    this.isDraining = true;
    try {
      while (true) {
        // Process oldest queued task first (FIFO)
        const nextEntry = [...this.tasks].reverse().find((t) => t.item.status === "queued");
        if (!nextEntry) break;

        const controller = new AbortController();
        nextEntry.abortController = controller;
        nextEntry.item.status = "running";
        nextEntry.item.percent = 3;
        nextEntry.item.message = "正在准备出片…";
        nextEntry.item.updatedAt = new Date().toISOString();
        this.emitTasks();

        try {
          const result = await this.produceClipInternal(
            nextEntry.request,
            controller.signal,
            (progress) => {
              if (controller.signal.aborted) return;
              nextEntry.item.percent = progress.percent;
              nextEntry.item.message = progress.message;
              nextEntry.item.updatedAt = new Date().toISOString();
              this.emitTasks();
            },
          );
          if (controller.signal.aborted) {
            nextEntry.item.status = "canceled";
            nextEntry.item.message = "已取消";
          } else {
            nextEntry.item.status = "done";
            nextEntry.item.percent = 100;
            nextEntry.item.result = result;
            nextEntry.item.message = `出片完成（${Math.round(result.durationSec)} 秒）`;
            this.notifyDesktop(nextEntry.item);
          }
        } catch (err) {
          if (controller.signal.aborted) {
            nextEntry.item.status = "canceled";
            nextEntry.item.message = "已取消";
          } else {
            nextEntry.item.status = "failed";
            nextEntry.item.error = err instanceof Error ? err.message : String(err);
            nextEntry.item.message = "出片失败，可点击重试";
            this.notifyDesktop(nextEntry.item);
          }
        } finally {
          nextEntry.abortController = undefined;
          nextEntry.item.updatedAt = new Date().toISOString();
          this.emitTasks();
        }
      }
    } finally {
      this.isDraining = false;
    }
  }

  private notifyDesktop(task: AutoProductionTaskItem): void {
    try {
      this.hooks?.onNotifyComplete?.({ ...task });
      if (Notification?.isSupported?.()) {
        const title = task.status === "done" ? "成片与双封面已做好" : "自动出片遇到问题";
        const body =
          task.status === "done"
            ? `${task.teacher} ·《${task.title}》已保存到专属文件夹，可直接前往发布。`
            : `${task.teacher} ·《${task.title}》：${task.error || "请打开工作台查看并重试"}`;
        const n = new Notification({ title, body });
        n.show();
      }
    } catch {
      // Ignore notification errors in headless/test environments
    }
  }

  private async resolveSourceInput(
    job: TextJob,
    localSourcePath?: string,
  ): Promise<{
    input: string;
    headersMap?: Record<string, string>;
    usedLocalFallback: boolean;
    wordTokens: WordTimingToken[];
  }> {
    const rawUrl = job.originalUrl || job.url;

    let resolvedTingwuUrl = rawUrl;
    let wordTokens: WordTimingToken[] = [];
    if (this.tingwu && !this.tingwu.canHandle(resolvedTingwuUrl) && /qianwen|tongyi/i.test(resolvedTingwuUrl)) {
      try {
        const probe = await fetch(resolvedTingwuUrl.split("#")[0]!, {
          redirect: "follow",
          signal: AbortSignal.timeout(15_000),
        });
        if (probe.url && this.tingwu.canHandle(probe.url)) {
          resolvedTingwuUrl = probe.url;
        }
        await probe.body?.cancel();
      } catch {
        // Ignore redirect probe failure
      }
    }

    if (this.tingwu && this.tingwu.canHandle(resolvedTingwuUrl)) {
      try {
        wordTokens = await this.tingwu.readTranscript(resolvedTingwuUrl);
      } catch {
        wordTokens = [];
      }
    }

    if (localSourcePath && fs.existsSync(localSourcePath)) {
      return { input: localSourcePath, usedLocalFallback: true, wordTokens };
    }

    const minuteToken = extractFeishuMinuteToken(rawUrl);
    if (minuteToken) {
      try {
        const mediaUrl = await this.feishu.getMinutesMediaUrl(minuteToken);
        return { input: mediaUrl, usedLocalFallback: false, wordTokens };
      } catch (error) {
        throw new Error(
          `飞书妙记视频读取失败（${error instanceof Error ? error.message : String(error)}），可改选本地视频文件重试。`,
        );
      }
    }

    if (this.tingwu && this.tingwu.canHandle(resolvedTingwuUrl)) {
      try {
        const { videoUrl, referer } = await this.tingwu.getVideoUrl(resolvedTingwuUrl);
        if (!videoUrl) {
          throw new Error("听悟未返回视频地址");
        }
        const ua =
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/138 Safari/537.36";
        return {
          input: videoUrl,
          headersMap: { Referer: referer, "User-Agent": ua },
          usedLocalFallback: false,
          wordTokens,
        };
      } catch (error) {
        throw new Error(
          `通义听悟视频读取失败（${error instanceof Error ? error.message : String(error)}），可改选本地视频文件重试。`,
        );
      }
    }

    if (/^https?:\/\/.+\.(?:mp4|mov|m4v|m3u8)/i.test(rawUrl)) {
      return { input: rawUrl, usedLocalFallback: false, wordTokens };
    }

    throw new Error("暂不支持直接从该链接读取原片，请在「更多选项」里改选本地视频文件重试。");
  }

  async produceClip(
    input: AutoProductionRequest,
    onProgress?: (progress: AutoProductionProgress) => void,
  ): Promise<AutoProductionResult> {
    const controller = new AbortController();
    this.activeDirectAbort = controller;
    try {
      return await this.produceClipInternal(input, controller.signal, onProgress);
    } finally {
      if (this.activeDirectAbort === controller) {
        this.activeDirectAbort = null;
      }
    }
  }

  private async produceClipInternal(
    input: AutoProductionRequest,
    signal: AbortSignal,
    onProgress?: (progress: AutoProductionProgress) => void,
  ): Promise<AutoProductionResult> {
    onProgress?.({ stage: "resolving", percent: 4, message: "正在读取定稿与回放源…" });
    const jobs = this.textWorkbench.list();
    const job = jobs.find((j) => j.id === input.jobId);
    if (!job) throw new Error("未找到对应的选稿场次，请刷新后重试");
    const clip = job.clips.find((c) => c.id === input.clipId);
    if (!clip) throw new Error("未找到对应的候选切片");

    const ffmpegBin = resolveFfmpegBin(this.settings);
    const ffprobeBin = resolveFfprobeBin(this.settings, ffmpegBin);
    const source = await this.resolveSourceInput(job, input.localSourcePath);

    const teacher = (job.teacher || "未分老师").trim();
    const title = (clip.title || clip.name || "未命名切片").trim();
    const clipUid = stableClipUid(clip.id);
    const prefix = sanitizeFileSegment(input.contentCode?.trim() || clipUid);
    const titleSafe = sanitizeFileSegment(title);
    const nowShifted = new Date(Date.now() + 8 * 3600_000);
    const ym = `${nowShifted.getUTCFullYear()}-${String(nowShifted.getUTCMonth() + 1).padStart(2, "0")}`;

    // Dedicated per-clip subfolder: <root>/<YYYY-MM>/<teacher>/<prefix>_<title>/
    const folderName = `${prefix}_${titleSafe}`;
    const shareRoot = String(this.settings.get().clipShareRootPath ?? "").trim();
    let shareReconnectWarning = "";
    if (shareRoot && this.shareStorage) {
      const shareStatus = await this.shareStorage.ensureConnected({
        allowReconnect: true,
        force: true,
        requireWrite: true,
      });
      if (!shareStatus.connected) {
        shareReconnectWarning = `共享盘暂未连通（${shareStatus.message}），本次成片已先保存到本机工作区`;
      }
    }
    const useShareRoot = Boolean(shareRoot && fs.existsSync(shareRoot));
    const outputDir = useShareRoot
      ? path.join(shareRoot, ym, sanitizeFileSegment(teacher), folderName)
      : path.join(this.settings.get().workspacePath, "auto_exports", ym, sanitizeFileSegment(teacher), folderName);

    const framingPreset: AutoProductionFramingPreset =
      input.framingPreset || (input.templateId === "clean" ? "clean_full" : "standard");
    const blackBandMode = framingPreset !== "clean_full";
    const teacherBeauty = this.hooks?.getTeacherBeautyProfile?.(teacher) ?? null;

    const appSettings = this.settings.get();
    const llm: VisualPlannerLlmConfig | undefined = this.settings.getApiKey()
      ? {
          baseUrl: appSettings.deepseekBaseUrl || "https://api.deepseek.com/v1",
          apiKey: this.settings.getApiKey(),
          model: appSettings.deepseekModel || "deepseek-chat",
        }
      : undefined;

    const result = await runUpgradedProductionPipeline({
      clip,
      teacher,
      sourceInput: source.input,
      sourceHeaders: source.headersMap,
      usedLocalFallback: source.usedLocalFallback,
      wordTokens: source.wordTokens,
      blackBandMode,
      framingPreset,
      beautyParams: teacherBeauty?.params ?? null,
      headline: input.headline,
      subHeadline: input.subHeadline,
      outputDir,
      filePrefix: prefix,
      ffmpegBin,
      ffprobeBin,
      shareRootPath: useShareRoot ? shareRoot : undefined,
      llm,
      signal,
      onProgress,
    });

    const savedToShare = useShareRoot && fs.existsSync(outputDir);
    const relativeDir = savedToShare
      ? path.relative(shareRoot, outputDir).replace(/\\/g, "/")
      : undefined;

    let syncedFeishuNote = "";
    try {
      if ((await this.feishu.getStatus()).connected && relativeDir) {
        const cfg = this.getBitableConfig();
        const [records, tableFields] = await Promise.all([
          this.feishu.listBitableRecords(cfg.scheduleAppToken, cfg.scheduleTableId),
          this.feishu.listBitableFields(cfg.scheduleAppToken, cfg.scheduleTableId).catch(() => []),
        ]);
        const relVideo = `${relativeDir}/${path.basename(result.videoPath)}`;
        const fieldByName = new Map(tableFields.map((f) => [f.field_name, f]));
        const safeFilter = (raw: Record<string, unknown>): Record<string, unknown> => {
          if (fieldByName.size === 0) return raw;
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(raw)) {
            if (v === undefined) continue;
            const spec = fieldByName.get(k);
            if (!spec) continue;
            if (spec.type === 5 && typeof v !== "number") continue;
            if ((spec.type === 1 || spec.type === 3) && typeof v !== "string") continue;
            out[k] = v;
          }
          return out;
        };

        const matched = records.find(
          (r) => String(r.fields?.["clip_uid"] ?? "").trim() === clipUid,
        );
        if (matched) {
          await this.feishu.updateBitableRecord(
            cfg.scheduleAppToken,
            cfg.scheduleTableId,
            matched.record_id,
            safeFilter({
              备注: `成片相对路径：${relVideo}`,
              剪辑进度: "已完成",
            }),
          );
          syncedFeishuNote = "已自动关联排期表";
        } else {
          // Auto-create a schedule row when the operator skipped "导出到飞书",
          // so「发布 → 刷新排期」ALWAYS shows every auto-produced clip!
          const dayMs = 24 * 60 * 60 * 1000;
          const shanghaiOffset = 8 * 3600_000;
          const todayIdx = Math.floor((Date.now() + shanghaiOffset) / dayMs);
          const takenDays = new Set<number>();
          for (const rec of records) {
            const recTeacher = String(rec.fields?.["出镜老师"] ?? "").trim();
            if (recTeacher && recTeacher !== teacher) continue;
            const rawTs = Number(rec.fields?.["计划发布时间"] ?? 0);
            if (Number.isFinite(rawTs) && rawTs > 1_000_000_000_000) {
              takenDays.add(Math.floor((rawTs + shanghaiOffset) / dayMs));
            }
          }
          let slotDay = todayIdx;
          for (let offset = 0; offset < 60; offset += 1) {
            if (!takenDays.has(todayIdx + offset)) {
              slotDay = todayIdx + offset;
              break;
            }
          }
          const planTimeMs = slotDay * dayMs - shanghaiOffset + 18 * 3600_000;
          const pureTranscript = buildCutSegmentsFromTextClip(clip, source.wordTokens)
            .map((s) => s.text)
            .join("\n")
            .slice(0, 8000);

          const createPayload = safeFilter({
            出镜老师: teacher,
            视频标题: title,
            clip_uid: clipUid,
            排期占用状态: "已占坑",
            剪辑进度: "已完成",
            计划发布时间: planTimeMs,
            文字稿: pureTranscript,
            备注: `成片相对路径：${relVideo}`,
          });
          if (Object.keys(createPayload).length > 0) {
            await this.feishu.createBitableRecord(
              cfg.scheduleAppToken,
              cfg.scheduleTableId,
              createPayload,
            );
            syncedFeishuNote = "已自动写入排期表，刷新发布页即可看到";
          }
        }
      }
    } catch {
      // Non-fatal
    }

    return {
      outputDir,
      relativeDir,
      videoPath: result.videoPath,
      portraitCoverPath: result.portraitCoverPath,
      landscapeCoverPath: result.landscapeCoverPath,
      srtPath: result.srtPath,
      durationSec: result.durationSec,
      usedFallbackLocalSource: source.usedLocalFallback,
      syncedFeishuNote: [syncedFeishuNote, shareReconnectWarning].filter(Boolean).join("；"),
      assetUsageSummary: result.assetUsageSummary,
    };
  }
}
