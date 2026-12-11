import { createHash } from 'node:crypto';
import { compareTextBody, finalVersionMatches } from '../shared/text-behavior';
import { allHookPicks, readingOrder, textOf } from '../shared/text-selection';
import type { TextClip, TextEdit, TextJob, TextLearningExample, TextLearningSummary, TextPick } from '../shared/text-selection';
import { canonicalTeacherKey, type TeacherAccountIdentity } from '../shared/teacher-matching';

export const MAX_TEXT_LEARNING_CONTEXT_CHARS = 4000;

export function editSnapshot({ title, hook, hookPicks, repeatHook, body }: TextEdit): TextEdit {
  return structuredClone({
    title,
    hook,
    ...(hookPicks?.length ? { hookPicks } : {}),
    repeatHook,
    body,
  });
}

const rules = {
  hook: '开头直接说清对象和问题，删去点题前的寒暄或铺垫。',
  filler: '可去掉不影响语义的口癖和称呼，保留疑问、语气和限定。',
  repeat: '同义重复只留能补充条件、理由或例子的一处。',
};

type Rule = keyof typeof rules;
const normalize = (value: string) => value.replace(/[\p{P}\p{Z}\s]/gu, '');
const filler = /^(?:家长朋友们|各位家长|朋友们|大家好|对吧|是吧|对不对|是不是|就是说|然后呢|嗯|啊|呃)+$/;

function removedText(clip: TextClip, before: TextEdit, after: TextEdit): string[] {
  const afterRanges = new Map<string, TextPick['ranges']>();
  for (const pick of [...after.body, ...allHookPicks(after)]) {
    afterRanges.set(pick.id, [...(afterRanges.get(pick.id) ?? []), ...pick.ranges]);
  }
  const units = new Map(clip.units.map(unit => [unit.id, unit.text]));
  return [...before.body, ...allHookPicks(before)].flatMap(pick => {
    const text = units.get(pick.id) ?? '';
    const kept = (afterRanges.get(pick.id) ?? []).sort((a, b) => a[0] - b[0]);
    return pick.ranges.flatMap(([start, end]) => {
      const removed: string[] = [];
      let cursor = start;
      for (const [left, right] of kept) {
        if (right <= cursor || left >= end) continue;
        if (left > cursor) removed.push(text.slice(cursor, left));
        cursor = Math.min(end, right);
      }
      if (cursor < end) removed.push(text.slice(cursor, end));
      return removed.map(normalize).filter(Boolean);
    });
  });
}

function sameReplay(job: TextJob) {
  const parsed = new URL(job.url);
  const identity = job.source === 'qianwen' ? parsed.href : parsed.origin + parsed.pathname;
  return createHash('sha256').update(identity).digest('hex');
}

function sampleFor(job: TextJob, clip: TextClip) {
  if (!clip.initialEdit) return undefined;
  const explicitFinal = clip.confirmedFinal;
  if (explicitFinal && !finalVersionMatches(clip)) return undefined;
  const final = explicitFinal ? { edit: explicitFinal.edit, teacher: explicitFinal.teacher, exportedAt: explicitFinal.confirmedAt } : clip.learning;
  if (!final || (!explicitFinal && JSON.stringify(clip.initialEdit) === JSON.stringify(final.edit))) return undefined;
  const before = clip.initialEdit;
  const after = final.edit;
  const unitsById = new Map(clip.units.map(unit => [unit.id, unit]));
  const hookTextOf = (edit: TextEdit) => allHookPicks(edit)
    .map(pick => {
      const unit = unitsById.get(pick.id);
      return unit ? textOf(unit, pick) : '';
    })
    .join('');
  const delivered = readingOrder({ ...clip, ...after });
  const beforeHook = hookTextOf(before);
  const afterHook = hookTextOf(after);
  const removed = removedText(clip, before, after);
  const kept = delivered.map(part => normalize(part.text));
  const signals: Rule[] = [];
  const hookBody = normalize(afterHook);
  const originalHook = normalize(beforeHook);
  if (hookBody.length >= 6 && originalHook.endsWith(hookBody) && filler.test(originalHook.slice(0, -hookBody.length))) signals.push('hook');
  if (removed.some(text => filler.test(text))) signals.push('filler');
  if (removed.some(text => text.length >= 8 && kept.some(other => other.includes(text)))) signals.push('repeat');
  return {
    replay: sameReplay(job), teacher: final.teacher.trim().normalize(), exportedAt: final.exportedAt,
    topic: clip.name, signals,
    key: sameReplay(job) + ':' + clip.units[0]?.startMs + ':' + clip.units.at(-1)?.endMs,
    body: compareTextBody(clip, before, after),
    confirmation: explicitFinal ? `已记住改法 v${explicitFinal.revision}` : undefined,
    note: explicitFinal?.note,
    fillers: [...new Set(removed.filter(text => text.length <= 8 && filler.test(text)))],
    hook: beforeHook !== afterHook ? { before: beforeHook, after: afterHook } : undefined,
    title: before.title !== after.title ? { before: before.title, after: after.title } : undefined,
  };
}

