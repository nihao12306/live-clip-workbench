import type {
  CutSegmentItem,
  NormalizedBox,
  ReviewAiEditInput,
  ReviewAiEditResult,
  ReviewCustomLayer,
  ReviewEditableProject,
  ReviewMosaicBox,
  ReviewVideoPipConfig,
  TeacherBeautyParams,
} from "../shared/jianying-review";
import { sanitizeCustomLayerCss, sanitizeCustomLayerHtml } from "../shared/custom-visual-layer";
import { normalizeUniversityName, listKnownCrestNames } from "./asset-library";
import type { VisualPlannerLlmConfig } from "./auto-production-visuals";

export interface ReviewAiAction {
  type:
    | "set_sidebar"
    | "set_tier_board"
    | "upsert_custom_layer"
    | "remove_custom_layer"
    | "set_video_pip"
    | "patch_cues"
    | "set_top_title"
    | "add_mosaic"
    | "update_mosaic"
    | "remove_mosaic"
    | "set_beauty"
    | "add_cut_segments"
    | "remove_cut_segments";
  [key: string]: unknown;
}

export interface ReviewAiPlanPayload {
  reply: string;
  summary?: string;
  actions?: ReviewAiAction[];
}

const VALID_STYLES = new Set([
  "plain",
  "major",
  "white",
  "cream",
  "yellow",
  "school",
  "schoolgrid",
  "pair",
  "compare",
  "group",
  "flowchart",
  "bars",
  "specs",
  "summary",
]);

const VALID_MOTIONS = new Set([
  "still",
  "fade",
  "pop",
  "scaleFade",
  "slideUp",
  "slideLeft",
  "slideRight",
  "wipe",
  "stamp",
  "stagger",
  "underline",
  "breathe",
]);

const DEFAULT_BEAUTY: TeacherBeautyParams = {
  smooth: 20,
  whiten: 16,
  even_skin: 28,
  plump: 12,
  remove_blemish: 20,
  remove_nasolabial: 18,
  remove_dark_circles: 22,
  skin_tone_preset: 1,
  skin_tone_temp: 0,
  skin_tone_intensity: 35,
  face_shape_enabled: true,
  slim_face: 10,
  big_eye: 6,
};

