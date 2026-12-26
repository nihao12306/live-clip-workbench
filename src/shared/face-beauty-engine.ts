import type { TeacherBeautyParams } from "./jianying-review";

export interface FaceLandmark {
  x: number;
  y: number;
  z?: number;
}

// Canonical MediaPipe FaceMesh 468-point contour indices
const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379,
  378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127,
  162, 21, 54, 103, 67, 109,
];
const LEFT_EYE = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7];
const RIGHT_EYE = [263, 466, 388, 387, 386, 385, 384, 398, 362, 382, 381, 380, 374, 373, 390, 249];
const LEFT_BROW = [46, 53, 52, 65, 55, 107, 66, 105, 63, 70];
const RIGHT_BROW = [276, 283, 282, 295, 285, 336, 296, 334, 293, 300];
const LIPS_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
const NOSE_BASE = [98, 97, 2, 326, 327, 294, 278, 344, 440, 275, 4, 45, 220, 115, 48, 64];
const LEFT_UNDER_EYE = [33, 7, 163, 144, 145, 153, 154, 155, 133, 243, 128, 121, 120, 119, 118, 117, 111];
const RIGHT_UNDER_EYE = [263, 249, 390, 373, 374, 380, 381, 382, 362, 463, 357, 350, 349, 348, 347, 346, 340];
const LEFT_JAW = [234, 93, 132, 58, 172, 136, 150];
const RIGHT_JAW = [454, 323, 361, 288, 397, 365, 379];

export function hasActiveFaceBeauty(params?: Partial<TeacherBeautyParams> | null): boolean {
  if (!params) return false;
  return (
    Number(params.smooth ?? 0) > 0 ||
    Number(params.whiten ?? 0) > 0 ||
    Number(params.even_skin ?? 0) > 0 ||
    Number(params.remove_dark_circles ?? 0) > 0 ||
    Number(params.remove_blemish ?? 0) > 0 ||
    Number(params.slim_face ?? 0) > 0 ||
    Number(params.big_eye ?? 0) > 0
  );
}

export function smoothLandmarks(
  prev: FaceLandmark[] | null,
  next: FaceLandmark[],
  alpha = 0.48,
): FaceLandmark[] {
  if (!prev || prev.length !== next.length) return next.map((p) => ({ x: p.x, y: p.y }));
  return next.map((p, i) => ({
    x: prev[i]!.x * (1 - alpha) + p.x * alpha,
    y: prev[i]!.y * (1 - alpha) + p.y * alpha,
  }));
}

function expandPoly(
  pts: Array<{ x: number; y: number }>,
  scaleX: number,
  scaleY = scaleX,
): Array<{ x: number; y: number }> {
  if (!pts.length) return pts;
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= pts.length;
  cy /= pts.length;
  return pts.map((p) => ({
    x: cx + (p.x - cx) * scaleX,
    y: cy + (p.y - cy) * scaleY,
  }));
}

function tracePoly(
  ctx: CanvasRenderingContext2D,
  pts: Array<{ x: number; y: number }>,
): void {
  if (pts.length < 3) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (let i = 1; i < pts.length; i += 1) {
    ctx.lineTo(pts[i]!.x, pts[i]!.y);
  }
  ctx.closePath();
}

