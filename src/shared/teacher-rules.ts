import type { AccountProfile } from "./types";

export const GLOBAL_RULE_ACCOUNT_ID = "__global__";
export const MAX_ACTIVE_SHORT_EXAMPLES = 6;
export const MAX_RULE_VERSIONS = 30;
export const FEEDBACK_REMINDER_THRESHOLD = 3;

export type TeacherRuleSource = "manual" | "builtin" | "feedback" | "external";
export type TeacherRuleVersionSource = "manual" | "feedback" | "external" | "rollback" | "migration";
export type TeacherRuleChangeAction = "add" | "update" | "disable";
export type TeacherRuleChangeTarget =
  | "selection_rule"
  | "recall_keyword"
  | "editing_style"
  | "filler_word"
  | "forbidden_topic"
  | "sensitive_word"
  | "short_example";

export interface TeacherRuleItem {
  id: string;
  text: string;
  enabled: boolean;
  source?: TeacherRuleSource;
  updatedAt?: string;
}

export interface TeacherShortExample {
  id: string;
  kind: "positive" | "negative";
  title: string;
  hook?: string;
  excerpt: string;
  note?: string;
  sourceLabel?: string;
  enabled: boolean;
  createdAt: string;
}

export interface TeacherRuleSnapshot {
  name: string;
  aliases: string[];
  vertical: string;
  audience: string;
  selectionRules: TeacherRuleItem[];
  recallKeywords: string[];
  editingStyle: string;
  fillerWords: string[];
  forbiddenTopics: string[];
  sensitiveWords: string[];
  shortExamples: TeacherShortExample[];
}

export interface TeacherRuleVersion {
  version: number;
  createdAt: string;
  source: TeacherRuleVersionSource;
  summary: string;
  snapshot: TeacherRuleSnapshot;
}

export interface TeacherRuleProposalChange {
  id: string;
  action: TeacherRuleChangeAction;
  target: TeacherRuleChangeTarget;
  targetId?: string;
  beforeText?: string;
  afterText?: string;
  exampleKind?: "positive" | "negative";
  exampleTitle?: string;
  exampleHook?: string;
  exampleExcerpt?: string;
  exampleNote?: string;
  reason: string;
  selected?: boolean;
}

export interface TeacherRuleProposalBatch {
  id: string;
  scope: "global" | "teacher";
  source: "feedback" | "external";
  sourceLabel: string;
  createdAt: string;
  status: "pending" | "applied" | "dismissed";
  rawPreview?: string;
  feedbackKeys?: string[];
  changes: TeacherRuleProposalChange[];
}

export interface TeacherRuleConfig {
  currentVersion: number;
  selectionRules: TeacherRuleItem[];
  recallKeywords: string[];
  editingStyle: string;
  shortExamples: TeacherShortExample[];
  versions: TeacherRuleVersion[];
  pendingProposals: TeacherRuleProposalBatch[];
  archivedFeedbackKeys: string[];
  mutedFeedbackKeys: string[];
}

export interface GlobalRuleProfile {
  id: typeof GLOBAL_RULE_ACCOUNT_ID;
  name: string;
  updatedAt: string;
  ruleConfig: TeacherRuleConfig;
  fillerWords: string[];
  forbiddenTopics: string[];
  sensitiveWords: string[];
}

export interface TeacherFeedbackEntry {
  key: string;
  teacher: string;
  clipName: string;
  title: string;
  kind: "topic" | "edit";
  verdict?: string;
  summary: string;
  updatedAt: string;
  archived: boolean;
  muted: boolean;
}

export const RULE_CHANGE_ACTION_LABELS: Record<TeacherRuleChangeAction, string> = {
  add: "新增",
  update: "修改",
  disable: "停用",
};

export const RULE_CHANGE_TARGET_LABELS: Record<TeacherRuleChangeTarget, string> = {
  selection_rule: "选题规则",
  recall_keyword: "优先关注词",
  editing_style: "编稿风格",
  filler_word: "常用口癖",
  forbidden_topic: "禁止话题",
  sensitive_word: "敏感词",
  short_example: "精选短例",
};

export const RULE_VERSION_SOURCE_LABELS: Record<TeacherRuleVersionSource, string> = {
  manual: "手动修改",
  feedback: "反馈提炼",
  external: "外部复盘",
  rollback: "版本回滚",
  migration: "初始迁移",
};

function uid(prefix: string, seed?: string): string {
  const random = Math.random().toString(36).slice(2, 8);
  const stamp = Date.now().toString(36).slice(-5);
  return seed ? `${prefix}_${seed}` : `${prefix}_${stamp}_${random}`;
}

export function normalizeStringList(values: string[] | undefined): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values ?? []) {
    const cleaned = raw.trim();
    if (!cleaned) continue;
    const key = cleaned.normalize("NFC").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }
  return result;
}

