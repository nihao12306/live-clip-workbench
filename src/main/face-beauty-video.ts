import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { hasActiveFaceBeauty } from "../shared/face-beauty-engine";
import type { TeacherBeautyParams } from "../shared/jianying-review";
import { pickHardwareVideoEncoderArgs } from "./auto-production-liveclip";
import { resolveLiveClipAssetsDir } from "./auto-production-visuals";

const execFileAsync = promisify(execFile);

/**
 * Locate the offline `@mediapipe/face_mesh` directory (works in packaged Mac/Windows apps AND dev).
 */
export function resolveFaceMeshAssetsDir(): string | null {
  const candidates = [
    path.join(resolveLiveClipAssetsDir(), "face_mesh"),
    path.resolve(process.cwd(), "node_modules/@mediapipe/face_mesh"),
    path.resolve(__dirname, "../../node_modules/@mediapipe/face_mesh"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "face_mesh.js"))) {
      return dir;
    }
  }
  return null;
}

function resolveCompiledFaceBeautyEngineJs(): string | null {
  const candidates = [
    path.resolve(__dirname, "../shared/face-beauty-engine.js"),
    path.resolve(process.cwd(), "dist-electron/shared/face-beauty-engine.js"),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) return file;
  }
  return null;
}

function mimeForFaceMeshFile(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".js") return "application/javascript; charset=utf-8";
  if (ext === ".wasm") return "application/wasm";
  return "application/octet-stream";
}

/**
 * Incrementally extract complete JPEG frames (FF D8 ... FF D9) from an FFmpeg MJPEG pipe.
 */
class MjpegFrameSplitter {
  private buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Buffer[] {
    this.buf = this.buf.length > 0 ? Buffer.concat([this.buf, chunk]) : chunk;
    const frames: Buffer[] = [];

    while (true) {
      const soi = this.findMarker(0xd8, 0);
      if (soi < 0) {
        if (this.buf.length > 1) this.buf = this.buf.subarray(this.buf.length - 1);
        break;
      }
      if (soi > 0) {
        this.buf = this.buf.subarray(soi);
      }
      const eoi = this.findMarker(0xd9, 2);
      if (eoi < 0) break;
      frames.push(Buffer.from(this.buf.subarray(0, eoi + 2)));
      this.buf = this.buf.subarray(eoi + 2);
    }

    return frames;
  }

  private findMarker(secondByte: number, fromOffset: number): number {
    for (let i = fromOffset; i < this.buf.length - 1; i += 1) {
      if (this.buf[i] === 0xff && this.buf[i + 1] === secondByte) {
        return i;
      }
    }
    return -1;
  }
}

/**
 * Apply REAL offline 468-point MediaPipe FaceMesh face-only beauty (skin smoothing, face-only whitening,
 * under-eye dark-circle reduction, bilateral slim-face & big-eye warp) onto a video clip.
 * Zero pixels outside the teacher's face are brightened or blurred — background stays 100% untouched!
 */
