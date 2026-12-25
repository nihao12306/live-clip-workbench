import { createHash, randomUUID } from 'node:crypto';
import { allHookPicks, clipTime, movedBodyIndices, originalMarks, originalTextSource, selectedTimeRange } from '../shared/text-selection';
import type { TextClip, TextJob } from '../shared/text-selection';
import type { TextFeishuExport } from '../shared/types';
import type { DatabaseService } from './database';
import { extractFeishuFolderToken, isFeishuDocUrl } from './feishu-drive';
import type { FeishuDocumentBlock, FeishuDriveService, FeishuTextBlock, FeishuTextStyle } from './feishu-drive';

const run = (content: string, style?: FeishuTextStyle) => ({ text_run: { content, ...(style ? { text_element_style: style } : {}) } });
const elements = (block: FeishuTextBlock) => {
  if (!block || typeof block !== 'object') return [];
  if (block.block_type === 2) return block.text?.elements ?? [];
  if (block.block_type === 3) return block.heading1?.elements ?? [];
  if (block.block_type === 4) return block.heading2?.elements ?? [];
  return [];
};
export const blockText = (block: FeishuTextBlock) => elements(block).map(element => element.text_run?.content ?? '').join('');

export function sanitizeFeishuLinkUrl(raw: string): string {
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    // Strip title fragments like `#《2026-12-01 ...》` on Tingwu/Feishu URLs that Feishu Docx link validation can reject.
    if (!/(?:^|\.)(?:qianwen|tongyi)\./i.test(parsed.hostname)) {
      parsed.hash = '';
    }
    return parsed.href;
  } catch {
    return trimmed;
  }
}

const FEISHU_WRITE_RETRY_DELAYS_MS = [800, 2000, 4000];
const RECOVERABLE_CHECKPOINT_ERROR = /稿件段落结构有变|段落已被移动或删除/;

function isRetryableFeishuWriteError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /429|99991400|1770032|frequency|rate.?limit|too many requests|fetch failed|terminated|econnreset|etimedout|timeout|HTTP 5\d\d|502|503|504/i.test(msg);
}

async function withFeishuWriteRetry<T>(action: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= FEISHU_WRITE_RETRY_DELAYS_MS.length; attempt++) {
    try {
      return await action();
    } catch (error) {
      lastError = error;
      if (attempt >= FEISHU_WRITE_RETRY_DELAYS_MS.length || !isRetryableFeishuWriteError(error)) {
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, FEISHU_WRITE_RETRY_DELAYS_MS[attempt]));
    }
  }
  throw lastError;
}
export function formatShanghaiDate(value: Date | string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(typeof value === 'string' ? new Date(value) : value);
  const part = (type: string) => parts.find(item => item.type === type)!.value;
  return { key: `${part('year')}-${part('month')}-${part('day')}`, label: `${Number(part('month'))}.${Number(part('day'))}` };
}
export function importDate(job: TextJob) { return formatShanghaiDate(job.createdAt); }
export function exportDate(now: Date = new Date()) { return formatShanghaiDate(now); }

