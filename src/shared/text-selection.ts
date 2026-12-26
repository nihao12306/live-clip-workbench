export type TextRange = [start: number, end: number];
export type TextAnalysisRange = { startMs: number; endMs: number };
export const TEXT_RULE_VERSION = 'r4-c-v2';
export const TEXT_PROMPT_VERSION = 'r4-c-prompt-v2';
export const DEFAULT_TEXT_MAX_CANDIDATES = 6;
export const MIN_TEXT_MAX_CANDIDATES = 4;
export const MAX_TEXT_MAX_CANDIDATES = 12;
export function normalizeTextMaxCandidates(value?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_TEXT_MAX_CANDIDATES;
  return Math.max(MIN_TEXT_MAX_CANDIDATES, Math.min(MAX_TEXT_MAX_CANDIDATES, Math.round(value)));
}
export type TextClipRole = 'reach' | 'convert' | 'share';
export const textClipRoleLabels: Record<TextClipRole, string> = {
  reach: '曝光拉新型',
  convert: '强涨粉转化型',
  share: '社交转发型',
};
export type TextTopicAngle = 'school_choice' | 'score_trend' | 'grad_path' | 'school_title' | 'career_system' | 'pitfall';
export const textTopicAngleLabels: Record<TextTopicAngle, string> = {
  school_choice: '院校选择',
  score_trend: '分数趋势',
  grad_path: '读研路径',
  school_title: '单校称号',
  career_system: '就业体制',
  pitfall: '避坑',
};
export type TextUnit = { id: string; startMs: number; endMs: number; text: string };
export type TextPick = { id: string; ranges: TextRange[] };
export type TextReview = { summary: string; issues: { from: number; to: number; why: string; suggestion: string }[] };
export type TextEdit = { title: string; hook: TextPick | null; hookPicks?: TextPick[]; repeatHook: boolean; body: TextPick[] };
export type TextSelectionSpan = { id: string; range: TextRange };
export type TextTopicVerdict = 'good' | 'bad' | 'incomplete' | 'duplicate' | 'deferred';
export const topicVerdictLabels: Record<TextTopicVerdict, string> = { good: '选题值得做', bad: '选题不值得做', incomplete: '题目好，原话不完整', duplicate: '已做过或重复', deferred: '暂时不采用' };
export type TextTopicFeedback = { verdict: TextTopicVerdict; reason: string; teacher: string; updatedAt: string };
export type TopicFeedbackRef = { jobId: string; clipId: string; updatedAt: string };
export type TopicFeedbackStage = 'scan' | 'review' | 'final';
export const topicFeedbackStageLabels: Record<TopicFeedbackStage, string> = { scan: '初选', review: '复审', final: '最终择优' };
export type TopicFeedbackUse = { stage: TopicFeedbackStage; respondedAt: string; feedback: TopicFeedbackRef[] };
export type TextFinalVersion = { revision: number; edit: TextEdit; teacher: string; confirmedAt: string; note: string; status: 'confirmed' | 'outdated' | 'withdrawn' };
export type TextBodyComparison = { before: Array<{ id: string; text: string }>; after: Array<{ id: string; text: string }>;
  changes: Array<{ id: string; sourceText: string; before: string; after: string; removed: string[]; added: string[]; toHook?: string[]; fromHook?: string[]; moved: boolean }> };
