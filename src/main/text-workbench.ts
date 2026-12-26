import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { qualityPrompt, screenTextCandidates, type QualityCandidate } from './text-quality-gate';
import { allHookPicks, editRanges, formatAnalysisRanges, normalizeAnalysisRanges, normalizeHookPicks, normalizeTextMaxCandidates, originalTextSource, readingOrder, TEXT_PROMPT_VERSION, TEXT_RULE_VERSION } from '../shared/text-selection';
import { findMatchingTeacherAccount, teacherNamesMatch } from '../shared/teacher-matching';
import type { TextAnalysisRange, TextClip, TextClipRole, TextEdit, TextJob, TextJobInput, TextPick, TextRange, TextTopicAngle, TextUnit, TextTopicVerdict, TopicFeedbackRef, TopicFeedbackStage } from '../shared/text-selection';
import type { DatabaseService } from './database';
import type { DeepSeekModelAdapter } from './model-adapter';
import type { TextSources } from './text-sources';
import { chooseTopSix, MAX_TEXT_CANDIDATES } from './text-candidate-limit';
import { finalVersionMatches } from '../shared/text-behavior';
import { buildSelectionLearning, type RejectedTopicSpan } from './text-selection-learning';
import { buildTextLearning, confirmedTextLearningSamples, editSnapshot, type TextLearningSample } from './text-learning';
import {
  buildStageTeacherRules,
  detectAngleRotationReminder,
  inferPrimaryRole,
  inferTopicAngle,
  resolveTeacherId,
  resolveTeacherRulePack,
  THREE_ROLE_SELECTION_SPEC,
  type StageTeacherRules,
} from './teacher-rule-packs';
import {
  createDefaultGlobalRuleProfile,
  type GlobalRuleProfile,
} from '../shared/teacher-rules';
import type { AccountProfile, TextFeishuExport } from '../shared/types';

const key = 'text-selection-jobs-v1';
const pendingKey = 'text-selection-pending-v1';
const retainedLearningKey = 'text-confirmed-learning-retained-v1';
export const GLOBAL_RULES_SETTING_KEY = 'global-teacher-rules-v1';
const candidateRangeError = '模型返回了无效的候选起止位置';
type SourceCache = { savedAt: string; units: TextUnit[] };

function sourceCacheKey(url: string) {
  const source = new URL(url);
  if (!/qianwen|tongyi/.test(source.hostname)) source.hash = '';
  return 'text-source-cache:' + createHash('sha256').update(source.href).digest('hex');
}
const candidateSchema = z.object({ name: z.string().min(1), startId: z.string(), endId: z.string(),
  topicValue: z.string().min(1), completeness: z.string().min(1), unitIds: z.array(z.string()).min(1).max(150).optional(),
  primaryRole: z.enum(['reach', 'convert', 'share']).optional(),
  topicAngle: z.enum(['school_choice', 'score_trend', 'grad_path', 'school_title', 'career_system', 'pitfall']).nullable().optional() });
type Candidate = Omit<z.infer<typeof candidateSchema>, 'topicAngle'> & { topicAngle?: TextTopicAngle } & Pick<QualityCandidate, 'crossSpan'>;
const crossSpanRequestSchema = z.object({
  startId: z.string(), endId: z.string(),
  reason: z.enum(['missing', 'betterTogether']),
  value: z.string().trim().min(1), gap: z.string().trim().min(1),
});
const crossSpanScanInstruction = `sessionTopic 是用户填写的本场重点关注话题，focusRanges 是用户标注的重点关注时间段，留空就自然选题。两者都是加权优先引导信号：优先捞取其中有价值的片段，但绝不排斥范围外或主题外的其他优质片段。candidates 只用本段及邻近连续原话，优先把必要前提、理由、结论在附近找齐。另可返回 crossSpanRequests，每项为 {"startId":"本段起点","endId":"本段末尾","reason":"missing或betterTogether","value":"为什么该账号家长值得点开","gap":"本段缺失的具体解释、条件、证据或结论，或同一问题在远处表达能带来的明确增益"}。只给明显值得做的题，且本段和紧邻原话仍无法补齐，或有明确线索表明远处同一问题能显著改善成片才申请；本段已讲清的日常候选照常提名。另可返回 supportUnitIds，最多36个原话编号，集中留存可能补全优质升学题的具体条件、论据、例子和结论，覆盖主题内外。没有可以省略。不准仅凭主题或关键词申请跨段。`;
const crossSpanAssemblyPrompt = `你是直播切片编辑。逐项阅读 anchors 中已经判断为高价值的具体问题、附近原话及缺口，再查 supportUnits。只有远处原话实际补齐该缺口，或确实在回答同一个具体问题并显著改善成片，才返回组合。先检查附近原话，如果已能讲清，优先留在附近。若附近能讲清而仅需调整顺序，省略该项。一个关键词、一个大主题、泛泛的附和或重复观点都不算。核对主体、适用条件和时间口径，实际拼读一遍；禁止补写、拼出新结论或另起题。每个 anchor 最多一项，不合适可省略。返回 JSON {"candidates":[{"anchor":1,"name":"原题","startId":"首句编号","endId":"末句编号","unitIds":["原话编号"],"topicValue":"观看价值","completeness":"远处新增的原话怎样补齐或改善","support":{"id":"远处原话编号","quote":"连续逐字原话"}}]}。unitIds 按原文顺序，不能重复。`;
const quotation = z.object({ id: z.string(), keep: z.array(z.string().min(1)).min(1).optional() });
const modelPlan = z.object({ titles: z.array(z.object({ text: z.string().trim().min(1) })).min(1).max(4),
  hooks: z.array(quotation).min(1).max(3), selectedHook: z.number().int().nonnegative(),
  body: z.array(quotation).min(1), notes: z.array(z.string()).optional() });
const reviewSchema = z.object({ summary: z.string(), issues: z.array(z.object({
  from: z.number().int().positive(), to: z.number().int().positive(), why: z.string(), suggestion: z.string(),
})).max(4) });
const pickSchema = z.object({ id: z.string(), ranges: z.array(z.tuple([z.number().int(), z.number().int()])).min(1) });
const editSchema = z.object({ title: z.string().trim().min(1).max(200), hook: pickSchema.nullable(),
  hookPicks: z.array(pickSchema).optional(),
  repeatHook: z.boolean(), body: z.array(pickSchema).max(1500) });

