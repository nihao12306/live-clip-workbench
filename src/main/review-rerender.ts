import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  CutSegmentItem,
  PortraitControls,
  TeacherBeautyParams,
  VisualAnnotationItem,
} from "../shared/jianying-review";
import { renderRouteACovers } from "./auto-production-cover";
import {
  pickHardwareVideoEncoderArgs,
  renderFromLiveClipProject,
  type LiveClipProjectData,
  type MosaicBoxFilter,
} from "./auto-production-liveclip";
import { launchCrossPlatformChromium } from "./auto-production";

const execFileAsync = promisify(execFile);

export interface SilenceInterval {
  startSec: number;
  endSec: number;
}

export interface SmoothKeptSegment {
  startSec: number;
  endSec: number;
  jumpZoom: number; // 1.00 or 1.07 alternating on mid-sentence jump cuts to mask visual jump
}

export interface WordDeletionRange {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  isMidSentence?: boolean;
}

export interface ReviewCoverConfig extends PortraitControls {
  framingPreset?: string;
  portraitSource?: "auto" | "library" | "local";
  portraitWarning?: string;
  portraitComplete?: boolean;
  mainHeadline: string;
  subHeadline: string;
  beautyStrength: number; // 0..1
  maskOpacity: number; // 0.15..0.80
  backdropPath: string;
  backdropName: string;
  backdropSource?: "shared_drive" | "local_cache" | "builtin";
  backdropSourceLabel?: string;
  selectedFrameFile: string;
  candidateFiles: string[];
  sharedDriveWarning?: string;
}

/**
 * Parse natural-language red-box / red-circle review annotations into localized FFmpeg mosaic/blur filters!
 * No extra checkboxes needed: user simply draws a box and types e.g. "全篇打细一点的码，不要太粗".
 */
export function parseNaturalLanguageMosaicAnnotations(
  annotations: VisualAnnotationItem[],
  durationSec: number,
): MosaicBoxFilter[] {
  const filters: MosaicBoxFilter[] = [];
  for (const note of annotations) {
    if (!note.box) continue;
    const txt = String(note.comment || "").trim();
    if (!/(?:打码|马赛克|遮挡|遮住|挡住|模糊|虚化|盖住|抹掉|隐去|涂掉|糊掉|去掉|消掉|删掉|不要|贴片|打细|细码|粗码)/.test(txt)) {
      continue;
    }

    let strength: MosaicBoxFilter["strength"] = "medium";
    if (/(?:细|细腻|轻|轻微|淡|不要太粗|小一点|别太粗)/.test(txt)) {
      strength = "fine";
    } else if (/(?:粗|重|完全|彻底|大一点|厚一点)/.test(txt)) {
      strength = "coarse";
    }

    const mode: MosaicBoxFilter["mode"] =
      /(?:模糊|虚化|高斯|糊掉)/.test(txt) && !/(?:马赛克|像素|打码|细码|粗码)/.test(txt)
        ? "blur"
        : "mosaic";

    // Default to WHOLE VIDEO for box-out annotations (livestream banners are static!),
    // only restricting to a time window if the user explicitly specifies a range or "仅这里/这几秒".
    let startSec: number | undefined;
    let endSec: number | undefined;
    const rangeMatch = /(\d+(?:\.\d+)?)\s*秒?\s*(?:到|-|~|至)\s*(\d+(?:\.\d+)?)\s*秒?/.exec(txt);
    if (rangeMatch) {
      startSec = Math.max(0, Number(rangeMatch[1]));
      endSec = Math.min(durationSec, Number(rangeMatch[2]));
    } else if (/(?:仅这里|仅这段|这几秒|这一会儿|当前这句)/.test(txt)) {
      startSec = Math.max(0, note.t - 1.5);
      endSec = Math.min(durationSec, note.t + 3.5);
    }

    filters.push({
      x: Math.max(0, Math.min(0.98, note.box.x)),
      y: Math.max(0, Math.min(0.98, note.box.y)),
      w: Math.max(0.02, Math.min(1, note.box.w)),
      h: Math.max(0.02, Math.min(1, note.box.h)),
      startSec,
      endSec,
      strength,
      mode,
    });
  }
  return filters;
}