export type TextClip = TextEdit & {
  id: string;
  name: string;
  topicValue: string;
  completeness: string;
  units: TextUnit[];
  titles: string[];
  hooks: TextPick[];
  notes: string[];
  primaryRole?: TextClipRole;
  topicAngle?: TextTopicAngle;
  teacherId?: string;
  ruleVersion?: string;
  promptVersion?: string;
  angleRotationWarning?: string;
  topicFeedback?: TextTopicFeedback;
  topicFeedbackHistory?: Array<{ verdict: TextTopicVerdict | 'cleared'; reason: string; teacher: string; updatedAt: string }>;
  confirmedFinal?: TextFinalVersion;
  finalHistory?: TextFinalVersion[];
  lastExport?: { edit: TextEdit; teacher: string; savedAt: string; documentId: string };
  producedAt?: string;
  producedDir?: string;
  review?: TextReview;
  initialEdit?: TextEdit;
  learning?: { edit: TextEdit; teacher: string; exportedAt: string };
};
export type TextSourceKind = 'tingwu' | 'qianwen' | 'feishu';
export const textSourceLabels: Record<TextSourceKind, string> = {
  tingwu: '通义听悟', qianwen: '通义千问', feishu: '飞书妙记',
};
export type TextDelivery = {
  clipId: string; teacher: string; title: string; documentId: string; url?: string; exportedAt: string;
  syncError?: string; syncedAt?: string;
  cutNumber?: number; importDate?: string; formatVersion?: number;
  bitableSynced?: boolean; bitableMessage?: string; bitableSyncedAt?: string; bitableTranscriptBackfilled?: number;
};
export type TextLearningChange = { before: string; after: string };
export type TextLearningExample = { topic: string; hook?: TextLearningChange; title?: TextLearningChange; body?: TextBodyComparison; bodySummary?: string; confirmation?: string; note?: string };
export type TextLearningSummary = {
  replays: number;
  confirmedFinals?: number;
  general: { teachers: number; replays: number; rules: string[] };
  teachers: Array<{ teacher: string; replays: number; rules: string[]; examples: TextLearningExample[] }>;
};
export type TextJobInput = {
  url: string; name?: string; teacher?: string; sessionTopic?: string;
  maxCandidates?: number;
  analysisRanges?: TextAnalysisRange[]; focusRanges?: TextAnalysisRange[]; sourceJobId?: string;
};
export type TextJob = {
  id: string;
  /** Normalized address used to fetch and deduplicate sources. */
  url: string;
  /** The full share address as provided, including query and fragment. */
  originalUrl?: string;
  name?: string;
  createdAt: string;
  status: 'running' | 'ready' | 'failed';
  message: string;
  clips: TextClip[];
  source?: TextSourceKind;
  transcriptCount?: number;
  transcriptSavedAt?: string;
  maxCandidates?: number;
  analysisRanges?: TextAnalysisRange[];
  focusRanges?: TextAnalysisRange[];
  sourceJobId?: string;
  sessionTopic?: string;
  teacher?: string;
  teacherId?: string;
  deliveries?: TextDelivery[];
  topicFeedbackUses?: TopicFeedbackUse[];
  qualityAudit?: { proposed: number; approved: number; extraReview: boolean; qualified?: number; outputLimit?: number; reused?: boolean; policyVersion?: string; ruleVersion?: string; promptVersion?: string; teacherId?: string; model?: string; thinking?: string; decisions: Array<{ name: string; approved: boolean; reason: string; round?: string; watchReason?: string; valueType?: string; primaryRole?: TextClipRole; topicAngle?: TextTopicAngle }> };
  failureStage?: '读取逐字稿' | '筛选话题' | '整理候选';
};

const isTopicQuality = (verdict: TextTopicVerdict) => verdict === 'good' || verdict === 'bad';

function savedTopicFeedback(clip: TextClip, quality: boolean): TextTopicFeedback | undefined {
  if (clip.topicFeedback && isTopicQuality(clip.topicFeedback.verdict) === quality) return clip.topicFeedback;
  const history = clip.topicFeedbackHistory ?? [];
  for (let i = history.length - 1; i >= 0; i--) {
    const record = history[i];
    if (record.verdict === 'cleared') return undefined;
    if (isTopicQuality(record.verdict) === quality) return { ...record, verdict: record.verdict };
  }
}

export const savedTopicQuality = (clip: TextClip) => savedTopicFeedback(clip, true);
export const savedTopicDisposition = (clip: TextClip) => savedTopicFeedback(clip, false);

export function originalTextSource(job: TextJob): string { return job.originalUrl ?? job.url; }

export function textOf(unit: TextUnit, pick: TextPick): string {
  return pick.ranges.map(([start, end]) => unit.text.slice(start, end)).join('');
}

