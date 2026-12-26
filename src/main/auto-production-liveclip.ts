import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import {
  listKnownCrestNames,
  listAvailableMotions,
  listAvailableSfx,
  normalizeUniversityName,
  resolveCompanyLogoAsset,
  resolveFontAsset,
  resolveUniversityCrestAsset,
  scanSharedAssetWhitelist,
  UNIVERSITY_ALIAS_MAP,
  type AssetProvenance,
  type MotionPresetSpec,
  type SfxAssetItem,
} from "./asset-library";
import type {
  ReviewCustomLayer,
  ReviewTierBoard,
  ReviewVideoPipConfig,
  TeacherBeautyParams,
} from "../shared/jianying-review";
import {
  buildCustomLayersDocumentHtml,
  resolveCustomLayerState,
} from "../shared/custom-visual-layer";
import type { AutoProductionFramingPreset } from "../shared/publisher";
import { semanticLines } from "../shared/subtitle-lines";
import type { TimedSubtitleCue } from "./auto-production-cut";
import {
  resolveLiveClipAssetsDir,
  splitNaturalCoverTitle,
  type VisualPlannerLlmConfig,
} from "./auto-production-visuals";

const execFileAsync = promisify(execFile);

export type LiveClipStyle =
  | "plain"
  | "major"
  | "white"
  | "cream"
  | "yellow"
  | "school"
  | "pair"
  | "compare"
  | "schoolgrid"
  | "group"
  | "flowchart"
  | "bars"
  | "specs"
  | "summary";

/** Extensible motion ID: includes built-in 8 motions + ANY JSON motion loaded from `_素材库/动效/` */
export type LiveClipMotion = string;

export type LiveClipFontChoice = "puhuiti" | "default" | "douyin";

export type LiveClipCardLayout = "lower_card" | "pip_full";

export interface LiveClipSidebarRail {
  title?: string;
  startCueId: number;
  items: Array<{
    code: string;
    name: string;
    sub?: string;
  }>;
}

export interface LiveClipCuePatch {
  caption?: string;
  highlight?: string;
  upper?: string;
  style?: LiveClipStyle;
  motion?: LiveClipMotion;
  /** Optional SFX name chosen from live catalog (built-in + `_素材库/音效/`); omit or "none" for silence */
  sfx?: string;
  /** Layout mode: default "lower_card" (below chest above subtitle), or "pip_full" for major high-value summaries */
  layout?: LiveClipCardLayout;
  pipCorner?: "bottom-right" | "top-right";
  /** Optional ending cue ID (inclusive) so a structured chart, accumulating tags, or steady headline stays cleanly across multiple spoken cues */
  spanEndCue?: number;
  /** Optional per-step reveal cue IDs for multi-cue charts/groups so each step lights up ONLY when spoken (zero early spoilers!) */
  stepCues?: number[];
  /** Number of steps/items currently revealed on this cue (computed for multi-cue progressive charts/groups) */
  revealCount?: number;
  /** True on the cue where a new step unlocks so only that new step animates smoothly */
  stepJustRevealed?: boolean;
  /** True on continuation cues of a spanning element so the element stays rock-steady with zero blink */
  cardContinued?: boolean;
  /** 0-based indices of active items in the persistent left big-picture sidebar */
  railActive?: number[];
  /** Cumulative short badges (e.g. T1/T2/T3/首选) attached to persistent left sidebar items */
  railBadges?: Record<string, string>;
  /** Exact spoken word/phrase inside this cue when the effect should begin appearing */
  trigger?: string;
  /** Second spoken word/phrase for 2-item pair/compare cards when item 2 should appear */
  trigger2?: string;
  delay?: number;
  second?: number;
  ux?: number;
  uy?: number;
  us?: number;
  x?: number;
  y?: number;
  size?: number;
  zoom?: number;
}

export interface LiveClipDisplayPlan {
  coverMain: string;
  coverSub: string;
  sidebar?: LiveClipSidebarRail;
  edits: Record<string, LiveClipCuePatch>;
  source: "ai" | "fallback";
}

export interface LiveClipTopTitleSpec {
  main: string;
  sub: string;
  x: number;
  yMain: number;
  ySub: number;
  sizeMain: number;
  sizeSub: number;
  visible: boolean;
}

export interface LiveClipProjectData {
  version: 2;
  duration: number;
  fps: string;
  blackBandMode: boolean;
  fontFamily: LiveClipFontChoice;
  title: string[];
  topTitle: LiveClipTopTitleSpec;
  sidebar?: LiveClipSidebarRail;
  tierBoard?: ReviewTierBoard;
  customLayers?: ReviewCustomLayer[];
  videoPip?: ReviewVideoPipConfig | null;
  mosaicBoxes?: MosaicBoxFilter[];
  beautyParams?: Partial<TeacherBeautyParams> | null;
  fonts: Record<string, string>;
  logos: Record<string, string>;
  customMotions?: Record<string, { duration: number; from?: Record<string, number>; overshoot?: number; wipeDir?: string }>;
  assetSources: AssetProvenance[];
  sharedDriveWarning?: string;
  revision: number;
  cues: Array<{
    id: number;
    start: number;
    stop: number;
    end: number;
    raw: string;
    upper: string;
    caption: string;
    style: LiveClipStyle;
    motion: LiveClipMotion;
    sfx?: string;
    layout?: LiveClipCardLayout;
    pipCorner?: "bottom-right" | "top-right";
    x: number;
    y: number;
    size: number;
    ux: number;
    uy: number;
    us: number;
    highlight: string;
    tierActive?: number;
    delay: number;
    zoom: number;
    second?: number;
    revealCount?: number;
    stepJustRevealed?: boolean;
    cardContinued?: boolean;
    railActive?: number[];
    railBadges?: Record<string, string>;
  }>;
}

export interface MosaicBoxFilter {
  x: number;
  y: number;
  w: number;
  h: number;
  startSec?: number;
  endSec?: number;
  strength: "fine" | "medium" | "coarse";
  mode: "mosaic" | "blur";
}

const VALID_STYLES = new Set<LiveClipStyle>([
  "plain",
  "major",
  "white",
  "cream",
  "yellow",
  "school",
  "pair",
  "compare",
  "schoolgrid",
  "group",
  "flowchart",
  "bars",
  "specs",
  "summary",
]);

function normSearch(s: string): string {
  return String(s || "").replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, "").toLowerCase();
}

function expandSpokenForms(keyword: string): string[] {
  const clean = String(keyword || "").trim();
  if (!clean) return [];
  const forms = new Set<string>([clean]);
  const full = normalizeUniversityName(clean);
  if (full) forms.add(full);
  for (const [alias, target] of Object.entries(UNIVERSITY_ALIAS_MAP)) {
    if (target === full || alias === clean) {
      forms.add(alias);
      forms.add(target);
    }
  }
  return [...forms];
}

export function computeTriggerDelaySec(
  cue: TimedSubtitleCue,
  triggerText?: string,
): number | undefined {
  const raw = String(triggerText || "").trim();
  if (!raw) return undefined;
  const cueDur = Math.max(0.15, cue.endSec - cue.startSec);
  const maxDelay = Math.max(0, cueDur - 0.30);
  const forms = expandSpokenForms(raw).map(normSearch).filter((f) => f.length >= 1);
  if (forms.length === 0) return undefined;

  if (cue.charTimings && cue.charTimings.length > 0) {
    const joined = cue.charTimings.map((c) => c.ch).join("");
    for (const form of forms) {
      const idx = joined.indexOf(form);
      if (idx >= 0) {
        const onset = cue.charTimings[idx]!.startSec;
        return Number(Math.max(0, Math.min(maxDelay, onset - cue.startSec)).toFixed(3));
      }
      if (form.length >= 3) {
        const p2 = joined.indexOf(form.slice(0, 2));
        if (p2 >= 0) {
          const onset = cue.charTimings[p2]!.startSec;
          return Number(Math.max(0, Math.min(maxDelay, onset - cue.startSec)).toFixed(3));
        }
      }
    }
  }

  const normCue = normSearch(cue.text);
  if (!normCue) return undefined;
  for (const form of forms) {
    const idx = normCue.indexOf(form);
    if (idx >= 0) {
      return Number(Math.max(0, Math.min(maxDelay, (idx / Math.max(1, normCue.length)) * cueDur)).toFixed(3));
    }
    if (form.length >= 3) {
      const p2 = normCue.indexOf(form.slice(0, 2));
      if (p2 >= 0) {
        return Number(Math.max(0, Math.min(maxDelay, (p2 / Math.max(1, normCue.length)) * cueDur)).toFixed(3));
      }
    }
  }
  return undefined;
}

function splitChartItems(style: LiveClipStyle, upper: string): string[] {
  if (!upper) return [];
  if (style === "compare" || style === "group") {
    return upper.split("|").map((s) => s.trim()).filter(Boolean);
  }
  const body = upper.includes("^") ? upper.slice(upper.indexOf("^") + 1) : upper;
  return body.split("|").map((s) => s.trim()).filter(Boolean);
}

function extractStepKeywords(rawItem: string): string[] {
  const clean = rawItem
    .replace(/^[*✦]\s*/, "")
    .replace(/^步骤\s*\d+\s*[:：]?\s*/, "")
    .replace(/^[0-9①②③④⑤.\s]+/, "")
    .replace(/❌|✅/g, "");
  const parts = clean.split(/[:：^/／、，,\s「」《》""''()（）]+/).filter(Boolean);
  const stop = new Set(["误区", "真相", "传统", "现实", "以为", "实际", "核心", "重点", "也要", "会要", "同等"]);
  const out: string[] = [];
  for (const p of parts) {
    const t = p.trim();
    if (t.length >= 2 && !stop.has(t)) out.push(t);
  }
  return out;
}