export const scanPrompt = `你是直播短视频选题编辑，输入只是本场原文。先找观众为什么想看、为什么看下去，再检查原话能否兑现这个承诺。信息完整只是可用底线，不是好选题的充分理由。
${THREE_ROLE_SELECTION_SPEC}
先找当前账号目标家长普遍关心的升学问题；省内规则可服务省内账号，全国账号优先能跨省使用的判断。具体案例可提供证据，不必把所有个案条件塞进标题。按 stageScanRules（全局通用规则 + 当前老师规则）与明确反馈取舍，不根据其他老师猜测当前账号偏好；优先关注词仅用于召回与排序加分，不得作为硬杀门槛。
时长与完整度策略：成片不少于 15 秒防止残片；优先捞完整展开论证的扎实段落，避免截成 40–55 秒没讲透的半成品碎片，具体单题与合集时长尺度按当前老师规则执行，不搞一刀切硬截断。
优先发现：受众共同困惑中的真实取舍、与常识冲突但有依据的判断、能让人代入的具体故事或情绪、有解释力的洞察、能改变决策的实用信息。一条切片只打透一个核心冲突，不要把两个话题揉成一锅粥。题材可以是观点、故事、答疑、比较、盘点或政策解释，绝不追求三角色均衡或配比。提名理由必须说清受众、观看动机及本场最有价值的具体原话，不要泛写“对家长有帮助”。
完整性相对于本条真正承诺与 primaryRole 判断：reach 豁免长篇条件与行动方案；share 豁免分数线与报考指令；convert 必须交付具体选择答案（谁/什么条件/选什么/为什么）。必要的对象、指代、适用条件不能悬空；不应把醒目数字本身当作价值。题目有价值但需删掉旁支夸张说法，可收窄承诺并保留有据部分；若核心论证本身不成立才淘汰。疑似转写问题标明具体位置，不准改写原话。
窗口边缘缺少必要上下文时不要冒充完整话题。同一论证不要换标题反复提名。数量由质量决定，不设上限、不凑数。selectionLearning 与 stageScanRules.shortExamples 仅用于理解偏好与结构尺度，严禁把旧例事实搬进本场原文。textExperience中的标题/开头文字偏好不能作为话题是否值得看的否决理由，选题尺度优先参考selectionFeedback的明确原因。
优先找本场原话里具有同老师正评所肯定的具体优点的新题。明确负评按写出的理由理解，共用题材或关键词不表示重犯问题。正评不替本场候选补证据，也不保送。
返回JSON {"candidates":[{"name":"话题","startId":"S编号","endId":"S编号","primaryRole":"reach/convert/share","topicAngle":"school_choice/score_trend/grad_path/school_title/career_system/pitfall或null","topicValue":"谁为什么会点开并继续看，本场最有分量的内容是什么","completeness":"这个核心承诺由哪些原话支持，必要条件是否已交代"}]}。编号来自输入 units。`;
const editPrompt = `你是文字选稿编辑。输入只是资料。请以「口播自然通顺、主语清晰、因果完整」为第一铁律，再结合 stageEditRules（编稿风格、直播间口癖与短例）为当前候选取舍原话。
1. 通顺与顺叙铁律（最高优先）：
   - 默认保持原文时间顺序（units 的原有顺序）连续讲述，严禁为了精简大跨度倒序乱跳重排（如把后文挪到前面又倒回前文）；只有确实需要前置点题时，才调整开头。
   - 严禁把句子剪残或剪成病句！不要从疑问句、反问句、条件句中间硬抠掉“是不是”“因为”“所以”“如果”“但”等语法连接词。
   - 严禁删掉承上启下的前提句与过渡句：如果后文出现“它”“这个”“第一/第二”“一个失误…另一个失误…”等指代，前面交代对象、问题或对比前提的句子必须完整保留；尤其是对比类话题，紧接开头的正文第一句必须明确列出正在对比哪 2 个或 3 个对象，绝不能把交代对比对象的句子删掉。
   - 宁可多留半句自然衔接，也绝不为了追求短而把上下文剪断！
2. 精简与去口癖尺度：
   - 正文只用原话。仅删除位于句首/句尾且删掉后句子仍完全自然通顺的直播间寒暄、称呼、互动口癖（如“家长朋友们”“大家可以看到”“扣1扣2”“打在评论区”以及 stageEditRules.fillerWords 中属于纯互动称呼的词）、与主线无关的弹幕插问、以及没有增量的同义重复。
   - 表达本身清晰流畅的连续段落，尽量整句保留原节奏，不要逐句碎切。
3. 标题与开头：
   - 标题控制在 15 字左右（若老师编稿风格另有要求则遵从老师规则），简短抓大群体核心痛点或反问，不堆砌过多细分前提，更不能虚构或超出正文。
   - 开头允许选用炸裂、抓眼球的短暴论（哪怕开头这句本身没带全主语）先勾住观众，也可选直接点明对象与冲突的有力问句或观点句；但如果开头是没点全主语的短暴论，紧接着正文第一句必须立刻把完整对象（尤其是对比的 2 个或 3 个对象）清清楚楚交代出来，不能让观众听完前几秒还不知道在比谁和谁！
4. 合规与输出格式：
   - 写完前先按拟剪顺序从头到尾默读一遍，确认每一句和上一句衔接自然、没有悬空指代或断层。原话不纠错，疑点写 notes。严禁把短例或历史经验中的旧事实写进本场。
   - 只返回JSON {"titles":[{"text":"标题"}],"hooks":[{"id":"S编号","keep":["连续原文子串"]}],"selectedHook":0,"body":[{"id":"S编号","keep":["连续原文子串"]}],"notes":["备注"]}。合适的标题给1至4个、开头给1至3个。整句保留可省略keep；句内删字就把保留的原文逐字拆成多个子串，按原序、互不重叠。正文id按文字稿逻辑顺序且不重复；开头不要在正文中重播。`;
const reviewPrompt = `只通读按顺序提供的已选口播。检查标题是否兑现、观点是否讲完整、同义重复是否增加信息、相邻段落是否缺少指代或前提、收尾是否突兀。自然问答、转折、并列无需报错。区分文本可判断的问题和需回听的部分。最多4处，找不到实质问题就用空issues。建议只能从本场原话恢复或调整，不写新台词。返回JSON {"summary":"总体判断","issues":[{"from":1,"to":2,"why":"具体问题","suggestion":"最小剪辑动作"}]}。from和to用相邻position数字，单段问题用相同数字。`;

function groupSource(words: { startMs: number; endMs: number; text: string }[]): TextUnit[] {
  const units: TextUnit[] = [];
  let pending: Omit<TextUnit, 'id'> | undefined;
  const flush = () => {
    if (pending?.text.trim()) units.push({ id: `S${units.length + 1}`, ...pending });
    pending = undefined;
  };
  for (const word of words) {
    if (!word.text) continue;
    if (pending && word.startMs - pending.endMs > 2500) flush();
    pending ??= { startMs: word.startMs, endMs: word.endMs, text: '' };
    pending.text += word.text;
    pending.endMs = word.endMs;
    if (/[。！？?!；;]$/u.test(word.text) || pending.text.length >= 110 && /[，、,：:]$/u.test(word.text) || pending.text.length >= 170) flush();
  }
  flush();
  return units;
}

function overlapsRange(unit: TextUnit, range: TextAnalysisRange) {
  return unit.endMs > range.startMs && unit.startMs < range.endMs;
}

function scanWindows(units: TextUnit[], scoped: boolean) {
  const size = 30 * 60000;
  // 6.5-minute overlap ensures 3–5 minute multi-school comparisons straddling
  // a 30-minute boundary are always captured completely inside at least one window.
  const overlap = 390_000;
  const start = scoped ? units[0].startMs : 0;
  const duration = units.at(-1)!.endMs - start;
  if (!scoped && duration <= 45 * 60000) return [units];
  return Array.from({ length: Math.max(1, Math.ceil(duration / size)) }, (_, i) =>
    units.filter(unit => unit.endMs >= start + i * size - overlap && unit.startMs < start + (i + 1) * size + overlap))
    .filter(window => window.length);
}

function candidateUnits(units: TextUnit[], candidate: Pick<Candidate, 'startId' | 'endId' | 'unitIds'>) {
  const first = units.findIndex(unit => unit.id === candidate.startId);
  const last = units.findIndex(unit => unit.id === candidate.endId);
  if (first < 0 || last < first) throw new Error(candidateRangeError);
  const contiguous = units.slice(first, last + 1);
  if (!candidate.unitIds) return contiguous;
  const selected = new Set(candidate.unitIds);
  const kept = contiguous.filter(unit => selected.has(unit.id));
  if (kept.length !== candidate.unitIds.length || kept[0]?.id !== candidate.startId
    || kept.at(-1)?.id !== candidate.endId || kept.some((unit, i) => unit.id !== candidate.unitIds![i])) {
    throw new Error(candidateRangeError);
  }
  return kept;
}

function findLooseVerbatimSpan(original: string, target: string, cursor: number): TextRange | undefined {
  const normChars: string[] = [];
  const origIndices: number[] = [];
  for (let i = cursor; i < original.length; i++) {
    const ch = original[i];
    if (/[\s\p{P}]/u.test(ch)) continue;
    normChars.push(ch);
    origIndices.push(i);
  }
  const normTarget = target.replace(/[\s\p{P}]+/gu, '');
  if (normTarget.length < 2) return undefined;
  const normOriginal = normChars.join('');
  const matchIdx = normOriginal.indexOf(normTarget);
  if (matchIdx < 0) return undefined;
  const start = origIndices[matchIdx];
  const end = origIndices[matchIdx + normTarget.length - 1] + 1;
  return [start, end];
}

export function resolveQuote(quote: z.infer<typeof quotation>, units: Map<string, TextUnit>): TextPick {
  const unit = units.get(quote.id);
  if (!unit) throw new Error(`引用不在候选原文内 ${quote.id}`);
  let cursor = 0;
  const ranges = (quote.keep ?? [unit.text]).map((text): TextRange => {
    if (!text.trim()) throw new Error(`引用不是逐字原话 ${quote.id}「${text}」`);
    const start = unit.text.indexOf(text, cursor);
    if (start >= 0) {
      cursor = start + text.length;
      return [start, cursor];
    }
    const loose = findLooseVerbatimSpan(unit.text, text, cursor);
    if (loose) {
      cursor = loose[1];
      return loose;
    }
    throw new Error(`引用不是逐字原话 ${quote.id}「${text}」`);
  });
  return { id: quote.id, ranges };
}

