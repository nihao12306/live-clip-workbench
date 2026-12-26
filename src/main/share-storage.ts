import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import type { ShareConnectionStatus } from "../shared/types";
import type { SettingsService } from "./settings";

const execFileAsync = promisify(execFile);

export interface ParsedShareUrl {
  host: string;
  port: number;
  shareName: string;
  user?: string;
  /** Safe display URL (no password ever stored). */
  displayUrl: string;
  /** Properly percent-encoded smb:// URL for macOS mount volume. */
  macSmbUrl: string;
  /** Standard Windows UNC path (\\host\share). */
  winUncPath: string;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isValidHost(host: string): boolean {
  return /^[a-zA-Z0-9._-]+$/.test(host) && !host.startsWith("-") && host.length <= 253;
}

/**
 * Parses a user-provided or OS-detected SMB share address into normalized,
 * injection-safe macOS & Windows representations.
 * Any accidentally pasted password (e.g. smb://user:pass@host/share) is stripped immediately.
 */
export function parseShareRemoteUrl(rawInput: string, platform: NodeJS.Platform = process.platform): ParsedShareUrl | null {
  const raw = String(rawInput || "").trim();
  if (!raw) return null;

  let normalized = raw;
  // Normalize Windows UNC \\host\share or //host/share or bare host/share into smb://...
  if (/^\\\\/.test(normalized)) {
    normalized = `smb://${normalized.slice(2).replace(/\\/g, "/")}`;
  } else if (/^\/\//.test(normalized)) {
    normalized = `smb:${normalized}`;
  } else if (/^cifs:\/\//i.test(normalized)) {
    normalized = `smb://${normalized.slice(7)}`;
  } else if (!/^smb:\/\//i.test(normalized)) {
    if (/^[a-zA-Z0-9._-]+(?:[\\/][^\\/]+)+/.test(normalized)) {
      normalized = `smb://${normalized.replace(/\\/g, "/")}`;
    } else {
      return null;
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }

  const host = parsed.hostname.trim();
  if (!host || !isValidHost(host)) return null;

  const port = parsed.port ? Number(parsed.port) : 445;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;

  const segments = parsed.pathname
    .split("/")
    .map((seg) => safeDecodeURIComponent(seg).trim())
    .filter(Boolean);
  const shareName = segments[0];
  if (!shareName || shareName === "." || shareName === ".." || /["'`\r\n\\]/.test(shareName)) {
    return null;
  }

  const rawUser = parsed.username ? safeDecodeURIComponent(parsed.username).trim() : "";
  const user = rawUser && !/["'`\r\n\\/@:]/.test(rawUser) ? rawUser : undefined;

  const encodedShare = encodeURIComponent(shareName);
  const encodedUser = user ? `${encodeURIComponent(user)}@` : "";
  const portSuffix = port !== 445 ? `:${port}` : "";

  const macSmbUrl = `smb://${encodedUser}${host}${portSuffix}/${encodedShare}`;
  const displayUrl =
    platform === "win32"
      ? `\\\\${host}\\${shareName}`
      : `smb://${user ? `${user}@` : ""}${host}${portSuffix}/${shareName}`;
  const winUncPath = `\\\\${host}\\${shareName}`;

  return {
    host,
    port,
    shareName,
    user,
    displayUrl,
    macSmbUrl,
    winUncPath,
  };
}

/**
 * Strips any accidental password from a share address before saving to settings.
 */
export function sanitizeShareRemoteUrlForStorage(rawInput: string, platform: NodeJS.Platform = process.platform): string {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed) return "";
  const parsed = parseShareRemoteUrl(trimmed, platform);
  if (!parsed) {
    // Strip user:pass@ pattern defensively even for unparseable text
    return trimmed.replace(/(smb:\/\/[^/@:\s]+):[^@\s]+@/i, "$1@");
  }
  return parsed.displayUrl;
}

/**
 * Parses macOS `mount` command output to find the SMB remote URL backing a local mount path.
 */
export function parseMacOsMountOutput(mountOutput: string, targetPath: string): string | null {
  const resolvedTarget = path.posix.resolve(targetPath);
  const lines = String(mountOutput || "").split(/\r?\n/);
  let bestMatch: { mountPoint: string; remote: string } | null = null;

  for (const line of lines) {
    const match = /^(\/\/.+?)\s+on\s+(.+?)\s+\(([^)]+)\)\s*$/.exec(line.trim());
    if (!match) continue;
    const [, rawSource, rawMountPoint, rawOpts] = match;
    if (!/\bsmbfs\b/i.test(rawOpts)) continue;

    const mountPoint = path.posix.resolve(rawMountPoint);
    const isSameOrChild =
      resolvedTarget === mountPoint || resolvedTarget.startsWith(`${mountPoint}/`);
    if (!isSameOrChild) continue;

    const parsed = parseShareRemoteUrl(rawSource, "darwin");
    if (!parsed) continue;
    if (!bestMatch || mountPoint.length > bestMatch.mountPoint.length) {
      bestMatch = { mountPoint, remote: parsed.displayUrl };
    }
  }

  return bestMatch?.remote ?? null;
}

/**
 * Parses Windows `net use Z:` output (English & Simplified Chinese) to extract `\\host\share`.
 */
export function parseWindowsNetUseOutput(output: string): string | null {
  const lines = String(output || "").split(/\r?\n/);
  for (const line of lines) {
    const match = /(?:Remote name|远程名称)\s+(\\\\[^\s]+)/i.exec(line.trim());
    if (match?.[1]) {
      const parsed = parseShareRemoteUrl(match[1]);
      return parsed ? parsed.winUncPath : match[1].trim();
    }
  }
  return null;
}

export function isPrivateLanIp(host: string): boolean {
  const h = String(host || "").trim();
  return (
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(h) ||
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) ||
    /^172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(h)
  );
}

/**
 * Extracts outbound interface name (e.g. `en0`, `utun8`) from macOS `route -n get <host>` output.
 */
export function parseMacRouteInterface(routeOutput: string): string | null {
  const m = /^\s*interface:\s*(\S+)/m.exec(String(routeOutput || ""));
  return m?.[1]?.trim() || null;
}

export interface PathAccessResult {
  readable: boolean;
  writable: boolean;
  hung?: boolean;
}

export interface ShareStorageDeps {
  platform: NodeJS.Platform;
  checkPathAccess: (
    dirPath: string,
    requireWrite: boolean,
  ) => PathAccessResult | Promise<PathAccessResult>;
  probeTcpPort: (host: string, port: number, timeoutMs: number) => Promise<boolean>;
  detectVpnRouteHijack: (host: string) => Promise<string | null>;
  execCommand: (
    file: string,
    args: string[],
    timeoutMs: number,
  ) => Promise<{ stdout: string; stderr: string }>;
  now: () => number;
}

/**
 * Non-blocking isolated directory probe!
 * On macOS/Linux, runs `/bin/ls` in a short-lived child process with a hard 2.5s timeout so a
 * kernel-frozen zombie SMB mount NEVER blocks Electron's main thread or libuv's threadpool.
 */
async function defaultCheckPathAccess(
  dirPath: string,
  requireWrite: boolean,
): Promise<PathAccessResult> {
  if (!dirPath) return { readable: false, writable: false };

  if (process.platform !== "win32") {
    try {
      await execFileAsync("/bin/ls", ["-1", "-A", dirPath], {
        timeout: 2_500,
        maxBuffer: 2 * 1024 * 1024,
      });
    } catch (err: any) {
      if (err?.killed || err?.signal === "SIGTERM" || err?.code === "ETIMEDOUT") {
        return { readable: false, writable: false, hung: true };
      }
      return { readable: false, writable: false };
    }
    if (!requireWrite) {
      return { readable: true, writable: true };
    }
    try {
      await execFileAsync("/bin/test", ["-w", dirPath], { timeout: 1_500 });
      return { readable: true, writable: true };
    } catch {
      return { readable: true, writable: false };
    }
  }

  // Windows: async readdir raced against 2.5s timeout so offline mapped drives never freeze the UI
  const checkWin = async (): Promise<PathAccessResult> => {
    try {
      await fs.promises.readdir(dirPath);
      if (!requireWrite) return { readable: true, writable: true };
      try {
        await fs.promises.access(dirPath, fs.constants.W_OK);
        return { readable: true, writable: true };
      } catch {
        return { readable: true, writable: false };
      }
    } catch {
      return { readable: false, writable: false };
    }
  };
  return Promise.race([
    checkWin(),
    new Promise<PathAccessResult>((resolve) =>
      setTimeout(() => resolve({ readable: false, writable: false, hung: true }), 2_500),
    ),
  ]);
}

function defaultProbeTcpPort(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host, port });
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function defaultExecCommand(
  file: string,
  args: string[],
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync(file, args, {
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 2 * 1024 * 1024,
  });
  return { stdout: String(stdout || ""), stderr: String(stderr || "") };
}