export function cloneRuleValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const DEFAULT_GLOBAL_SELECTION_RULES: TeacherRuleItem[] = [
  {
    id: "global_rule_1",
    text: "标题控制在 15 字左右，抓大群体和核心痛点或反问；避免把所有细分前提、校名细节和副标题堆成“说明书式长标题”。",
    enabled: true,
    source: "builtin",
  },
  {
    id: "global_rule_2",
    text: "开头允许用炸裂、抓眼球的短暴论（哪怕暂未点出全部主语）先勾住观众；但紧接着正文第一句必须立刻交代清楚完整对象与问题前提——尤其是对比类话题，必须明确列出到底在对比哪 2 个或 3 个对象。",
    enabled: true,
    source: "builtin",
  },
  {
    id: "global_rule_3",
    text: "去掉句首/句尾明显的直播间互动称呼（如“家长朋友们”“大家可以看到”“扣1扣2”“打在评论区”）和无关弹幕插问，但绝不破坏正常疑问句、反问句或因果连接词（如“是不是”“因为”“所以”）。",
    enabled: true,
    source: "builtin",
  },
  {
    id: "global_rule_4",
    text: "正文第一原则是口播自然通顺、主语清晰、因果连贯，默认保持原文时间顺叙不乱跳重排；在此前提下，再去掉明显冗余的背景罗列和重复赘述，一条聚焦一个核心冲突。",
    enabled: true,
    source: "builtin",
  },
  {
    id: "global_rule_5",
    text: "避免截成 40–55 秒没讲透的半成品碎片，优先保留有完整展开论证的扎实段落；极短片段除非信息密度极高且独立闭环，否则不优先凑数。",
    enabled: true,
    source: "builtin",
  },
  {
    id: "global_rule_6",
    text: "逐字可溯源本场原文、不搬旧例事实、脱离直播独立可懂、严守禁止话题与敏感词硬红线；不追求三角色均衡或配比，完全按内容质量与老师自身规则选稿。",
    enabled: true,
    source: "builtin",
  },
];

export const DEFAULT_GLOBAL_FILLER_WORDS: string[] = [
  "家长朋友们",
  "家长朋友",
  "各位家长",
  "大家可以看到",
  "扣一扣二",
  "打在评论区",
  "对不对",
  "好不好",
  "你们觉得应该怎么选",
  "怎么又来了",
];

export const DEFAULT_GLOBAL_EDITING_STYLE =
  "先保口播自然通顺、主语清晰、因果连贯，默认按原文顺叙不乱跳重排；标题简短抓痛点（约 15 字）；开头可用炸裂短暴论吸睛，但正文起手必须立刻交代完整对象（对比类必须列清 2 个或 3 个对比对象）；仅删句首句尾明显的直播间互动称呼和纯冗余重复，绝不破坏句子语法或删掉承上启下的前提句。";

export function createDefaultGlobalRuleProfile(now = new Date().toISOString()): GlobalRuleProfile {
  const snapshot: TeacherRuleSnapshot = {
    name: "全局通用规则",
    aliases: [],
    vertical: "全老师通用",
    audience: "所有老师共用的底层选稿与编稿标准",
    selectionRules: cloneRuleValue(DEFAULT_GLOBAL_SELECTION_RULES),
    recallKeywords: [],
    editingStyle: DEFAULT_GLOBAL_EDITING_STYLE,
    fillerWords: [...DEFAULT_GLOBAL_FILLER_WORDS],
    forbiddenTopics: [],
    sensitiveWords: [],
    shortExamples: [],
  };
  return {
    id: GLOBAL_RULE_ACCOUNT_ID,
    name: "全局通用规则",
    updatedAt: now,
    fillerWords: [...snapshot.fillerWords],
    forbiddenTopics: [],
    sensitiveWords: [],
    ruleConfig: {
      currentVersion: 1,
      selectionRules: cloneRuleValue(snapshot.selectionRules),
      recallKeywords: [],
      editingStyle: snapshot.editingStyle,
      shortExamples: [],
      versions: [
        {
          version: 1,
          createdAt: now,
          source: "migration",
          summary: "初始化 6 条跨老师通用切片实战规则与通用必删口癖",
          snapshot: cloneRuleValue(snapshot),
        },
      ],
      pendingProposals: [],
      archivedFeedbackKeys: [],
      mutedFeedbackKeys: [],
    },
  };
}