export function computeProgressiveStepCues(input: {
  style: LiveClipStyle;
  upper: string;
  startCueId: number;
  endCueId: number;
  cues: TimedSubtitleCue[];
  aiStepCues?: unknown;
}): { stepCues: number[]; items: string[] } {
  const { style, upper, startCueId, endCueId, cues, aiStepCues } = input;
  const items = splitChartItems(style, upper);
  const count = items.length;
  if (count <= 1 || endCueId <= startCueId) {
    return { stepCues: items.map(() => startCueId), items };
  }

  const spanCues = cues.filter((c) => c.id >= startCueId && c.id <= endCueId);
  if (spanCues.length <= 1) {
    return { stepCues: items.map(() => startCueId), items };
  }

  // 1. Prefer AI-provided monotonic stepCues when valid
  if (Array.isArray(aiStepCues) && aiStepCues.length >= 2) {
    const parsed = aiStepCues
      .map((v) => Number(v))
      .filter((n) => Number.isFinite(n))
      .map((n) => Math.max(startCueId, Math.min(endCueId, Math.round(n))));
    if (parsed.length >= 2) {
      const result: number[] = [];
      let prev = startCueId;
      for (let i = 0; i < count; i += 1) {
        if (i === 0) {
          result.push(startCueId);
          prev = startCueId;
        } else {
          const raw = parsed[Math.min(i, parsed.length - 1)]!;
          const clamped = Math.max(prev, Math.min(endCueId, raw));
          result.push(clamped);
          prev = clamped;
        }
      }
      // Accept if it actually progresses beyond startCueId
      if (result.some((id) => id > startCueId)) {
        return { stepCues: result, items };
      }
    }
  }

  // 2. Smart automatic keyword-to-cue matching across spanCues (enforcing monotonic non-spoiling order)
  const genericVerbs = /^(?:打开|搜索|查看|点击|下拉|记住|选择|对比|直接|就是|然后|再去|来看|看下|搜一下|看)/;
  const matched: Array<number | null> = items.map(() => null);
  matched[0] = startCueId;
  let searchFromIdx = spanCues.length >= count ? 1 : 0;
  for (let i = 1; i < count; i += 1) {
    const kws = extractStepKeywords(items[i]!);
    const distinctiveTokens: string[] = [];
    for (const kw of kws) {
      const nk = normSearch(kw);
      if (nk.length >= 2) distinctiveTokens.push(nk);
      const stripped = normSearch(kw.replace(genericVerbs, ""));
      if (stripped.length >= 2 && stripped !== nk) distinctiveTokens.push(stripped);
      if (stripped.length >= 4) {
        distinctiveTokens.push(stripped.slice(-2));
        distinctiveTokens.push(stripped.slice(-3));
      }
    }
    const maxEndIdx = Math.max(searchFromIdx, spanCues.length - (count - i));
    let bestIdx = -1;
    let bestScore = 0;
    for (let j = searchFromIdx; j <= maxEndIdx; j += 1) {
      const normText = normSearch(spanCues[j]!.text);
      let score = 0;
      for (const tok of distinctiveTokens) {
        if (normText.includes(tok)) {
          // Longer distinctive noun matches outweigh generic 2-char prefixes
          score += tok.length * tok.length;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = j;
      }
    }
    if (bestIdx >= 0) {
      matched[i] = spanCues[bestIdx]!.id;
      searchFromIdx = Math.min(spanCues.length - 1, bestIdx + 1);
    }
  }

  // Fill any unmatched steps smoothly and monotonically between known anchors (never dumping future steps on cue 0!)
  for (let i = 1; i < count; i += 1) {
    if (matched[i] !== null) continue;
    const prevId = matched[i - 1] ?? startCueId;
    let nextKnownIdx = -1;
    for (let k = i + 1; k < count; k += 1) {
      if (matched[k] !== null) {
        nextKnownIdx = k;
        break;
      }
    }
    const nextId = nextKnownIdx >= 0 ? matched[nextKnownIdx]! : endCueId;
    const prevPos = spanCues.findIndex((c) => c.id === prevId);
    const nextPos = spanCues.findIndex((c) => c.id === nextId);
    const gapSteps = (nextKnownIdx >= 0 ? nextKnownIdx : count) - (i - 1);
    const offsetPos = Math.round(((nextPos - prevPos) * 1) / Math.max(1, gapSteps));
    const chosenPos = Math.max(prevPos, Math.min(nextPos, prevPos + Math.max(1, offsetPos)));
    matched[i] = spanCues[Math.min(spanCues.length - 1, Math.max(0, chosenPos))]!.id;
  }

  return {
    stepCues: matched.map((m) => m ?? startCueId),
    items,
  };
}

export function resolveWordSyncedOffsets(
  cue: TimedSubtitleCue,
  patch: LiveClipCuePatch,
): { delay: number; second?: number } {
  const cueDur = Math.max(0.15, cue.endSec - cue.startSec);
  let delay =
    typeof patch.delay === "number" && Number.isFinite(patch.delay) && patch.delay > 0
      ? Math.min(Math.max(0, cueDur - 0.25), patch.delay)
      : undefined;
  let second =
    typeof patch.second === "number" && Number.isFinite(patch.second) && patch.second > 0
      ? Math.min(Math.max(0, cueDur - 0.2), patch.second)
      : undefined;

  if (!patch.upper) return { delay: delay ?? 0 };

  const cells = patch.upper
    .split("|")
    .map((cell) => cell.split("^")[0]?.split(":")[0]?.trim() || "")
    .filter(Boolean);

  if (delay === undefined) {
    const primaryCandidates = [patch.trigger, cells[0], patch.highlight].filter(
      (x): x is string => Boolean(x?.trim()),
    );
    for (const cand of primaryCandidates) {
      const hit = computeTriggerDelaySec(cue, cand);
      if (hit !== undefined) {
        delay = hit;
        break;
      }
    }
  }

  if (
    second === undefined &&
    (patch.style === "pair" || patch.style === "compare") &&
    cells.length >= 2
  ) {
    const secondCandidates = [patch.trigger2, cells[1]].filter((x): x is string =>
      Boolean(x?.trim()),
    );
    for (const cand of secondCandidates) {
      const hit = computeTriggerDelaySec(cue, cand);
      if (hit !== undefined) {
        second = hit;
        break;
      }
    }
    if (second !== undefined) {
      const d0 = delay ?? 0;
      if (second < d0 + 0.12) {
        second = Number(Math.min(Math.max(d0 + 0.14, cueDur - 0.22), d0 + 0.24).toFixed(3));
      }
    }
  }

  return {
    delay: Number((delay ?? 0).toFixed(3)),
    ...(second !== undefined ? { second: Number(second.toFixed(3)) } : {}),
  };
}

export function detectMentionedUniversities(text: string): string[] {
  if (!text) return [];
  const entries: Array<{ token: string; full: string }> = [];
  for (const full of listKnownCrestNames()) {
    entries.push({ token: full, full });
  }
  for (const [alias, full] of Object.entries(UNIVERSITY_ALIAS_MAP)) {
    entries.push({ token: alias, full });
  }
  // Match longest tokens first and mask matched character spans so "中山大学" NEVER false-matches "山大" (山东大学)!
  entries.sort((a, b) => b.token.length - a.token.length);
  const masked = text.split("");
  const found: Array<{ idx: number; full: string }> = [];
  for (const { token, full } of entries) {
    let pos = 0;
    while (pos < masked.length) {
      const joined = masked.join("");
      const idx = joined.indexOf(token, pos);
      if (idx < 0) break;
      found.push({ idx, full });
      for (let k = idx; k < idx + token.length; k += 1) masked[k] = "\u0000";
      pos = idx + token.length;
    }
  }
  found.sort((a, b) => a.idx - b.idx);
  const hits: string[] = [];
  for (const item of found) {
    if (!hits.includes(item.full)) hits.push(item.full);
  }
  return hits;
}

/**
 * Pure content-driven offline fallback (used ONLY when LLM is unconfigured/offline).
 */
export function buildFallbackLiveClipPlan(input: {
  title: string;
  cues: TimedSubtitleCue[];
  blackBandMode: boolean;
  explicitMain?: string;
  explicitSub?: string;
  companyLogoNames?: string[];
}): LiveClipDisplayPlan {
  const { main, sub } = splitNaturalCoverTitle(input.title, input.explicitMain, input.explicitSub);
  const captionY = input.blackBandMode ? 1475 : 1415;
  const upperY = input.blackBandMode ? 1285 : 1220;
  const cardY = input.blackBandMode ? 1235 : 1170;
  const soloY = input.blackBandMode ? 1375 : 1310;
  const edits: Record<string, LiveClipCuePatch> = {};
  const companyNames = input.companyLogoNames ?? [];

  const conceptTerms = [
    "国际经济与贸易", "国际贸易", "国贸", "保险学", "保险", "精算", "金融学", "金融",
    "用户研究", "字节跳动", "腾讯", "阿里", "华为", "互联网", "大厂", "社会学", "数据分析",
    "计算机", "人工智能", "软件工程", "临床医学", "法学", "心理学", "市场营销", "新闻",
    "保研率", "就业率", "校招官网", "同等重要", "冷门专业", "高分段", "体制内", "选调生",
    "考公考编", "考公", "券商", "投行", "银行", "外企", "央国企", "学科评估",
  ];

  input.cues.forEach((cue) => {
    const key = String(cue.id);
    const patch: LiveClipCuePatch = { y: captionY };
    const text = cue.text;
    const schoolsInCue = detectMentionedUniversities(text).sort(
      (a, b) => text.indexOf(a) - text.indexOf(b),
    );
    const logosInCue = companyNames
      .filter((name) => name && text.includes(name))
      .sort((a, b) => text.indexOf(a) - text.indexOf(b));

    if (schoolsInCue.length >= 2) {
      const pair = schoolsInCue.slice(0, 2);
      patch.upper = `${pair[0]}|${pair[1]}`;
      patch.style = /(?:对比|比较|还是|vs|哪一个|哪个好|区别|差异)/i.test(text) ? "compare" : "schoolgrid";
      patch.motion = "slideLeft";
      patch.sfx = "温暖轻风铃";
      patch.uy = cardY;
      patch.us = 52;
      patch.trigger = pair[0];
      patch.trigger2 = pair[1];
      patch.caption = text;
    } else if (schoolsInCue.length === 1) {
      patch.upper = schoolsInCue[0];
      patch.style = "school";
      patch.motion = "scaleFade";
      patch.sfx = "温暖轻风铃";
      patch.uy = upperY;
      patch.us = 68;
      patch.trigger = schoolsInCue[0];
      patch.caption = text;
    } else if (logosInCue.length >= 2) {
      patch.upper = `${logosInCue[0]}|${logosInCue[1]}`;
      patch.style = "pair";
      patch.motion = "slideRight";
      patch.sfx = "温暖轻风铃";
      patch.uy = upperY;
      patch.us = 64;
      patch.trigger = logosInCue[0];
      patch.trigger2 = logosInCue[1];
      patch.caption = text;
    } else if (logosInCue.length === 1) {
      patch.upper = logosInCue[0];
      patch.style = "school";
      patch.motion = "scaleFade";
      patch.sfx = "温暖轻风铃";
      patch.uy = upperY;
      patch.us = 68;
      patch.trigger = logosInCue[0];
      patch.caption = text;
    } else if (/[？?]$/.test(text) && text.length <= 15) {
      patch.caption = text;
      patch.style = "plain";
      patch.motion = "breathe";
      patch.size = 70;
    } else {
      const matchedConcepts = conceptTerms
        .filter((t) => text.includes(t))
        .sort((a, b) => text.indexOf(a) - text.indexOf(b));
      if (matchedConcepts.length >= 2) {
        patch.upper = matchedConcepts.slice(0, 4).join("|");
        patch.style = matchedConcepts.length === 2 ? "pair" : "group";
        patch.motion = matchedConcepts.length === 2 ? "slideRight" : "wipe";
        patch.sfx = matchedConcepts.length >= 3 ? "细腻纸页翻动" : "";
        patch.uy = matchedConcepts.length === 2 ? upperY : cardY;
        patch.us = matchedConcepts.length === 2 ? 62 : 54;
        patch.trigger = matchedConcepts[0];
        if (matchedConcepts.length === 2) patch.trigger2 = matchedConcepts[1];
        patch.highlight = matchedConcepts[0];
        patch.caption = text;
      } else if (matchedConcepts.length === 1) {
        patch.highlight = matchedConcepts[0];
        patch.upper = matchedConcepts[0];
        patch.style = "major";
        patch.motion = "pop";
        patch.sfx = ""; // Restraint: ordinary single word pill stays silent!
        patch.uy = upperY;
        patch.us = 72;
        patch.trigger = matchedConcepts[0];
        patch.caption = text;
      }
    }

    const synced = resolveWordSyncedOffsets(cue, patch);
    patch.delay = synced.delay;
    if (synced.second !== undefined) patch.second = synced.second;
    edits[key] = patch;
  });

  return { coverMain: main, coverSub: sub, edits, source: "fallback" };
}

/**
 * Real AI Visual Summary & Motion Director:
 * - ZERO hardcoded counts/quotas (0 charts if not suited; as many as genuinely valuable if content is rich/long!)
 * - Feeds live dynamic catalogs from built-in + shared drive (`_素材库/动效/`, `_素材库/音效/`, `_素材库/企业Logo/`, 147 crests)
 * - Supports multi-cue structured charts (`flowchart`, `bars`, `compare`, `specs`, `summary`) AND high-value `pip_full` fullscreen summary mode!
 */
/** Limit edits to local ASR errors. Preserve numbers, polarity and speaker cadence. */
export function acceptCaptionCorrection(source: string, proposed: unknown, context = source): string {
  if (typeof proposed !== "string") return source;
  const text = proposed.trim();
  if (!text || source === text || Math.abs(text.length - source.length) > 3 ||
      /[\n\r#^|【】]|^(标题|总结|结论|重点|建议)[：:]/.test(text)) return source;
  if (source.includes("双飞") && text.includes("双非") &&
      (/机票|旅游|往返|航班/.test(source) || !/升学|学校|大学|专业|学历|院校|考研|报考|高校|本科|985|211|录取|研究生|双非/.test(context))) return source;
  if (source.includes("沟通点") && text.includes("沟痛点")) return source;
  if (listKnownCrestNames().some(name => source.includes(name) && !text.includes(name))) return source;
  const anchors = (s: string) => s.match(/\d+(?:[.-]\d+)*%?|[不无没别非未莫否]|不能|必须|一定|可能|千万|最好/g)?.join("|") ?? "";
  if (anchors(source.replace(/双飞/g, "双非")) !== anchors(text.replace(/双飞/g, "双非"))) return source;
  // Count substitutions, insertions and deletions, including equal-length rewrites.
  const row = Array.from({length: source.length + 1}, (_, i) => i);
  for (const ch of text) {
    let diagonal = row[0]++;
    for (let j = 1; j <= source.length; j++) {
      const old = row[j]!;
      row[j] = Math.min(old + 1, row[j - 1]! + 1, diagonal + Number(ch !== source[j - 1]));
      diagonal = old;
    }
  }
  return row[source.length]! <= Math.min(3, Math.max(1, Math.floor(source.length / 3))) ? text : source;
}

export async function planLiveClipDisplayJson(input: {
  title: string;
  teacher: string;
  cues: TimedSubtitleCue[];
  blackBandMode: boolean;
  explicitMain?: string;
  explicitSub?: string;
  shareRootPath?: string;
  llm?: VisualPlannerLlmConfig;
}): Promise<LiveClipDisplayPlan> {
  const assetsDir = resolveLiveClipAssetsDir();
  const whitelist = scanSharedAssetWhitelist({
    shareRootPath: input.shareRootPath,
    assetsDir,
  });
  const companyLogoNames = whitelist.companyLogos.map((c) => c.name);
  const fallback = buildFallbackLiveClipPlan({ ...input, companyLogoNames });

  const { llm, cues, title, teacher, blackBandMode } = input;
  if (!llm?.apiKey || !llm?.baseUrl || !llm?.model || cues.length === 0) {
    return fallback;
  }

  const captionY = blackBandMode ? 1475 : 1415;
  const upperY = blackBandMode ? 1285 : 1220;
  const cardY = blackBandMode ? 1215 : 1150;
  const soloY = blackBandMode ? 1375 : 1310;

  const fullText = `${title} ${cues.map((c) => c.text).join(" ")}`;
  const detectedSchools = detectMentionedUniversities(fullText);

  const validMotionIds = new Set(whitelist.motions.map((m) => m.id));
  for (const motion of ["still", "stagger", "underline", "breathe"]) validMotionIds.add(motion);
  const validSfxIds = new Set(whitelist.sfxList.map((s) => s.id));

  const motionMenu = whitelist.motions
    .map((m) => `  - "${m.id}"（${m.label}）：${m.usage}`)
    .join("\n");
  const sfxMenu = whitelist.sfxList
    .map((s) => `  - "${s.id}"：${s.usage}`)
    .join("\n");

  const assetLines: string[] = [];
  if (detectedSchools.length > 0) {
    assetLines.push(`- 真实高校校徽（共 147 枚，本片命中）：${detectedSchools.join("、")}`);
  }
  if (companyLogoNames.length > 0) {
    assetLines.push(`- 共享盘真实企业 Logo 白名单（仅限以下真实文件名）：${companyLogoNames.join("、")}`);
  }
  const assetBlock = assetLines.length > 0 ? `\n【真实视觉图标白名单】\n${assetLines.join("\n")}` : "";

  const cueLines = cues
    .map((c) => `${c.id} [${c.startSec.toFixed(2)}s-${c.endSec.toFixed(2)}s] ${c.text}`)
    .join("\n");

  const totalDurSec = Math.round(cues[cues.length - 1]?.endSec ?? 60);

  const systemPrompt = `你是顶级教育/升学口播短视频的「视觉总导演」（对标头部丝滑口播《锐哥说升学》与《曾老师》的极简克制高级审美）。
核心铁律：**大局观 ＋ 无大黑框 ＋ 稳停不闪 ＋ 克制留白**！

必须严格遵守以下 5 条原则：
1. 【先定「大局观」，再选视觉形态——严禁每段糊满屏大黑框写小作文！】
   - **类型 A · 多校/多选项对比片**（当整片围绕 ≥3 所学校或 ≥3 个方案做横向对比/排序时，如《法学五校排序》《五选一》）：
     * 在顶层输出 \`sidebar: { "startCueId": 首次点名条号, "items": [{ "code": "1", "name": "中国政法" }, ...] }\`（最多 6 项，每项名称 2–6 字极简短名）。
     * 该左侧窄条一旦出现会**常驻到片尾绝不消失、绝不闪烁**！你在对应句子的 \`edits\` 里只需更新 \`railActive: [0]\`（0 起始下标，可同时亮 2 项如 \`[1, 2]\`）和 \`railBadges: { "0": "T1" }\`（讲出梯队/结论时才挂 2–4 字短标，如 \`T1\`/\`T2\`/\`T3\`/\`首选\`，挂上后自动保持到片尾）。
     * 下方胸口区**绝不糊大黑框重复写小作文**！只配极轻盈的无框校徽（\`school\`）、无框双校对比（\`compare\`/\`pair\`）、逐词奶油金小块（\`group\`）或白底短数据标（\`white\`）。
   - **类型 B · 单主题/单校深度解析片**（如《深圳大学性价比为何降低》《社会学就业的最好出路》）：
     * **不要输出 \`sidebar\`**！
     * **严禁把每段话改写成大黑框表格/红黑误区框糊在胸口！** 画面要像曾老师口播一样清透高级。
2. 【只用「无框轻浮动元素」＋ 稳停跨句不闪烁（绝不每句都在闪！）】
   - \`school\`（**无框圆形高清校徽 ＋ 浅金校名 ＋ 可选白底数据标**）：\`"北京科技大学^620分|保研率 40%"\` 或 \`"中国政法大学^法学第一梯队"\` 或纯校名 \`"吉林大学"\`（跨 2–3 句讲同一所学校时用 \`spanEndCue\` 稳稳停住不闪烁！）
   - \`compare\` / \`pair\` / \`schoolgrid\`（**无框双校/多校高清校徽直接并列**）：\`"中山大学^地理位置更优|吉林大学^法律圈认可度高"\`（有校徽直接无框展示，清透高级；纯并列不加 VS 用 \`pair\` 或 \`schoolgrid\`）
   - \`group\`（**曾老师同款：无框奶油浅金逐词横向累加小块**）：\`"腾讯|华为|比亚迪"\` 或 \`"新闻|市场营销|心理学|*社会学|*数据分析"\`（最核心 1–2 个主角词前加 \`*\` 用纯白高反差突出！跨句时务必配 \`spanEndCue\` + \`stepCues\`，老师说到哪词才累加出哪块，零大黑框！）
   - \`white\`（**纯白底黑字极简数据/检索标**）：\`"7%"\`、\`"8-9%"\`、\`"搜索：用户研究"\`
   - \`plain\`（**无框浅金主观点大字，支持 \`spanEndCue\` 稳停 3–7 秒不动！**）：如讲同一主语跨 3–4 句时（如 \`"深大的研究生"\` → \`"深大的本科生"\`、\`"高分段首选 · 互联网"\`），用 \`plain\` + \`spanEndCue\` 稳稳停留不乱闪！
   - \`specs\` / \`flowchart\` / \`bars\`：**极克制使用**，仅当确实有 3–4 步必须带说明的实操流程或数值柱图时才用（最多 1 张，务必带 \`spanEndCue\` + \`stepCues\` 逐句点亮，绝不连续堆砌多张卡片！）。
   - \`summary\`（\`layout: "pip_full"\`）：**仅当本片时长 ≥ 85 秒（本片当前 ${totalDurSec} 秒）且结尾确有 3–5 条高收藏价值大总结时**，才按需在结尾用 1 次清透全屏总结＋右下角圆角画中画；短片（< 80 秒）一般直接用无框浅金大字收尾，不要硬切全屏打断节奏！
3. 【40%～50% 过渡/解释句保持「纯字幕留白呼吸」】
   - 千万不要为了显得丰富而每句都挂 \`upper\`！纯分析、过渡、铺垫、情绪句直接**不设 \`upper\`**（只留底部干净白字幕，可酌情标 \`highlight\` 2–5 字暖金高亮词），让老师手势与表情自然带节奏。
4. 【绝不提前剧透，严格词级卡点】
   - 配了 \`upper\` 的句子必须填 \`trigger\`（本句原话里老师刚说到该对象的 2–6 字原词），双项 \`pair\`/\`compare\` 填 \`trigger2\`，跨句累加 \`group\`/\`specs\`/\`flowchart\` 填 \`stepCues\`，引擎精确卡在开口毫秒弹出。
   - 100% 忠于老师原话，严禁编造原话里没有的校名、数字、岗位或结论！
5. 【动效轻盈、音效极度克制】
   - 可用动效目录（偏爱 \`scaleFade\` / \`fade\` / \`pop\` / \`slideRight\` 等轻盈动效，减少夸张砸屏）：
${motionMenu}
   - 可用质感音效目录（**全片极度克制：只在重要校徽亮牌、多词累加首块或关键转折点轻点 1 次，绝大多数普通词卡和延续句一律填 \`sfx: ""\` 保持静音！**）：
${sfxMenu}${assetBlock}

逐句按上下文审校口播，edits 必须覆盖每条原始编号，每条都输出 caption，包含纯字幕和跨句延续句。只修同音误识和专有名词，如升学语境双飞→双非、通点→痛点、中国法政法→中国政法，旅游双飞不要改。保留语气、口头词、数字、否定和原句顺序，禁止标题、总结、润色、增删观点或跨句搬字，每句字数差绝对值最多 3，不确定照抄。upper 可省略。
轻动效可用 stagger（双行错拍）、underline（金线）、breathe（轻推），均为无框文字。
只返回合法 JSON，不要 markdown 代码块，格式：
{
  "coverMain": "4-7字主标题",
  "coverSub": "4-7字副标题",
  "sidebar": { "startCueId": 3, "items": [{ "code": "1", "name": "中国政法" }] },
  "edits": {
    "11": { "caption": "那中国政法大学呢", "railActive": [0], "railBadges": { "0": "T1" }, "upper": "中国政法大学^法学第一梯队", "style": "school", "motion": "scaleFade", "sfx": "温暖轻风铃", "spanEndCue": 12, "trigger": "中国政法", "highlight": "中国政法" }
  }
}
（注：非多校/多方案对比片请省略 \`sidebar\` 字段。）`;

  const userPrompt = `老师：${teacher || "老师"}
标题：${title}
片长：约 ${totalDurSec} 秒 ｜ 字幕条数：${cues.length}
带时间码字幕：
${cueLines}`;

  try {
    const endpoint = `${llm.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    let resp: Response | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        resp = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${llm.apiKey}`,
          },
          body: JSON.stringify({
            model: llm.model,
            temperature: 0.25,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
          }),
          // Long 90s-180s clips with reasoning models need up to 150s
          signal: AbortSignal.timeout(150_000),
        });
        if (resp.ok || (resp.status >= 400 && resp.status < 500 && resp.status !== 429)) break;
      } catch (err) {
        if (attempt === 1) throw err;
      }
    }
    if (!resp || !resp.ok) return fallback;
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = data.choices?.[0]?.message?.content?.trim() ?? "";
    const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return fallback;
    const parsed = JSON.parse(jsonMatch[0]) as {
      coverMain?: string;
      coverSub?: string;
      sidebar?: {
        title?: string;
        startCueId?: number;
        items?: Array<{ code?: string; name?: string; sub?: string }>;
      };
      edits?: Record<string, Record<string, unknown>>;
    };

    // Sanitize optional persistent left big-picture sidebar (ONLY when >=2 clean items)
    let sidebar: LiveClipSidebarRail | undefined;
    if (parsed.sidebar && Array.isArray(parsed.sidebar.items)) {
      const cleanItems = parsed.sidebar.items
        .map((it, idx) => ({
          code: String(it?.code || idx + 1).trim().slice(0, 3),
          name: String(it?.name || "").trim().slice(0, 8),
          ...(it?.sub && String(it.sub).trim() ? { sub: String(it.sub).trim().slice(0, 8) } : {}),
        }))
        .filter((it) => it.name.length >= 2)
        .slice(0, 6);
      if (cleanItems.length >= 2) {
        const minCueId = cues[0]!.id;
        const maxCueId = cues[cues.length - 1]!.id;
        const rawStart = Number(parsed.sidebar.startCueId);
        sidebar = {
          ...(parsed.sidebar.title && String(parsed.sidebar.title).trim()
            ? { title: String(parsed.sidebar.title).trim().slice(0, 10) }
            : {}),
          startCueId: Number.isFinite(rawStart)
            ? Math.max(minCueId, Math.min(maxCueId, Math.round(rawStart)))
            : minCueId,
          items: cleanItems,
        };
      }
    }

    const cueById = new Map(cues.map((c) => [String(c.id), c]));
    const sanitizedEdits: Record<string, LiveClipCuePatch> = {};
    for (const c of cues) {
      sanitizedEdits[String(c.id)] = { y: captionY };
    }

    const rawEdits = parsed.edits && typeof parsed.edits === "object" ? parsed.edits : {};
    const orderedIds = Object.keys(rawEdits).sort((a, b) => Number(a) - Number(b));

    for (const idStr of orderedIds) {
      const rawPatch = rawEdits[idStr];
      const cue = cueById.get(idStr);
      if (!cue || !rawPatch || typeof rawPatch !== "object") continue;

      const patch: LiveClipCuePatch = { ...(sanitizedEdits[idStr] || {}), y: captionY };

      // Capture persistent sidebar active indices & cumulative tier badges
      if (sidebar) {
        if (Array.isArray(rawPatch.railActive)) {
          patch.railActive = rawPatch.railActive
            .map((v) => Number(v))
            .filter((n) => Number.isInteger(n) && n >= 0 && n < sidebar!.items.length);
        }
        if (rawPatch.railBadges && typeof rawPatch.railBadges === "object") {
          const cleanBadges: Record<string, string> = {};
          for (const [bk, bv] of Object.entries(rawPatch.railBadges as Record<string, unknown>)) {
            const idxNum = Number(bk);
            const valStr = String(bv || "").trim().slice(0, 5);
            if (Number.isInteger(idxNum) && idxNum >= 0 && idxNum < sidebar.items.length && valStr) {
              cleanBadges[String(idxNum)] = valStr;
            }
          }
          if (Object.keys(cleanBadges).length > 0) patch.railBadges = cleanBadges;
        }
      }

      const upper = typeof rawPatch.upper === "string" ? rawPatch.upper.trim() : "";
      const caption = acceptCaptionCorrection(cue.text, rawPatch.caption, fullText);
      patch.caption = caption;
      const style = VALID_STYLES.has(rawPatch.style as LiveClipStyle)
        ? (rawPatch.style as LiveClipStyle)
        : "plain";
      const rawMotion = typeof rawPatch.motion === "string" ? rawPatch.motion.trim() : "fade";
      const motion = validMotionIds.has(rawMotion) ? rawMotion : "fade";
      const rawSfx = typeof rawPatch.sfx === "string" ? rawPatch.sfx.trim() : "";
      const sfx = rawSfx && rawSfx !== "none" && validSfxIds.has(rawSfx) ? rawSfx : "";
      const layout: LiveClipCardLayout =
        rawPatch.layout === "pip_full" ? "pip_full" : "lower_card";
      const pipCorner =
        rawPatch.pipCorner === "top-right" ? "top-right" : "bottom-right";

      if (["stagger", "underline", "breathe"].includes(motion)) patch.motion = motion;
      if (upper) {
        let validStyle = style;
        let cleanUpper = upper;
        if (validStyle === "school") {
          // Preserve optional "^dataTag1|dataTag2" while normalizing the university name!
          if (upper.includes("^")) {
            const caretIdx = upper.indexOf("^");
            const schoolPart = normalizeUniversityName(upper.slice(0, caretIdx).trim());
            const tagPart = upper.slice(caretIdx + 1).trim();
            cleanUpper = tagPart ? `${schoolPart}^${tagPart}` : schoolPart;
          } else {
            cleanUpper = normalizeUniversityName(upper);
          }
        } else if (validStyle === "compare") {
          const cells = upper.split("|").map((cell) => {
            const pieces = cell.split("^").map((p) => p.trim());
            if (pieces[0]) pieces[0] = normalizeUniversityName(pieces[0]);
            return pieces.join("^");
          });
          if (cells.length !== 2) {
            validStyle = cells.length > 2 ? "group" : "major";
          }
          cleanUpper = cells.slice(0, 2).join("|");
        } else if (validStyle === "schoolgrid") {
          cleanUpper = upper
            .split("|")
            .map((cell) => {
              const pieces = cell.split("^").map((p) => p.trim());
              if (pieces[0]) pieces[0] = normalizeUniversityName(pieces[0]);
              return pieces.join("^");
            })
            .filter(Boolean)
            .slice(0, 4)
            .join("|");
        } else if (validStyle === "pair" || validStyle === "group") {
          const parts = upper.split("|").map((s) => s.trim()).filter(Boolean);
          if (validStyle === "pair" && parts.length !== 2) {
            validStyle = parts.length > 2 ? "group" : "major";
          }
          cleanUpper = parts.slice(0, 6).join("|");
        } else if (
          validStyle === "plain" ||
          validStyle === "major" ||
          validStyle === "white" ||
          validStyle === "cream" ||
          validStyle === "yellow"
        ) {
          cleanUpper = upper.replace(/\s*\^\s*/g, " · ");
        }

        const isRichChart =
          validStyle === "compare" ||
          validStyle === "flowchart" ||
          validStyle === "bars" ||
          validStyle === "specs" ||
          validStyle === "summary";
        const isProgressiveGroup = isRichChart || validStyle === "group";
        const canSpan =
          isProgressiveGroup ||
          validStyle === "plain" ||
          validStyle === "school" ||
          validStyle === "white" ||
          validStyle === "major" ||
          validStyle === "pair";

        patch.upper = cleanUpper;
        patch.style = validStyle;
        patch.motion = motion;
        patch.sfx = sfx;
        patch.layout = isRichChart ? layout : "lower_card";
        if (patch.layout === "pip_full") patch.pipCorner = pipCorner;
        patch.caption = caption;

        if (typeof rawPatch.trigger === "string" && rawPatch.trigger.trim()) {
          patch.trigger = rawPatch.trigger.trim();
        }
        if (typeof rawPatch.trigger2 === "string" && rawPatch.trigger2.trim()) {
          patch.trigger2 = rawPatch.trigger2.trim();
        }
        const uyNum = Number(rawPatch.uy);
        patch.uy =
          Number.isFinite(uyNum) && uyNum >= 460 && uyNum <= 1450
            ? Math.round(uyNum)
            : !caption
              ? soloY
              : isRichChart || validStyle === "schoolgrid"
                ? cardY
                : upperY;
        const usNum = Number(rawPatch.us);
        patch.us =
          Number.isFinite(usNum) && usNum >= 40 && usNum <= 100
            ? Math.round(usNum)
            : !caption
              ? 78
              : isRichChart
                ? 48
                : validStyle === "schoolgrid" || validStyle === "group"
                  ? 54
                  : 68;

        // Propagate multi-cue span cleanly:
        // - Progressive styles (`group`, `compare`, `flowchart`, `bars`, `specs`, `summary`): step-by-step zero-spoiler reveal!
        // - Steady-hold styles (`plain`, `school`, `white`, `major`, `pair`): rock-steady hold with ZERO blink!
        const spanEndNum = Number(rawPatch.spanEndCue);
        if (canSpan && Number.isFinite(spanEndNum) && spanEndNum > cue.id) {
          const maxSpan = Math.min(cues[cues.length - 1]!.id, Math.round(spanEndNum));
          if (isProgressiveGroup) {
            const { stepCues, items: chartItems } = computeProgressiveStepCues({
              style: validStyle,
              upper: cleanUpper,
              startCueId: cue.id,
              endCueId: maxSpan,
              cues,
              aiStepCues: rawPatch.stepCues,
            });
            const firstReveal = Math.max(1, stepCues.filter((sc) => sc <= cue.id).length);
            patch.revealCount = firstReveal;
            patch.stepJustRevealed = false;
            patch.cardContinued = false;

            let prevReveal = firstReveal;
            for (let nextId = cue.id + 1; nextId <= maxSpan; nextId += 1) {
              const nextKey = String(nextId);
              const nextCue = cueById.get(nextKey);
              if (!nextCue) continue;
              const curReveal = Math.max(1, stepCues.filter((sc) => sc <= nextId).length);
              const unlockedNewStep = curReveal > prevReveal;
              let stepDelay = 0;
              if (unlockedNewStep) {
                const newlyUnlockedItem = chartItems[curReveal - 1] || "";
                const kws = extractStepKeywords(newlyUnlockedItem);
                for (const kw of kws) {
                  const hit = computeTriggerDelaySec(nextCue, kw);
                  if (hit !== undefined) {
                    stepDelay = hit;
                    break;
                  }
                }
              }
              sanitizedEdits[nextKey] = {
                ...(sanitizedEdits[nextKey] || {}),
                y: captionY,
                upper: cleanUpper,
                style: validStyle,
                motion: "still",
                sfx: "",
                layout: patch.layout,
                ...(patch.pipCorner ? { pipCorner: patch.pipCorner } : {}),
                uy: patch.uy,
                us: patch.us,
                delay: stepDelay,
                revealCount: curReveal,
                stepJustRevealed: unlockedNewStep,
                cardContinued: true,
                caption: nextCue.text,
              };
              prevReveal = curReveal;
            }
          } else {
            // Steady-hold across multiple cues (e.g. "深大的研究生" held cleanly for 5 seconds!)
            patch.cardContinued = false;
            for (let nextId = cue.id + 1; nextId <= maxSpan; nextId += 1) {
              const nextKey = String(nextId);
              const nextCue = cueById.get(nextKey);
              if (!nextCue) continue;
              sanitizedEdits[nextKey] = {
                ...(sanitizedEdits[nextKey] || {}),
                y: captionY,
                upper: cleanUpper,
                style: validStyle,
                motion: "still",
                sfx: "",
                layout: "lower_card",
                uy: patch.uy,
                us: patch.us,
                delay: 0,
                cardContinued: true,
                caption: nextCue.text,
              };
            }
          }
        }
      }

      const effectiveCaption = patch.caption !== undefined ? patch.caption : cue.text;
      if (!patch.upper && !effectiveCaption) patch.caption = cue.text;

      const hl = typeof rawPatch.highlight === "string" ? rawPatch.highlight.trim() : "";
      if (hl && effectiveCaption.includes(hl)) patch.highlight = hl;

      const zoomNum = Number(rawPatch.zoom);
      if (Number.isFinite(zoomNum) && zoomNum > 1.0 && zoomNum <= 1.12) {
        patch.zoom = Number(zoomNum.toFixed(2));
      }

      const synced = resolveWordSyncedOffsets(cue, patch);
      patch.delay = synced.delay;
      if (synced.second !== undefined) patch.second = synced.second;

      sanitizedEdits[idStr] = patch;
    }

    // Carry forward persistent sidebar active state & cumulative badges across cues (ZERO flicker back to empty!)
    if (sidebar) {
      let runningActive: number[] = [];
      let runningBadges: Record<string, string> = {};
      for (const c of cues) {
        const key = String(c.id);
        const ed = sanitizedEdits[key] || { y: captionY };
        if (c.id < sidebar.startCueId) {
          sanitizedEdits[key] = ed;
          continue;
        }
        if (ed.railActive !== undefined) {
          runningActive = ed.railActive;
        } else if (runningActive.length > 0) {
          ed.railActive = [...runningActive];
        }
        if (ed.railBadges && Object.keys(ed.railBadges).length > 0) {
          runningBadges = { ...runningBadges, ...ed.railBadges };
        }
        if (Object.keys(runningBadges).length > 0) {
          ed.railBadges = { ...runningBadges };
        }
        sanitizedEdits[key] = ed;
      }
    }

    return {
      coverMain:
        input.explicitMain?.trim() ||
        String(parsed.coverMain || fallback.coverMain).trim().slice(0, 11),
      coverSub:
        input.explicitSub?.trim() ||
        String(parsed.coverSub || fallback.coverSub).trim().slice(0, 11),
      ...(sidebar ? { sidebar } : {}),
      edits: sanitizedEdits,
      source: "ai",
    };
  } catch {
    return fallback;
  }
}