function applyLocalFaceWarp(
  srcData: Uint8ClampedArray,
  dstData: Uint8ClampedArray,
  w: number,
  h: number,
  toLocal: (idx: number) => { x: number; y: number },
  slimStrength: number,
  bigEyeStrength: number,
): void {
  const nose = toLocal(4);
  const chin = toLocal(152);
  const faceW = Math.max(20, Math.hypot(toLocal(454).x - toLocal(234).x, toLocal(454).y - toLocal(234).y));

  // Build bilateral slim-face pull vectors (pull jaw/cheeks inward smoothly toward lower-midline)
  const pulls: Array<{ cx: number; cy: number; dx: number; dy: number; r: number; r2: number }> = [];
  if (slimStrength > 0.01) {
    const pullMag = faceW * 0.075 * slimStrength;
    const radius = faceW * 0.32;
    const r2 = radius * radius;
    const centerX = nose.x * 0.55 + chin.x * 0.45;
    const centerY = nose.y * 0.35 + chin.y * 0.65;
    for (const jawIdx of [...LEFT_JAW, ...RIGHT_JAW]) {
      const p = toLocal(jawIdx);
      const vx = centerX - p.x;
      const vy = (centerY - p.y) * 0.35;
      const len = Math.max(1, Math.hypot(vx, vy));
      // Inverse mapping: destination pulls inward => source samples outward (-vx)
      pulls.push({
        cx: p.x,
        cy: p.y,
        dx: -(vx / len) * pullMag,
        dy: -(vy / len) * pullMag,
        r: radius,
        r2,
      });
    }
  }

  // Build left/right eye radial magnification lenses
  const eyes: Array<{ cx: number; cy: number; r: number; r2: number; k: number }> = [];
  if (bigEyeStrength > 0.01) {
    for (const [cA, cB, topIdx, botIdx] of [
      [33, 133, 159, 145],
      [263, 362, 386, 374],
    ] as const) {
      const pA = toLocal(cA);
      const pB = toLocal(cB);
      const pT = toLocal(topIdx);
      const pD = toLocal(botIdx);
      const cx = (pA.x + pB.x + pT.x + pD.x) / 4;
      const cy = (pA.y + pB.y + pT.y + pD.y) / 4;
      const eyeW = Math.hypot(pA.x - pB.x, pA.y - pB.y);
      const r = Math.max(8, eyeW * 1.12);
      eyes.push({ cx, cy, r, r2: r * r, k: 0.22 * bigEyeStrength });
    }
  }

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let sx = x;
      let sy = y;

      for (let i = 0; i < pulls.length; i += 1) {
        const pl = pulls[i]!;
        const dx = sx - pl.cx;
        const dy = sy - pl.cy;
        const d2 = dx * dx + dy * dy;
        if (d2 < pl.r2) {
          const u = 1 - Math.sqrt(d2) / pl.r;
          const weight = u * u * (3 - 2 * u);
          // Average weight gently across 7 jaw points
          sx += pl.dx * weight * 0.26;
          sy += pl.dy * weight * 0.26;
        }
      }

      for (let i = 0; i < eyes.length; i += 1) {
        const ey = eyes[i]!;
        const dx = sx - ey.cx;
        const dy = sy - ey.cy;
        const d2 = dx * dx + dy * dy;
        if (d2 < ey.r2) {
          const u = 1 - Math.sqrt(d2) / ey.r;
          const scale = 1 - ey.k * u * u;
          sx = ey.cx + dx * scale;
          sy = ey.cy + dy * scale;
        }
      }

      const x0 = Math.max(0, Math.min(w - 2, Math.floor(sx)));
      const y0 = Math.max(0, Math.min(h - 2, Math.floor(sy)));
      const fx = Math.max(0, Math.min(1, sx - x0));
      const fy = Math.max(0, Math.min(1, sy - y0));

      const i00 = (y0 * w + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + w * 4;
      const i11 = i01 + 4;
      const outIdx = (y * w + x) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      dstData[outIdx] = srcData[i00]! * w00 + srcData[i10]! * w10 + srcData[i01]! * w01 + srcData[i11]! * w11;
      dstData[outIdx + 1] = srcData[i00 + 1]! * w00 + srcData[i10 + 1]! * w10 + srcData[i01 + 1]! * w01 + srcData[i11 + 1]! * w11;
      dstData[outIdx + 2] = srcData[i00 + 2]! * w00 + srcData[i10 + 2]! * w10 + srcData[i01 + 2]! * w01 + srcData[i11 + 2]! * w11;
      dstData[outIdx + 3] = 255;
    }
  }
}

export class FaceBeautyProcessor {
  private roiCanvas = document.createElement("canvas");
  private blurCanvas = document.createElement("canvas");
  private maskCanvas = document.createElement("canvas");
  private underEyeCanvas = document.createElement("canvas");
  private outerMaskCanvas = document.createElement("canvas");
  private layerCanvas = document.createElement("canvas");