export function snapshotFromGlobalProfile(profile: GlobalRuleProfile): TeacherRuleSnapshot {
  return {
    name: profile.name || "全局通用规则",
    aliases: [],
    vertical: "全老师通用",
    audience: "所有老师共用的底层选稿与编稿标准",
    selectionRules: cloneRuleValue(profile.ruleConfig.selectionRules ?? []),
    recallKeywords: normalizeStringList(profile.ruleConfig.recallKeywords),
    editingStyle: profile.ruleConfig.editingStyle ?? "",
    fillerWords: normalizeStringList(profile.fillerWords),
    forbiddenTopics: normalizeStringList(profile.forbiddenTopics),
    sensitiveWords: normalizeStringList(profile.sensitiveWords),
    shortExamples: cloneRuleValue(profile.ruleConfig.shortExamples ?? []),
  };
}

export function createDefaultHuTeacherSnapshot(now = new Date().toISOString()): TeacherRuleSnapshot {
  return {
    name: "胡老师",
    aliases: ["胡老师(文科)", "老胡"],
    vertical: "高考志愿 · 全国文科",
    audience: "全国文科生与家长（跨省共性升学决策优先）",
    recallKeywords: [
      "法学", "五院四系", "财经", "会计", "金融", "两财一贸",
      "汉语言", "新传", "新闻传播", "小语种", "考公", "选调", "体制内",
      "全国跨省对比", "文科", "政法", "社科大", "对外经贸", "中南财", "华东政法", "西政",
    ],
    selectionRules: [
      {
        id: "hu_rule_1",
        text: "决策类内容必须交付具体选择答案（谁、什么条件、选什么、为什么）；纯校名介绍或概念铺垫不列为优先候选。",
        enabled: true,
        source: "builtin",
      },
      {
        id: "hu_rule_2",
        text: "院校或专业对比（2 个或 3 个对象）只要讲清真实差异、适用条件或明确选择结论，均可独立成条（不限制必须有院校身份落差，同档对比有干货同样保留）；正文起手必须明确列出参与对比的全部对象。",
        enabled: true,
        source: "builtin",
      },
      {
        id: "hu_rule_4",
        text: "时长按题型走、不搞一刀切：普通单问题优先 1–2.5 分钟（一问一答、结论独立）；3–5 分钟专门留给多校横评或分数段合集。",
        enabled: true,
        source: "builtin",
      },
    ],
    editingStyle:
      "单校题标题与前 5 秒带明确结论钩子（禁用“XX怎么样 / 专业推荐”水标题），须有原片依据、不硬造输赢；院校对比标题控制在 30 字内并写清对比对象或条件；开头允许用炸裂短暴论抓人，但正文第一句必须把对比的 2 个或 3 个对象交代清楚；在保证口播通顺和前提完整的前提下，去掉冗长的专业目录铺垫。",
    fillerWords: [],
    forbiddenTopics: [],
    sensitiveWords: [],
    shortExamples: [
      {
        id: "hu_ex_1",
        kind: "positive",
        title: "法学和会计谁更好就业？",
        hook: "中南财经政法大学像会计学这样的专业，它的就业落实率是吊打他自己本校的法学的。",
        excerpt: "先用本校同场反常识结论做炸裂开头，再拆体制外招聘供需与学历门槛差异，收尾给出选择边界。",
        note: "开头要选最炸裂的观点句出来，标题简短直给，不写冗长副标题。",
        sourceLabel: "工作台已定稿（11.25 胡）",
        enabled: true,
        createdAt: now,
      },
      {
        id: "hu_ex_2",
        kind: "positive",
        title: "要不要为法学牺牲985/211的院校层次？",
        hook: "学法等于要亏分，学法等于要降低院校层次。",
        excerpt: "直奔核心结论，拆解铆定法学与不打算干法律两类孩子的院校层次得失，节奏紧凑不兜圈子。",
        note: "首句足够锋利时直接入正文，砍掉冗长个案铺垫问句。",
        sourceLabel: "工作台已定稿（11.25 胡）",
        enabled: true,
        createdAt: now,
      },
    ],
  };
}

