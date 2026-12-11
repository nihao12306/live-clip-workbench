import { describe, expect, it, vi } from 'vitest';
import { TextWorkbench } from '../src/main/text-workbench';
import { identifyTextSource } from '../src/main/text-sources';
import { formatAnalysisRanges, normalizeAnalysisRanges, type TextAnalysisRange, type TextUnit } from '../src/shared/text-selection';
import type { AccountProfile } from '../src/shared/types';

const url = 'https://tingwu.aliyun.com/doc/transcripts/reslice';
const range = (startMs: number, endMs: number) => ({ startMs, endMs });
const cue = (startMs: number, endMs: number) => ({ startMs, endMs, text: `第 ${startMs} 毫秒的原话。` });
const ids = (units: TextUnit[]) => units.map(unit => unit.id);
const nomination = (startId: string, endId: string, name = startId) => ({
  name, startId, endId, topicValue: '有明确取舍', completeness: '有解释和结论',
});
const assemblyRequest = { startId: 'S1', endId: 'S2', reason: 'missing', value: '有明确取舍', gap: '缺少应用条件' };
const isScan = (prompt: string) => prompt.startsWith('你是直播短视频选题编辑');
const isAssembly = (prompt: string) => prompt.startsWith('你是直播切片编辑');
const isReview = (prompt: string) => prompt.startsWith('你是直播短视频选题主编');
const isRanking = (prompt: string) => prompt.startsWith('你负责最终文字选稿');

function approve(prompt: string, input: any) {
  if (isReview(prompt)) return { decisions: input.candidates.map((entry: any) => ({
    number: entry.number, promise: entry.name, watchReason: '有明确取舍', valueType: 'decision',
    watchValue: true, standalone: true, complete: true, coreQuestion: entry.name, conclusion: '有条件的结论',
    reason: '原文提供条件和理由', duplicateOf: null, crossSpanJustified: entry.crossSpan ? true : undefined,
    evidence: entry.units.map((unit: TextUnit) => ({ id: unit.id, quote: unit.text })), feedbackMatch: null,
  })) };
  if (isRanking(prompt)) return { selected: input.candidates.slice(0, 6).map((entry: { number: number }) => entry.number) };
  return { titles: [{ text: input.candidate.name }], hooks: [{ id: input.units[0].id }], selectedHook: 0, body: [{ id: input.units.at(-1).id }] };
}

function fixture(parts: Array<Omit<TextUnit, 'id'>>, select: (prompt: string, input: any) => Promise<unknown>,
  accounts: AccountProfile[] = []) {
  const state = new Map<string, unknown>();
  const database = { getSetting: <T>(key: string, fallback: T) => (structuredClone(state.get(key)) as T | undefined) ?? fallback,
    setSetting: (key: string, value: unknown) => { state.set(key, structuredClone(value)); }, listAccounts: () => accounts };
  const source = { identify: identifyTextSource, readTranscript: vi.fn(async () => ({ parts, cues: true })) };
  const model = { textSelection: vi.fn(select) };
  const app = new TextWorkbench(database, source, model);
  const find = (id: string) => app.list().find(job => job.id === id)!;
  const ready = async (id: string) => {
    await vi.waitFor(() => expect(find(id)?.status).not.toBe('running'));
    if (find(id)?.status !== 'ready') throw new Error(find(id)?.message ?? '未生成场次');
    return find(id);
  };
  return { app, database, source, model, state, ready, find };
}