export function validateTextEdit(input: unknown, units: TextUnit[]): TextEdit {
  const edit = editSchema.parse(input);
  const lengths = new Map(units.map(unit => [unit.id, unit.text.length]));
  const rawHooks = allHookPicks(edit);
  for (const pick of [...edit.body, ...rawHooks]) {
    const length = lengths.get(pick.id);
    let cursor = 0;
    for (const [start, end] of pick.ranges) {
      if (length === undefined || start < cursor || end <= start || end > length) throw new Error('选中文字超出原文范围或重叠');
      cursor = end;
    }
  }
  const bodySeenRanges = new Map<string, TextRange[]>();
  for (const pick of edit.body) {
    const existing = bodySeenRanges.get(pick.id) ?? [];
    for (const [start, end] of pick.ranges) {
      if (existing.some(([a, b]) => a < end && start < b)) {
        throw new Error('同一段正文不能重复保留相同文字');
      }
      existing.push([start, end]);
    }
    bodySeenRanges.set(pick.id, existing);
  }
  const normalizedHooks = normalizeHookPicks(rawHooks, units);
  edit.hook = normalizedHooks.hook;
  if (normalizedHooks.hookPicks?.length) edit.hookPicks = normalizedHooks.hookPicks;
  else delete edit.hookPicks;
  const hooks = allHookPicks(edit);
  if (!hooks.length) edit.repeatHook = false;
  else if (edit.repeatHook) {
    for (const hook of hooks) {
      const covered = edit.body
        .filter(pick => pick.id === hook.id)
        .flatMap(pick => pick.ranges);
      const missing = covered.reduce((remaining, range) => editRanges(remaining, range, false), hook.ranges.map(r => [r[0], r[1]] as TextRange));
      if (!missing.length) continue;
      const index = edit.body.findIndex(pick => pick.id === hook.id);
      if (index >= 0) {
        edit.body[index].ranges = missing.reduce((ranges, range) => editRanges(ranges, range, true), edit.body[index].ranges);
      } else {
        const sourceIndex = units.findIndex(unit => unit.id === hook.id);
        const next = edit.body.findIndex(pick => units.findIndex(unit => unit.id === pick.id) > sourceIndex);
        edit.body.splice(next < 0 ? edit.body.length : next, 0, { id: hook.id, ranges: missing });
      }
    }
  } else {
    edit.body = edit.body.flatMap(pick => {
      const hook = hooks.find(h => h.id === pick.id);
      if (!hook) return [pick];
      const ranges = hook.ranges.reduce((remaining, range) => editRanges(remaining, range, false), pick.ranges);
      return ranges.length ? [{ ...pick, ranges }] : [];
    });
  }
  return edit;
}

export function buildTextJobNotification(
  job: Pick<TextJob, 'status' | 'teacher' | 'name' | 'clips' | 'message'>,
): { title: string; body: string } | undefined {
  if (job.status !== 'ready' && job.status !== 'failed') return undefined;
  const teacher = job.teacher?.trim();
  const label = job.name?.trim() || (teacher ? `${teacher}直播回放` : '本场直播回放');
  if (job.status === 'ready') {
    const count = job.clips?.length ?? 0;
    return {
      title: teacher ? `文字选稿已完成 · ${teacher}` : '文字选稿已完成',
      body: count > 0
        ? `「${label}」已出稿，共 ${count} 条备选稿，点击前往审稿`
        : `「${label}」已处理完成，本场暂无入选备选，点击查看`,
    };
  }
  const rawReason = (job.message || '请打开工作台查看详情').replace(/\s+/g, ' ').trim();
  const shortReason = rawReason.length > 60 ? `${rawReason.slice(0, 60)}…` : rawReason;
  return {
    title: teacher ? `文字选稿未完成 · ${teacher}` : '文字选稿未完成',
    body: `「${label}」处理失败：${shortReason}（点击查看并可重试）`,
  };
}

export class TextWorkbench {
  private readonly active = new Set<string>();
  private readonly pendingTranscripts = new Map<string, Promise<TextUnit[]>>();
  private readonly current = new Map<string, TextJob>();
  private readonly currentTranscripts = new Map<string, TextUnit[]>();
  private readonly subtitleFiles = new Map<string, string>();

  constructor(private readonly database: Pick<DatabaseService, 'getSetting' | 'setSetting'> & Partial<Pick<DatabaseService, 'listAccounts' | 'replaceAndRemoveSettings'>>,
    private readonly source: Pick<TextSources, 'identify' | 'readTranscript'>,
    private readonly model: Pick<DeepSeekModelAdapter, 'textSelection'> & Partial<Pick<DeepSeekModelAdapter, 'getSelectionIdentity'>>,
    private readonly onJobSettled?: (job: TextJob) => void) {
    const pending = database.getSetting<Array<{ job: TextJob; subtitleFile?: string }>>(pendingKey, []);
    for (const { job, subtitleFile } of pending) {
      if (this.stored().some(saved => saved.id === job.id && saved.status === 'ready')) continue;
      if (job.status === 'running') {
        job.status = 'failed';
        job.message = '上次处理已中断，可直接重试';
      }
      job.transcriptCount = database.getSetting<TextUnit[] | undefined>(`text-source:${job.id}`, undefined)?.length;
      this.current.set(job.id, job);
      if (subtitleFile) this.subtitleFiles.set(job.id, subtitleFile);
    }
  }

  private stored(): TextJob[] { return this.database.getSetting<TextJob[]>(key, []); }

  private pendingJobs(excludeId?: string) {
    return [...this.current.values()].filter(job => job.id !== excludeId).map(job => ({
      job: { ...job, clips: [] },
      subtitleFile: this.subtitleFiles.get(job.id),
    }));
  }

  private savePending() {
    this.database.setSetting(pendingKey, this.pendingJobs());
  }

  list(): TextJob[] {
    return [...this.current.values(), ...this.stored().filter(job => job.status === 'ready')]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private persist(job: TextJob) {
    if (job.status !== 'ready') {
      this.current.set(job.id, job);
      return;
    }
    const transcript = this.currentTranscripts.get(job.id);
    if (transcript) this.database.setSetting(`text-source:${job.id}`, transcript);
    this.database.setSetting(key, [job, ...this.stored().filter(item => item.id !== job.id)]);
    this.current.delete(job.id);
    this.currentTranscripts.delete(job.id);
    this.subtitleFiles.delete(job.id);
    this.savePending();
  }

  start(inputs: TextJobInput[], subtitleFile?: string, cachedSource?: SourceCache): TextJob[] {
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 3) throw new Error('每次可提交 1 到 3 条回放链接');
    if (inputs.length + this.active.size > 3) throw new Error(`最多同时处理 3 场，目前还可提交 ${3 - this.active.size} 场`);
    if (subtitleFile && inputs.length !== 1) throw new Error('每个字幕文件只对应一场直播');
    const sources = inputs.map(input => {
      const originalUrl = input.url.trim();
      return { ...this.source.identify(originalUrl), originalUrl, name: this.cleanName(input.name), teacher: this.cleanTeacher(input.teacher),
        sessionTopic: this.cleanSessionTopic(input.sessionTopic), sourceJobId: input.sourceJobId,
        maxCandidates: input.maxCandidates === undefined ? undefined : normalizeTextMaxCandidates(input.maxCandidates),
        analysisRanges: input.analysisRanges === undefined ? undefined : normalizeAnalysisRanges(input.analysisRanges),
        focusRanges: input.focusRanges?.length ? normalizeAnalysisRanges(input.focusRanges) : undefined };
    });
    const activeUrls = new Set([...this.current.values()].filter(job => this.active.has(job.id)).map(job => job.url));
    for (const source of sources) {
      if (activeUrls.has(source.url)) throw new Error('有重复链接，或同一个链接正在处理');
      activeUrls.add(source.url);
    }
    return sources.map(source => {
      for (const previous of this.current.values()) {
        if (previous.status === 'failed' && previous.url === source.url
          && JSON.stringify(previous.analysisRanges) === JSON.stringify(source.analysisRanges)) this.dismiss(previous.id);
      }
      return this.launch({ id: randomUUID(), url: source.url, originalUrl: source.originalUrl, name: source.name,
        source: source.kind, teacher: source.teacher, sessionTopic: source.sessionTopic, maxCandidates: source.maxCandidates,
        analysisRanges: source.analysisRanges,
        focusRanges: source.focusRanges, sourceJobId: source.sourceJobId, createdAt: new Date().toISOString(), status: 'running', message: '', clips: [] }, subtitleFile, cachedSource);
    });
  }

