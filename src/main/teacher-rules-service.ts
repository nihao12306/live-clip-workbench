import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import mammoth from "mammoth";
import { z } from "zod";
import type { DatabaseService } from "./database";
import { isFeishuDocUrl, type FeishuDriveService } from "./feishu-drive";
import type { DeepSeekModelAdapter } from "./model-adapter";
import {
  editFeedbackKey,
  listAllTextLearningSamples,
  type TextLearningSample,
} from "./text-learning";
import { topicFeedbackKey } from "./text-selection-learning";
import { GLOBAL_RULES_SETTING_KEY } from "./text-workbench";
import { canonicalTeacherKey, findMatchingTeacherAccount } from "../shared/teacher-matching";
import {
  applyProposalChangesToSnapshot,
  buildSnapshotFromAccount,
  cloneRuleValue,
  createDefaultGlobalRuleProfile,
  createDefaultHuTeacherSnapshot,
  createDefaultLiuTeacherSnapshot,
  createDefaultZengTeacherSnapshot,
  diffRuleSnapshots,
  ensureTeacherRuleConfig,
  formatSelectionRulesToPrinciples,
  GLOBAL_RULE_ACCOUNT_ID,
  MAX_ACTIVE_SHORT_EXAMPLES,
  MAX_RULE_VERSIONS,
  normalizeStringList,
  sanitizeSnapshot,
  snapshotFromGlobalProfile,
  type GlobalRuleProfile,
  type TeacherFeedbackEntry,
  type TeacherRuleProposalBatch,
  type TeacherRuleProposalChange,
  type TeacherRuleSnapshot,
  type TeacherRuleVersionSource,
} from "../shared/teacher-rules";
import { savedTopicDisposition, savedTopicQuality, type TextJob } from "../shared/text-selection";
import type { AccountProfile } from "../shared/types";

const SEEDED_SETTING_KEY = "teacher-rules-seeded-v1";
const TEXT_JOBS_SETTING_KEY = "text-selection-jobs-v1";
const RETAINED_LEARNING_KEY = "text-confirmed-learning-retained-v1";
const MAX_PROPOSAL_INPUT_CHARS = 24_000;

const proposalChangeSchema = z.object({
  action: z.enum(["add", "update", "disable"]),
  target: z.enum([
    "selection_rule",
    "recall_keyword",
    "editing_style",
    "filler_word",
    "forbidden_topic",
    "sensitive_word",
    "short_example",
  ]),
  targetId: z.string().optional(),
  beforeText: z.string().optional(),
  afterText: z.string().optional(),
  exampleKind: z.enum(["positive", "negative"]).optional(),
  exampleTitle: z.string().optional(),
  exampleHook: z.string().optional(),
  exampleExcerpt: z.string().optional(),
  exampleNote: z.string().optional(),
  reason: z.string().trim().min(1),
});

const proposalResponseSchema = z.object({
  changes: z.array(proposalChangeSchema).max(20),
});

function replayIdentity(url: string): string {
  try {
    const source = new URL(url);
    return /qianwen|tongyi/.test(source.hostname) ? source.href : source.origin + source.pathname;
  } catch {
    return url;
  }
}

export async function readExternalProposalFile(filePath: string): Promise<{ text: string; fileName: string }> {
  const ext = path.extname(filePath).toLowerCase();
  const fileName = path.basename(filePath);
  if (ext === ".docx") {
    const result = await mammoth.extractRawText({ path: filePath });
    const text = result.value.trim();
    if (!text) throw new Error(`文档「${fileName}」没有可读取的正文文字`);
    return { text, fileName };
  }
  if ([".txt", ".md", ".markdown", ".json", ".csv"].includes(ext) || !ext) {
    const text = (await fs.readFile(filePath, "utf8")).trim();
    if (!text) throw new Error(`文档「${fileName}」内容为空`);
    return { text, fileName };
  }
  throw new Error(`暂不支持「${ext}」格式，请选择 Word（.docx）、Markdown（.md）或纯文本（.txt）文档`);
}

