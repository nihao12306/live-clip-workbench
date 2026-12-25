import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  copyFilesSafelyToDir,
  resolveClipMediaFiles,
  resolveSafeRelativePath,
} from "../src/main/publisher-media";
import { defaultTestScheduleAt } from "../src/shared/publisher";

const tempDirs: string[] = [];

function makeTempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pub-media-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("publisher-media", () => {
  it("blocks path traversal and absolute paths in relative path hints", () => {
    const root = makeTempRoot();
    expect(resolveSafeRelativePath(root, "../secret.mp4")).toBeNull();
    expect(resolveSafeRelativePath(root, "/etc/passwd")).toBeNull();
    expect(resolveSafeRelativePath(root, "E:\\切片\\test.mp4")).toBeNull();
    expect(resolveSafeRelativePath(root, "2026-12/刘老师/demo.mp4")).toBe(
      path.join(path.resolve(root), "2026-12", "刘老师", "demo.mp4"),
    );
  });

  it("matches 3 final files by contentCode and ignores .tmp partial files", () => {
    const root = makeTempRoot();
    const folder = path.join(root, "2026-12", "刘老师");
    fs.mkdirSync(folder, { recursive: true });
    const video = path.join(folder, "RY-NODATE-b72LPK_好岗位不靠校招_成片.mp4");
    const portrait = path.join(folder, "RY-NODATE-b72LPK_好岗位不靠校招_竖封面.jpg");
    const landscape = path.join(folder, "RY-NODATE-b72LPK_好岗位不靠校招_横封面.jpg");
    const partial = path.join(folder, "RY-NODATE-b72LPK_好岗位不靠校招_成片.mp4.tmp");

    fs.writeFileSync(video, "video-bytes-123456");
    fs.writeFileSync(portrait, "portrait-bytes");
    fs.writeFileSync(landscape, "landscape-bytes");
    fs.writeFileSync(partial, "partial-junk");

    const matched = resolveClipMediaFiles({
      shareRootPath: root,
      contentCode: "RY-NODATE-b72LPK",
      teacher: "刘老师",
      title: "好岗位不靠校招，校招是兜底",
    });

    expect(matched.matchedBy).toBe("content_code");
    expect(matched.videoPath).toBe(video);
    expect(matched.portraitCoverPath).toBe(portrait);
    expect(matched.landscapeCoverPath).toBe(landscape);
  });

  it("falls back to clipUid and copies matched files safely to local folder", () => {
    const root = makeTempRoot();
    const dest = makeTempRoot();
    const folder = path.join(root, "2026-12", "刘老师");
    fs.mkdirSync(folder, { recursive: true });
    const video = path.join(folder, "clip_d96ff7b99df83f6d4f71266aaa87c48a_成片.mp4");
    fs.writeFileSync(video, "clip-data");

    const matched = resolveClipMediaFiles({
      shareRootPath: root,
      clipUid: "clip_d96ff7b99df83f6d4f71266aaa87c48a",
    });
    expect(matched.matchedBy).toBe("clip_uid");
    expect(matched.videoPath).toBe(video);

    const copied = copyFilesSafelyToDir([matched.videoPath!], dest);
    expect(copied.length).toBe(1);
    expect(fs.readFileSync(copied[0]!, "utf8")).toBe("clip-data");
  });

  it("picks today 18:30 Beijing time when >= 150 minutes away", () => {
    // 2026-12-23 14:10 Asia/Shanghai
    const nowMs = Date.parse("2026-12-23T14:10:00+08:00");
    expect(defaultTestScheduleAt(nowMs)).toBe("2026-12-23T18:30");
    // 2026-12-23 17:00 Asia/Shanghai -> cleanly rolls to tomorrow 18:30
    const lateMs = Date.parse("2026-12-23T17:00:00+08:00");
    expect(defaultTestScheduleAt(lateMs)).toBe("2026-12-24T18:30");
  });

  it("produces a valid vendored managed publish plan for both tencent and douyin", () => {
    const { createRequire } = require("node:module");
    const req = createRequire(import.meta.url);
    const domain = req(path.resolve("vendor/publisher-core/core/domain.cjs"));
    const { buildManagedPlan } = req(path.resolve("vendor/publisher-core/core/managed-publish-job.cjs"));

    const root = makeTempRoot();
    const videoFile = path.join(root, "clip.mp4");
    const portraitFile = path.join(root, "portrait.jpg");
    const landscapeFile = path.join(root, "landscape.jpg");
    fs.writeFileSync(videoFile, "video-data-12345");
    fs.writeFileSync(portraitFile, "portrait-data");
    fs.writeFileSync(landscapeFile, "landscape-data");

    const vStat = fs.statSync(videoFile);
    const pStat = fs.statSync(portraitFile);
    const lStat = fs.statSync(landscapeFile);

    const videoAsset = { id: "v1", kind: "video", path: videoFile, name: "clip.mp4", size: vStat.size, mtimeMs: vStat.mtimeMs };
    const portraitAsset = { id: "p1", kind: "portrait", path: portraitFile, name: "portrait.jpg", size: pStat.size, mtimeMs: pStat.mtimeMs, width: 960, height: 1280 };
    const landscapeAsset = { id: "l1", kind: "landscape", path: landscapeFile, name: "landscape.jpg", size: lStat.size, mtimeMs: lStat.mtimeMs, width: 1280, height: 960 };

    const state = {
      schemaVersion: 1,
      assets: [videoAsset, portraitAsset, landscapeAsset],
      teachers: [{ id: "t1", name: "刘老师", defaultPlatforms: ["douyin", "tencent"] }],
      environments: [
        { id: "e-tc", source: "managed_browser", platform: "tencent", teacherId: "t1", browserKind: "chrome" },
        { id: "e-dy", source: "managed_browser", platform: "douyin", teacherId: "t1", browserKind: "chrome" },
      ],
      accounts: [
        {
          id: "a-tc", teacherId: "t1", platform: "tencent", label: "刘老师-视频号", status: "bound",
          browserEnvironmentId: "e-tc",
          binding: { source: "managed_browser", environmentId: "e-tc", platformAccountId: "sph_12345", displayName: "刘老师", revision: 1 },
        },
        {
          id: "a-dy", teacherId: "t1", platform: "douyin", label: "刘老师-抖音", status: "bound",
          browserEnvironmentId: "e-dy",
          binding: { source: "managed_browser", environmentId: "e-dy", platformAccountId: "dy_12345", displayName: "刘老师", revision: 1 },
        },
      ],
      templates: [],
      drafts: [],
      runs: [],
    };

    const futureAt = defaultTestScheduleAt(Date.now() + 24 * 3600_000);
    const draft = domain.normalizeDraft({
      name: "RY-NODATE-b72LPK",
      teacherId: "t1",
      schedule: { mode: "scheduled", at: futureAt, timeZone: "Asia/Shanghai" },
      video: videoAsset,
      covers: { landscape: landscapeAsset, portrait: portraitAsset },
      common: { title: "好岗位不靠校招，校招是兜底", description: "", tags: ["校招", "就业"] },
      sharedDeclaration: { intent: "none" },
      targets: [
        {
          platform: "tencent",
          enabled: true,
          accountId: "a-tc",
          inherit: true,
          location: { mode: "none", name: "" },
          declaration: { mode: "inherit", required: false, text: "" },
          collection: { required: false, name: "" },
        },
        {
          platform: "douyin",
          enabled: true,
          accountId: "a-dy",
          inherit: true,
          specialSettings: { visibility: "public" },
          declaration: { mode: "inherit", required: false, text: "" },
          collection: { required: false, name: "" },
        },
      ],
    }, state);

    const plan = buildManagedPlan(draft, state);
    expect(plan.jobs).toHaveLength(2);
    expect(plan.jobs.map((j: any) => j.platform).sort()).toEqual(["douyin", "tencent"]);
  });
});
