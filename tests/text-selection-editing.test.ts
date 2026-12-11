import { describe, expect, it } from "vitest";
import {
  allHookPicks,
  applyBodySelections,
  applyHookSelection,
  movedBodyIndices,
  originalMarks,
  readingOrder,
  selectedTimeRange,
  splitBodySelections,
  type TextClip,
  type TextJob,
  type TextUnit,
} from "../src/shared/text-selection";
import { validateTextEdit } from "../src/main/text-workbench";
import { formattedCut } from "../src/main/text-feishu-format";
import { buildTextDocumentBlocks } from "../src/main/text-feishu-export";

const units: TextUnit[] = [
  { id: "S1", startMs: 0, endMs: 4000, text: "各位家长好，今天讲法学选校的核心逻辑。" },
  { id: "S2", startMs: 4000, endMs: 8000, text: "第一要看院校层次，不要盲目追热门。" },
  { id: "S3", startMs: 8000, endMs: 12000, text: "第二要看地域和就业资源，这决定毕业去向。" },
];

function baseClip(): TextClip {
  return {
    id: "clip-1",
    name: "法学选校",
    title: "法学选校核心逻辑",
    topicValue: "高",
    completeness: "完整",
    units,
    titles: ["法学选校核心逻辑"],
    hooks: [],
    notes: [],
    hook: null,
    repeatHook: false,
    body: [{ id: "S2", ranges: [[0, units[1].text.length]] }],
  };
}

