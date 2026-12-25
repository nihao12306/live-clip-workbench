import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { CutSegmentItem } from "../shared/jianying-review";

const execFileAsync = promisify(execFile);

export function detectJianyingDraftsRoot(): string | null {
  const candidates =
    process.platform === "darwin"
      ? [
          path.join(
            os.homedir(),
            "Movies",
            "JianyingPro",
            "User Data",
            "Projects",
            "com.lveditor.draft",
          ),
          path.join(
            os.homedir(),
            "Library",
            "Containers",
            "com.lemon.lvpro",
            "Data",
            "Movies",
            "JianyingPro",
            "User Data",
            "Projects",
            "com.lveditor.draft",
          ),
        ]
      : [
          path.join(
            process.env.LOCALAPPDATA || "",
            "JianyingPro",
            "User Data",
            "Projects",
            "com.lveditor.draft",
          ),
        ];

  for (const dir of candidates) {
    if (dir && fs.existsSync(dir)) return dir;
  }
  return null;
}

function sanitizeDraftName(value: string): string {
  return String(value || "审阅草稿")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64);
}

function uuidHex(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

function uuidUpper(): string {
  return crypto.randomUUID().toUpperCase();
}

/**
 * Given total video duration (seconds) and marked ripple-delete `cut_segments`,
 * returns the ordered kept intervals `[startSec, endSec]` for the Jianying main video track.
 */
export function computeKeptIntervals(
  durationSec: number,
  cutSegments: CutSegmentItem[],
): Array<{ startSec: number; endSec: number }> {
  const safeDur = Math.max(0.5, durationSec);
  if (!cutSegments.length) {
    return [{ startSec: 0, endSec: safeDur }];
  }
  const normalizedCuts = cutSegments
    .map((c) => ({
      start: Math.max(0, Math.min(safeDur, Number(c.start) || 0)),
      end: Math.max(0, Math.min(safeDur, Number(c.end) || 0)),
    }))
    .filter((c) => c.end > c.start + 0.05)
    .sort((a, b) => a.start - b.start);

  const mergedCuts: Array<{ start: number; end: number }> = [];
  for (const c of normalizedCuts) {
    const prev = mergedCuts[mergedCuts.length - 1];
    if (prev && c.start <= prev.end + 0.05) {
      prev.end = Math.max(prev.end, c.end);
    } else {
      mergedCuts.push({ ...c });
    }
  }

  const kept: Array<{ startSec: number; endSec: number }> = [];
  let cursor = 0;
  for (const cut of mergedCuts) {
    if (cut.start > cursor + 0.08) {
      kept.push({ startSec: cursor, endSec: cut.start });
    }
    cursor = Math.max(cursor, cut.end);
  }
  if (safeDur > cursor + 0.08) {
    kept.push({ startSec: cursor, endSec: safeDur });
  }
  return kept.length > 0 ? kept : [{ startSec: 0, endSec: safeDur }];
}

async function probeVideoMeta(
  videoPath: string,
  ffprobeBin?: string,
): Promise<{ durationSec: number; width: number; height: number }> {
  const candidates = [
    ffprobeBin,
    path.join(os.homedir(), ".local", "bin", "ffprobe"),
    "/opt/homebrew/bin/ffprobe",
    "/usr/local/bin/ffprobe",
    "ffprobe",
  ].filter((x): x is string => Boolean(x));

  for (const bin of candidates) {
    if (bin !== "ffprobe" && !fs.existsSync(bin)) continue;
    try {
      const { stdout } = await execFileAsync(
        bin,
        [
          "-v",
          "error",
          "-show_entries",
          "format=duration:stream=codec_type,width,height",
          "-of",
          "json",
          videoPath,
        ],
        { timeout: 15_000 },
      );
      const parsed = JSON.parse(stdout) as {
        format?: { duration?: string };
        streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
      };
      const v = parsed.streams?.find((s) => s.codec_type === "video");
      const dur = Number(parsed.format?.duration || 0);
      if (Number.isFinite(dur) && dur > 0) {
        return {
          durationSec: dur,
          width: v?.width || 1080,
          height: v?.height || 1920,
        };
      }
    } catch {
      // Try next candidate
    }
  }
  return { durationSec: 60, width: 1080, height: 1920 };
}

async function createDraftCover(
  videoPath: string,
  coverDestPath: string,
  ffmpegBin?: string,
): Promise<void> {
  // Prefer existing sibling portrait cover (async copy, tiny ~1MB)
  const dir = path.dirname(videoPath);
  try {
    const siblings = await fsp.readdir(dir);
    const coverHit = siblings.find((name) => /竖封面\.(png|jpg|jpeg)$/i.test(name));
    if (coverHit) {
      await fsp.copyFile(path.join(dir, coverHit), coverDestPath);
      return;
    }
  } catch {
    // Fall back to ffmpeg frame grab
  }

  const candidates = [
    ffmpegBin,
    path.join(os.homedir(), ".local", "bin", "ffmpeg"),
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "ffmpeg",
  ].filter((x): x is string => Boolean(x));

  for (const bin of candidates) {
    if (bin !== "ffmpeg" && !fs.existsSync(bin)) continue;
    try {
      await execFileAsync(
        bin,
        ["-y", "-loglevel", "error", "-ss", "1.5", "-i", videoPath, "-frames:v", "1", "-q:v", "3", coverDestPath],
        { timeout: 20_000 },
      );
      if (fs.existsSync(coverDestPath)) return;
    } catch {
      // Continue
    }
  }
}

export interface JianyingSubtitleCueInput {
  start: number;
  end: number;
  text: string;
}

export interface CreateLocalJianyingDraftInput {
  draftsRoot?: string;
  draftBaseName: string;
  sourceVideoPath: string;
  /** Optional unburned clean base video path; if provided and exists, referenced instead of burned MP4! */
  cleanBaseVideoPath?: string;
  /** Optional native editable subtitles to write as an independent Jianying text track */
  captions?: JianyingSubtitleCueInput[];
  /** Optional editable top title to place on a separate title track */
  topTitle?: { main?: string; sub?: string };
  cutSegments: CutSegmentItem[];
  promptText: string;
  ffmpegBin?: string;
  ffprobeBin?: string;
}

export interface CreateLocalJianyingDraftResult {
  draftId: string;
  draftName: string;
  draftPath: string;
  promptFilePath: string;
  keptSegmentsCount: number;
  editableSubtitleCount: number;
  totalDurationSec: number;
}

function buildJianyingTextMaterial(id: string, text: string, fontSize = 8, isTitle = false): Record<string, unknown> {
  const safeText = String(text || "").trim();
  const contentObj = {
    styles: [
      {
        fill: {
          alpha: 1.0,
          content: {
            render_type: "solid",
            solid: {
              alpha: 1.0,
              color: isTitle ? [1.0, 0.91, 0.54] : [1.0, 1.0, 1.0],
            },
          },
        },
        font: { id: "", path: "" },
        range: [0, safeText.length],
        size: fontSize,
        strokes: [
          {
            content: { solid: { alpha: 1.0, color: [0.0, 0.0, 0.0] } },
            width: 0.08,
          },
        ],
        useLetterColor: true,
      },
    ],
    text: safeText,
  };

  return {
    id,
    type: "subtitle",
    content: JSON.stringify(contentObj),
    font_size: fontSize,
    alignment: 1,
    bold_width: 0.0,
    check_flag: 7,
    font_category_id: "",
    font_category_name: "",
    font_id: "",
    font_name: "",
    font_path: "",
    font_resource_id: "",
    font_title: "none",
    global_alpha: 1.0,
    has_shadow: true,
    italic_degree: 0,
    layer_weight: 1,
    letter_spacing: 0.0,
    line_spacing: 0.02,
    preset_category: "",
    preset_category_id: "",
    preset_has_set_alignment: false,
    preset_id: "",
    preset_index: 0,
    preset_name: "",
    recognize_task_id: "",
    recognize_type: 0,
    shadow_alpha: 0.85,
    shadow_angle: -45.0,
    shadow_color: "#000000",
    shadow_distance: 4.0,
    shadow_smoothing: 0.2,
    text_alpha: 1.0,
    text_color: isTitle ? "#FFEA8B" : "#FFFFFF",
    text_size: Math.round(fontSize * 3),
    text_to_audio_ids: [],
    use_effect_default_color: true,
    words: { end_time: [], start_time: [], text: [] },
  };
}

function mapSecToKeptTimelineUs(
  sec: number,
  keptIntervals: Array<{ startSec: number; endSec: number }>,
): number {
  let acc = 0;
  for (const iv of keptIntervals) {
    if (sec <= iv.startSec) return Math.round(acc * 1_000_000);
    if (sec <= iv.endSec) return Math.round((acc + (sec - iv.startSec)) * 1_000_000);
    acc += iv.endSec - iv.startSec;
  }
  return Math.round(acc * 1_000_000);
}

/**
 * Fully async, non-blocking Jianying 12.0.0 draft builder:
 * - NEVER duplicates tens of MB of MP4 to local disk (references media path directly!)
 * - Prefers clean unburned `_editable/base_clean.mp4` when available
 * - Writes independent native editable subtitle & title tracks (`type: "text"`)
 * - Applies ripple cuts cleanly & registers draft at top of `root_meta_info.json`
 */
export async function createLocalJianyingDraft(
  input: CreateLocalJianyingDraftInput,
): Promise<CreateLocalJianyingDraftResult> {
  const draftsRoot = input.draftsRoot || detectJianyingDraftsRoot();
  if (!draftsRoot) {
    throw new Error("未找到本机剪映草稿目录，请先打开一次剪映专业版以初始化草稿目录。");
  }

  const preferredVideoPath =
    input.cleanBaseVideoPath && fs.existsSync(input.cleanBaseVideoPath)
      ? input.cleanBaseVideoPath
      : input.sourceVideoPath;
  if (!fs.existsSync(preferredVideoPath)) {
    throw new Error("找不到原成片视频文件，请确认共享盘已连接后重试。");
  }

  const cleanBase = sanitizeDraftName(input.draftBaseName);
  const now = new Date();
  const stamp = `${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}_${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
  let draftName = `${cleanBase}_审阅_${stamp}`;
  let draftPath = path.join(draftsRoot, draftName);
  if (fs.existsSync(draftPath)) {
    draftName = `${cleanBase}_审阅_${stamp}_${String(now.getSeconds()).padStart(2, "0")}`;
    draftPath = path.join(draftsRoot, draftName);
  }

  await fsp.mkdir(draftPath, { recursive: true });

  // Reference video path directly — ZERO multi-MB blocking copy over SMB!
  const referencedMediaPath = path.resolve(preferredVideoPath);
  const meta = await probeVideoMeta(referencedMediaPath, input.ffprobeBin);
  const keptIntervals = computeKeptIntervals(meta.durationSec, input.cutSegments);
  const videoMaterialId = uuidHex();
  const draftId = uuidUpper();
  const nowUs = Date.now() * 1000;
  const sourceDurUs = Math.round(meta.durationSec * 1_000_000);

  const speeds: Array<Record<string, unknown>> = [];
  const videoSegments: Array<Record<string, unknown>> = [];
  let timelineUs = 0;

  for (const iv of keptIntervals) {
    const srcStartUs = Math.round(iv.startSec * 1_000_000);
    const segDurUs = Math.max(100_000, Math.round((iv.endSec - iv.startSec) * 1_000_000));
    const speedId = uuidHex();
    speeds.push({
      curve_speed: null,
      id: speedId,
      mode: 0,
      speed: 1.0,
      type: "speed",
    });
    videoSegments.push({
      enable_adjust: true,
      enable_color_correct_adjust: false,
      enable_color_curves: true,
      enable_color_match_adjust: false,
      enable_color_wheels: true,
      enable_lut: true,
      enable_smart_color_adjust: false,
      last_nonzero_volume: 1.0,
      reverse: false,
      track_attribute: 0,
      track_render_index: 0,
      visible: true,
      id: uuidHex(),
      material_id: videoMaterialId,
      target_timerange: { start: timelineUs, duration: segDurUs },
      source_timerange: { start: srcStartUs, duration: segDurUs },
      common_keyframes: [],
      keyframe_refs: [],
      speed: 1.0,
      volume: 1.0,
      extra_material_refs: [speedId],
      is_tone_modify: false,
      clip: {
        alpha: 1.0,
        flip: { horizontal: false, vertical: false },
        rotation: 0.0,
        scale: { x: 1.0, y: 1.0 },
        transform: { x: 0.0, y: 0.0 },
      },
      hdr_settings: { intensity: 1.0, mode: 1, nits: 1000 },
      render_index: 0,
    });
    timelineUs += segDurUs;
  }

  // Build independent editable text/subtitle track(s)!
  const textMaterials: Array<Record<string, unknown>> = [];
  const subtitleSegments: Array<Record<string, unknown>> = [];
  const titleSegments: Array<Record<string, unknown>> = [];

  if (input.captions && input.captions.length > 0) {
    for (const cue of input.captions) {
      const txt = String(cue.text || "").trim();
      if (!txt) continue;
      // Check overlap with kept intervals
      const hasOverlap = keptIntervals.some(
        (iv) => Math.min(cue.end, iv.endSec) - Math.max(cue.start, iv.startSec) > 0.08,
      );
      if (!hasOverlap) continue;
      const startUs = mapSecToKeptTimelineUs(cue.start, keptIntervals);
      const endUs = Math.max(startUs + 150_000, mapSecToKeptTimelineUs(cue.end, keptIntervals));
      const durUs = Math.min(timelineUs - startUs, endUs - startUs);
      if (durUs < 100_000) continue;

      const matId = uuidHex();
      textMaterials.push(buildJianyingTextMaterial(matId, txt, 9, false));
      subtitleSegments.push({
        id: uuidHex(),
        material_id: matId,
        target_timerange: { start: startUs, duration: durUs },
        source_timerange: null,
        clip: {
          alpha: 1.0,
          flip: { horizontal: false, vertical: false },
          rotation: 0.0,
          scale: { x: 1.0, y: 1.0 },
          transform: { x: 0.0, y: -0.62 },
        },
        common_keyframes: [],
        extra_material_refs: [],
        render_index: 14000,
        track_attribute: 0,
        track_render_index: 1,
        visible: true,
      });
    }
  }

  if (input.topTitle?.main?.trim()) {
    const titleCombined = [input.topTitle.main.trim(), input.topTitle.sub?.trim()]
      .filter(Boolean)
      .join("\n");
    const matId = uuidHex();
    textMaterials.push(buildJianyingTextMaterial(matId, titleCombined, 13, true));
    titleSegments.push({
      id: uuidHex(),
      material_id: matId,
      target_timerange: { start: 0, duration: timelineUs },
      source_timerange: null,
      clip: {
        alpha: 1.0,
        flip: { horizontal: false, vertical: false },
        rotation: 0.0,
        scale: { x: 1.0, y: 1.0 },
        transform: { x: 0.0, y: 0.72 },
      },
      common_keyframes: [],
      extra_material_refs: [],
      render_index: 15000,
      track_attribute: 0,
      track_render_index: 2,
      visible: true,
    });
  }

  const tracks: Array<Record<string, unknown>> = [
    {
      attribute: 0,
      flag: 0,
      id: uuidHex(),
      is_default_name: false,
      name: "01_成片审阅轨",
      segments: videoSegments,
      type: "video",
    },
  ];
  if (subtitleSegments.length > 0) {
    tracks.push({
      attribute: 0,
      flag: 0,
      id: uuidHex(),
      is_default_name: false,
      name: "02_独立可编辑字幕轨",
      segments: subtitleSegments,
      type: "text",
    });
  }
  if (titleSegments.length > 0) {
    tracks.push({
      attribute: 0,
      flag: 0,
      id: uuidHex(),
      is_default_name: false,
      name: "03_顶部标题轨",
      segments: titleSegments,
      type: "text",
    });
  }

  const draftInfo = {
    canvas_config: { width: 1080, height: 1920, ratio: "original" },
    color_space: 0,
    config: {
      adjust_max_index: 1,
      attachment_info: [],
      combination_max_index: 1,
      export_range: null,
      extract_audio_last_index: 1,
      lyrics_recognition_id: "",
      lyrics_sync: true,
      lyrics_taskinfo: [],
      maintrack_adsorb: true,
      material_save_mode: 0,
      multi_language_current: "none",
      multi_language_list: [],
      multi_language_main: "none",
      multi_language_mode: "none",
      original_sound_last_index: 1,
      record_audio_last_index: 1,
      sticker_max_index: 1,
      subtitle_keywords_config: null,
      subtitle_recognition_id: "",
      subtitle_sync: true,
      subtitle_taskinfo: [],
      system_font_list: [],
      video_mute: false,
      zoom_info_params: null,
    },
    cover: null,
    create_time: Math.floor(Date.now() / 1000),
    duration: timelineUs,
    extra_info: null,
    fps: 30,
    free_render_index_mode_on: false,
    group_container: null,
    id: draftId,
    keyframe_graph_list: [],
    keyframes: {
      adjusts: [],
      audios: [],
      effects: [],
      filters: [],
      handwrites: [],
      stickers: [],
      texts: [],
      videos: [],
    },
    last_modified_platform: {
      app_id: 3704,
      app_source: "lv",
      app_version: "12.0.0",
      device_id: "",
      hard_disk_id: "",
      mac_address: "",
      os: process.platform === "darwin" ? "mac" : "windows",
      os_version: "",
    },
    materials: {
      ai_translates: [],
      audio_balances: [],
      audio_effects: [],
      audio_fades: [],
      audio_track_indexes: [],
      audios: [],
      beats: [],
      canvases: [],
      chromas: [],
      color_curves: [],
      common_mask: [],
      digital_humans: [],
      drafts: [],
      effects: [],
      flowers: [],
      green_screens: [],
      handwrites: [],
      hsl: [],
      images: [],
      log_color_wheels: [],
      loudnesses: [],
      manual_deformations: [],
      masks: [],
      material_animations: [],
      material_colors: [],
      multi_language_refs: [],
      placeholders: [],
      plugin_effects: [],
      primary_color_wheels: [],
      realtime_denoises: [],
      shapes: [],
      smart_crops: [],
      smart_relights: [],
      sound_channel_mappings: [],
      speeds,
      stickers: [],
      tail_leaders: [],
      text_templates: [],
      texts: textMaterials,
      time_marks: [],
      transitions: [],
      video_effects: [],
      video_trackings: [],
      videos: [
        {
          audio_fade: null,
          category_id: "",
          category_name: "local",
          check_flag: 63487,
          crop: {
            upper_left_x: 0.0,
            upper_left_y: 0.0,
            upper_right_x: 1.0,
            upper_right_y: 0.0,
            lower_left_x: 0.0,
            lower_left_y: 1.0,
            lower_right_x: 1.0,
            lower_right_y: 1.0,
          },
          crop_ratio: "free",
          crop_scale: 1.0,
          duration: sourceDurUs,
          height: meta.height,
          id: videoMaterialId,
          local_material_id: "",
          material_id: videoMaterialId,
          material_name: path.basename(referencedMediaPath),
          media_path: "",
          path: referencedMediaPath,
          type: "video",
          width: meta.width,
        },
      ],
      vocal_beautifys: [],
      vocal_separations: [],
    },
    mutable_config: null,
    name: draftName,
    new_version: "110.0.0",
    platform: {
      app_id: 3704,
      app_source: "lv",
      app_version: "12.0.0",
      device_id: "",
      hard_disk_id: "",
      mac_address: "",
      os: process.platform === "darwin" ? "mac" : "windows",
      os_version: "",
    },
    relationships: [],
    render_index_track_mode_on: false,
    retouch_cover: null,
    source: "default",
    static_cover_image_path: "",
    time_marks: null,
    tracks,
    update_time: Math.floor(Date.now() / 1000),
    version: 360000,
  };

  const draftCoverPath = path.join(draftPath, "draft_cover.jpg");
  await createDraftCover(input.sourceVideoPath, draftCoverPath, input.ffmpegBin);

  const draftMetaInfo = {
    cloud_package_completed_time: "",
    draft_cloud_capcut_purchase_info: "",
    draft_cloud_last_action_download: false,
    draft_cloud_materials: [],
    draft_cloud_purchase_info: "",
    draft_cloud_template_id: "",
    draft_cloud_tutorial_info: "",
    draft_cloud_videocut_purchase_info: "",
    draft_cover: "draft_cover.jpg",
    draft_deeplink_url: "",
    draft_enterprise_info: {
      draft_enterprise_extra: "",
      draft_enterprise_id: "",
      draft_enterprise_name: "",
      enterprise_material: [],
    },
    draft_fold_path: draftPath,
    draft_id: draftId,
    draft_is_ai_packaging_used: false,
    draft_is_ai_shorts: false,
    draft_is_ai_translate: false,
    draft_is_article_video_draft: false,
    draft_is_from_deeplink: "false",
    draft_is_invisible: false,
    draft_materials: [
      { type: 0, value: [] },
      { type: 1, value: [] },
      { type: 2, value: [] },
      { type: 3, value: [] },
      { type: 6, value: [] },
      { type: 7, value: [] },
      { type: 8, value: [] },
    ],
    draft_materials_copied_info: [],
    draft_name: draftName,
    draft_new_version: "",
    draft_removable_storage_device: "",
    draft_root_path: draftsRoot,
    draft_segment_extra_info: [],
    draft_type: "",
    tm_draft_cloud_completed: "",
    tm_draft_cloud_modified: 0,
    tm_draft_create: nowUs,
    tm_draft_modified: nowUs,
    tm_draft_removed: 0,
    tm_duration: timelineUs,
  };

  const infoJson = JSON.stringify(draftInfo, null, 2);
  const promptFilePath = path.join(draftPath, "审阅精修指令.txt");
  await Promise.all([
    fsp.writeFile(path.join(draftPath, "draft_info.json"), infoJson, "utf8"),
    fsp.writeFile(path.join(draftPath, "draft_content.json"), infoJson, "utf8"),
    fsp.writeFile(
      path.join(draftPath, "draft_meta_info.json"),
      JSON.stringify(draftMetaInfo, null, 2),
      "utf8",
    ),
    fsp.writeFile(promptFilePath, input.promptText, "utf8"),
  ]);

  const rootMetaPath = path.join(draftsRoot, "root_meta_info.json");
  try {
    let rootMeta: { all_draft_store?: Array<Record<string, unknown>>; draft_ids?: number; root_path?: string } = {
      all_draft_store: [],
    };
    if (fs.existsSync(rootMetaPath)) {
      rootMeta = JSON.parse(await fsp.readFile(rootMetaPath, "utf8"));
    }
    const store = Array.isArray(rootMeta.all_draft_store) ? rootMeta.all_draft_store : [];
    const fileStat = await fsp.stat(referencedMediaPath).catch(() => ({ size: 0 }));
    const entry = {
      cloud_draft_cover: false,
      cloud_draft_sync: false,
      draft_cloud_last_action_download: false,
      draft_cloud_purchase_info: "",
      draft_cloud_template_id: "",
      draft_cloud_tutorial_info: "",
      draft_cloud_videocut_purchase_info: "",
      draft_cover: draftCoverPath,
      draft_fold_path: draftPath,
      draft_id: draftId,
      draft_is_ai_shorts: false,
      draft_is_cloud_temp_draft: false,
      draft_is_infinite_canvas_draft: false,
      draft_is_invisible: false,
      draft_is_pippit_draft: false,
      draft_is_web_article_video: false,
      draft_json_file: path.join(draftPath, "draft_info.json"),
      draft_name: draftName,
      draft_new_version: "164.0.0",
      draft_root_path: draftsRoot,
      draft_timeline_materials_size: fileStat.size,
      draft_type: "",
      draft_web_article_video_enter_from: "",
      pippit_avatar_url: "",
      pippit_extra_info: "",
      pippit_id: "",
      pippit_user_name: "",
      streaming_edit_draft_ready: true,
      tm_draft_cloud_completed: "",
      tm_draft_cloud_entry_id: -1,
      tm_draft_cloud_modified: 0,
      tm_draft_cloud_parent_entry_id: -1,
      tm_draft_cloud_space_id: -1,
      tm_draft_cloud_user_id: -1,
      tm_draft_create: nowUs,
      tm_draft_modified: nowUs,
      tm_draft_removed: 0,
      tm_duration: timelineUs,
    };
    const deduped = store.filter((item) => item?.draft_fold_path !== draftPath);
    rootMeta.all_draft_store = [entry, ...deduped];
    const tmpRoot = `${rootMetaPath}.${process.pid}.tmp`;
    await fsp.writeFile(tmpRoot, JSON.stringify(rootMeta), "utf8");
    await fsp.rename(tmpRoot, rootMetaPath);
  } catch {
    // Non-fatal
  }

  return {
    draftId,
    draftName,
    draftPath,
    promptFilePath,
    keptSegmentsCount: keptIntervals.length,
    editableSubtitleCount: subtitleSegments.length,
    totalDurationSec: Number((timelineUs / 1_000_000).toFixed(2)),
  };
}