export function allHookPicks(edit: Pick<TextEdit, 'hook' | 'hookPicks'>): TextPick[] {
  if (edit.hookPicks?.length) return edit.hookPicks;
  return edit.hook ? [edit.hook] : [];
}

export function normalizeHookPicks(picks: TextPick[], units: TextUnit[]): { hook: TextPick | null; hookPicks?: TextPick[] } {
  const order = new Map(units.map((unit, index) => [unit.id, index]));
  const byId = new Map<string, TextRange[]>();
  for (const pick of picks) {
    if (!order.has(pick.id)) continue;
    let merged = byId.get(pick.id) ?? [];
    for (const range of pick.ranges) {
      if (range[1] > range[0]) merged = editRanges(merged, range, true);
    }
    if (merged.length) byId.set(pick.id, merged);
  }
  const normalized = [...byId.entries()]
    .sort((left, right) => (order.get(left[0]) ?? 0) - (order.get(right[0]) ?? 0))
    .map(([id, ranges]) => ({ id, ranges }));
  return {
    hook: normalized[0] ?? null,
    ...(normalized.length > 1 ? { hookPicks: normalized } : {}),
  };
}

export function applyHookSelection(
  current: Pick<TextEdit, 'hook' | 'hookPicks'>,
  selections: TextSelectionSpan[],
  mode: 'replace' | 'append' | 'remove',
  units: TextUnit[],
): { hook: TextPick | null; hookPicks?: TextPick[] } {
  if (mode === 'remove' && !selections.length) {
    return { hook: null, hookPicks: undefined };
  }
  const byId = new Map<string, TextRange[]>();
  if (mode !== 'replace') {
    for (const pick of allHookPicks(current)) {
      byId.set(pick.id, pick.ranges.map(range => [range[0], range[1]] as TextRange));
    }
  }
  const include = mode !== 'remove';
  for (const { id, range } of selections) {
    const prior = byId.get(id) ?? [];
    const next = editRanges(prior, range, include);
    if (next.length) byId.set(id, next);
    else byId.delete(id);
  }
  const normalized = normalizeHookPicks(
    [...byId.entries()].map(([id, ranges]) => ({ id, ranges })),
    units,
  );
  return { hook: normalized.hook, hookPicks: normalized.hookPicks };
}

export function applyBodySelections(
  clip: Pick<TextClip, 'units' | 'body' | 'hook' | 'hookPicks' | 'repeatHook'>,
  selections: TextSelectionSpan[],
  include: boolean,
): { body: TextPick[]; repeatHook: boolean } {
  let body = clip.body.map(pick => ({ id: pick.id, ranges: pick.ranges.map(r => [r[0], r[1]] as TextRange) }));
  let repeatHook = clip.repeatHook;
  const hooks = allHookPicks(clip);
  for (const { id, range } of selections) {
    const hookForUnit = hooks.find(pick => pick.id === id);
    if (hookForUnit && repeatHook && !include && hookForUnit.ranges.some(([a, b]) => a < range[1] && b > range[0])) {
      repeatHook = false;
    }
    let addRange: TextRange[] = [range];
    if (include && hookForUnit && !repeatHook) {
      addRange = hookForUnit.ranges.reduce((current, hookRange) => editRanges(current, hookRange, false), addRange);
    }

    if (!include) {
      body = body.flatMap(pick => {
        if (pick.id !== id) return [pick];
        let nextRanges = editRanges(pick.ranges, range, false);
        if (hookForUnit && !repeatHook) {
          nextRanges = hookForUnit.ranges.reduce((current, hookRange) => editRanges(current, hookRange, false), nextRanges);
        }
        return nextRanges.length ? [{ id, ranges: nextRanges }] : [];
      });
      continue;
    }

    if (!addRange.length) continue;
    const matchingIndices: number[] = [];
    body.forEach((pick, idx) => {
      if (pick.id === id) matchingIndices.push(idx);
    });
    if (!matchingIndices.length) {
      const sourceIndex = clip.units.findIndex(unit => unit.id === id);
      const next = body.findIndex(pick => {
        const pickSource = clip.units.findIndex(unit => unit.id === pick.id);
        if (pickSource !== sourceIndex) return pickSource > sourceIndex;
        return (pick.ranges[0]?.[0] ?? 0) > addRange[0][0];
      });
      body.splice(next < 0 ? body.length : next, 0, { id, ranges: addRange });
    } else if (matchingIndices.length === 1) {
      const targetIndex = matchingIndices[0];
      let nextRanges = addRange.reduce((current, seg) => editRanges(current, seg, true), body[targetIndex].ranges);
      if (hookForUnit && !repeatHook) {
        nextRanges = hookForUnit.ranges.reduce((current, hookRange) => editRanges(current, hookRange, false), nextRanges);
      }
      body[targetIndex] = { id, ranges: nextRanges };
    } else {
      // Multiple split picks for this unit: merge into the closest/overlapping pick and strip overlap from siblings.
      let targetIndex = matchingIndices.find(idx =>
        body[idx].ranges.some(([a, b]) => a <= range[1] && b >= range[0]),
      );
      if (targetIndex === undefined) {
        targetIndex = matchingIndices[0];
      }
      body = body.flatMap((pick, idx) => {
        if (pick.id !== id) return [pick];
        if (idx === targetIndex) {
          let nextRanges = addRange.reduce((current, seg) => editRanges(current, seg, true), pick.ranges);
          if (hookForUnit && !repeatHook) {
            nextRanges = hookForUnit.ranges.reduce((current, hookRange) => editRanges(current, hookRange, false), nextRanges);
          }
          return nextRanges.length ? [{ id, ranges: nextRanges }] : [];
        }
        const trimmed = addRange.reduce((current, seg) => editRanges(current, seg, false), pick.ranges);
        return trimmed.length ? [{ id, ranges: trimmed }] : [];
      });
    }
  }
  return { body, repeatHook };
}