describe("cross-paragraph selection & multi-part hook editing", () => {
  it("highlights and un-highlights across multiple paragraphs in one operation", () => {
    const clip = baseClip();
    const added = applyBodySelections(
      clip,
      [
        { id: "S1", range: [6, units[0].text.length] },
        { id: "S2", range: [0, units[1].text.length] },
        { id: "S3", range: [0, 10] },
      ],
      true,
    );
    expect(added.body).toEqual([
      { id: "S1", ranges: [[6, units[0].text.length]] },
      { id: "S2", ranges: [[0, units[1].text.length]] },
      { id: "S3", ranges: [[0, 10]] },
    ]);

    const removed = applyBodySelections(
      { ...clip, body: added.body },
      [
        { id: "S1", range: [10, units[0].text.length] },
        { id: "S2", range: [0, units[1].text.length] },
        { id: "S3", range: [0, 5] },
      ],
      false,
    );
    expect(removed.body).toEqual([
      { id: "S1", ranges: [[6, 10]] },
      { id: "S3", ranges: [[5, 10]] },
    ]);
  });

  it("supports skipping words inside the same sentence for a multi-part hook (2–3 picks) and partial removal", () => {
    const clip = baseClip();
    // Pick 1: "今天讲法学选校" ([6, 13])
    const step1 = applyHookSelection(clip, [{ id: "S1", range: [6, 13] }], "replace", units);
    // Pick 2 (skip "的"): "核心逻辑。" ([14, 19])
    const step2 = applyHookSelection(step1, [{ id: "S1", range: [14, 19] }], "append", units);
    expect(step2.hook).toEqual({ id: "S1", ranges: [[6, 13], [14, 19]] });
    expect(step2.hookPicks).toBeUndefined();

    const updated: TextClip = { ...clip, ...step2 };
    expect(readingOrder(updated)[0].text).toBe("今天讲法学选校核心逻辑。");

    const greenParts = originalMarks(units[0], updated, new Set())
      .filter((m) => m.className.includes("text-green"))
      .map((m) => m.text);
    expect(greenParts).toEqual(["今天讲法学选校", "核心逻辑。"]);

    // Partial removal: remove only "法学" ([9, 11]) from the hook
    const step3 = applyHookSelection(step2, [{ id: "S1", range: [9, 11] }], "remove", units);
    expect(step3.hook).toEqual({ id: "S1", ranges: [[6, 9], [11, 13], [14, 19]] });

    // Empty selection clears entire hook
    const cleared = applyHookSelection(step3, [], "remove", units);
    expect(cleared.hook).toBeNull();
    expect(cleared.hookPicks).toBeUndefined();
  });

  it("supports cross-sentence hook appending and persists cleanly through validateTextEdit", () => {
    const clip = baseClip();
    const step1 = applyHookSelection(clip, [{ id: "S1", range: [6, 13] }], "replace", units);
    const step2 = applyHookSelection(step1, [{ id: "S2", range: [0, 8] }], "append", units);
    expect(allHookPicks(step2)).toHaveLength(2);

    const validated = validateTextEdit(
      {
        title: clip.title,
        hook: step2.hook,
        hookPicks: step2.hookPicks,
        repeatHook: false,
        body: clip.body,
      },
      units,
    );
    expect(validated.hookPicks).toHaveLength(2);
    // Because repeatHook is false, S2's [0, 8] is trimmed out of body automatically
    expect(validated.body).toEqual([{ id: "S2", ranges: [[8, units[1].text.length]] }]);

    const updated: TextClip = { ...clip, ...validated };
    expect(readingOrder(updated).slice(0, 2).map((p) => p.text)).toEqual([
      "今天讲法学选校",
      "第一要看院校层次",
    ]);
  });

  it("splits a few words inside a sentence into an independent segment, reorders it, and validates cleanly", () => {
    const clip = baseClip();
    // S2 = "第一要看院校层次，不要盲目追热门。"
    // Split out "不要盲目追热门" ([9, 16])
    const split = splitBodySelections(clip, [{ id: "S2", range: [9, 16] }]);
    expect(split.body).toEqual([
      { id: "S2", ranges: [[0, 9]] },
      { id: "S2", ranges: [[9, 16]] },
      { id: "S2", ranges: [[16, 17]] },
    ]);

    // Move "不要盲目追热门" before "第一要看院校层次，"
    const reorderedBody = [split.body[1], split.body[0], split.body[2]];
    const validated = validateTextEdit(
      {
        title: clip.title,
        hook: null,
        repeatHook: false,
        body: reorderedBody,
      },
      units,
    );
    expect(validated.body).toEqual(reorderedBody);

    const updated: TextClip = { ...clip, ...validated };
    expect(readingOrder(updated).map((p) => p.text)).toEqual([
      "不要盲目追热门",
      "第一要看院校层次，",
      "。",
    ]);

    // Only the moved slice ([9, 16]) should be marked yellow+underline; unmoved parts remain purple
    const moved = movedBodyIndices(updated);
    expect(moved.has(0)).toBe(true);
    expect(moved.has(1)).toBe(false);
    const marks = originalMarks(units[1], updated, moved);
    expect(marks.find((m) => m.text === "不要盲目追热门")?.className).toBe("text-yellow text-underline");
    expect(marks.find((m) => m.text === "第一要看院校层次，")?.className).toBe("text-purple");

    // Overlapping duplicate characters inside the same unit must still be rejected
    expect(() =>
      validateTextEdit(
        {
          title: clip.title,
          hook: null,
          repeatHook: false,
          body: [
            { id: "S2", ranges: [[0, 10]] },
            { id: "S2", ranges: [[8, 16]] },
          ],
        },
        units,
      ),
    ).toThrow("同一段正文不能重复保留相同文字");
  });

  it("shrinks active time range and trims leading/trailing unselected paragraphs on Feishu export", () => {
    const clip: TextClip = {
      ...baseClip(),
      notes: ["S1疑似口误"],
      body: [{ id: "S2", ranges: [[0, units[1].text.length]] }],
    };
    const range = selectedTimeRange(clip);
    expect(range).toEqual({ startMs: 4000, endMs: 8000, firstIndex: 1, lastIndex: 1 });

    const job: TextJob = {
      id: "job-1",
      url: "https://example.com/replay",
      name: "测试回放",
      createdAt: "2026-12-09T10:00:00.000Z",
      status: "ready",
      message: "完成",
      clips: [clip],
    };

    const blocks = formattedCut(job, clip, 1);
    const allText = blocks
      .map((b) =>
        b.block_type === 2
          ? b.text.elements.map((e) => e.text_run?.content ?? "").join("")
          : b.block_type === 4
            ? b.heading2.elements.map((e) => e.text_run?.content ?? "").join("")
            : "",
      )
      .join("\n");
    expect(allText).toContain("00:04-00:08");
    expect(allText).toContain("第一要看院校层次");
    // Unselected leading (S1) and trailing (S3) units should be trimmed from export
    expect(allText).not.toContain("各位家长好");
    expect(allText).not.toContain("毕业去向");

    const legacyBlocks = buildTextDocumentBlocks(job, clip, "胡老师");
    const legacyText = legacyBlocks
      .map((b) =>
        b.block_type === 2
          ? b.text.elements.map((e) => e.text_run?.content ?? "").join("")
          : b.block_type === 4
            ? b.heading2.elements.map((e) => e.text_run?.content ?? "").join("")
            : "",
      )
      .join("\n");
    expect(legacyText).toContain("原直播 00:04–00:08");
    expect(legacyText).not.toContain("转写备注");
    expect(legacyText).not.toContain("S1疑似口误");
    expect(legacyText).not.toContain("毕业去向");
  });
});