describe('文字选稿时间范围', () => {
  it('排序并合并重叠、内含和首尾相接的范围，保留不相接的范围', () => {
    const ranges = [range(4200000, 7200000), range(1800000, 2700000), range(0, 1800000),
      range(60000, 120000), range(1200000, 2400000)];
    const original = structuredClone(ranges);
    expect(normalizeAnalysisRanges(ranges)).toEqual([range(0, 2700000), range(4200000, 7200000)]);
    expect(ranges).toEqual(original);
    expect(formatAnalysisRanges(ranges)).toBe('00:00–45:00、01:10:00–02:00:00');
    expect(formatAnalysisRanges()).toBe('');
    expect(formatAnalysisRanges([])).toBe('');
  });

  it('拒绝空数组、无效对象和无效边界', () => {
    for (const invalid of [undefined, null, {}, []]) {
      expect(() => normalizeAnalysisRanges(invalid as TextAnalysisRange[])).toThrow('请至少填写一段时间范围');
    }
    for (const invalid of [null, {}, range(-1, 1000), range(1, 1), range(2, 1), range(NaN, 1), range(0, Infinity)]) {
      expect(() => normalizeAnalysisRanges([range(0, 1000), invalid as TextAnalysisRange])).toThrow('第 2 段时间范围无效');
    }
    expect(() => normalizeAnalysisRanges(Array(1))).toThrow('第 1 段时间范围无效');
  });
});