export function defaultTopTitleSpec(main: string, sub: string, blackBandMode: boolean): LiveClipTopTitleSpec {
  const m = String(main || "").trim();
  const s = String(sub || "").trim();
  return {
    main: m,
    sub: s,
    x: 540,
    yMain: s ? 198 : 245,
    ySub: 306,
    // Fixed unified account standard font sizes (manual slider in Review Studio still preserved!)
    sizeMain: 84,
    sizeSub: 64,
    visible: blackBandMode && Boolean(m),
  };
}

function loadFontsLogosAndMotionsForProject(input: {
  projDir: string;
  assetsDir: string;
  shareRootPath?: string;
  cues: LiveClipProjectData["cues"];
}): {
  fonts: Record<string, string>;
  logos: Record<string, string>;
  customMotions: LiveClipProjectData["customMotions"];
  assetSources: AssetProvenance[];
} {
  const { projDir, assetsDir, shareRootPath, cues } = input;
  const assetSources: AssetProvenance[] = [];
  const seenAssetKeys = new Set<string>();
  const trackAsset = (a: AssetProvenance) => {
    const k = `${a.kind}:${a.name}:${a.filePath}`;
    if (seenAssetKeys.has(k)) return;
    seenAssetKeys.add(k);
    assetSources.push(a);
  };

  const fonts: Record<string, string> = {};
  const fontSpecs: Array<[string, string, string, string]> = [
    ["caption", "AlibabaPuHuiTi-3-105-Heavy.ttf", "阿里巴巴普惠体 3.0 Heavy", "caption.ttf"],
    ["puhuiti", "AlibabaPuHuiTi-3-85-Bold.ttf", "阿里巴巴普惠体 3.0 Bold", "caption.ttf"],
    ["upper", "AlimamaShuHeiTi-Bold.ttf", "阿里妈妈数黑体 Bold", "upper.ttf"],
    ["douyin", "DouyinSansBold.ttf", "抖音美好体 Bold", "DouyinSansBold.ttf"],
    ["school", "school.ttf", "院校标题体", "school.ttf"],
  ];
  for (const [key, filename, label, fallbackFileName] of fontSpecs) {
    const resolved = resolveFontAsset(filename, label, {
      shareRootPath,
      assetsDir,
      fallbackFileName,
    });
    if (resolved) {
      const localName = `${key}.ttf`;
      fs.copyFileSync(resolved.filePath, path.join(projDir, localName));
      fonts[key] = localName;
      trackAsset(resolved);
    }
  }

  const logos: Record<string, string> = {};
  const ensureVisualLogo = (rawName: string): void => {
    const trimmed = String(rawName || "").trim();
    if (!trimmed) return;
    const norm = normalizeUniversityName(trimmed);
    if (logos[trimmed] || logos[norm]) return;

    const resolved =
      resolveCompanyLogoAsset(trimmed, { shareRootPath }) ||
      resolveUniversityCrestAsset(norm, { shareRootPath, assetsDir });
    if (resolved) {
      const ext = path.extname(resolved.filePath) || ".png";
      const local = `logo${Object.keys(logos).length}${ext}`;
      fs.copyFileSync(resolved.filePath, path.join(projDir, local));
      logos[trimmed] = local;
      if (norm !== trimmed) logos[norm] = local;
      trackAsset(resolved);
    }
  };

  for (const c of cues) {
    if (!c.upper) continue;
    if (
      c.style === "school" ||
      c.style === "compare" ||
      c.style === "schoolgrid" ||
      c.style === "pair" ||
      c.style === "group"
    ) {
      for (const cell of c.upper.split("|")) {
        const name = cell.split("^")[0]?.trim();
        if (name) ensureVisualLogo(name);
      }
    }
  }

  // Inject any custom motion JSON presets loaded from `_素材库/动效/` or built-in `motions/`
  const allMotions: MotionPresetSpec[] = listAvailableMotions({ shareRootPath, assetsDir });
  const customMotions: NonNullable<LiveClipProjectData["customMotions"]> = {};
  const usedMotions = new Set(cues.map((c) => c.motion).filter(Boolean));
  for (const m of allMotions) {
    if (m.customSpec) {
      customMotions[m.id] = {
        duration: m.duration,
        ...(m.customSpec.from ? { from: m.customSpec.from as Record<string, number> } : {}),
        ...(m.customSpec.overshoot ? { overshoot: m.customSpec.overshoot } : {}),
        ...(m.customSpec.wipeDir ? { wipeDir: m.customSpec.wipeDir } : {}),
      };
      if (usedMotions.has(m.id) && m.filePath) {
        trackAsset({
          kind: "sfx",
          name: `动效·${m.label}`,
          filePath: m.filePath,
          source: m.source,
          sourceLabel: m.sourceLabel,
        });
      }
    }
  }

  return { fonts, logos, customMotions, assetSources };
}

