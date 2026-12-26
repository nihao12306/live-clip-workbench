import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { TeacherBeautyParams } from "../shared/jianying-review";

export interface JianyingMcpEndpointSpec {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/**
 * Locate the official local `jianying-mcp` server entrypoint on macOS or Windows.
 * Uses `process.execPath` with `ELECTRON_RUN_AS_NODE=1` when no standalone `node` is on PATH.
 */
export function resolveJianyingMcpEndpoint(): JianyingMcpEndpointSpec | null {
  const home = os.homedir();
  const configFiles = [
    path.join(home, ".gemini", "config", "mcp_config.json"),
    path.join(home, ".gemini", "antigravity", "mcp_config.json"),
    path.join(home, ".cursor", "mcp.json"),
  ];

  for (const cfgPath of configFiles) {
    try {
      if (!fs.existsSync(cfgPath)) continue;
      const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as {
        mcpServers?: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }>;
      };
      const entry = raw.mcpServers?.jianying;
      if (entry?.command && Array.isArray(entry.args) && entry.args.length > 0) {
        const scriptArg = entry.args.find((a) => a.endsWith(".cjs") || a.endsWith(".js"));
        if (!scriptArg || fs.existsSync(scriptArg)) {
          const cmdExists = entry.command === "node" || fs.existsSync(entry.command);
          if (cmdExists) {
            return { command: entry.command, args: entry.args, env: entry.env };
          }
          if (scriptArg && fs.existsSync(scriptArg)) {
            return {
              command: process.execPath,
              args: [scriptArg],
              env: { ...(entry.env || {}), ELECTRON_RUN_AS_NODE: "1" },
            };
          }
        }
      }
    } catch {
      // Ignore malformed MCP config
    }
  }

  const defaultScripts = [
    path.join(home, ".local", "jianying-mcp", "bin", "jianying-mcp.cjs"),
    path.join(home, "AppData", "Roaming", "jianying-mcp", "bin", "jianying-mcp.cjs"),
    path.join(home, "AppData", "Local", "jianying-mcp", "bin", "jianying-mcp.cjs"),
  ];
  for (const script of defaultScripts) {
    if (fs.existsSync(script)) {
      return {
        command: process.execPath,
        args: [script],
        env: { ELECTRON_RUN_AS_NODE: "1" },
      };
    }
  }
  return null;
}

export function buildJianyingBeautyOnlyPrompt(
  params: TeacherBeautyParams,
  teacherName?: string,
): string {
  const lines = [
    `请对导入的这支 1080×1920 竖屏口播底片仅执行「人像美颜」处理（${teacherName || "老师"}）：`,
    "【硬性要求】",
    "1. 严格保持原分辨率 1080×1920、原帧率、原音频与原片时长完全不变，不要裁剪画面、不要添加任何字幕/贴纸/滤镜/转场/背景音乐。",
    "2. 按以下精确绝对数值设置人像美颜：",
    `- 磨皮：${Math.round(params.smooth ?? 20)}`,
    `- 美白：${Math.round(params.whiten ?? 18)}`,
    `- 匀肤：${Math.round(params.even_skin ?? 28)}`,
    `- 丰盈：${Math.round(params.plump ?? 12)}`,
    `- 祛斑祛痘：${Math.round(params.remove_blemish ?? 20)}`,
    `- 祛法令纹：${Math.round(params.remove_nasolabial ?? 18)}`,
    `- 祛黑眼圈：${Math.round(params.remove_dark_circles ?? 22)}`,
    `- 肤色：档位 ${Math.round(params.skin_tone_preset ?? 1)}，冷暖 ${Math.round(params.skin_tone_temp ?? 0)}，程度 ${Math.round(params.skin_tone_intensity ?? 35)}`,
  ];
  if (params.face_shape_enabled !== false) {
    const shapes: string[] = [];
    if (typeof params.slim_face === "number" && params.slim_face > 0) shapes.push(`瘦脸 ${Math.round(params.slim_face)}`);
    if (typeof params.big_eye === "number" && params.big_eye > 0) shapes.push(`大眼 ${Math.round(params.big_eye)}`);
    if (shapes.length > 0) {
      lines.push(`- 脸型微调：${shapes.join("、")}`);
    }
  }
  lines.push("3. 设置完成后保持工程停留在草稿状态，等待后续导出。");
  return lines.join("\n");
}

/**
 * Minimal, dependency-free MCP JSON-RPC 2.0 stdio client for calling official local `jianying-mcp`.
 */
