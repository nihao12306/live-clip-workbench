import { describe, expect, it } from "vitest";
import { applyReviewAiActions } from "../src/main/review-ai-agent";
import { parseNaturalLanguageMosaicAnnotations } from "../src/main/review-rerender";
import { extractReplayEntriesFromRecords } from "../src/main/feishu-replay-watcher";
import { defaultTopTitleSpec } from "../src/main/auto-production-liveclip";
import { buildJianyingBeautyOnlyPrompt } from "../src/main/jianying-mcp-client";
import {
  buildCustomLayersDocumentHtml,
  hydrateCrestsInHtml,
  resolveCustomLayerState,
  sanitizeCustomLayerCss,
  sanitizeCustomLayerHtml,
} from "../src/shared/custom-visual-layer";
import { hasActiveFaceBeauty } from "../src/shared/face-beauty-engine";
import { isVideoPipActive } from "../src/renderer/liveclip-preview-renderer";
import type { ReviewEditableProject } from "../src/shared/jianying-review";

function sampleProject(): ReviewEditableProject {
  return {
    version: 2,
    duration: 30,
    fps: "30/1",
    blackBandMode: true,
    fontFamily: "puhuiti",
    title: [],
    topTitle: {
      main: "法学本科排序",
      sub: "法大上交怎么选",
      x: 540,
      yMain: 198,
      ySub: 306,
      sizeMain: 82,
      sizeSub: 68,
      visible: true,
    },
    sidebar: {
      startCueId: 1,
      items: [
        { code: "1", name: "人大" },
        { code: "2", name: "法大" },
      ],
    },
    mosaicBoxes: [],
    beautyParams: null,
    fonts: {},
    logos: {},
    assetSources: [],
    revision: 1,
    cues: [
      {
        id: 1,
        start: 0,
        stop: 3,
        end: 3,
        raw: "本科阶段人大没问题",
        upper: "",
        caption: "本科阶段人大没问题",
        style: "plain",
        motion: "still",
        x: 540,
        y: 1475,
        size: 62,
        ux: 540,
        uy: 1285,
        us: 68,
        highlight: "",
        delay: 0,
        zoom: 1,
      },
      {
        id: 2,
        start: 3,
        stop: 7,
        end: 7,
        raw: "法大绝对高高在上",
        upper: "",
        caption: "法大绝对高高在上",
        style: "plain",
        motion: "still",
        x: 540,
        y: 1475,
        size: 62,
        ux: 540,
        uy: 1285,
        us: 68,
        highlight: "",
        delay: 0,
        zoom: 1,
      },
    ],
  };
}

