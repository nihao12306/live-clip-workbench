import { describe, expect, it, vi } from "vitest";
import type { AppSettings } from "../src/shared/types";
import type { SettingsService } from "../src/main/settings";
import {
  isPrivateLanIp,
  parseMacOsMountOutput,
  parseMacRouteInterface,
  parseShareRemoteUrl,
  parseWindowsNetUseOutput,
  sanitizeShareRemoteUrlForStorage,
  ShareStorageService,
} from "../src/main/share-storage";

function createFakeSettings(initial: Partial<AppSettings>): {
  service: SettingsService;
  state: AppSettings;
} {
  const state: AppSettings = {
    workspacePath: "/tmp/ws",
    feishuSyncPath: "",
    clipShareRootPath: "",
    clipShareRemoteUrl: "",
    feishuAppId: "",
    feishuUpdateFolderToken: "",
    ffmpegPath: "ffmpeg",
    ffprobePath: "ffprobe",
    deepseekBaseUrl: "https://api.deepseek.com",
    deepseekModel: "deepseek-flash",
    retentionDays: 14,
    hasApiKey: false,
    ...initial,
  };
  const service = {
    get: () => ({ ...state }),
    save: (patch: Partial<AppSettings>) => {
      Object.assign(state, patch);
      return { ...state };
    },
  } as unknown as SettingsService;
  return { service, state };
}

describe("share-storage URL & OS parsers", () => {
  it("parses smb://, Windows UNC, and bare host/share while stripping any password", () => {
    const withPass = parseShareRemoteUrl("smb://apple:MySecret123@192.168.12.2/切片");
    expect(withPass).not.toBeNull();
    expect(withPass?.host).toBe("192.168.12.2");
    expect(withPass?.port).toBe(445);
    expect(withPass?.shareName).toBe("切片");
    expect(withPass?.user).toBe("apple");
    expect(withPass?.macSmbUrl).toBe("smb://apple@192.168.12.2/%E5%88%87%E7%89%87");
    expect(withPass?.winUncPath).toBe("\\\\192.168.12.2\\切片");
    expect(withPass?.displayUrl).not.toContain("MySecret123");

    const sanitized = sanitizeShareRemoteUrlForStorage("smb://apple:secret@192.168.12.2/切片");
    expect(sanitized).not.toContain("secret");
    expect(sanitized).toContain("192.168.12.2");

    const fromUnc = parseShareRemoteUrl("\\\\192.168.12.2\\切片");
    expect(fromUnc?.host).toBe("192.168.12.2");
    expect(fromUnc?.shareName).toBe("切片");
    expect(fromUnc?.macSmbUrl).toBe("smb://192.168.12.2/%E5%88%87%E7%89%87");

    const fromBare = parseShareRemoteUrl("192.168.12.2/切片");
    expect(fromBare?.winUncPath).toBe("\\\\192.168.12.2\\切片");

    expect(parseShareRemoteUrl('smb://192.168.12.2/"bad')).toBeNull();
    expect(parseShareRemoteUrl("not-a-share")).toBeNull();
  });

  it("extracts SMB remote URL from macOS mount output for root and child paths", () => {
    const mountOut = [
      "/dev/disk3s1 on / (apfs, sealed, local, read-only)",
      "//apple@192.168.12.2/%E5%88%87%E7%89%87 on /Volumes/切片 (smbfs, nodev, nosuid, mounted by apple)",
    ].join("\n");
    expect(parseMacOsMountOutput(mountOut, "/Volumes/切片")).toContain("192.168.12.2/切片");
    expect(parseMacOsMountOutput(mountOut, "/Volumes/切片/2026-12/刘老师")).toContain(
      "192.168.12.2/切片",
    );
    expect(parseMacOsMountOutput(mountOut, "/Users/apple/Desktop")).toBeNull();
  });

  it("extracts UNC path from Windows net use output in both Chinese and English", () => {
    const zh = `本地名称          Z:\n远程名称          \\\\192.168.12.2\\切片\n资源类型          磁盘`;
    const en = `Local name        Z:\nRemote name       \\\\192.168.12.2\\切片\nResource type     Disk`;
    expect(parseWindowsNetUseOutput(zh)).toBe("\\\\192.168.12.2\\切片");
    expect(parseWindowsNetUseOutput(en)).toBe("\\\\192.168.12.2\\切片");
  });
});