  /**
   * Draw REAL face-only beauty (skin smoothing, face-only whitening, under-eye dark-circle reduction,
   * and bilateral slim-face / big-eye geometric warp) strictly onto the detected face region of `targetCtx`.
   * Zero background pixels outside the face are brightened or blurred!
   */
  renderFaceOnly(opts: {
    targetCtx: CanvasRenderingContext2D;
    source: HTMLVideoElement | HTMLCanvasElement | HTMLImageElement;
    srcWidth: number;
    srcHeight: number;
    dstWidth: number;
    dstHeight: number;
    landmarks: FaceLandmark[];
    params: Partial<TeacherBeautyParams>;
    maxRoiDim?: number;
  }): void {
    const {
      targetCtx,
      source,
      srcWidth,
      srcHeight,
      dstWidth,
      dstHeight,
      landmarks,
      params,
      maxRoiDim = 360,
    } = opts;
    if (!landmarks || landmarks.length < 468 || !hasActiveFaceBeauty(params)) return;

    const smooth = Math.max(0, Math.min(100, Number(params.smooth ?? 0))) / 100;
    const whiten = Math.max(0, Math.min(100, Number(params.whiten ?? 0))) / 100;
    const evenSkin = Math.max(0, Math.min(100, Number(params.even_skin ?? 0))) / 100;
    const darkCircles = Math.max(0, Math.min(100, Number(params.remove_dark_circles ?? 0))) / 100;
    const blemish = Math.max(0, Math.min(100, Number(params.remove_blemish ?? 0))) / 100;
    const slimFace = Math.max(0, Math.min(100, Number(params.slim_face ?? 0))) / 100;
    const bigEye = Math.max(0, Math.min(100, Number(params.big_eye ?? 0))) / 100;

    // 1. Compute face oval bounding box in normalized coordinates
    let minX = 1;
    let minY = 1;
    let maxX = 0;
    let maxY = 0;
    for (const idx of FACE_OVAL) {
      const p = landmarks[idx];
      if (!p) continue;
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const fw = maxX - minX;
    const fh = maxY - minY;
    if (fw < 0.04 || fh < 0.04) return;

    const padX = fw * 0.24;
    const padY = fh * 0.22;
    const nX0 = Math.max(0, minX - padX);
    const nY0 = Math.max(0, minY - padY);
    const nX1 = Math.min(1, maxX + padX);
    const nY1 = Math.min(1, maxY + padY);
    const nW = nX1 - nX0;
    const nH = nY1 - nY0;

    const dx = nX0 * dstWidth;
    const dy = nY0 * dstHeight;
    const dw = nW * dstWidth;
    const dh = nH * dstHeight;

    const scale = Math.min(1, maxRoiDim / Math.max(dw, dh, 1));
    const rw = Math.max(32, Math.round(dw * scale));
    const rh = Math.max(32, Math.round(dh * scale));

    const toLocal = (idx: number) => {
      const p = landmarks[idx]!;
      return {
        x: ((p.x - nX0) / nW) * rw,
        y: ((p.y - nY0) / nH) * rh,
      };
    };

    for (const cv of [
      this.roiCanvas,
      this.blurCanvas,
      this.maskCanvas,
      this.underEyeCanvas,
      this.outerMaskCanvas,
      this.layerCanvas,
    ]) {
      if (cv.width !== rw || cv.height !== rh) {
        cv.width = rw;
        cv.height = rh;
      }
    }

    const rCtx = this.roiCanvas.getContext("2d", { willReadFrequently: true })!;
    rCtx.clearRect(0, 0, rw, rh);
    rCtx.drawImage(
      source,
      nX0 * srcWidth,
      nY0 * srcHeight,
      nW * srcWidth,
      nH * srcHeight,
      0,
      0,
      rw,
      rh,
    );

    // 2. Real geometric slim-face & big-eye warp strictly inside face ROI
    if (slimFace > 0.01 || bigEye > 0.01) {
      const srcImg = rCtx.getImageData(0, 0, rw, rh);
      const dstImg = rCtx.createImageData(rw, rh);
      applyLocalFaceWarp(srcImg.data, dstImg.data, rw, rh, toLocal, slimFace, bigEye);
      rCtx.putImageData(dstImg, 0, 0);
    }

    // 3. Build precision feathered SKIN-ONLY mask (face oval MINUS eyes, brows, lips!)
    const mCtx = this.maskCanvas.getContext("2d")!;
    mCtx.clearRect(0, 0, rw, rh);
    const ovalPts = FACE_OVAL.map(toLocal);
    const featherPx = Math.max(4, Math.round(rw * 0.032));
    mCtx.save();
    mCtx.filter = `blur(${featherPx}px)`;
    mCtx.fillStyle = "#FFFFFF";
    tracePoly(mCtx, ovalPts);
    mCtx.fill();
    mCtx.restore();

    // Carve out expanded eyes (protects eyelashes & glasses frames!), eyebrows, nostrils, and lips so features stay 100% razor sharp!
    mCtx.save();
    mCtx.globalCompositeOperation = "destination-out";
    mCtx.filter = `blur(${Math.max(2, Math.round(rw * 0.012))}px)`;
    mCtx.fillStyle = "#000000";
    tracePoly(mCtx, expandPoly(LEFT_EYE.map(toLocal), 1.48, 1.75));
    mCtx.fill();
    tracePoly(mCtx, expandPoly(RIGHT_EYE.map(toLocal), 1.48, 1.75));
    mCtx.fill();
    tracePoly(mCtx, expandPoly(LEFT_BROW.map(toLocal), 1.28, 1.45));
    mCtx.fill();
    tracePoly(mCtx, expandPoly(RIGHT_BROW.map(toLocal), 1.28, 1.45));
    mCtx.fill();
    tracePoly(mCtx, expandPoly(LIPS_OUTER.map(toLocal), 1.14, 1.18));
    mCtx.fill();
    tracePoly(mCtx, expandPoly(NOSE_BASE.map(toLocal), 1.05, 1.05));
    mCtx.fill();
    mCtx.restore();

    // 4. Real skin-only smoothing (磨皮 + 匀肤 + 祛斑痘) — crisp natural studio skin without milky haze!
    const smoothMix = Math.min(0.56, smooth * 0.38 + evenSkin * 0.16 + blemish * 0.18);
    if (smoothMix > 0.02) {
      const bCtx = this.blurCanvas.getContext("2d")!;
      bCtx.clearRect(0, 0, rw, rh);
      const blurRadius = Math.max(1.6, (rw / 260) * (1.8 + smooth * 3.1 + blemish * 2.0));
      bCtx.save();
      bCtx.filter = `blur(${blurRadius.toFixed(1)}px)`;
      bCtx.drawImage(this.roiCanvas, 0, 0);
      bCtx.restore();

      // Clip smoothed skin strictly through skinMaskCanvas
      const lCtx = this.layerCanvas.getContext("2d")!;
      lCtx.clearRect(0, 0, rw, rh);
      lCtx.drawImage(this.blurCanvas, 0, 0);
      lCtx.globalCompositeOperation = "destination-in";
      lCtx.drawImage(this.maskCanvas, 0, 0);
      lCtx.globalCompositeOperation = "source-over";

      rCtx.save();
      rCtx.globalAlpha = smoothMix;
      rCtx.drawImage(this.layerCanvas, 0, 0);
      rCtx.restore();
    }

    // 5. Real under-eye dark-circle reduction (祛黑眼圈: strictly below lower eyelids, protecting eyes & lashes!)
    if (darkCircles > 0.02) {
      const uCtx = this.underEyeCanvas.getContext("2d")!;
      uCtx.clearRect(0, 0, rw, rh);
      uCtx.save();
      uCtx.filter = `blur(${Math.max(2, Math.round(rw * 0.015))}px)`;
      uCtx.fillStyle = "#FFFFFF";
      tracePoly(uCtx, LEFT_UNDER_EYE.map(toLocal));
      uCtx.fill();
      tracePoly(uCtx, RIGHT_UNDER_EYE.map(toLocal));
      uCtx.fill();
      uCtx.restore();

      // Carve out expanded eye area so lower lashes & glasses stay crisp
      uCtx.save();
      uCtx.globalCompositeOperation = "destination-out";
      uCtx.filter = "blur(2px)";
      tracePoly(uCtx, expandPoly(LEFT_EYE.map(toLocal), 1.35, 1.55));
      uCtx.fill();
      tracePoly(uCtx, expandPoly(RIGHT_EYE.map(toLocal), 1.35, 1.55));
      uCtx.fill();
      uCtx.restore();

      const lCtx = this.layerCanvas.getContext("2d")!;
      lCtx.clearRect(0, 0, rw, rh);
      lCtx.save();
      lCtx.filter = `blur(${Math.max(1.5, rw * 0.01).toFixed(1)}px) brightness(${(1 + darkCircles * 0.12).toFixed(3)})`;
      lCtx.drawImage(this.roiCanvas, 0, 0);
      lCtx.restore();
      lCtx.globalCompositeOperation = "destination-in";
      lCtx.drawImage(this.underEyeCanvas, 0, 0);
      lCtx.globalCompositeOperation = "source-over";

      rCtx.save();
      rCtx.globalAlpha = Math.min(0.55, darkCircles * 0.52);
      rCtx.drawImage(this.layerCanvas, 0, 0);
      rCtx.restore();
    }

    // 6. Real face-only whitening & natural rosy glow (美白 + 匀肤 — ZERO background brightening, ZERO milky washout!)
    const whitenMix = Math.min(0.46, whiten * 0.34 + evenSkin * 0.12);
    if (whitenMix > 0.015) {
      const lCtx = this.layerCanvas.getContext("2d")!;
      lCtx.clearRect(0, 0, rw, rh);
      lCtx.fillStyle = "#FFF8F0";
      lCtx.fillRect(0, 0, rw, rh);
      lCtx.globalCompositeOperation = "destination-in";
      lCtx.drawImage(this.maskCanvas, 0, 0);
      lCtx.globalCompositeOperation = "source-over";

      rCtx.save();
      rCtx.globalCompositeOperation = "soft-light";
      rCtx.globalAlpha = whitenMix;
      rCtx.drawImage(this.layerCanvas, 0, 0);
      rCtx.globalCompositeOperation = "screen";
      rCtx.globalAlpha = whiten * 0.085;
      rCtx.drawImage(this.layerCanvas, 0, 0);
      rCtx.restore();
    }

    // 7. Soft outer blend mask so modified face ROI merges seamlessly onto video (ZERO box seam!)
    const oCtx = this.outerMaskCanvas.getContext("2d")!;
    oCtx.clearRect(0, 0, rw, rh);
    const outerPad = slimFace > 0.01 ? 1.16 : 1.05;
    const cx = rw / 2;
    const cy = rh / 2;
    const expandedOval = ovalPts.map((p) => ({
      x: cx + (p.x - cx) * outerPad,
      y: cy + (p.y - cy) * outerPad,
    }));
    oCtx.save();
    oCtx.filter = `blur(${Math.max(6, Math.round(rw * 0.045))}px)`;
    oCtx.fillStyle = "#FFFFFF";
    tracePoly(oCtx, expandedOval);
    oCtx.fill();
    oCtx.restore();

    const lCtx = this.layerCanvas.getContext("2d")!;
    lCtx.clearRect(0, 0, rw, rh);
    lCtx.drawImage(this.roiCanvas, 0, 0);
    lCtx.globalCompositeOperation = "destination-in";
    lCtx.drawImage(this.outerMaskCanvas, 0, 0);
    lCtx.globalCompositeOperation = "source-over";

    targetCtx.save();
    targetCtx.drawImage(this.layerCanvas, 0, 0, rw, rh, dx, dy, dw, dh);
    targetCtx.restore();
  }
}

let faceMeshScriptPromise: Promise<void> | null = null;

/** Load offline MediaPipe FaceMesh JS + WASM from our loopback LocalMediaServer (ZERO external network!). */
export async function createOfflineFaceMeshTracker(
  faceMeshBaseUrl: string,
  token: string,
): Promise<{
  detect: (input: HTMLVideoElement | HTMLCanvasElement | HTMLImageElement) => Promise<FaceLandmark[] | null>;
  close: () => void;
} | null> {
  if (!faceMeshBaseUrl || !token) return null;
  const cleanBase = faceMeshBaseUrl.replace(/\/+$/, "");

  if (!faceMeshScriptPromise) {
    faceMeshScriptPromise = new Promise<void>((resolve, reject) => {
      if ((window as any).FaceMesh) {
        resolve();
        return;
      }
      const script = document.createElement("script");
      script.src = `${cleanBase}/face_mesh.js?token=${token}`;
      script.onload = () => resolve();
      script.onerror = () => {
        faceMeshScriptPromise = null;
        reject(new Error("无法加载离线人脸网格组件"));
      };
      document.head.appendChild(script);
    });
  }

  try {
    await faceMeshScriptPromise;
  } catch {
    return null;
  }

  const FaceMeshCtor = (window as any).FaceMesh;
  if (!FaceMeshCtor) return null;

  const mesh = new FaceMeshCtor({
    locateFile: (file: string) => `${cleanBase}/${file}?token=${token}`,
  });
  mesh.setOptions({
    maxNumFaces: 1,
    refineLandmarks: false,
    minDetectionConfidence: 0.45,
    minTrackingConfidence: 0.45,
  });

  let pendingResolve: ((lm: FaceLandmark[] | null) => void) | null = null;
  mesh.onResults((results: { multiFaceLandmarks?: FaceLandmark[][] }) => {
    const lm = results?.multiFaceLandmarks?.[0] ?? null;
    if (pendingResolve) {
      const fn = pendingResolve;
      pendingResolve = null;
      fn(lm);
    }
  });

  let busy = false;
  let closed = false;

  return {
    detect: async (input) => {
      if (closed || busy) return null;
      busy = true;
      try {
        return await new Promise<FaceLandmark[] | null>((resolve) => {
          const timer = window.setTimeout(() => {
            if (pendingResolve) {
              pendingResolve = null;
              resolve(null);
            }
          }, 4000);
          pendingResolve = (lm) => {
            window.clearTimeout(timer);
            resolve(lm);
          };
          Promise.resolve(mesh.send({ image: input })).catch(() => {
            window.clearTimeout(timer);
            if (pendingResolve) {
              pendingResolve = null;
              resolve(null);
            }
          });
        });
      } finally {
        busy = false;
      }
    },
    close: () => {
      closed = true;
      try {
        void mesh.close?.();
      } catch {
        // ignore
      }
    },
  };
}
