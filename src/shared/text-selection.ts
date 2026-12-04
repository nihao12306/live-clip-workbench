export type TextRange = [start: number, end: number];
export type TextAnalysisRange = { startMs: number; endMs: number };
export const TEXT_RULE_VERSION = 'v0.1.80';
export const TEXT_PROMPT_VERSION = 'v0.1.80-prompt-v1';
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
export type TextEdit = { title: string; hook: TextPick | null; repeatHook: boolean; body: TextPick[] };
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

export function readingOrder(clip: TextClip) {
  const units = new Map(clip.units.map(unit => [unit.id, unit]));
  const picks = clip.hook ? [clip.hook, ...clip.body] : clip.body;
  return picks.map((pick, i) => ({ position: i + 1, id: pick.id, text: textOf(units.get(pick.id)!, pick) }));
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

// Preserve the longest group already in source order. The other picks are moves.
export function movedTextIds(clip: TextClip): Set<string> {
  const positions = new Map(clip.units.map((unit, i) => [unit.id, i]));
  const ordered: string[][] = [];
  let longest: string[] = [];
  for (const [i, pick] of clip.body.entries()) {
    let previous: string[] = [];
    for (let j = 0; j < i; j++) {
      if (positions.get(clip.body[j].id)! < positions.get(pick.id)! && ordered[j].length > previous.length) previous = ordered[j];
    }
    const chain = [...previous, pick.id];
    ordered.push(chain);
    if (chain.length > longest.length) longest = chain;
  }
  const inPlace = new Set(longest);
  return new Set(clip.body.filter(pick => !inPlace.has(pick.id)).map(pick => pick.id));
}

export function originalMarks(unit: TextUnit, clip: TextClip, moved: Set<string>) {
  const body = clip.body.find(pick => pick.id === unit.id);
  const hook = clip.hook?.id === unit.id ? clip.hook : null;
  const bounds = [...new Set([0, unit.text.length, ...(body?.ranges.flat() ?? []), ...(hook?.ranges.flat() ?? [])])].sort((a, b) => a - b);
  return bounds.slice(1).map((end, i) => {
    const start = bounds[i];
    const isHook = hook?.ranges.some(([a, b]) => a <= start && b >= end);
    const isBody = body?.ranges.some(([a, b]) => a <= start && b >= end);
    return { text: unit.text.slice(start, end), className: isHook ? (clip.repeatHook ? 'text-green text-underline' : 'text-green')
      : isBody ? (moved.has(unit.id) ? 'text-yellow text-underline' : 'text-purple') : '' };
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