/**
 * Detect audio silence valleys via FFmpeg silencedetect (matching the team's rough-cut preprocessor)
 * so mid-sentence word deletions snap cleanly to natural speech valleys instead of chopping syllables!
 */
export async function detectAudioSilenceValleys(
  ffmpegBin: string,
  videoPath: string,
): Promise<SilenceInterval[]> {
  try {
    const { stderr } = await execFileAsync(
      ffmpegBin,
      [
        "-hide_banner",
        "-i",
        videoPath,
        "-vn",
        "-af",
        "silencedetect=noise=-32dB:d=0.12",
        "-f",
        "null",
        "-",
      ],
      { timeout: 30_000, maxBuffer: 5 * 1024 * 1024 },
    );
    const valleys: SilenceInterval[] = [];
    let currentStart: number | null = null;
    for (const line of stderr.split("\n")) {
      const sMatch = /silence_start:\s*([0-9.]+)/.exec(line);
      if (sMatch) {
        currentStart = Number(sMatch[1]);
        continue;
      }
      const eMatch = /silence_end:\s*([0-9.]+)/.exec(line);
      if (eMatch && currentStart !== null) {
        const endSec = Number(eMatch[1]);
        if (Number.isFinite(endSec) && endSec > currentStart) {
          valleys.push({ startSec: currentStart, endSec });
        }
        currentStart = null;
      }
    }
    return valleys;
  } catch {
    return [];
  }
}

/**
 * Snap deletion boundaries to nearby silence valleys (+/- 180ms), leave natural breathing pad (30ms),
 * and compute alternating micro jump-cut scale (1.00x <-> 1.07x) across hard mid-sentence cuts
 * so removing a few words never feels jarring or clicky!
 */
export function planSmoothKeptSegments(input: {
  durationSec: number;
  deletions: Array<{ startSec: number; endSec: number; isMidSentence?: boolean }>;
  silences: SilenceInterval[];
}): SmoothKeptSegment[] {
  const safeDur = Math.max(0.5, input.durationSec);
  if (!input.deletions.length) {
    return [{ startSec: 0, endSec: safeDur, jumpZoom: 1 }];
  }

  const snapToValley = (t: number, preferSide: "start" | "end"): number => {
    let best = t;
    let bestDist = 0.18;
    for (const v of input.silences) {
      if (t >= v.startSec - 0.18 && t <= v.endSec + 0.18) {
        const anchor =
          preferSide === "start"
            ? Math.min(v.endSec, v.startSec + 0.03)
            : Math.max(v.startSec, v.endSec - 0.03);
        const d = Math.abs(anchor - t);
        if (d < bestDist) {
          bestDist = d;
          best = anchor;
        }
      }
    }
    return best;
  };

  const normalized = input.deletions
    .map((d) => {
      const s = Math.max(0, Math.min(safeDur, snapToValley(d.startSec, "start")));
      const e = Math.max(s, Math.min(safeDur, snapToValley(d.endSec, "end")));
      return { startSec: s, endSec: e, isMidSentence: Boolean(d.isMidSentence) };
    })
    .filter((d) => d.endSec - d.startSec >= 0.06)
    .sort((a, b) => a.startSec - b.startSec);

  const merged: Array<{ startSec: number; endSec: number; isMidSentence: boolean }> = [];
  for (const d of normalized) {
    const prev = merged[merged.length - 1];
    if (prev && d.startSec <= prev.endSec + 0.06) {
      prev.endSec = Math.max(prev.endSec, d.endSec);
      prev.isMidSentence = prev.isMidSentence || d.isMidSentence;
    } else {
      merged.push({ ...d });
    }
  }

  const kept: SmoothKeptSegment[] = [];
  let cursor = 0;
  let toggleZoom = false;
  for (const cut of merged) {
    if (cut.startSec > cursor + 0.08) {
      kept.push({
        startSec: Number(cursor.toFixed(3)),
        endSec: Number(cut.startSec.toFixed(3)),
        jumpZoom: toggleZoom ? 1.07 : 1,
      });
      if (cut.isMidSentence) {
        toggleZoom = !toggleZoom;
      }
    }
    cursor = Math.max(cursor, cut.endSec);
  }
  if (safeDur > cursor + 0.08) {
    kept.push({
      startSec: Number(cursor.toFixed(3)),
      endSec: Number(safeDur.toFixed(3)),
      jumpZoom: toggleZoom ? 1.07 : 1,
    });
  }

  return kept.length > 0 ? kept : [{ startSec: 0, endSec: safeDur, jumpZoom: 1 }];
}

