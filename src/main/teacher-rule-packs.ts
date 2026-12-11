import { createHash } from 'node:crypto';
import type { AccountProfile } from '../shared/types';
import {
  normalizeTeacherKey,
  stripSafeTeacherAnnotation,
} from '../shared/teacher-matching';
import {
  createDefaultGlobalRuleProfile,
  createDefaultHuTeacherSnapshot,
  createDefaultLiuTeacherSnapshot,
  createDefaultZengTeacherSnapshot,
  ensureTeacherRuleConfig,
  MAX_ACTIVE_SHORT_EXAMPLES,
  normalizeStringList,
  type GlobalRuleProfile,
  type TeacherShortExample,
} from '../shared/teacher-rules';
import {
  TEXT_PROMPT_VERSION,
  TEXT_RULE_VERSION,
  textTopicAngleLabels,
  type TextClipRole,
  type TextJob,
  type TextTopicAngle,
} from '../shared/text-selection';

export interface TeacherRulePack {
  teacherId: string;
  packId: string;
  packVersion: string;
  displayName: string;
  audienceScope: string;
  /** Strictly for recall & ranking boosts; never used as a hard rejection gate. */
  recallKeywords: string[];
  rules: string[];
  angleRotationDays?: number;
  dualEngineHint?: string;
}

export interface StageShortExampleRef {
  kind: 'positive' | 'negative';
  title: string;
  hook?: string;
  excerpt: string;
  note?: string;
}

export interface StageTeacherRules {
  teacherId: string;
  teacherName: string;
  ruleVersionTag: string;
  scan: {
    globalRules: string[];
    audience?: string;
    selectionRules: string[];
    recallKeywords: string[];
    recallNote: string;
    shortExamples: Array<Pick<StageShortExampleRef, 'kind' | 'title' | 'note'>>;
    exampleBoundary: string;
  };
  review: {
    globalRules: string[];
    audience?: string;
    selectionRules: string[];
    forbiddenTopics: string[];
    sensitiveWords: string[];
    redlineNote: string;
  };
  rank: {
    globalRules: string[];
    audience?: string;
    selectionRules: string[];
    recallKeywords: string[];
    rankingNote: string;
  };
  edit: {
    globalEditingStyle: string;
    editingStyle?: string;
    fillerWords: string[];
    shortExamples: StageShortExampleRef[];
    exampleBoundary: string;
  };
}

export const THREE_ROLE_SELECTION_SPEC = `三层选片架构与反误杀标准（规则版本 ${TEXT_RULE_VERSION}）：
1. 第一层（全局通用底线）：必须逐字可溯源本场原文、脱离上下文独立可理解、严守禁止话题与敏感词红线、成片不少于 15 秒防止残片；优先捞完整展开论证的扎实段落，避免 40–55 秒没讲透的半成品碎片。
2. 第二层（内容类型豁免说明，绝不追求三角色均衡或配比）：每条候选可标记最贴近的 primaryRole，仅用于避免不同类型内容被错误标准误杀——完全按内容本身质量与该老师自身规则选稿，不做角色比例均衡：
   - reach（曝光拉新型）：强观点、反常识或高传播情绪抓手；豁免长篇条件与行动方案。
   - convert（强涨粉转化型）：交付具体选择答案（谁、什么条件、选什么、为什么），有清晰判断依据。
   - share（社交转发型）：真实故事、家长共鸣或避坑见闻；豁免分数线与报考指令。
3. 第三层（老师个性层）：按当前老师自己的选题规则、优先关注词与编稿规范生效；优先关注词仅用于召回与排序加分，绝不作为硬杀门槛，也不跨老师套用。`;

export const HU_TEACHER_RECALL_KEYWORDS = [
  '法学', '五院四系', '财经', '会计', '金融', '两财一贸',
  '汉语言', '新传', '新闻传播', '小语种', '考公', '选调', '体制内',
  '全国跨省对比', '文科', '政法', '社科大', '对外经贸', '中南财', '华东政法', '西政',
];