const EXTERNAL_IMPORT_PROMPT = `你是直播切片工作台的规则整合专家。你的任务是阅读一份外部复盘文档/文字（input.rawText），并与当前已有规则（input.currentRules）做严谨对比，生成结构化的差异变更建议列表。
规则整合铁律：
1. 必须先逐条核对 currentRules 中已有的规则（每条带 id 和 text）、召回词、编稿风格、口癖、禁止话题、敏感词和短例：
   - 如果外部内容和已有规则意思重复，直接忽略，绝不重复新增；
   - 如果外部内容对已有某条规则给出了更精准的新口径或修订，使用 action="update"，必填 targetId（对应原规则 id）、beforeText（原条文）和 afterText（融合后的新条文），避免两条规则互相打架；
   - 如果外部真实数据证明某条旧规则反而效果不好或已过时，使用 action="disable"，必填 targetId、beforeText 和停用理由；
   - 只有真正全新的可复用规律、关键词、口癖、红线词，才使用 action="add"。
2. 彻底过滤具体某天某条视频的播放量、涨粉数、日期流水账和废话，只提炼未来切片可复用的方法论规则。
3. 如果外部文档中给出了非常有代表性的爆款好例或典型踩坑反例，单独归为 target="short_example"（填写 exampleKind="positive"/"negative"、exampleTitle、exampleHook、exampleExcerpt、exampleNote），不要把案例混进规则条文里。
4. 严禁提出“追求三角色均衡或配比”的规则；不要编造文档里没有的结论。
5. 如果是 scope="global"（全局通用规则），只提炼跨老师通用的选稿/编稿规律，不要把某位老师专属学科/省份词放进全局规则。
只返回 JSON：{"changes":[{"action":"add/update/disable","target":"selection_rule/recall_keyword/editing_style/filler_word/forbidden_topic/sensitive_word/short_example","targetId":"已有项id(修改或停用时填)","beforeText":"修改或停用前的原内容","afterText":"新增或修改后的内容","exampleKind":"positive或negative(仅短例)","exampleTitle":"短例标题","exampleHook":"短例开头","exampleExcerpt":"短例结构摘要","exampleNote":"好在哪或避什么坑","reason":"简洁中文依据（说明来自复盘哪条发现）"}]}。如果没有任何值得合并的新变动，返回 {"changes":[]}。`;

const TEACHER_FEEDBACK_DISTILL_PROMPT = `你是直播切片工作台的规则整理助手。请阅读这位老师近期在工作台产生的选题反馈与改稿前后差异（input.feedbacks），对照这位老师当前已生效的规则（input.currentRules），提炼出真正值得沉淀为长期规则的差异建议。
整理原则：
1. 与 currentRules 已有规则重复的不要重复新增；若是对某条已有规则的补充修正，请用 action="update" 并填写 targetId 与 beforeText。
2. 聚焦可复用的选稿标准（selection_rule）、优先关注词（recall_keyword）、编稿风格与标题开头要求（editing_style）、高频必删口癖（filler_word）或红线词（forbidden_topic/sensitive_word）。
3. 严禁把具体某一场回放里的个案学校/分数事实写进规则；严禁提出“三角色均衡”要求。
4. 每条建议的 reason 必须简洁写明依据了哪几条具体反馈或改稿现象。
只返回 JSON：{"changes":[{"action":"add/update/disable","target":"selection_rule/recall_keyword/editing_style/filler_word/forbidden_topic/sensitive_word/short_example","targetId":"已有项id(修改或停用时填)","beforeText":"原内容","afterText":"新内容","reason":"依据说明"}]}。如果反馈信息太少尚不足以提炼稳定规则，返回 {"changes":[]}。`;

const GLOBAL_FEEDBACK_DISTILL_PROMPT = `你是直播切片工作台的跨老师通用规则整理助手。请阅读多位不同老师近期在工作台产生的选题反馈与改稿前后差异（input.feedbacks），对照当前全局通用规则（input.currentRules），专门识别「跨老师共同出现的问题与规律」（如至少 2 位不同老师都出现的标题过长、开头不够炸裂、残留直播间互动口癖、正文太短没讲透、砍背景铺垫等共性问题），提炼成全局通用规则的差异建议。
严格边界：
1. 只提炼跨老师共同适用的通用选稿/编稿规律与通用直播间口癖；**严禁把某位老师专属的学科、省份、院校偏好或个人风格塞进全局通用规则**！
2. 优先识别在多位不同老师（input.teacherSummary）中共同出现的共性痛点；与 currentRules 重复的不要重复新增；若是对现有全局规则的完善升级，请用 action="update" 并填写 targetId 与 beforeText。
3. 严禁提出“三角色均衡或配比”的规则。
4. 每条建议的 reason 必须写清涉及哪几位老师的共同反馈或改稿现象。
只返回 JSON：{"changes":[{"action":"add/update/disable","target":"selection_rule/editing_style/filler_word/forbidden_topic/sensitive_word","targetId":"已有项id(修改或停用时填)","beforeText":"原内容","afterText":"新内容","reason":"跨老师共同依据说明"}]}。如果暂无跨老师共同新规律，返回 {"changes":[]}。`;

export class TeacherRulesService {
  constructor(
    private readonly database: Pick<
      DatabaseService,
      "getSetting" | "setSetting" | "listAccounts" | "getAccount" | "saveAccount"
    >,
    private readonly model: Pick<DeepSeekModelAdapter, "textSelection">,
    private readonly feishu?: Pick<FeishuDriveService, "readTextDocumentRawContent">,
  ) {}