export function createDefaultLiuTeacherSnapshot(now = new Date().toISOString()): TeacherRuleSnapshot {
  return {
    name: "刘老师",
    aliases: ["刘老师(文科)"],
    vertical: "高考志愿 · 全国文科",
    audience: "全国文科生及家长（侧重文科专业真实就业、央国企/考公门槛、保研率与留学/中外合办算账）",
    recallKeywords: [
      "文科", "财会", "会计", "审计", "财务管理", "法学", "法本法硕",
      "央国企", "国家电网", "中外合作办学", "保研率", "英语", "小语种", "院校层级",
    ],
    selectionRules: [
      {
        id: "liu_rule_1",
        text: "优先挖打破常见认知误区的硬核实话（专业课程重叠真相、央国企真实招聘门槛、无脑冲 985 误区、中外合办预算账）。",
        enabled: true,
        source: "builtin",
      },
      {
        id: "liu_rule_2",
        text: "优先有具体校招名单、分专业保研率或家庭费用算账等硬证据支撑的片段，不做空泛情绪吐槽。",
        enabled: true,
        source: "builtin",
      },
      {
        id: "liu_rule_3",
        text: "严控正文完整度，避免截成 40 秒左右的半截残段；把顺口回复弹幕的零碎问答剥离干净。",
        enabled: true,
        source: "builtin",
      },
    ],
    editingStyle:
      "直率犀利、直奔算账与真相；标题极简抓大群体痛点（15 字内）；开头挑冲击力强的核心暴论，跳过单个网友的个案提问；删掉反复绕圈的吐槽句和直播间互动感。",
    fillerWords: [
      "家长朋友们",
      "家长朋友",
      "大家可以看到",
      "对不对",
      "好不好",
      "怎么又来了",
      "文科的直播间",
      "文科的主播",
    ],
    forbiddenTopics: [],
    sensitiveWords: [],
    shortExamples: [
      {
        id: "liu_ex_1",
        kind: "positive",
        title: "审计、会计、财务管理真有区别吗？",
        hook: "审计、会计、财务管理真的有区别吗",
        excerpt: "砍掉“家长朋友们”“大家可以看到”“对不对”等直播间口癖，保留三专业核心课程对比与分专业保研率硬证据。",
        note: "彻底删掉直播间互动词与口癖，标题简洁聚焦。",
        sourceLabel: "工作台已定稿（11.16 刘）",
        enabled: true,
        createdAt: now,
      },
      {
        id: "liu_ex_2",
        kind: "positive",
        title: "低分上名校，中外合作办学要不要花这笔钱？",
        hook: "如果不计划出国，上中外合作办学都有一点点奇怪。",
        excerpt: "删掉直播间单校个案提问和反复绕圈吐槽，直接用 60 万总预算算清本科与研究生阶段的费用账。",
        note: "跳过个案铺垫直接抛普适结论，直奔算账干货。",
        sourceLabel: "工作台已定稿（11.24 刘）",
        enabled: true,
        createdAt: now,
      },
      {
        id: "liu_ex_3",
        kind: "positive",
        title: "文科生想进央国企千万不能选错院校、专业",
        hook: "国家电网法务岗有哪些学校？",
        excerpt: "删掉弹幕零碎插问（社会学、贸大等旁支），聚焦国网法务校招名单与对外经贸体制外优势的清晰对比。",
        note: "标题升维到大群体痛点，正文剥离零碎弹幕问答。",
        sourceLabel: "工作台已定稿（11.16 刘）",
        enabled: true,
        createdAt: now,
      },
    ],
  };
}

export function createDefaultZengTeacherSnapshot(now = new Date().toISOString()): TeacherRuleSnapshot {
  return {
    name: "曾老师",
    aliases: ["锐意升学曾老师广东", "曾老师(广东)"],
    vertical: "高考志愿 · 广东升学",
    audience: "广东高一至高三家长（具体分数、具体时间、具体选择面前的高风险志愿决策）",
    recallKeywords: [
      "广东", "物理类", "历史类", "专业组", "特控线", "位次",
      "华工", "中大", "暨大", "深大", "汕大", "广外", "保研", "大湾区",
    ],
    selectionRules: [
      {
        id: "zeng_rule_1",
        text: "从高风险升学决策问题出发，不做泛泛的大学百科介绍；一条视频只解决一个核心选择、保持一个主矛盾。",
        enabled: true,
        source: "builtin",
      },
      {
        id: "zeng_rule_2",
        text: "题目尽量落到具体人群或条件（地区、分数/位次、科类、目标学校、目标专业、就业或升学目标等，至少明确其中 2 项）。",
        enabled: true,
        source: "builtin",
      },
      {
        id: "zeng_rule_3",
        text: "优先抓当年政策/分数/专业组/就业变化、隐藏机制，或普通家长容易误判的信息差。",
        enabled: true,
        source: "builtin",
      },
      {
        id: "zeng_rule_4",
        text: "优先“原本以为 A，实际要看 B”的反常识纠偏判断，但绝不能为了刺激把有条件的判断剪成绝对结论。",
        enabled: true,
        source: "builtin",
      },
      {
        id: "zeng_rule_5",
        text: "正文形成完整证据链并落到条件化建议（现象 → 原因 → 数据/案例/专业组证据 → 适合谁、不适合谁 → 下一步怎么做），不只报学校名或趋势。",
        enabled: true,
        source: "builtin",
      },
      {
        id: "zeng_rule_6",
        text: "涉及分数、费用、招生政策、录取时间、专业组等具体信息时，在备注里标明事实核实风险，提醒发布前复核。",
        enabled: true,
        source: "builtin",
      },
    ],
    editingStyle:
      "理性克制、信息密度优先、懂广东高考；把最有价值的结论、误区或风险前置；删寒暄口癖与赘述，但保留关键转折、边界和真实判断感。",
    fillerWords: [],
    forbiddenTopics: [],
    sensitiveWords: [],
    shortExamples: [
      {
        id: "zeng_ex_1",
        kind: "positive",
        title: "暨南大学新变化，孩子不调剂",
        hook: "广东 600–620 分家长关注暨大“六保一”政策，但绝不能只看保专业，必须结合今年拆细的专业组看。",
        excerpt: "锁定具体分数段 → 给出政策与专业组拆细对比证据 → 落到适合谁、不适合谁的条件化填报建议。",
        note: "千赞爆款结构示范：具体分数段 + 年度专业组变化 + 条件化建议（绝不照搬旧年分数和组号）。",
        sourceLabel: "曾老师 6.21 千赞场",
        enabled: true,
        createdAt: now,
      },
      {
        id: "zeng_ex_2",
        kind: "positive",
        title: "汕头大学“史上最细”专业组招生",
        hook: "广东 560–580 分考生可以重点看汕大拆细后的专业组，但不能把“拆细”直接等同于全面利好。",
        excerpt: "拆解物理类优质组与需谨慎组差异，结合历史类分组及湾区城市取舍给出边界提醒。",
        note: "千赞爆款结构示范：反常识纠偏 + 专业组证据密度 + 城市取舍边界。",
        sourceLabel: "曾老师 6.21 千赞场",
        enabled: true,
        createdAt: now,
      },
    ],
  };
}