export const HU_TEACHER_RULE_PACK: TeacherRulePack = {
  teacherId: 'teacher_hu',
  packId: 'hu-national-liberal-arts',
  packVersion: '2026-12-06-module3-v2',
  displayName: '胡老师·全国文科升学决策',
  audienceScope: '全国文科生与家长（跨省共性升学决策优先）',
  recallKeywords: HU_TEACHER_RECALL_KEYWORDS,
  rules: [
    '决策类内容必须交付具体选择答案（谁、什么条件、选什么、为什么）；纯校名介绍或概念铺垫不列为优先候选。',
    '院校或专业对比（2 个或 3 个对象）只要讲清真实差异、适用条件或明确选择结论，均可独立成条（不限制必须有院校身份落差，同档对比有干货同样保留）；正文起手必须明确列出参与对比的全部对象。',
    '时长按题型走、不搞一刀切：普通单问题优先 1–2.5 分钟（一问一答、结论独立）；3–5 分钟专门留给多校横评或分数段合集。',
    '单校题标题与前 5 秒必须带明确结论钩子（禁用“XX怎么样 / 专业推荐”类水标题），必须有原片真实依据支撑，不硬造输赢；院校对比标题控制在 30 字内并写清对比对象或条件。',
  ],
};

export function isHuTeacherName(name?: string): boolean {
  const base = stripSafeTeacherAnnotation(normalizeTeacherKey(name));
  return Boolean(base && /胡老师/u.test(base));
}

export function isLiuTeacherName(name?: string): boolean {
  const base = stripSafeTeacherAnnotation(normalizeTeacherKey(name));
  return Boolean(base && /刘老师/u.test(base));
}

export function isZengTeacherName(name?: string): boolean {
  const base = stripSafeTeacherAnnotation(normalizeTeacherKey(name));
  return Boolean(base && /曾老师/u.test(base));
}

export function resolveTeacherId(teacherName?: string, accountId?: string): string {
  if (accountId?.trim()) return accountId.trim();
  const normalized = stripSafeTeacherAnnotation(normalizeTeacherKey(teacherName));
  if (!normalized) return 'teacher_unassigned';
  if (isHuTeacherName(normalized)) return HU_TEACHER_RULE_PACK.teacherId;
  if (isZengTeacherName(normalized)) return 'teacher_zeng';
  if (isLiuTeacherName(normalized)) return 'teacher_liu';
  return 'teacher_' + createHash('sha256').update(normalized).digest('hex').slice(0, 12);
}

export function resolveTeacherRulePack(
  teacherName?: string,
  account?: Pick<AccountProfile, 'id' | 'name' | 'aliases' | 'audience' | 'selectionPrinciples' | 'ruleConfig'>,
): TeacherRulePack | undefined {
  if (account?.ruleConfig) {
    const enabledRules = account.ruleConfig.selectionRules
      .filter((item) => item.enabled && item.text.trim())
      .map((item) => item.text.trim());
    const recallKeywords = normalizeStringList(account.ruleConfig.recallKeywords);
    if (enabledRules.length || recallKeywords.length) {
      const effectiveName = account.name?.trim() || teacherName?.trim() || '';
      const isHu = isHuTeacherName(effectiveName) || (account.aliases ?? []).some(isHuTeacherName);
      return {
        teacherId: resolveTeacherId(effectiveName, account.id),
        packId: isHu ? HU_TEACHER_RULE_PACK.packId : `account-${account.id}`,
        packVersion: `v${account.ruleConfig.currentVersion || 1}`,
        displayName: effectiveName,
        audienceScope: account.audience?.trim() || (isHu ? HU_TEACHER_RULE_PACK.audienceScope : ''),
        recallKeywords,
        rules: enabledRules,
      };
    }
  }
  const candidates = [account?.name, ...(account?.aliases ?? []), teacherName].filter(Boolean);
  if (candidates.some((item) => isHuTeacherName(item))) {
    const effectiveName = account?.name?.trim() || teacherName?.trim() || '';
    return {
      ...HU_TEACHER_RULE_PACK,
      teacherId: resolveTeacherId(effectiveName, account?.id),
    };
  }
  return undefined;
}