/**
 * Remap cues & remove deleted intervals onto the shortened output timeline.
 */
export function remapProjectCuesForKeptSegments(
  cues: LiveClipProjectData["cues"],
  kept: SmoothKeptSegment[],
): LiveClipProjectData["cues"] {
  if (kept.length === 1 && kept[0]!.startSec <= 0.05) {
    return cues;
  }

  const mapTime = (t: number): number => {
    let acc = 0;
    for (const seg of kept) {
      if (t <= seg.startSec) return acc;
      if (t <= seg.endSec) return acc + (t - seg.startSec);
      acc += seg.endSec - seg.startSec;
    }
    return acc;
  };

  const remapped: LiveClipProjectData["cues"] = [];
  for (const c of cues) {
    // Check overlap with kept intervals
    let overlapDur = 0;
    for (const seg of kept) {
      const ov = Math.min(c.end, seg.endSec) - Math.max(c.start, seg.startSec);
      if (ov > 0) overlapDur += ov;
    }
    if (overlapDur < 0.08) continue;
    const ns = Number(mapTime(c.start).toFixed(3));
    const ne = Number(Math.max(ns + 0.12, mapTime(c.end)).toFixed(3));
    remapped.push({
      ...c,
      id: remapped.length + 1,
      start: ns,
      stop: ne,
      end: ne,
    });
  }
  return remapped;
}

function formatSrtTs(sec: number): string {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const ms = totalMs % 1000;
  const s = Math.floor(totalMs / 1000) % 60;
  const m = Math.floor(totalMs / 60_000) % 60;
  const h = Math.floor(totalMs / 3_600_000);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const pad3 = (n: number) => String(n).padStart(3, "0");
  return `${pad2(h)}:${pad2(m)}:${pad2(s)},${pad3(ms)}`;
}

export function formatProjectCuesToSrt(cues: LiveClipProjectData["cues"]): string {
  return cues
    .filter((c) => Boolean(c.caption || c.upper))
    .map((c, idx) => {
      const text = (c.caption || c.raw || c.upper).trim();
      return `${idx + 1}\n${formatSrtTs(c.start)} --> ${formatSrtTs(c.stop ?? c.end)}\n${text}`;
    })
    .join("\n\n");
}

/**
 * Cut & smoothly stitch `base_clean.mp4` with 15ms audio micro-fades & subtle jump-cut scale masking!
 */
async function buildSmoothCutBaseVideo(input: {
  ffmpegBin: string;
  baseVideoPath: string;
  kept: SmoothKeptSegment[];
  workDir: string;
  outPath: string;
}): Promise<void> {
  const { ffmpegBin, baseVideoPath, kept, workDir, outPath } = input;
  const partPaths: string[] = [];
  const encArgs = pickHardwareVideoEncoderArgs();

  for (let i = 0; i < kept.length; i += 1) {
    const seg = kept[i]!;
    const dur = Math.max(0.12, seg.endSec - seg.startSec);
    const partPath = path.join(workDir, `keep_${String(i).padStart(3, "0")}.mkv`);
    const fadeDur = Math.min(0.015, dur / 4);
    const fadeOutStart = Math.max(0, dur - fadeDur);

    // Subtle 1.07x scale mask on alternating mid-sentence jump cuts (centered cleanly on speaker!)
    const vf =
      seg.jumpZoom > 1.01
        ? `scale=w='2*round(iw*${seg.jumpZoom}/2)':h='2*round(ih*${seg.jumpZoom}/2)',crop=1080:1920,setsar=1`
        : "setsar=1";
    const af = `aresample=async=1:first_pts=0,afade=t=in:st=0:d=${fadeDur.toFixed(3)},afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeDur.toFixed(3)}`;

    await execFileAsync(
      ffmpegBin,
      [
        "-y",
        "-loglevel",
        "error",
        "-ss",
        seg.startSec.toFixed(3),
        "-i",
        baseVideoPath,
        "-t",
        dur.toFixed(3),
        "-vf",
        vf,
        "-af",
        af,
        ...encArgs,
        "-c:a",
        "pcm_s16le",
        "-ar",
        "48000",
        "-ac",
        "2",
        partPath,
      ],
      { timeout: 120_000 },
    );
    partPaths.push(partPath);
  }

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
        outPath,
      ],
      { timeout: 120_000 },
    );
    return;
  }

  const inputs = partPaths.flatMap((p) => ["-i", p]);
  const labels = partPaths.map((_, idx) => `[${idx}:v][${idx}:a]`).join("");
  await execFileAsync(
    ffmpegBin,
    [
      "-y",
      "-loglevel",
      "error",
      ...inputs,
      "-filter_complex",
      `${labels}concat=n=${partPaths.length}:v=1:a=1[v][a]`,
      "-map",
      "[v]",
      "-map",
      "[a]",
      ...encArgs,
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
      outPath,
    ],
    { timeout: 180_000 },
  );
}