  private launch(job: TextJob, subtitleFile?: string, cachedSource?: SourceCache) {
    job.status = 'running';
    job.clips = [];
    job.qualityAudit = undefined;
    job.failureStage = '读取逐字稿';
    job.message = '正在获取带时间码的逐字稿';
    if (subtitleFile) {
      this.currentTranscripts.delete(job.id);
      this.database.setSetting(`text-source:${job.id}`, null);
      job.transcriptCount = undefined;
      job.transcriptSavedAt = undefined;
      this.subtitleFiles.set(job.id, subtitleFile);
    } else if (cachedSource) {
      this.database.setSetting(`text-source:${job.id}`, cachedSource.units);
      this.currentTranscripts.set(job.id, cachedSource.units);
      job.transcriptCount = cachedSource.units.length;
      job.transcriptSavedAt = cachedSource.savedAt;
    }
    this.persist(job);
    this.savePending();
    this.active.add(job.id);
    void this.run(job).catch(error => {
      job.status = 'failed';
      const detail = error instanceof Error ? error.message : String(error);
      const cause = error instanceof Error ? error.cause as { code?: string } | undefined : undefined;
      const code = cause?.code?.match(/^[A-Z0-9_]+$/)?.[0];
      job.message = /fetch failed|net::ERR_|terminated/i.test(detail)
        ? (job.failureStage === '读取逐字稿' ? '获取原文的网络请求失败' : 'AI 分析的网络请求失败') + '：' + detail + (code ? '（' + code + '）' : '') + '。已保存的原文会保留，可重试。'
        : detail;
      this.persist(job);
      this.savePending();
    }).finally(() => {
      this.active.delete(job.id);
      if (job.status === 'ready' || job.status === 'failed') {
        try {
          this.onJobSettled?.(job);
        } catch {
          // Notification or post-hook failure must never affect persisted job state.
        }
      }
    });
    return job;
  }

  private cleanName(input?: string) {
    const name = input?.trim();
    if (name && (name.length > 100 || /[\r\n]/.test(name))) throw new Error('回放名称请填写一行，最多 100 字');
    return name || undefined;
  }

  private cleanSessionTopic(input?: string) {
    const value = input?.replace(/[\r\n]+/g, '；').replace(/\s+/g, ' ').trim();
    if (value && value.length > 300) throw new Error('本场主题请填写在 300 字以内');
    return value || undefined;
  }

  private cleanTeacher(input?: string) {
    const teacher = input?.trim().normalize();
    if (teacher && (teacher.length > 40 || /[\r\n\t]/.test(teacher))) throw new Error('老师姓名请填写一行，最多 40 字');
    return teacher || undefined;
  }

  rename(jobId: string, name: string, teacher?: string): TextJob {
    const job = this.find(jobId);
    const nextName = this.cleanName(name);
    const nextTeacher = teacher === undefined ? job.teacher : this.cleanTeacher(teacher);
    job.name = nextName;
    job.teacher = nextTeacher;
    const accounts = this.database.listAccounts?.() ?? [];
    for (const clip of job.clips) {
      if (clip.confirmedFinal?.status === 'confirmed' && !teacherNamesMatch(clip.confirmedFinal.teacher, nextTeacher, accounts)) {
        clip.confirmedFinal = { ...clip.confirmedFinal, status: 'outdated' };
      }
    }
    this.persist(job);
    if (job.status !== 'ready') this.savePending();
    return job;
  }

  dismiss(jobId: string) {
    if (this.current.get(jobId)?.status !== 'failed') throw new Error('只可清除本次未完成的记录');
    this.current.delete(jobId);
    this.currentTranscripts.delete(jobId);
    this.subtitleFiles.delete(jobId);
    this.savePending();
  }

  delete(jobId: string, removeLearning = false): void {
    const job = this.find(jobId);
    if (job.status === 'running' || this.active.has(jobId) || this.pendingTranscripts.has(jobId)) {
      throw new Error('这场直播正在处理，请完成后再删除');
    }
    if (!this.database.replaceAndRemoveSettings) throw new Error('当前数据库不支持删除历史记录');

    const sourceKey = sourceCacheKey(job.url);
    const removedKeys = [`text-source:${jobId}`];
    if (!this.list().some(other => other.id !== jobId && sourceCacheKey(other.url) === sourceKey)) {
      removedKeys.push(sourceKey);
    }
    const samples = removeLearning ? [] : confirmedTextLearningSamples(job);
    this.database.replaceAndRemoveSettings({
      ...(samples.length ? { [retainedLearningKey]: [...this.retainedLearning(), ...samples] } : {}),
      [key]: this.stored().filter(item => item.id !== jobId),
      [pendingKey]: this.pendingJobs(jobId),
    }, removedKeys);
    this.current.delete(jobId);
    this.currentTranscripts.delete(jobId);
    this.subtitleFiles.delete(jobId);
  }

  retry(jobId: string, subtitleFile?: string, maxCandidates?: number) {
    const job = this.find(jobId);
    if (job.status === 'running') throw new Error('请先等待这场直播处理完成');
    const resolvedMax = maxCandidates !== undefined
      ? normalizeTextMaxCandidates(maxCandidates)
      : job.maxCandidates;
    if (job.status === 'ready') {
      const units = !subtitleFile && job.analysisRanges?.length ? this.cachedTranscript(job.id) : undefined;
      const cachedSource = units && { units, savedAt: job.transcriptSavedAt ?? new Date().toISOString() };
      return this.start([{ url: originalTextSource(job), name: job.name, teacher: job.teacher, sessionTopic: job.sessionTopic,
        maxCandidates: resolvedMax,
        analysisRanges: job.analysisRanges, focusRanges: job.focusRanges, sourceJobId: job.sourceJobId }], subtitleFile, cachedSource)[0];
    }
    if (this.active.size >= 3) throw new Error('最多同时处理 3 场，请等一场完成后重试');
    if (this.isUrlRunning(job.url)) throw new Error('同一个链接正在处理，请等待完成后重试');
    return this.launch(maxCandidates !== undefined ? { ...job, maxCandidates: resolvedMax } : job, subtitleFile);
  }

  private isUrlRunning(url: string) {
    return [...this.current.values()].some(item => item.url === url && this.active.has(item.id));
  }

  private assertCanReslice(job: TextJob) {
    if (job.status === 'running') throw new Error('请先等待这场直播处理完成');
    if (this.active.size >= 3) throw new Error('最多同时处理 3 场，请等一场完成后再重切');
    if (this.isUrlRunning(job.url)) throw new Error('同一个链接正在处理，请等待完成后再重切');
  }

  async reslice(jobId: string, ranges: TextAnalysisRange[], maxCandidates?: number): Promise<TextJob> {
    this.assertCanReslice(this.find(jobId));
    const analysisRanges = normalizeAnalysisRanges(ranges);
    const units = await this.transcript(jobId);
    const job = this.find(jobId);
    this.assertCanReslice(job);
    if (!units.some(unit => analysisRanges.some(range => overlapsRange(unit, range)))) {
      throw new Error('选定时间范围内没有原话，请调整起止时间');
    }
    const resolvedMax = maxCandidates !== undefined
      ? normalizeTextMaxCandidates(maxCandidates)
      : job.maxCandidates;
    return this.launch({ id: randomUUID(), url: job.url, originalUrl: job.originalUrl, name: job.name, source: job.source,
      teacher: job.teacher, sessionTopic: job.sessionTopic, maxCandidates: resolvedMax, analysisRanges, sourceJobId: job.id,
      createdAt: new Date().toISOString(), status: 'running', message: '', clips: [] }, undefined,
    { units, savedAt: job.transcriptSavedAt ?? new Date().toISOString() });
  }

  private find(jobId: string): TextJob {
    const job = this.list().find(item => item.id === jobId);
    if (!job) throw new Error('找不到这场直播的历史记录');
    return job;
  }

  private async loadUnits(job: TextJob, subtitleFile?: string) {
    if (!subtitleFile) {
      let cache = this.database.getSetting<SourceCache | undefined>(sourceCacheKey(job.url), undefined);
      if (!cache) {
        const earlier = this.stored().find(item => item.url === job.url && item.status === 'ready');
        const units = earlier && this.database.getSetting<TextUnit[] | undefined>(`text-source:${earlier.id}`, undefined);
        if (earlier && units?.length) cache = { units, savedAt: earlier.transcriptSavedAt ?? earlier.createdAt };
      }
      if (cache?.units.length) {
        job.message = '正在读取已保存的整场原文';
        return this.saveSource(job, cache);
      }
    }
    const { parts, cues } = await this.source.readTranscript(job.url, subtitleFile, message => {
      job.message = message;
      this.persist(job);
    });
    const valid = parts.filter(part => part.text.trim() && Number.isFinite(part.startMs) && Number.isFinite(part.endMs)
      && part.startMs >= 0 && part.endMs >= part.startMs).sort((a, b) => a.startMs - b.startMs);
    const units = cues ? valid.map((part, i) => ({ ...part, id: `S${i + 1}` })) : groupSource(valid);
    if (!units.length) throw new Error('没有可分析的带时间码原话');
    return this.saveSource(job, { units, savedAt: new Date().toISOString() });
  }