describe("ShareStorageService", () => {
  it("auto-fills remoteUrl when directory is already mounted on macOS", async () => {
    const { service: settings, state } = createFakeSettings({
      clipShareRootPath: "/Volumes/切片",
      clipShareRemoteUrl: "",
    });
    const share = new ShareStorageService(settings, {
      platform: "darwin",
      checkPathAccess: () => ({ readable: true, writable: true }),
      detectVpnRouteHijack: async () => null,
      execCommand: vi.fn(async () => ({
        stdout: "//apple@192.168.12.2/%E5%88%87%E7%89%87 on /Volumes/切片 (smbfs, nodev)",
        stderr: "",
      })),
    });

    const res = await share.ensureConnected({ allowReconnect: true });
    expect(res.connected).toBe(true);
    expect(state.clipShareRemoteUrl).toBe("smb://apple@192.168.12.2/切片");
  });

  it("diagnoses VPN/network block immediately when TCP 445 is unreachable", async () => {
    const { service: settings } = createFakeSettings({
      clipShareRootPath: "/Volumes/切片",
      clipShareRemoteUrl: "smb://192.168.12.2/切片",
    });
    const execSpy = vi.fn();
    const share = new ShareStorageService(settings, {
      platform: "darwin",
      checkPathAccess: () => ({ readable: false, writable: false }),
      detectVpnRouteHijack: async () => null,
      probeTcpPort: vi.fn(async () => false),
      execCommand: execSpy,
    });

    const res = await share.ensureConnected({ allowReconnect: true });
    expect(res.connected).toBe(false);
    expect(res.reasonCode).toBe("unreachable");
    expect(res.message).toContain("192.168.12.2");
    expect(res.message).toContain("梯子");
    expect(execSpy).not.toHaveBeenCalled();
  });

  it("silently remounts dropped macOS share via osascript mount volume", async () => {
    const { service: settings } = createFakeSettings({
      clipShareRootPath: "/Volumes/切片",
      clipShareRemoteUrl: "smb://apple@192.168.12.2/切片",
    });
    let mounted = false;
    const execSpy = vi.fn(async (file: string, args: string[]) => {
      if (file === "osascript" && args[1]?.includes("mount volume")) {
        mounted = true;
      }
      return { stdout: "", stderr: "" };
    });
    const share = new ShareStorageService(settings, {
      platform: "darwin",
      checkPathAccess: () => ({ readable: mounted, writable: mounted }),
      detectVpnRouteHijack: async () => null,
      probeTcpPort: vi.fn(async () => true),
      execCommand: execSpy,
    });

    const res = await share.ensureConnected({ allowReconnect: true, requireWrite: true });
    expect(res.connected).toBe(true);
    expect(res.reconnected).toBe(true);
    expect(execSpy).toHaveBeenCalledWith(
      "osascript",
      ["-e", 'mount volume "smb://apple@192.168.12.2/%E5%88%87%E7%89%87"'],
      6_500,
    );
  });

  it("wakes red-X Windows mapped drive via net use /persistent:yes", async () => {
    const { service: settings } = createFakeSettings({
      clipShareRootPath: "Z:\\",
      clipShareRemoteUrl: "\\\\192.168.12.2\\切片",
    });
    let mounted = false;
    const execSpy = vi.fn(async (file: string) => {
      if (file === "net") mounted = true;
      return { stdout: "命令成功完成。", stderr: "" };
    });
    const share = new ShareStorageService(settings, {
      platform: "win32",
      checkPathAccess: () => ({ readable: mounted, writable: mounted }),
      probeTcpPort: vi.fn(async () => true),
      execCommand: execSpy,
    });

    const res = await share.ensureConnected({ allowReconnect: true });
    expect(res.connected).toBe(true);
    expect(res.reconnected).toBe(true);
    expect(execSpy).toHaveBeenCalledWith(
      "net",
      ["use", "Z:", "\\\\192.168.12.2\\切片", "/persistent:yes"],
      6_500,
    );
  });

  it("reports unreachable with VPN bypass hint when macOS returns -5014 despite TUN TCP connect", async () => {
    const { service: settings } = createFakeSettings({
      clipShareRootPath: "/Volumes/切片",
      clipShareRemoteUrl: "smb://administrator@192.168.12.2/切片",
    });
    const share = new ShareStorageService(settings, {
      platform: "darwin",
      checkPathAccess: () => ({ readable: false, writable: false }),
      detectVpnRouteHijack: async () => null,
      probeTcpPort: vi.fn(async () => true),
      execCommand: vi.fn(async () => {
        throw new Error('0:66: execution error: 发生“-5014”类型错误。 (-5014)');
      }),
    });

    const res = await share.ensureConnected({ allowReconnect: true, force: true });
    expect(res.connected).toBe(false);
    expect(res.reasonCode).toBe("unreachable");
    expect(res.message).toContain("梯子");
    expect(res.message).toContain("192.168.0.0/16");
  });

  it("reports auth_required with Keychain hint when credentials are missing", async () => {
    const { service: settings } = createFakeSettings({
      clipShareRootPath: "/Volumes/切片",
      clipShareRemoteUrl: "smb://192.168.12.2/切片",
    });
    const share = new ShareStorageService(settings, {
      platform: "darwin",
      checkPathAccess: () => ({ readable: false, writable: false }),
      detectVpnRouteHijack: async () => null,
      probeTcpPort: vi.fn(async () => true),
      execCommand: vi.fn(async () => {
        throw new Error("Command failed: timed out waiting for authentication");
      }),
    });

    const res = await share.ensureConnected({ allowReconnect: true, force: true });
    expect(res.connected).toBe(false);
    expect(res.reasonCode).toBe("auth_required");
    expect(res.message).toContain("钥匙串");
  });

  it("reports permission_denied when share is read-only and write is required", async () => {
    const { service: settings } = createFakeSettings({
      clipShareRootPath: "/Volumes/切片",
      clipShareRemoteUrl: "smb://192.168.12.2/切片",
    });
    const share = new ShareStorageService(settings, {
      platform: "darwin",
      checkPathAccess: () => ({ readable: true, writable: false }),
      detectVpnRouteHijack: async () => null,
    });

    const res = await share.ensureConnected({ allowReconnect: true, requireWrite: true });
    expect(res.connected).toBe(false);
    expect(res.reasonCode).toBe("permission_denied");
    expect(res.message).toContain("写入权限");
  });

  it("short-circuits immediately BEFORE touching /Volumes when macOS route shows utun VPN hijack", async () => {
    expect(isPrivateLanIp("192.168.12.2")).toBe(true);
    expect(isPrivateLanIp("8.8.8.8")).toBe(false);
    expect(parseMacRouteInterface("   route to: 192.168.12.2\n  interface: utun8\n")).toBe("utun8");

    const { service: settings } = createFakeSettings({
      clipShareRootPath: "/Volumes/切片",
      clipShareRemoteUrl: "smb://administrator@192.168.12.2/切片",
    });
    const pathSpy = vi.fn(() => ({ readable: true, writable: true }));
    const share = new ShareStorageService(settings, {
      platform: "darwin",
      checkPathAccess: pathSpy,
      detectVpnRouteHijack: async () => "utun8",
    });

    const res = await share.ensureConnected({ allowReconnect: true });
    expect(res.connected).toBe(false);
    expect(res.reasonCode).toBe("unreachable");
    expect(res.message).toContain("utun8");
    expect(res.message).toContain("192.168.0.0/16");
    // Must NEVER call checkPathAccess when utun is hijacking LAN IP!
    expect(pathSpy).not.toHaveBeenCalled();
  });

  it("force-unmounts a zombie-hung macOS SMB mount before remounting cleanly", async () => {
    const { service: settings } = createFakeSettings({
      clipShareRootPath: "/Volumes/切片",
      clipShareRemoteUrl: "smb://apple@192.168.12.2/切片",
    });
    let remounted = false;
    const execSpy = vi.fn(async (file: string, args: string[]) => {
      if (file === "route") return { stdout: "  interface: en0\n", stderr: "" };
      if (file === "osascript" && args[1]?.includes("mount volume")) remounted = true;
      return { stdout: "", stderr: "" };
    });
    const share = new ShareStorageService(settings, {
      platform: "darwin",
      checkPathAccess: () => (remounted ? { readable: true, writable: true } : { readable: false, writable: false, hung: true }),
      detectVpnRouteHijack: async () => null,
      probeTcpPort: vi.fn(async () => true),
      execCommand: execSpy,
    });

    const res = await share.ensureConnected({ allowReconnect: true, force: true });
    expect(res.connected).toBe(true);
    expect(execSpy).toHaveBeenCalledWith("diskutil", ["unmount", "force", "/Volumes/切片"], 4_000);
    expect(execSpy).toHaveBeenCalledWith(
      "osascript",
      ["-e", 'mount volume "smb://apple@192.168.12.2/%E5%88%87%E7%89%87"'],
      6_500,
    );
  });
});