export function splitBodySelections(
  clip: Pick<TextClip, 'units' | 'body' | 'hook' | 'hookPicks' | 'repeatHook'>,
  selections: TextSelectionSpan[],
): { body: TextPick[]; repeatHook: boolean } {
  let body = clip.body.map(pick => ({ id: pick.id, ranges: pick.ranges.map(r => [r[0], r[1]] as TextRange) }));
  const repeatHook = clip.repeatHook;
  const hooks = allHookPicks(clip);
  for (const { id, range } of selections) {
    const [selStart, selEnd] = range;
    if (selEnd <= selStart) continue;
    let extractRanges: TextRange[] = [[selStart, selEnd]];
    const hookForUnit = hooks.find(pick => pick.id === id);
    if (hookForUnit && !repeatHook) {
      extractRanges = hookForUnit.ranges.reduce((current, hookRange) => editRanges(current, hookRange, false), extractRanges);
    }
    if (!extractRanges.length) continue;

    // Check if an existing pick already contains any part of extractRanges so we split in-place without jumping order.
    let inserted = false;
    const nextBody: TextPick[] = [];
    for (const pick of body) {
      if (pick.id !== id) {
        nextBody.push(pick);
        continue;
      }
      const touches = pick.ranges.some(([a, b]) => a < selEnd && b > selStart);
      if (!touches) {
        nextBody.push(pick);
        continue;
      }
      const remaining = extractRanges.reduce((current, seg) => editRanges(current, seg, false), pick.ranges);
      const before = remaining.filter(([, end]) => end <= selStart);
      const after = remaining.filter(([start]) => start >= selEnd);
      if (before.length) nextBody.push({ id, ranges: before });
      if (!inserted) {
        nextBody.push({ id, ranges: extractRanges });
        inserted = true;
      }
      if (after.length) nextBody.push({ id, ranges: after });
    }
    if (!inserted) {
      const sourceIndex = clip.units.findIndex(unit => unit.id === id);
      const insertAt = nextBody.findIndex(pick => {
        const pickSource = clip.units.findIndex(unit => unit.id === pick.id);
        if (pickSource !== sourceIndex) return pickSource > sourceIndex;
        return (pick.ranges[0]?.[0] ?? 0) > extractRanges[0][0];
      });
      nextBody.splice(insertAt < 0 ? nextBody.length : insertAt, 0, { id, ranges: extractRanges });
    }
    body = nextBody;
  }
  return { body, repeatHook };
}