function clampNum(v: unknown, fallback: number, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function describeBoxRegion(box: NormalizedBox): string {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const horiz = cx < 0.35 ? "左侧" : cx > 0.65 ? "右侧" : "中间";
  const vert = cy < 0.28 ? "顶部" : cy > 0.72 ? "底部" : "中部";
  return `${horiz}${vert}区域（x=${(box.x * 100).toFixed(0)}%~${((box.x + box.w) * 100).toFixed(0)}%, y=${(box.y * 100).toFixed(0)}%~${((box.y + box.h) * 100).toFixed(0)}%）`;
}

function sanitizeUpperByStyle(style: string, rawUpper: string): string {
  const upper = rawUpper.trim();
  if (!upper) return "";
  if (style === "school") {
    if (upper.includes("^")) {
      const idx = upper.indexOf("^");
      const schoolPart = normalizeUniversityName(upper.slice(0, idx).trim());
      const tagPart = upper.slice(idx + 1).trim();
      return tagPart ? `${schoolPart}^${tagPart}` : schoolPart;
    }
    return normalizeUniversityName(upper);
  }
  if (style === "compare" || style === "schoolgrid") {
    return upper
      .split("|")
      .map((cell) => {
        const pieces = cell.split("^").map((p) => p.trim());
        if (pieces[0]) pieces[0] = normalizeUniversityName(pieces[0]);
        return pieces.join("^");
      })
      .filter(Boolean)
      .slice(0, style === "compare" ? 2 : 4)
      .join("|");
  }
  if (style === "plain" || style === "major" || style === "white" || style === "cream" || style === "yellow") {
    return upper.replace(/\s*\^\s*/g, " · ");
  }
  return upper;
}

/**
 * Deterministically apply structured AI actions onto cloned review state.
 * Never mutates input; every edit stays strictly bounded and valid for both live preview & FFmpeg rerender.
 */
export function applyReviewAiActions(input: {
  project: ReviewEditableProject;
  cutSegments: CutSegmentItem[];
  beautyParams?: TeacherBeautyParams | null;
  selectedBox?: NormalizedBox | null;
  actions: ReviewAiAction[];
}): {
  project: ReviewEditableProject;
  cutSegments: CutSegmentItem[];
  beautyParams: TeacherBeautyParams | null;
  appliedCount: number;
  firstChangedTime?: number;
  notes: string[];
} {
  const nextProject: ReviewEditableProject = structuredClone(input.project);
  const nextCuts: CutSegmentItem[] = structuredClone(input.cutSegments || []);
  let nextBeauty: TeacherBeautyParams | null = input.beautyParams
    ? structuredClone(input.beautyParams)
    : nextProject.beautyParams
      ? structuredClone(nextProject.beautyParams)
      : null;
  let appliedCount = 0;
  let firstChangedTime: number | undefined;
  const notes: string[] = [];
  const noteTime = (sec: number | undefined) => {
    if (sec === undefined || !Number.isFinite(sec)) return;
    if (firstChangedTime === undefined || sec < firstChangedTime) {
      firstChangedTime = Math.max(0, sec);
    }
  };

  for (const action of input.actions || []) {
    if (!action || typeof action !== "object" || !action.type) continue;

    if (action.type === "set_sidebar") {
      if (action.remove) {
        delete nextProject.sidebar;
        for (const c of nextProject.cues) {
          delete c.railActive;
          delete c.railBadges;
        }
        appliedCount += 1;
        continue;
      }
      const rawItems = Array.isArray(action.items) ? action.items : [];
      const cleanAll = rawItems
        .map((it: any, idx: number) => ({
          code: String(it?.code ?? idx + 1).trim().slice(0, 3) || String(idx + 1),
          name: String(it?.name ?? "").trim().slice(0, 8),
          ...(it?.sub && String(it.sub).trim() ? { sub: String(it.sub).trim().slice(0, 8) } : {}),
        }))
        .filter((it) => it.name.length >= 1);
      const cleanItems = cleanAll.slice(0, 7);
      if (cleanAll.length > 7) {
        notes.push(`左侧竖排榜最多显示 7 所（已保留前 7 所），超过 7 所建议改用胸前分级榜单展示全部学校`);
      }
      if (cleanItems.length >= 2) {
        const minId = nextProject.cues[0]?.id ?? 1;
        const maxId = nextProject.cues[nextProject.cues.length - 1]?.id ?? minId;
        const startCueId = Math.round(
          clampNum(action.startCueId ?? nextProject.sidebar?.startCueId ?? minId, minId, minId, maxId),
        );
        nextProject.sidebar = {
          ...(action.title && String(action.title).trim()
            ? { title: String(action.title).trim().slice(0, 10) }
            : {}),
          startCueId,
          items: cleanItems,
        };
        const sc = nextProject.cues.find((c) => c.id === startCueId);
        noteTime(sc?.start);
        appliedCount += 1;
      }
      continue;
    }

    if (action.type === "upsert_custom_layer") {
      const cleanHtml = sanitizeCustomLayerHtml(String(action.html ?? ""));
      const hasRenderableMarkup = /<[a-z][\s\S]*>/i.test(cleanHtml) && (cleanHtml.replace(/<[^>]+>/g, "").trim().length > 0 || /<svg|<img/i.test(cleanHtml));
      if (!hasRenderableMarkup) {
        notes.push("有一层自由画板内容为空，已自动跳过以防挡屏");
        continue;
      }
      const cleanCss = sanitizeCustomLayerCss(typeof action.css === "string" ? action.css : "");
      const idRaw = String(action.id ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
      const id = idRaw || `layer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const label = String(action.label ?? "自由视觉层").trim().slice(0, 14) || "自由视觉层";
      const startSec = Number(clampNum(action.startSec ?? 0, 0, 0, nextProject.duration).toFixed(2));
      const endSec = Number(
        clampNum(action.endSec ?? nextProject.duration, nextProject.duration, startSec + 0.1, nextProject.duration).toFixed(2),
      );
      const rawTimeline = Array.isArray(action.timeline) ? action.timeline : [];
      const timeline: NonNullable<ReviewCustomLayer["timeline"]> = [];
      for (const item of rawTimeline as Array<Record<string, unknown>>) {
        const activeStep = String(item?.activeStep ?? "").trim().slice(0, 24);
        if (!activeStep) continue;
        const cueIds = Array.isArray(item.cueIds)
          ? item.cueIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
          : undefined;
        const tStart = item.startSec !== undefined ? Number(clampNum(item.startSec, 0, 0, nextProject.duration).toFixed(2)) : undefined;
        const tEnd = item.endSec !== undefined ? Number(clampNum(item.endSec, nextProject.duration, 0, nextProject.duration).toFixed(2)) : undefined;
        if ((cueIds && cueIds.length > 0) || (tStart !== undefined && tEnd !== undefined && tEnd > tStart)) {
          timeline.push({
            ...(cueIds && cueIds.length > 0 ? { cueIds } : {}),
            ...(tStart !== undefined && tEnd !== undefined ? { startSec: tStart, endSec: tEnd } : {}),
            activeStep,
          });
        }
      }
      const nextLayer: ReviewCustomLayer = {
        id,
        label,
        startSec,
        endSec,
        html: cleanHtml,
        ...(cleanCss ? { css: cleanCss } : {}),
        ...(timeline.length > 0 ? { timeline } : {}),
      };
      const existing = [...(nextProject.customLayers || [])];
      const hitIdx = existing.findIndex((l) => l.id === id);
      if (hitIdx >= 0) existing[hitIdx] = nextLayer;
      else existing.push(nextLayer);
      nextProject.customLayers = existing.slice(-6);
      const firstCueId = timeline[0]?.cueIds?.[0];
      const firstCue = firstCueId ? nextProject.cues.find((c) => c.id === firstCueId) : undefined;
      noteTime(firstCue ? firstCue.start : startSec);
      appliedCount += 1;
      continue;
    }

    if (action.type === "remove_custom_layer") {
      const existing = [...(nextProject.customLayers || [])];
      if (action.all) {
        if (existing.length > 0) {
          nextProject.customLayers = [];
          appliedCount += 1;
        }
      } else if (action.id) {
        const filtered = existing.filter((l) => l.id !== String(action.id));
        if (filtered.length !== existing.length) {
          nextProject.customLayers = filtered;
          appliedCount += 1;
        }
      } else if (existing.length > 0) {
        existing.pop();
        nextProject.customLayers = existing;
        appliedCount += 1;
      }
      continue;
    }

    if (action.type === "set_tier_board") {
      if (action.remove) {
        delete nextProject.tierBoard;
        for (const c of nextProject.cues) {
          delete c.tierActive;
        }
        appliedCount += 1;
        continue;
      }
      const rawRows = Array.isArray(action.rows) ? action.rows : [];
      const cleanRows = rawRows
        .map((r: any, idx: number) => {
          const tier = String(r?.tier ?? `第${idx + 1}梯队`).trim().slice(0, 8) || `T${idx + 1}`;
          const items = (Array.isArray(r?.items) ? r.items : [])
            .map((it: unknown) => String(it ?? "").trim().slice(0, 10))
            .filter(Boolean)
            .slice(0, 8);
          return { tier, items };
        })
        .filter((r) => r.items.length > 0)
        .slice(0, 5);
      if (cleanRows.length >= 1) {
        const minId = nextProject.cues[0]?.id ?? 1;
        const maxId = nextProject.cues[nextProject.cues.length - 1]?.id ?? minId;
        const startCueId = Math.round(
          clampNum(action.startCueId ?? nextProject.tierBoard?.startCueId ?? minId, minId, minId, maxId),
        );
        nextProject.tierBoard = {
          ...(action.title && String(action.title).trim()
            ? { title: String(action.title).trim().slice(0, 16) }
            : {}),
          startCueId,
          ...(action.y !== undefined ? { y: Math.round(clampNum(action.y, 1386, 860, 1420)) } : {}),
          rows: cleanRows,
        };
        // Avoid visual clutter: automatically clear upper lower-card conflicts if user replaced sidebar with chest tier board
        const sc = nextProject.cues.find((c) => c.id === startCueId);
        noteTime(sc?.start);
        appliedCount += 1;
      }
      continue;
    }

    if (action.type === "set_video_pip") {
      if (action.enabled === false || action.remove === true) {
        nextProject.videoPip = null;
        appliedCount += 1;
        continue;
      }
      const boxSrc =
        action.useSelectedBox && input.selectedBox
          ? input.selectedBox
          : action.x !== undefined && action.y !== undefined && action.w !== undefined && action.h !== undefined
            ? {
                x: clampNum(action.x, 0.66, 0.04, 0.84),
                y: clampNum(action.y, 0.55, 0.22, 0.80),
                w: clampNum(action.w, 0.29, 0.14, 0.55),
                h: clampNum(action.h, 0.185, 0.10, 0.40),
              }
            : { x: 0.66, y: 0.55, w: 0.29, h: 0.185 };
      const backdrop: ReviewVideoPipConfig["backdrop"] =
        action.backdrop === "starfield" || action.backdrop === "pure_black"
          ? action.backdrop
          : "flowing_dark";
      const startSec =
        action.startSec !== undefined
          ? Number(clampNum(action.startSec, 0, 0, nextProject.duration).toFixed(2))
          : 0;
      const endSec =
        action.endSec !== undefined
          ? Number(clampNum(action.endSec, nextProject.duration, startSec + 0.1, nextProject.duration).toFixed(2))
          : Number(nextProject.duration.toFixed(2));
      nextProject.videoPip = {
        enabled: true,
        backdrop,
        x: Number(clampNum(boxSrc.x, 0.67, 0.04, 0.84).toFixed(4)),
        y: Number(clampNum(boxSrc.y, 0.60, 0.22, 0.80).toFixed(4)),
        w: Number(clampNum(boxSrc.w, 0.28, 0.14, 0.55).toFixed(4)),
        h: Number(clampNum(boxSrc.h, 0.17, 0.10, 0.40).toFixed(4)),
        startSec,
        endSec,
        borderColor: typeof action.borderColor === "string" && /^#[0-9a-fA-F]{3,8}$/.test(action.borderColor)
          ? action.borderColor
          : "#F3DF87",
        borderRadius: Math.round(clampNum(action.borderRadius ?? 26, 26, 8, 44)),
      };
      noteTime(startSec);
      appliedCount += 1;
      continue;
    }

    if (action.type === "set_top_title") {
      const tt = nextProject.topTitle;
      if (typeof action.main === "string") tt.main = action.main.trim().slice(0, 28);
      if (typeof action.sub === "string") tt.sub = action.sub.trim().slice(0, 28);
      if (action.sizeMain !== undefined) tt.sizeMain = Math.round(clampNum(action.sizeMain, tt.sizeMain, 48, 112));
      if (action.sizeSub !== undefined) tt.sizeSub = Math.round(clampNum(action.sizeSub, tt.sizeSub, 40, 96));
      if (typeof action.visible === "boolean") tt.visible = action.visible;
      if (action.fontFamily === "puhuiti" || action.fontFamily === "default" || action.fontFamily === "douyin") {
        nextProject.fontFamily = action.fontFamily;
      }
      appliedCount += 1;
      continue;
    }

    if (action.type === "patch_cues") {
      const patches = Array.isArray(action.patches) ? action.patches : [];
      const cueMap = new Map(nextProject.cues.map((c) => [c.id, c]));
      for (const raw of patches as Array<Record<string, unknown>>) {
        const id = Number(raw?.id);
        const cue = cueMap.get(id);
        if (!cue) continue;

        if (typeof raw.caption === "string") cue.caption = raw.caption.trim();
        if (typeof raw.highlight === "string") cue.highlight = raw.highlight.trim();
        if (typeof raw.style === "string" && VALID_STYLES.has(raw.style)) {
          cue.style = raw.style;
        }
        if (typeof raw.motion === "string" && VALID_MOTIONS.has(raw.motion)) {
          cue.motion = raw.motion;
          if (["stagger", "underline", "breathe"].includes(raw.motion)) {
            cue.layout = "lower_card";
            cue.delay = 0;
            cue.zoom = 1;
          }
        }
        if (typeof raw.upper === "string") {
          cue.upper = sanitizeUpperByStyle(cue.style, raw.upper);
          cue.cardContinued = false;
        }
        if (raw.layout === "pip_full" || raw.layout === "lower_card") {
          cue.layout = raw.layout;
        }
        if (raw.pipCorner === "top-right" || raw.pipCorner === "bottom-right") {
          cue.pipCorner = raw.pipCorner;
        }
        if (raw.size !== undefined) cue.size = Math.round(clampNum(raw.size, cue.size, 36, 96));
        if (raw.us !== undefined) cue.us = Math.round(clampNum(raw.us, cue.us, 38, 100));
        if (raw.y !== undefined) cue.y = Math.round(clampNum(raw.y, cue.y, 460, 1820));
        if (raw.uy !== undefined) cue.uy = Math.round(clampNum(raw.uy, cue.uy, 460, 1650));

        if (Array.isArray(raw.railActive)) {
          const maxLen = nextProject.sidebar?.items.length ?? 10;
          cue.railActive = raw.railActive
            .map((v) => Number(v))
            .filter((n) => Number.isInteger(n) && n >= 0 && n < maxLen);
        }
        if (raw.railBadges && typeof raw.railBadges === "object") {
          const maxLen = nextProject.sidebar?.items.length ?? 10;
          const clean: Record<string, string> = { ...(cue.railBadges || {}) };
          for (const [k, v] of Object.entries(raw.railBadges as Record<string, unknown>)) {
            const idx = Number(k);
            const str = String(v ?? "").trim().slice(0, 6);
            if (Number.isInteger(idx) && idx >= 0 && idx < maxLen) {
              if (str) clean[String(idx)] = str;
              else delete clean[String(idx)];
            }
          }
          cue.railBadges = clean;
        }
        if (raw.tierActive !== undefined) {
          if (raw.tierActive === null || Number(raw.tierActive) < 0) {
            delete cue.tierActive;
          } else {
            const maxRows = nextProject.tierBoard?.rows.length ?? 5;
            const ti = Math.round(Number(raw.tierActive));
            if (Number.isInteger(ti) && ti >= 0 && ti < maxRows) {
              cue.tierActive = ti;
            }
          }
        }
        noteTime(cue.start);

        // Propagate multi-cue hold cleanly if spanEndCue is specified
        const spanEnd = Number(raw.spanEndCue);
        if (Number.isFinite(spanEnd) && spanEnd > cue.id && cue.upper) {
          for (const follower of nextProject.cues) {
            if (follower.id > cue.id && follower.id <= spanEnd) {
              follower.upper = cue.upper;
              follower.style = cue.style;
              follower.layout = cue.layout;
              follower.pipCorner = cue.pipCorner;
              follower.uy = cue.uy;
              follower.us = cue.us;
              follower.motion = "still";
              follower.delay = 0;
              follower.cardContinued = true;
            }
          }
        }
        appliedCount += 1;
      }
      continue;
    }

    if (action.type === "add_mosaic") {
      const boxSrc =
        action.useSelectedBox && input.selectedBox
          ? input.selectedBox
          : action.x !== undefined && action.y !== undefined && action.w !== undefined && action.h !== undefined
            ? {
                x: clampNum(action.x, 0.68, 0, 0.96),
                y: clampNum(action.y, 0.25, 0, 0.96),
                w: clampNum(action.w, 0.30, 0.03, 1),
                h: clampNum(action.h, 0.44, 0.03, 1),
              }
            : input.selectedBox
              ? input.selectedBox
              : { x: 0.68, y: 0.25, w: 0.30, h: 0.44 };

      const strength =
        action.strength === "fine" || action.strength === "coarse" || action.strength === "medium"
          ? action.strength
          : "fine";
      const mode = action.mode === "blur" ? "blur" : "mosaic";
      const wholeVideo = action.wholeVideo !== false && action.startSec === undefined;
      const newBox: ReviewMosaicBox = {
        id: `mos_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        x: Number(clampNum(boxSrc.x, 0.68, 0, 0.96).toFixed(4)),
        y: Number(clampNum(boxSrc.y, 0.25, 0, 0.96).toFixed(4)),
        w: Number(clampNum(boxSrc.w, 0.30, 0.03, 1).toFixed(4)),
        h: Number(clampNum(boxSrc.h, 0.44, 0.03, 1).toFixed(4)),
        strength,
        mode,
        ...(!wholeVideo && action.startSec !== undefined && action.endSec !== undefined
          ? {
              startSec: Number(clampNum(action.startSec, 0, 0, nextProject.duration).toFixed(2)),
              endSec: Number(clampNum(action.endSec, nextProject.duration, 0, nextProject.duration).toFixed(2)),
            }
          : {}),
        label: typeof action.label === "string" && action.label.trim() ? action.label.trim().slice(0, 20) : undefined,
      };
      nextProject.mosaicBoxes = [...(nextProject.mosaicBoxes || []), newBox];
      appliedCount += 1;
      continue;
    }

    if (action.type === "update_mosaic") {
      const list = [...(nextProject.mosaicBoxes || [])];
      if (list.length > 0) {
        const idx =
          action.index !== undefined
            ? Math.max(0, Math.min(list.length - 1, Math.round(Number(action.index))))
            : list.length - 1;
        const target = { ...list[idx]! };
        if (action.strength === "fine" || action.strength === "medium" || action.strength === "coarse") {
          target.strength = action.strength;
        }
        if (action.mode === "mosaic" || action.mode === "blur") {
          target.mode = action.mode;
        }
        if (action.wholeVideo === true) {
          delete target.startSec;
          delete target.endSec;
        } else if (action.startSec !== undefined && action.endSec !== undefined) {
          target.startSec = Number(clampNum(action.startSec, 0, 0, nextProject.duration).toFixed(2));
          target.endSec = Number(clampNum(action.endSec, nextProject.duration, 0, nextProject.duration).toFixed(2));
        }
        list[idx] = target;
        nextProject.mosaicBoxes = list;
        appliedCount += 1;
      }
      continue;
    }

    if (action.type === "remove_mosaic") {
      const list = [...(nextProject.mosaicBoxes || [])];
      if (action.all) {
        if (list.length > 0) {
          nextProject.mosaicBoxes = [];
          appliedCount += 1;
        }
      } else if (list.length > 0) {
        const idx =
          action.index !== undefined
            ? Math.max(0, Math.min(list.length - 1, Math.round(Number(action.index))))
            : list.length - 1;
        list.splice(idx, 1);
        nextProject.mosaicBoxes = list;
        appliedCount += 1;
      }
      continue;
    }

    if (action.type === "set_beauty") {
      const cur: TeacherBeautyParams = { ...(nextBeauty || DEFAULT_BEAUTY) };
      const numericKeys = [
        "smooth",
        "whiten",
        "even_skin",
        "remove_dark_circles",
        "remove_blemish",
        "remove_nasolabial",
        "plump",
        "skin_tone_intensity",
        "slim_face",
        "big_eye",
      ] as const;
      let touched = false;
      for (const k of numericKeys) {
        if (action[k] !== undefined) {
          cur[k] = Math.round(clampNum(action[k], Number(cur[k] ?? 0), 0, 100));
          touched = true;
        }
      }
      if (action.deltaSmooth !== undefined) {
        cur.smooth = Math.round(clampNum(cur.smooth + Number(action.deltaSmooth), cur.smooth, 0, 100));
        touched = true;
      }
      if (action.deltaWhiten !== undefined) {
        cur.whiten = Math.round(clampNum(cur.whiten + Number(action.deltaWhiten), cur.whiten, 0, 100));
        touched = true;
      }
      if (touched) {
        nextBeauty = cur;
        nextProject.beautyParams = cur;
        appliedCount += 1;
      }
      continue;
    }

    if (action.type === "add_cut_segments") {
      const cueIds = Array.isArray(action.cueIds) ? action.cueIds.map(Number) : [];
      for (const cid of cueIds) {
        const cue = nextProject.cues.find((c) => c.id === cid);
        if (!cue) continue;
        const already = nextCuts.some((s) => Math.abs(s.start - cue.start) < 0.08 && Math.abs(s.end - cue.end) < 0.08);
        if (!already) {
          nextCuts.push({
            kind: "segment",
            start: Number(cue.start.toFixed(2)),
            end: Number(cue.end.toFixed(2)),
            text: (cue.caption || cue.raw).slice(0, 18),
          });
          appliedCount += 1;
        }
      }
      const ranges = Array.isArray(action.ranges) ? (action.ranges as Array<Record<string, unknown>>) : [];
      for (const r of ranges) {
        const s = clampNum(r.start, -1, 0, nextProject.duration);
        const e = clampNum(r.end, -1, 0, nextProject.duration);
        if (s >= 0 && e > s + 0.08) {
          nextCuts.push({
            kind: "range",
            start: Number(s.toFixed(2)),
            end: Number(e.toFixed(2)),
            text: typeof r.text === "string" ? r.text.slice(0, 18) : "指定删段",
          });
          appliedCount += 1;
        }
      }
      continue;
    }

    if (action.type === "remove_cut_segments") {
      if (action.all) {
        if (nextCuts.length > 0) {
          nextCuts.length = 0;
          appliedCount += 1;
        }
      } else if (nextCuts.length > 0) {
        const idx =
          action.index !== undefined
            ? Math.max(0, Math.min(nextCuts.length - 1, Math.round(Number(action.index))))
            : nextCuts.length - 1;
        nextCuts.splice(idx, 1);
        appliedCount += 1;
      }
    }
  }

  return {
    project: nextProject,
    cutSegments: nextCuts,
    beautyParams: nextBeauty,
    appliedCount,
    firstChangedTime,
    notes,
  };
}

/**
 * Real multi-turn conversational video editor powered by DeepSeek (e.g. deepseek-flash).
 */
export async function runReviewAiEdit(input: ReviewAiEditInput & {
  teacherName?: string;
  llm?: VisualPlannerLlmConfig;
}): Promise<ReviewAiEditResult> {
  const {
    llm,
    message,
    history,
    currentTime,
    selectedBox,
    referenceImages,
    project,
    cut_segments,
    beauty_params,
    teacherName,
  } = input;
  const trimmedMsg = String(message || "").trim();
  if (!trimmedMsg) {
    throw new Error("请输入你想修改的内容");
  }
  if (!llm?.apiKey || !llm?.baseUrl || !llm?.model) {
    throw new Error("尚未配置 DeepSeek 接口密钥，请先在「本地设置」填好后再使用 AI 改片。");
  }

  const cueSummaryLines = project.cues.map((c) => {
    const extras: string[] = [];
    if (c.upper) extras.push(`卡[${c.style}]:${c.upper}`);
    if (c.highlight) extras.push(`黄:${c.highlight}`);
    if (c.railActive?.length) extras.push(`侧榜亮:${JSON.stringify(c.railActive)}`);
    if (c.tierActive !== undefined) extras.push(`梯队亮:${c.tierActive}`);
    return `#${c.id}[${c.start.toFixed(1)}-${c.end.toFixed(1)}] ${c.caption || c.raw}${extras.length ? ` | ${extras.join(" ")}` : ""}`;
  });

  const knownSchools = listKnownCrestNames()
    .filter((name) => cueSummaryLines.some((l) => l.includes(name)) || trimmedMsg.includes(name))
    .slice(0, 12);

  const stateBlock = [
    `老师：${teacherName || "老师"} ｜ 片长：${project.duration.toFixed(1)}s ｜ 播放位置：${currentTime.toFixed(1)}s`,
    `顶部标题：主「${project.topTitle.main}」/副「${project.topTitle.sub}」（字号${project.topTitle.sizeMain}，可见=${project.topTitle.visible}，字体=${project.fontFamily}）`,
    `左侧竖排榜：${project.sidebar ? JSON.stringify(project.sidebar) : "无"}`,
    `胸前分级梯队榜：${project.tierBoard ? JSON.stringify(project.tierBoard) : "无"}`,
    `自由视觉层：${
      (project.customLayers || []).length
        ? JSON.stringify(
            (project.customLayers || []).map((l) => ({
              id: l.id,
              label: l.label,
              startSec: l.startSec,
              endSec: l.endSec,
              timeline: l.timeline,
              ...(l.html.length <= 2400
                ? { html: l.html }
                : { textPreview: l.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300) }),
              ...(l.css && l.css.length <= 600 ? { css: l.css } : {}),
            })),
          )
        : "无"
    }`,
    `全屏画中画（老师小窗）：${project.videoPip?.enabled ? JSON.stringify(project.videoPip) : "未开启"}`,
    `已生效打码：${(project.mosaicBoxes || []).length ? JSON.stringify(project.mosaicBoxes) : "无"}`,
    `美颜：${JSON.stringify(beauty_params || project.beautyParams || DEFAULT_BEAUTY)}`,
    `待删段：${cut_segments.length ? JSON.stringify(cut_segments) : "无"}`,
    selectedBox ? `【用户刚刚框选区域】：${describeBoxRegion(selectedBox)}，坐标 ${JSON.stringify(selectedBox)}` : "",
    knownSchools.length ? `可用校徽：${knownSchools.join("、")}` : "",
    "全片逐字稿：",
    ...cueSummaryLines,
  ]
    .filter(Boolean)
    .join("\n");

  const systemPrompt = `你是「直播切片工作台」内置的资深 AI 剪辑搭档，一边和运营同事对话，一边直接动手修改当前竖屏口播切片。

核心铁律：
1. 绝不敷衍、绝不假装改了却不输出 actions，也绝不夸大实际改出的条数（\`reply\` 必须与你输出的 \`actions\` 100% 一致）。
2. 在当前状态基础上叠加修改，绝不把用户之前改好的打码、榜单、美颜无故清空。
3. 严禁编造逐字稿里没提到的学校/数据；补全榜单、分级梯队、总结卡必须严格取自逐字稿。
4. 若提出后期做不到的要求（换声音/换衣服/补拍），诚实说明并返回 \`actions: []\`。
5. \`reply\` 用简洁大白话中文（1～2 句），不说英文字段名或代码词。

可用动作（放在 \`actions\` 数组里，可组合多个）：
- \`set_video_pip\`：【真实全屏底幕＋老师真人小窗画中画！绝不能在自由画板里画不透明全屏黑幕或空黑框冒充老师小窗！】
  只要用户要求“全场黑屏/流光黑幕/全屏大榜单＋把老师缩到右下角/框选小窗露脸”，**必须调用 \`set_video_pip\`** 来由视频引擎真正缩放老师真人视频到小窗里！
  - \`backdrop\`：\`flowing_dark\`（推荐，有流动感的蓝金暗夜渐变光波）、\`starfield\`（微星光黑幕）、\`pure_black\`（纯黑）。
  - 小窗位置：如果用户刚画了框就设 \`"useSelectedBox":true\`；否则默认右下角 \`x:0.67, y:0.60, w:0.28, h:0.17\`（绝不压 y=1475 底部字幕）。
  - 例：\`{"type":"set_video_pip","enabled":true,"backdrop":"flowing_dark","x":0.67,"y":0.60,"w":0.28,"h":0.17}\`；关闭恢复全屏人像：\`{"type":"set_video_pip","enabled":false}\`。
- \`upsert_custom_layer\`：【万能自由画板！遇到任何新创意/多行分级榜/双列对比表/四象限图/时间轴/进度条/角标印章/自定义图表与排版，优先直接用它现场画！】
  画面尺寸严格为 1080×1920（顶部标题 y=0~420，相机人脸 y=420~1524，底部字幕 y=1440~1520）。
  **严禁在自由画板里画不透明全屏背景盖死视频，也严禁画空框冒充老师小窗（全屏底幕和老师小窗一律用 \`set_video_pip\`，自由画板只画透明底上的榜单/图表/文字卡片）！**
  若用户附了**参考范例图**，请仔细看图里的布局、层次、配色、圆角卡片风格与小窗位置，结合 \`set_video_pip\` 与 \`upsert_custom_layer\` 精准复刻！
  已内置品牌视觉样式类，直接组合使用即可精致耐看（不要写 \`<script>\`，不要引外网图）：
  - 安全区容器：\`.zone-chest\`（胸前中下方，紧压字幕上方不挡脸不压字幕！）、\`.zone-top-right\`（右上角印章/标签）、\`.zone-left\`（左侧栏）、\`.zone-center\`（相机居中区）。
  - 通用积木：\`.lc-title\`（居中金边小标题）、\`.lc-glass\`（黑金磨砂卡）、\`.lc-row\`（横条行）、\`.lc-badge\` / \`.lc-badge.gold\`（梯队/序号徽章）、\`.lc-chips\` + \`.lc-chip\`（词条胶囊）、\`.lc-grid-2\` + \`.lc-card\`（双列/四象限）、\`.lc-stamp\` / \`.lc-stamp.circle\`（红色倾斜印章）、\`.lc-bar-track\` + \`.lc-bar-fill\`（金色进度条）、\`<img data-crest="中国政法大学" class="lc-crest">\`（自动调取本地 147 枚真校徽！）。
  - **随口播实时高亮跳动**：给要亮起的每行/每格加 \`data-step='0'\` / \`'1'\` / \`'2'\`，并在 \`timeline\` 里绑定对应 \`cueIds\`，讲到哪句那一行就会自动蓝底金边弹起！
  - **HTML 属性一律用单引号**（如 \`class='zone-chest'\`），严禁在 html 字符串里写裸双引号，确保外层 JSON 100% 合法！
  - 示例：\`{"type":"upsert_custom_layer","id":"law_tiers","label":"胸前分级榜","startSec":0,"endSec":60,"html":"<div class='zone-chest'><div class='lc-title'>法学本科分级榜</div><div class='lc-row' data-step='0'><span class='lc-badge gold'>第一梯队</span><div class='lc-chips'><span class='lc-chip'>人大</span><span class='lc-chip'>法大</span><span class='lc-chip'>上交</span></div></div><div class='lc-row' data-step='1'><span class='lc-badge'>第二梯队</span><div class='lc-chips'><span class='lc-chip'>武大</span><span class='lc-chip'>吉大</span><span class='lc-chip'>北师大</span></div></div></div>","timeline":[{"cueIds":[1,2,3],"activeStep":"0"},{"cueIds":[4,5,6],"activeStep":"1"}]}\`
  - 若在修改已有的自由视觉层，复用相同的 \`id\` 即可覆盖微调；若要替换掉旧左侧榜/旧胸前卡片避免重叠，同时附带 \`{"type":"set_sidebar","remove":true}\` 及清空冲突句的 \`upper:""\`。
- \`remove_custom_layer\`：删除指定 \`id\` 或全部（\`"all":true\`）自由视觉层。
- \`set_sidebar\`：左侧竖排常驻榜（**最多 7 项**；超过 7 项或按梯队分组请直接用 \`upsert_custom_layer\`！）。
  例：\`{"type":"set_sidebar","startCueId":1,"items":[{"code":"1","name":"人大"},{"code":"2","name":"法大"}]}\`；删榜：\`{"type":"set_sidebar","remove":true}\`
- \`set_tier_board\`：删旧胸前分级榜可用 \`{"type":"set_tier_board","remove":true}\`。
- \`patch_cues\`：改任意句字幕/标黄/字号/特效卡/左侧榜高亮/胸前梯队榜高亮（\`tierActive\`）。
  - \`style\`：\`school\`(\`"中国政法大学^第一梯队"\`)、\`compare\`(\`"中山大学^位置好|吉林大学^法律圈强"\`)、\`schoolgrid\`、\`group\`(\`"法大|*华政|武大"\`)、\`summary\`(\`"总标题^第一条：要点|第二条：要点"\`，结尾大总结配 \`"layout":"pip_full","pipCorner":"bottom-right"\`)、\`specs\`/\`flowchart\`/\`bars\`(\`"标题^项1|项2|项3"\`)、\`plain\`、\`white\`。
  - \`motion\`：\`scaleFade\`/\`fade\`/\`pop\`/\`slideLeft\`/\`slideRight\`/\`stagger\`/\`underline\`/\`breathe\`/\`still\`；跨多句停留加 \`"spanEndCue":结束句号\`。
  - 胸前梯队榜按口播跳动：给对应句加 \`"tierActive":0\` / \`1\` / \`2\` / \`3\`。
- \`set_top_title\`：改顶部主副标题文字、显隐或字体（\`puhuiti\`/\`douyin\`/\`default\`）。**默认标题和字幕字号全账号统一固定，除非用户明确说要改大/改小字号，否则不要传 \`sizeMain\` / \`sizeSub\` / \`size\`！**
- \`add_mosaic\`：打码/模糊。用户刚画了框就设 \`"useSelectedBox":true\`；默认全篇 \`"wholeVideo":true\`，\`strength\` 取 \`fine\`/\`medium\`/\`coarse\`。
- \`update_mosaic\` / \`remove_mosaic\`：调已有打码粗细/模式或删除（\`"all":true\` 或 \`index\`）。
- \`set_beauty\`：调纯人脸美颜（0-100：\`smooth\` 磨皮、\`whiten\` 美白、\`even_skin\` 匀肤、\`remove_dark_circles\` 祛黑眼圈、\`remove_blemish\` 祛斑痘、\`slim_face\` 瘦脸、\`big_eye\` 大眼；或 \`deltaSmooth\`/\`deltaWhiten\`）。
- \`add_cut_segments\` / \`remove_cut_segments\`：删口误句（\`cueIds\` 或 \`ranges\`）或恢复。

只返回合法 JSON（无 markdown 代码块）：
{"reply":"大白话总结改动（1-2句）","summary":"6-16字标签","actions":[...]}`;

  const priorTurns = (history || []).slice(-6).map((h) => ({
    role: h.role,
    content: h.content,
  }));

  const parseAiJsonLoose = (raw: string): ReviewAiPlanPayload | null => {
    const cleaned = String(raw || "")
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    if (!cleaned) return null;
    const tryParse = (candidate: string): ReviewAiPlanPayload | null => {
      try {
        const obj = JSON.parse(candidate) as ReviewAiPlanPayload;
        if (obj && typeof obj === "object" && (typeof obj.reply === "string" || Array.isArray(obj.actions))) {
          return obj;
        }
      } catch {
        // continue
      }
      return null;
    };
    const direct = tryParse(cleaned);
    if (direct) return direct;
    const first = cleaned.indexOf("{");
    const last = cleaned.lastIndexOf("}");
    if (first >= 0 && last > first) {
      const slice = cleaned.slice(first, last + 1);
      const sliced = tryParse(slice);
      if (sliced) return sliced;
      // Repair unescaped control newlines inside JSON string literals
      const escapedNewlines = slice.replace(/"(?:[^"\\]|\\.)*"/g, (m) =>
        m.replace(/\r?\n/g, "\\n"),
      );
      const repaired = tryParse(escapedNewlines);
      if (repaired) return repaired;
    }
    return null;
  };

  const endpoint = `${llm.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const useFastNoThinking =
    /deepseek/i.test(llm.model) || /deepseek\.com/i.test(llm.baseUrl);
  const validImages = Array.isArray(referenceImages)
    ? referenceImages
        .filter((img) => typeof img?.dataUrl === "string" && /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(img.dataUrl))
        .slice(0, 2)
    : [];
  const userTextPayload = selectedBox
    ? `${trimmedMsg}\n（附：刚在画面框选了 ${describeBoxRegion(selectedBox)}）`
    : trimmedMsg;
  const finalUserContent: unknown =
    validImages.length > 0
      ? [
          {
            type: "text",
            text: `${userTextPayload}\n（附：我上传了 ${validImages.length} 张参考范例图，请仔细参考它的构图排版、色彩层次与画中画小窗位置来设计画面）`,
          },
          ...validImages.map((img) => ({
            type: "image_url",
            image_url: { url: img.dataUrl },
          })),
        ]
      : userTextPayload;

  const baseMessages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: `【当前切片状态】\n${stateBlock}` },
    { role: "assistant", content: "收到，请直接告诉我怎么改。" },
    ...priorTurns,
    {
      role: "user",
      content: finalUserContent,
    },
  ];

  let parsed: ReviewAiPlanPayload | null = null;
  let lastRawText = "";
  let lastStatus: number | string = "网络异常";
  let tryThinkingParam = useFastNoThinking;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const messages =
        attempt === 0
          ? baseMessages
          : [
              ...baseMessages,
              {
                role: "user",
                content: "请务必只输出一个完整、合法的 JSON 对象（含 reply、summary、actions），HTML 属性全部使用单引号。",
              },
            ];
      const reqBody = {
        model: llm.model,
        temperature: attempt === 0 ? 0.2 : 0.1,
        max_tokens: 4096,
        response_format: { type: "json_object" },
        messages,
        ...(tryThinkingParam ? { thinking: { type: "disabled" } } : {}),
      };
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${llm.apiKey}`,
        },
        body: JSON.stringify(reqBody),
        signal: AbortSignal.timeout(45_000),
      });
      lastStatus = resp.status;
      if (resp.status === 400 && tryThinkingParam) {
        tryThinkingParam = false;
        continue;
      }
      if (!resp.ok) {
        if (resp.status === 400 && validImages.length > 0) {
          return {
            ok: false,
            reply: "你当前配置的模型接口暂不支持直接看图，请在「本地设置」切换支持识图的模型（如 deepseek-flash），或先用文字描述。",
            appliedCount: 0,
            project,
            cut_segments,
            beauty_params,
          };
        }
        if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
          return {
            ok: false,
            reply: `AI 改片请求失败（状态码 ${resp.status}），请检查「本地设置」里的接口配置后再试。`,
            appliedCount: 0,
            project,
            cut_segments,
            beauty_params,
          };
        }
        continue;
      }
      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const rawContent = data.choices?.[0]?.message?.content?.trim() ?? "";
      lastRawText = rawContent;
      parsed = parseAiJsonLoose(rawContent);
      if (parsed) break;
    } catch (err) {
      if (attempt === 1) {
        return {
          ok: false,
          reply: err instanceof Error ? err.message : "网络暂时不通，已保留当前画面，请稍后再试一次。",
          appliedCount: 0,
          project,
          cut_segments,
          beauty_params,
        };
      }
    }
  }

  if (!parsed) {
    // If model answered conversationally in clean plain Chinese (no broken JSON), show it directly!
    if (lastRawText && !lastRawText.includes("{") && !lastRawText.includes("```")) {
      return {
        ok: true,
        reply: lastRawText.slice(0, 280),
        appliedCount: 0,
        project,
        cut_segments,
        beauty_params,
      };
    }
    return {
      ok: false,
      reply:
        typeof lastStatus === "number" && lastStatus !== 200
          ? `AI 接口暂时异常（状态码 ${lastStatus}），已保留原画面，请稍后再试。`
          : "刚才那版排版没画稳，已自动保留原画面，请换句更简短的话再试一次。",
      appliedCount: 0,
      project,
      cut_segments,
      beauty_params,
    };
  }

  const applied = applyReviewAiActions({
    project,
    cutSegments: cut_segments,
    beautyParams: beauty_params,
    selectedBox,
    actions: Array.isArray(parsed.actions) ? parsed.actions : [],
  });

  const baseReply =
    typeof parsed.reply === "string" && parsed.reply.trim()
      ? parsed.reply.trim()
      : applied.appliedCount > 0
        ? "已按你的要求改好，左边画面已经同步更新了。"
        : "我理解了你的意思，不过这条要求暂时没有改动画面，你可以再具体说说想改哪一处。";
  const replyWithNotes =
    applied.notes.length > 0 ? `${baseReply}（提示：${applied.notes.join("；")}）` : baseReply;

  return {
    ok: true,
    reply: replyWithNotes,
    summary: typeof parsed.summary === "string" ? parsed.summary.trim().slice(0, 32) : undefined,
    appliedCount: applied.appliedCount,
    firstChangedTime: applied.firstChangedTime,
    project: applied.project,
    cut_segments: applied.cutSegments,
    beauty_params: applied.beautyParams,
  };
}