describe("Review AI Agent & v0.3.2 upgrades", () => {
  it("applies sidebar, selectedBox mosaic, beauty, cue patches, and cuts deterministically without mutating input", () => {
    const orig = sampleProject();
    const res = applyReviewAiActions({
      project: orig,
      cutSegments: [],
      beautyParams: null,
      selectedBox: { mode: "rect", x: 0.7, y: 0.28, w: 0.26, h: 0.38 },
      actions: [
        {
          type: "set_sidebar",
          startCueId: 1,
          items: [
            { code: "1", name: "人大" },
            { code: "2", name: "法大" },
            { code: "3", name: "华政" },
          ],
        },
        {
          type: "patch_cues",
          patches: [
            { id: 2, upper: "华政^稳健优选", style: "plain", railActive: [1], railBadges: { "1": "T1" } },
          ],
        },
        {
          type: "add_mosaic",
          useSelectedBox: true,
          strength: "fine",
          mode: "mosaic",
          wholeVideo: true,
          label: "右侧贴片细码",
        },
        {
          type: "set_beauty",
          smooth: 52,
          whiten: 36,
        },
        {
          type: "add_cut_segments",
          cueIds: [1],
        },
      ],
    });

    expect(res.appliedCount).toBe(5);
    // Original object untouched
    expect(orig.sidebar?.items).toHaveLength(2);
    expect(orig.mosaicBoxes).toHaveLength(0);
    // Sidebar updated
    expect(res.project.sidebar?.items.map((i) => i.name)).toEqual(["人大", "法大", "华政"]);
    // Plain style strips raw caret
    expect(res.project.cues[1]!.upper).toBe("华政 · 稳健优选");
    expect(res.project.cues[1]!.railBadges?.["1"]).toBe("T1");
    // Persisted whole-video mosaic from drawn box
    expect(res.project.mosaicBoxes).toHaveLength(1);
    expect(res.project.mosaicBoxes![0]!.x).toBeCloseTo(0.7, 3);
    expect(res.project.mosaicBoxes![0]!.startSec).toBeUndefined();
    // Beauty persisted cleanly
    expect(res.beautyParams?.smooth).toBe(52);
    expect(res.beautyParams?.whiten).toBe(36);
    expect(res.project.beautyParams?.smooth).toBe(52);
    // Cut added
    expect(res.cutSegments).toHaveLength(1);
    expect(res.cutSegments[0]!.start).toBe(0);
  });

  it("defaults natural-language box annotations to whole-video mosaic and supports broad phrasing", () => {
    const boxes = parseNaturalLanguageMosaicAnnotations(
      [
        {
          t: 2.0,
          comment: "把右侧贴片去掉",
          box: { mode: "rect", x: 0.68, y: 0.25, w: 0.3, h: 0.42 },
        },
        {
          t: 10.0,
          comment: "第 3 到 8 秒模糊一下",
          box: { mode: "rect", x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
        },
      ],
      60,
    );
    expect(boxes).toHaveLength(2);
    expect(boxes[0]!.startSec).toBeUndefined();
    expect(boxes[0]!.endSec).toBeUndefined();
    expect(boxes[1]!.mode).toBe("blur");
    expect(boxes[1]!.startSec).toBe(3);
    expect(boxes[1]!.endSec).toBe(8);
  });

  it("inherits table status column name on Feishu rows whose status cell is empty", () => {
    const entries = extractReplayEntriesFromRecords(
      [
        {
          record_id: "rec_old",
          fields: {
            切片状态: "已切片，可删",
            回放链接: "https://tingwu.aliyun.com/doc/transcripts/aaaaaaaaaaaaaaaa?sl=1",
          },
        },
        {
          record_id: "rec_new",
          fields: {
            // Empty 切片状态 omitted by Feishu API!
            回放链接: "https://tingwu.aliyun.com/doc/transcripts/bbbbbbbbbbbbbbbb?sl=1",
          },
        },
      ],
      { sourceName: "刘老师直播回放汇总", sourceTeacher: "刘老师", accounts: [] },
    );
    expect(entries).toHaveLength(2);
    expect(entries[1]!.skipByStatus).toBe(false);
    expect(entries[1]!.statusFieldName).toBe("切片状态");
  });

  it("supports upsert/remove custom HTML/SVG layers with strict offline sanitization and deterministic step sync", () => {
    const orig = sampleProject();
    const res = applyReviewAiActions({
      project: orig,
      cutSegments: [],
      actions: [
        { type: "set_sidebar", remove: true },
        {
          type: "upsert_custom_layer",
          id: "law_tiers",
          label: "胸前分级榜",
          startSec: 0,
          endSec: 30,
          html: `<div class="zone-chest"><script>alert(1)</script><img src="https://evil.com/x.png"><img data-crest="法大" class="lc-crest"><div class="lc-row" data-step="0">第一梯队：人大、法大</div><div class="lc-row" data-step="1">第二梯队：武大、吉大</div></div>`,
          css: `@import url(https://evil.com/a.css); .lc-row { font-size: 28px; }`,
          timeline: [
            { cueIds: [1], activeStep: "0" },
            { cueIds: [2], activeStep: "1" },
          ],
        },
      ],
    });

    expect(res.appliedCount).toBe(2);
    expect(res.project.sidebar).toBeUndefined();
    expect(res.project.customLayers).toHaveLength(1);
    const layer = res.project.customLayers![0]!;
    expect(layer.html).not.toContain("<script>");
    expect(layer.html).not.toContain("https://evil.com");
    expect(layer.css).not.toContain("@import");
    expect(res.firstChangedTime).toBe(0);

    // Step state transitions deterministically across cues
    const s1 = resolveCustomLayerState(layer, 1.2, res.project.cues[0]!);
    expect(s1.visible).toBe(true);
    expect(s1.activeStep).toBe("0");
    expect(s1.completedSteps).toEqual([]);

    const s2 = resolveCustomLayerState(layer, 4.5, res.project.cues[1]!);
    expect(s2.visible).toBe(true);
    expect(s2.activeStep).toBe("1");
    expect(s2.completedSteps).toEqual(["0"]);

    // Local crest hydration & full document build
    const hydrated = hydrateCrestsInHtml(layer.html, (n) => (n === "法大" ? "http://127.0.0.1:9999/crests/法大.png" : null));
    expect(hydrated).toContain("http://127.0.0.1:9999/crests/法大.png");

    const doc = buildCustomLayersDocumentHtml({
      layers: [layer],
      fontFamily: "puhuiti",
      resolveCrestUrl: (n) => (n === "法大" ? "/crest/法大.png" : null),
      deterministicExport: true,
    });
    expect(doc).toContain("Content-Security-Policy");
    expect(doc).toContain("/crest/法大.png");

    // Sanitizer direct checks
    expect(sanitizeCustomLayerHtml(`<div onclick="evil()">ok</div>`)).toBe(`<div>ok</div>`);
    expect(sanitizeCustomLayerCss(`background: url("https://x.com/a.jpg");`)).toContain("none");

    // Remove custom layer cleanly
    const removed = applyReviewAiActions({
      project: res.project,
      cutSegments: [],
      actions: [{ type: "remove_custom_layer", id: "law_tiers" }],
    });
    expect(removed.project.customLayers).toHaveLength(0);
  });

  it("supports tier_board, honest sidebar >7 note, firstChangedTime, and real face beauty detection", () => {
    const orig = sampleProject();
    const overRes = applyReviewAiActions({
      project: orig,
      cutSegments: [],
      actions: [
        {
          type: "set_sidebar",
          startCueId: 1,
          items: Array.from({ length: 10 }, (_, i) => ({ code: String(i + 1), name: `学校${i + 1}` })),
        },
      ],
    });
    expect(overRes.project.sidebar?.items).toHaveLength(7);
    expect(overRes.notes.length).toBeGreaterThan(0);

    const tierRes = applyReviewAiActions({
      project: orig,
      cutSegments: [],
      actions: [
        {
          type: "set_tier_board",
          startCueId: 2,
          title: "法学分级榜",
          rows: [
            { tier: "第一梯队", items: ["人大", "法大", "上交"] },
            { tier: "第二梯队", items: ["武大", "吉大", "北师大"] },
          ],
        },
        {
          type: "patch_cues",
          patches: [{ id: 2, tierActive: 1 }],
        },
        {
          type: "set_beauty",
          slim_face: 30,
          big_eye: 20,
        },
      ],
    });
    expect(tierRes.project.tierBoard?.rows).toHaveLength(2);
    expect(tierRes.project.cues[1]!.tierActive).toBe(1);
    expect(tierRes.firstChangedTime).toBe(3);
    expect(tierRes.beautyParams?.slim_face).toBe(30);
    expect(tierRes.beautyParams?.big_eye).toBe(20);

    expect(hasActiveFaceBeauty({ smooth: 0, whiten: 0, slim_face: 0, big_eye: 0 })).toBe(false);
    expect(hasActiveFaceBeauty({ slim_face: 25 })).toBe(true);
    expect(hasActiveFaceBeauty({ big_eye: 15 })).toBe(true);
  });

  it("supports real set_video_pip (flowing dark backdrop + teacher PiP), fixed default title sizes, and Jianying beauty prompt", () => {
    const orig = sampleProject();
    const res = applyReviewAiActions({
      project: orig,
      cutSegments: [],
      selectedBox: { mode: "rect", x: 0.62, y: 0.60, w: 0.34, h: 0.22 },
      actions: [
        {
          type: "set_video_pip",
          enabled: true,
          backdrop: "flowing_dark",
          useSelectedBox: true,
          startSec: 2,
          endSec: 28,
        },
      ],
    });
    expect(res.appliedCount).toBe(1);
    expect(res.project.videoPip?.enabled).toBe(true);
    expect(res.project.videoPip?.backdrop).toBe("flowing_dark");
    expect(res.project.videoPip?.x).toBeCloseTo(0.62, 3);
    expect(res.project.videoPip?.w).toBeCloseTo(0.34, 3);
    expect(res.firstChangedTime).toBe(2);
    expect(isVideoPipActive(res.project, 1.5)).toBe(false);
    expect(isVideoPipActive(res.project, 5.0)).toBe(true);

    const offRes = applyReviewAiActions({
      project: res.project,
      cutSegments: [],
      actions: [{ type: "set_video_pip", enabled: false }],
    });
    expect(offRes.project.videoPip).toBeNull();
    expect(isVideoPipActive(offRes.project, 5.0)).toBe(false);

    // Default top title sizes remain uniform regardless of headline length
    const shortSpec = defaultTopTitleSpec("法学排序", "人大上交");
    const longSpec = defaultTopTitleSpec("法学本科院校最全梯度排序指南", "一文看懂法大上交武大怎么选");
    expect(shortSpec.sizeMain).toBe(84);
    expect(shortSpec.sizeSub).toBe(64);
    expect(longSpec.sizeMain).toBe(84);
    expect(longSpec.sizeSub).toBe(64);

    // Jianying native beauty-only prompt carries exact numeric params & 1080x1920 lock
    const jyPrompt = buildJianyingBeautyOnlyPrompt(
      {
        smooth: 26,
        whiten: 28,
        even_skin: 44,
        plump: 25,
        remove_blemish: 27,
        remove_nasolabial: 26,
        remove_dark_circles: 24,
        skin_tone_preset: 2,
        skin_tone_temp: 0,
        skin_tone_intensity: 60,
        face_shape_enabled: true,
        slim_face: 15,
        big_eye: 8,
      },
      "刘老师",
    );
    expect(jyPrompt).toContain("1080×1920");
    expect(jyPrompt).toContain("磨皮：26");
    expect(jyPrompt).toContain("美白：28");
    expect(jyPrompt).toContain("瘦脸 15");
    expect(jyPrompt).toContain("大眼 8");
  });
});
