import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatAssetUsageSummary,
  listAvailableBackdrops,
  listAvailableMotions,
  listAvailableSfx,
  normalizeUniversityName,
  pickBackdropForTopic,
  resolveUniversityCrestAsset,
} from "../src/main/asset-library";
import { buildRouteACoverHtml } from "../src/main/auto-production-cover";
import {
  buildBaseFramingFilter,
  buildFallbackLiveClipPlan,
  buildMosaicFilterChain,
  buildVideoBeautyFilter,
  collectPipFullWindows,
  computeCoverBeautyStrength,
  computeProgressiveStepCues,
  computeTriggerDelaySec,
  detectMentionedUniversities,
  resolveWordSyncedOffsets,
} from "../src/main/auto-production-liveclip";
import { LocalMediaServer } from "../src/main/local-media-server";
import { createLocalJianyingDraft } from "../src/main/jianying-draft-builder";
import {
  parseNaturalLanguageMosaicAnnotations,
  planSmoothKeptSegments,
  remapProjectCuesForKeptSegments,
} from "../src/main/review-rerender";

describe("Natural-language mosaic & smooth word deletion", () => {
  it("parses natural Chinese mosaic/blur annotations without extra checkboxes", () => {
    const res = parseNaturalLanguageMosaicAnnotations(
      [
        {
          t: 1.6,
          comment: "把这里打码 全篇打码打细一点的码 不要太粗",
          box: { mode: "rect", x: 0.7, y: 0.25, w: 0.25, h: 0.4 },
        },
        {
          t: 12.0,
          comment: "这里背景模糊一下 10秒到15秒",
          box: { mode: "circle", x: 0.1, y: 0.2, w: 0.3, h: 0.3 },
        },
        {
          t: 20.0,
          comment: "把海南大学换成厦门大学",
          box: { mode: "rect", x: 0.2, y: 0.5, w: 0.4, h: 0.1 },
        },
      ],
      60,
    );

    expect(res).toHaveLength(2);
    expect(res[0]).toMatchObject({
      mode: "mosaic",
      strength: "fine",
      startSec: undefined,
      endSec: undefined,
    });
    expect(res[1]).toMatchObject({
      mode: "blur",
      strength: "medium",
      startSec: 10,
      endSec: 15,
    });

    const filter = buildMosaicFilterChain("vbase", "vmos", res, 1080, 1920);
    expect(filter).toContain("flags=neighbor");
    expect(filter).toContain("boxblur=");
    expect(filter).toContain("between(t,10.00,15.00)");
  });

  it("snaps word deletions to silence valleys and alternates 1.07x jump-cut scale on mid-sentence cuts", () => {
    const kept = planSmoothKeptSegments({
      durationSec: 30,
      deletions: [{ startSec: 10.05, endSec: 11.42, isMidSentence: true }],
      silences: [
        { startSec: 9.95, endSec: 10.12 },
        { startSec: 11.35, endSec: 11.55 },
      ],
    });

    expect(kept).toHaveLength(2);
    // Start boundary snapped cleanly into valley [9.95, 10.12] with 30ms pad -> 9.98
    expect(kept[0]!.endSec).toBeCloseTo(9.98, 2);
    expect(kept[0]!.jumpZoom).toBe(1);
    // Next kept segment after a mid-sentence jump cut gets 1.07x jump-cut mask!
    expect(kept[1]!.startSec).toBeCloseTo(11.52, 2);
    expect(kept[1]!.jumpZoom).toBe(1.07);

    const remapped = remapProjectCuesForKeptSegments(
      [
        {
          id: 1, start: 0, stop: 9.5, end: 9.5, raw: "前句", upper: "", caption: "前句",
          style: "plain", motion: "still", x: 540, y: 1565, size: 62, ux: 540, uy: 1350, us: 74,
          highlight: "", delay: 0, zoom: 1,
        },
        {
          id: 2, start: 10.0, stop: 11.4, end: 11.4, raw: "被删", upper: "", caption: "被删",
          style: "plain", motion: "still", x: 540, y: 1565, size: 62, ux: 540, uy: 1350, us: 74,
          highlight: "", delay: 0, zoom: 1,
        },
        {
          id: 3, start: 12.0, stop: 20.0, end: 20.0, raw: "后句", upper: "", caption: "后句",
          style: "plain", motion: "still", x: 540, y: 1565, size: 62, ux: 540, uy: 1350, us: 74,
          highlight: "", delay: 0, zoom: 1,
        },
      ],
      kept,
    );

    expect(remapped).toHaveLength(2);
    expect(remapped[0]!.caption).toBe("前句");
    expect(remapped[1]!.caption).toBe("后句");
    expect(remapped[1]!.start).toBeLessThan(11.0);
  });
});