function grams(text: string) {
  const characters = [...normalize(text)];
  return new Set(characters.slice(1).map((char, index) => characters[index] + char));
}

export type TextLearningSample = NonNullable<ReturnType<typeof sampleFor>>;
type Sample = TextLearningSample;

export function listAllTextLearningSamples(
  jobs: TextJob[],
  retained: TextLearningSample[] = [],
): TextLearningSample[] {
  const current = jobs.flatMap(item => item.clips.flatMap(clip => {
    const sample = sampleFor(item, clip);
    return sample ? [sample] : [];
  }));
  const combined = [...current, ...retained].sort((a, b) => b.exportedAt.localeCompare(a.exportedAt));
  const deduped = new Set<string>();
  return combined.filter(sample => {
    const key = editFeedbackKey(sample);
    if (deduped.has(key)) return false;
    deduped.add(key);
    return true;
  });
}

export function confirmedTextLearningSamples(job: TextJob): TextLearningSample[] {
  return job.clips.flatMap(clip => {
    if (!clip.confirmedFinal) return [];
    const sample = sampleFor(job, clip);
    return sample?.confirmation ? [sample] : [];
  });
}

const replayCount = (samples: Sample[]) => new Set(samples.map(sample => sample.replay)).size;

function teacherKeyOf(teacher: string | undefined, accounts: TeacherAccountIdentity[]): string {
  return canonicalTeacherKey(teacher, accounts);
}

function teacherCount(samples: Sample[], accounts: TeacherAccountIdentity[]) {
  return new Set(samples.map(sample => teacherKeyOf(sample.teacher, accounts)).filter(Boolean)).size;
}

const allRules = Object.keys(rules) as Rule[];

function generalRules(samples: Sample[], accounts: TeacherAccountIdentity[]) {
  return allRules.filter(rule => {
    const supporting = samples.filter(sample => teacherKeyOf(sample.teacher, accounts) && sample.signals.includes(rule));
    return teacherCount(supporting, accounts) >= 2 && replayCount(supporting) >= 2;
  });
}

/**
 * Continuously distill ALL historical confirmation notes across every replay so earlier
 * human guidance is never silently dropped when newer replays arrive.
 */
function distillHistoricalNotes(samples: Sample[]): string[] {
  const groups = new Map<string, { text: string; count: number; latestAt: string }>();
  for (const sample of samples) {
    const rawNote = sample.note?.trim();
    if (!rawNote) continue;
    const key = normalize(rawNote);
    if (!key) continue;
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      if (sample.exportedAt > existing.latestAt) {
        existing.latestAt = sample.exportedAt;
        existing.text = rawNote;
      }
    } else {
      groups.set(key, { text: rawNote, count: 1, latestAt: sample.exportedAt });
    }
  }
  return [...groups.values()]
    .sort((a, b) => b.count - a.count || b.latestAt.localeCompare(a.latestAt))
    .slice(0, 8)
    .map(item => {
      const compact = item.text.length > 90 ? `${item.text.slice(0, 89)}…` : item.text;
      return item.count > 1 ? `历史改稿要点（累计 ${item.count} 次）：${compact}` : `历史改稿要点：${compact}`;
    });
}

