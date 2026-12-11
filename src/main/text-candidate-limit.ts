import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  DEFAULT_TEXT_MAX_CANDIDATES,
  normalizeTextMaxCandidates,
  TEXT_PROMPT_VERSION,
  TEXT_RULE_VERSION,
} from '../shared/text-selection';
import type { QualityCandidate } from './text-quality-gate';

export const MAX_TEXT_CANDIDATES = DEFAULT_TEXT_MAX_CANDIDATES;

export function buildTopCandidatesPrompt(limit = MAX_TEXT_CANDIDATES): string {
  const max = normalizeTextMaxCandidates(limit);
  return `你负责最终文字选稿的相对择优排序。以下候选已通过原文复审；不要再次逐条编稿。每场最终最多生成${max}条，按观看价值、观点/故事的分量、论证完整度、受众共鸣与彼此独立性，从中挑最值得做的最多${max}条，按优先级返回编号。先判断选题本身是否值得做，不能用漂亮标题或流畅稿件代替选题价值。不是取前${max}条，也不为凑满而保留弱题；可以少于${max}。不要把同一论证的不同标题占满名额，题材不同不是保留的充分理由。绝不追求三角色均衡或配比，完全按内容质量与当前老师自身规则偏好排序；优先保留展开充分的扎实片段，避免为了凑数保留太短没讲透的半成品。如果 context.sessionTopic 或 context.focusRanges 有值，同等质量时优先命中关注主题或重点时间段的候选；范围外和题外的优质内容照常比较，不设硬性配额也不排斥。context 为本场主题、重点时间段、全局与当前老师规则、用户反馈，只参考选题尺度，不可搬用旧例事实。只返回JSON {"selected":[1,2]}，编号必须来自输入，互不重复。`;
}

export const topSixPrompt = buildTopCandidatesPrompt(MAX_TEXT_CANDIDATES);

export async function chooseTopSix<T extends QualityCandidate>(
  candidates: T[],
  call: (prompt: string, input: unknown) => Promise<unknown>,
  cache?: { get: (key: string) => unknown; set: (key: string, value: unknown) => void },
  context?: unknown,
  reviewSmallSet = false,
  maxCandidates = MAX_TEXT_CANDIDATES,
): Promise<T[]> {
  const limit = normalizeTextMaxCandidates(maxCandidates);
  if (!candidates.length || (!reviewSmallSet && candidates.length <= limit)) return candidates;
  const prompt = buildTopCandidatesPrompt(limit);
  const key = createHash('sha256').update(JSON.stringify({
    ruleVersion: TEXT_RULE_VERSION,
    promptVersion: TEXT_PROMPT_VERSION,
    maxCandidates: limit,
    policy: prompt,
    candidates,
    context,
  })).digest('hex');
  const schema = z.object({ selected: z.array(z.number().int().min(1).max(candidates.length)).max(limit) });
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw = (attempt === 0 ? cache?.get(key) : undefined) ?? await call(
      prompt + (attempt ? `\n上次编号或数量不合格，必须最多${limit}个且不重复。` : ''),
      { candidates: candidates.map((candidate, i) => ({ number: i + 1, ...candidate })), context },
    );
    try {
      const { selected } = schema.parse(raw);
      if (new Set(selected).size !== selected.length) throw new Error('重复编号');
      cache?.set(key, { selected });
      return selected.map(id => candidates[id - 1]);
    } catch (error) {
      if (attempt === 1) throw new Error(`最终择优排序未返回最多${limit}个有效编号，已停止编稿，避免继续消耗`, { cause: error });
    }
  }
  return [];
}