describe("Asset library provenance, 145 university crests & Route A covers", () => {
  it("resolves Chinese university short aliases to real crest PNG files", () => {
    expect(normalizeUniversityName("央财")).toBe("中央财经大学");
    expect(normalizeUniversityName("外经贸")).toBe("对外经济贸易大学");
    expect(normalizeUniversityName("华政")).toBe("华东政法大学");

    const detected = detectMentionedUniversities("央财国贸和外经贸保险怎么选？");
    expect(detected).toContain("中央财经大学");
    expect(detected).toContain("对外经济贸易大学");

    // Regression: "中山大学" must NEVER false-match "山大" (山东大学) or capture surrounding words
    const law5 = detectMentionedUniversities("我都想不到放弃中山大学或者中国政法选择华东师范和西安交大的理由");
    expect(law5).toEqual(["中山大学", "中国政法大学", "华东师范大学", "西安交通大学"]);
    expect(law5).not.toContain("山东大学");

    const cufe = resolveUniversityCrestAsset("央财");
    const uibe = resolveUniversityCrestAsset("外经贸");
    expect(cufe?.filePath).toBeTruthy();
    expect(fs.existsSync(cufe!.filePath)).toBe(true);
    expect(uibe?.filePath).toBeTruthy();
    expect(fs.existsSync(uibe!.filePath)).toBe(true);
  });

  it("reports honest warning when shared drive is offline and never invents fake files", () => {
    const status = listAvailableBackdrops({
      shareRootPath: "/nonexistent/offline/share/path",
    });
    expect(status.sharedDriveOnline).toBe(false);
    expect(status.warning).toContain("未连通");
    expect(status.backdrops.length).toBeGreaterThanOrEqual(4);
    for (const bg of status.backdrops) {
      expect(fs.existsSync(bg.filePath)).toBe(true);
    }

    const fin = pickBackdropForTopic({
      title: "央财国贸vs外经贸保险",
      shareRootPath: "/nonexistent/offline/share/path",
    });
    expect(fin.backdrop?.category).toBe("finance");
  });

  it("renders single-line nowrap landscape cover HTML with real photo backdrop and black mask", () => {
    const html = buildRouteACoverHtml({
      orientation: "landscape",
      fontCss: "",
      cutoutDataUrl: "data:image/png;base64,AA==",
      backdropDataUrl: "data:image/jpeg;base64,BB==",
      maskOpacity: 0.42,
      mainHeadline: "社会学就业的",
      subHeadline: "最好出路！",
    });
    expect(html).toContain("white-space:nowrap");
    expect(html).toContain("rgba(8, 10, 14, 0.42)");
    expect(html).toContain("data:image/jpeg;base64,BB==");
  });
});