function compactBodySummary(body: NonNullable<TextLearningExample['body']>): string {
  const removedCount = body.changes.filter(c => c.removed.length).length;
  const addedCount = body.changes.filter(c => c.added.length).length;
  const movedCount = body.changes.filter(c => c.moved).length;
  const keyDiffs = body.changes
    .filter(c => c.removed.length || c.added.length || c.toHook?.length || c.fromHook?.length || c.moved)
    .slice(0, 2)
    .map(c => {
      const parts: string[] = [];
      if (c.removed.length) parts.push(`删「${c.removed.join('、').slice(0, 48)}」`);
      if (c.added.length) parts.push(`补「${c.added.join('、').slice(0, 48)}」`);
      if (c.moved) parts.push('调序');
      return parts.join('，');
    })
    .filter(Boolean);
  return `初稿${body.before.length}段→改后${body.after.length}段（删${removedCount}处/补${addedCount}处/调序${movedCount}处）${keyDiffs.length ? '：' + keyDiffs.join('；') : ''}`;
}

function compactExampleForPrompt(example: TextLearningExample): TextLearningExample {
  return {
    topic: example.topic.slice(0, 80),
    title: example.title
      ? { before: example.title.before.slice(0, 60), after: example.title.after.slice(0, 60) }
      : undefined,
    hook: example.hook
      ? { before: example.hook.before.slice(0, 90), after: example.hook.after.slice(0, 90) }
      : undefined,
    bodySummary: example.body ? compactBodySummary(example.body) : example.bodySummary?.slice(0, 220),
    confirmation: example.confirmation,
    note: example.note?.slice(0, 120),
  };
}

function teacherExperience(samples: Sample[], general: Rule[], topic = '') {
  const personalRules = allRules
    .filter(rule => !general.includes(rule) && replayCount(samples.filter(sample => sample.signals.includes(rule))) >= 2)
    .map(rule => rules[rule]);
  const habitualFillers = [...new Set(samples.flatMap(sample => sample.fillers))]
    .filter(text => replayCount(samples.filter(sample => sample.fillers.includes(text))) >= 2)
    .slice(0, 4);
  if (habitualFillers.length) {
    personalRules.push(`这位老师多次删掉口癖「${habitualFillers.join('」「')}」。用作口癖时可去掉，影响语义时保留。`);
  }
  personalRules.push(...distillHistoricalNotes(samples));
  const useHooks = replayCount(samples.filter(sample => sample.hook)) >= 2;
  const useTitles = replayCount(samples.filter(sample => sample.title)) >= 2;
  const topicGrams = grams(topic);
  const ranked = samples
    .filter(sample => sample.body || (useHooks && sample.hook) || (useTitles && sample.title) || sample.note)
    .map(sample => ({
      sample,
      match: [...grams(sample.topic + (sample.note ?? ''))].filter(gram => topicGrams.has(gram)).length,
    }))
    .sort((a, b) => b.match - a.match || b.sample.exportedAt.localeCompare(a.sample.exportedAt));
  const examples: TextLearningExample[] = ranked
    .filter(({ sample }, index) => ranked.findIndex(item => item.sample.key === sample.key) === index)
    .slice(0, 4)
    .map(({ sample }) => ({
      topic: sample.topic,
      hook: sample.body || useHooks ? sample.hook : undefined,
      title: sample.body || useTitles ? sample.title : undefined,
      body: sample.body,
      confirmation: sample.confirmation,
      note: sample.note,
    }));
  return { replays: replayCount(samples), rules: personalRules, examples };
}

export function editFeedbackKey(sample: Pick<TextLearningSample, 'key' | 'confirmation' | 'exportedAt'>): string {
  return `edit:${sample.key}:${sample.confirmation ?? 'auto'}`;
}

