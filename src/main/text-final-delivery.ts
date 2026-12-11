import { createHash, randomUUID } from 'node:crypto';
import { movedBodyIndices, originalMarks, readingOrder, TEXT_PROMPT_VERSION, TEXT_RULE_VERSION } from '../shared/text-selection';
import type { TextClip } from '../shared/text-selection';
import type { DatabaseService } from './database';
import type { FeishuDriveService, FeishuTextBlock, FeishuTextStyle } from './feishu-drive';
import { resolveTeacherId } from './teacher-rule-packs';
import { validateTextEdit } from './text-workbench';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const run = (content: string, style?: FeishuTextStyle) =>
  ({ text_run: { content, ...(style ? { text_element_style: style } : {}) } });
const paragraph = (...elements: ReturnType<typeof run>[]): FeishuTextBlock => ({ block_type: 2, text: { elements } });
const heading = (content: string): FeishuTextBlock => ({ block_type: 4, heading2: { elements: [run(content)] } });
const chunks = (text: string) => text.match(/[\s\S]{1,1000}/gu) ?? [];
const timestamp = (ms: number) => {
  const hours = String(Math.floor(ms / 3600000)).padStart(2, '0');
  return hours + new Date(ms).toISOString().slice(13, 23);
};

export function finalDeliverySnapshot(clip: TextClip, teacher: string) {
  const final = clip.confirmedFinal;
  if (!final || final.status !== 'confirmed' || final.teacher !== teacher) throw new Error('请先用当前老师姓名确认定稿');
  const draft = { ...clip, ...validateTextEdit(final.edit, clip.units) };
  const playback = readingOrder(draft);
  if (!playback.length) throw new Error('定稿没有可交付的口播');
  const clean = playback.map(part => part.text).join('');
  const moved = movedBodyIndices(draft);
  const source = clip.units.filter(unit => playback.some(part => part.id === unit.id)).map(unit => ({
    ...unit,
    positions: playback.filter(part => part.id === unit.id).map(part => part.position),
    marks: originalMarks(unit, draft, moved),
  }));
  const revision = 'v' + final.revision;
  const uid = 'clip_' + hash(clip.id).slice(0, 32);
  const fingerprint = 'sha256:' + hash({ teacher, title: draft.title, playback, source });
  const duration = Math.round(source.reduce((total, unit) => {
    const played = playback.filter(part => part.id === unit.id);
    return total + played.reduce((sum, part) => sum + part.text.length, 0) * (unit.endMs - unit.startMs) / Math.max(1, unit.text.length);
  }, 0) / 1000);
  return { revision, uid, fingerprint, duration, clean, source, title: draft.title, confirmedAt: final.confirmedAt };
}

type Client = Pick<FeishuDriveService, 'textDocumentChildren' | 'insertTextDocumentBlocks' | 'updateTextDocumentBlocks'>;
type Settings = Pick<DatabaseService, 'getSetting' | 'setSetting'>;
type PendingInsert = { ids: string[]; token?: string; index?: number };
type Checkpoint = {
  fingerprint: string; blocks: PendingInsert; pointer: PendingInsert; signal: PendingInsert;
};
type Published = { revision: number; pointer: string; heading: string; title: string };

