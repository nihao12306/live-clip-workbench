import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AutoProductionCanceledError,
  buildCutSegmentsFromTextClip,
  buildSrtFromCutSegments,
  planRemotePrefetchWindows,
  runFfmpegWithGuard,
  startLocalRangeProxy,
} from "../src/main/auto-production";
import {
  buildJianyingPromptFromPatch,
  parseSrtCaptions,
  scanShareClipsForReview,
} from "../src/main/jianying-review-service";
import {
  computeKeptIntervals,
  createLocalJianyingDraft,
} from "../src/main/jianying-draft-builder";
import { LocalMediaServer } from "../src/main/local-media-server";
import type { JianyingReviewPatchV1, TeacherBeautyProfile } from "../src/shared/jianying-review";
import type { TextClip } from "../src/shared/text-selection";

describe("auto-production & jianying-review", () => {
  it("builds merged cut segments and valid SRT timestamps from a confirmed TextClip", () => {
    const clip: TextClip = {
      id: "c1",
      name: "test",
      title: "好岗位不靠校招",
      topicValue: "",
      completeness: "",
      titles: [],
      hooks: [],
      notes: [],
      hook: { id: "u2", ranges: [[0, 6]] },
      repeatHook: false,
      body: [
        { id: "u1", ranges: [[0, 12]] },
        { id: "u3", ranges: [[0, 10]] },
      ],
      units: [
        { id: "u1", startMs: 1000, endMs: 4000, text: "校招是用来兜底的渠道。" },
        { id: "u2", startMs: 4100, endMs: 6500, text: "好岗位不靠校招" },
        { id: "u3", startMs: 9000, endMs: 12000, text: "实习留用才是关键。" },
      ],
    };

    const segs = buildCutSegmentsFromTextClip(clip);
    expect(segs.length).toBeGreaterThanOrEqual(2);
    const { srt, totalDurationSec } = buildSrtFromCutSegments(segs);
    expect(totalDurationSec).toBeGreaterThan(5);
    expect(srt).toContain("-->");
    const parsed = parseSrtCaptions(srt);
    expect(parsed.length).toBeGreaterThanOrEqual(2);
  });

  it("generates Jianying prompt enforcing 1080x1920 lock, no auto-export, and explicit beauty values", () => {
    const profile: TeacherBeautyProfile = {
      teacher_id: "zeng",
      teacher_name: "曾老师",
      profile_name: "曾老师_默认精修档",
      updated_at: "2026-12-23T00:00:00.000Z",
      params: {
        smooth: 22,
        whiten: 25,
        even_skin: 44,
        plump: 25,
        remove_blemish: 27,
        remove_nasolabial: 26,
        remove_dark_circles: 24,
        skin_tone_preset: 2,
        skin_tone_temp: 0,
        skin_tone_intensity: 60,
        face_shape_enabled: true,
      },
      tweak_steps: {
        whiten_more: 8,
        whiten_less: -8,
        smooth_more: 6,
        smooth_less: -6,
        slim_face_more: 8,
        slim_face_less: -8,
      },
    };

    const patch: JianyingReviewPatchV1 = {
      schema: "jianying-review-patch/v1",
      exported_at: "2026-12-23T08:00:00.000Z",
      candidate_id: "clip_test",
      jianying_target: {
        project_name: "测试草稿",
        project_id: "proj_001",
        teacher_id: "zeng",
        teacher_beauty_profile: "曾老师_默认精修档",
      },
      text_edits: [
        { scope: "title", field: "main", old_text: "旧标题", new_text: "新标题" },
      ],
      cut_segments: [{ kind: "range", start: 3.5, end: 5.2, text: "自定义区间" }],
      beauty_adjustments: [
        { param: "whiten", label: "美白", old_value: 25, new_value: 33, delta: 8, source: "relative_tweak" },
      ],
      visual_annotations: [
        { t: 28, comment: "把海南大学换成厦门大学", box: { mode: "circle", x: 0.35, y: 0.48, w: 0.3, h: 0.14 } },
      ],
    };

    const prompt = buildJianyingPromptFromPatch(patch, profile);
    expect(prompt).toContain("1080×1920");
    expect(prompt).toContain("不要自动导出成片");
    expect(prompt).toContain("从 25 改为绝对值 33");
    expect(prompt).toContain("磨皮 22");
    expect(prompt).toContain("把海南大学换成厦门大学");
  });

  it("scans shared drive clips newest-first including nested folders and pairs SRT sidecars", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lcw-review-scan-"));
    try {
      const teacherDir = path.join(tmpRoot, "2026-12", "刘老师");
      const nestedDir = path.join(teacherDir, "clip_abcdef123456_新生成的片子");
      const queueDir = path.join(tmpRoot, "_review_queue", "pending");
      fs.mkdirSync(nestedDir, { recursive: true });
      fs.mkdirSync(queueDir, { recursive: true });

      const olderVideo = path.join(teacherDir, "RY-NODATE-b72LPK_好岗位不靠校招_成片.mp4");
      const newerVideo = path.join(nestedDir, "clip_abcdef123456_新生成的片子_成片.mp4");
      const newerSrt = path.join(nestedDir, "clip_abcdef123456_新生成的片子_字幕.srt");
      const appleDouble = path.join(teacherDir, "._RY-NODATE-b72LPK_好岗位不靠校招_成片.mp4");
      const queueJunk = path.join(queueDir, "ignored.mp4");

      fs.writeFileSync(olderVideo, Buffer.alloc(128, 1));
      fs.writeFileSync(newerVideo, Buffer.alloc(256, 2));
      fs.writeFileSync(newerSrt, "1\n00:00:00,000 --> 00:00:02,000\n你好\n", "utf8");
      fs.writeFileSync(appleDouble, Buffer.alloc(32, 3));
      fs.writeFileSync(queueJunk, Buffer.alloc(64, 4));

      const oldTime = new Date("2026-12-23T10:00:00Z");
      const newTime = new Date("2026-12-24T11:00:00Z");
      fs.utimesSync(olderVideo, oldTime, oldTime);
      fs.utimesSync(newerVideo, newTime, newTime);

      const clips = scanShareClipsForReview(tmpRoot);
      expect(clips.map((c) => c.title)).toEqual(["新生成的片子", "好岗位不靠校招"]);
      expect(clips[0]?.teacher).toBe("刘老师");
      expect(clips[0]?.candidateId).toBe("clip_abcdef123456");
      expect(clips[0]?.srtPath).toBe(newerSrt);
      expect(clips[1]?.contentCode).toBe("RY-NODATE-b72LPK");
      expect(clips[1]?.srtPath).toBeUndefined();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("serves registered media over 127.0.0.1 with HTTP 206 Range and rejects missing token", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lcw-media-srv-"));
    const server = new LocalMediaServer();
    try {
      const sampleFile = path.join(tmpDir, "demo.mp4");
      const payload = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
      fs.writeFileSync(sampleFile, payload);

      const url = await server.registerFileUrl(sampleFile);
      expect(url.startsWith("http://127.0.0.1:")).toBe(true);

      const headRes = await fetch(url, { method: "HEAD" });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("accept-ranges")).toBe("bytes");
      expect(headRes.headers.get("content-length")).toBe(String(payload.length));

      const rangeRes = await fetch(url, { headers: { Range: "bytes=10-19" } });
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get("content-range")).toBe(`bytes 10-19/${payload.length}`);
      expect(await rangeRes.text()).toBe("ABCDEFGHIJ");

      const forbiddenRes = await fetch(url.replace(/token=[^&]+/, "token=wrong"));
      expect(forbiddenRes.status).toBe(403);
    } finally {
      await server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("merges nearby out-of-order micro-segments into compact remote prefetch windows", () => {
    const segs = [
      // Hook pulled from later in the clip
      { startSec: 3041.78, endSec: 3042.96 },
      // Dense body micro-segments across ~100s
      { startSec: 2944.13, endSec: 2948.93 },
      { startSec: 2950.2, endSec: 2955.1 },
      { startSec: 2959.23, endSec: 2961.28 },
      { startSec: 2975.0, endSec: 2990.0 },
      { startSec: 3005.0, endSec: 3025.0 },
      { startSec: 3030.0, endSec: 3046.5 },
    ];
    const single = planRemotePrefetchWindows(segs);
    expect(single).toHaveLength(1);
    expect(single[0]!.startSec).toBeCloseTo(2942.13, 2);
    expect(single[0]!.endSec).toBeCloseTo(3048.5, 2);

    // Far-apart segments (> 20s gap) should split into 2 compact windows instead of pulling dead air
    const split = planRemotePrefetchWindows([
      { startSec: 100, endSec: 112 },
      { startSec: 114, endSec: 120 },
      { startSec: 600, endSec: 615 },
    ]);
    expect(split).toHaveLength(2);
    expect(split[0]!.startSec).toBe(98);
    expect(split[0]!.endSec).toBe(122);
    expect(split[1]!.startSec).toBe(598);
    expect(split[1]!.endSec).toBe(617);
  });

  it("closes downstream connections when upstream stalls or drops mid-stream in startLocalRangeProxy", async () => {
    const hangingServer = http.createServer((req, res) => {
      if (req.url?.includes("drop")) {
        res.writeHead(200, { "Content-Length": "10000" });
        res.write("partial");
        setTimeout(() => req.socket.destroy(), 60);
        return;
      }
      // Deliberately never respond (simulates hung CDN / proxy socket)
    });
    await new Promise<void>((resolve) => hangingServer.listen(0, "127.0.0.1", () => resolve()));
    const port = (hangingServer.address() as { port: number }).port;

    const proxyHang = await startLocalRangeProxy(`http://127.0.0.1:${port}/hang`, {}, { upstreamTimeoutMs: 250 });
    const proxyDrop = await startLocalRangeProxy(`http://127.0.0.1:${port}/drop`, {}, { upstreamTimeoutMs: 500 });

    try {
      const t0 = Date.now();
      const hangRes = await fetch(proxyHang.url);
      expect(hangRes.status).toBe(502);
      expect(Date.now() - t0).toBeLessThan(2000);

      const t1 = Date.now();
      await expect(
        fetch(proxyDrop.url).then((r) => r.text()),
      ).rejects.toThrow();
      expect(Date.now() - t1).toBeLessThan(2000);
    } finally {
      await proxyHang.close();
      await proxyDrop.close();
      await new Promise<void>((resolve) => {
        hangingServer.closeAllConnections?.();
        hangingServer.close(() => resolve());
      });
    }
  });

  it("force-kills SIGTERM-ignoring child processes on timeout or cancellation", async () => {
    const script = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";

    const t0 = Date.now();
    await expect(
      runFfmpegWithGuard(process.execPath, ["-e", script], { timeoutMs: 250 }),
    ).rejects.toThrow(/超时/);
    expect(Date.now() - t0).toBeLessThan(2000);

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);
    const t1 = Date.now();
    await expect(
      runFfmpegWithGuard(process.execPath, ["-e", script], {
        timeoutMs: 10_000,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(AutoProductionCanceledError);
    expect(Date.now() - t1).toBeLessThan(2500);
  });

  it("cuts strictly to kept word-level character ranges and balances subtitles without 1-char orphans", () => {
    const clip: TextClip = {
      id: "c-word",
      name: "soc",
      title: "社会学就业的最好出路",
      topicValue: "",
      completeness: "",
      titles: [],
      hooks: [],
      notes: [],
      hook: null,
      repeatHook: false,
      body: [
        // Stray punctuation range [6, 7] + kept suffix [12, 37]
        { id: "S633", ranges: [[6, 7], [12, 37]] },
        // Only kept first 5 chars ("互联网方向") out of 46 chars!
        { id: "S649", ranges: [[0, 5]] },
      ],
      units: [
        {
          id: "S633",
          startMs: 3515400,
          endMs: 3521010,
          text: "我说过这句话，家长朋友们在文科方向如果对于社会学一无所知的话，真的不靠谱。",
        },
        {
          id: "S649",
          startMs: 3623420,
          endMs: 3630200,
          text: "互联网方向家长朋友们答对了，某频号这边有很多家长朋友说过，说对了，有很多家长没听过，对不对？",
        },
      ],
    };

    const wordTokens = [
      { startMs: 3515400, endMs: 3516900, text: "我说过这句话，家长朋友们" },
      { startMs: 3516980, endMs: 3519000, text: "在文科方向如果对于社会学一无所知的话，" },
      { startMs: 3519500, endMs: 3521010, text: "真的不靠谱。" },
      { startMs: 3623420, endMs: 3623996, text: "互联网" },
      { startMs: 3623996, endMs: 3624380, text: "方向" },
      { startMs: 3624380, endMs: 3630200, text: "家长朋友们答对了，某频号这边有很多家长朋友说过，说对了，有很多家长没听过，对不对？" },
    ];

    const segs = buildCutSegmentsFromTextClip(clip, wordTokens);
    expect(segs).toHaveLength(2);
    // S633 drops the deleted prefix & stray comma!
    expect(segs[0]!.startSec).toBeGreaterThan(3516.8);
    expect(segs[0]!.text).toBe("在文科方向如果对于社会学一无所知的话，真的不靠谱");
    // S649 cuts strictly to ~1.0s ("互联网方向") instead of the full 6.78s unit!
    expect(segs[1]!.endSec - segs[1]!.startSec).toBeLessThan(1.3);
    expect(segs[1]!.text).toBe("互联网方向");

    const { srt } = buildSrtFromCutSegments(segs);
    const parsed = parseSrtCaptions(srt);
    expect(parsed.every((c) => c.text.length >= 4)).toBe(true);
  });

  it("creates a real 1080x1920 Jianying draft with ripple cuts and registers it in root_meta_info.json", async () => {
    const kept = computeKeptIntervals(60, [
      { kind: "range", start: 10, end: 15, text: "删中间" },
      { kind: "range", start: 40, end: 45, text: "删后段" },
    ]);
    expect(kept).toEqual([
      { startSec: 0, endSec: 10 },
      { startSec: 15, endSec: 40 },
      { startSec: 45, endSec: 60 },
    ]);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lcw-jy-draft-"));
    const fakeDraftsRoot = path.join(tmpRoot, "com.lveditor.draft");
    fs.mkdirSync(fakeDraftsRoot, { recursive: true });
    fs.writeFileSync(
      path.join(fakeDraftsRoot, "root_meta_info.json"),
      JSON.stringify({ all_draft_store: [{ draft_name: "旧草稿", draft_fold_path: "/old" }] }),
      "utf8",
    );
    const fakeVideo = path.join(tmpRoot, "demo_成片.mp4");
    fs.writeFileSync(fakeVideo, Buffer.alloc(1024, 7));

    try {
      const created = await createLocalJianyingDraft({
        draftsRoot: fakeDraftsRoot,
        draftBaseName: "刘老师_社会学就业",
        sourceVideoPath: fakeVideo,
        cutSegments: [{ kind: "range", start: 5, end: 10, text: "删5秒" }],
        promptText: "测试精修指令",
      });

      expect(fs.existsSync(path.join(created.draftPath, "draft_info.json"))).toBe(true);
      expect(fs.existsSync(path.join(created.draftPath, "draft_meta_info.json"))).toBe(true);
      expect(fs.existsSync(created.promptFilePath)).toBe(true);

      const info = JSON.parse(fs.readFileSync(path.join(created.draftPath, "draft_info.json"), "utf8"));
      expect(info.canvas_config).toEqual({ width: 1080, height: 1920, ratio: "original" });
      expect(info.tracks[0].segments).toHaveLength(2);

      const rootMeta = JSON.parse(fs.readFileSync(path.join(fakeDraftsRoot, "root_meta_info.json"), "utf8"));
      expect(rootMeta.all_draft_store[0].draft_name).toBe(created.draftName);
      expect(rootMeta.all_draft_store).toHaveLength(2);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
