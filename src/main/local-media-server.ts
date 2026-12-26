import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const MEDIA_MIME_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff2": "font/woff2",
  ".js": "application/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".binarypb": "application/octet-stream",
  ".data": "application/octet-stream",
  ".tflite": "application/octet-stream",
};

function getMediaMimeType(filePath: string): string {
  return MEDIA_MIME_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

/**
 * Local loopback-only (127.0.0.1) HTTP/1.1 Range media server for Electron <video> playback.
 *
 * Electron 37's custom protocol.handle() + Readable.toWeb() streams can trigger
 * PIPELINE_ERROR_READ (FFmpegDemuxer: data source error) on Chromium range requests,
 * especially over SMB shares. Serving explicitly registered files over 127.0.0.1 with
 * standard HTTP 206 Partial Content avoids that pipeline failure across macOS & Windows
 * while keeping files strictly local and protected by a per-session random token.
 */
export class LocalMediaServer {
  private server: http.Server | null = null;
  private port = 0;
  private readonly token = crypto.randomBytes(16).toString("hex");
  private readonly idToPath = new Map<string, string>();
  private readonly pathToId = new Map<string, string>();
  private readonly dirIdToPath = new Map<string, string>();
  private readonly dirPathToId = new Map<string, string>();
  private startPromise: Promise<number> | null = null;

  async ensureStarted(): Promise<number> {
    if (this.server && this.port > 0) return this.port;
    if (this.startPromise) return this.startPromise;

    this.startPromise = new Promise<number>((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        this.handleRequest(req, res);
      });
      srv.once("error", (err) => {
        this.startPromise = null;
        reject(err);
      });
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        if (!addr || typeof addr === "string") {
          srv.close();
          this.startPromise = null;
          reject(new Error("无法启动本机媒体流服务"));
          return;
        }
        this.server = srv;
        this.port = addr.port;
        resolve(addr.port);
      });
    });

    return this.startPromise;
  }

  async registerFileUrl(filePath: string): Promise<string> {
    const port = await this.ensureStarted();
    const resolved = path.resolve(filePath);
    let id = this.pathToId.get(resolved);
    if (!id) {
      id = crypto.createHash("sha256").update(resolved).digest("hex").slice(0, 20);
      this.pathToId.set(resolved, id);
      this.idToPath.set(id, resolved);
    }
    const ext = path.extname(resolved).toLowerCase() || ".mp4";
    return `http://127.0.0.1:${port}/media/${id}${ext}?token=${this.token}`;
  }

  async registerDirectoryUrl(dirPath: string): Promise<{ baseUrl: string; token: string }> {
    const port = await this.ensureStarted();
    const resolved = path.resolve(dirPath);
    let id = this.dirPathToId.get(resolved);
    if (!id) {
      id = crypto.createHash("sha256").update(`dir:${resolved}`).digest("hex").slice(0, 16);
      this.dirPathToId.set(resolved, id);
      this.dirIdToPath.set(id, resolved);
    }
    return {
      baseUrl: `http://127.0.0.1:${port}/dir/${id}`,
      token: this.token,
    };
  }

  async close(): Promise<void> {
    const srv = this.server;
    this.server = null;
    this.port = 0;
    this.startPromise = null;
    if (!srv) return;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    void this.handleRequestAsync(req, res).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.end();
    });
  }

  private async handleRequestAsync(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = (req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method Not Allowed");
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      res.writeHead(400);
      res.end("Bad Request");
      return;
    }

    if (parsed.searchParams.get("token") !== this.token) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    let filePath: string | undefined;
    const match = /^\/media\/([a-f0-9]{20})(?:\.[a-z0-9]+)?$/i.exec(parsed.pathname);
    if (match?.[1]) {
      filePath = this.idToPath.get(match[1]);
    } else {
      const dirMatch = /^\/dir\/([a-f0-9]{16})\/(.+)$/i.exec(parsed.pathname);
      if (dirMatch?.[1] && dirMatch[2]) {
        const rootDir = this.dirIdToPath.get(dirMatch[1]);
        if (rootDir) {
          let relDecoded = "";
          try {
            relDecoded = decodeURIComponent(dirMatch[2]);
          } catch {
            relDecoded = "";
          }
          if (relDecoded && !relDecoded.includes("\0")) {
            const candidate = path.resolve(rootDir, relDecoded);
            const rel = path.relative(rootDir, candidate);
            if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
              filePath = candidate;
            }
          }
        }
      }
    }
    if (!filePath) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(filePath);
      if (!stat.isFile()) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("File Not Found");
      return;
    }

    const totalSize = stat.size;
    const baseHeaders: http.OutgoingHttpHeaders = {
      "Content-Type": getMediaMimeType(filePath),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store, max-age=0",
      "Last-Modified": stat.mtime.toUTCString(),
    };

    if (method === "HEAD") {
      res.writeHead(200, { ...baseHeaders, "Content-Length": String(totalSize) });
      res.end();
      return;
    }

    const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : "";
    let start = 0;
    let end = Math.max(0, totalSize - 1);
    let status = 200;

    if (rangeHeader) {
      const rangeMatch = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (rangeMatch) {
        if (rangeMatch[1]) start = Number(rangeMatch[1]);
        if (rangeMatch[2]) end = Number(rangeMatch[2]);
        if (!rangeMatch[1] && rangeMatch[2]) {
          const suffix = Number(rangeMatch[2]);
          start = Math.max(0, totalSize - suffix);
          end = Math.max(0, totalSize - 1);
        }
        end = Math.min(end, Math.max(0, totalSize - 1));
        if (totalSize === 0 || start >= totalSize || start > end) {
          res.writeHead(416, {
            ...baseHeaders,
            "Content-Range": `bytes */${totalSize}`,
          });
          res.end();
          return;
        }
        status = 206;
      }
    }

    const contentLength = totalSize === 0 ? 0 : end - start + 1;
    res.writeHead(status, {
      ...baseHeaders,
      "Content-Length": String(contentLength),
      ...(status === 206
        ? { "Content-Range": `bytes ${start}-${end}/${totalSize}` }
        : {}),
    });

    if (contentLength === 0) {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath, { start, end });
    const cleanup = () => {
      if (!stream.destroyed) stream.destroy();
    };
    req.once("close", cleanup);
    res.once("close", cleanup);
    stream.once("error", () => {
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.end();
    });
    stream.pipe(res);
  }
}