export interface EnsureShareOptions {
  allowReconnect?: boolean;
  force?: boolean;
  requireWrite?: boolean;
  remoteUrlOverride?: string;
}

export class ShareStorageService {
  private readonly deps: ShareStorageDeps;
  private inFlight: Promise<ShareConnectionStatus> | null = null;
  private lastFailedAt = 0;
  private lastFailedStatus: ShareConnectionStatus | null = null;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private readonly failureCooldownMs = 10_000;

  constructor(
    private readonly settings: SettingsService,
    deps?: Partial<ShareStorageDeps>,
  ) {
    const platform = deps?.platform ?? process.platform;
    const execCommand = deps?.execCommand ?? defaultExecCommand;
    this.deps = {
      platform,
      checkPathAccess: deps?.checkPathAccess ?? defaultCheckPathAccess,
      probeTcpPort: deps?.probeTcpPort ?? defaultProbeTcpPort,
      detectVpnRouteHijack:
        deps?.detectVpnRouteHijack ??
        (async (host: string) => {
          if (platform !== "darwin" || !isPrivateLanIp(host)) return null;
          try {
            const { stdout } = await defaultExecCommand("route", ["-n", "get", host], 1_500);
            const iface = parseMacRouteInterface(stdout);
            return iface && /^utun\d+$/i.test(iface) ? iface : null;
          } catch {
            return null;
          }
        }),
      execCommand,
      now: deps?.now ?? (() => Date.now()),
    };
  }

