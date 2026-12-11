import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Document, Packer, Paragraph } from "docx";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseService } from "../src/main/database";
import {
  buildStageTeacherRules,
  HU_TEACHER_RULE_PACK,
  matchHardSensitiveWords,
} from "../src/main/teacher-rule-packs";
import {
  readExternalProposalFile,
  TeacherRulesService,
} from "../src/main/teacher-rules-service";
import { buildTopCandidatesPrompt } from "../src/main/text-candidate-limit";
import { screenTextCandidates } from "../src/main/text-quality-gate";
import { buildSelectionLearning } from "../src/main/text-selection-learning";
import { buildTextLearning } from "../src/main/text-learning";
import { scanPrompt } from "../src/main/text-workbench";
import {
  buildSnapshotFromAccount,
  createDefaultGlobalRuleProfile,
  GLOBAL_RULE_ACCOUNT_ID,
  MAX_ACTIVE_SHORT_EXAMPLES,
  snapshotFromGlobalProfile,
} from "../src/shared/teacher-rules";
import type { TextJob } from "../src/shared/text-selection";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function createTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-clip-m3-"));
  tempDirs.push(dir);
  const db = new DatabaseService(path.join(dir, "workbench.sqlite"));
  await db.initialize();
  return { dir, db };
}

describe("Module 3: Teacher Rules, Global Rules, 4-stage routing, Upgrade & Rollback", () => {
  it("seeds global rules and Hu/Liu/Zeng presets idempotently without overwriting user edits or including HU-10/role-balance", async () => {
    const { db } = await createTempDb();
    try {
      const model = { textSelection: vi.fn() };
      const service = new TeacherRulesService(db, model);

      // User already created a custom 胡老师 before upgrade
      const existingHu = db.saveAccount({
        name: "胡老师",
        audience: "用户自定义胡老师受众",
        selectionPrinciples: "用户手写的胡老师第一条规则",
      });

      service.seedDefaultsOnce();

      const globalRules = service.getGlobalRules();
      expect(globalRules.ruleConfig.selectionRules).toHaveLength(6);
      expect(globalRules.ruleConfig.currentVersion).toBe(1);
      expect(globalRules.fillerWords).toContain("家长朋友们");
      expect(globalRules.fillerWords).not.toContain("是不是");

      const accounts = db.listAccounts();
      const names = accounts.map((a) => a.name);
      expect(names).toContain("胡老师");
      expect(names).toContain("刘老师");
      expect(names).toContain("曾老师");

      // Custom 胡老师 was preserved, not overwritten
      const migratedHu = db.getAccount(existingHu.id)!;
      expect(migratedHu.audience).toBe("用户自定义胡老师受众");
      expect(migratedHu.ruleConfig?.selectionRules[0].text).toContain("用户手写的胡老师第一条规则");

      // HU_TEACHER_RULE_PACK has removed HU-10 (double engine / 14-day angle rotation)
      expect(HU_TEACHER_RULE_PACK.rules.join("\n")).not.toContain("双引擎");
      expect(HU_TEACHER_RULE_PACK.rules.join("\n")).not.toContain("14 天");
      expect(HU_TEACHER_RULE_PACK.dualEngineHint).toBeUndefined();

      // Global prompts no longer enforce three-role balance or Hu-specific rules
      expect(buildTopCandidatesPrompt(6)).toContain("绝不追求三角色均衡");
      expect(buildTopCandidatesPrompt(6)).not.toContain("双引擎均衡");
      expect(scanPrompt).not.toContain("1v1 院校对比优先");

      // Deleting a seeded teacher stays deleted on next launch
      const liu = accounts.find((a) => a.name === "刘老师")!;
      db.deleteAccount(liu.id);
      service.seedDefaultsOnce();
      expect(db.listAccounts().some((a) => a.name === "刘老师")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("routes rules accurately across 4 stages and deterministically blocks sensitive words in Quality Gate", async () => {
    const { db } = await createTempDb();
    try {
      const service = new TeacherRulesService(db, { textSelection: vi.fn() });
      service.seedDefaultsOnce();
      const globalRules = service.getGlobalRules();
      const liu = db.listAccounts().find((a) => a.name === "刘老师")!;
      const snap = buildSnapshotFromAccount(liu);
      snap.forbiddenTopics = ["保过承诺"];
      snap.sensitiveWords = ["包就业", "稳上985"];
      const updatedLiu = service.saveTeacherRuleProfile(liu.id, snap, "manual", "添加红线词");

      const stageRules = buildStageTeacherRules(globalRules, updatedLiu, "刘老师");
      expect(stageRules.scan.recallKeywords).toContain("国家电网");
      expect(stageRules.review.forbiddenTopics).toContain("保过承诺");
      expect(stageRules.review.sensitiveWords).toContain("包就业");
      expect(stageRules.rank.rankingNote).toContain("绝不追求三角色均衡");
      expect(stageRules.edit.fillerWords).toContain("家长朋友们");
      expect(stageRules.edit.shortExamples.length).toBeGreaterThan(0);

      expect(matchHardSensitiveWords(stageRules.review.sensitiveWords, "这个专业毕业包就业")).toEqual(["包就业"]);

      // Quality Gate deterministic hard block on sensitive word
      const units = [
        { id: "S1", startMs: 0, endMs: 25_000, text: "这个专业学完之后包就业，绝对不愁找工作。" },
        { id: "S2", startMs: 25_000, endMs: 50_000, text: "国家电网法务岗校招只认法本法硕，名单里有明确院校要求。" },
        { id: "S3", startMs: 50_000, endMs: 75_000, text: "对外经贸法学的强项在红圈所和体制外，不在国网清单里。" },
      ];
      const modelCall = vi.fn(async (_prompt: string, input: any) => ({
        decisions: input.candidates.map((entry: any) => ({
          number: entry.number,
          promise: entry.name,
          watchReason: "具体校招门槛硬信息",
          valueType: "decision",
          primaryRole: "convert",
          topicAngle: "career_system",
          watchValue: true,
          standalone: true,
          complete: true,
          coreQuestion: entry.name,
          conclusion: "按就业方向选择院校",
          reason: "原文给出明确名单与对比",
          duplicateOf: null,
          evidence: [
            { id: entry.units[0].id, quote: entry.units[0].text.slice(0, 8) },
            { id: entry.units.at(-1).id, quote: entry.units.at(-1).text.slice(0, 8) },
          ],
        })),
      }));

      const screened = await screenTextCandidates(
        [
          { name: "违规敏感词候选", startId: "S1", endId: "S1", topicValue: "测试", completeness: "测试" },
          { name: "国网法务校招门槛", startId: "S2", endId: "S3", topicValue: "硬核就业门槛", completeness: "完整" },
        ],
        units,
        modelCall,
        undefined,
        undefined,
        undefined,
        [],
        { teacherId: updatedLiu.id, stageReviewRules: stageRules.review, minDurationMs: 0 },
      );

      expect(screened.candidates.map((c) => c.name)).toEqual(["国网法务校招门槛"]);
      expect(screened.decisions).toContainEqual(
        expect.objectContaining({
          name: "违规敏感词候选",
          approved: false,
          round: "红线拦截",
        }),
      );
      // Only the non-blocked candidate was sent to the model
      expect(modelCall).toHaveBeenCalledTimes(1);
      expect(modelCall.mock.calls[0][1].candidates).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("imports external proposals from pasted text, Feishu doc URL, and local .docx, merges diffs, and supports version rollback", async () => {
    const { dir, db } = await createTempDb();
    try {
      const docPath = path.join(dir, "review.docx");
      const doc = new Document({
        sections: [{ children: [new Paragraph("外部复盘发现：胡老师讲法学考公时，开头越直接完播越高。")] }],
      });
      fs.writeFileSync(docPath, await Packer.toBuffer(doc));
      const extracted = await readExternalProposalFile(docPath);
      expect(extracted.text).toContain("胡老师讲法学考公");

      const feishuMock = {
        readTextDocumentRawContent: vi.fn(async (url: string) => ({
          documentId: "doc_123",
          url,
          title: "12月第1周外部数据复盘",
          content: "胡老师复盘结论：新增召回词“涉外法治”；把第一条规则补充强调不要泛泛聊学校历史。",
        })),
      };

      const modelMock = {
        textSelection: vi.fn(async (_prompt: string, input: any) => {
          const firstRule = input.currentRules.selectionRules[0];
          return {
            changes: [
              {
                action: "update",
                target: "selection_rule",
                targetId: firstRule.id,
                beforeText: firstRule.text,
                afterText: `${firstRule.text}（外部复盘补充：不泛泛聊学校历史）`,
                reason: "12月第1周数据复盘显示纯讲学校历史完播率低",
              },
              {
                action: "add",
                target: "recall_keyword",
                afterText: "涉外法治",
                reason: "涉外法治相关切片涨粉率高",
              },
            ],
          };
        }),
      };

      const service = new TeacherRulesService(db, modelMock, feishuMock);
      service.seedDefaultsOnce();
      const hu = db.listAccounts().find((a) => a.name === "胡老师")!;

      const batch = await service.importExternalProposal({
        targetId: hu.id,
        rawText: "https://example.feishu.cn/docx/AbCdEf123456",
      });
      expect(feishuMock.readTextDocumentRawContent).toHaveBeenCalledTimes(1);
      expect(batch.sourceLabel).toContain("12月第1周外部数据复盘");
      expect(batch.changes).toHaveLength(2);

      // Apply proposal batch -> creates v2
      const upgraded = service.applyProposalBatch(hu.id, batch.id, batch.changes) as ReturnType<typeof db.getAccount>;
      expect(upgraded?.ruleConfig?.currentVersion).toBe(2);
      expect(upgraded?.ruleConfig?.recallKeywords).toContain("涉外法治");
      expect(upgraded?.ruleConfig?.selectionRules[0].text).toContain("不泛泛聊学校历史");
      expect(upgraded?.ruleConfig?.pendingProposals).toHaveLength(0);

      // Rollback to v1 -> creates v3 with v1 snapshot restored
      const rolledBack = service.rollbackTeacherRuleVersion(hu.id, 1);
      expect(rolledBack.ruleConfig?.currentVersion).toBe(3);
      expect(rolledBack.ruleConfig?.recallKeywords).not.toContain("涉外法治");
      expect(rolledBack.ruleConfig?.versions.at(-1)?.source).toBe("rollback");
    } finally {
      db.close();
    }
  });

  it("distills cross-teacher common issues into global rules, archives applied feedbacks to prevent double-feeding, and collects short examples from clips", async () => {
    const { db } = await createTempDb();
    try {
      const modelMock = {
        textSelection: vi.fn(async (_prompt: string, input: any) => {
          expect(input.scope).toBe("global");
          expect(input.teacherSummary.length).toBeGreaterThanOrEqual(2);
          return {
            changes: [
              {
                action: "add",
                target: "filler_word",
                afterText: "家人们听好了",
                reason: "胡老师与刘老师多场改稿均删掉了该直播间互动口癖",
              },
            ],
          };
        }),
      };
      const service = new TeacherRulesService(db, modelMock);
      service.seedDefaultsOnce();

      const jobs: TextJob[] = [
        {
          id: "j1",
          url: "https://tingwu.aliyun.com/doc/transcripts/hu-1",
          source: "tingwu",
          teacher: "胡老师",
          createdAt: "2026-12-05T00:00:00.000Z",
          status: "ready",
          message: "",
          clips: [
            {
              id: "c1",
              name: "法学太短",
              title: "法学太短",
              topicValue: "v",
              completeness: "c",
              units: [{ id: "S1", startMs: 0, endMs: 20_000, text: "家人们听好了，法学考公优势大。" }],
              titles: ["法学太短"],
              hooks: [],
              hook: null,
              repeatHook: false,
              body: [{ id: "S1", ranges: [[0, 15]] }],
              notes: [],
              topicFeedback: {
                verdict: "bad",
                reason: "太短了且保留了直播间互动口癖",
                teacher: "胡老师",
                updatedAt: "2026-12-05T01:00:00.000Z",
              },
            },
          ],
        },
        {
          id: "j2",
          url: "https://tingwu.aliyun.com/doc/transcripts/liu-1",
          source: "tingwu",
          teacher: "刘老师",
          createdAt: "2026-12-05T02:00:00.000Z",
          status: "ready",
          message: "",
          clips: [
            {
              id: "c2",
              name: "会计太短",
              title: "会计太短",
              topicValue: "v",
              completeness: "c",
              units: [{ id: "S1", startMs: 0, endMs: 20_000, text: "家人们听好了，会计和审计区别不大。" }],
              titles: ["会计太短"],
              hooks: [],
              hook: null,
              repeatHook: false,
              body: [{ id: "S1", ranges: [[0, 17]] }],
              notes: [],
              topicFeedback: {
                verdict: "bad",
                reason: "同样太短且有直播间互动词",
                teacher: "刘老师",
                updatedAt: "2026-12-05T03:00:00.000Z",
              },
            },
          ],
        },
      ];
      db.setSetting("text-selection-jobs-v1", jobs);

      const globalFeedbacks = service.listFeedbackEntries(GLOBAL_RULE_ACCOUNT_ID);
      expect(globalFeedbacks).toHaveLength(2);
      expect(globalFeedbacks.every((f) => !f.archived)).toBe(true);

      const batch = await service.distillFeedbackProposals(GLOBAL_RULE_ACCOUNT_ID);
      expect(batch.scope).toBe("global");
      expect(batch.feedbackKeys).toHaveLength(2);

      const appliedGlobal = service.applyProposalBatch(GLOBAL_RULE_ACCOUNT_ID, batch.id, batch.changes) as ReturnType<
        typeof service.getGlobalRules
      >;
      expect(appliedGlobal.fillerWords).toContain("家人们听好了");
      expect(appliedGlobal.ruleConfig.currentVersion).toBe(2);
      expect(appliedGlobal.ruleConfig.archivedFeedbackKeys).toHaveLength(2);

      // Once archived into formal rules, those feedbacks are excluded from raw selectionLearning to avoid double-feeding
      const excluded = new Set(appliedGlobal.ruleConfig.archivedFeedbackKeys);
      const learningAfterArchive = buildSelectionLearning(jobs, jobs[0], "法学", db.listAccounts(), undefined, [], excluded);
      expect(learningAfterArchive?.selectionFeedback).toBeUndefined();
      expect(buildTextLearning(jobs, jobs[0], "法学", [], db.listAccounts(), excluded).context).toBeUndefined();

      // Rollback global rules back to v1
      const rolledGlobal = service.rollbackGlobalRules(1);
      expect(rolledGlobal.ruleConfig.currentVersion).toBe(3);
      expect(rolledGlobal.fillerWords).not.toContain("家人们听好了");

      // Collect short examples from clips (auto-creates teacher if missing, caps enabled at 6)
      for (let i = 1; i <= MAX_ACTIVE_SHORT_EXAMPLES + 1; i++) {
        service.addShortExampleFromClip({
          teacherName: "陈老师",
          kind: i % 2 === 0 ? "negative" : "positive",
          title: `示例标题 ${i}`,
          excerpt: `示例正文摘要 ${i}`,
          note: `点评 ${i}`,
        });
      }
      const chen = db.listAccounts().find((a) => a.name === "陈老师")!;
      expect(chen.ruleConfig?.shortExamples).toHaveLength(MAX_ACTIVE_SHORT_EXAMPLES + 1);
      expect(chen.ruleConfig?.shortExamples.filter((ex) => ex.enabled)).toHaveLength(MAX_ACTIVE_SHORT_EXAMPLES);

      // Global default snapshot sanity
      expect(snapshotFromGlobalProfile(createDefaultGlobalRuleProfile()).selectionRules).toHaveLength(6);
    } finally {
      db.close();
    }
  });
});
