import type { AccountProfile, SampleLearningProfile } from "../shared/types";
import { usesAdmissionsReviewPreset } from "../shared/constants";
import {
  hasTopicSignal,
  isLowInformationPhrase,
  meaningfulLength,
} from "./candidate-quality";
import {
  HU_TEACHER_RULE_PACK,
  isHuTeacherName,
  scoreTeacherRecallBonus,
} from "./teacher-rule-packs";

/**
 * 曾老师账号的内容规则来自 D:/codex/内容选题原则.md。
 *
 * 这里保留一份随应用发布的机器可读摘要，避免安装后的应用依赖开发机
 * 上的文档路径。账号中仍会保存完整的规则文本（如果运营在编辑器里
 * 调整过，以账号保存的文本为准），这份摘要负责默认绑定与本地硬校验。
 */
export const ZENG_TEACHER_SELECTION_PRINCIPLES = `
来源：《内容选题原则.md》｜账号：曾老师｜广东高考升学类短视频

定位：不做泛泛的大学知识介绍，只做广东家长在具体分数、具体时间和具体选择面前，最纠结、最容易误判、但又必须马上做决定的问题。
基本公式：具体人群/分数段 + 一个高风险选择 + 一个反常识或有争议但能解释清楚的判断 + 数据/案例/运行机制 + 条件化建议。

硬性筛选规则：
1. 从决策问题出发，不从百科知识点出发；一条视频只解决一个核心选择，并且只能有一个主矛盾。
2. 题目至少包含两个具体人群或条件标签：地区、分数/位次、科类、目标学校、目标专业、家庭偏好、就业目标、升学目标。
3. 话题要对应高风险升学决策，优先有当年政策/分数/就业变化、隐藏机制或普通家长容易忽略的信息差。
4. 优先“原本以为 A，实际是 B”的反常识判断，但不能为了刺激把有条件的判断剪成绝对结论。
5. 正文尽量形成完整证据链：现象 → 原因 → 数据或案例 → 反例/边界 → 适合谁/不适合谁 → 最终建议。
6. 结论必须落到“我应该怎么办”，使用条件化建议（如果更看重 A 选 X；如果更在意 B 选 Y），不能只报学校、专业或趋势。
7. 把最有价值的结论、误区、判断标准或利益/风险前置；删除重复、口癖、寒暄和无关聊天，保留必要转折、边界和真实判断感。
8. 标题、钩子和正文必须属于同一个话题，能脱离直播上下文独立理解；不能跨场、不能拿样片原句代替本场论证。
9. 涉及分数、费用、招生政策、录取时间、学校专业组的信息必须标记事实风险，发布前重新核实；宁可少出，不为凑数返回不成熟话题。

内部评分维度：决策压力、人群具体度、时效性、冲突性、反常识性、证据密度、可执行性、可剪辑性（各 0–5 分）和系列潜力（0–3 分）。24 分以下不生成，30 分以上优先；事实不确定、数据过旧、预测无依据或标题比正文绝对时应扣分。

生成前自问：服务哪类人？具体选择是什么？主矛盾是什么？普通人会误判什么？今年有什么变化？有什么数据/案例/机制？谁适合、谁不适合？看完下一步做什么？答不出这些问题就不要生成。
`.trim();

/**
 * 曾老师 6.21 场已验证爆款的内容样本。
 *
 * 这是运营根据发布后的高赞正文整理的“结构样本”，只用于让模型学习
 * 人群、决策冲突、证据密度和条件化结论；模型仍然只能引用当前任务的
 * 逐字稿，不能跨场复制这些样本的事实或原句。
 */