export function readingOrder(clip: TextClip) {
  const units = new Map(clip.units.map(unit => [unit.id, unit]));
  const picks = [...allHookPicks(clip), ...clip.body];
  return picks.map((pick, i) => ({ position: i + 1, id: pick.id, text: textOf(units.get(pick.id)!, pick) }));
}

export function selectedTimeRange(
  clip: Pick<TextClip, 'units' | 'body' | 'hook' | 'hookPicks'>,
): { startMs: number; endMs: number; firstIndex: number; lastIndex: number } | null {
  if (!clip.units.length) return null;
  const selectedIds = new Set<string>();
  for (const pick of [...allHookPicks(clip), ...clip.body]) {
    if (pick.ranges.length > 0) selectedIds.add(pick.id);
  }
  if (!selectedIds.size) return null;
  let firstIndex = -1;
  let lastIndex = -1;
  clip.units.forEach((unit, index) => {
    if (!selectedIds.has(unit.id)) return;
    if (firstIndex < 0) firstIndex = index;
    lastIndex = index;
  });
  if (firstIndex < 0 || lastIndex < 0) return null;
  return {
    startMs: clip.units[firstIndex].startMs,
    endMs: clip.units[lastIndex].endMs,
    firstIndex,
    lastIndex,
  };
}

export function editRanges(ranges: TextRange[], [start, end]: TextRange, include: boolean): TextRange[] {
  if (!include) return ranges.flatMap(([a, b]) => {
    if (a >= end || b <= start) return [[a, b] as TextRange];
    return ([[a, start], [end, b]] as TextRange[]).filter(([lo, hi]) => lo < hi);
  });
  const merged: TextRange[] = [];
  for (const [a, b] of [...ranges, [start, end] as TextRange].sort((x, y) => x[0] - y[0])) {
    const last = merged.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(b, last[1]);
    else merged.push([a, b]);
  }
  return merged;
}

// Preserve the longest group already in source order (unit index + character start).
// Tie-break equal-length chains by keeping more characters in place so a shorter moved phrase is marked moved.
export function movedBodyIndices(clip: Pick<TextClip, 'units' | 'body'>): Set<number> {
  const positions = new Map(clip.units.map((unit, i) => [unit.id, i]));
  const charLen = (pick: TextPick) => pick.ranges.reduce((sum, [a, b]) => sum + Math.max(0, b - a), 0);
  const chainChars = (indices: number[]) => indices.reduce((sum, idx) => sum + charLen(clip.body[idx]), 0);
  const isBetter = (candidate: number[], current: number[]) =>
    candidate.length > current.length
    || (candidate.length === current.length && chainChars(candidate) > chainChars(current));
  const isBefore = (a: TextPick, b: TextPick) => {
    const posA = positions.get(a.id) ?? -1;
    const posB = positions.get(b.id) ?? -1;
    if (posA !== posB) return posA < posB;
    return (a.ranges[0]?.[0] ?? 0) < (b.ranges[0]?.[0] ?? 0);
  };
  const ordered: number[][] = [];
  let longest: number[] = [];
  for (const [i, pick] of clip.body.entries()) {
    let previous: number[] = [];
    for (let j = 0; j < i; j++) {
      if (isBefore(clip.body[j], pick) && isBetter(ordered[j], previous)) previous = ordered[j];
    }
    const chain = [...previous, i];
    ordered.push(chain);
    if (isBetter(chain, longest)) longest = chain;
  }
  const inPlace = new Set(longest);
  const moved = new Set<number>();
  clip.body.forEach((_, index) => {
    if (!inPlace.has(index)) moved.add(index);
  });
  return moved;
}

export function movedTextIds(clip: TextClip): Set<string> {
  const movedIndices = movedBodyIndices(clip);
  const ids = new Set<string>();
  clip.body.forEach((pick, index) => {
    if (movedIndices.has(index)) ids.add(pick.id);
  });
  return ids;
}