/**
 * Parse legacy multi-line selectionPrinciples text into clean rule cards.
 */
export function parseLegacyPrinciplesToRules(raw?: string): TeacherRuleItem[] {
  const text = raw?.trim();
  if (!text) return [];
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^(?:来源：|账号：|硬性筛选规则：|核心规则|内部评分维度|生成前自问|三角色单选|定位：|基本公式：)/u.test(line));
  const cleaned = lines
    .map((line) => line.replace(/^(?:\d+[.、)）]|[-•*])\s*/u, "").trim())
    .filter((line) => line.length >= 6);
  const items = (cleaned.length ? cleaned : [text]).slice(0, 16);
  return items.map((line, index) => ({
    id: uid("rule", `migrated_${index + 1}`),
    text: line,
    enabled: true,
    source: "manual",
  }));
}

export function formatSelectionRulesToPrinciples(
  rules: TeacherRuleItem[],
  audience?: string,
  editingStyle?: string,
): string {
  const active = rules.filter((item) => item.enabled && item.text.trim());
  const sections: string[] = [];
  if (audience?.trim()) sections.push(`受众定位：${audience.trim()}`);
  if (active.length) {
    sections.push(
      `核心选题规则：\n${active.map((item, index) => `${index + 1}. ${item.text.trim()}`).join("\n")}`,
    );
  }
  if (editingStyle?.trim()) sections.push(`编稿风格要求：${editingStyle.trim()}`);
  return sections.join("\n\n").trim();
}

export function isHuName(name?: string): boolean {
  return Boolean(name && /胡老师/u.test(name));
}

export function isLiuName(name?: string): boolean {
  return Boolean(name && /刘老师/u.test(name));
}

export function isZengName(name?: string): boolean {
  return Boolean(name && /曾老师/u.test(name));
}

/**
 * Losslessly ensure any legacy or newly created AccountProfile carries a full TeacherRuleConfig.
 */