export const ZENG_TEACHER_VERIFIED_SAMPLE_CONTEXT = `
【已验证爆款样本｜曾老师 6.21｜截图标注正文｜点赞均超过 1000】

样本一：暨南大学新变化，孩子不调剂
对象：广东家长；约 600—620 分、物理类/历史类考生；正在决定暨南大学专业组和志愿顺序。
核心判断：暨大今年“六保一”政策，无论省内外，只要报暨大，填报的六个专业中一定录取一个，不会调剂到未填报的专业；但政策价值必须结合专业分组判断，不能只看“保专业”。
证据链：去年 218 专业组把电气、自动化、电子信息工程、人工智能、土木、包装工程放在一起；今年 212 专业组拆得更细，包含电子信息工程、电子科学与技术、通信工程、物联网工程、低空技术与工程、工业工程、工程力学和钱伟长创新班。钱伟长创新班保研率约 30%；包装工程调整到材料、化学和环境相关组。历史类的法学、经济金融、新闻传播也出现更清晰的单列/分组变化。
条件化结论：对 600—620 分左右、希望保住专业且重视专业组合的孩子，今年暨大的变化更友好；填报时要同时看六保一政策、专业分组、科类和家庭目标，不能只看学校名气。事实、分数和政策发布前需重新核实。

样本二：汕头大学“史上最细”专业组招生
对象：广东 560—580 分左右考生；正在判断汕头大学今年专业组是否值得关注，以及物理类/历史类取舍。
核心判断：汕大今年把原来物理、化学、数学、计算机、电子信息、通信、土木建筑环境等混在一起的分组拆得更细；对 560、570 分、不到 580 分的考生，可以重点关注，但不能把“拆细”直接等同于全面利好。
证据链：物理类 215 专业组把人工智能、计算机工程师班、计算机普通班、数据科学与大数据、统计学智能科学、数学长期拔尖班和数学普通班放在一起；电子信息组包含电子信息工程、卓越工程师班、通信卓越工程师班和生物医学工程；机械智能制造和土木放在 216 组，需谨慎。历史类经济管理相对独立，但法学与行政管理同组，汉语言文学与英语、西班牙语同组，精细度不如物理类。
条件化结论：汕大专业组质量、城市位置、就业和分数段必须一起判断；对湾区考生，还要比较广州/佛山与汕头的城市取舍，不能只看学校宣传语。事实、分数和专业组发布前需重新核实。

样本共同硬信号：先锁定具体人群和分数段；一条视频只解决一个填报选择并保持一个主矛盾；正文要有专业组、分数段、政策、比例、学校变化等高密度证据；优先当年变化、普通家长容易忽略的信息差和“原本以为 A，实际要看 B”的判断；结论必须说明适合谁、不适合谁和下一步怎么核对；完整证据链优先于统一时长；删除寒暄、重复和口癖，但保留必要转折、边界和真实判断。
`.trim();

/** Structured, non-copying profile for the built-in verified 6.21 reference. */
export const ZENG_TEACHER_VERIFIED_SAMPLE_PROFILE: SampleLearningProfile = {
  version: 1,
  generatedAt: "2026-06-21T00:00:00.000Z",
  sampleCount: 2,
  learnedSampleCount: 2,
  summary: "基于 2 条已验证高表现样本：服务具体分数段和家庭选择；先给核心判断，再补专业/政策证据、边界和条件化建议；表达理性克制、信息密度优先。",
  hookPatterns: [
    "从具体人群、分数段或常见误区切入",
    "前置当年变化或政策信号",
    "先给反常识判断或核心结论",
  ],
  structurePatterns: [
    "结论之后解释原因或运行机制",
    "用具体事实、数据、学校或案例支撑",
    "保留边界、反例和风险提醒",
    "按不同人群、目标或偏好给条件化建议",
    "围绕一个选择和一个主矛盾展开",
  ],
  audienceSignals: [
    "地区或城市具体",
    "分数段、位次或批次具体",
    "科类或选科具体",
    "明确家长、孩子或考生角色",
  ],
  evidenceSignals: [
    "分数与位次",
    "学校、专业和专业组",
    "政策、招生和年度变化",
    "就业、升学和职业路径",
    "数据、比例和案例",
  ],
  toneSignals: [
    "理性克制，保留条件和边界",
    "善用纠偏和反常识表达",
    "信息密度优先，少做泛泛评价",
    "观点最终落到行动建议",
  ],
  recommendationPatterns: [
    "明确适合谁、不适合谁",
    "根据目标和偏好分条件给建议",
    "给出下一步核对、填报或选择动作",
  ],
  avoidPatterns: [
    "不复制样片原句、学校事实或数据",
    "避免泛泛评价、无条件承诺和绝对化结论",
    "删除寒暄、日期更新、独立口癖和重复赘述",
  ],
  performanceSignals: [
    "已验证样本的结构优先级高于普通样片",
    "优先学习高信息密度和完整证据链，不复制内容",
  ],
};