  /**
   * Idempotent first-run initialization for Module 3:
   * - Persists the editable global rules if not yet stored
   * - Migrates existing accounts losslessly to include ruleConfig
   * - Seeds default 胡老师 / 刘老师 / 曾老师 profiles ONLY once so deleted defaults stay deleted
   */
  seedDefaultsOnce(): void {
    const existingGlobal = this.database.getSetting<GlobalRuleProfile | undefined>(
      GLOBAL_RULES_SETTING_KEY,
      undefined,
    );
    if (!existingGlobal) {
      this.database.setSetting(GLOBAL_RULES_SETTING_KEY, createDefaultGlobalRuleProfile());
    } else if (
      existingGlobal.ruleConfig?.currentVersion === 1
      && existingGlobal.ruleConfig?.versions?.length === 1
      && existingGlobal.ruleConfig.versions[0]?.source === "migration"
      && (
        existingGlobal.fillerWords?.includes("是不是")
        || existingGlobal.ruleConfig.selectionRules.some((r) => r.text.includes("绝不截出缺少主语"))
      )
    ) {
      // Automatically upgrade untouched v1 auto-seeded global defaults to latest phrasing.
      this.database.setSetting(GLOBAL_RULES_SETTING_KEY, createDefaultGlobalRuleProfile(existingGlobal.updatedAt));
    }

    const accounts = this.database.listAccounts();
    for (const account of accounts) {
      if (!account.ruleConfig) {
        const cfg = ensureTeacherRuleConfig(account);
        this.database.saveAccount({ ...account, ruleConfig: cfg });
      } else if (
        account.ruleConfig.currentVersion === 1
        && account.ruleConfig.versions?.length === 1
        && account.ruleConfig.versions[0]?.source === "migration"
        && account.ruleConfig.selectionRules.some((r) => r.id === "hu_rule_3")
      ) {
        // Automatically upgrade untouched auto-seeded Hu teacher v1 defaults to remove overly strict PK rule.
        const freshHu = createDefaultHuTeacherSnapshot(account.updatedAt);
        this.database.saveAccount({
          ...account,
          selectionPrinciples: formatSelectionRulesToPrinciples(freshHu.selectionRules, freshHu.audience, freshHu.editingStyle),
          preferenceSummary: freshHu.editingStyle,
          ruleConfig: {
            ...account.ruleConfig,
            selectionRules: cloneRuleValue(freshHu.selectionRules),
            editingStyle: freshHu.editingStyle,
            versions: [
              {
                ...account.ruleConfig.versions[0],
                snapshot: cloneRuleValue(freshHu),
              },
            ],
          },
        });
      }
    }

    if (this.database.getSetting<boolean>(SEEDED_SETTING_KEY, false)) return;

    const currentAccounts = this.database.listAccounts();
    const now = new Date().toISOString();
    const presets = [
      createDefaultHuTeacherSnapshot(now),
      createDefaultLiuTeacherSnapshot(now),
      createDefaultZengTeacherSnapshot(now),
    ];
    for (const preset of presets) {
      const matched = findMatchingTeacherAccount(preset.name, currentAccounts);
      if (matched) continue;
      this.createAccountFromSnapshot(preset, "migration", `初始化「${preset.name}」默认规则档案`);
    }
    this.database.setSetting(SEEDED_SETTING_KEY, true);
  }

  getGlobalRules(): GlobalRuleProfile {
    const stored = this.database.getSetting<GlobalRuleProfile | undefined>(
      GLOBAL_RULES_SETTING_KEY,
      undefined,
    );
    if (stored?.ruleConfig?.selectionRules) {
      return {
        ...stored,
        id: GLOBAL_RULE_ACCOUNT_ID,
        name: stored.name || "全局通用规则",
        fillerWords: normalizeStringList(stored.fillerWords),
        forbiddenTopics: normalizeStringList(stored.forbiddenTopics),
        sensitiveWords: normalizeStringList(stored.sensitiveWords),
        ruleConfig: {
          ...stored.ruleConfig,
          pendingProposals: stored.ruleConfig.pendingProposals ?? [],
          archivedFeedbackKeys: normalizeStringList(stored.ruleConfig.archivedFeedbackKeys),
          mutedFeedbackKeys: normalizeStringList(stored.ruleConfig.mutedFeedbackKeys),
          versions: (stored.ruleConfig.versions ?? []).slice(-MAX_RULE_VERSIONS),
        },
      };
    }
    const created = createDefaultGlobalRuleProfile();
    this.database.setSetting(GLOBAL_RULES_SETTING_KEY, created);
    return created;
  }

