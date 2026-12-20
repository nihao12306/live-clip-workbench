import { describe, expect, it, vi } from "vitest";
import { resolveQuote } from "../src/main/text-workbench";
import {
  FormattedTextExporter,
  sanitizeFeishuLinkUrl,
} from "../src/main/text-feishu-format";
import type { TextClip, TextJob, TextUnit } from "../src/shared/text-selection";

describe("v0.2.1 AI 编稿容错与飞书导出抗失败加固", () => {
  it("resolveQuote 允许标点/空格微小差异并精准锚定回 100% 原始逐字区间", () => {
    const unit: TextUnit = {
      id: "S1",
      startMs: 0,
      endMs: 5000,
      text: "家长朋友们，学法学其实非常吃院校背景，而且一定要看五院四系。",
    };
    const units = new Map([[unit.id, unit]]);

    // Model omitted a comma and added a space — still resolves back to exact verbatim slice!
    const pick = resolveQuote(
      { id: "S1", keep: ["学法学其实非常吃院校背景 而且一定要看五院四系"] },
      units,
    );
    expect(pick.ranges).toHaveLength(1);
    const [start, end] = pick.ranges[0];
    expect(unit.text.slice(start, end)).toBe("学法学其实非常吃院校背景，而且一定要看五院四系");

    // Genuine fabrication still gets rejected!
    expect(() =>
      resolveQuote({ id: "S1", keep: ["这是模型编造出来的句子"] }, units),
    ).toThrow(/引用不是逐字原话/);
  });

  it("sanitizeFeishuLinkUrl 清洗听悟链接里的中文/空格后缀，保留千问路由片段", () => {
    expect(
      sanitizeFeishuLinkUrl("https://tingwu.aliyun.com/doc/transcripts/47z39varmz7p9edg?sl=1#《2026-12-01 18-50-09》"),
    ).toBe("https://tingwu.aliyun.com/doc/transcripts/47z39varmz7p9edg?sl=1");

    expect(
      sanitizeFeishuLinkUrl("https://tongyi.aliyun.com/efficiency/doc/transcripts/abc#/detail"),
    ).toBe("https://tongyi.aliyun.com/efficiency/doc/transcripts/abc#/detail");
  });

  it("飞书文档写入遇到 429 频控时自动重试成功，且修改首尾段数后再导出不再死锁", async () => {
    const store = new Map<string, unknown>();
    const db = {
      getSetting: <T>(k: string, fb: T) => (store.has(k) ? (store.get(k) as T) : fb),
      setSetting: (k: string, v: unknown) => {
        store.set(k, v);
      },
    };

    const blocks: Array<{ block_id: string; block_type: number; text?: any; heading1?: any; heading2?: any }> = [];
    let insertCalls = 0;
    const client = {
      createTextDocument: vi.fn(async () => "doc_test_1"),
      resolveTextDocument: vi.fn(async (url: string) => ({ documentId: "doc_test_1", url })),
      textDocumentChildren: vi.fn(async () => blocks as any),
      insertTextDocumentBlocks: vi.fn(async (_docId: string, children: any[], _token: string, index: number) => {
        insertCalls += 1;
        if (insertCalls === 1) {
          throw new Error("HTTP 429 rate limit exceeded");
        }
        const inserted = children.map((child, idx) => ({
          ...child,
          block_id: `blk_${insertCalls}_${idx}`,
        }));
        blocks.splice(index, 0, ...inserted);
        return inserted.map((b) => b.block_id);
      }),
      updateTextDocumentBlocks: vi.fn(async () => {}),
      textDocumentUrl: vi.fn(async () => "https://my.feishu.cn/docx/doc_test_1"),
    };

    const exporter = new FormattedTextExporter(db, client as any, () => new Date("2026-12-20T12:00:00+08:00"));
    const job: TextJob = {
      id: "job-1",
      url: "https://tingwu.aliyun.com/doc/transcripts/abc?sl=1#《2026-12-20》",
      source: "tingwu",
      teacher: "胡老师",
      createdAt: "2026-12-20T10:00:00.000Z",
      status: "ready",
      message: "",
      clips: [],
    };
    const clip: TextClip = {
      id: "clip-1",
      name: "测试切片",
      topicValue: "价值",
      completeness: "完整",
      title: "法学怎么选",
      hook: { id: "S1", ranges: [[0, 6]] },
      repeatHook: false,
      body: [{ id: "S2", ranges: [[0, 6]] }],
      units: [
        { id: "S1", startMs: 0, endMs: 2000, text: "先看院校层次。" },
        { id: "S2", startMs: 2000, endMs: 4000, text: "再看专业排名。" },
        { id: "S3", startMs: 4000, endMs: 6000, text: "最后看就业地域。" },
      ],
      titles: [],
      hooks: [],
      notes: [],
    };

    // 1st export: hits 429 on first attempt -> automatically retries and succeeds!
    const first = await exporter.export(job, clip, "https://my.feishu.cn/docx/doc_test_1", "胡老师");
    expect(first.documentId).toBe("doc_test_1");
    expect(insertCalls).toBe(2);

    // User expands clip range to include S3 (changes paragraph count!) -> re-export recovers cleanly instead of deadlocking!
    const expandedClip: TextClip = {
      ...clip,
      body: [
        { id: "S2", ranges: [[0, 6]] },
        { id: "S3", ranges: [[0, 7]] },
      ],
    };
    const second = await exporter.export(job, expandedClip, "https://my.feishu.cn/docx/doc_test_1", "胡老师");
    expect(second.documentId).toBe("doc_test_1");
    expect(second.cutNumber).toBe(2);
  });
});