export const HU_TEACHER_SELECTION_PRINCIPLES = `
账号：胡老师｜全国文科升学决策（R4 阶段 C 沙盒规则包）

定位：面向全国文科生与家长，优先跨省共性升学决策；独立于广东理工词库，专属词库仅作召回与排序加分，不作硬杀门槛。
三角色单选：
1. 曝光拉新型（reach）：允许 25–60 秒短强观点、反常识与高传播情绪抓手，豁免长篇条件与行动方案。
2. 强涨粉转化型（convert）：交付具体选择答案（谁/什么条件/选什么/为什么），转粉率统一按播放量作分母。
3. 社交转发型（share）：故事、共鸣或避坑见闻，豁免分数线与报考指令。

核心规则（HU-20261129-01~10）：
${HU_TEACHER_RULE_PACK.rules.map((rule, index) => `${index + 1}. ${rule}`).join("\n")}
`.trim();

export function isZengTeacherSelectionAccount(account: Pick<AccountProfile, "name" | "selectionPrinciples">): boolean {
  return /曾老师/u.test(account.name) || /广东高考升学类短视频/u.test(account.selectionPrinciples ?? "");
}

export function isHuTeacherSelectionAccount(account: Pick<AccountProfile, "name" | "selectionPrinciples">): boolean {
  return isHuTeacherName(account.name) || /胡老师·全国文科升学决策|全国文科升学决策/u.test(account.selectionPrinciples ?? "");
}

/** Returns the persisted account rules, with built-in defaults for 曾老师 and 胡老师. */
export function selectionPrinciplesForAccount(
  account: Pick<AccountProfile, "name" | "selectionPrinciples">,
): string {
  return account.selectionPrinciples?.trim()
    || (isHuTeacherSelectionAccount(account) ? HU_TEACHER_SELECTION_PRINCIPLES
      : isZengTeacherSelectionAccount(account) ? ZENG_TEACHER_SELECTION_PRINCIPLES : "");
}

function distinctMatches(text: string, pattern: RegExp): string[] {
  return [...new Set((text.match(pattern) ?? []).map((item) => item.toLocaleLowerCase()))];
}

function audienceLabelCount(text: string): number {
  const labels = new Set<string>();
  if (/(?:广东|粤|广州|深圳|珠海|佛山|东莞|惠州|粤东西北)/u.test(text)) labels.add("region");
  if (/(?:\d{3,4}\s*(?:[-—~至到]\s*\d{3,4})?\s*分|特控线|位次|排名)/u.test(text)) labels.add("score");
  if (/(?:物理类|历史类|物理|历史|选科|科类)/u.test(text)) labels.add("subject");
  for (const school of distinctMatches(
    text,
    /华工(?:国际)?|华南理工|南科大|中大|中山大学|暨大|暨南大学|广外|广东外语外贸大学|深大|深圳大学|汕大|汕头大学|五邑大学|985|211|双一流/gu,
  )) labels.add(`school:${school}`);
  for (const major of distinctMatches(
    text,
    /临床医学|计算机|电子信息|电气|自动化|工程力学|数学|人工智能|通信工程|机械|金融|新工科/gu,
  )) labels.add(`major:${major}`);
  if (/(?:家长|孩子|考生|学生|家庭|广东娃)/u.test(text)) labels.add("person");
  if (/(?:本科就业|直接就业|就业|保研|读研|升学|职业路径|研究生)/u.test(text)) labels.add("goal");
  if (/(?:学费|预算|成本|城市|留在广州|留在深圳)/u.test(text)) labels.add("preference");
  return Math.min(5, labels.size);
}

export interface SelectionPrincipleAssessment {
  accepted: boolean;
  score: number;
  blockers: string[];
  advisories: string[];
  labels: number;
  recallBonus: number;
}

/**
 * Local reference rubric & recall bonus scorer.
 * Only enforces the physical anti-chatter floor (`accepted`); 9-dimension rubric
 * scores and teacher keyword packs act strictly as model guidance and ranking boosts.
 */
