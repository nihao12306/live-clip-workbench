import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkGithubUpdate,
  downloadGithubUpdate,
  GITHUB_UPDATE_REPOSITORY,
  resolveEffectiveArchitecture,
} from "../src/main/github-update";
import type { UpdateDownloadProgress } from "../src/shared/types";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("github cross-platform updater", () => {
  it("maps macOS Rosetta translation x64 to native arm64 package", () => {
    expect(resolveEffectiveArchitecture("darwin", "x64", true)).toBe("arm64");
    expect(resolveEffectiveArchitecture("darwin", "x64", false)).toBe("x64");
    expect(resolveEffectiveArchitecture("win32", "x64", true)).toBe("x64");
  });

  it("matches platform/architecture asset, follows redirects, and provides browser fallback URL", async () => {
    let seenRedirect: RequestRedirect | undefined;
    const tag = "v0.1.82";
    const assetName = "live-clip-workbench-0.1.82-mac-arm64.dmg";
    const downloadUrl = `https://github.com/${GITHUB_UPDATE_REPOSITORY}/releases/download/${tag}/${assetName}`;
    const digest = `sha256:${"a".repeat(64)}`;

    const result = await checkGithubUpdate(
      "0.1.81",
      "darwin",
      "x64",
      async (_url, init) => {
        seenRedirect = init.redirect;
        return new Response(
          JSON.stringify({
            tag_name: tag,
            html_url: `https://github.com/${GITHUB_UPDATE_REPOSITORY}/releases/tag/${tag}`,
            draft: false,
            prerelease: false,
            body: "修复跨系统更新",
            assets: [
              {
                id: 901,
                name: assetName,
                state: "uploaded",
                size: 1024,
                digest,
                browser_download_url: downloadUrl,
              },
            ],
          }),
          { status: 200 },
        );
      },
      { runningUnderARM64Translation: true },
    );

    expect(seenRedirect).toBe("follow");
    expect(result.info.available).toBe(true);
    expect(result.info.githubAssetId).toBe(901);
    expect(result.info.architecture).toBe("arm64");
    expect(result.info.releaseUrl).toBe(`https://github.com/${GITHUB_UPDATE_REPOSITORY}/releases/tag/${tag}`);
    expect(result.info.message).toContain("Apple 芯片原生版");
    expect(result.info.installHint).toContain("应用程序");
    expect(result.download?.name).toBe(assetName);
  });

  it("returns available update with releaseUrl fallback when matching arch asset is missing", async () => {
    const tag = "v0.1.82";
    const result = await checkGithubUpdate("0.1.81", "win32", "x64", async () =>
      new Response(
        JSON.stringify({
          tag_name: tag,
          html_url: `https://github.com/${GITHUB_UPDATE_REPOSITORY}/releases/tag/${tag}`,
          draft: false,
          prerelease: false,
          assets: [],
        }),
        { status: 200 },
      ),
    );

    expect(result.info.available).toBe(true);
    expect(result.info.githubAssetId).toBeUndefined();
    expect(result.info.releaseUrl).toBe(`https://github.com/${GITHUB_UPDATE_REPOSITORY}/releases/tag/${tag}`);
    expect(result.info.message).toContain("浏览器下载");
    expect(result.info.installHint).toContain("更多信息");
  });

  it("streams download with progress events and verifies sha256", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "github-update-test-"));
    tempDirs.push(tempDir);
    const payload = Buffer.from("live-clip-workbench-installer-binary-content");
    const sha256 = createHash("sha256").update(payload).digest("hex");
    const progressEvents: UpdateDownloadProgress[] = [];

    const installerPath = await downloadGithubUpdate(
      {
        url: "https://github.com/example/installer.exe",
        name: "live-clip-workbench-0.1.82-win-x64.exe",
        size: payload.length,
        sha256,
      },
      tempDir,
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(payload.subarray(0, 12));
              controller.enqueue(payload.subarray(12));
              controller.close();
            },
          }),
          { status: 200 },
        ),
      (progress) => progressEvents.push(progress),
    );

    const saved = await fs.readFile(installerPath);
    expect(saved.equals(payload)).toBe(true);
    expect(progressEvents[0]?.percent).toBe(0);
    expect(progressEvents.at(-1)?.percent).toBe(100);
    expect(progressEvents.at(-1)?.receivedBytes).toBe(payload.length);
  });
});