  private saveSource(job: TextJob, cache: SourceCache) {
    this.database.setSetting(sourceCacheKey(job.url), cache);
    this.database.setSetting(`text-source:${job.id}`, cache.units);
    if (job.status !== 'ready') this.currentTranscripts.set(job.id, cache.units);
    job.transcriptCount = cache.units.length;
    job.transcriptSavedAt = cache.savedAt;
    this.persist(job);
    if (job.status !== 'ready') this.savePending();
    return cache.units;
  }

  private cachedTranscript(jobId: string) {
    return this.currentTranscripts.get(jobId) ?? this.database.getSetting<TextUnit[] | undefined>(`text-source:${jobId}`, undefined);
  }

  async transcript(jobId: string): Promise<TextUnit[]> {
    const job = this.find(jobId);
    const cached = this.cachedTranscript(jobId);
    if (cached) return cached;
    if (job.status === 'running') throw new Error('逐字稿正在获取，请稍等');
    const pending = this.pendingTranscripts.get(jobId);
    if (pending) return pending;
    const work = this.loadUnits(job).then(units => {
      this.persist({ ...this.find(jobId), transcriptCount: units.length });
      return units;
    }).finally(() => this.pendingTranscripts.delete(jobId));
    this.pendingTranscripts.set(jobId, work);
    return work;
  }