describe('多段范围重切', () => {
  it('保留原场改稿、确认和交付记录，复用整场原文及同回放反馈，允许从范围外手动补选', async () => {
    const first = nomination('S1', 'S2');
    const second = nomination('S3', 'S4');
    const parts = [cue(0, 1000), cue(1000, 2000), cue(4000, 5000), cue(5000, 6000), cue(10000, 11000), cue(11000, 12000)];
    const teacher = '刘老师';
    const { app, database, source, model, state, ready, find } = fixture(parts, async (prompt, input) => {
      if (Array.isArray(input)) return { candidates: [nomination('S5', 'S6')] };
      if (isScan(prompt)) return { candidates: [first, second] };
      return approve(prompt, input);
    }, [{ id: 'teacher', name: teacher, selectionPrinciples: '从报考条件切入' } as AccountProfile]);
    const originalUrl = `${url}#原回放`;
    const [job] = app.start([{ url: originalUrl, name: '原回放', teacher, sessionTopic: '选专业' }]);
    const [rejected, accepted] = (await ready(job.id)).clips;
    app.rateTopic(job.id, rejected.id, 'bad', '没有体现真实取舍');
    const edited = app.save(job.id, accepted.id, { ...accepted, title: '已改标题' });
    app.confirmFinal(job.id, accepted.id, '定稿备注');
    app.recordDelivery(job.id, accepted.id, teacher, edited, { documentId: 'doc' });
    const original = find(job.id);
    const full = await app.transcript(job.id);
    const callsBefore = model.textSelection.mock.calls.length;
    // Touching the end of S4 and the start of S5 adds no overlapping speech.
    await expect(app.reslice(job.id, [range(6000, 10000)])).rejects.toThrow('选定时间范围内没有原话');
    expect(model.textSelection).toHaveBeenCalledTimes(callsBefore);
    expect(app.list()).toEqual([original]);

    const next = await app.reslice(job.id, [range(2000, 6000), range(0, 2000)]);
    expect(next.id).not.toBe(job.id);
    expect(next).toMatchObject({ url, originalUrl, name: original.name, source: original.source, teacher,
      sessionTopic: original.sessionTopic, analysisRanges: [range(0, 6000)], sourceJobId: job.id,
      transcriptCount: full.length, transcriptSavedAt: original.transcriptSavedAt });
    expect(await app.transcript(next.id)).toEqual(full);
    expect(state.get(`text-source:${next.id}`)).toEqual(full);
    const result = await ready(next.id);
    expect(result.clips.map(clip => clip.name)).toEqual([second.name]);
    expect(result.qualityAudit?.decisions).toContainEqual(expect.objectContaining({ name: first.name, approved: false, round: '人工反馈' }));
    expect(result.deliveries).toBeUndefined();
    expect(find(job.id)).toEqual(original);
    expect(model.textSelection.mock.calls[callsBefore][1]).toMatchObject({ selectionLearning: {
      accountReference: { teacher, selectionPrinciples: '从报考条件切入' },
      textExperience: { teacherExperience: { examples: [{ confirmation: '已记住改法 v1', note: '定稿备注' }] } },
      selectionFeedback: { teacherExamples: expect.arrayContaining([expect.objectContaining({ verdict: 'bad', reason: '没有体现真实取舍' })]) },
    } });
    expect(source.readTranscript).toHaveBeenCalledTimes(1);
    const restart = new TextWorkbench(database, source, model);
    expect(await restart.transcript(next.id)).toEqual(full);
    const supplement = await restart.supplement(next.id, 10000, 12000);
    expect(ids(supplement.units)).toEqual(['S5', 'S6']);
    expect(source.readTranscript).toHaveBeenCalledTimes(1);
  });

  it('逐段分窗并重叠 6.5 分钟，排除带货原话，拒绝连跨范围的候选，允许显式跨段补全', async () => {
    const parts = [cue(0, 1000), cue(1000, 2000), cue(1750000, 1751000), cue(1860000, 1861000),
      cue(2099000, 2221000), cue(2120000, 2160000), cue(2230000, 2231000), cue(2240000, 2241000), cue(2280000, 2281000)];
    const windows: string[][] = [];
    let reslicing = false;
    const { app, model, ready } = fixture(parts, async (prompt, input) => {
      if (isScan(prompt)) {
        if (!reslicing) return { candidates: [] };
        if (input.previousOutput) {
          expect(input.previousOutput.candidates).toEqual([nomination('S1', 'S7')]);
          return { candidates: [nomination('S1', 'S2')], crossSpanRequests: [assemblyRequest] };
        }
        const window = ids(input.units);
        windows.push(window);
        return { candidates: window.includes('S1') ? [nomination('S1', 'S7')] : [], supportUnitIds: window.includes('S8') ? ['S8'] : [] };
      }
      if (isAssembly(prompt)) {
        const source = input.source ?? input;
        expect(ids(source.supportUnits)).toEqual(['S8']);
        expect(ids(source.anchors[0].units)).toEqual(['S1', 'S2']);
        return { candidates: [{ ...nomination('S1', 'S8', '跨段话题'), anchor: 1, support: { id: 'S8', quote: parts[7].text },
          unitIds: input.previousOutput ? ['S1', 'S2', 'S8'] : ['S1', 'S2', 'S6', 'S8'] }] };
      }
      if (isReview(prompt)) {
        for (const entry of input.candidates) {
          expect(ids([...entry.units, ...entry.surrounding.before, ...entry.surrounding.after])).not.toContain('S6');
        }
      }
      return approve(prompt, input);
    });
    const [job] = app.start([{ url }]);
    await ready(job.id);
    reslicing = true;
    const next = await app.reslice(job.id, [range(0, 2100000), range(2220000, 2280000)]);
    expect((await ready(next.id)).clips.map(clip => ids(clip.units))).toEqual([['S1', 'S2'], ['S1', 'S2', 'S8']]);
    expect(windows).toEqual([['S1', 'S2', 'S3', 'S4', 'S5'], ['S3', 'S4', 'S5'], ['S7', 'S8']]);
    expect(model.textSelection.mock.calls.filter(([prompt]) => isAssembly(prompt))).toHaveLength(2);
    expect(model.textSelection.mock.calls.filter(([prompt]) => isScan(prompt) && prompt.includes('请修复上一份输出'))).toHaveLength(1);
  });

  it('相同原话的整场、不同范围分别缓存选题和最终排序，范围重试保留完整原文且仍最多六条', async () => {
    const parts = Array.from({ length: 14 }, (_, index) => cue((index + 1) * 1000, (index + 2) * 1000));
    const candidates = Array.from({ length: 7 }, (_, index) => nomination(`S${index * 2 + 1}`, `S${index * 2 + 2}`));
    const { app, model, state, ready, source } = fixture(parts, async (prompt, input) => {
      if (isScan(prompt)) return { candidates, crossSpanRequests: [assemblyRequest], supportUnitIds: ['S14'] };
      if (isAssembly(prompt)) return { candidates: [] };
      return approve(prompt, input);
    });
    const [full] = app.start([{ url }]);
    expect((await ready(full.id)).clips).toHaveLength(6);
    const a = await app.reslice(full.id, [range(0, 20000)]);
    expect((await ready(a.id)).clips).toHaveLength(6);
    const b = await app.reslice(a.id, [range(500, 20000)]);
    expect((await ready(b.id)).clips).toHaveLength(6);
    expect(b.sourceJobId).toBe(a.id);
    const countKeys = (prefix: string) => [...state.keys()].filter(key => key.startsWith(prefix + ':')).length;
    for (const cache of ['text-selection-cache', 'text-scan-checkpoint', 'text-cross-span', 'text-top-six']) expect(countKeys(cache)).toBe(3);
    expect(countKeys('text-quality-batch')).toBe(6);
    const countCalls = (predicate: (prompt: string) => boolean) => model.textSelection.mock.calls.filter(([prompt]) => predicate(prompt)).length;
    expect(countCalls(isScan)).toBe(3);
    expect(countCalls(isAssembly)).toBe(3);
    expect(countCalls(isReview)).toBe(6);
    expect(countCalls(isRanking)).toBe(3);
    expect(model.textSelection.mock.calls.filter(([prompt]) => isRanking(prompt)).map(([, input]) => input.context.analysisRanges))
      .toEqual([undefined, [range(0, 20000)], [range(500, 20000)]]);

    // A different transcript for this URL must not replace this range job's original transcript on retry.
    const sourceKey = [...state.keys()].find(key => key.startsWith('text-source-cache:'))!;
    state.set(sourceKey, { savedAt: new Date().toISOString(), units: [{ id: 'S1', ...cue(100000, 101000) }] });
    const retry = app.retry(b.id);
    expect(retry.id).not.toBe(b.id);
    expect(retry).toMatchObject({ analysisRanges: b.analysisRanges, sourceJobId: a.id });
    const retried = await ready(retry.id);
    expect(retried.qualityAudit?.reused).toBe(true);
    expect(retried.clips).toHaveLength(6);
    expect(await app.transcript(retry.id)).toEqual(await app.transcript(full.id));
    expect(countCalls(isScan)).toBe(3);
    expect(countCalls(isRanking)).toBe(3);
    expect(source.readTranscript).toHaveBeenCalledTimes(1);
  });

  it('校验 start 的范围输入，并发提交只启动一个同链接重切且服从三场上限', async () => {
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let waiting = false;
    const { app, ready } = fixture([cue(0, 1000)], async () => {
      if (waiting) await hold;
      return { candidates: [] };
    });
    expect(() => app.start([{ url, analysisRanges: [] }])).toThrow('请至少填写一段时间范围');
    const [job] = app.start([{ url, analysisRanges: [range(600, 1000), range(0, 600)], sourceJobId: 'prior' }]);
    expect(job).toMatchObject({ analysisRanges: [range(0, 1000)], sourceJobId: 'prior' });
    await ready(job.id);
    waiting = true;
    try {
      const first = app.reslice(job.id, [range(0, 500)]);
      const duplicate = app.reslice(job.id, [range(0, 500)]);
      const [next] = await Promise.all([first, expect(duplicate).rejects.toThrow('同一个链接正在处理')]);
      await expect(app.reslice(next.id, [range(0, 500)])).rejects.toThrow('请先等待这场直播处理完成');
      app.start([{ url: url + '-two' }, { url: url + '-three' }]);
      await expect(app.reslice(job.id, [range(0, 500)])).rejects.toThrow('最多同时处理 3 场');
      expect(app.list().filter(item => item.status === 'running')).toHaveLength(3);
    } finally {
      release();
    }
    await Promise.all(app.list().map(item => ready(item.id)));
  });
});