export function buildLiveClipProjectDirect(input: {
  projDir: string;
  assetsDir: string;
  videoPath: string;
  srtPath: string;
  cues: TimedSubtitleCue[];
  totalDurationSec: number;
  fps: string;
  plan: LiveClipDisplayPlan;
  blackBandMode: boolean;
  shareRootPath?: string;
  fontFamily?: LiveClipFontChoice;
}): LiveClipProjectData {
  const {
    projDir,
    assetsDir,
    videoPath,
    srtPath,
    cues,
    totalDurationSec,
    fps,
    plan,
    blackBandMode,
    shareRootPath,
    fontFamily = "puhuiti",
  } = input;

  fs.mkdirSync(projDir, { recursive: true });
  fs.copyFileSync(videoPath, path.join(projDir, "video.mp4"));
  fs.copyFileSync(srtPath, path.join(projDir, "source.srt"));

  const defaultCaptionY = blackBandMode ? 1475 : 1415;
  const defaultUpperY = blackBandMode ? 1285 : 1220;

  const builtCues: LiveClipProjectData["cues"] = cues.map((c, idx) => {
    const end =
      idx === cues.length - 1
        ? totalDurationSec
        : Math.min(cues[idx + 1]!.startSec, c.endSec + 0.12);
    const patch = plan.edits[String(c.id)] ?? {};
    const synced = resolveWordSyncedOffsets(c, patch);

    const base: LiveClipProjectData["cues"][number] = {
      id: c.id,
      start: c.startSec,
      stop: c.endSec,
      end: Math.max(c.endSec, end),
      raw: c.text,
      upper: patch.upper ?? "",
      caption: patch.caption !== undefined ? patch.caption : c.text,
      style: patch.style ?? "plain",
      motion: patch.motion ?? "still",
      ...(patch.sfx ? { sfx: patch.sfx } : {}),
      ...(patch.layout ? { layout: patch.layout } : {}),
      ...(patch.pipCorner ? { pipCorner: patch.pipCorner } : {}),
      x: patch.x ?? 540,
      y: patch.y ?? defaultCaptionY,
      size: patch.size ?? 62,
      ux: patch.ux ?? 540,
      uy: patch.uy ?? defaultUpperY,
      us: patch.us ?? 70,
      highlight: patch.highlight ?? "",
      delay: synced.delay,
      zoom: patch.zoom ?? 1,
      ...(synced.second !== undefined ? { second: synced.second } : {}),
      ...(patch.revealCount !== undefined ? { revealCount: patch.revealCount } : {}),
      ...(patch.stepJustRevealed ? { stepJustRevealed: true } : {}),
      ...(patch.cardContinued ? { cardContinued: true } : {}),
      ...(patch.railActive && patch.railActive.length > 0 ? { railActive: patch.railActive } : {}),
      ...(patch.railBadges && Object.keys(patch.railBadges).length > 0 ? { railBadges: patch.railBadges } : {}),
    };

    if (base.highlight && !base.caption.includes(base.highlight)) base.highlight = "";
    if (!base.upper && !base.caption) base.caption = c.text;
    return base;
  });

  const { fonts, logos, customMotions, assetSources } = loadFontsLogosAndMotionsForProject({
    projDir,
    assetsDir,
    shareRootPath,
    cues: builtCues,
  });

  const shareWarning =
    shareRootPath && !fs.existsSync(shareRootPath)
      ? `共享盘素材库（${path.join(shareRootPath, "_素材库")}）当前未连通，本次出片仅使用工作台内置素材`
      : undefined;

  const projectData: LiveClipProjectData = {
    version: 2,
    duration: totalDurationSec,
    fps,
    blackBandMode,
    fontFamily,
    title: [],
    topTitle: defaultTopTitleSpec(plan.coverMain, plan.coverSub, blackBandMode),
    ...(plan.sidebar ? { sidebar: plan.sidebar } : {}),
    fonts,
    logos,
    customMotions,
    assetSources,
    sharedDriveWarning: shareWarning,
    revision: 1,
    cues: builtCues,
  };
  fs.writeFileSync(path.join(projDir, "project.json"), JSON.stringify(projectData, null, 2), "utf8");
  return projectData;
}

