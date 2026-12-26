import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  teacherPortraits,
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
  framingPreset?: string;
}): Promise<{ bestPath: string; candidatePaths: string[] }> {
  const { ffmpegBin, videoPath, totalDurationSec, workDir, saveCandidatesDir, framingPreset } = input;
  const candDir = saveCandidatesDir || path.join(workDir, "cover_candidates");
  fs.mkdirSync(candDir, { recursive: true });

  // Trim giant top livestream posters on 9:16 sources so every candidate frame clearly shows the speaker's face & expression!
  const faceCropFilter =
    framingPreset === "clean_full"
      ? "thumbnail=n=8"
      : "thumbnail=n=8,crop=iw:if(gt(ih\\,iw*1.4)\\,round(ih*0.58/2)*2\\,ih):0:if(gt(ih\\,iw*1.4)\\,round(ih*0.42/2)*2\\,0)";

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
          faceCropFilter,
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

interface PortraitInfo {
  complete: boolean;
  redPoster: boolean;
  coverage: number;
}

/** All model, graph and WASM reads are served from the installation. No HTTP listener or network fallback. */
async function loadLocalSegmenter(page: any) {
  const installed = path.join(resolveLiveClipAssetsDir(), "selfie");
  const dir = fs.existsSync(installed) ? installed : path.resolve(__dirname, "../../node_modules/@mediapipe/selfie_segmentation");
  if (!fs.existsSync(path.join(dir, "selfie_segmentation.tflite"))) {
    throw new Error("本机缺少离线人像模型，请重新安装工作台。");
  }
  const origin = "https://segmentation.invalid/";
  await page.route("**/*", async (route: any) => {
    const url = route.request().url();
    if (url === origin) return route.fulfill({contentType: "text/html", body: "<!doctype html><body></body>"});
    const file = url.slice(origin.length);
    if (!url.startsWith(origin) || !/^selfie_segmentation[\w.]*\.(wasm|binarypb|data|js|tflite)$/.test(file)) return route.abort();
    return route.fulfill({path: path.join(dir, file)});
  });
  await page.goto(origin);
  await page.addScriptTag({url: origin + "selfie_segmentation.js"});
}

export async function cutoutPersonCrossPlatformInBrowser(input: {
  browser: any;
  sourceFramePath: string;
  outputPngPath: string;
  strokePx?: number;
  beautyStrength?: number;
  requireTransparent?: boolean;
  localPicture?: boolean;
}): Promise<PortraitInfo> {
  const strokePx = Math.max(0, Math.min(28, Math.round(input.strokePx ?? 16)));
  const beauty = Math.max(0, Math.min(1, input.beautyStrength ?? 0.68));
  const srcDataUrl = fileToImageDataUrl(input.sourceFramePath);
  const page = await input.browser.newPage({ offline: true, serviceWorkers: "block" });
  try {
    if (!input.requireTransparent) await loadLocalSegmenter(page);
    const result = await page.evaluate(
      async ({dataUrl, stroke, beautyVal, requireAlpha, local}: {
        dataUrl: string; stroke: number; beautyVal: number; requireAlpha: boolean; local: boolean;
      }) => {
        const img = new Image();
        img.src = dataUrl;
        await img.decode();
        const sw = img.naturalWidth;
        const sh = img.naturalHeight;
        // Remove actual black bars, preserving the hairline on clean cameras.
        const probe = document.createElement("canvas");
        probe.width = 100; probe.height = 160;
        const pc = probe.getContext("2d")!;
        pc.drawImage(img, 0, 0, 100, 160);
        const pixels = pc.getImageData(0, 0, 100, 160).data;
        let red = 0, clear = 0, top = 160, bottom = 0;
        for (let y = 0; y < 160; y++) {
          let lit = 0;
          for (let x = 0; x < 100; x++) {
            const i = (y * 100 + x) * 4;
            const r = pixels[i], g = pixels[i+1], b = pixels[i+2];
            if (pixels[i+3] < 8) clear++;
            if (r+g+b > 65) lit++;
            if (x >= 78 && r > 145 && r > 1.65*g && r > 1.5*b) red++;
          }
          if (lit > 18) { top = Math.min(top, y); bottom = y+1; }
        }
        const hasAlpha = clear > 100;
        if (requireAlpha && !hasAlpha) throw Error("图片没有透明底，请先选择完整的透明 PNG。");
        const trim = !local && !hasAlpha && bottom - top > 40;
        const cropY = trim ? Math.max(top / 160, sh > sw * 1.4 && top < 10 && bottom > 120 ? 0.36 : 0) * sh : 0;
        const cropH = trim ? bottom * sh / 160 - cropY : sh;
        const targetW = Math.min(1080, sw);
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

        const maskCanvas = document.createElement("canvas");
        maskCanvas.width = targetW;
        maskCanvas.height = targetH;
        const mkCtx = maskCanvas.getContext("2d", {willReadFrequently:true})!;
        if (hasAlpha) {
          mkCtx.drawImage(c, 0, 0);
        } else {
          const Model = (window as any).SelfieSegmentation;
          const model = new Model({locateFile: (file: string) => location.origin + "/" + file});
          model.setOptions({modelSelection: 0, selfieMode: false});
          model.onResults((r: {segmentationMask: CanvasImageSource}) => {
            mkCtx.drawImage(r.segmentationMask, 0, 0, targetW, targetH);
          });
          try {
            await model.send({image: c});
          } finally {
            await model.close();
          }
        }
        const matte = mkCtx.getImageData(0, 0, targetW, targetH);
        let n = 0, x0 = targetW, x1 = 0, y0 = targetH, y1 = 0, edge = 0;
        for (let j = 0; j < targetW * targetH; j++) {
          const i = j*4+3;
          const a = Math.max(0, Math.min(1, (matte.data[i]/255-.12)/.76));
          if (!hasAlpha) matte.data[i] = Math.round(a*a*(3-2*a)*255);
          if (matte.data[i] < 128) continue;
          const x = j%targetW, y = Math.floor(j/targetW);
          x0 = Math.min(x0,x); x1 = Math.max(x1,x);
          y0 = Math.min(y0,y); y1 = Math.max(y1,y);
          if (x === 0 || x === targetW-1) edge++;
          n++;
        }
        const coverage = n/(targetW*targetH);
        const complete = coverage > .075 && coverage < .90 && (x1-x0) > targetW*.2 &&
          (y1-y0) > targetH*.42 && edge < targetH*.7 && y0 > 0;
        mkCtx.putImageData(matte,0,0);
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

        const steps = stroke ? 48 : 0;
        for (let k = 0; k < steps; k += 1) {
          const ang = (Math.PI * 2 * k) / steps;
          octx.drawImage(whiteMask, pad + Math.cos(ang) * stroke, pad + Math.sin(ang) * stroke);
        }

        const personLayer = document.createElement("canvas");
        personLayer.width = targetW;
        personLayer.height = targetH;
        const pCtx = personLayer.getContext("2d")!;
        pCtx.drawImage(c, 0, 0);
        if (!hasAlpha) pCtx.globalCompositeOperation = "destination-in";
        if (!hasAlpha) pCtx.drawImage(maskCanvas, 0, 0);

        octx.drawImage(personLayer, pad, pad);
        const final = document.createElement("canvas");
        const margin = stroke ? stroke+2 : 4;
        final.width = Math.max(1, x1-x0+1+2*margin);
        final.height = Math.max(1, y1-y0+1+margin+(stroke ? 0 : 4));
        final.getContext("2d")!.drawImage(out, margin-pad-x0, margin-pad-y0);
        return {png: final.toDataURL("image/png").split(",")[1], complete, coverage, redPoster: red > 105};
      },
      {dataUrl: srcDataUrl, stroke: strokePx, beautyVal: beauty, requireAlpha: !!input.requireTransparent, local: !!input.localPicture},
    );
    await fs.promises.writeFile(input.outputPngPath, Buffer.from(result.png, "base64"));
    return {complete: result.complete, coverage: result.coverage, redPoster: result.redPoster};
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
        background:rgba(0, 0, 0, ${opacity.toFixed(2)});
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
export interface CoverAdjustments {
  personScale?: number;
  personOffset?: number;
  mainSizeDelta?: number;
  subSizeDelta?: number;
}

export function buildRouteACoverHtml(input: CoverAdjustments & {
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
  const clamp = (n: number | undefined, def: number, min: number, max: number) =>
    Number.isFinite(n) ? Math.max(min, Math.min(n!, max)) : def;
  const personCss = "transform-origin: center bottom;transform:translateX(" +
    clamp(input.personOffset, 0, -240, 240) + "px) scale(" + clamp(input.personScale, 1, .65, 1.4) + ");";
  const mainDelta = clamp(input.mainSizeDelta, 0, -32, 32);
  const subDelta = clamp(input.subSizeDelta, 0, -32, 32);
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
    const mainSize = Math.min(188, Math.floor(912 / Math.max(4.6, mainLen)));
    const subSize = Math.min(144, Math.floor(896 / Math.max(4.8, subLen)));
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      ${fontCss}
      *{box-sizing:border-box;margin:0;padding:0}
      html,body{width:${w}px;height:${h}px;position:relative;overflow:hidden;background:#141416}
      ${backdropCss}

      .title-main{
        position:absolute;top:64px;left:32px;right:32px;z-index:20;
        text-align:center;white-space:nowrap;
        font-family:"DouyinSans","AlibabaPuHuiTiHeavy","LiveUpper","PingFang SC","Microsoft YaHei",sans-serif;
        font-size:${mainSize + mainDelta}px;font-weight:900;font-style:italic;line-height:1.12;letter-spacing:2px;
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
        ${personCss}
        max-width:100%;max-height:100%;width:auto;height:100%;
        object-fit:contain;object-position:center bottom;
        filter:drop-shadow(0 12px 30px rgba(0,0,0,0.52));
      }

      .title-sub{
        position:absolute;bottom:175px;left:32px;right:32px;z-index:30;
        text-align:center;white-space:nowrap;
        font-family:"DouyinSans","AlibabaPuHuiTiHeavy","LiveUpper","PingFang SC","Microsoft YaHei",sans-serif;
        font-size:${subSize + subDelta}px;font-weight:900;font-style:italic;line-height:1.15;letter-spacing:2px;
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
  const mainSize = Math.min(156, Math.floor(694 / Math.max(4.8, mainLen)));
  const subSize = Math.min(132, Math.floor(664 / Math.max(4.8, subLen)));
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
      font-size:${mainSize + mainDelta}px;font-weight:900;font-style:italic;line-height:1.14;letter-spacing:2px;
      background:linear-gradient(180deg, #FFF5C6 0%, #F4CE75 56%, #E0A847 100%);
      -webkit-background-clip:text;-webkit-text-fill-color:transparent;
      filter:drop-shadow(0 8px 18px rgba(0,0,0,0.78)) drop-shadow(0 2px 4px rgba(0,0,0,0.62));
    }
    .title-sub{
      white-space:nowrap;
      font-family:"DouyinSans","AlibabaPuHuiTiHeavy","LiveUpper","PingFang SC","Microsoft YaHei",sans-serif;
      font-size:${subSize + subDelta}px;font-weight:900;font-style:italic;line-height:1.15;letter-spacing:2px;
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
        ${personCss}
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
  cutoutPath: string;
  outlinedPath: string;
  portraitSource: "auto" | "library" | "local";
  portraitComplete: boolean;
  portraitWarning?: string;
  usedPersonCutout: boolean;
  sourceFramePath: string;
  candidatePaths: string[];
  backdropUsed: CoverBackdropAsset | null;
  backdropProvenance?: AssetProvenance;
  sharedDriveWarning?: string;
  beautyStrength: number;
  maskOpacity: number;
}

export async function renderRouteACovers(input: CoverAdjustments & {
  teacher?: string;
  framingPreset?: string;
  portraitOverride?: {source: "local" | "library"; filePath: string};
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
      framingPreset: input.framingPreset,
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

  const cutoutPath = path.join(input.workDir, "person.png");
  const outlined = path.join(input.workDir, "person_outline.png");
  let portraitSource: RenderRouteACoversResult["portraitSource"] = input.portraitOverride?.source || "auto";
  let portraitWarning: string | undefined;
  const processPortrait = async (file: string, source: typeof portraitSource) => {
    // Keep the macOS Vision path. Only add the white outline when composing the cover.
    const native = source === "auto" && await cutoutPersonWithWhiteOutline({
      assetsDir, sourceFramePath: file, outputPngPath: cutoutPath, strokePx: 0, beautyStrength
    });
    return cutoutPersonCrossPlatformInBrowser({
      browser: input.browser, sourceFramePath: native ? cutoutPath : file, outputPngPath: cutoutPath,
      strokePx: 0, beautyStrength: native || source === "library" ? 0 : beautyStrength,
      requireTransparent: native || source === "library", localPicture: source !== "auto"
    });
  };
  let info: PortraitInfo | undefined;
  try {
    info = await processPortrait(input.portraitOverride?.filePath || bestFramePath, portraitSource);
  } catch (err) {
    if (portraitSource !== "auto") throw err;
  }
  if (portraitSource === "auto" && (input.framingPreset === "trim_right_poster" || info?.redPoster || !info?.complete)) {
    const library = await teacherPortraits(input.shareRootPath || "", input.teacher || "").catch(() => []);
    const original = path.join(input.workDir, "original-person.png");
    if (info) await fs.promises.copyFile(cutoutPath, original);
    for (const file of library) {
      try {
        const candidate = await processPortrait(file, "library");
        if (!candidate.complete) continue;
        info = candidate;
        portraitSource = "library";
        break;
      } catch { /* Ignore unreadable or opaque PNGs. Never search other teachers. */ }
    }
    if (portraitSource === "auto" && info) {
      await fs.promises.copyFile(original, cutoutPath);
      portraitWarning = "未找到同老师完整人像，请检查当前封面，或在封面页选择本地图片。";
    }
  }
  if (!info || info.coverage < .04 || info.coverage > .96) {
    throw new Error("未识别到完整人像，请在封面页换一帧、选择本地图片或补充该老师的透明 PNG。");
  }
  if (portraitSource === "library" && !info.complete) throw new Error("库内图片不完整，请换一张透明人像。");
  if (!info.complete) portraitWarning = "人物可能残缺，请换一帧或选择本地完整人像。";
  await cutoutPersonCrossPlatformInBrowser({
    browser: input.browser, sourceFramePath: cutoutPath, outputPngPath: outlined,
    requireTransparent: true, strokePx: 14, beautyStrength: 0
  });
  const blurredSourceDataUrl = fileToImageDataUrl(bestFramePath);
  const cutoutDataUrl = fileToImageDataUrl(outlined);
  const backdropDataUrl = pickedBackdrop.backdrop
    ? fileToImageDataUrl(pickedBackdrop.backdrop.filePath)
    : undefined;

  const pPage = await input.browser.newPage({ viewport: { width: 1080, height: 1440 } });
  try {
    await pPage.setContent(
      buildRouteACoverHtml({
        ...input,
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
    await pPage.evaluate(() => document.fonts.ready.then(() => true));
    await pPage.screenshot({ path: input.portraitOutPath });
  } finally {
    await pPage.close();
  }

  const lPage = await input.browser.newPage({ viewport: { width: 1440, height: 1080 } });
  try {
    await lPage.setContent(
      buildRouteACoverHtml({
        ...input,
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
    await lPage.evaluate(() => document.fonts.ready.then(() => true));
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
    usedPersonCutout: true,
    cutoutPath, outlinedPath: outlined, portraitSource, portraitComplete: info.complete && !(portraitSource === "auto" && info.redPoster), portraitWarning,
    sourceFramePath: bestFramePath,
    candidatePaths,
    backdropUsed: pickedBackdrop.backdrop,
    backdropProvenance,
    sharedDriveWarning: pickedBackdrop.warning,
    beautyStrength,
    maskOpacity,
  };
}
