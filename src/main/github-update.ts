import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { UpdateDownloadProgress, UpdateInfo } from "../shared/types";
import { compareUpdateVersions } from "../shared/update-publish";
import { updatePlatformLabel, type SupportedUpdatePlatform } from "../shared/update";

export const GITHUB_UPDATE_REPOSITORY = "nihao12306/live-clip-workbench";
export const GITHUB_LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_UPDATE_REPOSITORY}/releases/latest`;
export const GITHUB_RELEASES_PAGE_URL = `https://github.com/${GITHUB_UPDATE_REPOSITORY}/releases/latest`;

interface ReleaseAsset {
  id?: number;
  name?: string;
  state?: string;
  size?: number;
  digest?: string;
  browser_download_url?: string;
}

interface Release {
  tag_name?: string;
  html_url?: string;
  draft?: boolean;
  prerelease?: boolean;
  body?: string | null;
  assets?: ReleaseAsset[];
}

export interface GithubUpdate {
  info: UpdateInfo;
  download?: { url: string; name: string; size: number; sha256?: string };
}

export interface CheckGithubUpdateOptions {
  runningUnderARM64Translation?: boolean;
}

export function resolveEffectiveArchitecture(
  platform: SupportedUpdatePlatform,
  architecture: string,
  runningUnderARM64Translation = false,
): string {
  if (platform === "darwin" && runningUnderARM64Translation) {
    return "arm64";
  }
  return architecture;
}

export function buildPlatformInstallHint(platform: SupportedUpdatePlatform): string {
  return platform === "win32"
    ? "如遇 Windows 蓝色安全提示，请点「更多信息 → 仍要运行」继续覆盖安装。"
    : "下载完成后会自动打开安装包，请将「直播切片工作台」拖入「应用程序」覆盖旧版；如提示无法验证开发者，右键点「打开」即可。";
}

export async function downloadGithubUpdate(
  download: NonNullable<GithubUpdate["download"]>,
  updatesDirectory: string,
  request: (url: string, init: RequestInit) => Promise<Response>,
  onProgress?: (progress: UpdateDownloadProgress) => void,
): Promise<string> {
  const { url, name, size, sha256 } = download;
  await fs.mkdir(updatesDirectory, { recursive: true });
  const directory = await fs.mkdtemp(path.join(updatesDirectory, "github-"));
  const installerPath = path.join(directory, name);
  try {
    onProgress?.({ fileName: name, receivedBytes: 0, totalBytes: size, percent: 0 });
    const response = await request(url, {
      credentials: "omit",
      redirect: "follow",
      signal: AbortSignal.timeout(15 * 60_000),
    });
    if (!response.ok || !response.body) {
      throw new Error(`下载安装包失败（HTTP ${response.status}），可点击「浏览器下载」手动获取`);
    }
    const hash = createHash("sha256");
    let received = 0;
    let lastEmitAt = 0;
    let lastPercent = 0;
    const verifyAndTrack = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        if (size > 0 && received > size) {
          return done(new Error("安装包大小超出预期，请重试或改用「浏览器下载」"));
        }
        hash.update(chunk);
        const now = Date.now();
        const percent = size > 0 ? Math.min(99, Math.floor((received / size) * 100)) : 0;
        if (onProgress && (percent !== lastPercent || now - lastEmitAt >= 200)) {
          lastEmitAt = now;
          lastPercent = percent;
          onProgress({ fileName: name, receivedBytes: received, totalBytes: size, percent });
        }
        done(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>),
      verifyAndTrack,
      createWriteStream(installerPath, { flags: "wx" }),
    );
    if (size > 0 && received !== size) {
      throw new Error("安装包下载不完整（网络中断），请重试或改用「浏览器下载」");
    }
    if (sha256 && hash.digest("hex") !== sha256) {
      throw new Error("安装包完整性校验失败，请重试或改用「浏览器下载」");
    }
    onProgress?.({ fileName: name, receivedBytes: received, totalBytes: size || received, percent: 100 });
    return installerPath;
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true });
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new Error("应用内下载超时（网络较慢或连接中断），建议点击「浏览器下载」获取安装包");
    }
    throw error;
  }
}