export function pickHardwareVideoEncoderArgs(): string[] {
  if (process.platform === "darwin") {
    return ["-c:v", "h264_videotoolbox", "-b:v", "10M"];
  }
  return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"];
}

/**
 * Resolve dynamic SFX events from built-in + shared drive `_素材库/音效/`.
 * Restrained by design: only fires when a cue explicitly picks a real SFX (or is a major chart/crest/summary entrance),
 * with a clean 0.8s anti-collision guard!
 */
function planDynamicSfxEvents(
  cues: LiveClipProjectData["cues"],
  assetsDir: string,
  shareRootPath?: string,
): { events: Array<{ timeSec: number; wavPath: string; gainDb: number }>; usedAssets: AssetProvenance[] } {
  const sfxCatalog: SfxAssetItem[] = listAvailableSfx({ shareRootPath, assetsDir });
  if (sfxCatalog.length === 0) return { events: [], usedAssets: [] };
  const byId = new Map(sfxCatalog.map((s) => [s.id, s]));

  const pickByKeyword = (re: RegExp): SfxAssetItem | undefined =>
    sfxCatalog.find((s) => re.test(s.id));

  const events: Array<{ timeSec: number; wavPath: string; gainDb: number }> = [];
  const usedAssets: AssetProvenance[] = [];
  const seen = new Set<string>();
  let lastTime = -10;

  for (const c of cues) {
    if (!c.upper || c.motion === "still") continue;
    const t = Math.max(0.05, c.start + (c.delay || 0));
    if (t - lastTime < 0.8) continue;

    let chosen: SfxAssetItem | undefined;
    if (c.sfx && c.sfx !== "none") {
      chosen = byId.get(c.sfx);
    } else if (c.sfx === undefined) {
      // Only auto-pick for major rich moments (keep ordinary `major`/`plain` silent!)
      if (c.style === "school" || c.style === "schoolgrid") chosen = pickByKeyword(/风铃|叮|chime/i);
      else if (c.style === "flowchart" || c.style === "compare") chosen = pickByKeyword(/横扫|气声|whoosh/i);
      else if (c.style === "bars") chosen = pickByKeyword(/刻度|上升|tick/i);
      else if (c.style === "summary" || c.style === "specs") chosen = pickByKeyword(/翻页|纸页|flip/i);
    }

    if (chosen && fs.existsSync(chosen.filePath)) {
      events.push({ timeSec: t, wavPath: chosen.filePath, gainDb: -15 });
      lastTime = t;
      if (!seen.has(chosen.filePath)) {
        seen.add(chosen.filePath);
        usedAssets.push({
          kind: "sfx",
          name: `音效·${chosen.name}`,
          filePath: chosen.filePath,
          source: chosen.source,
          sourceLabel: chosen.sourceLabel,
        });
      }
    }
  }
  return { events, usedAssets };
}

/**
 * Collect contiguous `[start, end, corner]` time windows where `layout === "pip_full"`
 * so FFmpeg smoothly composites the shrunken live teacher PiP in bottom-right / top-right corner!
 */
export function collectPipFullWindows(
  cues: LiveClipProjectData["cues"],
): Array<{ startSec: number; endSec: number; corner: "bottom-right" | "top-right" }> {
  const wins: Array<{ startSec: number; endSec: number; corner: "bottom-right" | "top-right" }> = [];
  for (const c of cues) {
    if (c.layout !== "pip_full" || !c.upper) continue;
    const s = Math.max(0, c.start + (c.delay || 0));
    const e = Math.max(s + 0.2, c.end);
    const corner = c.pipCorner === "top-right" ? "top-right" : "bottom-right";
    const prev = wins[wins.length - 1];
    if (prev && prev.corner === corner && s <= prev.endSec + 0.15) {
      prev.endSec = Math.max(prev.endSec, e);
    } else {
      wins.push({ startSec: s, endSec: e, corner });
    }
  }
  return wins;
}

export function buildMosaicFilterChain(
  inputLabel: string,
  outputLabel: string,
  boxes: MosaicBoxFilter[],
  width = 1080,
  height = 1920,
): string {
  if (!boxes.length) return `[${inputLabel}]copy[${outputLabel}]`;
  const parts: string[] = [];
  let cur = inputLabel;
  boxes.forEach((box, idx) => {
    const next = idx === boxes.length - 1 ? outputLabel : `m_${idx}`;
    const bx = Math.max(0, Math.min(width - 16, Math.round(box.x * width)));
    const by = Math.max(0, Math.min(height - 16, Math.round(box.y * height)));
    const bw = Math.max(16, Math.min(width - bx, Math.round(box.w * width)));
    const bh = Math.max(16, Math.min(height - by, Math.round(box.h * height)));
    const evenW = bw % 2 === 0 ? bw : Math.max(16, bw - 1);
    const evenH = bh % 2 === 0 ? bh : Math.max(16, bh - 1);

    let blurExpr = "";
    if (box.mode === "blur") {
      const r = box.strength === "fine" ? 8 : box.strength === "coarse" ? 22 : 14;
      blurExpr = `boxblur=${r}:2`;
    } else {
      const cell = box.strength === "fine" ? 10 : box.strength === "coarse" ? 26 : 16;
      const dw = Math.max(4, Math.round(evenW / cell));
      const dh = Math.max(4, Math.round(evenH / cell));
      blurExpr = `scale=${dw}:${dh}:flags=area,scale=${evenW}:${evenH}:flags=neighbor`;
    }

    const enableClause =
      box.startSec !== undefined && box.endSec !== undefined
        ? `:enable='between(t,${box.startSec.toFixed(2)},${box.endSec.toFixed(2)})'`
        : "";

    parts.push(
      `[${cur}]split[mb_${idx}][mc_${idx}];[mc_${idx}]crop=${evenW}:${evenH}:${bx}:${by},${blurExpr}[mp_${idx}];[mb_${idx}][mp_${idx}]overlay=${bx}:${by}${enableClause}[${next}]`,
    );
    cur = next;
  });
  return parts.join(";");
}