/**
 * Build stage-specific rules for the 4 pipeline stages:
 * 1) scan (初扫捞题)  2) review (原文复审 + 红线硬拦截)
 * 3) rank (最终择优)  4) edit (逐条编稿)
 */
export function buildStageTeacherRules(
  globalProfile: GlobalRuleProfile | undefined,
  account: AccountProfile | undefined,
  teacherName?: string,
): StageTeacherRules {
  const effectiveGlobal = globalProfile ?? createDefaultGlobalRuleProfile();
  const globalRules = (effectiveGlobal.ruleConfig.selectionRules ?? [])
    .filter((item) => item.enabled && item.text.trim())
    .map((item) => item.text.trim());
  const globalEditingStyle = effectiveGlobal.ruleConfig.editingStyle?.trim() ?? '';

  const effectiveTeacherName = account?.name?.trim() || teacherName?.trim() || '';
  const teacherId = resolveTeacherId(effectiveTeacherName, account?.id);

  let audience = account?.audience?.trim() || '';
  let selectionRules: string[] = [];
  let recallKeywords: string[] = [];
  let editingStyle = '';
  let teacherFillers: string[] = [];
  let teacherForbidden: string[] = [];
  let teacherSensitive: string[] = [];
  let activeExamples: TeacherShortExample[] = [];
  let teacherVersionTag = 'default';

  if (account) {
    const cfg = ensureTeacherRuleConfig(account);
    teacherVersionTag = `v${cfg.currentVersion || 1}`;
    audience = account.audience?.trim() || audience;
    selectionRules = cfg.selectionRules.filter((item) => item.enabled && item.text.trim()).map((item) => item.text.trim());
    recallKeywords = normalizeStringList(cfg.recallKeywords);
    editingStyle = cfg.editingStyle?.trim() || '';
    teacherFillers = normalizeStringList(account.fillerWords);
    teacherForbidden = normalizeStringList(account.forbiddenTopics);
    teacherSensitive = normalizeStringList(account.sensitiveWords);
    activeExamples = cfg.shortExamples.filter((ex) => ex.enabled).slice(0, MAX_ACTIVE_SHORT_EXAMPLES);
  } else if (isHuTeacherName(effectiveTeacherName)) {
    const preset = createDefaultHuTeacherSnapshot();
    audience = preset.audience;
    selectionRules = preset.selectionRules.map((item) => item.text);
    recallKeywords = preset.recallKeywords;
    editingStyle = preset.editingStyle;
    activeExamples = preset.shortExamples.slice(0, MAX_ACTIVE_SHORT_EXAMPLES);
    teacherVersionTag = 'builtin-hu';
  } else if (isLiuTeacherName(effectiveTeacherName)) {
    const preset = createDefaultLiuTeacherSnapshot();
    audience = preset.audience;
    selectionRules = preset.selectionRules.map((item) => item.text);
    recallKeywords = preset.recallKeywords;
    editingStyle = preset.editingStyle;
    teacherFillers = preset.fillerWords;
    activeExamples = preset.shortExamples.slice(0, MAX_ACTIVE_SHORT_EXAMPLES);
    teacherVersionTag = 'builtin-liu';
  } else if (isZengTeacherName(effectiveTeacherName)) {
    const preset = createDefaultZengTeacherSnapshot();
    audience = preset.audience;
    selectionRules = preset.selectionRules.map((item) => item.text);
    recallKeywords = preset.recallKeywords;
    editingStyle = preset.editingStyle;
    activeExamples = preset.shortExamples.slice(0, MAX_ACTIVE_SHORT_EXAMPLES);
    teacherVersionTag = 'builtin-zeng';
  }

  const mergedFillers = normalizeStringList([
    ...(effectiveGlobal.fillerWords ?? []),
    ...teacherFillers,
  ]);
  const mergedForbidden = normalizeStringList([
    ...(effectiveGlobal.forbiddenTopics ?? []),
    ...teacherForbidden,
  ]);
  const mergedSensitive = normalizeStringList([
    ...(effectiveGlobal.sensitiveWords ?? []),
    ...teacherSensitive,
  ]);

  const exampleRefs: StageShortExampleRef[] = activeExamples.map((ex) => ({
    kind: ex.kind,
    title: ex.title.slice(0, 50),
    hook: ex.hook?.slice(0, 100),
    excerpt: ex.excerpt.slice(0, 220),
    note: ex.note?.slice(0, 140),
  }));

  const exampleBoundary = '精选短例仅用于参考选题视角、标题/开头力度和正文剪裁节奏；严禁把旧例中的学校、分数、年份或事实搬进本场原文。';

  return {
    teacherId,
    teacherName: effectiveTeacherName,
    ruleVersionTag: `g${effectiveGlobal.ruleConfig.currentVersion || 1}:${teacherVersionTag}`,
    scan: {
      globalRules,
      audience: audience || undefined,
      selectionRules,
      recallKeywords,
      recallNote: '优先关注词仅用于召回与排序加分，绝不作为硬杀门槛。',
      shortExamples: exampleRefs.map(({ kind, title, note }) => ({ kind, title, note })),
      exampleBoundary,
    },
    review: {
      globalRules,
      audience: audience || undefined,
      selectionRules,
      forbiddenTopics: mergedForbidden,
      sensitiveWords: mergedSensitive,
      redlineNote: '禁止话题与敏感词为最高优先级硬红线，候选若触碰直接判不通过并写明触碰项；其余选题规则按本老师质量标准判断。',
    },
    rank: {
      globalRules,
      audience: audience || undefined,
      selectionRules,
      recallKeywords,
      rankingNote: '完全按内容本身质量与本老师规则偏好排序；绝不追求三角色均衡或配比。',
    },
    edit: {
      globalEditingStyle,
      editingStyle: editingStyle || undefined,
      fillerWords: mergedFillers,
      shortExamples: exampleRefs,
      exampleBoundary,
    },
  };
}