/**
 * In-place 6-second GPU re-render from Review Studio!
 * Applies all interactive text/position/size/font edits, word-range deletions (with silence snapping
 * & jump-cut smoothing), and natural-language mosaic/blur boxes cleanly onto `成片.mp4`.
 */
export async function rerenderReviewClipInPlace(input: {
  clipVideoPath: string;
  srtPath?: string;
  projectData: LiveClipProjectData;
  cutSegments: CutSegmentItem[];
  annotations: VisualAnnotationItem[];
  beautyParams?: Partial<TeacherBeautyParams> | null;
  ffmpegBin: string;
  ffprobeBin: string;
  shareRootPath?: string;
}): Promise<{
  videoPath: string;
  srtPath?: string;
  durationSec: number;
  appliedMosaicCount: number;
  appliedCutCount: number;
  elapsedSec: number;
}> {
  const t0 = Date.now();
  const clipDir = path.dirname(input.clipVideoPath);
  const editableDir = path.join(clipDir, "_editable");
  const jianyingBeautyBasePath = path.join(editableDir, "base_beauty.mp4");
  const cleanBasePath = path.join(editableDir, "base_clean.mp4");
  // Prefer Jianying native GPU-beautified base when available; otherwise crisp original clean base!
  const sourceBase = fs.existsSync(jianyingBeautyBasePath)
    ? jianyingBeautyBasePath
    : fs.existsSync(cleanBasePath)
      ? cleanBasePath
      : input.clipVideoPath;

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "live-clip-review-rerender-"));
  const browser = await launchCrossPlatformChromium();
  if (!browser) {
    throw new Error("未检测到本机 Chrome 或 Edge 浏览器，请先安装 Edge/Chrome 后重试");
  }

  try {
    let workingBase = sourceBase;
    let effectiveProject: LiveClipProjectData = structuredClone(input.projectData);
    const appliedCutCount = input.cutSegments.length;

    if (input.cutSegments.length > 0) {
      const silences = await detectAudioSilenceValleys(input.ffmpegBin, sourceBase);
      const kept = planSmoothKeptSegments({
        durationSec: effectiveProject.duration,
        deletions: input.cutSegments.map((c) => ({
          startSec: c.start,
          endSec: c.end,
          isMidSentence: c.kind === "range",
        })),
        silences,
      });
      const cutBase = path.join(workDir, "smooth_cut_base.mp4");
      await buildSmoothCutBaseVideo({
        ffmpegBin: input.ffmpegBin,
        baseVideoPath: sourceBase,
        kept,
        workDir,
        outPath: cutBase,
      });
      workingBase = cutBase;
      const newDur = kept.reduce((acc, s) => acc + (s.endSec - s.startSec), 0);
      effectiveProject = {
        ...effectiveProject,
        duration: Number(newDur.toFixed(2)),
        cues: remapProjectCuesForKeptSegments(effectiveProject.cues, kept),
      };
    }

    const parsedFromAnnotations = parseNaturalLanguageMosaicAnnotations(
      input.annotations,
      effectiveProject.duration,
    );
    // Keep all persisted mosaicBoxes in the project AND merge any newly parsed annotation mosaics!
    const persistedBoxes: MosaicBoxFilter[] = Array.isArray(effectiveProject.mosaicBoxes)
      ? effectiveProject.mosaicBoxes.filter(
          (b) => b && Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.w) && Number.isFinite(b.h),
        )
      : [];
    const mosaicBoxes: MosaicBoxFilter[] = [...persistedBoxes];
    for (const nb of parsedFromAnnotations) {
      const dup = mosaicBoxes.some(
        (ex) =>
          Math.abs(ex.x - nb.x) < 0.02 &&
          Math.abs(ex.y - nb.y) < 0.02 &&
          Math.abs(ex.w - nb.w) < 0.02 &&
          Math.abs(ex.h - nb.h) < 0.02 &&
          ex.mode === nb.mode &&
          ex.strength === nb.strength,
      );
      if (!dup) mosaicBoxes.push(nb);
    }

    const effectiveBeautyParams =
      input.beautyParams !== undefined ? input.beautyParams : effectiveProject.beautyParams;

    effectiveProject = {
      ...effectiveProject,
      mosaicBoxes,
      beautyParams: effectiveBeautyParams ?? null,
    };

    const outWorkMp4 = path.join(workDir, "rerendered.mp4");
    try {
      // Zero laggy browser/FFmpeg fake beauty! Real beauty comes from Jianying MCP (`_editable/base_beauty.mp4`).
      await renderFromLiveClipProject({
        browser,
        ffmpegBin: input.ffmpegBin,
        ffprobeBin: input.ffprobeBin,
        workDir,
        baseVideoPath: workingBase,
        projectData: effectiveProject,
        outputMp4Path: outWorkMp4,
        shareRootPath: input.shareRootPath,
        mosaicBoxes,
        beautyFilter: null,
        enableSfx: true,
      });
    } finally {
      await browser.close();
    }

    // Atomically replace output MP4 (using async copy + rename so SMB stays safe)
    const tmpDest = `${input.clipVideoPath}.${process.pid}.tmp`;
    await fs.promises.copyFile(outWorkMp4, tmpDest);
    await fs.promises.rename(tmpDest, input.clipVideoPath);

    const parsed = path.parse(input.clipVideoPath);
    const finalSrtPath = input.srtPath || path.join(parsed.dir, parsed.name.replace(/_成片$/i, "") + "_字幕.srt");
    await fs.promises.writeFile(finalSrtPath, formatProjectCuesToSrt(effectiveProject.cues), "utf8");

    // Persist updated project.json into `_editable/`
    await fs.promises.mkdir(editableDir, { recursive: true });
    const projFile = path.join(editableDir, "liveclip_project.json");
    let existingJson: Record<string, unknown> = {};
    try {
      existingJson = JSON.parse(await fs.promises.readFile(projFile, "utf8"));
    } catch {
      existingJson = {};
    }
    await fs.promises.writeFile(
      projFile,
      JSON.stringify(
        {
          ...existingJson,
          ...effectiveProject,
          revision: (Number(existingJson.revision) || effectiveProject.revision || 1) + 1,
        },
        null,
        2,
      ),
      "utf8",
    );

    return {
      videoPath: input.clipVideoPath,
      srtPath: finalSrtPath,
      durationSec: effectiveProject.duration,
      appliedMosaicCount: mosaicBoxes.length,
      appliedCutCount,
      elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    };
  } finally {
    await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * 3-second cover re-render directly from Review Studio's「封面」tab!
 */
export async function rerenderReviewCoversInPlace(input: {
  clipVideoPath: string;
  portraitCoverPath: string;
  landscapeCoverPath: string;
  coverConfig: ReviewCoverConfig;
  teacher?: string;
  portraitOverride?: {source: "library" | "local"; filePath: string};
  ffmpegBin: string;
  shareRootPath?: string;
}): Promise<{
  portraitCoverPath: string;
  landscapeCoverPath: string;
  coverConfig: ReviewCoverConfig;
  elapsedSec: number;
}> {
  const t0 = Date.now();
  const clipDir = path.dirname(input.clipVideoPath);
  const editableDir = path.join(clipDir, "_editable");
  const candDir = path.join(editableDir, "cover_candidates");
  const cleanBase = path.join(editableDir, "base_clean.mp4");
  const videoForCover = fs.existsSync(cleanBase) ? cleanBase : input.clipVideoPath;

  const selectedFramePath = input.coverConfig.selectedFrameFile
    ? path.join(candDir, path.basename(input.coverConfig.selectedFrameFile))
    : "";

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "live-clip-cover-rerender-"));
  const browser = await launchCrossPlatformChromium();
  if (!browser) {
    throw new Error("未检测到本机 Chrome 或 Edge 浏览器，无法本地重出封面");
  }

  try {
    const tmpPortrait = path.join(workDir, "portrait.png");
    const tmpLandscape = path.join(workDir, "landscape.png");
    let coverRes;
    try {
      coverRes = await renderRouteACovers({
        ...input.coverConfig,
        teacher: input.teacher,
        portraitOverride: input.portraitOverride,
        browser,
        ffmpegBin: input.ffmpegBin,
        videoPath: videoForCover,
        totalDurationSec: 40,
        workDir,
        mainHeadline: input.coverConfig.mainHeadline,
        subHeadline: input.coverConfig.subHeadline,
        portraitOutPath: tmpPortrait,
        landscapeOutPath: tmpLandscape,
        shareRootPath: input.shareRootPath,
        explicitBackdropPath: input.coverConfig.backdropPath || undefined,
        beautyStrength: input.coverConfig.beautyStrength,
        maskOpacity: input.coverConfig.maskOpacity,
        sourceFrameOverridePath:
          selectedFramePath && fs.existsSync(selectedFramePath) ? selectedFramePath : undefined,
        saveCandidatesDir: candDir,
      });
    } finally {
      await browser.close();
    }

    const tmpP = `${input.portraitCoverPath}.${process.pid}.tmp`;
    const tmpL = `${input.landscapeCoverPath}.${process.pid}.tmp`;
    await fs.promises.copyFile(tmpPortrait, tmpP);
    await fs.promises.rename(tmpP, input.portraitCoverPath);
    await fs.promises.copyFile(tmpLandscape, tmpL);
    await fs.promises.rename(tmpL, input.landscapeCoverPath);

    await fs.promises.mkdir(editableDir, { recursive: true });
    const personFile = path.join(editableDir, "person.png");
    await fs.promises.copyFile(coverRes.cutoutPath, personFile + ".tmp");
    await fs.promises.rename(personFile + ".tmp", personFile);
    if (coverRes.outlinedPath && fs.existsSync(coverRes.outlinedPath)) {
      const outlineFile = path.join(editableDir, "person_outline.png");
      await fs.promises.copyFile(coverRes.outlinedPath, outlineFile + ".tmp");
      await fs.promises.rename(outlineFile + ".tmp", outlineFile);
    }
    const updatedConfig: ReviewCoverConfig = {
      ...input.coverConfig,
      portraitSource: coverRes.portraitSource,
      portraitWarning: coverRes.portraitWarning,
      portraitComplete: coverRes.portraitComplete,
      portraitId: coverRes.portraitSource === "auto" ? "" : "current",
      mainHeadline: input.coverConfig.mainHeadline,
      subHeadline: input.coverConfig.subHeadline,
      beautyStrength: coverRes.beautyStrength,
      maskOpacity: coverRes.maskOpacity,
      backdropPath: coverRes.backdropUsed?.filePath || input.coverConfig.backdropPath,
      backdropName: coverRes.backdropUsed?.name || input.coverConfig.backdropName,
      backdropSource: coverRes.backdropUsed?.source || input.coverConfig.backdropSource,
      backdropSourceLabel:
        coverRes.backdropUsed?.sourceLabel || input.coverConfig.backdropSourceLabel,
      selectedFrameFile: path.basename(coverRes.sourceFramePath),
      candidateFiles: coverRes.candidatePaths.map((p) => path.basename(p)),
      sharedDriveWarning: coverRes.sharedDriveWarning,
    };

    // Persist coverConfig into `_editable/liveclip_project.json`
    await fs.promises.mkdir(editableDir, { recursive: true });
    const projFile = path.join(editableDir, "liveclip_project.json");
    let existingJson: Record<string, unknown> = {};
    try {
      existingJson = JSON.parse(await fs.promises.readFile(projFile, "utf8"));
    } catch {
      existingJson = {};
    }
    await fs.promises.writeFile(
      projFile,
      JSON.stringify({ ...existingJson, coverConfig: updatedConfig }, null, 2),
      "utf8",
    );

    return {
      portraitCoverPath: input.portraitCoverPath,
      landscapeCoverPath: input.landscapeCoverPath,
      coverConfig: updatedConfig,
      elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    };
  } finally {
    await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