export async function renderFromLiveClipProject(input: {
  browser: any;
  ffmpegBin: string;
  ffprobeBin: string;
  workDir: string;
  baseVideoPath: string;
  projectData: LiveClipProjectData;
  outputMp4Path: string;
  shareRootPath?: string;
  mosaicBoxes?: MosaicBoxFilter[];
  beautyFilter?: string | null;
  enableSfx?: boolean;
  signal?: AbortSignal;
}): Promise<{ projectData: LiveClipProjectData }> {
  const {
    browser,
    ffmpegBin,
    ffprobeBin,
    workDir,
    baseVideoPath,
    projectData,
    outputMp4Path,
    shareRootPath,
    mosaicBoxes = [],
    beautyFilter,
    enableSfx = true,
    signal,
  } = input;

  if (signal?.aborted) throw new Error("出片任务已取消");

  const assetsDir = resolveLiveClipAssetsDir();
  const studioDir = path.join(assetsDir, "studio");
  const indexHtmlPath = path.join(studioDir, "index.html");
  const appJsPath = path.join(studioDir, "app.js");
  if (!fs.existsSync(indexHtmlPath) || !fs.existsSync(appJsPath)) {
    throw new Error("未找到内置的剪辑引擎资源文件（live-clip-assets/studio），请重新安装客户端。");
  }

  const { stdout: probeStdout } = await execFileAsync(
    ffprobeBin,
    ["-v", "error", "-show_streams", "-show_format", "-of", "json", baseVideoPath],
    { timeout: 20_000, signal },
  );
  const probeInfo = JSON.parse(probeStdout) as {
    streams?: Array<{ codec_type?: string; r_frame_rate?: string; nb_frames?: string; duration?: string }>;
    format?: { duration?: string };
  };
  const vStream = probeInfo.streams?.find((s) => s.codec_type === "video");
  const fpsStr = vStream?.r_frame_rate || projectData.fps || "30/1";
  const [fpsNum, fpsDen = 1] = fpsStr.split("/").map(Number);
  const fps = fpsDen > 0 && fpsNum > 0 ? fpsNum / fpsDen : 30;
  const realDuration = Number(probeInfo.format?.duration || projectData.duration) || projectData.duration;
  const frameCount = Math.max(1, Number(vStream?.nb_frames) || Math.round(realDuration * fps));

  const projDir = path.join(workDir, "liveclip_render_proj");
  fs.mkdirSync(projDir, { recursive: true });

  const { fonts, logos, customMotions, assetSources } = loadFontsLogosAndMotionsForProject({
    projDir,
    assetsDir,
    shareRootPath,
    cues: projectData.cues,
  });

  const sfxPlan = enableSfx
    ? planDynamicSfxEvents(projectData.cues, assetsDir, shareRootPath)
    : { events: [], usedAssets: [] };
  const mergedAssets = [...assetSources, ...sfxPlan.usedAssets];

  const renderProj: LiveClipProjectData = {
    ...projectData,
    duration: realDuration,
    fps: fpsStr,
    fonts,
    logos,
    customMotions,
    assetSources: mergedAssets.length > 0 ? mergedAssets : projectData.assetSources,
  };

  const mime: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ttf": "font/ttf",
    ".mp4": "video/mp4",
  };
  const server = http.createServer((req, res) => {
    const clean = (req.url || "/").split("?")[0] || "/";
    if (clean === "/project.json") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(renderProj));
      return;
    }
    if (clean === "/custom-layers.html") {
      const customHtml = buildCustomLayersDocumentHtml({
        layers: renderProj.customLayers || [],
        fontFamily: renderProj.fontFamily || "puhuiti",
        fontUrls: {
          puhuiti: fonts.puhuiti ? `/${fonts.puhuiti}` : undefined,
          douyin: fonts.douyin ? `/${fonts.douyin}` : undefined,
          caption: fonts.caption ? `/${fonts.caption}` : undefined,
        },
        resolveCrestUrl: (rawName: string) => {
          const canon = normalizeUniversityName(rawName);
          const resolved = resolveUniversityCrestAsset(canon, { shareRootPath, assetsDir });
          return resolved ? `/crest/${encodeURIComponent(canon)}.png` : null;
        },
        deterministicExport: true,
      });
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(customHtml);
      return;
    }
    if (clean.startsWith("/crest/") && clean.endsWith(".png")) {
      const rawName = decodeURIComponent(clean.slice("/crest/".length, -4));
      const resolved = resolveUniversityCrestAsset(normalizeUniversityName(rawName), { shareRootPath, assetsDir });
      if (resolved && fs.existsSync(resolved.filePath)) {
        res.writeHead(200, { "Content-Type": "image/png" });
        fs.createReadStream(resolved.filePath).pipe(res);
      } else {
        res.writeHead(404);
        res.end();
      }
      return;
    }
    const target =
      clean === "/" || clean === "/index.html"
        ? indexHtmlPath
        : clean === "/app.js"
          ? appJsPath
          : path.join(projDir, decodeURIComponent(clean.slice(1)));
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": mime[path.extname(target).toLowerCase()] || "application/octet-stream" });
    fs.createReadStream(target).pipe(res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const outRender = path.join(projDir, "render_out");
  fs.mkdirSync(outRender, { recursive: true });
  const entries: Array<[number, string]> = [];
  const pipWindows = collectPipFullWindows(renderProj.cues);
  const pipMaskPath = path.join(outRender, "pip_mask.png");
  const pipBorderPath = path.join(outRender, "pip_border.png");

  // Optional AI-controlled full-screen backdrop + real live teacher corner PiP window!
  const customVideoPip =
    renderProj.videoPip && renderProj.videoPip.enabled
      ? {
          backdrop: renderProj.videoPip.backdrop || "flowing_dark",
          x: Math.max(0.02, Math.min(0.85, Number(renderProj.videoPip.x) || 0.67)),
          y: Math.max(0.22, Math.min(0.82, Number(renderProj.videoPip.y) || 0.60)),
          w: Math.max(0.14, Math.min(0.55, Number(renderProj.videoPip.w) || 0.28)),
          h: Math.max(0.10, Math.min(0.40, Number(renderProj.videoPip.h) || 0.17)),
          startSec: Math.max(0, Number(renderProj.videoPip.startSec ?? 0)),
          endSec: Math.min(realDuration, Number(renderProj.videoPip.endSec ?? realDuration)),
          borderColor: renderProj.videoPip.borderColor || "#F3DF87",
          borderRadius: Math.max(8, Math.min(48, Number(renderProj.videoPip.borderRadius) || 26)),
        }
      : null;
  const vPipPx = customVideoPip
    ? {
        x: Math.max(0, Math.min(1060, Math.round(customVideoPip.x * 1080))),
        y: Math.max(0, Math.min(1900, Math.round(customVideoPip.y * 1920))),
        w: Math.max(120, Math.round((customVideoPip.w * 1080) / 2) * 2),
        h: Math.max(120, Math.round((customVideoPip.h * 1920) / 2) * 2),
      }
    : null;
  const vPipMaskPath = path.join(outRender, "vpip_mask.png");
  const vPipBorderPath = path.join(outRender, "vpip_border.png");

  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("本地渲染服务启动失败");
    const url = `http://127.0.0.1:${addr.port}/?render`;

    const page = await browser.newPage();
    const hasCustomLayers = Array.isArray(renderProj.customLayers) && renderProj.customLayers.length > 0;
    const customPage = hasCustomLayers
      ? await browser.newPage({ viewport: { width: 1080, height: 1920 } })
      : null;
    const customPngCache = new Map<string, string>();
    try {
      await page.addInitScript({ content: "window.semanticLines = " + semanticLines.toString() +
        "; window.schoolNames = " + JSON.stringify([...listKnownCrestNames(), ...Object.keys(UNIVERSITY_ALIAS_MAP)]) });
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true);

      if (customPage) {
        await customPage.goto(`http://127.0.0.1:${addr.port}/custom-layers.html`, { waitUntil: "load" });
        await customPage.evaluate(async () => {
          try {
            await (document as any).fonts?.ready;
          } catch {
            // ignore
          }
          const imgs = Array.from(document.querySelectorAll("img"));
          await Promise.all(
            imgs.map((img) =>
              img.complete
                ? Promise.resolve()
                : new Promise<void>((r) => {
                    img.onload = () => r();
                    img.onerror = () => r();
                  }),
            ),
          );
        });
      }

      if (pipWindows.length > 0) {
        // Pre-render crisp anti-aliased rounded-corner PiP alpha mask & gold border PNGs once (zero FFmpeg geq overhead!)
        const pipAssets: { maskB64: string; borderB64: string } = await page.evaluate(() => {
          const rr = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
            ctx.beginPath();
            ctx.moveTo(x + r, y);
            ctx.lineTo(x + w - r, y);
            ctx.quadraticCurveTo(x + w, y, x + w, y + r);
            ctx.lineTo(x + w, y + h - r);
            ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
            ctx.lineTo(x + r, y + h);
            ctx.quadraticCurveTo(x, y + h, x, y + h - r);
            ctx.lineTo(x, y + r);
            ctx.quadraticCurveTo(x, y, x + r, y);
            ctx.closePath();
          };
          const mc = document.createElement("canvas");
          mc.width = 256;
          mc.height = 276;
          const mctx = mc.getContext("2d")!;
          mctx.fillStyle = "#000000";
          mctx.fillRect(0, 0, 256, 276);
          mctx.fillStyle = "#FFFFFF";
          rr(mctx, 0, 0, 256, 276, 26);
          mctx.fill();

          const bc = document.createElement("canvas");
          bc.width = 280;
          bc.height = 300;
          const bctx = bc.getContext("2d")!;
          bctx.clearRect(0, 0, 280, 300);
          bctx.save();
          bctx.shadowColor = "rgba(0,0,0,0.65)";
          bctx.shadowBlur = 14;
          bctx.shadowOffsetY = 6;
          rr(bctx, 12, 12, 256, 276, 26);
          bctx.strokeStyle = "#F5D076";
          bctx.lineWidth = 6;
          bctx.stroke();
          bctx.restore();

          return {
            maskB64: mc.toDataURL("image/png").split(",")[1] || "",
            borderB64: bc.toDataURL("image/png").split(",")[1] || "",
          };
        });
        fs.writeFileSync(pipMaskPath, Buffer.from(pipAssets.maskB64, "base64"));
        fs.writeFileSync(pipBorderPath, Buffer.from(pipAssets.borderB64, "base64"));
      }

      if (customVideoPip && vPipPx) {
        const vPipAssets: { maskB64: string; borderB64: string } = await page.evaluate(
          ({ pw, ph, r, borderCol }: { pw: number; ph: number; r: number; borderCol: string }) => {
            const rr = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, rad: number) => {
              const cr = Math.min(rad, w / 2, h / 2);
              ctx.beginPath();
              ctx.moveTo(x + cr, y);
              ctx.lineTo(x + w - cr, y);
              ctx.quadraticCurveTo(x + w, y, x + w, y + cr);
              ctx.lineTo(x + w, y + h - cr);
              ctx.quadraticCurveTo(x + w, y + h, x + w - cr, y + h);
              ctx.lineTo(x + cr, y + h);
              ctx.quadraticCurveTo(x, y + h, x, y + h - cr);
              ctx.lineTo(x, y + cr);
              ctx.quadraticCurveTo(x, y, x + cr, y);
              ctx.closePath();
            };
            const mc = document.createElement("canvas");
            mc.width = pw;
            mc.height = ph;
            const mctx = mc.getContext("2d")!;
            mctx.fillStyle = "#000000";
            mctx.fillRect(0, 0, pw, ph);
            mctx.fillStyle = "#FFFFFF";
            rr(mctx, 0, 0, pw, ph, r);
            mctx.fill();

            const pad = 14;
            const bc = document.createElement("canvas");
            bc.width = pw + pad * 2;
            bc.height = ph + pad * 2;
            const bctx = bc.getContext("2d")!;
            bctx.clearRect(0, 0, bc.width, bc.height);
            bctx.save();
            bctx.shadowColor = "rgba(0,0,0,0.68)";
            bctx.shadowBlur = 16;
            bctx.shadowOffsetY = 6;
            rr(bctx, pad, pad, pw, ph, r);
            bctx.strokeStyle = borderCol;
            bctx.lineWidth = 6;
            bctx.stroke();
            bctx.restore();

            return {
              maskB64: mc.toDataURL("image/png").split(",")[1] || "",
              borderB64: bc.toDataURL("image/png").split(",")[1] || "",
            };
          },
          { pw: vPipPx.w, ph: vPipPx.h, r: customVideoPip.borderRadius, borderCol: customVideoPip.borderColor },
        );
        fs.writeFileSync(vPipMaskPath, Buffer.from(vPipAssets.maskB64, "base64"));
        fs.writeFileSync(vPipBorderPath, Buffer.from(vPipAssets.borderB64, "base64"));
      }

      const tt = renderProj.topTitle;
      if (tt && tt.visible && (tt.main || tt.sub)) {
        await page.evaluate(
          ({ topTitle, fontFamily }: { topTitle: LiveClipTopTitleSpec; fontFamily: LiveClipFontChoice }) => {
            const w = window as unknown as { exportsAt: (t: number) => string };
            const orig = w.exportsAt;
            const fontSpec =
              fontFamily === "puhuiti"
                ? `puhuiti, upper, "PingFang SC", "Microsoft YaHei", sans-serif`
                : fontFamily === "douyin"
                  ? `douyin, upper, "PingFang SC", "Microsoft YaHei", sans-serif`
                  : `upper, puhuiti, "PingFang SC", "Microsoft YaHei", sans-serif`;
            w.exportsAt = function (t: number) {
              orig(t);
              const cv = document.getElementById("cv") as HTMLCanvasElement | null;
              if (!cv) return "";
              const ctx = cv.getContext("2d");
              if (!ctx) return cv.toDataURL().slice(22);
              ctx.save();
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              if (topTitle.main) {
                ctx.font = `900 ${topTitle.sizeMain}px ${fontSpec}`;
                ctx.fillStyle = "#FFFFFF";
                ctx.fillText(topTitle.main, topTitle.x, topTitle.yMain);
              }
              if (topTitle.sub) {
                ctx.font = `900 ${topTitle.sizeSub}px ${fontSpec}`;
                ctx.fillStyle = "#F3DF87";
                ctx.fillText(topTitle.sub, topTitle.x, topTitle.ySub);
              }
              ctx.restore();
              return cv.toDataURL().slice(22);
            };
          },
          { topTitle: tt, fontFamily: renderProj.fontFamily || "puhuiti" },
        );
      }

      let prevKey: string | null = null;
      let j = 0;
      const projCues = renderProj.cues;
      const sidebarStartCue = renderProj.sidebar
        ? projCues.find((x) => x.id === renderProj.sidebar!.startCueId) || projCues[0]
        : null;
      const sidebarStartT = sidebarStartCue ? sidebarStartCue.start : -1;
      const tierStartCue = renderProj.tierBoard
        ? projCues.find((x) => x.id === renderProj.tierBoard!.startCueId) || projCues[0]
        : null;
      const tierStartT = tierStartCue ? tierStartCue.start : -1;
      for (let n = 0; n < frameCount; n += 1) {
        if (signal?.aborted) throw new Error("出片任务已取消");
        const t = n / fps;
        while (j < projCues.length - 1 && t >= projCues[j + 1]!.start) j += 1;
        const c = projCues[j];
        const prevC = j > 0 ? projCues[j - 1] : null;
        const a = c ? t - c.start - (c.delay || 0) : -1;
        const animWindow =
          c && (c.style === "flowchart" || c.style === "bars" || c.style === "specs" || c.style === "summary")
            ? 0.85
            : 0.36;
        const railIntroAnim = sidebarStartT >= 0 && t >= sidebarStartT && t <= sidebarStartT + 0.32;
        const railChanged =
          Boolean(renderProj.sidebar) &&
          Boolean(c) &&
          JSON.stringify(c!.railActive || []) !== JSON.stringify(prevC?.railActive || []);
        const railTransAnim = railChanged && c !== undefined && t - c.start >= 0 && t - c.start <= 0.24;
        const tierIntroAnim = tierStartT >= 0 && t >= tierStartT && t <= tierStartT + 0.30;
        const tierChanged =
          Boolean(renderProj.tierBoard) &&
          Boolean(c) &&
          c!.tierActive !== prevC?.tierActive;
        const tierTransAnim = tierChanged && c !== undefined && t - c.start >= 0 && t - c.start <= 0.24;
        const isAnim =
          (c && t >= c.start && t < c.end && (
            t >= c.end - 0.18 || c.motion === "breathe" ||
            (["stagger", "underline"].includes(c.motion) && a >= 0 && a <= 0.65)
          )) ||
          railIntroAnim ||
          railTransAnim ||
          tierIntroAnim ||
          tierTransAnim ||
          (Boolean(c?.upper) &&
            ((c!.motion !== "still" &&
              ((a >= 0 && a <= animWindow) ||
                (c!.second !== undefined &&
                  t - c!.start - c!.second >= 0 &&
                  t - c!.start - c!.second <= 0.25))) ||
              (Boolean(c!.stepJustRevealed) && a >= 0 && a <= 0.34)));
        const customStateMap: Record<string, { visible: boolean; activeStep: string; completedSteps: string[] }> = {};
        let hasVisibleCustom = false;
        if (hasCustomLayers) {
          for (const layer of renderProj.customLayers || []) {
            const st = resolveCustomLayerState(layer, t, (c as any) || null);
            customStateMap[layer.id] = st;
            if (st.visible) hasVisibleCustom = true;
          }
        }
        const customKey = hasCustomLayers ? JSON.stringify(customStateMap) : "";
        // When flowing_dark videoPip is active, step background shimmer smoothly at ~5fps (silky & fast!)
        const vPipActive =
          Boolean(customVideoPip) &&
          t >= customVideoPip!.startSec &&
          t <= customVideoPip!.endSec;
        const flowBucket = vPipActive && customVideoPip!.backdrop === "flowing_dark" ? Math.floor(t * 5) : 0;
        const key = c
          ? `${j}|${c.start <= t && t < c.end}|${a >= 0}|${t >= c.start + (c.second || 0)}|${c.tierActive ?? -1}|${customKey}|${vPipActive ? flowBucket : -1}|${isAnim ? n : -1}`
          : `none|${customKey}|${vPipActive ? flowBucket : -1}`;
        if (key === prevKey) continue;
        prevKey = key;
        const name = `f${n}.png`;
        let customOverlayB64: string | null = null;
        if (customPage && hasVisibleCustom) {
          customOverlayB64 = customPngCache.get(customKey) ?? null;
          if (!customOverlayB64) {
            await customPage.evaluate((stMap: any) => {
              (window as any).__applyLayerStates?.(stMap);
            }, customStateMap);
            const shot = (await customPage.screenshot({ omitBackground: true, type: "png" })) as Buffer;
            customOverlayB64 = shot.toString("base64");
            customPngCache.set(customKey, customOverlayB64);
          }
        }
        const b64: string = customOverlayB64
          ? await page.evaluate(
              async ({ time, overlayB64 }: { time: number; overlayB64: string }) => {
                (window as unknown as { exportsAt: (x: number) => string }).exportsAt(time);
                const cv = document.getElementById("cv") as HTMLCanvasElement | null;
                if (!cv) return "";
                const ctx = cv.getContext("2d");
                if (ctx) {
                  await new Promise<void>((resolve) => {
                    const im = new Image();
                    im.onload = () => {
                      ctx.drawImage(im, 0, 0, 1080, 1920);
                      resolve();
                    };
                    im.onerror = () => resolve();
                    im.src = `data:image/png;base64,${overlayB64}`;
                  });
                }
                return cv.toDataURL("image/png").split(",")[1] || "";
              },
              { time: t, overlayB64: customOverlayB64 },
            )
          : await page.evaluate(
              (time: number) => (window as unknown as { exportsAt: (x: number) => string }).exportsAt(time),
              t,
            );
        fs.writeFileSync(path.join(outRender, name), Buffer.from(b64, "base64"));
        entries.push([n, name]);
      }
    } finally {
      if (customPage) await customPage.close().catch(() => undefined);
      await page.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  if (entries.length === 0) {
    throw new Error("未生成有效字幕动效图层");
  }

  const listLines: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const [n, name] = entries[i]!;
    const stop = i + 1 < entries.length ? entries[i + 1]![0] : frameCount;
    listLines.push(`file '${name}'`, `option framerate ${fpsStr}`);
    listLines.push(`duration ${Math.max(0.01, (stop - n) / fps).toFixed(6)}`);
  }
  listLines.push(`file '${entries[entries.length - 1]![1]}'`);
  listLines.push(`option framerate ${fpsStr}`);
  fs.writeFileSync(path.join(outRender, "list.txt"), listLines.join("\n"), "utf8");

  // Build video filter graph: base -> optional zoom -> optional mosaic -> LiveClip overlay -> optional rounded gold PiP speaker corner!
  let zoomExpr = "1";
  for (const c of renderProj.cues) {
    if (c.zoom && c.zoom !== 1 && c.layout !== "pip_full") {
      zoomExpr += `+between(t,${c.start},${c.end})*${c.zoom - 1}*pow(sin(PI*(t-${c.start})/${Math.max(0.1, c.end - c.start)}),2)`;
    }
  }
  const hasPip = pipWindows.length > 0 && fs.existsSync(pipMaskPath) && fs.existsSync(pipBorderPath);
  const hasCustomVideoPip =
    Boolean(customVideoPip && vPipPx) && fs.existsSync(vPipMaskPath) && fs.existsSync(vPipBorderPath);
  let vChain = `[0:v]fps=${fpsStr},scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1`;
  if (beautyFilter && beautyFilter.trim()) {
    if (renderProj.blackBandMode) {
      // Apply natural beauty strictly inside the 1080x1104 camera region so top/bottom black bands stay pure #000!
      vChain += `[vraw];[vraw]split[vfull][vcam0];[vcam0]crop=1080:1104:0:420,${beautyFilter.trim()}[vcam1];[vfull][vcam1]overlay=0:420`;
    } else {
      vChain += `,${beautyFilter.trim()}`;
    }
  }
  if (zoomExpr !== "1") {
    vChain += `,scale=w='2*round(540*(${zoomExpr}))':h='2*round(960*(${zoomExpr}))':eval=frame,crop=1080:1920`;
  }

  const extraPipInputs: string[] = [];
  if (hasPip || hasCustomVideoPip) {
    let nextInputIdx = 2;
    let cuePipMaskIdx = -1;
    let cuePipBorderIdx = -1;
    if (hasPip) {
      extraPipInputs.push("-loop", "1", "-i", pipMaskPath, "-loop", "1", "-i", pipBorderPath);
      cuePipMaskIdx = nextInputIdx;
      cuePipBorderIdx = nextInputIdx + 1;
      nextInputIdx += 2;
    }
    let vPipMaskIdx = -1;
    let vPipBorderIdx = -1;
    if (hasCustomVideoPip) {
      extraPipInputs.push("-loop", "1", "-i", vPipMaskPath, "-loop", "1", "-i", vPipBorderPath);
      vPipMaskIdx = nextInputIdx;
      vPipBorderIdx = nextInputIdx + 1;
      nextInputIdx += 2;
    }

    const splitCount = 1 + (hasPip ? 1 : 0) + (hasCustomVideoPip ? 1 : 0);
    const splitOuts = [
      "[vmain]",
      ...(hasPip ? ["[vpipsrc]"] : []),
      ...(hasCustomVideoPip ? ["[vvpipsrc]"] : []),
    ].join("");
    vChain += `[vpre];[vpre]split=${splitCount}${splitOuts}`;
    let curMain = "vmain";
    if (mosaicBoxes.length > 0) {
      vChain += `;${buildMosaicFilterChain("vmain", "vmos", mosaicBoxes, 1080, 1920)}`;
      curMain = "vmos";
    }
    vChain += `;[${curMain}][1:v]overlay=eof_action=repeat:format=auto[vwithcard]`;
    let pipCur = "vwithcard";

    if (hasPip) {
      const pipCropY = renderProj.blackBandMode ? 445 : 510;
      vChain += `;[vpipsrc]crop=680:736:60:${pipCropY},scale=256:276,format=rgba[vpipraw];[${cuePipMaskIdx}:v]format=gray[vpipmask];[vpipraw][vpipmask]alphamerge[vpipbox]`;
      const bottomWins = pipWindows.filter((w) => w.corner === "bottom-right");
      const topWins = pipWindows.filter((w) => w.corner === "top-right");
      if (bottomWins.length > 0) {
        const en = bottomWins.map((w) => `between(t,${w.startSec.toFixed(2)},${w.endSec.toFixed(2)})`).join("+");
        vChain += `;[${pipCur}][vpipbox]overlay=x=778:y=1148:shortest=1:enable='${en}'[vpip1a];[vpip1a][${cuePipBorderIdx}:v]overlay=x=766:y=1136:shortest=1:enable='${en}'[vpip1b]`;
        pipCur = "vpip1b";
      }
      if (topWins.length > 0) {
        const en = topWins.map((w) => `between(t,${w.startSec.toFixed(2)},${w.endSec.toFixed(2)})`).join("+");
        vChain += `;[${pipCur}][vpipbox]overlay=x=778:y=432:shortest=1:enable='${en}'[vpip2a];[vpip2a][${cuePipBorderIdx}:v]overlay=x=766:y=420:shortest=1:enable='${en}'[vpip2b]`;
        pipCur = "vpip2b";
      }
    }

    if (hasCustomVideoPip && customVideoPip && vPipPx) {
      // Aspect-clean center-face crop (avoids right-side livestream poster!) scaled into user/AI PiP box!
      const pipCropY = renderProj.blackBandMode ? 440 : 480;
      const en = `between(t,${customVideoPip.startSec.toFixed(2)},${customVideoPip.endSec.toFixed(2)})`;
      vChain += `;[vvpipsrc]crop=680:760:60:${pipCropY},scale=${vPipPx.w}:${vPipPx.h}:force_original_aspect_ratio=increase,crop=${vPipPx.w}:${vPipPx.h},format=rgba[vvpipraw];[${vPipMaskIdx}:v]format=gray[vvpipmask];[vvpipraw][vvpipmask]alphamerge[vvpipbox]`;
      const bx = Math.max(0, vPipPx.x - 14);
      const by = Math.max(0, vPipPx.y - 14);
      vChain += `;[${pipCur}][vvpipbox]overlay=x=${vPipPx.x}:y=${vPipPx.y}:shortest=1:enable='${en}'[vvpip1a];[vvpip1a][${vPipBorderIdx}:v]overlay=x=${bx}:y=${by}:shortest=1:enable='${en}'[vvpip1b]`;
      pipCur = "vvpip1b";
    }

    vChain += `;[${pipCur}]format=yuv420p[o]`;
  } else if (mosaicBoxes.length > 0) {
    vChain += `[vbase];${buildMosaicFilterChain("vbase", "vmos", mosaicBoxes, 1080, 1920)};[vmos][1:v]overlay=eof_action=repeat:format=auto,format=yuv420p[o]`;
  } else {
    vChain += `[v];[v][1:v]overlay=eof_action=repeat:format=auto,format=yuv420p[o]`;
  }

  const sfxInputs = sfxPlan.events.flatMap((e) => ["-i", e.wavPath]);
  const sfxInputBaseIdx = 2 + (hasPip ? 2 : 0) + (hasCustomVideoPip ? 2 : 0);

  let loudnormFilter = "loudnorm=I=-15:TP=-2:LRA=11";
  try {
    const { stderr: statsStderr } = await execFileAsync(
      ffmpegBin,
      [
        "-hide_banner",
        "-i",
        baseVideoPath,
        "-vn",
        "-af",
        "loudnorm=I=-15:TP=-2:LRA=11:print_format=json",
        "-f",
        "null",
        "-",
      ],
      { timeout: 60_000, maxBuffer: 5 * 1024 * 1024, signal },
    );
    const jsonStart = statsStderr.lastIndexOf("{");
    const jsonEnd = statsStderr.lastIndexOf("}");
    if (jsonStart >= 0 && jsonEnd > jsonStart) {
      const m = JSON.parse(statsStderr.slice(jsonStart, jsonEnd + 1)) as Record<string, string>;
      if (m.input_i && m.input_tp && m.input_lra && m.input_thresh && m.target_offset) {
        loudnormFilter = `loudnorm=I=-15:TP=-2:LRA=11:linear=true:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}`;
      }
    }
  } catch {
    if (signal?.aborted) throw new Error("出片任务已取消");
  }

  let fullFilter = vChain;
  let audioMapArgs: string[] = ["-map", "0:a:0", "-af", loudnormFilter];
  if (sfxPlan.events.length > 0) {
    const aParts: string[] = [`[0:a:0]${loudnormFilter}[amain]`];
    const mixLabels = ["[amain]"];
    sfxPlan.events.forEach((ev, idx) => {
      const inIdx = sfxInputBaseIdx + idx;
      const delayMs = Math.round(ev.timeSec * 1000);
      aParts.push(
        `[${inIdx}:a]volume=${ev.gainDb}dB,adelay=${delayMs}|${delayMs}[sfx${idx}]`,
      );
      mixLabels.push(`[sfx${idx}]`);
    });
    aParts.push(
      `${mixLabels.join("")}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0:normalize=0[aout]`,
    );
    fullFilter = `${vChain};${aParts.join(";")}`;
    audioMapArgs = ["-map", "[aout]"];
  }

  const runComposite = async (encoderArgs: string[]) => {
    await execFileAsync(
      ffmpegBin,
      [
        "-y",
        "-loglevel",
        "error",
        "-i",
        baseVideoPath,
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        path.join(outRender, "list.txt"),
        ...extraPipInputs,
        ...sfxInputs,
        "-filter_complex",
        fullFilter,
        "-map",
        "[o]",
        ...audioMapArgs,
        ...encoderArgs,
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
        "-shortest",
        outputMp4Path,
      ],
      { cwd: outRender, timeout: 300_000, maxBuffer: 10 * 1024 * 1024, signal },
    );
  };

  try {
    await runComposite(pickHardwareVideoEncoderArgs());
  } catch (err) {
    if (signal?.aborted) throw new Error("出片任务已取消");
    if (process.platform === "darwin") {
      await runComposite(["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]);
    } else {
      throw err;
    }
  }

  return { projectData: renderProj };
}

/**
 * Build a subtle, natural, cross-platform FFmpeg portrait beauty filter from a teacher's saved「美颜底表」.
 * Smooths skin gently, lifts dullness/under-eye shadows, and preserves sharp eyes/glasses/hair via light unsharp.
 * Pure built-in FFmpeg filters — works identically on Windows x64, Mac arm64, and Mac x64.
 */
export function buildVideoBeautyFilter(params?: Partial<TeacherBeautyParams> | null): string | null {
  if (!params) return null;
  const smooth = Math.max(0, Math.min(100, Number(params.smooth ?? 0)));
  const whiten = Math.max(0, Math.min(100, Number(params.whiten ?? 0)));
  const evenSkin = Math.max(0, Math.min(100, Number(params.even_skin ?? 0)));
  const darkCircles = Math.max(0, Math.min(100, Number(params.remove_dark_circles ?? 0)));
  const blemish = Math.max(0, Math.min(100, Number(params.remove_blemish ?? 0)));
  const totalSignal = smooth + whiten + evenSkin + darkCircles + blemish;
  if (totalSignal <= 0) return null;

  const filters: string[] = [];
  const smoothLevel = (smooth * 0.55 + evenSkin * 0.30 + blemish * 0.15) / 100;
  if (smoothLevel > 0.04) {
    const lumaSpatial = (1.4 + smoothLevel * 3.4).toFixed(2);
    const chromaSpatial = (1.1 + smoothLevel * 2.4).toFixed(2);
    const lumaTmp = (2.0 + smoothLevel * 3.0).toFixed(2);
    filters.push(`hqdn3d=${lumaSpatial}:${chromaSpatial}:${lumaTmp}:2.2`);
  }

  const liftLevel = (whiten * 0.55 + darkCircles * 0.25 + evenSkin * 0.20) / 100;
  if (liftLevel > 0.03) {
    const brightness = (0.010 + liftLevel * 0.056).toFixed(3);
    const gamma = (1.015 + liftLevel * 0.090).toFixed(3);
    const sat = (1.01 + liftLevel * 0.055).toFixed(3);
    filters.push(`eq=brightness=${brightness}:gamma=${gamma}:saturation=${sat}`);
  }

  // Keep eyes, glasses, and hair crisp so natural skin smoothing never looks blurry
  if (smoothLevel > 0.04) {
    filters.push("unsharp=5:5:0.35:5:5:0.0");
  }
  return filters.length > 0 ? filters.join(",") : null;
}

/**
 * Convert a teacher's saved「美颜底表」into a 0..1 cover beauty intensity (default 0.68 if unconfigured).
 */
export function computeCoverBeautyStrength(params?: Partial<TeacherBeautyParams> | null): number {
  if (!params) return 0.68;
  const smooth = Math.max(0, Math.min(100, Number(params.smooth ?? 0)));
  const whiten = Math.max(0, Math.min(100, Number(params.whiten ?? 0)));
  const evenSkin = Math.max(0, Math.min(100, Number(params.even_skin ?? 0)));
  const darkCircles = Math.max(0, Math.min(100, Number(params.remove_dark_circles ?? 0)));
  const score = smooth * 0.35 + whiten * 0.30 + evenSkin * 0.20 + darkCircles * 0.15;
  if (score <= 0) return 0.68;
  return Number(Math.max(0.25, Math.min(0.92, 0.28 + (score / 55) * 0.52)).toFixed(2));
}

/**
 * Build the base framing + optional beauty filter chain for `base_clean.mp4`.
 * Applies portrait beauty BEFORE padding black bands so top/bottom black bands stay pitch black (#000000)!
 */
export function buildBaseFramingFilter(
  framingPreset: AutoProductionFramingPreset,
  beautyFilter?: string | null,
): string {
  const b = beautyFilter ? `,${beautyFilter}` : "";
  if (framingPreset === "trim_right_poster") {
    // Trim the top livestream poster and right-side vertical schedule strip.
    return `crop=810:1104:0:816,scale=1080:-2:flags=lanczos,crop=1080:1104:0:(ih-1104)/2${b},pad=1080:1920:0:420:color=black,setsar=1`;
  }
  if (framingPreset === "clean_full") {
    return `scale=1080:1920:force_original_aspect_ratio=decrease${b},pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`;
  }
  // Standard 3-band black-band framing (removes top livestream poster cleanly)
  return `crop=1080:1104:0:816${b},pad=1080:1920:0:420:color=black,setsar=1`;
}

export async function renderWithLiveClipEngine(input: {
  browser: any;
  ffmpegBin: string;
  ffprobeBin: string;
  workDir: string;
  roughVideoPath: string;
  srtPath: string;
  cues: TimedSubtitleCue[];
  totalDurationSec: number;
  plan: LiveClipDisplayPlan;
  blackBandMode: boolean;
  framingPreset?: AutoProductionFramingPreset;
  beautyFilter?: string | null;
  outputMp4Path: string;
  shareRootPath?: string;
  fontFamily?: LiveClipFontChoice;
  signal?: AbortSignal;
}): Promise<{ baseCleanVideoPath: string; projectData: LiveClipProjectData }> {
  const {
    browser,
    ffmpegBin,
    ffprobeBin,
    workDir,
    roughVideoPath,
    srtPath,
    cues,
    totalDurationSec,
    plan,
    blackBandMode,
    framingPreset = blackBandMode ? "standard" : "clean_full",
    beautyFilter,
    outputMp4Path,
    shareRootPath,
    fontFamily = "puhuiti",
    signal,
  } = input;

  if (signal?.aborted) throw new Error("出片任务已取消");

  const assetsDir = resolveLiveClipAssetsDir();

  let baseVideoPath = roughVideoPath;
  const needsBaseReencode = blackBandMode || framingPreset !== "clean_full" || Boolean(beautyFilter);
  if (needsBaseReencode) {
    baseVideoPath = path.join(workDir, "base_clean.mp4");
    const vf = buildBaseFramingFilter(framingPreset, beautyFilter);
    const runFrame = async (encoderArgs: string[]) => {
      await execFileAsync(
        ffmpegBin,
        [
          "-y",
          "-loglevel",
          "error",
          "-i",
          roughVideoPath,
          "-vf",
          vf,
          ...encoderArgs,
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "copy",
          "-movflags",
          "+faststart",
          baseVideoPath,
        ],
        { timeout: 180_000, signal },
      );
    };
    try {
      await runFrame(pickHardwareVideoEncoderArgs());
    } catch (err) {
      if (signal?.aborted) throw new Error("出片任务已取消");
      if (process.platform === "darwin") {
        await runFrame(["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]);
      } else {
        throw err;
      }
    }
  }

  const { stdout: probeStdout } = await execFileAsync(
    ffprobeBin,
    ["-v", "error", "-show_streams", "-show_format", "-of", "json", baseVideoPath],
    { timeout: 20_000, signal },
  );
  const probeInfo = JSON.parse(probeStdout) as {
    streams?: Array<{ codec_type?: string; r_frame_rate?: string }>;
    format?: { duration?: string };
  };
  const vStream = probeInfo.streams?.find((s) => s.codec_type === "video");
  const fpsStr = vStream?.r_frame_rate || "30/1";
  const realDuration = Number(probeInfo.format?.duration || totalDurationSec) || totalDurationSec;

  const projDir = path.join(workDir, "liveclip_proj");
  const projectData = buildLiveClipProjectDirect({
    projDir,
    assetsDir,
    videoPath: baseVideoPath,
    srtPath,
    cues,
    totalDurationSec: realDuration,
    fps: fpsStr,
    plan,
    blackBandMode,
    shareRootPath,
    fontFamily,
  });

  const { projectData: finalProj } = await renderFromLiveClipProject({
    browser,
    ffmpegBin,
    ffprobeBin,
    workDir,
    baseVideoPath,
    projectData,
    outputMp4Path,
    shareRootPath,
    enableSfx: true,
    signal,
  });

  return { baseCleanVideoPath: baseVideoPath, projectData: finalProj };
}