  async detectRemoteUrl(localPath: string): Promise<string> {
    const trimmed = String(localPath || "").trim();
    if (!trimmed) return "";

    if (/^\\\\[^\\]+\\[^\\]+/.test(trimmed)) {
      const parsed = parseShareRemoteUrl(trimmed);
      return parsed ? parsed.winUncPath : "";
    }

    if (this.deps.platform === "darwin") {
      try {
        const { stdout } = await this.deps.execCommand("mount", [], 3_000);
        return parseMacOsMountOutput(stdout, trimmed) ?? "";
      } catch {
        return "";
      }
    }

    if (this.deps.platform === "win32") {
      const driveMatch = /^([A-Za-z]:)/.exec(trimmed);
      if (!driveMatch) return "";
      try {
        const { stdout } = await this.deps.execCommand("net", ["use", driveMatch[1]!], 3_000);
        return parseWindowsNetUseOutput(stdout) ?? "";
      } catch {
        return "";
      }
    }

    return "";
  }

  async getStatus(): Promise<ShareConnectionStatus> {
    return this.ensureConnected({ allowReconnect: false });
  }

  /** Lightweight non-blocking heartbeat (every 90s) that NEVER freezes on zombie SMB mounts. */
  startKeepAlive(intervalMs = 90_000): void {
    this.stopKeepAlive();
    this.keepAliveTimer = setInterval(() => {
      const rootPath = String(this.settings.get().clipShareRootPath ?? "").trim();
      if (!rootPath) return;
      void this.ensureConnected({ allowReconnect: true, force: false }).catch(() => undefined);
    }, intervalMs);
    this.keepAliveTimer.unref?.();
  }