export function buildTextLearning(
  jobs: TextJob[],
  job?: TextJob,
  topic = '',
  retained: TextLearningSample[] = [],
  accounts: TeacherAccountIdentity[] = [],
  excludedFeedbackKeys?: ReadonlySet<string>,
) {
  const current = jobs.flatMap(item => item.clips.flatMap(clip => {
    const sample = sampleFor(item, clip);
    return sample ? [sample] : [];
  }));
  // Keep ALL confirmed / historical samples (deduplicated by key+confirmation, newest first)
  // so earlier teacher feedback is always included in distilled rules instead of truncated at 80.
  const combined = [...current, ...retained].sort((a, b) => b.exportedAt.localeCompare(a.exportedAt));
  const dedupedKeys = new Set<string>();
  const samples = combined.filter(sample => {
    if (excludedFeedbackKeys?.has(editFeedbackKey(sample))) return false;
    const dedupeKey = `${sample.key}:${sample.confirmation ?? 'auto'}:${sample.exportedAt}`;
    if (dedupedKeys.has(dedupeKey)) return false;
    dedupedKeys.add(dedupeKey);
    return true;
  });

  const history = job ? samples.filter(sample => sample.replay !== sameReplay(job) || sample.confirmation) : samples;
  const knownHistory = history.filter(sample => Boolean(teacherKeyOf(sample.teacher, accounts)));
  const general = generalRules(knownHistory, accounts);

  const teacherDisplayByKey = new Map<string, string>();
  for (const account of accounts) {
    const key = teacherKeyOf(account.name, accounts);
    if (key && !teacherDisplayByKey.has(key)) teacherDisplayByKey.set(key, account.name.trim());
  }
  for (const item of jobs) {
    const key = teacherKeyOf(item.teacher, accounts);
    if (key && !teacherDisplayByKey.has(key)) teacherDisplayByKey.set(key, item.teacher!.trim().normalize());
  }
  for (const sample of knownHistory) {
    const key = teacherKeyOf(sample.teacher, accounts);
    if (key && !teacherDisplayByKey.has(key)) teacherDisplayByKey.set(key, sample.teacher);
  }

  const summary: TextLearningSummary = {
    replays: replayCount(history),
    confirmedFinals: knownHistory.filter(sample => sample.confirmation).length,
    general: {
      teachers: teacherCount(knownHistory, accounts),
      replays: replayCount(knownHistory),
      rules: general.map(rule => rules[rule]),
    },
    teachers: [...teacherDisplayByKey.entries()].map(([key, displayName]) => ({
      teacher: displayName,
      ...teacherExperience(knownHistory.filter(sample => teacherKeyOf(sample.teacher, accounts) === key), general),
    })).sort((a, b) => b.replays - a.replays || a.teacher.localeCompare(b.teacher, 'zh-CN')),
  };

  const targetTeacherKey = teacherKeyOf(job?.teacher, accounts);
  const targetTeacherDisplay = (targetTeacherKey && teacherDisplayByKey.get(targetTeacherKey)) || job?.teacher?.trim().normalize();
  const personal = targetTeacherKey
    ? teacherExperience(knownHistory.filter(sample => teacherKeyOf(sample.teacher, accounts) === targetTeacherKey), general, topic)
    : undefined;

  const learningBoundary = '已记住的改法来自全量历史归并精炼，随新反馈持续更新；只参考改稿规律与取舍尺度，不照搬旧例事实。';
  const baseGeneralRules = summary.general.rules;
  let teacherExperienceForRequest: {
    teacher: string;
    totalReplays: number;
    rules: string[];
    examples: TextLearningExample[];
  } | undefined;

  if (targetTeacherDisplay && personal && (personal.rules.length || personal.examples.length)) {
    const distilledRules: string[] = [];
    const basePayload = () => ({
      generalRules: baseGeneralRules,
      teacherExperience: {
        teacher: targetTeacherDisplay,
        totalReplays: personal.replays,
        rules: distilledRules,
        examples: [] as TextLearningExample[],
      },
      learningBoundary,
    });
    // Priority 1: long-term distilled rules & recurring notes (never crowded out by raw examples)
    for (const rule of personal.rules) {
      distilledRules.push(rule);
      if (JSON.stringify(basePayload()).length > MAX_TEXT_LEARNING_CONTEXT_CHARS - 800 && distilledRules.length > 1) {
        distilledRules.pop();
        break;
      }
    }
    // Priority 2: compact topic-relevant examples fitting inside the 4,000-char dynamic budget
    const compactExamples: TextLearningExample[] = [];
    for (const example of personal.examples) {
      const compact = compactExampleForPrompt(example);
      const nextPayload = {
        generalRules: baseGeneralRules,
        teacherExperience: {
          teacher: targetTeacherDisplay,
          totalReplays: personal.replays,
          rules: distilledRules,
          examples: [...compactExamples, compact],
        },
        learningBoundary,
      };
      if (JSON.stringify(nextPayload).length <= MAX_TEXT_LEARNING_CONTEXT_CHARS) {
        compactExamples.push(compact);
      }
    }
    teacherExperienceForRequest = {
      teacher: targetTeacherDisplay,
      totalReplays: personal.replays,
      rules: distilledRules,
      examples: compactExamples,
    };
  }

  const context = baseGeneralRules.length || teacherExperienceForRequest
    ? { generalRules: baseGeneralRules, teacherExperience: teacherExperienceForRequest, learningBoundary }
    : undefined;
  return { summary, context };
}