export function ensureTeacherRuleConfig(account: AccountProfile): TeacherRuleConfig {
  const existing = account.ruleConfig;
  if (existing && Array.isArray(existing.selectionRules) && Array.isArray(existing.versions)) {
    return {
      currentVersion: existing.currentVersion || Math.max(1, existing.versions.length),
      selectionRules: existing.selectionRules.map((item, idx) => ({
        id: item.id || uid("rule", String(idx + 1)),
        text: item.text ?? "",
        enabled: item.enabled !== false,
        source: item.source ?? "manual",
        updatedAt: item.updatedAt,
      })),
      recallKeywords: normalizeStringList(existing.recallKeywords),
      editingStyle: existing.editingStyle ?? "",
      shortExamples: (existing.shortExamples ?? []).map((item, idx) => ({
        ...item,
        id: item.id || uid("ex", String(idx + 1)),
        enabled: item.enabled !== false,
      })),
      versions: existing.versions.slice(-MAX_RULE_VERSIONS),
      pendingProposals: existing.pendingProposals ?? [],
      archivedFeedbackKeys: normalizeStringList(existing.archivedFeedbackKeys),
      mutedFeedbackKeys: normalizeStringList(existing.mutedFeedbackKeys),
    };
  }

  const now = account.updatedAt || new Date().toISOString();
  const isHu = isHuName(account.name) || (account.aliases ?? []).some(isHuName);
  const isZeng = isZengName(account.name) || (account.aliases ?? []).some(isZengName);
  const isLiu = isLiuName(account.name) || (account.aliases ?? []).some(isLiuName);
  const preset = isHu
    ? createDefaultHuTeacherSnapshot(now)
    : isZeng
      ? createDefaultZengTeacherSnapshot(now)
      : isLiu
        ? createDefaultLiuTeacherSnapshot(now)
        : undefined;

  // Prefer user's existing custom text when present; fall back to clean preset defaults.
  const hasCustomPrinciples = Boolean(
    account.selectionPrinciples?.trim()
    && !/R4 阶段 C 沙盒规则包|来源：《内容选题原则\.md》/u.test(account.selectionPrinciples),
  );
  const selectionRules = hasCustomPrinciples
    ? parseLegacyPrinciplesToRules(account.selectionPrinciples)
    : preset
      ? cloneRuleValue(preset.selectionRules)
      : parseLegacyPrinciplesToRules(account.selectionPrinciples);

  const legacyStyleParts = [
    account.persona?.trim() ? `人设：${account.persona.trim()}` : "",
    account.stance?.trim() ? `立场：${account.stance.trim()}` : "",
    account.preferenceSummary?.trim() || "",
  ].filter(Boolean);
  const editingStyle = legacyStyleParts.join("\n") || preset?.editingStyle || "";

  const snapshot: TeacherRuleSnapshot = {
    name: account.name.trim(),
    aliases: normalizeStringList(account.aliases?.length ? account.aliases : preset?.aliases),
    vertical: account.vertical?.trim() || preset?.vertical || "教育",
    audience: account.audience?.trim() || preset?.audience || "",
    selectionRules,
    recallKeywords: normalizeStringList(preset?.recallKeywords),
    editingStyle,
    fillerWords: normalizeStringList(account.fillerWords?.length ? account.fillerWords : preset?.fillerWords),
    forbiddenTopics: normalizeStringList(account.forbiddenTopics),
    sensitiveWords: normalizeStringList(account.sensitiveWords),
    shortExamples: cloneRuleValue(preset?.shortExamples ?? []),
  };

  return {
    currentVersion: 1,
    selectionRules: cloneRuleValue(snapshot.selectionRules),
    recallKeywords: [...snapshot.recallKeywords],
    editingStyle: snapshot.editingStyle,
    shortExamples: cloneRuleValue(snapshot.shortExamples),
    versions: [
      {
        version: 1,
        createdAt: now,
        source: "migration",
        summary: preset ? `自动迁移并初始化「${snapshot.name}」规则档案` : "自动迁移自旧老师账号配置",
        snapshot: cloneRuleValue(snapshot),
      },
    ],
    pendingProposals: [],
    archivedFeedbackKeys: [],
    mutedFeedbackKeys: [],
  };
}

export function buildSnapshotFromAccount(account: AccountProfile): TeacherRuleSnapshot {
  const cfg = ensureTeacherRuleConfig(account);
  return {
    name: account.name.trim(),
    aliases: normalizeStringList(account.aliases),
    vertical: account.vertical?.trim() || "教育",
    audience: account.audience?.trim() || "",
    selectionRules: cloneRuleValue(cfg.selectionRules),
    recallKeywords: normalizeStringList(cfg.recallKeywords),
    editingStyle: cfg.editingStyle ?? "",
    fillerWords: normalizeStringList(account.fillerWords),
    forbiddenTopics: normalizeStringList(account.forbiddenTopics),
    sensitiveWords: normalizeStringList(account.sensitiveWords),
    shortExamples: cloneRuleValue(cfg.shortExamples),
  };
}