/**
 * Deterministic hard-redline matcher for sensitive words during Stage 2 (Quality Gate).
 */
export function matchHardSensitiveWords(sensitiveWords: string[], text: string): string[] {
  if (!sensitiveWords.length || !text) return [];
  const normalizedText = text.normalize('NFC').toLowerCase();
  const hits: string[] = [];
  for (const raw of sensitiveWords) {
    const word = raw.trim();
    if (!word) continue;
    if (normalizedText.includes(word.normalize('NFC').toLowerCase())) {
      hits.push(word);
    }
  }
  return [...new Set(hits)];
}

/**
 * Purely additive recall/ranking bonus (0..12). Never acts as a hard rejection gate.
 */
export function scoreTeacherRecallBonus(pack: TeacherRulePack | undefined, text: string): number {
  if (!pack?.recallKeywords.length || !text) return 0;
  let hits = 0;
  for (const keyword of pack.recallKeywords) {
    if (text.includes(keyword)) hits += 1;
  }
  return Math.min(12, hits * 3);
}

export function inferPrimaryRole(valueType?: string, explicit?: TextClipRole): TextClipRole {
  if (explicit === 'reach' || explicit === 'convert' || explicit === 'share') return explicit;
  if (valueType === 'story' || valueType === 'emotion') return 'share';
  if (valueType === 'insight') return 'reach';
  return 'convert';
}