export function originalMarks(unit: TextUnit, clip: TextClip, moved: Set<string> | Set<number>) {
  const bodyEntries = clip.body
    .map((pick, index) => ({ pick, index }))
    .filter(({ pick }) => pick.id === unit.id);
  const hook = allHookPicks(clip).find(pick => pick.id === unit.id) ?? null;
  const bodyRanges = bodyEntries.flatMap(({ pick }) => pick.ranges.flat());
  const bounds = [...new Set([0, unit.text.length, ...bodyRanges, ...(hook?.ranges.flat() ?? [])])].sort((a, b) => a - b);
  return bounds.slice(1).map((end, i) => {
    const start = bounds[i];
    const isHook = hook?.ranges.some(([a, b]) => a <= start && b >= end);
    const matchingBody = bodyEntries.find(({ pick }) => pick.ranges.some(([a, b]) => a <= start && b >= end));
    const isMoved = matchingBody
      ? ((moved as Set<number>).has(matchingBody.index) || (moved as Set<string>).has(unit.id))
      : false;
    return {
      text: unit.text.slice(start, end),
      className: isHook
        ? (clip.repeatHook ? 'text-green text-underline' : 'text-green')
        : matchingBody
          ? (isMoved ? 'text-yellow text-underline' : 'text-purple')
          : '',
    };
  });
}

export function clipTime(ms: number, end = false) {
  const seconds = (end ? Math.ceil : Math.floor)(ms / 1000);
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
  return parts.map(value => String(value).padStart(2, '0')).join(':');
}

export function normalizeAnalysisRanges(ranges: TextAnalysisRange[]): TextAnalysisRange[] {
  if (!Array.isArray(ranges) || !ranges.length) throw new Error('请至少填写一段时间范围');
  const sorted = Array.from(ranges, (range, index) => {
    if (!range || !Number.isFinite(range.startMs) || range.startMs < 0
      || !Number.isFinite(range.endMs) || range.endMs <= range.startMs) {
      throw new Error(`第 ${index + 1} 段时间范围无效，起点须为非负时间，终点须晚于起点`);
    }
    return { startMs: range.startMs, endMs: range.endMs };
  }).sort((a, b) => a.startMs - b.startMs);

  const merged: TextAnalysisRange[] = [];
  for (const range of sorted) {
    const previous = merged.at(-1);
    if (previous && range.startMs <= previous.endMs) previous.endMs = Math.max(previous.endMs, range.endMs);
    else merged.push(range);
  }
  return merged;
}

export function formatAnalysisRanges(ranges?: TextAnalysisRange[]): string {
  return ranges?.length ? normalizeAnalysisRanges(ranges).map(({ startMs, endMs }) =>
    `${clipTime(startMs)}–${clipTime(endMs, true)}`).join('、') : '';
}

function parseClockMs(value: string): number {
  const time = value.trim();
  if (!/^(?:\d+:)?[0-5]?\d:[0-5]\d(?:\.\d{1,3})?$/.test(time)) {
    throw new Error(`时间格式无效「${time}」，请按 分:秒 或 时:分:秒 填写`);
  }
  const [whole, fraction = ''] = time.split('.');
  return whole.split(':').reduce((total, part) => total * 60 + Number(part), 0) * 1000
    + Number(fraction.padEnd(3, '0'));
}

export function parseFocusRangesInput(raw?: string): TextAnalysisRange[] | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const parts = trimmed.split(/[、,，;；\n]+/u).map(item => item.trim()).filter(Boolean);
  if (!parts.length) return undefined;
  const parsed = parts.map((segment, index) => {
    const match = segment.match(/^([0-9:.]+)\s*(?:-|–|—|~|～|至|到)\s*([0-9:.]+)$/u);
    if (!match) {
      throw new Error(`第 ${index + 1} 段重点时间格式无效「${segment}」，请按 12:00-25:00 填写`);
    }
    return { startMs: parseClockMs(match[1]), endMs: parseClockMs(match[2]) };
  });
  return normalizeAnalysisRanges(parsed);
}
