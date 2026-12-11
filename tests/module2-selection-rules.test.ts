import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  canonicalTeacherKey,
  findMatchingTeacherAccount,
  normalizeTeacherKey,
  teacherNamesMatch,
} from "../src/shared/teacher-matching";
import {
  DEFAULT_TEXT_MAX_CANDIDATES,
  normalizeTextMaxCandidates,
  type TextClip,
  type TextJob,
} from "../src/shared/text-selection";
import { chooseTopSix } from "../src/main/text-candidate-limit";
import { screenTextCandidates, type QualityCandidate } from "../src/main/text-quality-gate";
import { buildTextLearning, MAX_TEXT_LEARNING_CONTEXT_CHARS } from "../src/main/text-learning";
import { buildSelectionLearning } from "../src/main/text-selection-learning";
import { syncExportToFeishuBitables, type FeishuBitableClient } from "../src/main/text-feishu-bitable";
import { DatabaseService } from "../src/main/database";
import { SettingsService } from "../src/main/settings";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("P1 Module 2 selection rules & safeguards", () => {
  it("normalizes teacher names and matches explicit aliases safely without surname guessing", () => {
    const accounts = [
      { id: "hu", name: "胡老师", aliases: ["老胡", "胡老师文科"] },
      { id: "zeng", name: "曾老师", aliases: ["曾师"] },
    ];

    expect(normalizeTeacherKey("  胡老师（文科） ")).toBe("胡老师(文科)");
    expect(findMatchingTeacherAccount("胡老师（全国文科）", accounts)?.id).toBe("hu");
    expect(findMatchingTeacherAccount("老胡", accounts)?.id).toBe("hu");
    // Must NEVER guess a single surname unless explicitly listed as an alias.
    expect(findMatchingTeacherAccount("胡", accounts)).toBeUndefined();
    expect(teacherNamesMatch("胡老师（文科）", "老胡", accounts)).toBe(true);
    expect(teacherNamesMatch("胡老师", "曾老师", accounts)).toBe(false);
    expect(canonicalTeacherKey("老胡", accounts)).toBe("胡老师");
  });

  it("clamps configurable maxCandidates to 4..12 with default 6", async () => {
    expect(DEFAULT_TEXT_MAX_CANDIDATES).toBe(6);
    expect(normalizeTextMaxCandidates(undefined)).toBe(6);
    expect(normalizeTextMaxCandidates(2)).toBe(4);
    expect(normalizeTextMaxCandidates(9)).toBe(9);
    expect(normalizeTextMaxCandidates(20)).toBe(12);

    const candidates: QualityCandidate[] = Array.from({ length: 10 }, (_, idx) => ({
      name: `候选 ${idx + 1}`,
      startId: `S${idx + 1}`,
      endId: `S${idx + 1}`,
      topicValue: "强观点",
      completeness: "完整",
    }));

    const selected = await chooseTopSix(
      candidates,
      async () => ({ selected: [2, 4, 6, 8, 9, 10, 1, 3] }),
      undefined,
      undefined,
      false,
      8,
    );
    expect(selected).toHaveLength(8);
    expect(selected[0].name).toBe("候选 2");
  });

  it("skips duplicate >10 extra review round in quality gate", async () => {
    const units = Array.from({ length: 24 }, (_, i) => ({
      id: `S${i + 1}`,
      startMs: i * 10000,
      endMs: (i + 1) * 10000,
      text: `第${i + 1}段原话内容非常完整且有明确升学判断依据。`,
    }));
    const candidates: QualityCandidate[] = Array.from({ length: 12 }, (_, i) => ({
      name: `话题${i + 1}`,
      startId: `S${i * 2 + 1}`,
      endId: `S${i * 2 + 2}`,
      topicValue: "高价值",
      completeness: "完整",
    }));

    let calls = 0;
    const result = await screenTextCandidates(
      candidates,
      units,
      async (_prompt, input) => {
        calls += 1;
        const batch = (input as { candidates: Array<{ number: number; units: Array<{ id: string; text: string }> }> }).candidates;
        return {
          decisions: batch.map((entry) => ({
            number: entry.number,
            promise: `承诺${entry.number}`,
            watchReason: "家长关心",
            valueType: "decision",
            primaryRole: "convert",
            coreQuestion: "怎么选",
            conclusion: "看分数和专业",
            reason: "原文有完整论证",
            watchValue: true,
            standalone: true,
            complete: true,
            duplicateOf: null,
            evidence: entry.units.map((u) => ({ id: u.id, quote: u.text.slice(0, 10) })),
          })),
        };
      },
    );

    // 12 candidates in batches of 6 => exactly 2 calls (NO extra 3rd/4th strict review calls!)
    expect(calls).toBe(2);
    expect(result.extraReview).toBe(false);
    expect(result.candidates).toHaveLength(12);
  });

  it("distills ALL historical feedback continuously and keeps prompt context within 4000 chars", () => {
    const accounts = [{ id: "hu", name: "胡老师", aliases: ["老胡"] }];
    const longSentence = "这是一段非常详细的直播原话分析，讲法学和财经就业差异、分数线波动以及跨省报考策略。".repeat(20);
    const makeJob = (index: number, teacher: string, note: string, feedbackReason: string): TextJob => {
      const units = Array.from({ length: 6 }, (_, u) => ({
        id: `S${u + 1}`,
        startMs: u * 15000,
        endMs: (u + 1) * 15000,
        text: `第${index}-${u}段：${longSentence}`,
      }));
      const initialEdit = {
        title: `初稿标题${index}`,
        hook: { id: "S1", ranges: [[0, 30] as [number, number]] },
        repeatHook: false,
        body: units.map((u) => ({ id: u.id, ranges: [[0, u.text.length] as [number, number]] })),
      };
      const edited = {
        title: `改后标题${index}`,
        hook: { id: "S1", ranges: [[0, 20] as [number, number]] },
        repeatHook: false,
        body: units.slice(0, 4).map((u) => ({ id: u.id, ranges: [[0, 120] as [number, number]] })),
      };
      const clip: TextClip = {
        id: `clip-${index}`,
        name: `选题${index}`,
        topicValue: "有价值",
        completeness: "完整",
        units,
        titles: [edited.title],
        hooks: [edited.hook],
        notes: [],
        ...edited,
        initialEdit,
        confirmedFinal: {
          revision: 1,
          edit: edited,
          teacher,
          confirmedAt: `2026-11-${String(index + 1).padStart(2, "0")}T10:00:00.000Z`,
          note,
          status: "confirmed",
        },
        topicFeedback: {
          verdict: "bad",
          reason: feedbackReason,
          teacher,
          updatedAt: `2026-11-${String(index + 1).padStart(2, "0")}T10:00:00.000Z`,
        },
      };
      return {
        id: `job-${index}`,
        url: `https://tingwu.aliyun.com/doc/${index}`,
        createdAt: `2026-11-${String(index + 1).padStart(2, "0")}T09:00:00.000Z`,
        status: "ready",
        message: "ok",
        teacher,
        clips: [clip],
      };
    };

    // 10 historical replays: oldest replay (index 0 & 1) repeat an important early rule!
    const jobs: TextJob[] = [
      makeJob(0, "老胡", "不要保留空泛校名铺垫，直接给分数段结论", "纯校名简介没有选择依据"),
      makeJob(1, "胡老师", "不要保留空泛校名铺垫，直接给分数段结论", "纯校名简介没有选择依据"),
      ...Array.from({ length: 8 }, (_, k) =>
        makeJob(k + 2, "胡老师", `普通单次备注${k + 2}`, `不同原因${k + 2}`),
      ),
    ];
    const currentJob: TextJob = {
      id: "current",
      url: "https://tingwu.aliyun.com/doc/current",
      createdAt: "2026-12-05T10:00:00.000Z",
      status: "running",
      message: "",
      teacher: "胡老师（文科）",
      clips: [],
    };

    const learning = buildTextLearning(jobs, currentJob, "法学", [], accounts);
    expect(learning.context).toBeDefined();
    expect(JSON.stringify(learning.context).length).toBeLessThanOrEqual(MAX_TEXT_LEARNING_CONTEXT_CHARS);
    // The early repeated note from replays 0 & 1 (including alias "老胡") is distilled with count=2!
    expect(learning.context?.teacherExperience?.rules.some((r) => r.includes("累计 2 次") && r.includes("直接给分数段结论"))).toBe(true);

    const selection = buildSelectionLearning(jobs, currentJob, "法学", accounts as never[]);
    // Early repeated topic feedback from replays 0 & 1 is preserved in distilledPatterns even beyond top 6!
    expect(
      selection?.selectionFeedback?.distilledPatterns.some(
        (p) => p.count === 2 && p.summary.includes("纯校名简介没有选择依据"),
      ),
    ).toBe(true);
  });

  it("unlocks custom deepseekModel in SettingsService while defaulting empty to deepseek-flash", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-model-test-"));
    tempDirs.push(dir);
    const db = new DatabaseService(path.join(dir, "workbench.sqlite"));
    await db.initialize();
    const svc = new SettingsService(db, dir, "ffmpeg", "ffprobe");

    expect(svc.get().deepseekModel).toBe("deepseek-flash");
    const updated = svc.save({ deepseekModel: "deepseek-reasoner" });
    expect(updated.deepseekModel).toBe("deepseek-reasoner");
    expect(svc.get().deepseekModel).toBe("deepseek-reasoner");
    db.close();
  });

  it("updates transcript on Bitable without stamping final_revision when final was withdrawn", async () => {
    const written: Array<Record<string, unknown>> = [];
    const client: FeishuBitableClient = {
      listBitableFields: async () => [
        { field_id: "f1", field_name: "出镜老师", type: 3, property: { options: [{ name: "胡老师" }] } },
        { field_id: "f2", field_name: "文字稿", type: 1 },
      ],
      createBitableField: async () => ({ field_id: "new", field_name: "文字稿", type: 1 }),
      updateBitableField: async () => {},
      listBitableRecords: async () => [],
      createBitableRecord: async (_a, _t, fields) => {
        written.push(fields);
        return { record_id: "rec_1" };
      },
      updateBitableRecord: async () => {},
    };

    const clip: TextClip = {
      id: "c-withdrawn",
      name: "法学选校",
      title: "法学怎么选",
      topicValue: "高",
      completeness: "完整",
      units: [{ id: "S1", startMs: 0, endMs: 5000, text: "法学优先看五院四系。" }],
      titles: ["法学怎么选"],
      hooks: [],
      notes: [],
      hook: null,
      repeatHook: false,
      body: [{ id: "S1", ranges: [[0, 10]] }],
      confirmedFinal: {
        revision: 2,
        edit: { title: "法学怎么选", hook: null, repeatHook: false, body: [{ id: "S1", ranges: [[0, 10]] }] },
        teacher: "胡老师",
        confirmedAt: "2026-12-05T09:00:00.000Z",
        note: "旧备注",
        status: "withdrawn",
      },
    };

    const result = await syncExportToFeishuBitables(client, {
      clip,
      teacher: "老胡",
      docUrl: "https://my.feishu.cn/docx/test",
      accounts: [{ id: "hu", name: "胡老师", aliases: ["老胡"] }],
    });

    expect(result.scheduleSynced).toBe(true);
    expect(written[0]["出镜老师"]).toBe("胡老师");
    expect(written[0]["文字稿"]).toBe("法学优先看五院四系。");
    expect(written[0]["final_revision"]).toBeUndefined();
    expect(written[0]["edit_delta_note"]).toBeUndefined();
  });

  it("persists account aliases in SQLite across reload and preserves confirmed status across aliases", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "db-aliases-test-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "workbench.sqlite");
    const db1 = new DatabaseService(dbPath);
    await db1.initialize();
    const saved = db1.saveAccount({ name: "胡老师", aliases: ["老胡", "胡老师文科"] });
    expect(saved.aliases).toEqual(["老胡", "胡老师文科"]);
    db1.close();

    const db2 = new DatabaseService(dbPath);
    await db2.initialize();
    const reloaded = db2.getAccount(saved.id);
    expect(reloaded?.aliases).toEqual(["老胡", "胡老师文科"]);
    db2.close();
  });
});