  saveGlobalRules(
    snapshotInput: TeacherRuleSnapshot,
    source: TeacherRuleVersionSource = "manual",
    customSummary?: string,
  ): GlobalRuleProfile {
    const current = this.getGlobalRules();
    const prevSnapshot = snapshotFromGlobalProfile(current);
    const nextSnapshot = sanitizeSnapshot({
      ...snapshotInput,
      name: "全局通用规则",
      aliases: [],
      vertical: "全老师通用",
    });
    const now = new Date().toISOString();
    const nextVersion = (current.ruleConfig.currentVersion || current.ruleConfig.versions.length || 1) + 1;
    const summary = customSummary?.trim() || diffRuleSnapshots(prevSnapshot, nextSnapshot).slice(0, 3).join("；");
    const updated: GlobalRuleProfile = {
      id: GLOBAL_RULE_ACCOUNT_ID,
      name: "全局通用规则",
      updatedAt: now,
      fillerWords: [...nextSnapshot.fillerWords],
      forbiddenTopics: [...nextSnapshot.forbiddenTopics],
      sensitiveWords: [...nextSnapshot.sensitiveWords],
      ruleConfig: {
        ...current.ruleConfig,
        currentVersion: nextVersion,
        selectionRules: cloneRuleValue(nextSnapshot.selectionRules),
        recallKeywords: [...nextSnapshot.recallKeywords],
        editingStyle: nextSnapshot.editingStyle,
        shortExamples: cloneRuleValue(nextSnapshot.shortExamples),
        versions: [
          ...current.ruleConfig.versions,
          {
            version: nextVersion,
            createdAt: now,
            source,
            summary,
            snapshot: cloneRuleValue(nextSnapshot),
          },
        ].slice(-MAX_RULE_VERSIONS),
      },
    };
    this.database.setSetting(GLOBAL_RULES_SETTING_KEY, updated);
    return updated;
  }

  rollbackGlobalRules(version: number): GlobalRuleProfile {
    const current = this.getGlobalRules();
    const target = current.ruleConfig.versions.find((item) => item.version === version);
    if (!target) throw new Error(`找不到全局通用规则 v${version} 历史版本`);
    return this.saveGlobalRules(
      cloneRuleValue(target.snapshot),
      "rollback",
      `回滚恢复到 v${version}（原备注：${target.summary}）`,
    );
  }

  private createAccountFromSnapshot(
    snapshotInput: TeacherRuleSnapshot,
    source: TeacherRuleVersionSource,
    summary: string,
  ): AccountProfile {
    const snapshot = sanitizeSnapshot(snapshotInput);
    if (!snapshot.name) throw new Error("请填写老师名称");
    const now = new Date().toISOString();
    const ruleConfig = {
      currentVersion: 1,
      selectionRules: cloneRuleValue(snapshot.selectionRules),
      recallKeywords: [...snapshot.recallKeywords],
      editingStyle: snapshot.editingStyle,
      shortExamples: cloneRuleValue(snapshot.shortExamples),
      versions: [
        {
          version: 1,
          createdAt: now,
          source,
          summary,
          snapshot: cloneRuleValue(snapshot),
        },
      ],
      pendingProposals: [],
      archivedFeedbackKeys: [],
      mutedFeedbackKeys: [],
    };
    return this.database.saveAccount({
      name: snapshot.name,
      aliases: snapshot.aliases,
      vertical: snapshot.vertical,
      audience: snapshot.audience,
      preferenceSummary: snapshot.editingStyle,
      selectionPrinciples: formatSelectionRulesToPrinciples(
        snapshot.selectionRules,
        snapshot.audience,
        snapshot.editingStyle,
      ),
      fillerWords: snapshot.fillerWords,
      forbiddenTopics: snapshot.forbiddenTopics,
      sensitiveWords: snapshot.sensitiveWords,
      ruleConfig,
    });
  }

  saveTeacherRuleProfile(
    accountId: string | undefined,
    snapshotInput: TeacherRuleSnapshot,
    source: TeacherRuleVersionSource = "manual",
    customSummary?: string,
  ): AccountProfile {
    const snapshot = sanitizeSnapshot(snapshotInput);
    if (!snapshot.name) throw new Error("请填写老师名称");
    if (!accountId) {
      return this.createAccountFromSnapshot(
        snapshot,
        source,
        customSummary?.trim() || `新建「${snapshot.name}」规则档案`,
      );
    }
    const existing = this.database.getAccount(accountId);
    if (!existing) throw new Error("找不到这位老师的规则档案");
    const prevConfig = ensureTeacherRuleConfig(existing);
    const prevSnapshot = buildSnapshotFromAccount(existing);
    const now = new Date().toISOString();
    const nextVersion = (prevConfig.currentVersion || prevConfig.versions.length || 1) + 1;
    const summary = customSummary?.trim() || diffRuleSnapshots(prevSnapshot, snapshot).slice(0, 3).join("；");
    const nextConfig = {
      ...prevConfig,
      currentVersion: nextVersion,
      selectionRules: cloneRuleValue(snapshot.selectionRules),
      recallKeywords: [...snapshot.recallKeywords],
      editingStyle: snapshot.editingStyle,
      shortExamples: cloneRuleValue(snapshot.shortExamples),
      versions: [
        ...prevConfig.versions,
        {
          version: nextVersion,
          createdAt: now,
          source,
          summary,
          snapshot: cloneRuleValue(snapshot),
        },
      ].slice(-MAX_RULE_VERSIONS),
    };
    return this.database.saveAccount({
      ...existing,
      id: existing.id,
      name: snapshot.name,
      aliases: snapshot.aliases,
      vertical: snapshot.vertical,
      audience: snapshot.audience,
      preferenceSummary: snapshot.editingStyle,
      selectionPrinciples: formatSelectionRulesToPrinciples(
        snapshot.selectionRules,
        snapshot.audience,
        snapshot.editingStyle,
      ),
      fillerWords: snapshot.fillerWords,
      forbiddenTopics: snapshot.forbiddenTopics,
      sensitiveWords: snapshot.sensitiveWords,
      ruleConfig: nextConfig,
    });
  }