export async function publishTextFinal(database: Settings, client: Client, clip: TextClip, teacher: string, documentId: string, docUrl: string) {
  const final = finalDeliverySnapshot(clip, teacher);
  const revision = clip.confirmedFinal!.revision;
  const link = new URL(docUrl);
  link.hash = '';
  docUrl = link.href;
  const key = `text-final-delivery:${documentId}:${final.uid}`;
  const published = database.getSetting<Published | undefined>(key, undefined);
  if (published && published.revision > revision) throw new Error('文档已有更高版本，请重新确认定稿后交付');

  const revisionKey = `${key}:${final.revision}`;
  const state = database.getSetting<Checkpoint>(revisionKey, {
    fingerprint: final.fingerprint, blocks: { ids: [] }, pointer: { ids: [] }, signal: { ids: [] },
  });
  if (state.fingerprint !== final.fingerprint) throw new Error('定稿内容已变，请重新确认以生成新的定稿版本');
  const save = () => database.setSetting(revisionKey, state);
  const append = async (batch: FeishuTextBlock[], pending: PendingInsert, at?: number) => {
    while (pending.ids.length < batch.length) {
      if (!pending.token) {
        pending.token = randomUUID();
        pending.index = at ?? (await client.textDocumentChildren(documentId)).length;
        save();
      }
      const count = pending.ids.length;
      const ids = await client.insertTextDocumentBlocks(documentId, batch.slice(count, count + 40), pending.token, pending.index!);
      if (ids.length !== Math.min(40, batch.length - count)) throw new Error('飞书回传的区块数量不完整');
      pending.ids.push(...ids);
      delete pending.token;
      delete pending.index;
      save();
    }
  };
  const title = `${final.revision}｜${teacher}｜${final.title}`;
  const blocks = [
    heading(title),
    paragraph(run(`切片编号 ${final.uid}`)),
    paragraph(run('切好后的完整纯净全文', { bold: true })),
    ...chunks(final.clean).map(text => paragraph(run(text))),
    paragraph(run('原始时间范围与高亮对照', { bold: true })),
    ...final.source.map(unit => paragraph(
      run(`[播放 #${unit.positions.join('、#')} · ${unit.id}] ${timestamp(unit.startMs)}–${timestamp(unit.endMs)}　`),
      ...unit.marks.flatMap(mark => chunks(mark.text).map(text => run(text, {
        ...(mark.className.includes('text-green') ? { background_color: 4 } :
          mark.className.includes('text-purple') ? { background_color: 6 } :
            mark.className.includes('text-yellow') ? { background_color: 3 } : {}),
        ...(mark.className.includes('text-underline') ? { underline: true } : {}),
      }))),
    )),
  ];
  await append(blocks, state.blocks);
  link.hash = state.blocks.ids[0];
  const anchor = link.href;
  const event = {
    event_id: 'evt_' + hash([final.uid, final.revision]).slice(0, 32),
    event_type: 'revision_updated',
    clip_uid: final.uid,
    final_revision: final.revision,
    content_fingerprint: final.fingerprint,
    teacher_id: clip.teacherId ?? resolveTeacherId(teacher),
    teacher_name: teacher,
    rule_version: clip.ruleVersion ?? TEXT_RULE_VERSION,
    prompt_version: clip.promptVersion ?? TEXT_PROMPT_VERSION,
    primary_role: clip.primaryRole ?? 'convert',
    title: final.title,
    doc_url: docUrl,
    doc_version_anchor: anchor,
    clean_transcript: final.clean,
    estimated_duration_sec: final.duration,
    occurred_at: final.confirmedAt,
  };
  if (published?.revision === revision) return event;
  const byId = new Map((await client.textDocumentChildren(documentId)).map(block => [block.block_id, block]));
  if (state.blocks.ids.some(id => !byId.has(id))) throw new Error('飞书文档未返回完整定稿区块');
  const updated = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' })
    .format(new Date(final.confirmedAt));
  const pointer = paragraph(run(`【当前有效定稿】${final.revision}｜${updated}｜`),
    run('直达本版链接', { link: { url: anchor } }), run(`　${final.uid}`));
  if (published) {
    if (!byId.has(published.pointer) || !byId.has(published.heading)) throw new Error('飞书的当前版本入口或旧版标题已被移除');
    await client.updateTextDocumentBlocks(documentId, [
      { id: published.pointer, block: pointer },
      { id: published.heading, block: heading(`【已替代·v${published.revision}】${published.title}`) },
    ]);
  } else await append([pointer], state.pointer, 0);
  await append([paragraph(...chunks(JSON.stringify(event)).map(text => run(text)))], state.signal);
  database.setSetting(key, { revision, pointer: published?.pointer ?? state.pointer.ids[0], heading: state.blocks.ids[0], title });
  return event;
}