export function assessSelectionPrinciples(
  account: Pick<AccountProfile, "name" | "selectionPrinciples">,
  title: string,
  hookText: string,
  transcript: string,
): SelectionPrincipleAssessment {
  const text = `${title} ${hookText} ${transcript}`.replace(/\s+/gu, " ").trim();
  const physicalBlockers: string[] = [];
  if (meaningfulLength(transcript) < 6) physicalBlockers.push("正文有效信息过短，疑似无意义碎片");
  if (isLowInformationPhrase(title) || isLowInformationPhrase(transcript)) {
    physicalBlockers.push("属于寒暄或无意义碎片");
  }
  if (isHuTeacherSelectionAccount(account)) {
    const recallBonus = scoreTeacherRecallBonus(HU_TEACHER_RULE_PACK, text);
    return {
      accepted: physicalBlockers.length === 0,
      score: recallBonus,
      blockers: physicalBlockers,
      advisories: [],
      labels: 0,
      recallBonus,
    };
  }
  if (!isZengTeacherSelectionAccount(account) && !usesAdmissionsReviewPreset(account.selectionPrinciples)) {
    return { accepted: true, score: 0, blockers: [], advisories: [], labels: 0, recallBonus: 0 };
  }
  const decision = /(?:怎么选|如何选|选哪个|值得(?:报|读|选)|能不能|要不要|适不适合|是否|为什么|怎么办|怎么填|报考|志愿|就业|升学|适合谁|不适合|还是|VS|冲|稳|保|走|读医|读工科)/iu.test(text);
  const conflict = /(?:还是|和.{1,18}(?:怎么选|比较|区别)|对比|取舍|代价|冲突|但|但是|不等于|不是.{0,8}而是|一方面|另一方面|稳妥|冲刺|保底|只能|优先|好不好|友好|不友好|更细|拆细|拆分|混在一起|分组)/u.test(text);
  const evidence = /(?:分数|位次|数据|比例|保研|就业|学费|政策|录取|扩招|案例|招聘|学校|专业|年份|招生|时间点)/u.test(text);
  const conditional = /(?:如果|适合|不适合|取决于|看孩子|对于|前提|条件|更看重|想要|目标是|必须|建议|应该|需要)/u.test(text);
  const counterIntuitive = /(?:很多人|大家以为|误区|不一定|并不是|其实|但真正|不能只看|不要先|看起来)/u.test(text);
  const chain = [
    /因为|原因|之所以/u.test(text),
    /所以|因此|关键|意味着/u.test(text),
    evidence,
    /边界|但是|不过|前提|风险|不适合/u.test(text),
    conditional,
    /建议|应该|需要|可以考虑|优先/u.test(text),
  ].filter(Boolean).length;
  const labels = audienceLabelCount(text);
  const clipReady = meaningfulLength(transcript) >= 72 && !isLowInformationPhrase(title);
  const score =
    (decision ? 5 : 0)
    + Math.min(5, labels)
    + (/20\d{2}|今年|当年|最新|变化|上涨|下降|扩招|政策|录取时间/u.test(text) ? 5 : 0)
    + (conflict ? 5 : 0)
    + (counterIntuitive ? 5 : 0)
    + (evidence ? 5 : 0)
    + (conditional ? 5 : 0)
    + Math.min(5, chain)
    + (clipReady ? 3 : 0);
  const advisories: string[] = [];
  if (!decision) advisories.push("未出现常见升学决策问法（排序参考）");
  if (labels < 2) advisories.push("具体人群或条件标签少于 2 个（排序参考）");
  if (!conflict) advisories.push("主矛盾或取舍信号较弱（排序参考）");
  if (!evidence) advisories.push("学校/专业/分数/政策依据信号较弱（排序参考）");
  if (!conditional) advisories.push("适用条件或行动建议信号较弱（排序参考）");
  if (chain < 3) advisories.push("现象—原因—证据—建议链条信号较少（排序参考）");
  if (score < 24) advisories.push(`参考分 ${score} 分（低于 24 分仅降权不硬拦）`);
  return {
    accepted: physicalBlockers.length === 0,
    score,
    blockers: physicalBlockers,
    advisories,
    labels,
    recallBonus: Math.min(12, Math.floor(score / 4)),
  };
}

export function assertSelectionPrinciples(
  account: Pick<AccountProfile, "name" | "selectionPrinciples">,
  title: string,
  hookText: string,
  transcript: string,
): void {
  const assessment = assessSelectionPrinciples(account, title, hookText, transcript);
  if (!assessment.accepted) {
    throw new Error(`候选未通过物理底线校验：${assessment.blockers.join("；")}`);
  }
}