  async supplement(jobId: string, startMs: number, endMs: number): Promise<TextClip> {
    const job = this.find(jobId);
    if (job.status === 'running') throw new Error('请等待这场直播处理完成');
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs || endMs - startMs > 30 * 60000) {
      throw new Error('请选择有效的起止时间，单次补选不超过 30 分钟');
    }
    const units = (await this.transcript(jobId)).filter(unit => overlapsRange(unit, { startMs, endMs }));
    if (!units.length) throw new Error('该范围内没有原话');
    const response = await this.model.textSelection(`${scanPrompt}\n只在给定时间范围内选最好的一个完整话题。可以返回空数组。`, units, 'analysis');
    const [candidate] = z.object({ candidates: z.array(candidateSchema).max(1) }).parse(response).candidates;
    if (!candidate) throw new Error('这段没有讲完整的话题，可调整时间范围再试');
    const clip = await this.selectClip({ ...candidate, topicAngle: candidate.topicAngle ?? undefined }, candidateUnits(units, candidate), job);
    const current = this.find(jobId);
    this.persist({ ...current, status: 'ready', clips: [...current.clips, clip], message: `已补选 1 条，现有 ${current.clips.length + 1} 条候选` });
    return clip;
  }

  recordDelivery(jobId: string, clipId: string, teacher: string, delivered: TextClip, result: TextFeishuExport) {
    const job = this.find(jobId);
    const clip = job.clips.find(item => item.id === clipId);
    const exportedAt = new Date().toISOString();
    teacher = this.cleanTeacher(teacher) ?? teacher;
    const accounts = this.database.listAccounts?.() ?? [];
    for (const item of job.clips) {
      if (item.confirmedFinal?.status === 'confirmed' && !teacherNamesMatch(item.confirmedFinal.teacher, teacher, accounts)) {
        item.confirmedFinal = { ...item.confirmedFinal, status: 'outdated' };
      }
    }
    if (clip?.initialEdit) clip.learning = { edit: editSnapshot(delivered), teacher, exportedAt };
    if (clip) clip.lastExport = { edit: editSnapshot(delivered), teacher, savedAt: exportedAt, documentId: result.documentId };
    this.persist({ ...job, teacher, deliveries: [
      {
        ...result,
        teacher,
        clipId,
        title: delivered.title,
        exportedAt,
        ...(result.bitableSync ? {
          bitableSynced: result.bitableSync.scheduleSynced,
          bitableMessage: result.bitableSync.message,
          bitableSyncedAt: result.bitableSync.scheduleSynced ? exportedAt : undefined,
        } : {}),
      },
      ...(job.deliveries ?? []).filter(item => item.clipId !== clipId),
    ] });
  }

  recordBitableSync(jobId: string, clipId: string, synced: boolean, message: string, backfilled = 0) {
    const job = this.find(jobId);
    const now = new Date().toISOString();
    this.persist({
      ...job,
      deliveries: (job.deliveries ?? []).map(delivery => delivery.clipId !== clipId ? delivery : {
        ...delivery,
        bitableSynced: synced,
        bitableMessage: message,
        bitableSyncedAt: synced ? now : delivery.bitableSyncedAt,
        bitableTranscriptBackfilled: backfilled,
      }),
    });
  }

  recordSync(jobId: string, documentId: string, title: string, error?: string, syncedClip?: TextClip) {
    const job = this.find(jobId);
    if (!error && syncedClip) {
      const clip = job.clips.find(c => c.id === syncedClip.id);
      const delivery = job.deliveries?.find(d => d.documentId === documentId);
      if (clip && delivery) {
        const syncedAt = new Date().toISOString();
        clip.lastExport = { edit: editSnapshot(syncedClip), teacher: delivery.teacher, savedAt: syncedAt, documentId };
        if (clip.initialEdit) clip.learning = { edit: editSnapshot(syncedClip), teacher: delivery.teacher, exportedAt: syncedAt };
      }
    }
    this.persist({ ...job, deliveries: job.deliveries?.map(delivery => delivery.documentId !== documentId ? delivery :
      error ? { ...delivery, syncError: error } : { ...delivery, title, syncedAt: new Date().toISOString(), syncError: undefined }) });
  }

  private retainedLearning() {
    return this.database.getSetting<TextLearningSample[]>(retainedLearningKey, []);
  }

  private globalRules(): GlobalRuleProfile {
    return this.database.getSetting<GlobalRuleProfile | undefined>(GLOBAL_RULES_SETTING_KEY, undefined)
      ?? createDefaultGlobalRuleProfile();
  }

  private excludedFeedbackKeysFor(account?: AccountProfile, globalProfile?: GlobalRuleProfile): Set<string> {
    const keys = new Set<string>();
    for (const item of globalProfile?.ruleConfig.archivedFeedbackKeys ?? []) keys.add(item);
    for (const item of globalProfile?.ruleConfig.mutedFeedbackKeys ?? []) keys.add(item);
    for (const item of account?.ruleConfig?.archivedFeedbackKeys ?? []) keys.add(item);
    for (const item of account?.ruleConfig?.mutedFeedbackKeys ?? []) keys.add(item);
    return keys;
  }

  learningSummary() { return buildTextLearning(this.list(), undefined, '', this.retainedLearning(), this.database.listAccounts?.() ?? []).summary; }

  private async run(job: TextJob) {
    let units = this.cachedTranscript(job.id);
    if (!units) {
      try {
        units = await this.loadUnits(job, this.subtitleFiles.get(job.id));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/已自动重试|已尝试 \d+ 次/.test(message) || !/fetch failed|terminated|ECONNRESET|ETIMEDOUT|timed? ?out|HTTP (?:429|5\d\d)/i.test(message)) throw error;
        job.message = '连接暂时失败，正在重新读取逐字稿';
        await new Promise(resolve => setTimeout(resolve, 1500));
        units = await this.loadUnits(job, this.subtitleFiles.get(job.id));
      }
    }
    job.transcriptCount = units.length;
    const scope = job.analysisRanges?.length ? job.analysisRanges : undefined;
    const assignedIds = new Set<string>();
    const rangeUnitGroups = scope ? scope.map(range => units.filter(unit => {
      if (assignedIds.has(unit.id) || !overlapsRange(unit, range)) return false;
      // A cue overlapping multiple ranges belongs to the earliest range only.
      assignedIds.add(unit.id);
      return true;
    })).filter(group => group.length) : [units];
    const scopedUnits = scope ? units.filter(unit => assignedIds.has(unit.id)) : units;
    if (!scopedUnits.length) throw new Error('选定时间范围内没有原话，请调整起止时间');
    let feedback: TopicFeedbackRef[] = [];
    let rejectedSpans: RejectedTopicSpan[] = [];
    const accounts = this.database.listAccounts?.() ?? [];
    const matchedAccount = findMatchingTeacherAccount(job.teacher, accounts);
    const globalProfile = this.globalRules();
    const excludedKeys = this.excludedFeedbackKeysFor(matchedAccount, globalProfile);
    const teacherId = resolveTeacherId(job.teacher, matchedAccount?.id);
    const teacherRulePack = resolveTeacherRulePack(job.teacher, matchedAccount);
    const stageRules = buildStageTeacherRules(globalProfile, matchedAccount, job.teacher);
    job.teacherId = teacherId;
    const outputLimit = normalizeTextMaxCandidates(job.maxCandidates);
    const selectionLearning = buildSelectionLearning(this.stored(), job, job.sessionTopic ?? '', accounts, (refs, spans) => {
      feedback = refs;
      rejectedSpans = spans;
    }, this.retainedLearning(), excludedKeys);
    const select = async (stage: TopicFeedbackStage, prompt: string, input: unknown, effort: 'low' | 'high' = 'high') => {
      const result = await this.model.textSelection(prompt, input, 'analysis', effort);
      if (feedback.length && !job.topicFeedbackUses?.some(use => use.stage === stage && JSON.stringify(use.feedback) === JSON.stringify(feedback))) {
        job.topicFeedbackUses = [...(job.topicFeedbackUses ?? []), { stage, respondedAt: new Date().toISOString(), feedback }];
        this.savePending();
      }
      return result;
    };
    const qualified = await this.chooseCandidates(job, scopedUnits, rangeUnitGroups, selectionLearning, rejectedSpans, select, teacherId, teacherRulePack, stageRules, outputLimit);
    const focusLabel = formatAnalysisRanges(job.focusRanges);
    if (qualified.length > outputLimit || qualified.length && (feedback.length || job.sessionTopic || job.focusRanges?.length)) {
      job.message = `正在从合格话题中择优，最多生成${outputLimit}条文字初稿`;
      this.persist(job);
    }
    const rankingContext = {
      teacher: job.teacher,
      teacherId,
      ruleVersion: TEXT_RULE_VERSION,
      promptVersion: TEXT_PROMPT_VERSION,
      teacherRulePack,
      stageRankRules: stageRules.rank,
      model: await this.model.getSelectionIdentity?.(),
      selectionLearning,
      sessionTopic: job.sessionTopic,
      analysisRanges: scope,
      focusRanges: job.focusRanges,
      focusRangesLabel: focusLabel || undefined,
    };
    const candidates = (await chooseTopSix(qualified, (prompt, input) => select('final', prompt, input), {
      get: hash => this.database.getSetting('text-top-six:' + hash, undefined),
      set: (hash, value) => this.database.setSetting('text-top-six:' + hash, value),
    }, rankingContext, feedback.length > 0 || Boolean(job.sessionTopic) || Boolean(job.focusRanges?.length), outputLimit)).slice(0, outputLimit);
    if (job.qualityAudit) job.qualityAudit = { ...job.qualityAudit, qualified: qualified.length, approved: candidates.length, outputLimit };
    const failures: string[] = [];
    job.failureStage = '整理候选';
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      const clipCacheKey = `text-clip-checkpoint:${job.id}:${createHash('sha256').update(JSON.stringify([
        candidate.startId,
        candidate.endId,
        candidate.unitIds ?? [],
        candidate.name,
      ])).digest('hex').slice(0, 16)}`;
      const cachedClip = this.database.getSetting<TextClip | undefined>(clipCacheKey, undefined);
      if (cachedClip) {
        job.clips.push(cachedClip);
        continue;
      }
      job.message = `正在生成文字初稿 · ${i + 1}/${candidates.length}`;
      this.persist(job);
      try {
        const clip = await this.selectClip(candidate, candidateUnits(scopedUnits, candidate), job);
        this.database.setSetting(clipCacheKey, clip);
        job.clips.push(clip);
      } catch (error) {
        failures.push(`${candidate.name}（${error instanceof Error ? error.message : String(error)}）`);
      }
    }
    job.status = failures.length && !job.clips.length ? 'failed' : 'ready';
    if (job.status === 'ready') delete job.failureStage;
    job.message = job.clips.length ? `已生成 ${job.clips.length} 条候选${failures.length ? `，${failures.length} 条未通过原话校验` : ''}`
      : failures.length ? `候选处理未完成：${failures.join('；')}` : qualified.length ? '最终择优未保留候选，整场原文已保留' : '本场筛选未保留候选，整场原文已保留，可查看质量复审原因';
    this.persist(job);
    if (job.status === 'failed') this.savePending();
  }

  private async chooseCandidates(job: TextJob, units: TextUnit[], rangeUnitGroups: TextUnit[][],
    selectionLearning: ReturnType<typeof buildSelectionLearning>,
    rejectedSpans: RejectedTopicSpan[],
    select: (stage: TopicFeedbackStage, prompt: string, input: unknown, effort?: 'low' | 'high') => Promise<unknown>,
    teacherId: string,
    teacherRulePack: ReturnType<typeof resolveTeacherRulePack>,
    stageRules: StageTeacherRules,
    outputLimit = MAX_TEXT_CANDIDATES): Promise<Candidate[]> {
    const modelIdentity = await this.model.getSelectionIdentity?.() ?? { model: 'test-model', baseUrl: '' };
    const scoped = Boolean(job.analysisRanges?.length);
    const groupById = new Map<string, number>();
    if (scoped) rangeUnitGroups.forEach((group, index) => group.forEach(unit => groupById.set(unit.id, index)));
    const withinScope = (candidate: Candidate) => {
      if (!scoped) return true;
      const group = groupById.get(candidate.startId);
      return group !== undefined && groupById.has(candidate.endId) && (candidate.crossSpan
        ? Boolean(candidate.unitIds?.every(id => groupById.has(id))) : group === groupById.get(candidate.endId));
    };
    const focusLabel = formatAnalysisRanges(job.focusRanges);
    const fingerprint = createHash('sha256').update(JSON.stringify({
      policy: 'module3-stage-rules-v1',
      ruleVersion: TEXT_RULE_VERSION,
      promptVersion: TEXT_PROMPT_VERSION,
      teacherId,
      teacherRulePack,
      stageScanRules: stageRules.scan,
      stageReviewRules: stageRules.review,
      scanPrompt,
      qualityPrompt,
      sessionTopic: job.sessionTopic,
      analysisRanges: scoped ? job.analysisRanges : undefined,
      focusRanges: job.focusRanges,
      crossSpanScanInstruction,
      crossSpanAssemblyPrompt,
      units,
      source: sourceCacheKey(job.url),
      teacher: job.teacher?.trim().normalize() ?? '',
      selectionLearning,
      rejectedSpans,
      modelIdentity,
      thinking: 'scan-low-review-high',
    })).digest('hex');
    const checkpointKey = 'text-selection-cache:' + fingerprint;
    const checkpoint = this.database.getSetting<{ fingerprint: string; candidates: Candidate[]; audit: NonNullable<TextJob['qualityAudit']> } | undefined>(checkpointKey, undefined);
    if (checkpoint?.fingerprint === fingerprint && checkpoint.candidates.every(withinScope)) {
      job.qualityAudit = { ...checkpoint.audit, reused: true };
      return checkpoint.candidates;
    }
    job.failureStage = '筛选话题';
    const windows = rangeUnitGroups.flatMap(group => scanWindows(group, scoped));
    const shortlist: Candidate[] = [];
    type CrossSpanRequest = z.infer<typeof crossSpanRequestSchema>;
    const requests: CrossSpanRequest[] = [];
    const supportIds = new Set<string>();
    const scanResult = z.object({
      candidates: z.array(candidateSchema.omit({ unitIds: true })),
      crossSpanRequests: z.array(crossSpanRequestSchema).max(4).optional(),
      supportUnitIds: z.array(z.string()).max(36).optional(),
    });
    for (let i = 0; i < windows.length; i++) {
      job.message = `正在筛选话题 · 已扫描 ${i}/${windows.length} 段`;
      this.persist(job);
      const window = windows[i];
      const scanKey = `text-scan-checkpoint:${fingerprint}:${i}`;
      const focusUnitIds = job.focusRanges?.length
        ? window.filter(unit => job.focusRanges!.some(range => overlapsRange(unit, range))).map(unit => unit.id)
        : undefined;
      const result = this.database.getSetting<z.infer<typeof scanResult> | undefined>(scanKey, undefined)
        ?? await this.validatedSelection(job, scanPrompt + '\n' + crossSpanScanInstruction,
          {
            units: window,
            selectionLearning,
            stageScanRules: stageRules.scan,
            sessionTopic: job.sessionTopic,
            ...(job.focusRanges?.length ? { focusRanges: job.focusRanges, focusRangesLabel: focusLabel, focusUnitIds } : {}),
            ...(teacherRulePack ? { teacherRulePack } : {}),
          }, raw => {
            const parsed = scanResult.parse(raw);
            const ids = new Set(window.map(unit => unit.id));
            const validCandidates = parsed.candidates.filter(candidate => {
              try {
                candidateUnits(window, candidate);
                return true;
              } catch {
                return false;
              }
            });
            if (parsed.candidates.length > 0 && validCandidates.length === 0) {
              throw new Error(candidateRangeError);
            }
            const validRequests = (parsed.crossSpanRequests ?? []).filter(request => {
              try {
                candidateUnits(window, request);
                return true;
              } catch {
                return false;
              }
            });
            const validSupportIds = (parsed.supportUnitIds ?? []).filter(id => ids.has(id));
            return {
              candidates: validCandidates,
              crossSpanRequests: validRequests.length ? validRequests : undefined,
              supportUnitIds: validSupportIds.length ? validSupportIds : undefined,
            };
          }, (prompt, input, effort) => select('scan', prompt, input, effort));
      this.database.setSetting(scanKey, result);
      shortlist.push(...result.candidates.map(item => ({ ...item, topicAngle: item.topicAngle ?? undefined })));
      requests.push(...result.crossSpanRequests ?? []);
      for (const id of result.supportUnitIds ?? []) supportIds.add(id);
    }

    const positions = new Map(units.map((unit, i) => [unit.id, i]));
    const uniqueRequests = new Map(requests.map(request => [`${request.startId}:${request.endId}`, request]));
    const anchors = [...uniqueRequests.values()].slice(0, outputLimit).map((request, i) => {
      const first = positions.get(request.startId)!;
      const last = positions.get(request.endId)!;
      const startMs = units[first].startMs;
      const endMs = units[last].endMs;
      const nearbyUnits = units.slice(Math.max(0, first - 8), last + 9)
        .filter(unit => unit.endMs >= startMs - 60000 && unit.startMs <= endMs + 60000);
      return { ...request, number: i + 1, units: nearbyUnits };
    });
    const assemblyNotes: NonNullable<TextJob['qualityAudit']>['decisions'] = [];
    if (anchors.length && supportIds.size) {
      job.message = '正在查找能补全优质话题的原话';
      this.persist(job);
      const assemblyKey = `text-cross-span:${fingerprint}`;
      try {
        const assembled = this.database.getSetting<Candidate[] | undefined>(assemblyKey, undefined)
          ?? await this.validatedSelection(job, crossSpanAssemblyPrompt, {
            anchors, supportUnits: units.filter(unit => supportIds.has(unit.id)), selectionLearning,
          }, raw => {
            const schema = candidateSchema.required({ unitIds: true }).extend({
              anchor: z.number().int().min(1).max(anchors.length),
              support: z.object({ id: z.string(), quote: z.string().trim().min(1) }),
            });
            const { candidates } = z.object({ candidates: z.array(schema).max(anchors.length) }).parse(raw);
            const used = new Set<number>();
            return candidates.map(({ anchor: number, support, ...candidate }) => {
              const anchor = anchors[number - 1];
              const nearby = new Set(anchor.units.map(unit => unit.id));
              const kept = candidateUnits(units, candidate);
              const evidence = kept.find(unit => unit.id === support.id);
              const start = units[positions.get(anchor.startId)!].startMs;
              const end = units[positions.get(anchor.endId)!].endMs;
              // Nearby sentences belong to the original passage, even across scan windows.
              const remote = evidence && (end + 60000 < evidence.startMs || evidence.endMs + 60000 < start);
              if (used.has(number) || !evidence?.text.includes(support.quote) || !remote || nearby.has(support.id)
                || kept.some(unit => !nearby.has(unit.id) && !supportIds.has(unit.id))
                || !kept.some(unit => unit.startMs >= start && unit.endMs <= end)) throw new Error(candidateRangeError);
              used.add(number);
              return { ...candidate, topicAngle: candidate.topicAngle ?? undefined, crossSpan: { reason: anchor.reason, value: anchor.value, gap: anchor.gap, support } };
            });
          }, (prompt, input) => select('scan', prompt, input));
        this.database.setSetting(assemblyKey, assembled);
        shortlist.push(...assembled);
      } catch {
        // Cross-span suggestions are optional. Completed local scans can still be reviewed.
        assemblyNotes.push({
          name: '跨段补充', approved: false, round: '跨段补充',
          reason: '跨段补充未能完成，已跳过本轮跨段组合，继续复审本段能讲清的候选。',
        });
      }
    }

    const unitsById = new Map(units.map(unit => [unit.id, unit]));
    const blocked: NonNullable<TextJob['qualityAudit']>['decisions'] = [];
    const eligible = shortlist.filter(withinScope).filter(candidate => {
      const rejected = rejectedSpans.find(span => span.startMs === unitsById.get(candidate.startId)?.startMs
        && span.endMs === unitsById.get(candidate.endId)?.endMs
        && (!span.unitIds || span.unitIds.join(',') === candidateUnits(units, candidate).map(unit => unit.id).join(',')));
      if (!rejected) return true;
      blocked.push({ name: candidate.name, approved: false, round: '人工反馈', reason: `这段原文已被你标记为不适合成片，原因是「${rejected.reason}」` });
      return false;
    });
    const negativeExamples = selectionLearning?.selectionFeedback?.teacherExamples.filter(sample => sample.verdict === 'bad') ?? [];
    const screened = await screenTextCandidates(eligible, units,
      (prompt, input) => select('review', prompt, input),
      message => { job.message = message; this.persist(job); }, {
        get: hash => this.database.getSetting(`text-quality-batch:${fingerprint}:${hash}`, undefined)
          ?? (scoped ? undefined : this.database.getSetting(`text-quality-batch:${job.id}:${hash}`, undefined)),
        set: (hash, value) => this.database.setSetting(`text-quality-batch:${fingerprint}:${hash}`, value),
      }, selectionLearning, negativeExamples, { teacherId, teacherRulePack, stageReviewRules: stageRules.review });
    job.qualityAudit = {
      proposed: shortlist.length,
      approved: screened.candidates.length,
      extraReview: screened.extraReview,
      policyVersion: 'r4-three-layer-v1',
      ruleVersion: TEXT_RULE_VERSION,
      promptVersion: TEXT_PROMPT_VERSION,
      teacherId,
      model: modelIdentity.model,
      thinking: '初选低强度思考 · 复审高强度思考',
      decisions: [...assemblyNotes, ...blocked, ...screened.decisions],
    };
    this.database.setSetting(checkpointKey, { fingerprint, candidates: screened.candidates, audit: job.qualityAudit });
    this.persist(job);
    return screened.candidates;
  }

  private async validatedSelection<T>(job: TextJob, prompt: string, input: unknown, validate: (raw: unknown) => T,
    select: (prompt: string, input: unknown, effort?: 'low' | 'high') => Promise<unknown>): Promise<T> {
    let previousOutput: unknown;
    try {
      previousOutput = await select(prompt, input, 'low');
      return validate(previousOutput);
    } catch (error) {
      if (!(error instanceof z.ZodError || error instanceof SyntaxError || error instanceof Error && error.message === candidateRangeError)) throw error;
      const detail = error instanceof z.ZodError ? error.issues.slice(0, 5).map(issue => issue.path.join('.')).join('、') : 'JSON 格式或原文位置';
      job.message = '模型输出缺字段或时间范围有误，正在重试当前阶段';
      try {
        return validate(await select(
          `${prompt}\n请修复上一份输出。每条候选都必须有 name、startId、endId、topicValue、completeness，其中 completeness 必须引用本场证据说明讲完整了什么。不设数量配额；只保留值得制作且完整的题。只返回符合当前任务要求的完整 JSON。`,
          { source: input, previousOutput, requiredCorrections: detail }));
      } catch (retryError) {
        if (retryError instanceof z.ZodError || retryError instanceof SyntaxError || retryError instanceof Error && retryError.message === candidateRangeError) {
          throw new Error(`DeepSeek 两次返回的选题格式不符合要求，请重试。检查项：${detail}`);
        }
        throw retryError;
      }
    }
  }

  private async selectClip(candidate: Candidate, units: TextUnit[], job: TextJob): Promise<TextClip> {
    const map = new Map(units.map(unit => [unit.id, unit]));
    const accounts = this.database.listAccounts?.() ?? [];
    const matchedAccount = findMatchingTeacherAccount(job.teacher, accounts);
    const globalProfile = this.globalRules();
    const excludedKeys = this.excludedFeedbackKeysFor(matchedAccount, globalProfile);
    const teacherId = job.teacherId ?? resolveTeacherId(job.teacher, matchedAccount?.id);
    const teacherRulePack = resolveTeacherRulePack(job.teacher, matchedAccount);
    const stageRules = buildStageTeacherRules(globalProfile, matchedAccount, job.teacher);
    const editorialLearning = buildTextLearning(this.stored(), job, candidate.name, this.retainedLearning(), accounts, excludedKeys).context;
    const learnedSelection = buildSelectionLearning(this.stored(), job, candidate.name, accounts, undefined, this.retainedLearning(), excludedKeys);
    const selectionLearning = learnedSelection && (learnedSelection.selectionFeedback || learnedSelection.accountReference)
      ? { selectionFeedback: learnedSelection.selectionFeedback, accountReference: learnedSelection.accountReference } : undefined;
    let feedback: string | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const raw = await this.model.textSelection(editPrompt + (editorialLearning ? '\n过往改稿经验只用于判断取舍。generalRules 是跨老师的通用经验，teacherExperience 只属于当前老师。以本场口播通顺、因果完整为先，仅引用当前 units 的原话。' : ''),
          { candidate, units, feedback, stageEditRules: stageRules.edit, editorialLearning, selectionLearning }, 'analysis', 'low');
        const plan = modelPlan.parse(raw);
        const hooks = plan.hooks.map(hook => resolveQuote(hook, map));
        const hook = hooks[plan.selectedHook] ?? hooks[0];
        if (!hook) throw new Error('开头编号不合法');
        const seenBodyIds = new Set<string>();
        const uniqueBodyQuotes = plan.body.filter(part => {
          if (seenBodyIds.has(part.id)) return false;
          seenBodyIds.add(part.id);
          return true;
        });
        const body = uniqueBodyQuotes.map(part => resolveQuote(part, map));
        const titles = [...new Set(plan.titles.map(title => title.text))];
        const edit = validateTextEdit({ title: titles[0], hook, repeatHook: false, body }, units);
        if (!edit.body.length) throw new Error('候选缺少正文');
        const primaryRole: TextClipRole = inferPrimaryRole(undefined, candidate.primaryRole);
        const topicAngle = inferTopicAngle(`${candidate.name} ${edit.title}`, candidate.topicAngle);
        const angleRotationWarning = detectAngleRotationReminder(
          this.stored(),
          job,
          `${candidate.name} ${edit.title}`,
          topicAngle,
          teacherRulePack?.angleRotationDays ?? 14,
        );
        return {
          ...edit,
          initialEdit: editSnapshot(edit),
          id: randomUUID(),
          name: candidate.name,
          topicValue: candidate.topicValue,
          completeness: candidate.completeness,
          units,
          titles,
          hooks,
          notes: plan.notes ?? [],
          primaryRole,
          ...(topicAngle ? { topicAngle } : {}),
          teacherId,
          ruleVersion: TEXT_RULE_VERSION,
          promptVersion: TEXT_PROMPT_VERSION,
          ...(angleRotationWarning ? { angleRotationWarning } : {}),
        };
      } catch (error) {
        feedback = error instanceof Error ? error.message : String(error);
      }
    }
    throw new Error(feedback);
  }

  get(jobId: string, clipId: string) {
    const job = this.list().find(item => item.id === jobId);
    const clip = job?.clips.find(item => item.id === clipId);
    if (!job || !clip || job.status === 'running') throw new Error('请等待候选生成完成');
    return { job, clip };
  }

  rateTopic(jobId: string, clipId: string, verdict: TextTopicVerdict, reason: string) {
    const { job, clip } = this.get(jobId, clipId);
    if (!['good', 'bad', 'incomplete', 'duplicate', 'deferred'].includes(verdict)) throw new Error('请选择有效的采用或未采用原因');
    reason = reason.trim();
    if (!reason || reason.length > 800) throw new Error('请填写选题判断的具体原因，最多800字');
    const history = [...(clip.topicFeedbackHistory ?? [])];
    if (clip.topicFeedback && !history.some(item => item.updatedAt === clip.topicFeedback!.updatedAt && item.verdict === clip.topicFeedback!.verdict)) {
      history.push(clip.topicFeedback);
    }
    clip.topicFeedback = { verdict, reason, teacher: job.teacher?.trim().normalize() ?? '', updatedAt: new Date().toISOString() };
    clip.topicFeedbackHistory = [...history, clip.topicFeedback];
    this.persist(job);
    return clip;
  }

  clearTopicFeedback(jobId: string, clipId: string) {
    const { job, clip } = this.get(jobId, clipId);
    clip.topicFeedbackHistory = [...(clip.topicFeedbackHistory ?? []), { verdict: 'cleared', reason: '用户撤销选题反馈', teacher: clip.topicFeedback?.teacher ?? job.teacher ?? '', updatedAt: new Date().toISOString() }];
    delete clip.topicFeedback;
    this.persist(job);
    return clip;
  }

  confirmFinal(jobId: string, clipId: string, note = '', expectedEdit?: TextEdit) {
    const { job, clip } = this.get(jobId, clipId);
    if (expectedEdit && JSON.stringify(expectedEdit) !== JSON.stringify(editSnapshot(clip))) throw new Error('稿件已在其他位置更新，请刷新后确认当前版本');
    if (typeof note !== 'string' || note.length > 800) throw new Error('定稿备注最多800字');
    if (!clip.body.length) throw new Error('请先完成正文');
    if (!clip.initialEdit) throw new Error('这条旧记录缺少模型初稿，请先重新生成，才能确认完整对比学习');
    const teacher = job.teacher?.trim().normalize();
    if (!teacher) throw new Error('请先填写老师姓名，以免把不同老师的偏好混用');
    if (finalVersionMatches(clip) && clip.confirmedFinal?.note === note.trim()) return clip;
    const version = { revision: (clip.confirmedFinal?.revision ?? 0) + 1, edit: editSnapshot(clip), teacher,
      confirmedAt: new Date().toISOString(), note: note.trim(), status: 'confirmed' as const };
    clip.confirmedFinal = version;
    clip.finalHistory = [...(clip.finalHistory ?? []), structuredClone(version)];
    this.persist(job);
    return clip;
  }

  withdrawFinal(jobId: string, clipId: string) {
    const { job, clip } = this.get(jobId, clipId);
    if (clip.confirmedFinal) clip.confirmedFinal = { ...clip.confirmedFinal, status: 'withdrawn' };
    this.persist(job);
    return clip;
  }

  markClipProduced(jobId: string, clipId: string, outputDir: string) {
    try {
      const { job, clip } = this.get(jobId, clipId);
      clip.producedAt = new Date().toISOString();
      clip.producedDir = outputDir;
      this.persist(job);
      return clip;
    } catch {
      return null;
    }
  }

  save(jobId: string, clipId: string, input: unknown): TextClip {
    const { job, clip } = this.get(jobId, clipId);
    const edit = validateTextEdit(input, clip.units);
    const changed = JSON.stringify(edit) !== JSON.stringify(editSnapshot(clip));
    if (changed && !clip.initialEdit) clip.initialEdit = editSnapshot(clip);
    clip.title = edit.title;
    clip.hook = edit.hook;
    if (edit.hookPicks?.length) clip.hookPicks = edit.hookPicks;
    else delete clip.hookPicks;
    clip.repeatHook = edit.repeatHook;
    clip.body = edit.body;
    if (changed && clip.confirmedFinal?.status === 'confirmed') clip.confirmedFinal = { ...clip.confirmedFinal, status: 'outdated' };
    if (changed) delete clip.review;
    this.persist(job);
    return clip;
  }

  async review(jobId: string, clipId: string): Promise<TextClip> {
    const { clip } = this.get(jobId, clipId);
    const sequence = readingOrder(clip);
    if (!sequence.length) throw new Error('请先选择开头或正文');
    const revision = JSON.stringify({ title: clip.title, sequence });
    const raw = await this.model.textSelection(reviewPrompt, { title: clip.title, sequence }, 'analysis');
    const review = reviewSchema.parse(raw);
    if (review.issues.some(issue => issue.to > sequence.length || issue.from > issue.to || issue.to - issue.from > 1)) {
      throw new Error('模型返回的通读位置有误，请重试');
    }
    const current = this.get(jobId, clipId);
    if (JSON.stringify({ title: current.clip.title, sequence: readingOrder(current.clip) }) !== revision) {
      throw new Error('通读期间稿件有变更，请按最新稿重新检查');
    }
    current.clip.review = review;
    this.persist(current.job);
    return current.clip;
  }
}