export async function applyFaceBeautyToVideo(input: {
  browser: any;
  ffmpegBin: string;
  ffprobeBin: string;
  inputVideoPath: string;
  outputVideoPath: string;
  beautyParams: Partial<TeacherBeautyParams>;
  blackBandMode: boolean;
  signal?: AbortSignal;
}): Promise<{ applied: boolean; processedFrames: number; detectedFrames: number }> {
  const {
    browser,
    ffmpegBin,
    ffprobeBin,
    inputVideoPath,
    outputVideoPath,
    beautyParams,
    blackBandMode,
    signal,
  } = input;

  if (!hasActiveFaceBeauty(beautyParams)) {
    return { applied: false, processedFrames: 0, detectedFrames: 0 };
  }

  const faceMeshDir = resolveFaceMeshAssetsDir();
  const engineJsPath = resolveCompiledFaceBeautyEngineJs();
  if (!faceMeshDir || !engineJsPath) {
    return { applied: false, processedFrames: 0, detectedFrames: 0 };
  }

  // Probe dimensions & FPS of input video
  const { stdout: probeStdout } = await execFileAsync(
    ffprobeBin,
    ["-v", "error", "-show_streams", "-of", "json", inputVideoPath],
    { timeout: 20_000, signal },
  );
  const probeInfo = JSON.parse(probeStdout) as {
    streams?: Array<{ codec_type?: string; width?: number; height?: number; r_frame_rate?: string }>;
  };
  const vStream = probeInfo.streams?.find((s) => s.codec_type === "video");
  const srcW = Number(vStream?.width) || 1080;
  const srcH = Number(vStream?.height) || 1920;
  const fpsStr = vStream?.r_frame_rate || "30/1";

  // In black-band mode (1080x1920 with camera in y=420..1524), process ONLY the 1080x1104 camera band!
  const cropBlackBand = blackBandMode && srcW === 1080 && srcH === 1920;
  const procW = cropBlackBand ? 1080 : srcW;
  const procH = cropBlackBand ? 1104 : srcH;

  const engineSource = fs.readFileSync(engineJsPath, "utf8");
  const wrappedEngineJs = `(function(){var exports={};var module={exports:exports};${engineSource}\nwindow.__FaceBeautyEngine=module.exports;})();`;

  const splitter = new MjpegFrameSplitter();
  const frameQueue: Buffer[] = [];
  let decoderEnded = false;
  let nextFrameIndex = 0;
  let waiter: ((buf: Buffer | null) => void) | null = null;
  let decoderErr = "";
  let encoderErr = "";

  const decoderArgs = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    inputVideoPath,
    ...(cropBlackBand ? ["-vf", "crop=1080:1104:0:420"] : []),
    "-f",
    "image2pipe",
    "-vcodec",
    "mjpeg",
    "-q:v",
    "2",
    "pipe:1",
  ];
  const decoder = spawn(ffmpegBin, decoderArgs, { stdio: ["ignore", "pipe", "pipe"] });
  decoder.stderr.on("data", (d: Buffer) => {
    decoderErr += d.toString("utf8").slice(0, 500);
  });

  const encArgs = pickHardwareVideoEncoderArgs();
  const encoderArgs = [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "image2pipe",
    "-vcodec",
    "mjpeg",
    "-framerate",
    fpsStr,
    "-i",
    "pipe:0",
    "-i",
    inputVideoPath,
    "-map",
    "0:v:0",
    "-map",
    "1:a:0?",
    ...(cropBlackBand ? ["-vf", "pad=1080:1920:0:420:color=black,setsar=1"] : ["-vf", "setsar=1"]),
    ...encArgs,
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "copy",
    "-movflags",
    "+faststart",
    outputVideoPath,
  ];
  const encoder = spawn(ffmpegBin, encoderArgs, { stdio: ["pipe", "ignore", "pipe"] });
  encoder.stderr.on("data", (d: Buffer) => {
    encoderErr += d.toString("utf8").slice(0, 500);
  });

  const encoderDone = new Promise<void>((resolve, reject) => {
    encoder.on("error", reject);
    encoder.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`人脸美颜视频编码失败 (${code}): ${encoderErr.trim()}`));
    });
  });

  decoder.stdout.on("data", (chunk: Buffer) => {
    const frames = splitter.push(chunk);
    for (const f of frames) {
      if (waiter) {
        const fn = waiter;
        waiter = null;
        fn(f);
      } else {
        frameQueue.push(f);
      }
    }
    if (frameQueue.length >= 6) {
      decoder.stdout.pause();
    }
  });
  decoder.stdout.on("end", () => {
    decoderEnded = true;
    if (waiter) {
      const fn = waiter;
      waiter = null;
      fn(null);
    }
  });

  const pullNextFrame = (): Promise<Buffer | null> => {
    if (frameQueue.length > 0) {
      const buf = frameQueue.shift()!;
      if (frameQueue.length <= 2 && !decoderEnded) {
        decoder.stdout.resume();
      }
      return Promise.resolve(buf);
    }
    if (decoderEnded) return Promise.resolve(null);
    return new Promise((resolve) => {
      waiter = resolve;
    });
  };

  const pushEncodedFrame = async (jpegBuf: Buffer): Promise<void> => {
    if (encoder.stdin.destroyed || !encoder.stdin.writable) return;
    if (!encoder.stdin.write(jpegBuf)) {
      await new Promise<void>((resolve) => encoder.stdin.once("drain", resolve));
    }
  };

  const runnerHtml = `<!doctype html><html><head><meta charset="utf-8"><script src="/engine.js"></script><script src="/face_mesh/face_mesh.js"></script></head><body><canvas id="c" width="${procW}" height="${procH}"></canvas></body></html>`;

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0] || "/";
    if (urlPath === "/index.html" || urlPath === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(runnerHtml);
      return;
    }
    if (urlPath === "/engine.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(wrappedEngineJs);
      return;
    }
    if (urlPath.startsWith("/face_mesh/")) {
      const rel = path.basename(decodeURIComponent(urlPath.slice("/face_mesh/".length)));
      const full = path.join(faceMeshDir, rel);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        res.writeHead(200, { "Content-Type": mimeForFaceMeshFile(full) });
        fs.createReadStream(full).pipe(res);
      } else {
        res.writeHead(404);
        res.end("Not found");
      }
      return;
    }
    if (urlPath === "/next-frame") {
      void pullNextFrame()
        .then((buf) => {
          if (!buf) {
            res.writeHead(204);
            res.end();
            return;
          }
          const idx = nextFrameIndex;
          nextFrameIndex += 1;
          res.writeHead(200, {
            "Content-Type": "image/jpeg",
            "Content-Length": String(buf.length),
            "X-Frame-Index": String(idx),
            "Cache-Control": "no-store",
          });
          res.end(buf);
        })
        .catch(() => {
          res.writeHead(500);
          res.end();
        });
      return;
    }
    if (urlPath === "/push-frame" && req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        void pushEncodedFrame(body)
          .then(() => {
            res.writeHead(200);
            res.end("ok");
          })
          .catch(() => {
            res.writeHead(500);
            res.end("err");
          });
      });
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const page = await browser.newPage({ viewport: { width: procW, height: procH } });

  try {
    await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: "load" });
    const stats = (await page.evaluate(
      async ({ params, width, height }: { params: Partial<TeacherBeautyParams>; width: number; height: number }) => {
        const engine = (window as any).__FaceBeautyEngine;
        const FaceMeshCtor = (window as any).FaceMesh;
        if (!engine || !FaceMeshCtor) {
          throw new Error("离线人脸美颜引擎初始化失败");
        }
        const processor = new engine.FaceBeautyProcessor();
        const mesh = new FaceMeshCtor({
          locateFile: (file: string) => `/face_mesh/${file}`,
        });
        mesh.setOptions({
          maxNumFaces: 1,
          refineLandmarks: false,
          minDetectionConfidence: 0.45,
          minTrackingConfidence: 0.45,
        });

        let pendingResolve: ((lm: any[] | null) => void) | null = null;
        mesh.onResults((results: any) => {
          const lm = results?.multiFaceLandmarks?.[0] ?? null;
          if (pendingResolve) {
            const fn = pendingResolve;
            pendingResolve = null;
            fn(lm);
          }
        });

        const detectFace = (img: HTMLCanvasElement) =>
          new Promise<any[] | null>((resolve) => {
            const timer = window.setTimeout(() => {
              if (pendingResolve) {
                pendingResolve = null;
                resolve(null);
              }
            }, 5000);
            pendingResolve = (lm) => {
              window.clearTimeout(timer);
              resolve(lm);
            };
            Promise.resolve(mesh.send({ image: img })).catch(() => {
              window.clearTimeout(timer);
              if (pendingResolve) {
                pendingResolve = null;
                resolve(null);
              }
            });
          });

        const cv = document.getElementById("c") as HTMLCanvasElement;
        cv.width = width;
        cv.height = height;
        const ctx = cv.getContext("2d")!;

        let lastLm: any[] | null = null;
        let missed = 0;
        let processedFrames = 0;
        let detectedFrames = 0;

        while (true) {
          const r = await fetch("/next-frame", { cache: "no-store" });
          if (r.status === 204) break;
          if (!r.ok) throw new Error(`拉取视频帧失败 (${r.status})`);
          const frameIdx = Number(r.headers.get("X-Frame-Index") || "0");
          const blob = await r.blob();
          const bmp = await createImageBitmap(blob);
          ctx.drawImage(bmp, 0, 0, width, height);

          if (frameIdx === 0 || !lastLm || frameIdx % 3 === 0) {
            const lm = await detectFace(cv);
            if (lm && lm.length >= 468) {
              lastLm = engine.smoothLandmarks(lastLm, lm, 0.58);
              missed = 0;
              detectedFrames += 1;
            } else {
              missed += 1;
              if (missed > 12) lastLm = null;
            }
          }

          if (lastLm) {
            processor.renderFaceOnly({
              targetCtx: ctx,
              source: bmp,
              srcWidth: bmp.width,
              srcHeight: bmp.height,
              dstWidth: width,
              dstHeight: height,
              landmarks: lastLm,
              params,
              maxRoiDim: 380,
            });
          }
          bmp.close();

          const outBlob = await new Promise<Blob>((resolve, reject) => {
            cv.toBlob((b) => (b ? resolve(b) : reject(new Error("编码帧失败"))), "image/jpeg", 0.94);
          });
          const pRes = await fetch("/push-frame", { method: "POST", body: outBlob });
          if (!pRes.ok) throw new Error(`写入美颜帧失败 (${pRes.status})`);
          processedFrames += 1;
        }

        try {
          await mesh.close?.();
        } catch {
          // ignore
        }
        return { processedFrames, detectedFrames };
      },
      { params: beautyParams, width: procW, height: procH },
    )) as { processedFrames: number; detectedFrames: number };

    encoder.stdin.end();
    await encoderDone;
    return {
      applied: stats.processedFrames > 0,
      processedFrames: stats.processedFrames,
      detectedFrames: stats.detectedFrames,
    };
  } catch (err) {
    try {
      decoder.kill("SIGKILL");
    } catch {
      // ignore
    }
    try {
      encoder.stdin.destroy();
      encoder.kill("SIGKILL");
    } catch {
      // ignore
    }
    throw err;
  } finally {
    await page.close().catch(() => undefined);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