export class JianyingMcpStdioClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private stdoutBuf = "";

  constructor(private readonly spec: JianyingMcpEndpointSpec) {}

  async connect(): Promise<void> {
    this.proc = spawn(this.spec.command, this.spec.args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, ...(this.spec.env || {}) },
    });

    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk: string) => {
      this.stdoutBuf += chunk;
      this.drainMessages();
    });
    this.proc.on("exit", () => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error("剪映 MCP 连接已断开"));
      }
      this.pending.clear();
    });

    await this.request(
      "initialize",
      {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "live-clip-workbench", version: "0.3.2" },
      },
      12_000,
    );
    this.notify("notifications/initialized", {});
  }

  private drainMessages(): void {
    while (true) {
      // Support both newline-delimited JSON and Content-Length framing
      const headerMatch = /^Content-Length:\s*(\d+)\r?\n\r?\n/.exec(this.stdoutBuf);
      if (headerMatch) {
        const len = Number(headerMatch[1]);
        const headerLen = headerMatch[0].length;
        if (Buffer.byteLength(this.stdoutBuf.slice(headerLen), "utf8") < len) return;
        const body = this.stdoutBuf.slice(headerLen, headerLen + len);
        this.stdoutBuf = this.stdoutBuf.slice(headerLen + len);
        this.handleJsonLine(body);
        continue;
      }
      const nl = this.stdoutBuf.indexOf("\n");
      if (nl < 0) return;
      const line = this.stdoutBuf.slice(0, nl).trim();
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
      if (line) this.handleJsonLine(line);
    }
  }

  private handleJsonLine(line: string): void {
    try {
      const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: { message?: string } };
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const slot = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        clearTimeout(slot.timer);
        if (msg.error) {
          slot.reject(new Error(msg.error.message || "剪映 MCP 调用报错"));
        } else {
          slot.resolve(msg.result);
        }
      }
    } catch {
      // Ignore non-JSON log lines
    }
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.proc?.stdin.writable) return;
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<any> {
    if (!this.proc?.stdin.writable) {
      return Promise.reject(new Error("剪映 MCP 尚未连接"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`剪映 MCP 响应超时（${method}）`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc!.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async callTool(name: string, args: Record<string, unknown>, timeoutMs = 40_000): Promise<any> {
    const res = await this.request("tools/call", { name, arguments: args }, timeoutMs);
    if (res?.structuredContent) return res.structuredContent;
    const textParts: string[] = Array.isArray(res?.content)
      ? res.content.filter((c: any) => c?.type === "text" && typeof c.text === "string").map((c: any) => c.text)
      : [];
    const combined = textParts.join("\n").trim();
    if (combined) {
      try {
        return JSON.parse(combined);
      } catch {
        return { rawText: combined, isError: Boolean(res?.isError) };
      }
    }
    return res;
  }

  close(): void {
    try {
      this.proc?.kill();
    } catch {
      // ignore
    }
    this.proc = null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Execute native GPU beauty on a clean base video via local official `jianying-mcp`,
 * export the beautified MP4 straight back to `outputVideoPath`, and never touch subtitles/overlays!
 */
export async function runJianyingMcpBeautyOnBase(input: {
  baseVideoPath: string;
  outputVideoPath: string;
  beautyParams: TeacherBeautyParams;
  teacherName?: string;
  workDir: string;
  onStatus?: (msg: string) => void;
}): Promise<{
  ok: boolean;
  status: "done" | "needs_upgrade" | "failed";
  message: string;
}> {
  const spec = resolveJianyingMcpEndpoint();
  if (!spec) {
    return {
      ok: false,
      status: "failed",
      message: "本机未检测到剪映 MCP 组件，无法直连本机剪映。",
    };
  }

  const client = new JianyingMcpStdioClient(spec);
  try {
    input.onStatus?.("正在连接本机剪映专业版…");
    await client.connect();

    const state = await client.callTool("get_jianying_state", { kind: "editor" }, 15_000).catch(() => null);
    const stateStr = JSON.stringify(state || {});
    if (/(?:update|upgrade|升级|版本过低|not_supported|incompatible|client_update)/i.test(stateStr)) {
      return {
        ok: false,
        status: "needs_upgrade",
        message: "本机剪映版本过旧不支持 MCP，请在剪映菜单点「检查更新」升到最新版并登录账号后重试。",
      };
    }
    if (/(?:not_logged_in|login_required|未登录)/i.test(stateStr)) {
      return {
        ok: false,
        status: "failed",
        message: "本机剪映尚未登录账号，请先在剪映里登录（如需高级美颜请登 VIP 号）后重试。",
      };
    }

    const reqId = `beauty_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const prompt = buildJianyingBeautyOnlyPrompt(input.beautyParams, input.teacherName);

    input.onStatus?.("已提交给本机剪映套用原生美颜…");
    const submitRes = await client.callTool(
      "create_and_submit_task",
      {
        kind: "editor",
        requestId: reqId,
        hostConversationId: `lcw_beauty_${Date.now()}`,
        name: `美颜_${input.teacherName || "老师"}_${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`,
        user_request: prompt,
        attachments: [{ path: input.baseVideoPath }],
        preserveWindowLayout: true,
      },
      45_000,
    );

    const submitText = JSON.stringify(submitRes || {});
    if (/(?:client_update|show_client_update|版本过低|请更新剪映)/i.test(submitText)) {
      return {
        ok: false,
        status: "needs_upgrade",
        message: "本机剪映版本过旧不支持官方 MCP，请先在剪映里点「检查更新」升级后再试。",
      };
    }

    const taskId = submitRes?.taskId || submitRes?.task_id;
    let projectId = submitRes?.projectId || submitRes?.project_id;
    if (!taskId && !projectId) {
      return {
        ok: false,
        status: "failed",
        message: submitRes?.message || submitRes?.rawText || "剪映未受理美颜任务，请确认剪映已打开并登录。",
      };
    }

    // Poll task completion respecting heartbeat
    let cursor = submitRes?.cursor;
    let syncToken = submitRes?.syncToken;
    if (taskId) {
      for (let i = 0; i < 45; i += 1) {
        const pollWait = Math.max(2500, Math.min(8000, Number(submitRes?.heartbeat?.pollAfterMs) || 3500));
        await sleep(pollWait);
        input.onStatus?.("剪映正在精修人像美颜…");
        const taskRes = await client.callTool(
          "get_task",
          {
            kind: "editor",
            taskId,
            ...(cursor !== undefined ? { cursor } : {}),
            ...(syncToken ? { syncToken } : {}),
          },
          25_000,
        );
        if (taskRes?.projectId || taskRes?.project_id) {
          projectId = taskRes.projectId || taskRes.project_id;
        }
        if (taskRes?.cursor !== undefined) cursor = taskRes.cursor;
        if (taskRes?.syncToken) syncToken = taskRes.syncToken;
        const st = String(taskRes?.status || "").toLowerCase();
        if (st === "completed" || st === "done" || st === "succeeded") break;
        if (st === "failed" || st === "cancelled") {
          return {
            ok: false,
            status: "failed",
            message: taskRes?.failure?.message || taskRes?.message || "剪映美颜任务执行失败，请重试。",
          };
        }
        if (st === "needs_user_action") {
          return {
            ok: false,
            status: "failed",
            message: taskRes?.message || "剪映需要人工确认（如登录、VIP 权益或积分提示），请在剪映客户端确认后重试。",
          };
        }
      }
    }

    if (!projectId) {
      return {
        ok: false,
        status: "failed",
        message: "剪映已完成美颜但未返回工程编号，请在剪映草稿列表中查看。",
      };
    }

    // Export beautified base MP4 straight back into workDir!
    input.onStatus?.("美颜已完成，正在从剪映导出高清底片…");
    await fsp.mkdir(input.workDir, { recursive: true });
    const exportTitle = `base_beauty_${Date.now()}`;
    const expReqId = `exp_${reqId}`;
    let exportedFilePath = "";

    for (let i = 0; i < 30; i += 1) {
      const expRes = await client.callTool(
        "export_video",
        {
          projectId,
          requestId: expReqId,
          confirmed: true,
          directory: input.workDir,
          title: exportTitle,
          format: "MP4",
          resolution: "original",
          outputs: ["video"],
        },
        60_000,
      );
      const foundPath =
        expRes?.videoPath ||
        expRes?.filePath ||
        expRes?.outputPath ||
        expRes?.files?.[0]?.path ||
        path.join(input.workDir, `${exportTitle}.mp4`);
      if (foundPath && fs.existsSync(foundPath) && fs.statSync(foundPath).size > 10_000) {
        exportedFilePath = foundPath;
        break;
      }
      const st = String(expRes?.status || "").toLowerCase();
      if (st === "failed" || st === "cancelled") {
        return {
          ok: false,
          status: "failed",
          message: expRes?.message || "剪映导出美颜底片失败（如含 VIP 项请确认账号已开剪映 VIP）。",
        };
      }
      await sleep(Math.max(2500, Number(expRes?.heartbeat?.pollAfterMs) || 3500));
    }

    if (!exportedFilePath || !fs.existsSync(exportedFilePath)) {
      return {
        ok: false,
        status: "failed",
        message: "等待剪映导出美颜底片超时，请确认剪映未弹出 VIP/登录提示框。",
      };
    }

    const tmpOut = `${input.outputVideoPath}.${process.pid}.tmp`;
    await fsp.copyFile(exportedFilePath, tmpOut);
    await fsp.rename(tmpOut, input.outputVideoPath);
    return {
      ok: true,
      status: "done",
      message: "剪映原生美颜已完成并同步回工作台。",
    };
  } catch (err) {
    return {
      ok: false,
      status: "failed",
      message: err instanceof Error ? err.message : "调用本机剪映 MCP 失败",
    };
  } finally {
    client.close();
  }
}