const DOMAIN_PATTERNS: Array<{ domain: string; pattern: RegExp }> = [
  { domain: '法学', pattern: /法学|政法|五院四系|律所|司法考试|法考/u },
  { domain: '财经', pattern: /财经|会计|金融|两财一贸|对外经贸|经贸|审计|税务|财管/u },
  { domain: '汉语言', pattern: /汉语言|中文系|文学/u },
  { domain: '新传', pattern: /新传|新闻传播|广告学|传媒/u },
  { domain: '小语种', pattern: /小语种|外语|英语|法语|德语|日语|西语/u },
  { domain: '考公体制', pattern: /考公|选调|体制内|公务员|事业编/u },
];

export function detectTopicDomain(text: string): string | undefined {
  return DOMAIN_PATTERNS.find(item => item.pattern.test(text))?.domain;
}

const ANGLE_PATTERNS: Array<{ angle: TextTopicAngle; pattern: RegExp }> = [
  { angle: 'pitfall', pattern: /避坑|警惕|慎选|别报|不要报|劝退|踩坑|误区/u },
  { angle: 'grad_path', pattern: /读研|考研|保研|深造|硕士|直博/u },
  { angle: 'career_system', pattern: /就业|考公|选调|体制|校招|招聘|工资|岗位|出路/u },
  { angle: 'score_trend', pattern: /分数|位次|省排|涨分|降分|捡漏|走势|分数线|趋势/u },
  { angle: 'school_title', pattern: /称号|头衔|985|211|双一流|双非|五院四系|两财一贸/u },
  { angle: 'school_choice', pattern: /怎么选|选哪个|对比|vs|PK|院校选择|报哪所/iu },
];

export function inferTopicAngle(text: string, explicit?: TextTopicAngle): TextTopicAngle | undefined {
  if (explicit) return explicit;
  return ANGLE_PATTERNS.find(item => item.pattern.test(text))?.angle;
}

/**
 * Legacy helper kept for backwards test compatibility.
 */
export function detectAngleRotationReminder(
  jobs: TextJob[],
  currentJob: Pick<TextJob, 'id' | 'teacher' | 'createdAt'>,
  topicText: string,
  topicAngle?: TextTopicAngle,
  rotationDays = 14,
): string | undefined {
  const teacher = currentJob.teacher?.trim().normalize();
  if (!teacher) return undefined;
  const domain = detectTopicDomain(topicText);
  const angle = inferTopicAngle(topicText, topicAngle);
  if (!domain || !angle) return undefined;
  const nowMs = Date.parse(currentJob.createdAt) || Date.now();
  const windowMs = rotationDays * 24 * 60 * 60 * 1000;
  for (const job of jobs) {
    if (job.id === currentJob.id || job.status !== 'ready') continue;
    if (job.teacher?.trim().normalize() !== teacher) continue;
    const jobMs = Date.parse(job.createdAt);
    if (!Number.isFinite(jobMs) || nowMs - jobMs > windowMs || jobMs > nowMs + 60_000) continue;
    for (const clip of job.clips) {
      const clipText = `${clip.name} ${clip.title}`;
      const clipDomain = detectTopicDomain(clipText);
      const clipAngle = inferTopicAngle(clipText, clip.topicAngle);
      if (clipDomain === domain && clipAngle === angle) {
        return `角度轮换提醒：近 ${rotationDays} 天内已出过「${domain} · ${textTopicAngleLabels[angle]}」方向（《${clip.title}》），建议换切入角度或错峰排期。`;
      }
    }
  }
  return undefined;
}

/** Legacy metric helper kept for backwards test compatibility. */
export function computeConversionRatePerMille(followers: number, views: number): number {
  if (!Number.isFinite(followers) || !Number.isFinite(views) || views <= 0) return 0;
  return Number(((followers / views) * 1000).toFixed(2));
}

export function selectionVersionMetadata(teacherId: string, pack?: TeacherRulePack) {
  return {
    ruleVersion: TEXT_RULE_VERSION,
    promptVersion: TEXT_PROMPT_VERSION,
    teacherId,
    packId: pack?.packId ?? 'default',
    packVersion: pack?.packVersion ?? 'default',
  };
}