export function formattedCut(job: TextJob, clip: TextClip, number: number): FeishuTextBlock[] {
  const moved = movedBodyIndices(clip);
  const activeRange = selectedTimeRange(clip);
  const selected = new Set([...clip.body, ...allHookPicks(clip)].filter(pick => pick.ranges.length > 0).map(pick => pick.id));
  const spans: Array<{ first: number; last: number; index: number }> = [];
  clip.units.forEach((unit, index) => {
    if (!selected.has(unit.id)) return;
    const previous = spans.at(-1);
    if (previous && previous.index + 1 === index && unit.startMs - previous.last <= 2500) {
      previous.last = unit.endMs; previous.index = index;
    } else spans.push({ first: unit.startMs, last: unit.endMs, index });
  });
  if (!spans.length || !activeRange) throw new Error('请先选好正文或开头');
  const rawSource = originalTextSource(job);
  const safeSource = sanitizeFeishuLinkUrl(rawSource);
  const unitMap = new Map(clip.units.map(unit => [unit.id, unit]));
  const pickToRuns = (pick: (typeof clip.body)[number]) => pick.ranges
    .map(([start, end]) => unitMap.get(pick.id)?.text.slice(start, end) ?? '')
    .filter(Boolean)
    .map(text => run(text, { background_color: 3 }));

  const inPlaceEntries = clip.body
    .map((pick, bodyIndex) => ({ pick, bodyIndex }))
    .filter(({ bodyIndex }) => !moved.has(bodyIndex));
  const nextInPlaceByBodyIndex = new Map<number, (typeof clip.body)[number]>();
  for (let i = 0; i < inPlaceEntries.length - 1; i++) {
    nextInPlaceByBodyIndex.set(inPlaceEntries[i].bodyIndex, inPlaceEntries[i + 1].pick);
  }

  const leadingMoved: typeof clip.body = [];
  const movedAfterUnitEnd = new Map<string, typeof clip.body>();
  const movedInsideUnit = new Map<string, Map<number, typeof clip.body>>();
  let anchor: { bodyIndex: number; id: string; endOffset: number; splitInside: boolean } | null = null;

  for (const [bodyIndex, pick] of clip.body.entries()) {
    if (moved.has(bodyIndex)) {
      if (!anchor) {
        leadingMoved.push(pick);
      } else if (anchor.splitInside) {
        const unitSplits = movedInsideUnit.get(anchor.id) ?? new Map<number, typeof clip.body>();
        unitSplits.set(anchor.endOffset, [...(unitSplits.get(anchor.endOffset) ?? []), pick]);
        movedInsideUnit.set(anchor.id, unitSplits);
      } else {
        movedAfterUnitEnd.set(anchor.id, [...(movedAfterUnitEnd.get(anchor.id) ?? []), pick]);
      }
      continue;
    }
    const endOffset = pick.ranges.reduce((max, [, end]) => Math.max(max, end), 0);
    const nextInPlace = nextInPlaceByBodyIndex.get(bodyIndex);
    const nextStart = nextInPlace?.ranges[0]?.[0] ?? -1;
    const splitInside = Boolean(nextInPlace && nextInPlace.id === pick.id && nextStart >= endOffset);
    anchor = { bodyIndex, id: pick.id, endOffset, splitInside };
  }

  const buildInsertionRuns = (picks: typeof clip.body, position: 'leading' | 'inline' | 'trailing') => {
    const groups = picks.map(pickToRuns).filter(group => group.length > 0);
    if (!groups.length) return [];
    const joined = groups.flatMap((group, idx) => (idx === 0 ? group : [run('\n'), ...group]));
    if (position === 'leading') return [...joined, run('\n')];
    if (position === 'inline') return [run('\n'), ...joined, run('\n')];
    return [run('\n'), ...joined];
  };

  const visibleUnits = clip.units.slice(activeRange.firstIndex, activeRange.lastIndex + 1);
  const body = visibleUnits.map((unit, index): FeishuTextBlock => {
    const unitSplits = movedInsideUnit.get(unit.id);
    const splitOffsets = unitSplits ? [...unitSplits.keys()].sort((a, b) => a - b) : [];
    const rawMarks = originalMarks(unit, clip, moved);
    const original: ReturnType<typeof run>[] = [];
    let cursor = 0;
    let splitIdx = 0;

    const pushMarkSlice = (text: string, style?: FeishuTextStyle) => {
      if (text.length > 0) original.push(run(text, style));
    };

    for (const mark of rawMarks) {
      if (!mark.text.length) continue;
      const style: FeishuTextStyle = {};
      if (mark.className.includes('text-green')) style.background_color = 4;
      if (mark.className.includes('text-purple')) style.background_color = 6;
      if (mark.className.includes('text-yellow')) style.background_color = 3;
      if (mark.className.includes('text-underline')) {
        if (mark.className.includes('text-yellow')) style.strikethrough = true;
        else style.underline = true;
      }
      const resolvedStyle = Object.keys(style).length ? style : undefined;
      const markStart = cursor;
      const markEnd = cursor + mark.text.length;
      let pieceStart = markStart;

      while (splitIdx < splitOffsets.length && splitOffsets[splitIdx] <= markEnd) {
        const offset = splitOffsets[splitIdx];
        if (offset > pieceStart) {
          pushMarkSlice(mark.text.slice(pieceStart - markStart, offset - markStart), resolvedStyle);
        }
        const insertedAtOffset = unitSplits?.get(offset) ?? [];
        const hasRemainingInUnit = offset < unit.text.length;
        original.push(...buildInsertionRuns(insertedAtOffset, hasRemainingInUnit ? 'inline' : 'trailing'));
        pieceStart = offset;
        splitIdx += 1;
      }
      if (pieceStart < markEnd) {
        pushMarkSlice(mark.text.slice(pieceStart - markStart), resolvedStyle);
      }
      cursor = markEnd;
    }

    const leading = index === 0 ? buildInsertionRuns(leadingMoved, 'leading') : [];
    const trailing = buildInsertionRuns(movedAfterUnitEnd.get(unit.id) ?? [], 'trailing');
    const blockElements = [...leading, ...original, ...trailing]
      .filter(el => el.text_run.content.length > 0);
    return { block_type: 2, text: { elements: blockElements.length ? blockElements : [run(unit.text || ' ')] } };
  });
  return [
    { block_type: 4, heading2: { elements: [run(`切片${number}：${clip.title}`)] } },
    { block_type: 2, text: { elements: [run('回放链接：'), run(rawSource, { link: { url: encodeURIComponent(safeSource) } })] } },
    { block_type: 2, text: { elements: [run(spans.map(span => `${clipTime(span.first)}-${clipTime(span.last, true)}`).join('、'), { bold: true })] } },
    ...body,
  ];
}