  /** Fast 5ms macOS route check: detects when Shadowrocket / Clash TUN (`utun*`) hijacks a private LAN IP. */
  private async detectMacVpnHijack(host: string): Promise<string | null> {
    if (this.deps.platform !== "darwin" || !isPrivateLanIp(host)) return null;
    try {
      return await this.deps.detectVpnRouteHijack(host);
    } catch {
      return null;
    }
  }

  stopKeepAlive(): void {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  async reconnect(remoteUrlOverride?: string): Promise<ShareConnectionStatus> {
    if (remoteUrlOverride !== undefined) {
      const cleaned = sanitizeShareRemoteUrlForStorage(remoteUrlOverride, this.deps.platform);
      this.settings.save({ clipShareRemoteUrl: cleaned });
    }
    return this.ensureConnected({
      allowReconnect: true,
      force: true,
      remoteUrlOverride,
    });
  }

  async ensureConnected(options: EnsureShareOptions = {}): Promise<ShareConnectionStatus> {
    const {
      allowReconnect = true,
      force = false,
      requireWrite = false,
      remoteUrlOverride,
    } = options;

    if (this.inFlight) {
      return this.inFlight;
    }

    const run = this.doEnsureConnected({
      allowReconnect,
      force,
      requireWrite,
      remoteUrlOverride,
    }).finally(() => {
      this.inFlight = null;
    });

    this.inFlight = run;
    return run;
  }

  private async doEnsureConnected(options: EnsureShareOptions): Promise<ShareConnectionStatus> {
    const current = this.settings.get();
    const rootPath = String(current.clipShareRootPath ?? "").trim();
    let remoteUrl = sanitizeShareRemoteUrlForStorage(
      options.remoteUrlOverride !== undefined
        ? options.remoteUrlOverride
        : String(current.clipShareRemoteUrl ?? ""),
      this.deps.platform,
    );

    if (!rootPath) {
      return {
        configured: false,
        connected: false,
        rootPath: "",
        remoteUrl,
        reasonCode: "not_configured",
        message: "尚未设置成片共享盘根目录",
      };
    }

    // 0. Instant macOS VPN/TUN hijack guard (5ms): BEFORE touching `/Volumes/...`!
    // Prevents zombie kernel SMB mounts hijacked by Shadowrocket/Clash `utun*` from freezing the UI!
    let candidateRemote = remoteUrl;
    if (!candidateRemote && this.deps.platform === "darwin" && rootPath.startsWith("/Volumes/")) {
      const detected = await this.detectRemoteUrl(rootPath);
      if (detected) candidateRemote = detected;
    }
    const candidateParsed = candidateRemote ? parseShareRemoteUrl(candidateRemote, this.deps.platform) : null;
    if (candidateParsed && this.deps.platform === "darwin") {
      const hijackedIface = await this.detectMacVpnHijack(candidateParsed.host);
      if (hijackedIface) {
        const status: ShareConnectionStatus = {
          configured: true,
          connected: false,
          rootPath,
          remoteUrl: candidateRemote,
          reasonCode: "unreachable",
          message: `共享盘主机 ${candidateParsed.host} 正被代理虚拟网卡（${hijackedIface}）拦截导致假死；请在 Shadowrocket/代理软件里把 192.168.0.0/16 设为直连（或关掉增强/TUN 模式）后点「重新连接」。`,
        };
        this.recordFailure(status);
        return status;
      }
    }

    // 1. Non-blocking isolated path health check (2.5s hard cap, NEVER freezes main thread!).
    const direct = await this.deps.checkPathAccess(rootPath, Boolean(options.requireWrite));
    if (direct.readable) {
      this.lastFailedAt = 0;
      this.lastFailedStatus = null;

      // Opportunistically auto-fill remoteUrl if not saved yet so future reconnects are zero-config.
      if (!remoteUrl) {
        const detected = candidateRemote || (await this.detectRemoteUrl(rootPath));
        if (detected) {
          remoteUrl = detected;
          try {
            this.settings.save({ clipShareRemoteUrl: detected });
          } catch {
            // Non-fatal; directory is already live.
          }
        }
      }

      if (options.requireWrite && !direct.writable) {
        return {
          configured: true,
          connected: false,
          rootPath,
          remoteUrl,
          reasonCode: "permission_denied",
          message: `共享盘已连接，但当前账号对「${rootPath}」没有写入权限，请检查共享文件夹权限。`,
        };
      }

      return {
        configured: true,
        connected: true,
        rootPath,
        remoteUrl,
        reasonCode: "ok",
        message: "共享盘已连接",
      };
    }

    // If rootPath itself is a Windows UNC path (\\host\share\...), we can derive remoteUrl automatically.
    if (!remoteUrl && /^\\\\[^\\]+\\[^\\]+/.test(rootPath)) {
      remoteUrl = sanitizeShareRemoteUrlForStorage(rootPath);
    } else if (!remoteUrl && candidateRemote) {
      remoteUrl = candidateRemote;
    }

    if (!options.allowReconnect) {
      return {
        configured: true,
        connected: false,
        rootPath,
        remoteUrl,
        reasonCode: direct.hung ? "unreachable" : "mount_failed",
        message: direct.hung
          ? "共享盘当前处于挂起无响应状态（常见于代理拦截或休眠断网），点「重新连接」将自动清理旧挂载并重连。"
          : remoteUrl
            ? "共享盘当前未连接，点击「重新连接」或刷新排期时将自动重连。"
            : "未检测到共享盘目录（可能因电脑休眠已断开），请在「本地设置」填写共享盘网络地址以开启自动重连。",
      };
    }

    // Respect brief failure cooldown for passive background checks so UI never lags.
    if (
      !options.force &&
      this.lastFailedStatus &&
      this.deps.now() - this.lastFailedAt < this.failureCooldownMs
    ) {
      return this.lastFailedStatus;
    }

    if (!remoteUrl) {
      const status: ShareConnectionStatus = {
        configured: true,
        connected: false,
        rootPath,
        remoteUrl: "",
        reasonCode: "mount_failed",
        message:
          "未检测到共享盘目录（可能因休眠已断开），请在「本地设置」填写共享盘网络地址（如 smb://192.168.12.2/切片），之后即可自动重连。",
      };
      this.recordFailure(status);
      return status;
    }

    const parsed = parseShareRemoteUrl(remoteUrl, this.deps.platform);
    if (!parsed) {
      const status: ShareConnectionStatus = {
        configured: true,
        connected: false,
        rootPath,
        remoteUrl,
        reasonCode: "mount_failed",
        message: `共享盘网络地址格式不正确（${remoteUrl}），请填写如 smb://192.168.12.2/切片 或 \\\\192.168.12.2\\切片。`,
      };
      this.recordFailure(status);
      return status;
    }

    // 2. Fast TCP probe on SMB port 445 (2.5s) to diagnose VPN/Wi-Fi issues immediately.
    const reachable = await this.deps.probeTcpPort(parsed.host, parsed.port, 2_500);
    if (!reachable) {
      const status: ShareConnectionStatus = {
        configured: true,
        connected: false,
        rootPath,
        remoteUrl,
        reasonCode: "unreachable",
        message: `连不上共享盘主机 ${parsed.host}，大概率是梯子拦截了内网或未连办公室 Wi-Fi；请把 192.168.0.0/16 加入梯子直连后重试。`,
      };
      this.recordFailure(status);
      return status;
    }

    // 3. Host is reachable — if previous mount was zombie-hung on macOS, force-eject it cleanly first!
    let mountErrorText = "";
    try {
      if (this.deps.platform === "darwin") {
        if (direct.hung && rootPath.startsWith("/Volumes/")) {
          await this.deps.execCommand("diskutil", ["unmount", "force", rootPath], 4_000).catch(() => undefined);
        }
        await this.deps.execCommand(
          "osascript",
          ["-e", `mount volume "${parsed.macSmbUrl}"`],
          6_500,
        );
      } else if (this.deps.platform === "win32") {
        const driveMatch = /^([A-Za-z]:)/.exec(rootPath);
        const args = driveMatch
          ? ["use", driveMatch[1]!, parsed.winUncPath, "/persistent:yes"]
          : ["use", parsed.winUncPath];
        await this.deps.execCommand("net", args, 6_500);
      }
    } catch (err) {
      mountErrorText = err instanceof Error ? err.message : String(err);
      const stderr = (err as { stderr?: string })?.stderr;
      if (stderr) mountErrorText = `${mountErrorText}\n${stderr}`;
    }

    // 4. Re-check path accessibility after mount attempt.
    const after = await this.deps.checkPathAccess(rootPath, Boolean(options.requireWrite));
    if (after.readable) {
      this.lastFailedAt = 0;
      this.lastFailedStatus = null;
      if (options.requireWrite && !after.writable) {
        return {
          configured: true,
          connected: false,
          rootPath,
          remoteUrl,
          reasonCode: "permission_denied",
          message: `共享盘已重连，但当前账号对「${rootPath}」没有写入权限，请检查共享文件夹权限。`,
        };
      }
      return {
        configured: true,
        connected: true,
        reconnected: true,
        rootPath,
        remoteUrl,
        reasonCode: "ok",
        message: "已自动重连共享盘",
      };
    }

    const isNetworkOrVpnBlocked =
      /(?:-5014|-5023|-35|EHOSTUNREACH|ENETUNREACH|ECONNRESET|system error 53|system error 67|system error 1231|系统错误 53|系统错误 67|找不到网络路径|找不到网络名)/i.test(
        mountErrorText,
      );

    if (isNetworkOrVpnBlocked) {
      const status: ShareConnectionStatus = {
        configured: true,
        connected: false,
        rootPath,
        remoteUrl,
        reasonCode: "unreachable",
        message: `连不上共享盘主机 ${parsed.host}（若当前开着梯子/代理，局域网流量可能被虚拟网卡拦截）；请把 192.168.0.0/16 加入梯子直连规则（或暂时关闭梯子）后重试。`,
      };
      this.recordFailure(status);
      return status;
    }

    const isAuthOrTimeout =
      /(?:auth|password|credential|1326|86|error 5|denied|timed out|killed|密码|凭据|拒绝访问|用户)/i.test(
        mountErrorText,
      );

    if (isAuthOrTimeout) {
      const hint =
        this.deps.platform === "win32"
          ? `已连上主机 ${parsed.host}，但需要首次验证共享盘账号密码；请在文件资源管理器打开 ${parsed.winUncPath} 并勾选「记住我的凭据」，之后工作台即可自动重连。`
          : `已连上主机 ${parsed.host}，但需要首次验证共享盘账号密码；请在访达（前往 → 连接服务器 → ${parsed.macSmbUrl}）连一次并勾选「在我的钥匙串中记住此密码」，之后工作台即可自动重连。`;
      const status: ShareConnectionStatus = {
        configured: true,
        connected: false,
        rootPath,
        remoteUrl,
        reasonCode: "auth_required",
        message: hint,
      };
      this.recordFailure(status);
      return status;
    }

    const status: ShareConnectionStatus = {
      configured: true,
      connected: false,
      rootPath,
      remoteUrl,
      reasonCode: "mount_failed",
      message: `自动挂载共享盘失败（若开着梯子请先把 192.168.0.0/16 设为直连）；也可在系统里手动连接一次 ${parsed.displayUrl} 后再点重试。`,
    };
    this.recordFailure(status);
    return status;
  }

  private recordFailure(status: ShareConnectionStatus): void {
    this.lastFailedAt = this.deps.now();
    this.lastFailedStatus = status;
  }
}