  rollbackTeacherRuleVersion(accountId: string, version: number): AccountProfile {
    const existing = this.database.getAccount(accountId);
    if (!existing) throw new Error("找不到这位老师的规则档案");
    const cfg = ensureTeacherRuleConfig(existing);
    const target = cfg.versions.find((item) => item.version === version);
    if (!target) throw new Error(`找不到「${existing.name}」v${version} 历史版本`);
    return this.saveTeacherRuleProfile(
      accountId,
      cloneRuleValue(target.snapshot),
      "rollback",
      `回滚恢复到 v${version}（原备注：${target.summary}）`,
    );
  }

  listFeedbackEntries(targetId: string): TeacherFeedbackEntry[] {
    const jobs = this.database.getSetting<TextJob[]>(TEXT_JOBS_SETTING_KEY, []);
    const retained = this.database.getSetting<TextLearningSample[]>(RETAINED_LEARNING_KEY, []);
    const accounts = this.database.listAccounts();
    const isGlobal = targetId === GLOBAL_RULE_ACCOUNT_ID;
    const account = isGlobal ? undefined : this.database.getAccount(targetId);
    if (!isGlobal && !account) throw new Error("找不到这位老师的规则档案");

    const globalProfile = this.getGlobalRules();
    const teacherCfg = account ? ensureTeacherRuleConfig(account) : undefined;
    const archivedSet = new Set(
      isGlobal
        ? globalProfile.ruleConfig.archivedFeedbackKeys
        : [...globalProfile.ruleConfig.archivedFeedbackKeys, ...(teacherCfg?.archivedFeedbackKeys ?? [])],
    );
    const mutedSet = new Set(
      isGlobal
        ? globalProfile.ruleConfig.mutedFeedbackKeys
        : [...globalProfile.ruleConfig.mutedFeedbackKeys, ...(teacherCfg?.mutedFeedbackKeys ?? [])],
    );
    const targetKey = account ? canonicalTeacherKey(account.name, accounts) : "";

    const entries: TeacherFeedbackEntry[] = [];
    const seen = new Set<string>();

    // 1. Topic feedbacks (good / bad / incomplete)
    for (const job of jobs) {
      const replay = replayIdentity(job.url);
      for (const clip of job.clips ?? []) {
        const fb = savedTopicQuality(clip) ?? savedTopicDisposition(clip);
        if (!fb?.reason?.trim()) continue;
        if (["duplicate", "deferred", "cleared"].includes(fb.verdict)) continue;
        const rawTeacher = fb.teacher?.trim() || job.teacher?.trim() || "";
        const tKey = canonicalTeacherKey(rawTeacher, accounts);
        if (!isGlobal && (!tKey || tKey !== targetKey)) continue;
        const startMs = clip.units[0]?.startMs;
        const endMs = clip.units.at(-1)?.endMs;
        const key = topicFeedbackKey(tKey, replay, startMs, endMs, fb.verdict);
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({
          key,
          teacher: rawTeacher || "未标注老师",
          clipName: clip.name,
          title: clip.title,
          kind: "topic",
          verdict: fb.verdict,
          summary: fb.reason.trim(),
          updatedAt: fb.updatedAt,
          archived: archivedSet.has(key),
          muted: mutedSet.has(key),
        });
      }
    }

    // 2. Confirmed & exported edit diffs
    const editSamples = listAllTextLearningSamples(jobs, retained);
    for (const sample of editSamples) {
      const tKey = canonicalTeacherKey(sample.teacher, accounts);
      if (!isGlobal && (!tKey || tKey !== targetKey)) continue;
      const key = editFeedbackKey(sample);
      if (seen.has(key)) continue;
      seen.add(key);
      const parts: string[] = [];
      if (sample.note?.trim()) parts.push(`备注：${sample.note.trim()}`);
      if (sample.title) parts.push(`改标题：「${sample.title.before}」→「${sample.title.after}」`);
      if (sample.hook) parts.push(`改开头：「${sample.hook.before.slice(0, 32)}」→「${sample.hook.after.slice(0, 32)}」`);
      if (sample.fillers.length) parts.push(`删口癖：${sample.fillers.join("、")}`);
      if (!parts.length && sample.body) {
        parts.push(`正文精简：${sample.body.before.length}段→${sample.body.after.length}段`);
      }
      if (!parts.length) continue;
      entries.push({
        key,
        teacher: sample.teacher || "未标注老师",
        clipName: sample.topic,
        title: sample.title?.after || sample.topic,
        kind: "edit",
        verdict: sample.confirmation ? "confirmed" : "exported",
        summary: parts.join("；"),
        updatedAt: sample.exportedAt,
        archived: archivedSet.has(key),
        muted: mutedSet.has(key),
      });
    }

    return entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  toggleFeedbackMuted(targetId: string, feedbackKey: string, muted: boolean): void {
    if (targetId === GLOBAL_RULE_ACCOUNT_ID) {
      const current = this.getGlobalRules();
      const set = new Set(current.ruleConfig.mutedFeedbackKeys);
      if (muted) set.add(feedbackKey);
      else set.delete(feedbackKey);
      this.database.setSetting(GLOBAL_RULES_SETTING_KEY, {
        ...current,
        ruleConfig: { ...current.ruleConfig, mutedFeedbackKeys: [...set] },
      });
      return;
    }
    const existing = this.database.getAccount(targetId);
    if (!existing) throw new Error("找不到这位老师的规则档案");
    const cfg = ensureTeacherRuleConfig(existing);
    const set = new Set(cfg.mutedFeedbackKeys);
    if (muted) set.add(feedbackKey);
    else set.delete(feedbackKey);
    this.database.saveAccount({
      ...existing,
      ruleConfig: { ...cfg, mutedFeedbackKeys: [...set] },
    });
  }

  private savePendingBatch(targetId: string, batch: TeacherRuleProposalBatch): void {
    if (targetId === GLOBAL_RULE_ACCOUNT_ID) {
      const current = this.getGlobalRules();
      this.database.setSetting(GLOBAL_RULES_SETTING_KEY, {
        ...current,
        ruleConfig: {
          ...current.ruleConfig,
          pendingProposals: [batch, ...current.ruleConfig.pendingProposals.filter((b) => b.status === "pending")].slice(0, 10),
        },
      });
      return;
    }
    const existing = this.database.getAccount(targetId);
    if (!existing) throw new Error("找不到这位老师的规则档案");
    const cfg = ensureTeacherRuleConfig(existing);
    this.database.saveAccount({
      ...existing,
      ruleConfig: {
        ...cfg,
        pendingProposals: [batch, ...cfg.pendingProposals.filter((b) => b.status === "pending")].slice(0, 10),
      },
    });
  }

  private normalizeChanges(raw: unknown): TeacherRuleProposalChange[] {
    const parsed = proposalResponseSchema.parse(raw);
    return parsed.changes.map((item) => ({
      ...item,
      id: `chg_${crypto.randomUUID().slice(0, 8)}`,
      selected: true,
    }));
  }

  async distillFeedbackProposals(targetId: string): Promise<TeacherRuleProposalBatch> {
    const isGlobal = targetId === GLOBAL_RULE_ACCOUNT_ID;
    const allFeedback = this.listFeedbackEntries(targetId).filter((item) => !item.archived && !item.muted);
    if (!allFeedback.length) {
      throw new Error(
        isGlobal
          ? "目前还没有尚未归档的跨老师新反馈，先在文字选稿里积累几条改稿或好坏评后再来提炼"
          : "这位老师目前没有尚未归档的新反馈，先在文字选稿里积累改稿或好坏评后再来提炼",
      );
    }

    const currentSnapshot = isGlobal
      ? snapshotFromGlobalProfile(this.getGlobalRules())
      : buildSnapshotFromAccount(this.database.getAccount(targetId)!);

    const accounts = this.database.listAccounts();
    const teacherGroups = new Map<string, number>();
    for (const item of allFeedback) {
      const key = canonicalTeacherKey(item.teacher, accounts) || item.teacher;
      teacherGroups.set(key, (teacherGroups.get(key) ?? 0) + 1);
    }

    const prompt = isGlobal ? GLOBAL_FEEDBACK_DISTILL_PROMPT : TEACHER_FEEDBACK_DISTILL_PROMPT;
    const raw = await this.model.textSelection(
      prompt,
      {
        scope: isGlobal ? "global" : "teacher",
        teacherName: currentSnapshot.name,
        teacherSummary: [...teacherGroups.entries()].map(([teacher, count]) => ({ teacher, feedbackCount: count })),
        currentRules: {
          selectionRules: currentSnapshot.selectionRules.map((r) => ({ id: r.id, text: r.text, enabled: r.enabled })),
          recallKeywords: currentSnapshot.recallKeywords,
          editingStyle: currentSnapshot.editingStyle,
          fillerWords: currentSnapshot.fillerWords,
          forbiddenTopics: currentSnapshot.forbiddenTopics,
          sensitiveWords: currentSnapshot.sensitiveWords,
        },
        feedbacks: allFeedback.slice(0, 40).map((item) => ({
          teacher: item.teacher,
          kind: item.kind === "topic" ? "选题反馈" : "改稿差异",
          verdict: item.verdict,
          clipName: item.clipName,
          title: item.title,
          summary: item.summary,
          updatedAt: item.updatedAt,
        })),
      },
      "analysis",
      "high",
    );

    const changes = this.normalizeChanges(raw);
    if (!changes.length) {
      throw new Error(
        isGlobal
          ? "AI 分析完近期跨老师反馈，暂时没有发现需要写入全局通用规则的新共性变动"
          : "AI 分析完近期反馈，现有规则已经覆盖这些经验，暂时无需新增修改",
      );
    }

    const batch: TeacherRuleProposalBatch = {
      id: `prop_${crypto.randomUUID().slice(0, 10)}`,
      scope: isGlobal ? "global" : "teacher",
      source: "feedback",
      sourceLabel: isGlobal
        ? `跨老师共同反馈提炼（${teacherGroups.size} 位老师 · ${allFeedback.length} 条新反馈）`
        : `近期反馈提炼（${allFeedback.length} 条新反馈）`,
      createdAt: new Date().toISOString(),
      status: "pending",
      feedbackKeys: allFeedback.map((item) => item.key),
      changes,
    };
    this.savePendingBatch(targetId, batch);
    return batch;
  }

  async importExternalProposal(input: {
    targetId: string;
    rawText?: string;
    filePath?: string;
    sourceLabel?: string;
  }): Promise<TeacherRuleProposalBatch> {
    const isGlobal = input.targetId === GLOBAL_RULE_ACCOUNT_ID;
    const currentSnapshot = isGlobal
      ? snapshotFromGlobalProfile(this.getGlobalRules())
      : (() => {
          const acc = this.database.getAccount(input.targetId);
          if (!acc) throw new Error("找不到这位老师的规则档案");
          return buildSnapshotFromAccount(acc);
        })();

    let content = input.rawText?.trim() ?? "";
    let sourceLabel = input.sourceLabel?.trim() || "";

    if (input.filePath?.trim()) {
      const fileData = await readExternalProposalFile(input.filePath.trim());
      content = fileData.text;
      sourceLabel = sourceLabel || `本地文档 · ${fileData.fileName}`;
    } else if (content && !/\s/.test(content) && isFeishuDocUrl(content)) {
      if (!this.feishu) throw new Error("当前环境不支持直接读取飞书文档，请先复制正文粘贴进来");
      const doc = await this.feishu.readTextDocumentRawContent(content);
      content = doc.content;
      sourceLabel = sourceLabel || `飞书文档 · ${doc.title || doc.documentId}`;
    } else if (content) {
      sourceLabel = sourceLabel || "粘贴复盘文字";
    }

    if (!content) throw new Error("请先粘贴复盘文字、飞书文档链接，或选择本地文档");

    const trimmedContent = content.length > MAX_PROPOSAL_INPUT_CHARS
      ? content.slice(0, MAX_PROPOSAL_INPUT_CHARS)
      : content;

    const raw = await this.model.textSelection(
      EXTERNAL_IMPORT_PROMPT,
      {
        scope: isGlobal ? "global" : "teacher",
        targetName: currentSnapshot.name,
        currentRules: {
          audience: currentSnapshot.audience,
          selectionRules: currentSnapshot.selectionRules.map((r) => ({ id: r.id, text: r.text, enabled: r.enabled })),
          recallKeywords: currentSnapshot.recallKeywords,
          editingStyle: currentSnapshot.editingStyle,
          fillerWords: currentSnapshot.fillerWords,
          forbiddenTopics: currentSnapshot.forbiddenTopics,
          sensitiveWords: currentSnapshot.sensitiveWords,
          shortExamples: currentSnapshot.shortExamples.map((ex) => ({
            id: ex.id,
            kind: ex.kind,
            title: ex.title,
            note: ex.note,
            enabled: ex.enabled,
          })),
        },
        rawText: trimmedContent,
      },
      "analysis",
      "high",
    );

    const changes = this.normalizeChanges(raw);
    if (!changes.length) {
      throw new Error("AI 对照现有规则分析完毕，这份外部复盘里没有需要新增或修改的新规则（可能已覆盖或仅为单条数据流水账）");
    }

    const batch: TeacherRuleProposalBatch = {
      id: `prop_${crypto.randomUUID().slice(0, 10)}`,
      scope: isGlobal ? "global" : "teacher",
      source: "external",
      sourceLabel,
      createdAt: new Date().toISOString(),
      status: "pending",
      rawPreview: trimmedContent.slice(0, 180),
      changes,
    };
    this.savePendingBatch(input.targetId, batch);
    return batch;
  }

  applyProposalBatch(
    targetId: string,
    batchId: string,
    reviewedChanges: TeacherRuleProposalChange[],
  ): AccountProfile | GlobalRuleProfile {
    const selectedChanges = reviewedChanges.filter((item) => item.selected !== false);
    if (!selectedChanges.length) throw new Error("请至少勾选一条要合入的规则建议");

    if (targetId === GLOBAL_RULE_ACCOUNT_ID) {
      const current = this.getGlobalRules();
      const batch = current.ruleConfig.pendingProposals.find((b) => b.id === batchId);
      if (!batch) throw new Error("找不到这条待审查建议批次");
      const currentSnapshot = snapshotFromGlobalProfile(current);
      const { next, appliedCount, summaryParts } = applyProposalChangesToSnapshot(
        currentSnapshot,
        selectedChanges,
        batch.source === "external" ? "external" : "feedback",
      );
      if (!appliedCount) throw new Error("所选建议与现有规则一致，没有产生实际变更");

      const archived = normalizeStringList([
        ...current.ruleConfig.archivedFeedbackKeys,
        ...(batch.feedbackKeys ?? []),
      ]);
      const updated = this.saveGlobalRules(
        next,
        batch.source === "external" ? "external" : "feedback",
        `${batch.sourceLabel}：${summaryParts.slice(0, 3).join("；")}`,
      );
      const finalized: GlobalRuleProfile = {
        ...updated,
        ruleConfig: {
          ...updated.ruleConfig,
          archivedFeedbackKeys: archived,
          pendingProposals: updated.ruleConfig.pendingProposals.filter((b) => b.id !== batchId),
        },
      };
      this.database.setSetting(GLOBAL_RULES_SETTING_KEY, finalized);
      return finalized;
    }

    const existing = this.database.getAccount(targetId);
    if (!existing) throw new Error("找不到这位老师的规则档案");
    const cfg = ensureTeacherRuleConfig(existing);
    const batch = cfg.pendingProposals.find((b) => b.id === batchId);
    if (!batch) throw new Error("找不到这条待审查建议批次");
    const currentSnapshot = buildSnapshotFromAccount(existing);
    const { next, appliedCount, summaryParts } = applyProposalChangesToSnapshot(
      currentSnapshot,
      selectedChanges,
      batch.source === "external" ? "external" : "feedback",
    );
    if (!appliedCount) throw new Error("所选建议与现有规则一致，没有产生实际变更");

    const updated = this.saveTeacherRuleProfile(
      targetId,
      next,
      batch.source === "external" ? "external" : "feedback",
      `${batch.sourceLabel}：${summaryParts.slice(0, 3).join("；")}`,
    );
    const updatedCfg = ensureTeacherRuleConfig(updated);
    const archived = normalizeStringList([
      ...updatedCfg.archivedFeedbackKeys,
      ...(batch.feedbackKeys ?? []),
    ]);
    return this.database.saveAccount({
      ...updated,
      ruleConfig: {
        ...updatedCfg,
        archivedFeedbackKeys: archived,
        pendingProposals: updatedCfg.pendingProposals.filter((b) => b.id !== batchId),
      },
    });
  }

  dismissProposalBatch(targetId: string, batchId: string): void {
    if (targetId === GLOBAL_RULE_ACCOUNT_ID) {
      const current = this.getGlobalRules();
      this.database.setSetting(GLOBAL_RULES_SETTING_KEY, {
        ...current,
        ruleConfig: {
          ...current.ruleConfig,
          pendingProposals: current.ruleConfig.pendingProposals.filter((b) => b.id !== batchId),
        },
      });
      return;
    }
    const existing = this.database.getAccount(targetId);
    if (!existing) throw new Error("找不到这位老师的规则档案");
    const cfg = ensureTeacherRuleConfig(existing);
    this.database.saveAccount({
      ...existing,
      ruleConfig: {
        ...cfg,
        pendingProposals: cfg.pendingProposals.filter((b) => b.id !== batchId),
      },
    });
  }

  addShortExampleFromClip(input: {
    teacherName: string;
    kind: "positive" | "negative";
    title: string;
    hook?: string;
    excerpt: string;
    note?: string;
    sourceLabel?: string;
  }): AccountProfile {
    const teacherName = input.teacherName.trim();
    if (!teacherName) throw new Error("请先给这场回放填写老师姓名，再收为老师短例");
    const title = input.title.trim();
    const excerpt = input.excerpt.trim();
    if (!title || !excerpt) throw new Error("短例标题和正文摘要不能为空");

    const accounts = this.database.listAccounts();
    let account = findMatchingTeacherAccount(teacherName, accounts);
    if (!account) {
      account = this.createAccountFromSnapshot(
        {
          name: teacherName,
          aliases: [],
          vertical: "教育",
          audience: "",
          selectionRules: [],
          recallKeywords: [],
          editingStyle: "",
          fillerWords: [],
          forbiddenTopics: [],
          sensitiveWords: [],
          shortExamples: [],
        },
        "manual",
        `收录短例时自动创建「${teacherName}」规则档案`,
      );
    }

    const snapshot = buildSnapshotFromAccount(account);
    const activeCount = snapshot.shortExamples.filter((item) => item.enabled).length;
    snapshot.shortExamples.unshift({
      id: `ex_${crypto.randomUUID().slice(0, 8)}`,
      kind: input.kind === "negative" ? "negative" : "positive",
      title,
      hook: input.hook?.trim() || undefined,
      excerpt: excerpt.slice(0, 500),
      note: input.note?.trim() || undefined,
      sourceLabel: input.sourceLabel?.trim() || "工作台选稿收录",
      enabled: activeCount < MAX_ACTIVE_SHORT_EXAMPLES,
      createdAt: new Date().toISOString(),
    });

    return this.saveTeacherRuleProfile(
      account.id,
      snapshot,
      "manual",
      `收录${input.kind === "negative" ? "反例" : "正例"}短例《${title}》`,
    );
  }
}