const DATE_HEADING_PATTERN = /^(?:\d{4}\s*[./\-年]\s*)?(\d{1,2})\s*[./\-月]\s*(\d{1,2})\s*日?$/;

export function planCut(blocks: FeishuDocumentBlock[], date: string) {
  const [month, day] = date.split('.').map(Number);
  let inDate = false;
  let index = 0;
  let hasDate = false;
  let number = 0;
  blocks.forEach((block, position) => {
    const isHeading1 = block.block_type === 3;
    const dateMatch = (isHeading1 || block.block_type === 4)
      ? blockText(block).trim().match(DATE_HEADING_PATTERN)
      : null;
    if (isHeading1 || dateMatch) {
      if (inDate) {
        index = position;
        inDate = false;
      }
      if (!hasDate && dateMatch && Number(dateMatch[1]) === month && Number(dateMatch[2]) === day) {
        inDate = true;
        hasDate = true;
        index = blocks.length;
      }
    } else if (inDate && block.block_type === 4) {
      const match = blockText(block).match(/^切片\s*(\d+)/);
      number = Math.max(number, Number(match?.[1] ?? 0));
    }
  });
  return { index: hasDate ? index : 0, number: number + 1, addDate: !hasDate };
}

function signature(block: FeishuTextBlock) {
  return JSON.stringify([block.block_type, elements(block).map(element => {
    const style = element.text_run?.text_element_style;
    const link = style?.link?.url ?? '';
    const url = /^https?%3a/i.test(link) ? decodeURIComponent(link) : link;
    return [element.text_run?.content, style?.background_color ?? 0, Boolean(style?.underline),
      Boolean(style?.strikethrough), block.block_type === 2 && Boolean(style?.bold), url];
  })]);
}

type Checkpoint = TextFeishuExport & {
  formatVersion: 2; cutNumber: number; importDate: string; index: number; skipDate: number;
  planned: FeishuTextBlock[]; ids: string[]; pendingToken?: string; signatures?: string[];
};
type Client = Pick<FeishuDriveService, 'createTextDocument' | 'resolveTextDocument' | 'textDocumentChildren' |
  'insertTextDocumentBlocks' | 'updateTextDocumentBlocks' | 'textDocumentUrl'>;