export async function checkGithubUpdate(
  currentVersion: string,
  platform: SupportedUpdatePlatform,
  architecture: string,
  request: (url: string, init: RequestInit) => Promise<Response>,
  options?: CheckGithubUpdateOptions,
): Promise<GithubUpdate> {
  const effectiveArch = resolveEffectiveArchitecture(
    platform,
    architecture,
    Boolean(options?.runningUnderARM64Translation),
  );
  const info: UpdateInfo = {
    currentVersion,
    platform,
    architecture: effectiveArch,
    source: "github",
    available: false,
    releaseUrl: GITHUB_RELEASES_PAGE_URL,
    installHint: buildPlatformInstallHint(platform),
    message: "",
  };
  try {
    const response = await request(GITHUB_LATEST_RELEASE_API, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "live-clip-workbench" },
      credentials: "omit",
      redirect: "follow",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 404) {
      return { info: { ...info, message: "GitHub 暂无正式发布版本" } };
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const release: Release = await response.json();
    const tag = release.tag_name;
    if (release.draft !== false || release.prerelease !== false || !tag || !/^v?\d+\.\d+\.\d+$/.test(tag)) {
      throw new Error("正式版本信息无效");
    }
    const releaseUrl = typeof release.html_url === "string" && release.html_url.startsWith("https://github.com/")
      ? release.html_url
      : `https://github.com/${GITHUB_UPDATE_REPOSITORY}/releases/tag/${tag}`;
    const version = tag.replace(/^v/, "");
    if (compareUpdateVersions(version, currentVersion) <= 0) {
      return {
        info: {
          ...info,
          releaseUrl,
          message: `当前 ${updatePlatformLabel(platform)} 版本已是最新版本（${currentVersion}）`,
        },
      };
    }

    const platformName = platform === "darwin" ? "mac" : "win";
    const extension = platform === "darwin" ? "dmg" : "exe";
    const name = `live-clip-workbench-${version}-${platformName}-${effectiveArch}.${extension}`;
    const expectedUrl = `https://github.com/${GITHUB_UPDATE_REPOSITORY}/releases/download/${tag}/${name}`;
    const supportedArch = effectiveArch === "x64" || effectiveArch === "arm64";
    const asset = supportedArch
      ? release.assets?.find((candidate) => candidate?.name === name)
      : undefined;
    const sha256 = asset && typeof asset.digest === "string"
      ? /^sha256:([0-9a-f]{64})$/i.exec(asset.digest)?.[1]?.toLowerCase()
      : undefined;
    const notes = typeof release.body === "string" ? release.body.trim().slice(0, 600) : undefined;
    if (
      !asset ||
      asset.state !== "uploaded" ||
      asset.browser_download_url !== expectedUrl ||
      typeof asset.id !== "number" ||
      !Number.isSafeInteger(asset.id) ||
      asset.id <= 0 ||
      typeof asset.size !== "number" ||
      !Number.isSafeInteger(asset.size) ||
      asset.size <= 0
    ) {
      return {
        info: {
          ...info,
          available: true,
          version,
          releaseUrl,
          notes,
          message: `发现新版本 ${version}，暂未找到当前架构（${platformName}-${effectiveArch}）的直链包，可点「浏览器下载」前往发版页查看`,
        },
      };
    }

    const rosettaNote = platform === "darwin" && options?.runningUnderARM64Translation
      ? "（已自动为您匹配 Apple 芯片原生版）"
      : "";

    return {
      info: {
        ...info,
        available: true,
        version,
        releaseUrl,
        githubAssetId: asset.id,
        installerFileName: asset.name,
        installerSize: asset.size,
        notes,
        message: `发现新版本 ${version}${rosettaNote}`,
      },
      download: { url: expectedUrl, name, size: asset.size, sha256 },
    };
  } catch (error) {
    return {
      info: {
        ...info,
        message: `检查更新失败（${error instanceof Error ? error.message : String(error)}），可直接点「浏览器下载」前往 GitHub 发版页`,
      },
    };
  }
}
