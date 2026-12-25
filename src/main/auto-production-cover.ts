import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  pickBackdropForTopic,
  type AssetProvenance,
  type CoverBackdropAsset,
} from "./asset-library";
import { loadLiveClipFontFacesCss, resolveLiveClipAssetsDir } from "./auto-production-visuals";

const execFileAsync = promisify(execFile);

function escapeHtml(text: string): string {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function resolvePersonCutoutBinary(assetsDir: string): string | null {
  if (process.platform === "darwin") {
    const candidates = [
      path.join(assetsDir, "bin", "person-cutout-darwin"),
      path.join(process.cwd(), "vendor", "live-clip-assets", "bin", "person-cutout-darwin"),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function fileToImageDataUrl(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const mime =
    ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
  return `data:${mime};base64,${fs.readFileSync(filePath).toString("base64")}`;
}

/**
 * Sample 6 candidate frames across the clip and pick the sharpest, clearest speaker frame.
 * Optionally persists all 6 candidates into `saveCandidatesDir` so Review Studio's「封面」tab
 * lets the editor switch teacher expressions instantaneously!
 */
export async function pickBestSpeakerFrame(input: {
  ffmpegBin: string;
  videoPath: string;
  totalDurationSec: number;
  workDir: string;
  saveCandidatesDir?: string;
}): Promise<{ bestPath: string; candidatePaths: string[] }> {
  const { ffmpegBin, videoPath, totalDurationSec, workDir, saveCandidatesDir } = input;
  const candDir = saveCandidatesDir || path.join(workDir, "cover_candidates");
  fs.mkdirSync(candDir, { recursive: true });

  const lo = Math.max(0.8, totalDurationSec * 0.12);
  const hi = Math.max(lo + 0.5, totalDurationSec * 0.85);
  const count = 6;
  const candidates: Array<{ path: string; size: number }> = [];

  for (let i = 0; i < count; i += 1) {
    const t = lo + ((hi - lo) * i) / Math.max(1, count - 1);
    const out = path.join(candDir, `cand_${i + 1}.jpg`);
    try {
      await execFileAsync(
        ffmpegBin,
        [
          "-y",
          "-loglevel",
          "error",
          "-ss",
          Math.max(0, t - 0.15).toFixed(2),
          "-i",
          videoPath,
          "-t",
          "0.35",
          "-vf",
          "thumbnail=n=8",
          "-frames:v",
          "1",
          "-q:v",
          "2",
          out,
        ],
        { timeout: 30_000 },
      );
      if (fs.existsSync(out)) {
        candidates.push({ path: out, size: fs.statSync(out).size });
      }
    } catch {
      // Skip failed candidate
    }
  }

  if (candidates.length === 0) {
    const fallback = path.join(candDir, "cand_1.jpg");
    await execFileAsync(
      ffmpegBin,
      [
        "-y",
        "-loglevel",
        "error",
        "-ss",
        Math.min(2, totalDurationSec / 2).toFixed(2),
        "-i",
        videoPath,
        "-frames:v",
        "1",
        "-q:v",
        "2",
        fallback,
      ],
      { timeout: 30_000 },
    );
    return { bestPath: fallback, candidatePaths: [fallback] };
  }

  const ordered = candidates.map((c) => c.path);
  const sharpest = [...candidates].sort((a, b) => b.size - a.size)[0]!.path;
  return { bestPath: sharpest, candidatePaths: ordered };
}

/**
 * Run native person cutout + face-aware natural beauty retouching + pure-white outer sticker stroke (Route A).
 */
export async function cutoutPersonWithWhiteOutline(input: {
  assetsDir: string;
  sourceFramePath: string;
  outputPngPath: string;
  strokePx?: number;
  beautyStrength?: number;
}): Promise<boolean> {
  const bin = resolvePersonCutoutBinary(input.assetsDir);
  if (!bin) return false;
  const beauty =
    input.beautyStrength !== undefined
      ? Math.max(0, Math.min(1, input.beautyStrength))
      : 0.68;
  try {
    await execFileAsync(
      bin,
      [
        input.sourceFramePath,
        input.outputPngPath,
        String(input.strokePx ?? 16),
        beauty.toFixed(2),
      ],
      { timeout: 30_000 },
    );
    return fs.existsSync(input.outputPngPath) && fs.statSync(input.outputPngPath).size > 1000;
  } catch {
    return false;
  }
}

/**
 * Cross-platform 100% offline cover person cutout + skin-aware natural beauty + pure-white sticker outline.
 * Runs inside the already-open Chromium/Edge Playwright browser on Windows (zero Python/CUDA/internet needed).
 * Gracefully degrades to a soft studio portrait vignette + subtle white rim if background contrast is too low.
 */
export async function cutoutPersonCrossPlatformInBrowser(input: {
  browser: any;
  sourceFramePath: string;
  outputPngPath: string;
  strokePx?: number;
  beautyStrength?: number;
}): Promise<boolean> {
  if (!input.browser || !fs.existsSync(input.sourceFramePath)) return false;
  const strokePx = Math.max(6, Math.min(28, Math.round(input.strokePx ?? 16)));
  const beauty = Math.max(0, Math.min(1, input.beautyStrength ?? 0.68));
  const srcDataUrl = fileToImageDataUrl(input.sourceFramePath);

  const page = await input.browser.newPage({ viewport: { width: 1200, height: 1400 } });
  try {
    const outB64: string = await page.evaluate(
      async ({
        dataUrl,
        stroke,
        beautyVal,
      }: {
        dataUrl: string;
        stroke: number;
        beautyVal: number;
      }) => {
        const img = new Image();
        img.src = dataUrl;
        await img.decode();

        const sw = img.naturalWidth || 1080;
        const sh = img.naturalHeight || 1920;
        const isTall = sh > sw * 1.4;
        const cropY = isTall ? Math.round(sh * 0.41) : Math.round(sh * 0.04);
        const cropH = isTall ? Math.round(sh * 0.56) : Math.round(sh * 0.92);
        const targetW = 760;
        const targetH = Math.round((cropH / sw) * targetW);

        const c = document.createElement("canvas");
        c.width = targetW;
        c.height = targetH;
        const ctx = c.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(img, 0, cropY, sw, cropH, 0, 0, targetW, targetH);

        const raw = ctx.getImageData(0, 0, targetW, targetH);
        const px = raw.data;

        // 1. Skin-aware natural beauty (edge-preserving skin smoothing + subtle brightness lift)
        if (beautyVal > 0.05) {
          const blurCanvas = document.createElement("canvas");
          blurCanvas.width = targetW;
          blurCanvas.height = targetH;
          const bctx = blurCanvas.getContext("2d", { willReadFrequently: true })!;
          bctx.filter = `blur(${(2.4 + beautyVal * 3.0).toFixed(1)}px)`;
          bctx.drawImage(c, 0, 0);
          const blurred = bctx.getImageData(0, 0, targetW, targetH).data;

          const blendAmt = 0.25 + beautyVal * 0.36;
          const lift = 4 + beautyVal * 12;
          for (let i = 0; i < px.length; i += 4) {
            const r = px[i]!;
            const g = px[i + 1]!;
            const b = px[i + 2]!;
            const luma = 0.299 * r + 0.587 * g + 0.114 * b;
            const cb = 128 - 0.1687 * r - 0.3313 * g + 0.5 * b;
            const cr = 128 + 0.5 * r - 0.4187 * g - 0.0813 * b;
            const isSkin =
              r > 82 &&
              g > 50 &&
              b > 35 &&
              r > g &&
              r > b &&
              luma > 72 &&
              luma < 238 &&
              cb >= 78 &&
              cb <= 128 &&
              cr >= 132 &&
              cr <= 174;
            if (isSkin) {
              const diff =
                Math.abs(r - blurred[i]!) +
                Math.abs(g - blurred[i + 1]!) +
                Math.abs(b - blurred[i + 2]!);
              const edgeProtect = Math.max(0, 1 - diff / 85);
              const w = blendAmt * edgeProtect;
              px[i] = Math.min(255, Math.round(r * (1 - w) + blurred[i]! * w + lift * 0.95));
              px[i + 1] = Math.min(255, Math.round(g * (1 - w) + blurred[i + 1]! * w + lift * 0.90));
              px[i + 2] = Math.min(255, Math.round(b * (1 - w) + blurred[i + 2]! * w + lift * 0.85));
            }
          }
          ctx.putImageData(raw, 0, 0);
        }

        // 2. Fast downscaled border-seeded studio background removal
        const mw = 190;
        const mh = Math.max(120, Math.round((targetH / targetW) * mw));
        const mc = document.createElement("canvas");
        mc.width = mw;
        mc.height = mh;
        const mctx = mc.getContext("2d", { willReadFrequently: true })!;
        mctx.drawImage(c, 0, 0, mw, mh);
        const md = mctx.getImageData(0, 0, mw, mh).data;

        const samples: Array<[number, number, number]> = [];
        for (let x = 0; x < mw; x += 6) {
          const idx = x * 4;
          samples.push([md[idx]!, md[idx + 1]!, md[idx + 2]!]);
        }
        for (let y = 0; y < Math.round(mh * 0.72); y += 6) {
          const lIdx = y * mw * 4;
          const rIdx = (y * mw + (mw - 1)) * 4;
          samples.push([md[lIdx]!, md[lIdx + 1]!, md[lIdx + 2]!]);
          samples.push([md[rIdx]!, md[rIdx + 1]!, md[rIdx + 2]!]);
        }

        const isBgColor = (idx: number): boolean => {
          const r = md[idx]!;
          const g = md[idx + 1]!;
          const b = md[idx + 2]!;
          for (let s = 0; s < samples.length; s += 1) {
            const [sr, sg, sb] = samples[s]!;
            const dr = r - sr;
            const dg = g - sg;
            const db = b - sb;
            if (dr * dr + dg * dg + db * db < 1450) return true;
          }
          return false;
        };

        const bg = new Uint8Array(mw * mh);
        const q = new Int32Array(mw * mh);
        let head = 0;
        let tail = 0;
        const pushSeed = (x: number, y: number) => {
          const p = y * mw + x;
          if (bg[p]) return;
          if (isBgColor(p * 4)) {
            bg[p] = 1;
            q[tail++] = p;
          }
        };
        for (let x = 0; x < mw; x += 1) pushSeed(x, 0);
        for (let y = 0; y < Math.round(mh * 0.75); y += 1) {
          pushSeed(0, y);
          pushSeed(mw - 1, y);
        }

        while (head < tail) {
          const p = q[head++]!;
          const x = p % mw;
          const y = (p - x) / mw;
          const neighbors = [
            x > 0 ? p - 1 : -1,
            x < mw - 1 ? p + 1 : -1,
            y > 0 ? p - mw : -1,
            y < mh - 1 ? p + mw : -1,
          ];
          for (const np of neighbors) {
            if (np < 0 || bg[np]) continue;
            const nx = np % mw;
            const ny = (np - nx) / mw;
            const inCenterCore =
              nx > mw * 0.28 && nx < mw * 0.72 && ny > mh * 0.24 && ny < mh * 0.92;
            if (inCenterCore) continue;
            if (isBgColor(np * 4)) {
              bg[np] = 1;
              q[tail++] = np;
            }
          }
        }

        let fgCount = 0;
        for (let i = 0; i < bg.length; i += 1) {
          if (!bg[i]) fgCount += 1;
        }
        const fgRatio = fgCount / bg.length;
        const cleanSilhouette = fgRatio >= 0.20 && fgRatio <= 0.88;

        const maskCanvas = document.createElement("canvas");
        maskCanvas.width = targetW;
        maskCanvas.height = targetH;
        const mkCtx = maskCanvas.getContext("2d")!;

        if (cleanSilhouette) {
          const smallMask = document.createElement("canvas");
          smallMask.width = mw;
          smallMask.height = mh;
          const smCtx = smallMask.getContext("2d")!;
          const smImg = smCtx.createImageData(mw, mh);
          for (let i = 0; i < bg.length; i += 1) {
            const a = bg[i] ? 0 : 255;
            smImg.data[i * 4] = 255;
            smImg.data[i * 4 + 1] = 255;
            smImg.data[i * 4 + 2] = 255;
            smImg.data[i * 4 + 3] = a;
          }
          smCtx.putImageData(smImg, 0, 0);
          mkCtx.filter = "blur(4px)";
          mkCtx.drawImage(smallMask, 0, 0, targetW, targetH);
        } else {
          mkCtx.fillStyle = "#FFFFFF";
          mkCtx.beginPath();
          mkCtx.ellipse(targetW * 0.5, targetH * 0.62, targetW * 0.43, targetH * 0.50, 0, 0, Math.PI * 2);
          mkCtx.fill();
        }

        const pad = stroke + 12;
        const out = document.createElement("canvas");
        out.width = targetW + pad * 2;
        out.height = targetH + pad * 2;
        const octx = out.getContext("2d")!;

        const whiteMask = document.createElement("canvas");
        whiteMask.width = targetW;
        whiteMask.height = targetH;
        const wmCtx = whiteMask.getContext("2d")!;
        wmCtx.drawImage(maskCanvas, 0, 0);
        wmCtx.globalCompositeOperation = "source-in";
        wmCtx.fillStyle = "#FFFFFF";
        wmCtx.fillRect(0, 0, targetW, targetH);

        const steps = 24;
        for (let k = 0; k < steps; k += 1) {
          const ang = (Math.PI * 2 * k) / steps;
          octx.drawImage(whiteMask, pad + Math.cos(ang) * stroke, pad + Math.sin(ang) * stroke);
        }

        const personLayer = document.createElement("canvas");
        personLayer.width = targetW;
        personLayer.height = targetH;
        const pCtx = personLayer.getContext("2d")!;
        pCtx.drawImage(c, 0, 0);
        pCtx.globalCompositeOperation = "destination-in";
        pCtx.drawImage(maskCanvas, 0, 0);

        octx.drawImage(personLayer, pad, pad);
        return out.toDataURL("image/png").split(",")[1] || "";
      },
      { dataUrl: srcDataUrl, stroke: strokePx, beautyVal: beauty },
    );

    if (!outB64) return false;
    fs.writeFileSync(input.outputPngPath, Buffer.from(outB64, "base64"));
    return fs.existsSync(input.outputPngPath) && fs.statSync(input.outputPngPath).size > 2000;
  } catch {
    return false;
  } finally {
    await page.close();
  }
}

/**
 * Build real photographic backdrop + subtle depth-of-field blur + adjustable dark translucent mask.
 * Matches the team's reference covers (Nanjing Univ / Library) where the real scene remains clearly
 * recognizable beneath a clean translucent black veil so the golden headline & white-outlined teacher pop!
 */
function buildRealBackdropCss(input: {
  backdropDataUrl?: string;
  blurredSourceDataUrl?: string;
  maskOpacity: number;
}): string {
  const opacity = Math.max(0.15, Math.min(0.82, input.maskOpacity));
  const bgUrl = input.backdropDataUrl || input.blurredSourceDataUrl;
  const blurPx = input.backdropDataUrl ? 6 : 26;

  if (bgUrl) {
    return `
      .bg-photo{
        position:absolute;inset:-28px;
        background:url("${bgUrl}") center center / cover no-repeat;
        filter:blur(${blurPx}px) saturate(0.95);
        transform:scale(1.06);
      }
      .bg-mask{
        position:absolute;inset:0;
        background:rgba(8, 10, 14, ${opacity.toFixed(2)});
      }
      .bg-vignette{
        position:absolute;inset:0;
        background:
          linear-gradient(180deg, rgba(0,0,0,0.28) 0%, rgba(0,0,0,0.06) 42%, rgba(0,0,0,0.34) 100%),
          radial-gradient(ellipse 88% 82% at 50% 48%, transparent 48%, rgba(0,0,0,0.38) 100%);
      }
    `;
  }

  return `
    .bg-photo{position:absolute;inset:0;background:linear-gradient(160deg,#252220 0%,#141416 100%);}
    .bg-mask{position:absolute;inset:0;background:rgba(0,0,0,${opacity.toFixed(2)});}
    .bg-vignette{position:absolute;inset:0;background:radial-gradient(ellipse 85% 80% at 50% 50%, transparent 45%, rgba(0,0,0,0.42) 100%);}
  `;
}

/**
 * Render Route A Portrait (3:4, 1080×1440) and Landscape (4:3, 1440×1080) covers:
 * - Real topic-matched or library backdrop photo + gentle bokeh blur + adjustable black translucent mask
 * - Oblique warm-gold gradient headline (DouyinSansBold / AlibabaPuHuiTi fallback)
 * - Face-beauty-retouched shoulders-up teacher cutout with thick pure-white sticker outline (NO rectangular box!)
 * - Oblique pure-white subtitle with deep reddish-brown outer stroke (#3B1510)
 */
export function buildRouteACoverHtml(input: {
  orientation: "portrait" | "landscape";
  fontCss: string;
  cutoutDataUrl: string;
  backdropDataUrl?: string;
  blurredSourceDataUrl?: string;
  maskOpacity?: number;
  mainHeadline: string;
  subHeadline: string;
}): string {
  const {
    orientation,
    fontCss,
    cutoutDataUrl,
    backdropDataUrl,
    blurredSourceDataUrl,
    maskOpacity = 0.42,
    mainHeadline,
    subHeadline,
  } = input;
  const w = orientation === "portrait" ? 1080 : 1440;
  const h = orientation === "portrait" ? 1440 : 1080;
  const h1 = escapeHtml(mainHeadline);
  const h2 = escapeHtml(subHeadline);
  const backdropCss = buildRealBackdropCss({
    backdropDataUrl,
    blurredSourceDataUrl,
    maskOpacity,
  });

  const mainLen = Math.max(1, Array.from(mainHeadline).length);
  const subLen = Math.max(1, Array.from(subHeadline).length);

  if (orientation === "portrait") {
    const mainSize = Math.max(82, Math.min(188, Math.floor(940 / Math.max(4.6, mainLen))));
    const subSize = Math.max(78, Math.min(144, Math.floor(920 / Math.max(4.8, subLen))));
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      ${fontCss}
      *{box-sizing:border-box;margin:0;padding:0}
      html,body{width:${w}px;height:${h}px;position:relative;overflow:hidden;background:#141416}
      ${backdropCss}

      .title-main{
        position:absolute;top:64px;left:32px;right:32px;z-index:20;
        text-align:center;white-space:nowrap;
        font-family:"DouyinSans","AlibabaPuHuiTiHeavy","LiveUpper","PingFang SC","Microsoft YaHei",sans-serif;
        font-size:${mainSize}px;font-weight:900;font-style:italic;line-height:1.12;letter-spacing:2px;
        background:linear-gradient(180deg, #FFF5C6 0%, #F4CE75 56%, #E0A847 100%);
        -webkit-background-clip:text;-webkit-text-fill-color:transparent;
        filter:drop-shadow(0 8px 18px rgba(0,0,0,0.78)) drop-shadow(0 2px 4px rgba(0,0,0,0.62));
      }

      .person-wrap{
        position:absolute;left:50%;bottom:-8px;transform:translateX(-50%);
        width:1020px;height:1120px;z-index:10;
        display:flex;align-items:flex-end;justify-content:center;
      }
      .person-img{
        max-width:100%;max-height:100%;width:auto;height:100%;
        object-fit:contain;object-position:center bottom;
        filter:drop-shadow(0 12px 30px rgba(0,0,0,0.52));
      }

      .title-sub{
        position:absolute;bottom:175px;left:32px;right:32px;z-index:30;
        text-align:center;white-space:nowrap;
        font-family:"DouyinSans","AlibabaPuHuiTiHeavy","LiveUpper","PingFang SC","Microsoft YaHei",sans-serif;
        font-size:${subSize}px;font-weight:900;font-style:italic;line-height:1.15;letter-spacing:2px;
        color:#FFFFFF;
        -webkit-text-stroke:16px #3B1510;
        paint-order:stroke fill;
        filter:drop-shadow(0 10px 18px rgba(0,0,0,0.78));
      }
    </style></head><body>
      <div class="bg-photo"></div>
      <div class="bg-mask"></div>
      <div class="bg-vignette"></div>
      <div class="title-main">${h1}</div>
      <div class="person-wrap"><img class="person-img" src="${cutoutDataUrl}" /></div>
      ${h2 ? `<div class="title-sub">${h2}</div>` : ""}
    </body></html>`;
  }

  // Landscape 4:3 (1440×1080): Never wrap 1-char orphans; auto-fit clean single-line main & sub!
  const mainSize = Math.max(76, Math.min(162, Math.floor(780 / Math.max(4.8, mainLen))));
  const subSize = Math.max(72, Math.min(136, Math.floor(760 / Math.max(4.8, subLen))));
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    ${fontCss}
    *{box-sizing:border-box;margin:0;padding:0}
    html,body{width:${w}px;height:${h}px;position:relative;overflow:hidden;background:#141416}
    ${backdropCss}

    .copy-block{
      position:absolute;left:64px;top:128px;width:860px;z-index:20;
      display:flex;flex-direction:column;align-items:flex-start;gap:30px;
    }
    .title-main{
      white-space:nowrap;
      font-family:"DouyinSans","AlibabaPuHuiTiHeavy","LiveUpper","PingFang SC","Microsoft YaHei",sans-serif;
      font-size:${mainSize}px;font-weight:900;font-style:italic;line-height:1.14;letter-spacing:2px;
      background:linear-gradient(180deg, #FFF5C6 0%, #F4CE75 56%, #E0A847 100%);
      -webkit-background-clip:text;-webkit-text-fill-color:transparent;
      filter:drop-shadow(0 8px 18px rgba(0,0,0,0.78)) drop-shadow(0 2px 4px rgba(0,0,0,0.62));
    }
    .title-sub{
      white-space:nowrap;
      font-family:"DouyinSans","AlibabaPuHuiTiHeavy","LiveUpper","PingFang SC","Microsoft YaHei",sans-serif;
      font-size:${subSize}px;font-weight:900;font-style:italic;line-height:1.15;letter-spacing:2px;
      color:#FFFFFF;
      -webkit-text-stroke:15px #3B1510;
      paint-order:stroke fill;
      filter:drop-shadow(0 10px 18px rgba(0,0,0,0.78));
    }

    .person-wrap{
      position:absolute;right:-16px;bottom:-8px;
      width:780px;height:860px;z-index:15;
      display:flex;align-items:flex-end;justify-content:flex-end;
    }
    .person-img{
      max-width:100%;max-height:100%;width:auto;height:100%;
      object-fit:contain;object-position:right bottom;
      filter:drop-shadow(0 12px 30px rgba(0,0,0,0.52));
    }
  </style></head><body>
    <div class="bg-photo"></div>
    <div class="bg-mask"></div>
    <div class="bg-vignette"></div>
    <div class="person-wrap"><img class="person-img" src="${cutoutDataUrl}" /></div>
    <div class="copy-block">
      <div class="title-main">${h1}</div>
      ${h2 ? `<div class="title-sub">${h2}</div>` : ""}
    </div>
  </body></html>`;
}

export interface RenderRouteACoversResult {
  usedPersonCutout: boolean;
  sourceFramePath: string;
  candidatePaths: string[];
  backdropUsed: CoverBackdropAsset | null;
  backdropProvenance?: AssetProvenance;
  sharedDriveWarning?: string;
  beautyStrength: number;
  maskOpacity: number;
}

export async function renderRouteACovers(input: {
  browser: any;
  ffmpegBin: string;
  videoPath: string;
  totalDurationSec: number;
  workDir: string;
  mainHeadline: string;
  subHeadline: string;
  portraitOutPath: string;
  landscapeOutPath: string;
  shareRootPath?: string;
  explicitBackdropPath?: string;
  maskOpacity?: number;
  beautyStrength?: number;
  sourceFrameOverridePath?: string;
  saveCandidatesDir?: string;
}): Promise<RenderRouteACoversResult> {
  const assetsDir = resolveLiveClipAssetsDir();
  const fontCss = loadLiveClipFontFacesCss(assetsDir);
  const beautyStrength =
    input.beautyStrength !== undefined
      ? Math.max(0, Math.min(1, input.beautyStrength))
      : 0.68;
  const maskOpacity =
    input.maskOpacity !== undefined
      ? Math.max(0.15, Math.min(0.82, input.maskOpacity))
      : 0.42;

  let bestFramePath = input.sourceFrameOverridePath || "";
  let candidatePaths: string[] = [];
  if (!bestFramePath || !fs.existsSync(bestFramePath)) {
    const picked = await pickBestSpeakerFrame({
      ffmpegBin: input.ffmpegBin,
      videoPath: input.videoPath,
      totalDurationSec: input.totalDurationSec,
      workDir: input.workDir,
      saveCandidatesDir: input.saveCandidatesDir,
    });
    bestFramePath = picked.bestPath;
    candidatePaths = picked.candidatePaths;
  } else if (input.saveCandidatesDir && fs.existsSync(input.saveCandidatesDir)) {
    candidatePaths = fs
      .readdirSync(input.saveCandidatesDir)
      .filter((f) => /\.(jpg|jpeg|png)$/i.test(f))
      .sort()
      .map((f) => path.join(input.saveCandidatesDir!, f));
  }

  const pickedBackdrop = pickBackdropForTopic({
    title: input.mainHeadline,
    subtitle: input.subHeadline,
    shareRootPath: input.shareRootPath,
    assetsDir,
    explicitBackdropPath: input.explicitBackdropPath,
  });

  const cutoutPath = path.join(input.workDir, "person_cutout_white_outline.png");
  let usedPersonCutout = await cutoutPersonWithWhiteOutline({
    assetsDir,
    sourceFramePath: bestFramePath,
    outputPngPath: cutoutPath,
    strokePx: 16,
    beautyStrength,
  });
  if (!usedPersonCutout && input.browser) {
    usedPersonCutout = await cutoutPersonCrossPlatformInBrowser({
      browser: input.browser,
      sourceFramePath: bestFramePath,
      outputPngPath: cutoutPath,
      strokePx: 16,
      beautyStrength,
    });
  }

  const blurredSourceDataUrl = fileToImageDataUrl(bestFramePath);
  const cutoutDataUrl = usedPersonCutout
    ? fileToImageDataUrl(cutoutPath)
    : blurredSourceDataUrl;
  const backdropDataUrl = pickedBackdrop.backdrop
    ? fileToImageDataUrl(pickedBackdrop.backdrop.filePath)
    : undefined;

  const pPage = await input.browser.newPage({ viewport: { width: 1080, height: 1440 } });
  try {
    await pPage.setContent(
      buildRouteACoverHtml({
        orientation: "portrait",
        fontCss,
        cutoutDataUrl,
        backdropDataUrl,
        blurredSourceDataUrl,
        maskOpacity,
        mainHeadline: input.mainHeadline,
        subHeadline: input.subHeadline,
      }),
      { waitUntil: "load" },
    );
    await pPage.screenshot({ path: input.portraitOutPath });
  } finally {
    await pPage.close();
  }

  const lPage = await input.browser.newPage({ viewport: { width: 1440, height: 1080 } });
  try {
    await lPage.setContent(
      buildRouteACoverHtml({
        orientation: "landscape",
        fontCss,
        cutoutDataUrl,
        backdropDataUrl,
        blurredSourceDataUrl,
        maskOpacity,
        mainHeadline: input.mainHeadline,
        subHeadline: input.subHeadline,
      }),
      { waitUntil: "load" },
    );
    await lPage.screenshot({ path: input.landscapeOutPath });
  } finally {
    await lPage.close();
  }

  const backdropProvenance: AssetProvenance | undefined = pickedBackdrop.backdrop
    ? {
        kind: "backdrop",
        name: pickedBackdrop.backdrop.name,
        filePath: pickedBackdrop.backdrop.filePath,
        source: pickedBackdrop.backdrop.source,
        sourceLabel: pickedBackdrop.backdrop.sourceLabel,
      }
    : undefined;

  return {
    usedPersonCutout,
    sourceFramePath: bestFramePath,
    candidatePaths,
    backdropUsed: pickedBackdrop.backdrop,
    backdropProvenance,
    sharedDriveWarning: pickedBackdrop.warning,
    beautyStrength,
    maskOpacity,
  };
}
