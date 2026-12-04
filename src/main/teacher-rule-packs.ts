import { createHash } from 'node:crypto';
import type { AccountProfile } from '../shared/types';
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

export const THREE_ROLE_SELECTION_SPEC = `三层选片架构与三角色标准（规则版本 ${TEXT_RULE_VERSION}）：
1. 第一层（通用底线）：必须逐字可溯源本场原文、脱离上下文独立可理解、严守禁词/敏感词与合规安全红线、成片不少于 15 秒防止残片。
2. 第二层（三角色层，每条候选单选 1 个主角色 primaryRole）：
   - reach（曝光拉新型）：强观点、反常识或高传播情绪抓手；豁免长篇条件与行动方案，允许 25–60 秒短强观点。
   - convert（强涨粉转化型）：交付具体选择答案（谁、什么条件、选什么、为什么），有清晰判断依据；转粉率统一按播放量作分母。
   - share（社交转发型）：真实故事、家长共鸣或避坑见闻；豁免分数线与报考指令。
3. 第三层（老师个性层）：按老师配置包做召回与排序加分，不得把某位老师的专属词库或风格规则当作跨老师硬杀门槛。`;

export const HU_TEACHER_RECALL_KEYWORDS = [
  '法学', '五院四系', '财经', '会计', '金融', '两财一贸',
  '汉语言', '新传', '新闻传播', '小语种', '考公', '选调', '体制内',
  '全国跨省对比', '文科', '政法', '社科大', '对外经贸', '中南财', '华东政法', '西政',
];

export const HU_TEACHER_RULE_PACK: TeacherRulePack = {
  teacherId: 'teacher_hu',
  packId: 'hu-national-liberal-arts',
  packVersion: '2026-12-03-r4-sandbox-v1',
  displayName: '胡老师·全国文科升学决策',
  audienceScope: '全国文科生与家长（跨省共性决策优先，独立于广东理工词库）',
  recallKeywords: HU_TEACHER_RECALL_KEYWORDS,
  angleRotationDays: 14,
  dualEngineHint: '周配比兼顾法学拉播与财经拉粉；法学/财经题材不设冷却，但 14 天内同一切入角度（院校选择/分数趋势/读研路径/单校称号/就业体制/避坑）尽量轮换。',
  rules: [
    'HU-01 专属召回词库（法学、五院四系、财经、会计、金融、两财一贸、汉语言、新传、小语种、考公、选调、体制内、全国跨省对比）独立于广东理工，仅作召回与排序加分，不作硬杀门槛。',
    'HU-02 强涨粉转化型（convert）候选必须交付「具体选择答案」（谁/什么条件/选什么/为什么）；纯校名介绍或概念铺垫无选择依据不列为优先候选。',
    'HU-03 院校对比必须限定「同赛道/明确比较条件」并优先写进 ≤30 字标题，剔除无具体条件的泛名校对比。',
    'HU-05 时长不设一刀切硬截断：普通单问题优先 1–2.5 分钟（一问一答、结论独立）；3–5 分钟专门留给「多校横评 / 分数段合集」。',
    'HU-06 单校题标题与前 5 秒必须带明确结论钩子（禁用“XX怎么样/专业推荐”类水标题），但必须有原片真实依据支撑，不得为了冲突硬造输赢或绝对排名。',
    'HU-09 1v1 院校 PK 按院校身份落差（985/211/双非/行业特色）分级：存在明确身份落差才单独成条，同档 PK 合并进多校集合或分数段横评。',
    'HU-10 保持法学（拉播）与财经（拉粉）双引擎均衡；同题材 14 天内优先轮换切入角度（院校选择/分数趋势/读研路径/单校称号/就业体制/避坑）。',
  ],
};

export function isHuTeacherName(name?: string): boolean {
  return Boolean(name && /胡老师/u.test(name.trim()));
}

export function resolveTeacherId(teacherName?: string, accountId?: string): string {
  if (accountId?.trim()) return accountId.trim();
  const normalized = teacherName?.trim().normalize() ?? '';
  if (!normalized) return 'teacher_unassigned';
  if (isHuTeacherName(normalized)) return HU_TEACHER_RULE_PACK.teacherId;
  if (/曾老师/u.test(normalized)) return 'teacher_zeng';
  return 'teacher_' + createHash('sha256').update(normalized).digest('hex').slice(0, 12);
}

export function resolveTeacherRulePack(
  teacherName?: string,
  account?: Pick<AccountProfile, 'id' | 'name' | 'selectionPrinciples'>,
): TeacherRulePack | undefined {
  const effectiveName = account?.name?.trim() || teacherName?.trim() || '';
  if (isHuTeacherName(effectiveName)) {
    return {
      ...HU_TEACHER_RULE_PACK,
      teacherId: resolveTeacherId(effectiveName, account?.id),
    };
  }
  return undefined;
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
 * HU-20261129-10: non-blocking reminder when the same teacher repeats the same
 * topic domain + angle within the configured rotation window (default 14 days).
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

/** HU-20261129-04: follower conversion rate strictly uses views as denominator (‰). */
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