export function sanitizeSnapshot(input: TeacherRuleSnapshot): TeacherRuleSnapshot {
  const now = new Date().toISOString();
  const seenRuleTexts = new Set<string>();
  const selectionRules: TeacherRuleItem[] = [];
  for (const item of input.selectionRules ?? []) {
    const text = item.text?.trim();
    if (!text) continue;
    const dedupe = text.normalize("NFC").toLowerCase();
    if (seenRuleTexts.has(dedupe)) continue;
    seenRuleTexts.add(dedupe);
    selectionRules.push({
      id: item.id?.trim() || uid("rule"),
      text,
      enabled: item.enabled !== false,
      source: item.source ?? "manual",
      updatedAt: item.updatedAt ?? now,
    });
  }

  let enabledExampleCount = 0;
  const shortExamples: TeacherShortExample[] = [];
  for (const item of input.shortExamples ?? []) {
    const title = item.title?.trim();
    const excerpt = item.excerpt?.trim();
    if (!title && !excerpt) continue;
    const wantsEnabled = item.enabled !== false;
    const enabled = wantsEnabled && enabledExampleCount < MAX_ACTIVE_SHORT_EXAMPLES;
    if (enabled) enabledExampleCount += 1;
    shortExamples.push({
      id: item.id?.trim() || uid("ex"),
      kind: item.kind === "negative" ? "negative" : "positive",
      title: title || (excerpt ?? "").slice(0, 24),
      hook: item.hook?.trim() || undefined,
      excerpt: excerpt || title || "",
      note: item.note?.trim() || undefined,
      sourceLabel: item.sourceLabel?.trim() || undefined,
      enabled,
      createdAt: item.createdAt || now,
    });
  }

  return {
    name: input.name.trim(),
    aliases: normalizeStringList(input.aliases),
    vertical: input.vertical?.trim() || "教育",
    audience: input.audience?.trim() || "",
    selectionRules,
    recallKeywords: normalizeStringList(input.recallKeywords),
    editingStyle: (input.editingStyle ?? "").trim(),
    fillerWords: normalizeStringList(input.fillerWords),
    forbiddenTopics: normalizeStringList(input.forbiddenTopics),
    sensitiveWords: normalizeStringList(input.sensitiveWords),
    shortExamples,
  };
}

