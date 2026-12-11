import type { AccountProfile } from '../shared/types';
import { canonicalTeacherKey, findMatchingTeacherAccount } from '../shared/teacher-matching';
import { buildTextLearning, type TextLearningSample } from './text-learning';
import { savedTopicDisposition, savedTopicQuality } from '../shared/text-selection';
import type { TextJob, TopicFeedbackRef } from '../shared/text-selection';

export type RejectedTopicSpan = { startMs: number; endMs: number; unitIds?: string[]; reason: string };

function replayIdentity(url: string) {
  const source = new URL(url);
  return /qianwen|tongyi/.test(source.hostname) ? source.href : source.origin + source.pathname;
}

function normalizeReasonKey(text: string): string {
  return text.replace(/[\p{P}\p{Z}\s]/gu, '').toLowerCase();
}

function distillTopicFeedbackPatterns(
  items: Array<{ verdict: string; reason: string; topic: string; latestAt: string }>,
): Array<{ verdict: string; summary: string; count: number; sampleTopics: string[] }> {
  const groups = new Map<string, { verdict: string; summary: string; count: number; latestAt: string; topics: string[] }>();
  for (const item of items) {
    if (item.verdict === 'adopted') continue;
    const key = `${item.verdict}:${normalizeReasonKey(item.reason)}`;
    if (!normalizeReasonKey(item.reason)) continue;
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      if (item.latestAt > existing.latestAt) {
        existing.latestAt = item.latestAt;
        existing.summary = item.reason;
      }
      if (item.topic && !existing.topics.includes(item.topic) && existing.topics.length < 2) {
        existing.topics.push(item.topic);
      }
    } else {
      groups.set(key, {
        verdict: item.verdict,
        summary: item.reason,
        count: 1,
        latestAt: item.latestAt,
        topics: item.topic ? [item.topic] : [],
      });
    }
  }
  return [...groups.values()]
    .sort((a, b) => b.count - a.count || b.latestAt.localeCompare(a.latestAt))
    .slice(0, 12)
    .map(group => ({
      verdict: group.verdict,
      summary: group.summary.length > 90 ? `${group.summary.slice(0, 89)}…` : group.summary,
      count: group.count,
      sampleTopics: group.topics,
    }));
}

export function topicFeedbackKey(teacherKey: string, replay: string, startMs?: number, endMs?: number, verdict?: string): string {
  return `topic:${teacherKey}:${replay}:${startMs ?? 0}:${endMs ?? 0}:${verdict ?? 'unknown'}`;
}

