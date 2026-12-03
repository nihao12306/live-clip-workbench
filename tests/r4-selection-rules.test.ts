import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCompactSampleGuidance, DeepSeekModelAdapter } from "../src/main/model-adapter";
import {
  computeConversionRatePerMille,
  detectAngleRotationReminder,
  HU_TEACHER_RULE_PACK,
  resolveTeacherId,
  resolveTeacherRulePack,
  scoreTeacherRecallBonus,
} from "../src/main/teacher-rule-packs";
import { screenTextCandidates } from "../src/main/text-quality-gate";
import { TextWorkbench } from "../src/main/text-workbench";
import { identifyTextSource } from "../src/main/text-sources";
import { publishTextFinal } from "../src/main/text-final-delivery";
import {
  parseFocusRangesInput,
  TEXT_PROMPT_VERSION,
  TEXT_RULE_VERSION,
  type TextClip,
  type TextJob,
} from "../src/shared/text-selection";
import { assessSelectionPrinciples, HU_TEACHER_SELECTION_PRINCIPLES } from "../src/main/selection-principles";
import { TaskProcessor } from "../src/main/task-processor";
import type { AccountProfile, ClipTask, TranscriptSegment } from "../src/shared/types";

afterEach(() => vi.unstubAllGlobals());

describe("R4 Stage C: three-layer selection, Hu teacher pack, relaxed gates, compact samples", () => {
  it("resolves Hu teacher rule pack with non-blocking recall bonus independent of Guangdong STEM", () => {
    const pack = resolveTeacherRulePack("胡老师");
    expect(pack?.packId).toBe("hu-national-liberal-arts");
    expect(pack?.recallKeywords).toContain("五院四系");
    expect(pack?.recallKeywords).toContain("两财一贸");
    expect(scoreTeacherRecallBonus(pack, "全国文科生法学五院四系和两财一贸怎么选")).toBeGreaterThan(0);

    const huAssessment = assessSelectionPrinciples(
      { name: "胡老师", selectionPrinciples: HU_TEACHER_SELECTION_PRINCIPLES },
      "文科生去考公选调，法学和汉语言怎么看",
      "不看理工排名，直接看岗位匹配",
      "文科生准备体制内考公选调，法学和汉语言在招录岗位上的差别很明显。",
    );
    expect(huAssessment.accepted).toBe(true);
    expect(huAssessment.recallBonus).toBeGreaterThan(0);
  });

  it("enforces >=15s anti-fragment floor on real replays while keeping 35s reach clips", async () => {
    // 10 cues * 20s = 200s spoken audio (>=120s real replay)
    const realUnits = Array.from({ length: 10 }, (_, i) => ({
      id: `S${i + 1}`,
      startMs: i * 20_000,
      endMs: i === 0 ? 10_000 : (i + 1) * 20_000, // S1 is 10s fragment; S2+S3 is 40s reach clip
      text: `第${i + 1}段真实口播，讲清核心判断和依据。`,
    }));
    const call = vi.fn(async (_prompt: string, input: any) => ({
      decisions: input.candidates.map((entry: any) => ({
        number: entry.number,
        promise: entry.name,
        watchReason: "反常识短强观点直接点题",
        valueType: "insight",
        primaryRole: "reach",
        topicAngle: "school_title",
        watchValue: true,
        standalone: true,
        complete: true,
        coreQuestion: entry.name,
        conclusion: "有原片支撑的明确判断",
        reason: "短强观点在原话中可独立成立",
        duplicateOf: null,
        evidence: [
          { id: entry.units[0].id, quote: "核心判断" },
          { id: entry.units.at(-1).id, quote: "依据" },
        ],
      })),
    }));
    const result = await screenTextCandidates(
      [
        { name: "10秒残片", startId: "S1", endId: "S1", topicValue: "残片", completeness: "过短" },
        { name: "40秒曝光拉新强观点", startId: "S2", endId: "S3", topicValue: "短强观点", completeness: "独立完整" },
      ],
      realUnits,
      call,
      undefined,
      undefined,
      undefined,
      [],
      { teacherId: resolveTeacherId("胡老师"), teacherRulePack: HU_TEACHER_RULE_PACK },
    );
    expect(result.candidates.map((c) => c.name)).toEqual(["40秒曝光拉新强观点"]);
    expect(result.candidates[0].primaryRole).toBe("reach");
    expect(result.decisions).toContainEqual(
      expect.objectContaining({ name: "10秒残片", approved: false, round: "物理底线" }),
    );
  });

  it("parses focusRanges, passes soft priority guidance without excluding outside clips, and triggers 14-day angle reminder", async () => {
    expect(parseFocusRangesInput("12:00-25:00、40:00-55:00")).toEqual([
      { startMs: 720_000, endMs: 1_500_000 },
      { startMs: 2_400_000, endMs: 3_300_000 },
    ]);
    expect(parseFocusRangesInput("")).toBeUndefined();
    expect(() => parseFocusRangesInput("12:00")).toThrow("重点时间格式无效");

    const state = new Map<string, unknown>();
    const db = {
      getSetting: <T>(key: string, fallback: T) => (structuredClone(state.get(key)) as T | undefined) ?? fallback,
      setSetting: (key: string, value: unknown) => { state.set(key, structuredClone(value)); },
      listAccounts: () => [],
    };
    const parts = [
      { startMs: 0, endMs: 20_000, text: "财经会计专业在体制内和企业的就业差别很大，不能只看学校名气。" },
      { startMs: 20_000, endMs: 40_000, text: "对外经贸和两财一贸的校招口径在具体岗位上优势很清晰。" },
      { startMs: 800_000, endMs: 820_000, text: "法学五院四系里，华东政法和普通211在律所校招上完全不同。" },
      { startMs: 820_000, endMs: 840_000, text: "如果是冲着红圈所和长三角就业，华东政法往往比泛211更有优势。" },
    ];
    const source = { identify: identifyTextSource, readTranscript: vi.fn(async () => ({ parts, cues: true })) };
    const model = {
      textSelection: vi.fn(async (prompt: string, input: any) => {
        if (prompt.startsWith("你是直播短视频选题编辑")) {
          return {
            candidates: [
              {
                name: "华东政法vs普通211律所校招怎么选",
                startId: "S3",
                endId: "S4",
                primaryRole: "convert",
                topicAngle: "career_system",
                topicValue: "身份落差PK+就业实证",
                completeness: "有条件有依据",
              },
              {
                name: "财经会计体制内和企业就业怎么看",
                startId: "S1",
                endId: "S2",
                primaryRole: "reach",
                topicAngle: "career_system",
                topicValue: "财经拉粉核心判断",
                completeness: "独立清晰",
              },
            ],
          };
        }
        if (prompt.startsWith("你是直播短视频选题主编")) {
          return {
            decisions: input.candidates.map((entry: any) => ({
              number: entry.number,
              promise: entry.name,
              watchReason: "受众高关注真实对比",
              valueType: "decision",
              primaryRole: entry.primaryRole ?? "convert",
              topicAngle: "career_system",
              watchValue: true,
              standalone: true,
              complete: true,
              coreQuestion: entry.name,
              conclusion: "按就业目标分条件选择",
              reason: "原文给出明确判断和对比依据",
              duplicateOf: null,
              evidence: [
                { id: entry.units[0].id, quote: entry.units[0].text.slice(0, 8) },
                { id: entry.units.at(-1).id, quote: entry.units.at(-1).text.slice(0, 8) },
              ],
            })),
          };
        }
        if (prompt.startsWith("你负责最终文字选稿")) {
          return { selected: input.candidates.map((c: any) => c.number) };
        }
        return {
          titles: [{ text: input.candidate.name }],
          hooks: [{ id: input.units[0].id }],
          selectedHook: 0,
          body: [{ id: input.units.at(-1).id }],
        };
      }),
    };

    const app = new TextWorkbench(db, source, model);
    const [firstJob] = app.start([{
      url: "https://tingwu.aliyun.com/doc/transcripts/hu-r4-day1",
      teacher: "胡老师",
      focusRanges: [{ startMs: 720_000, endMs: 900_000 }],
    }]);
    await vi.waitFor(() => expect(app.list().find((j) => j.id === firstJob.id)?.status).toBe("ready"));
    const readyFirst = app.list().find((j) => j.id === firstJob.id)!;
    // Both inside focusRanges (S3-S4) and outside focusRanges (S1-S2) are preserved!
    expect(readyFirst.clips).toHaveLength(2);
    const lawClip = readyFirst.clips.find((c) => c.name.includes("华东政法"))!;
    const finClip = readyFirst.clips.find((c) => c.name.includes("财经"))!;
    expect(lawClip).toMatchObject({
      primaryRole: "convert",
      topicAngle: "career_system",
      teacherId: "teacher_hu",
      ruleVersion: TEXT_RULE_VERSION,
      promptVersion: TEXT_PROMPT_VERSION,
    });
    expect(finClip).toMatchObject({
      primaryRole: "reach",
      topicAngle: "career_system",
      teacherId: "teacher_hu",
    });
    expect(readyFirst.qualityAudit).toMatchObject({
      ruleVersion: TEXT_RULE_VERSION,
      promptVersion: TEXT_PROMPT_VERSION,
      teacherId: "teacher_hu",
    });

    const reminder = detectAngleRotationReminder(
      [readyFirst as TextJob],
      { id: "next-job", teacher: "胡老师", createdAt: new Date(Date.now() + 3 * 86_400_000).toISOString() },
      "法学专业考公就业新变化",
      "career_system",
    );
    expect(reminder).toContain("角度轮换提醒");
    expect(reminder).toContain("法学");
  });

  it("includes version and role metadata in Feishu v3 final delivery event payload", async () => {
    const store = new Map<string, unknown>();
    const db = {
      getSetting: <T>(k: string, fallback: T) => (structuredClone(store.get(k)) as T | undefined) ?? fallback,
      setSetting: (k: string, v: unknown) => { store.set(k, structuredClone(v)); },
    };
    const blocks: Array<{ block_id: string }> = [];
    const client = {
      textDocumentChildren: vi.fn(async () => blocks as any),
      insertTextDocumentBlocks: vi.fn(async (_doc: string, batch: unknown[]) => {
        const ids = batch.map((_, idx) => `blk_${blocks.length + idx + 1}`);
        ids.forEach((id) => blocks.push({ block_id: id }));
        return ids;
      }),
      updateTextDocumentBlocks: vi.fn(async () => {}),
    };
    const clip: TextClip = {
      id: "clip-r4-1",
      name: "华东政法vs211怎么选",
      topicValue: "身份落差PK",
      completeness: "完整",
      title: "华东政法vs普通211：冲律所这样选",
      hook: { id: "S1", ranges: [[0, 12]] },
      repeatHook: false,
      body: [{ id: "S2", ranges: [[0, 14]] }],
      units: [
        { id: "S1", startMs: 0, endMs: 15_000, text: "华东政法在长三角律所非常强势。" },
        { id: "S2", startMs: 15_000, endMs: 35_000, text: "同分普通211如果去不了法学强校，就业落差明显。" },
      ],
      titles: ["华东政法vs普通211：冲律所这样选"],
      hooks: [{ id: "S1", ranges: [[0, 12]] }],
      notes: [],
      primaryRole: "convert",
      teacherId: "teacher_hu",
      ruleVersion: TEXT_RULE_VERSION,
      promptVersion: TEXT_PROMPT_VERSION,
      confirmedFinal: {
        revision: 1,
        teacher: "胡老师",
        confirmedAt: "2026-12-03T10:00:00.000Z",
        note: "沙盒首条定稿",
        status: "confirmed",
        edit: {
          title: "华东政法vs普通211：冲律所这样选",
          hook: { id: "S1", ranges: [[0, 12]] },
          repeatHook: false,
          body: [{ id: "S2", ranges: [[0, 14]] }],
        },
      },
    };
    const event = await publishTextFinal(db, client, clip, "胡老师", "doc_hu_1", "https://my.feishu.cn/docx/doc_hu_1");
    expect(event).toMatchObject({
      teacher_id: "teacher_hu",
      teacher_name: "胡老师",
      rule_version: TEXT_RULE_VERSION,
      prompt_version: TEXT_PROMPT_VERSION,
      primary_role: "convert",
      final_revision: "v1",
    });
  });

  it("relaxes video hard gates to physical floor and boosts ranking by density/recall", () => {
    const processor = new TaskProcessor({} as never, {} as never, {} as never, {} as never);
    const account: AccountProfile = {
      id: "acc-hu",
      name: "胡老师",
      vertical: "教育",
      audience: "全国文科家长",
      persona: "",
      stance: "",
      forbiddenTopics: ["保过"],
      sensitiveWords: ["包录取"],
      preferenceSummary: "",
      samplePaths: [],
      selectionPrinciples: HU_TEACHER_SELECTION_PRINCIPLES,
      subtitleTemplate: { fontFamily: "PingFang SC", fontSize: 54, primaryColor: "#FFFFFF", highlightColor: "#FFD400", outlineColor: "#000000", bottomMargin: 120 },
      cropPreset: { topPercent: 0, rightPercent: 0, bottomPercent: 0, leftPercent: 0 },
      coverTemplate: "bold",
      minClipSeconds: 15,
      maxClipSeconds: 180,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    };
    const task = { id: "t1", sourceVideoPath: "/tmp/v.mp4" } as ClipTask;
    const transcript: TranscriptSegment[] = [
      { id: "seg-short", start: 0, end: 28, text: "华东政法在长三角律所认可度极高，这是很多外省家长容易忽略的事实。", confidence: "source" },
      { id: "seg-frag", start: 40, end: 50, text: "这个片段只有十秒，未达到最低物理时长底线。", confidence: "source" },
      { id: "seg-ban", start: 60, end: 90, text: "报这个班一定包录取，家长可以完全放心不用犹豫。", confidence: "source" },
    ];
    const built = processor.toCandidates(
      task,
      transcript,
      [
        { topicId: "reach1", title: "华东政法在长三角律所认可度被低估", hookText: "外省家长容易忽略华政在律所的含金量", segmentIds: ["seg-short"], riskFlags: [], internalScore: 80, principleScore: 10 },
        { topicId: "frag", title: "十秒残片测试", hookText: "十秒残片", segmentIds: ["seg-frag"], riskFlags: [], internalScore: 95 },
        { topicId: "ban", title: "敏感词测试话题", hookText: "包录取保证", segmentIds: ["seg-ban"], riskFlags: [], internalScore: 99 },
      ],
      account,
    );
    // Short sharp opinion (<90 chars, missing 5 keyword regexes, principleScore 10 < 24) passes!
    // <15s fragment and sensitive word are still hard-blocked!
    expect(built).toHaveLength(1);
    expect(built[0].title).toBe("华东政法在长三角律所认可度被低估");
  });

  it("drops 16,000-char raw sample transcripts from analysis windows in favor of compact profile + 2-3 short examples", async () => {
    const hugeSample = "历史长样片逐字稿段落。".repeat(1_400); // > 15,000 chars
    const guidance = buildCompactSampleGuidance(
      { name: "胡老师", selectionPrinciples: HU_TEACHER_SELECTION_PRINCIPLES, sampleTranscript: hugeSample },
      [
        { decision: "approved", title: "华政vs211怎么选", hook: "冲律所别只看211头衔" },
        { decision: "rejected", title: "泛泛介绍学校", reason: "只有校名没有选择依据" },
      ],
    );
    expect(guidance.styleProfile?.summary.length).toBeLessThanOrEqual(240);
    expect(guidance.curatedExamples.length).toBeGreaterThanOrEqual(2);
    expect(guidance.curatedExamples.length).toBeLessThanOrEqual(3);

    const requestBodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        requestBodies.push(String(init?.body));
        return new Response(JSON.stringify({ id: "req-1", model: "deepseek-v4-flash", choices: [{ message: { content: '{"candidates":[]}' } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    const adapter = new DeepSeekModelAdapter(async () => ({ apiKey: "test-key", baseUrl: "https://api.deepseek.com", model: "deepseek-v4-flash" }));
    await adapter.analyze(
      {
        account: {
          id: "acc-hu",
          name: "胡老师",
          vertical: "教育",
          audience: "全国文科生",
          persona: "",
          stance: "",
          forbiddenTopics: [],
          sensitiveWords: [],
          preferenceSummary: "",
          samplePaths: [],
          sampleTranscript: hugeSample,
          selectionPrinciples: HU_TEACHER_SELECTION_PRINCIPLES,
          subtitleTemplate: { fontFamily: "PingFang SC", fontSize: 54, primaryColor: "#FFFFFF", highlightColor: "#FFD400", outlineColor: "#000000", bottomMargin: 120 },
          cropPreset: { topPercent: 0, rightPercent: 0, bottomPercent: 0, leftPercent: 0 },
          coverTemplate: "bold",
          minClipSeconds: 15,
          maxClipSeconds: 180,
          createdAt: "2026-12-01T00:00:00Z",
          updatedAt: "2026-12-01T00:00:00Z",
        },
        task: {} as never,
        transcript: [{ id: "u1", start: 0, end: 30, text: "法学和财经在文科报考里是两条核心赛道。", confidence: "source" }],
      },
      [],
    );
    expect(requestBodies).toHaveLength(1);
    expect(requestBodies[0]).not.toContain('"sampleTranscript"');
    expect(requestBodies[0].length).toBeLessThan(8_000);
    expect(computeConversionRatePerMille(91, 47_990)).toBe(1.9);
  });
});