describe("Async non-copying Jianying draft builder with independent editable subtitles", () => {
  it("references video directly without duplicating MP4 and creates editable text tracks", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "jy-draft-test-"));
    try {
      const fakeVideo = path.join(tmpRoot, "base_clean.mp4");
      fs.writeFileSync(fakeVideo, Buffer.from("fake-mp4-bytes"));
      const draftsRoot = path.join(tmpRoot, "drafts");
      fs.mkdirSync(draftsRoot, { recursive: true });

      const created = await createLocalJianyingDraft({
        draftsRoot,
        draftBaseName: "胡老师_央财对比",
        sourceVideoPath: fakeVideo,
        cleanBaseVideoPath: fakeVideo,
        captions: [
          { start: 0, end: 2.5, text: "保险学是正儿八经的金融学类专业" },
          { start: 2.5, end: 5.0, text: "考公考编保险学的岗比国贸多" },
        ],
        topTitle: { main: "央财国贸vs外经贸", sub: "保险怎么选？" },
        cutSegments: [],
        promptText: "测试精修指令",
      });

      // Zero duplicate copy inside Resources/
      expect(fs.existsSync(path.join(created.draftPath, "Resources", "source.mp4"))).toBe(false);
      expect(created.editableSubtitleCount).toBe(2);

      const content = JSON.parse(
        fs.readFileSync(path.join(created.draftPath, "draft_content.json"), "utf8"),
      );
      expect(content.materials.videos[0].path).toBe(path.resolve(fakeVideo));
      expect(content.materials.texts.length).toBe(3); // 2 captions + 1 top title
      const textTracks = content.tracks.filter((t: { type: string }) => t.type === "text");
      expect(textTracks.length).toBe(2);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("Word-synced effect onset timing, zero mechanical cooldowns & raised subtitle y=1475", () => {
  it("computes exact delay and second from word-level onset timings instead of popping early at 0s", () => {
    const cue = {
      id: 11,
      startSec: 14.0,
      endSec: 18.0,
      text: "你去打开字节跳动和腾讯的官网",
      isHook: false,
      charTimings: [
        { ch: "你", startSec: 14.0, endSec: 14.2 },
        { ch: "去", startSec: 14.2, endSec: 14.4 },
        { ch: "打", startSec: 14.4, endSec: 14.7 },
        { ch: "开", startSec: 14.7, endSec: 15.0 },
        { ch: "字", startSec: 15.6, endSec: 15.8 },
        { ch: "节", startSec: 15.8, endSec: 16.0 },
        { ch: "跳", startSec: 16.0, endSec: 16.2 },
        { ch: "动", startSec: 16.2, endSec: 16.4 },
        { ch: "和", startSec: 16.4, endSec: 16.6 },
        { ch: "腾", startSec: 16.9, endSec: 17.1 },
        { ch: "讯", startSec: 17.1, endSec: 17.3 },
      ],
    };
    expect(computeTriggerDelaySec(cue, "字节跳动")).toBeCloseTo(1.6, 2);
    const synced = resolveWordSyncedOffsets(cue, {
      upper: "字节跳动|腾讯",
      style: "pair",
      trigger: "字节跳动",
      trigger2: "腾讯",
    });
    expect(synced.delay).toBeCloseTo(1.6, 2);
    expect(synced.second).toBeCloseTo(2.9, 2);
  });

  it("adapts purely to content without every-3-cue cooldowns and raises black-band subtitle y to 1475", () => {
    const plan = buildFallbackLiveClipPlan({
      title: "央财国贸和外经贸保险怎么选？",
      blackBandMode: true,
      cues: [
        { id: 1, startSec: 0, endSec: 2, text: "同学们今天讲个重点", isHook: true },
        { id: 2, startSec: 2, endSec: 5, text: "先看央财的国际贸易专业", isHook: false },
        { id: 3, startSec: 5, endSec: 8, text: "再看外经贸的保险学", isHook: false },
        { id: 4, startSec: 8, endSec: 11, text: "这两所学校考公岗位差距很大", isHook: false },
      ],
    });
    // Cue 1 is pure filler -> NO forced early compare card!
    expect(plan.edits["1"]?.upper).toBeUndefined();
    expect(plan.edits["1"]?.y).toBe(1475);
    // Cue 2 and Cue 3 are consecutive school cues -> BOTH get crests (zero cooldown!)
    expect(plan.edits["2"]?.style).toBe("school");
    expect(plan.edits["2"]?.upper).toBe("中央财经大学");
    expect(plan.edits["2"]!.delay!).toBeGreaterThan(0.3);
    expect(plan.edits["3"]?.style).toBe("school");
    expect(plan.edits["3"]?.upper).toBe("对外经济贸易大学");
    expect(plan.edits["3"]!.delay!).toBeGreaterThan(0.3);
    // Honest 1-line asset usage summary
    const summary = formatAssetUsageSummary([
      { kind: "backdrop", name: "经管_金融职场", filePath: "/Volumes/切片/_素材库/封面背景/经管_金融职场.jpg", source: "shared_drive", sourceLabel: "共享盘 _素材库" },
      { kind: "crest", name: "中央财经大学", filePath: "/builtin/cufe.png", source: "builtin", sourceLabel: "工作台内置库" },
    ]);
    expect(summary).toContain("共享盘素材 1 项");
    expect(summary).toContain("经管_金融职场");
  });

  it("loads custom motions and SFX dynamically from shared drive _素材库 and merges pip_full windows", () => {
    const tmpShare = fs.mkdtempSync(path.join(os.tmpdir(), "share-dyn-"));
    try {
      const motDir = path.join(tmpShare, "_素材库", "动效");
      const sfxDir = path.join(tmpShare, "_素材库", "音效");
      fs.mkdirSync(motDir, { recursive: true });
      fs.mkdirSync(sfxDir, { recursive: true });
      fs.writeFileSync(
        path.join(motDir, "custom_spin.json"),
        JSON.stringify({ id: "custom_spin", label: "自定义旋入", usage: "测试自定义", duration: 0.35, from: { rotateDeg: -8, scale: 0.8 } }),
        "utf8",
      );
      fs.writeFileSync(path.join(sfxDir, "自定义轻铃.wav"), Buffer.from("RIFF"));

      const motions = listAvailableMotions({ shareRootPath: tmpShare });
      expect(motions.some((m) => m.id === "custom_spin" && m.source === "shared_drive")).toBe(true);
      expect(motions.length).toBeGreaterThanOrEqual(9);

      const sfx = listAvailableSfx({ shareRootPath: tmpShare });
      expect(sfx.some((s) => s.id === "自定义轻铃" && s.source === "shared_drive")).toBe(true);
      expect(sfx.length).toBeGreaterThanOrEqual(7);

      const wins = collectPipFullWindows([
        { id: 1, start: 0, stop: 3, end: 3, raw: "", upper: "a", caption: "", style: "major", motion: "pop", layout: "lower_card", x: 540, y: 1475, size: 62, ux: 540, uy: 1285, us: 70, highlight: "", delay: 0, zoom: 1 },
        { id: 2, start: 3, stop: 6, end: 6, raw: "", upper: "总结^1|2|3", caption: "", style: "summary", motion: "scaleFade", layout: "pip_full", pipCorner: "bottom-right", x: 540, y: 1475, size: 62, ux: 540, uy: 860, us: 48, highlight: "", delay: 0.2, zoom: 1 },
        { id: 3, start: 6, stop: 9, end: 9, raw: "", upper: "总结^1|2|3", caption: "", style: "summary", motion: "still", layout: "pip_full", pipCorner: "bottom-right", x: 540, y: 1475, size: 62, ux: 540, uy: 860, us: 48, highlight: "", delay: 0, zoom: 1 },
      ]);
      expect(wins).toHaveLength(1);
      expect(wins[0]).toMatchObject({ startSec: 3.2, endSec: 9, corner: "bottom-right" });
    } finally {
      fs.rmSync(tmpShare, { recursive: true, force: true });
    }
  });

  it("reveals multi-cue flowchart steps progressively on spoken cues without early spoilers", () => {
    const cues = [
      { id: 10, startSec: 15, endSec: 18, text: "打开字节跳动、腾讯校招官网", isHook: false },
      { id: 11, startSec: 18, endSec: 21, text: "然后点进去往下滑", isHook: false },
      { id: 12, startSec: 21, endSec: 24, text: "打开它所有的岗位表", isHook: false },
      { id: 13, startSec: 24, endSec: 27, text: "你们就搜用户研究这四个字儿", isHook: false },
      { id: 14, startSec: 27, endSec: 30, text: "下拉看它的专业要求", isHook: false },
    ];
    const upper = "大厂查岗^搜大厂官网:字节跳动/腾讯|打开岗位表:看官方目录|搜索用户研究:核心岗位|看专业要求:社会学在列";
    // Auto-matching without explicit aiStepCues
    const autoRes = computeProgressiveStepCues({
      style: "flowchart",
      upper,
      startCueId: 10,
      endCueId: 14,
      cues,
    });
    expect(autoRes.stepCues).toEqual([10, 12, 13, 14]);

    // Explicit monotonic AI stepCues
    const aiRes = computeProgressiveStepCues({
      style: "flowchart",
      upper,
      startCueId: 10,
      endCueId: 14,
      cues,
      aiStepCues: [10, 12, 13, 14],
    });
    expect(aiRes.stepCues).toEqual([10, 12, 13, 14]);
  });

  it("maps teacher beauty profile to cross-platform video & cover filters and keeps LocalMediaServer token valid with &v=", async () => {
    const vf = buildVideoBeautyFilter({
      smooth: 22,
      whiten: 25,
      even_skin: 44,
      remove_dark_circles: 24,
      remove_blemish: 27,
    });
    expect(vf).toContain("hqdn3d=");
    expect(vf).toContain("eq=brightness=");
    expect(vf).toContain("unsharp=");

    const coverBeauty = computeCoverBeautyStrength({ smooth: 22, whiten: 25, even_skin: 44, remove_dark_circles: 24 });
    expect(coverBeauty).toBeGreaterThan(0.4);
    expect(coverBeauty).toBeLessThanOrEqual(0.92);

    const trimRight = buildBaseFramingFilter("trim_right_poster", vf);
    expect(trimRight).toContain("crop=810:1104:0:816");
    // Beauty must appear BEFORE pad so black bands remain pure #000000
    expect(trimRight.indexOf("hqdn3d=")).toBeLessThan(trimRight.indexOf("pad=1080:1920"));

    const server = new LocalMediaServer();
    const tmpFile = path.join(os.tmpdir(), `media-token-test-${Date.now()}.mp4`);
    fs.writeFileSync(tmpFile, Buffer.from("0123456789abcdef"));
    try {
      const baseUrl = await server.registerFileUrl(tmpFile);
      const versionedUrl = `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}v=12345`;
      const resp = await fetch(versionedUrl);
      expect(resp.status).toBe(200);
      expect(await resp.text()).toBe("0123456789abcdef");
    } finally {
      await server.close();
      fs.rmSync(tmpFile, { force: true });
    }
  });
});