/** Human topic judgements are examples, never inferred from model approvals or exports. */
export function buildSelectionLearning(
  jobs: TextJob[],
  job: TextJob,
  topic = '',
  accounts: AccountProfile[] = [],
  selectedFeedback?: (refs: TopicFeedbackRef[], rejectedSpans: RejectedTopicSpan[]) => void,
  retained: TextLearningSample[] = [],
  excludedFeedbackKeys?: ReadonlySet<string>,
) {
  const fullTextExperience = buildTextLearning(jobs, job, topic, retained, accounts, excludedFeedbackKeys).context;
  const textExperience = fullTextExperience
    ? {
        ...fullTextExperience,
        teacherExperience: fullTextExperience.teacherExperience
          ? {
              ...fullTextExperience.teacherExperience,
              examples: fullTextExperience.teacherExperience.examples.map(example => ({
                ...example,
                body: undefined,
              })),
            }
          : undefined,
      }
    : undefined;

  const account = findMatchingTeacherAccount(job.teacher, accounts);
  const teacherKey = canonicalTeacherKey(job.teacher, accounts);
  const profile = account?.sampleLearning?.profile;
  const accountReference = account && (account.audience?.trim() || account.selectionPrinciples?.trim() || account.preferenceSummary?.trim() || profile)
    ? {
        teacher: account.name,
        audience: account.audience,
        preferenceSummary: account.preferenceSummary,
        selectionPrinciples: account.selectionPrinciples,
        samplePatterns: profile
          ? {
              summary: profile.summary,
              audienceSignals: profile.audienceSignals,
              evidenceSignals: profile.evidenceSignals,
              hookPatterns: profile.hookPatterns,
              avoidPatterns: profile.avoidPatterns,
              recommendationPatterns: profile.recommendationPatterns,
            }
          : undefined,
        boundary: '来自明确匹配的老师账号规则与样片模式，不代表用户认可了当前候选；只参考模式与偏好，不能复用旧事实，不能跨老师套用。',
      }
    : undefined;

  const candidates = jobs.flatMap(item => item.clips.flatMap(clip => {
    const quality = savedTopicQuality(clip);
    const disposition = savedTopicDisposition(clip);
    const explicit = quality ?? disposition;
    const incomplete = quality && disposition?.verdict === 'incomplete' ? disposition : undefined;
    // Planning decisions are recorded, but never treated as negative topic quality.
    const exported = item.deliveries
      ?.filter(delivery => delivery.clipId === clip.id)
      .sort((a, b) => (b.exportedAt ?? '').localeCompare(a.exportedAt ?? ''))[0];
    const cleared = clip.topicFeedbackHistory?.at(-1);
    const feedback = explicit ?? (cleared?.verdict === 'cleared' && (!exported?.exportedAt || cleared.updatedAt >= exported.exportedAt)
      ? cleared
      : exported
        ? {
            verdict: 'adopted' as const,
            reason: '用户曾导出采用，仅记录采用事实，不等于明确评价选题优质',
            teacher: exported.teacher,
            updatedAt: exported.exportedAt ?? '1970-01-01T00:00:00Z',
          }
        : undefined);
    if (!feedback?.reason.trim()) return [];
    const replay = replayIdentity(item.url);
    const startMs = clip.units[0]?.startMs;
    const endMs = clip.units.at(-1)?.endMs;
    const rawTeacher = feedback.teacher.trim().normalize();
    return [{
      teacher: rawTeacher,
      teacherKey: canonicalTeacherKey(rawTeacher, accounts),
      replay,
      key: replay + ':' + startMs + ':' + endMs,
      startMs,
      endMs,
      unitIds: clip.units.map(unit => unit.id),
      topic: clip.name,
      title: clip.title,
      verdict: feedback.verdict,
      reason: feedback.reason,
      completenessNote: incomplete?.reason,
      latestAt: [feedback.updatedAt, incomplete?.updatedAt ?? ''].sort().at(-1)!,
      refs: [explicit, incomplete].flatMap(record => record ? [{ jobId: item.id, clipId: clip.id, updatedAt: record.updatedAt }] : []),
    }];
  })).sort((a, b) => b.latestAt.localeCompare(a.latestAt));

  const seen = new Set<string>();
  const unique = candidates.filter(item => {
    const fbKey = topicFeedbackKey(item.teacherKey, item.replay, item.startMs, item.endMs, item.verdict);
    if (excludedFeedbackKeys?.has(fbKey)) return false;
    const key = item.teacherKey + ':' + item.key;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).filter(sample => !['duplicate', 'deferred', 'cleared'].includes(sample.verdict));

  const grams = (text: string) => new Set([...text].slice(1).map((char, i) => text[i] + char));
  const query = grams(topic);
  const rank = (items: typeof unique) => items
    .map(sample => ({
      sample,
      score: [...grams(sample.topic + sample.reason)].filter(g => query.has(g)).length,
    }))
    .sort((a, b) => b.score - a.score)
    .map(({ sample }) => sample);

  const example = (sample: typeof unique[number]) => ({
    teacher: sample.teacher,
    topic: sample.topic,
    title: sample.title,
    verdict: sample.verdict,
    reason: sample.reason,
    completenessNote: sample.completenessNote,
    scope: sample.verdict === 'incomplete'
      ? '本场原文完整性；题目本身可有价值，不得当作题材负评'
      : sample.verdict === 'adopted'
        ? '采用事实，弱参考，不是明确质量认可'
        : '选题质量的明确反馈',
  });

  const currentReplay = replayIdentity(job.url);
  const matchingExamples = unique.filter(s =>
    teacherKey ? s.teacherKey === teacherKey : !s.teacherKey && s.replay === currentReplay,
  );
  // Distill ALL historical feedbacks into recurring patterns so earlier feedback is never lost!
  const distilledPatterns = distillTopicFeedbackPatterns(matchingExamples);
  const personal = rank(matchingExamples).slice(0, 6);
  const otherTeachers = unique.filter(s => s.teacherKey && s.teacherKey !== teacherKey);
  const crossTeacher = new Set(otherTeachers.map(s => s.teacherKey)).size >= 2
    && new Set(otherTeachers.map(s => s.replay)).size >= 2
    ? rank(otherTeachers).slice(0, 4)
    : [];

  selectedFeedback?.(
    [...personal, ...crossTeacher].flatMap(sample => sample.refs),
    matchingExamples.flatMap(sample => {
      if (sample.replay !== currentReplay || sample.startMs === undefined || sample.endMs === undefined) return [];
      const reason = sample.verdict === 'bad' || sample.verdict === 'incomplete' ? sample.reason : sample.completenessNote;
      return reason ? [{ startMs: sample.startMs, endMs: sample.endMs, unitIds: sample.unitIds, reason }] : [];
    }),
  );

  const selectionFeedback = personal.length || crossTeacher.length || distilledPatterns.length
    ? {
        distilledPatterns,
        teacherExamples: personal.map(example),
        crossTeacherExamples: crossTeacher.map(example),
        boundary: 'distilledPatterns 汇总了该老师全量历史反馈的高频规律（随新反馈持续精炼，早期反馈不会丢失）；teacherExamples 为与本场最相关的具体案例。未采用的排期/重复原因不参与质量学习；不同老师不得跨账号混用偏好。',
      }
    : undefined;
  return textExperience || selectionFeedback || accountReference
    ? { textExperience, selectionFeedback, accountReference }
    : undefined;
}