export class FormattedTextExporter {
  private readonly queue = new Map<string, Promise<unknown>>();
  constructor(
    private readonly database: Pick<DatabaseService, 'getSetting' | 'setSetting'>,
    private readonly client: Client,
    private readonly now: () => Date = () => new Date(),
  ) {}
  destinations(): Record<string, string> { return this.database.getSetting('text-feishu-destinations-v1', {}); }
  private async serial<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.queue.get(key) ?? Promise.resolve();
    const work = previous.catch(() => {}).then(action);
    this.queue.set(key, work);
    try { return await work; }
    finally { if (this.queue.get(key) === work) this.queue.delete(key); }
  }

  async export(job: TextJob, clip: TextClip, target: string, teacherInput: string): Promise<TextFeishuExport> {
    const teacher = teacherInput.trim();
    if (!teacher || teacher.length > 40 || /[\r\n\t]/.test(teacher)) throw new Error('请填写 1 到 40 字的直播老师姓名');
    let document: { documentId: string; url?: string };
    if (isFeishuDocUrl(target.trim())) document = await this.client.resolveTextDocument(target.trim());
    else {
      const folder = extractFeishuFolderToken(target);
      const key = 'text-feishu-created:' + createHash('sha256').update(JSON.stringify([clip.id, teacher, folder])).digest('hex');
      document = await this.serial(key, async () => {
        const existing = this.database.getSetting<{ documentId: string } | undefined>(key, undefined);
        if (existing) return existing;
        const created = { documentId: await this.client.createTextDocument(`${teacher}｜${clip.title}`, folder) };
        this.database.setSetting(key, created);
        return created;
      });
    }
    return this.serial(document.documentId, async () => {
      const key = `text-feishu-formatted:${document.documentId}:${clip.id}`;
      let state = this.database.getSetting<Checkpoint | undefined>(key, undefined);
      const writeBlocks = async (checkpoint: Checkpoint) => {
        while (checkpoint.ids.length < checkpoint.planned.length) {
          checkpoint.pendingToken ??= randomUUID();
          this.database.setSetting(key, checkpoint);
          const batch = checkpoint.planned.slice(checkpoint.ids.length, checkpoint.ids.length + 40);
          const ids = await withFeishuWriteRetry(() =>
            this.client.insertTextDocumentBlocks(
              checkpoint.documentId,
              batch,
              checkpoint.pendingToken!,
              checkpoint.index + checkpoint.ids.length,
            ),
          );
          checkpoint.ids.push(...ids);
          delete checkpoint.pendingToken;
          this.database.setSetting(key, checkpoint);
        }
        checkpoint.signatures ??= checkpoint.planned.slice(checkpoint.skipDate).map(signature);
        this.database.setSetting(key, checkpoint);
      };

      const createFreshState = async (): Promise<Checkpoint> => {
        const date = exportDate(this.now());
        const plan = planCut(await this.client.textDocumentChildren(document.documentId), date.label);
        const sequenceKey = `text-feishu-sequence:${document.documentId}:${date.key}`;
        plan.number = Math.max(plan.number, this.database.getSetting(sequenceKey, 0) + 1);
        this.database.setSetting(sequenceKey, plan.number);
        const planned = formattedCut(job, clip, plan.number);
        if (plan.addDate) planned.unshift({ block_type: 3, heading1: { elements: [run(date.label)] } });
        const fresh: Checkpoint = {
          ...document,
          formatVersion: 2,
          cutNumber: plan.number,
          importDate: date.key,
          index: plan.index,
          skipDate: plan.addDate ? 1 : 0,
          planned,
          ids: [],
        };
        this.database.setSetting(key, fresh);
        return fresh;
      };

      if (!state) {
        state = await createFreshState();
      }
      await writeBlocks(state);
      try {
        await this.update(job, clip, state, key);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (RECOVERABLE_CHECKPOINT_ERROR.test(msg)) {
          // User changed start/end range (different paragraph count) or manually moved/deleted old blocks:
          // start a clean new cut instead of permanently deadlocking re-export.
          state = await createFreshState();
          await writeBlocks(state);
        } else {
          throw error;
        }
      }
      state.url ??= document.url ?? await this.client.textDocumentUrl(state.documentId).catch(() => undefined);
      this.database.setSetting(key, state);
      if (state.url) this.database.setSetting('text-feishu-destinations-v1', { ...this.destinations(), [teacher]: state.url });
      return { documentId: state.documentId, url: state.url, cutNumber: state.cutNumber, importDate: state.importDate, formatVersion: 2 };
    });
  }

  async sync(job: TextJob, clip: TextClip, documentId: string) {
    return this.serial(documentId, async () => {
      const key = `text-feishu-formatted:${documentId}:${clip.id}`;
      const state = this.database.getSetting<Checkpoint | undefined>(key, undefined);
      if (!state?.signatures) throw new Error('飞书切片尚未写完，请先再次导出');
      await this.update(job, clip, state, key);
    });
  }

  private async update(job: TextJob, clip: TextClip, state: Checkpoint, key: string) {
    const planned = formattedCut(job, clip, state.cutNumber);
    if (planned.map(signature).every((value, index) => value === state.signatures?.[index])) return;
    const remote = new Map((await this.client.textDocumentChildren(state.documentId)).map(block => [block.block_id, block]));
    const ids = state.ids.slice(state.skipDate);
    if (ids.length !== planned.length) throw new Error('稿件段落结构有变，请检查原文后重新导出');
    const updates = ids.map((id, index) => {
      const block = remote.get(id);
      if (!block) throw new Error('飞书中这条切片的段落已被移动或删除，请先检查文档');
      if (index === 0) {
        const claim = blockText(block).match(/\s*[（(][^()（）]*[）)]\s*$/)?.[0];
        if (claim && planned[0].block_type === 4) planned[0].heading2.elements[0].text_run.content += claim;
      }
      const actual = signature(block);
      const original = state.signatures![index];
      const headingWithoutClaim = (text: string) => text.replace(/\s*[（(][^()（）]*[）)]\s*$/, '');
      const originalHeading = index === 0 ? (JSON.parse(original)[1] as Array<[string]>).map(row => row[0]).join('') : '';
      const onlyClaimChanged = index === 0 && block.block_type === 4
        && headingWithoutClaim(blockText(block)) === headingWithoutClaim(originalHeading);
      if (actual !== original && actual !== signature(planned[index]) && !onlyClaimChanged) {
        throw new Error('飞书中的这条切片已被人工修改，自动同步已停止。请核对飞书内容后再交付。');
      }
      return { id, block: planned[index] };
    });
    for (let index = 0; index < updates.length; index += 40) {
      await withFeishuWriteRetry(() =>
        this.client.updateTextDocumentBlocks(state.documentId, updates.slice(index, index + 40)),
      );
    }
    state.signatures = planned.map(signature);
    this.database.setSetting(key, state);
  }
}