export function applyProposalChangesToSnapshot(
  current: TeacherRuleSnapshot,
  changes: TeacherRuleProposalChange[],
  source: TeacherRuleSource = "external",
): { next: TeacherRuleSnapshot; appliedCount: number; summaryParts: string[] } {
  const next = cloneRuleValue(current);
  const now = new Date().toISOString();
  let appliedCount = 0;
  const summaryParts: string[] = [];

  for (const change of changes) {
    if (change.selected === false) continue;
    const after = change.afterText?.trim() ?? "";
    const before = change.beforeText?.trim() ?? "";

    if (change.target === "selection_rule") {
      if (change.action === "add" && after) {
        if (!next.selectionRules.some((r) => r.text.trim() === after)) {
          next.selectionRules.push({ id: uid("rule"), text: after, enabled: true, source, updatedAt: now });
          appliedCount += 1;
          summaryParts.push("新增 1 条选题规则");
        }
      } else if (change.action === "update" && after) {
        const target =
          next.selectionRules.find((r) => change.targetId && r.id === change.targetId)
          ?? next.selectionRules.find((r) => before && r.text.trim() === before);
        if (target) {
          target.text = after;
          target.enabled = true;
          target.source = source;
          target.updatedAt = now;
          appliedCount += 1;
          summaryParts.push("更新 1 条选题规则");
        } else {
          next.selectionRules.push({ id: uid("rule"), text: after, enabled: true, source, updatedAt: now });
          appliedCount += 1;
          summaryParts.push("新增 1 条选题规则");
        }
      } else if (change.action === "disable") {
        const target =
          next.selectionRules.find((r) => change.targetId && r.id === change.targetId)
          ?? next.selectionRules.find((r) => before && r.text.trim() === before);
        if (target && target.enabled) {
          target.enabled = false;
          target.updatedAt = now;
          appliedCount += 1;
          summaryParts.push("停用 1 条选题规则");
        }
      }
      continue;
    }

    if (
      change.target === "recall_keyword"
      || change.target === "filler_word"
      || change.target === "forbidden_topic"
      || change.target === "sensitive_word"
    ) {
      const field =
        change.target === "recall_keyword"
          ? "recallKeywords"
          : change.target === "filler_word"
            ? "fillerWords"
            : change.target === "forbidden_topic"
              ? "forbiddenTopics"
              : "sensitiveWords";
      const tokens = after
        .split(/[，,、/\n]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const removeTokens = (before || after)
        .split(/[，,、/\n]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      if (change.action === "disable" && removeTokens.length) {
        const removeSet = new Set(removeTokens.map((t) => t.toLowerCase()));
        const prevLen = next[field].length;
        next[field] = next[field].filter((item) => !removeSet.has(item.toLowerCase()));
        if (next[field].length !== prevLen) {
          appliedCount += 1;
          summaryParts.push(`移除${RULE_CHANGE_TARGET_LABELS[change.target]}「${removeTokens.join("、")}」`);
        }
      } else if (tokens.length) {
        if (change.action === "update" && before) {
          const oldSet = new Set(
            before.split(/[，,、/\n]+/).map((t) => t.trim().toLowerCase()).filter(Boolean),
          );
          next[field] = next[field].filter((item) => !oldSet.has(item.toLowerCase()));
        }
        const merged = normalizeStringList([...next[field], ...tokens]);
        if (merged.length !== next[field].length || change.action === "update") {
          next[field] = merged;
          appliedCount += 1;
          summaryParts.push(`更新${RULE_CHANGE_TARGET_LABELS[change.target]}「${tokens.join("、")}」`);
        }
      }
      continue;
    }

    if (change.target === "editing_style") {
      if (change.action === "disable") {
        if (before && next.editingStyle.includes(before)) {
          next.editingStyle = next.editingStyle.replace(before, "").replace(/\n{2,}/g, "\n").trim();
          appliedCount += 1;
          summaryParts.push("精简编稿风格");
        }
      } else if (after) {
        if (change.action === "update" && before && next.editingStyle.includes(before)) {
          next.editingStyle = next.editingStyle.replace(before, after).trim();
        } else if (change.action === "update" && !before) {
          next.editingStyle = after;
        } else if (!next.editingStyle.includes(after)) {
          next.editingStyle = next.editingStyle ? `${next.editingStyle}\n${after}` : after;
        }
        appliedCount += 1;
        summaryParts.push("更新编稿风格");
      }
      continue;
    }

    if (change.target === "short_example") {
      if (change.action === "disable") {
        const target =
          next.shortExamples.find((ex) => change.targetId && ex.id === change.targetId)
          ?? next.shortExamples.find((ex) => before && ex.title.trim() === before);
        if (target && target.enabled) {
          target.enabled = false;
          appliedCount += 1;
          summaryParts.push(`停用短例「${target.title}」`);
        }
      } else {
        const title = change.exampleTitle?.trim() || after.slice(0, 28);
        const excerpt = change.exampleExcerpt?.trim() || after;
        if (title && excerpt) {
          const activeCount = next.shortExamples.filter((ex) => ex.enabled).length;
          next.shortExamples.unshift({
            id: uid("ex"),
            kind: change.exampleKind === "negative" ? "negative" : "positive",
            title,
            hook: change.exampleHook?.trim() || undefined,
            excerpt,
            note: change.exampleNote?.trim() || change.reason?.trim() || undefined,
            sourceLabel: source === "external" ? "外部复盘导入" : "反馈提炼",
            enabled: activeCount < MAX_ACTIVE_SHORT_EXAMPLES,
            createdAt: now,
          });
          appliedCount += 1;
          summaryParts.push(`收录短例「${title}」`);
        }
      }
    }
  }

  return { next: sanitizeSnapshot(next), appliedCount, summaryParts };
}

export function diffRuleSnapshots(older: TeacherRuleSnapshot, newer: TeacherRuleSnapshot): string[] {
  const diffs: string[] = [];
  if (older.name !== newer.name) diffs.push(`名称：「${older.name}」→「${newer.name}」`);
  if (older.audience !== newer.audience) diffs.push("调整了目标受众定位");
  if (older.aliases.join(",") !== newer.aliases.join(",")) diffs.push("调整了常用别名");

  const oldRules = new Map(older.selectionRules.map((r) => [r.id, r]));
  const newRules = new Map(newer.selectionRules.map((r) => [r.id, r]));
  for (const [id, rule] of newRules) {
    const prev = oldRules.get(id);
    if (!prev) {
      diffs.push(`新增选题规则：${rule.text}`);
    } else if (prev.text !== rule.text) {
      diffs.push(`修改选题规则：「${prev.text}」→「${rule.text}」`);
    } else if (prev.enabled !== rule.enabled) {
      diffs.push(`${rule.enabled ? "启用" : "停用"}选题规则：${rule.text}`);
    }
  }
  for (const [id, prev] of oldRules) {
    if (!newRules.has(id)) diffs.push(`删除选题规则：${prev.text}`);
  }

  const diffList = (label: string, a: string[], b: string[]) => {
    const setA = new Set(a);
    const setB = new Set(b);
    const added = b.filter((item) => !setA.has(item));
    const removed = a.filter((item) => !setB.has(item));
    if (added.length) diffs.push(`新增${label}：${added.join("、")}`);
    if (removed.length) diffs.push(`移除${label}：${removed.join("、")}`);
  };
  diffList("优先关注词", older.recallKeywords, newer.recallKeywords);
  diffList("常用口癖", older.fillerWords, newer.fillerWords);
  diffList("禁止话题", older.forbiddenTopics, newer.forbiddenTopics);
  diffList("敏感词", older.sensitiveWords, newer.sensitiveWords);

  if (older.editingStyle !== newer.editingStyle) diffs.push("调整了编稿风格与标题/开头要求");
  if (older.shortExamples.length !== newer.shortExamples.length) {
    diffs.push(`精选短例数量：${older.shortExamples.length} 条 → ${newer.shortExamples.length} 条`);
  }
  return diffs.length ? diffs : ["保存了规则配置"];
}
