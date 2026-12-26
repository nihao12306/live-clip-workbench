import { hasActiveChestCustomLayer } from "../shared/custom-visual-layer";
import { semanticLines } from "../shared/subtitle-lines";
import type {
  NormalizedBox,
  ReviewEditableCue,
  ReviewEditableProject,
  ReviewMosaicBox,
  TeacherBeautyParams,
} from "../shared/jianying-review";

const GOLD = "#F3DF87";

const STYLE_COLOR: Record<string, { bg: string | null; color: string }> = {
  schoolgrid: { bg: null, color: GOLD },
  plain: { bg: null, color: GOLD },
  major: { bg: null, color: GOLD },
  white: { bg: null, color: "white" },
  cream: { bg: null, color: GOLD },
  yellow: { bg: null, color: GOLD },
  school: { bg: null, color: GOLD },
  pair: { bg: null, color: GOLD },
  compare: { bg: null, color: GOLD },
  group: { bg: null, color: GOLD },
  flowchart: { bg: null, color: GOLD },
  bars: { bg: null, color: GOLD },
  specs: { bg: null, color: GOLD },
  summary: { bg: null, color: GOLD },
};

const loadedFonts = new Set<string>();
const loadedImages = new Map<string, HTMLImageElement | "loading" | "error">();

export function ensureLiveClipFontsLoaded(
  assetsBaseUrl?: string,
  assetsToken?: string,
  onReady?: () => void,
): void {
  if (!assetsBaseUrl || !assetsToken) return;
  const specs: Array<[string, string]> = [
    ["LivePreviewPuHuiTi", `${assetsBaseUrl}/fonts/AlibabaPuHuiTi-3-85-Bold.ttf?token=${assetsToken}`],
    ["LivePreviewDouyin", `${assetsBaseUrl}/fonts/DouyinSansBold.otf?token=${assetsToken}`],
    ["LivePreviewCaption", `${assetsBaseUrl}/fonts/AlimamaShuHeiTi-Bold.ttf?token=${assetsToken}`],
  ];
  for (const [family, url] of specs) {
    if (loadedFonts.has(family)) continue;
    loadedFonts.add(family);
    const ff = new FontFace(family, `url("${url}")`);
    void ff
      .load()
      .then((loaded) => {
        document.fonts.add(loaded);
        onReady?.();
      })
      .catch(() => undefined);
  }
}

function getLogoImage(
  name: string,
  assetsBaseUrl?: string,
  assetsToken?: string,
  logoUrls?: Record<string, string>,
  onLoaded?: () => void,
): HTMLImageElement | null {
  const clean = String(name || "").trim();
  if (!clean) return null;
  const cached = loadedImages.get(clean);
  if (cached && cached !== "loading" && cached !== "error") return cached;
  if (cached === "loading" || cached === "error") return null;

  const explicitUrl = logoUrls?.[clean];
  const url =
    explicitUrl ||
    (assetsBaseUrl && assetsToken
      ? `${assetsBaseUrl}/crests/${encodeURIComponent(clean)}.png?token=${assetsToken}`
      : "");
  if (!url) return null;

  loadedImages.set(clean, "loading");
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    loadedImages.set(clean, img);
    onLoaded?.();
  };
  img.onerror = () => {
    loadedImages.set(clean, "error");
  };
  img.src = url;
  return null;
}

export function computeBeautyPreviewFilter(params?: Partial<TeacherBeautyParams> | null): string {
  if (!params) return "none";
  const smooth = Math.max(0, Math.min(100, Number(params.smooth ?? 0)));
  const whiten = Math.max(0, Math.min(100, Number(params.whiten ?? 0)));
  const evenSkin = Math.max(0, Math.min(100, Number(params.even_skin ?? 0)));
  const darkCircles = Math.max(0, Math.min(100, Number(params.remove_dark_circles ?? 0)));
  const blemish = Math.max(0, Math.min(100, Number(params.remove_blemish ?? 0)));
  if (smooth + whiten + evenSkin + darkCircles + blemish <= 0) return "none";

  const liftLevel = (whiten * 0.55 + darkCircles * 0.25 + evenSkin * 0.20) / 100;
  const smoothLevel = (smooth * 0.55 + evenSkin * 0.30 + blemish * 0.15) / 100;
  const brightness = (1 + liftLevel * 0.13 + smoothLevel * 0.03).toFixed(3);
  const contrast = (1 - smoothLevel * 0.055 + liftLevel * 0.015).toFixed(3);
  const saturate = (1 + liftLevel * 0.06).toFixed(3);
  return `brightness(${brightness}) contrast(${contrast}) saturate(${saturate})`;
}

let mosaicScratchCanvas: HTMLCanvasElement | null = null;

function drawLiveMosaicBoxes(
  g: CanvasRenderingContext2D,
  video: HTMLVideoElement | null,
  boxes: ReviewMosaicBox[],
  t: number,
  highlightActive: boolean,
  activeMosaicIdx = -1,
): void {
  if (!boxes.length) return;
  const W = 1080;
  const H = 1920;

  boxes.forEach((box, idx) => {
    if (box.startSec !== undefined && box.endSec !== undefined) {
      if (t < box.startSec || t > box.endSec) return;
    }
    const bx = Math.max(0, Math.min(W - 16, Math.round(box.x * W)));
    const by = Math.max(0, Math.min(H - 16, Math.round(box.y * H)));
    const bw = Math.max(16, Math.min(W - bx, Math.round(box.w * W)));
    const bh = Math.max(16, Math.min(H - by, Math.round(box.h * H)));

    g.save();
    if (video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      const sx = (bx / W) * video.videoWidth;
      const sy = (by / H) * video.videoHeight;
      const sw = Math.max(2, (bw / W) * video.videoWidth);
      const sh = Math.max(2, (bh / H) * video.videoHeight);

      if (box.mode === "blur") {
        const radius = box.strength === "fine" ? 8 : box.strength === "coarse" ? 22 : 14;
        g.beginPath();
        g.rect(bx, by, bw, bh);
        g.clip();
        g.filter = `blur(${radius}px)`;
        g.drawImage(video, sx, sy, sw, sh, bx - radius, by - radius, bw + radius * 2, bh + radius * 2);
        g.filter = "none";
      } else {
        const cell = box.strength === "fine" ? 10 : box.strength === "coarse" ? 26 : 16;
        const dw = Math.max(4, Math.round(bw / cell));
        const dh = Math.max(4, Math.round(bh / cell));
        if (!mosaicScratchCanvas) mosaicScratchCanvas = document.createElement("canvas");
        mosaicScratchCanvas.width = dw;
        mosaicScratchCanvas.height = dh;
        const mctx = mosaicScratchCanvas.getContext("2d");
        if (mctx) {
          mctx.imageSmoothingEnabled = true;
          mctx.drawImage(video, sx, sy, sw, sh, 0, 0, dw, dh);
          g.imageSmoothingEnabled = false;
          g.drawImage(mosaicScratchCanvas, 0, 0, dw, dh, bx, by, bw, bh);
          g.imageSmoothingEnabled = true;
        }
      }
    } else {
      g.fillStyle = "rgba(30, 41, 59, 0.72)";
      g.fillRect(bx, by, bw, bh);
    }

    const isFocused = highlightActive || idx === activeMosaicIdx;
    if (isFocused) {
      g.strokeStyle = idx === activeMosaicIdx ? "#3B82F6" : "rgba(243, 223, 135, 0.85)";
      g.lineWidth = idx === activeMosaicIdx ? 4 : 3;
      g.setLineDash(idx === activeMosaicIdx ? [] : [12, 8]);
      g.strokeRect(bx, by, bw, bh);
      g.setLineDash([]);

      // Subtle corner & edge handles so user can directly drag-resize any mosaic box!
      const handleR = 11;
      const pts: Array<[number, number]> = [
        [bx, by],
        [bx + bw / 2, by],
        [bx + bw, by],
        [bx + bw, by + bh / 2],
        [bx + bw, by + bh],
        [bx + bw / 2, by + bh],
        [bx, by + bh],
        [bx, by + bh / 2],
      ];
      for (const [hx, hy] of pts) {
        g.beginPath();
        g.arc(hx, hy, handleR, 0, Math.PI * 2);
        g.fillStyle = "#FFFFFF";
        g.fill();
        g.strokeStyle = "#2563EB";
        g.lineWidth = 3.5;
        g.stroke();
      }
    }
    g.restore();
  });
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.lineTo(x + w - r, y);
  g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r);
  g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h);
  g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r);
  g.quadraticCurveTo(x, y, x + r, y);
  g.closePath();
}

function drawCrest(g: CanvasRenderingContext2D, im: HTMLImageElement, cx: number, cy: number, r: number): void {
  g.save();
  g.beginPath();
  g.arc(cx, cy, r + 5, 0, Math.PI * 2);
  g.fillStyle = "rgba(255,255,255,0.95)";
  g.shadowColor = "#0008";
  g.shadowBlur = 14;
  g.shadowOffsetY = 4;
  g.fill();
  g.shadowColor = "transparent";
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.clip();
  g.drawImage(im, cx - r, cy - r, 2 * r, 2 * r);
  g.restore();
}

function fontStack(project: ReviewEditableProject): string {
  if (project.fontFamily === "douyin") {
    return `"LivePreviewDouyin", "LivePreviewPuHuiTi", "PingFang SC", "Microsoft YaHei", sans-serif`;
  }
  if (project.fontFamily === "default") {
    return `"LivePreviewCaption", "LivePreviewPuHuiTi", "PingFang SC", "Microsoft YaHei", sans-serif`;
  }
  return `"LivePreviewPuHuiTi", "PingFang SC", "Microsoft YaHei", sans-serif`;
}

function drawFittedText(
  g: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number,
  fontSpec: string,
  color: string,
  align: CanvasTextAlign = "left",
): void {
  if (!text) return;
  g.save();
  g.font = fontSpec;
  g.fillStyle = color;
  g.textAlign = align;
  g.textBaseline = "middle";
  const w = g.measureText(text).width;
  if (w > maxW && maxW > 20) {
    const sc = maxW / w;
    g.translate(x, y);
    g.scale(sc, sc);
    g.fillText(text, 0, 0);
  } else {
    g.fillText(text, x, y);
  }
  g.restore();
}

function wrapLines(
  g: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  fontSpec: string,
  schoolNames: string[],
  maxLines = 2,
): string[] {
  const s = String(text || "").trim();
  if (!s) return [];
  g.save();
  g.font = fontSpec;
  const charW = Math.max(12, g.measureText("字").width);
  const width = Math.max(4, Math.floor(maxW / charW));
  g.restore();
  const lines = semanticLines(s, width, schoolNames);
  if (lines.length > maxLines && !s.includes("\n")) {
    lines.splice(maxLines - 1, Infinity, lines.slice(maxLines - 1).join(""));
  }
  return lines;
}

function drawWrappedBlock(
  g: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number,
  lineH: number,
  fontSpec: string,
  color: string,
  schoolNames: string[],
  maxLines = 2,
  align: CanvasTextAlign = "left",
): void {
  const lines = wrapLines(g, text, maxW, fontSpec, schoolNames, maxLines);
  if (!lines.length) return;
  const startY = lines.length === 1 ? y : y - ((lines.length - 1) * lineH) / 2;
  lines.forEach((ln, idx) => {
    drawFittedText(g, ln, x, startY + idx * lineH, maxW, fontSpec, color, align);
  });
}

function drawSingleLine(
  g: CanvasRenderingContext2D,
  project: ReviewEditableProject,
  text: string,
  x: number,
  y: number,
  size: number,
  color: string,
  bg: string | null,
  hi = "",
  limit = 910,
): void {
  if (!text) return;
  g.save();
  g.translate(x, y);
  g.font = `900 ${size}px ${fontStack(project)}`;
  g.textBaseline = "middle";
  const w = g.measureText(text).width;
  const sc = Math.min(1, limit / (w + 30));
  g.scale(sc, sc);
  if (bg) {
    g.fillStyle = bg;
    roundRect(g, -w / 2 - 18, -size * 0.54 - 10, w + 36, size * 1.08 + 20, 14);
    g.fill();
  }
  if (!bg || color !== "black") {
    g.shadowColor = "#000e";
    g.shadowBlur = bg ? 4 : 16;
    g.shadowOffsetY = bg ? 2 : 7;
  }
  const idx = hi ? text.indexOf(hi) : -1;
  let offset = -w / 2;
  const parts = idx < 0 ? [text] : [text.slice(0, idx), hi, text.slice(idx + hi.length)];
  for (const s of parts) {
    if (!s) continue;
    g.fillStyle = s === hi ? GOLD : color;
    g.fillText(s, offset, 0);
    offset += g.measureText(s).width;
  }
  g.restore();
}

function drawLine(
  g: CanvasRenderingContext2D,
  project: ReviewEditableProject,
  schoolNames: string[],
  text: string,
  x: number,
  y: number,
  size: number,
  color: string,
  bg: string | null,
  hi = "",
  limit = 910,
): void {
  if (!text) return;
  const rows = semanticLines(text, Math.max(5, Math.floor(limit / size)), schoolNames);
  const px = Math.min(size, Math.max(34, 180 / Math.max(1, rows.length)));
  rows.forEach((row, i) => {
    drawSingleLine(g, project, row, x, y + (i - (rows.length - 1) / 2) * px * 1.16, px, color, bg, hi, limit);
  });
}

function drawPersistentSidebar(
  g: CanvasRenderingContext2D,
  project: ReviewEditableProject,
  t: number,
  c: ReviewEditableCue | null,
): void {
  const sb = project.sidebar;
  if (!sb || !sb.items?.length) return;
  if (c && c.layout === "pip_full") return;
  const startCue = project.cues.find((x) => x.id === sb.startCueId) || project.cues[0];
  const startT = startCue && project.cues[0] && startCue.id === project.cues[0].id ? 0 : startCue ? startCue.start : 0;
  if (t < startT) return;

  const activeArr = c && Array.isArray(c.railActive) ? c.railActive : [];
  // Accumulate badges up through current cue (matches studio/app.js behavior!)
  const badges: Record<string, string> = {};
  for (const cueItem of project.cues) {
    if (cueItem.railBadges) Object.assign(badges, cueItem.railBadges);
    if (c && cueItem.id === c.id) break;
  }

  const items = sb.items.slice(0, 7);
  const x0 = 26;
  const y0 = 452;
  const w = 296;
  const rowH = items.length > 6 ? 56 : 64;
  const gap = items.length > 6 ? 8 : 10;
  const fStack = fontStack(project);

  g.save();
  let curY = y0;
  if (sb.title) {
    roundRect(g, x0, curY, w, 42, 10);
    g.fillStyle = "rgba(12,16,24,0.72)";
    g.fill();
    g.strokeStyle = "rgba(255,255,255,0.16)";
    g.lineWidth = 1.5;
    g.stroke();
    drawFittedText(g, sb.title, x0 + 18, curY + 22, w - 36, `800 24px ${fStack}`, GOLD, "left");
    curY += 50;
  }

  items.forEach((it, idx) => {
    const isNow = activeArr.includes(idx);
    const badge = badges[String(idx)] || "";
    g.save();
    if (isNow) g.translate(8, 0);
    roundRect(g, x0, curY, w, rowH, 12);
    g.fillStyle = isNow ? "rgba(37,99,235,0.93)" : "rgba(12,16,24,0.66)";
    g.fill();
    g.strokeStyle = isNow ? "rgba(147,197,253,0.9)" : "rgba(255,255,255,0.16)";
    g.lineWidth = isNow ? 2.2 : 1.4;
    g.stroke();

    const codeX = x0 + 12;
    const codeY = curY + 14;
    const codeS = 36;
    roundRect(g, codeX, codeY, codeS, codeS, 8);
    g.fillStyle = isNow ? "#FFFFFF" : "rgba(255,255,255,0.18)";
    g.fill();
    drawFittedText(
      g,
      it.code || String(idx + 1),
      codeX + codeS / 2,
      codeY + codeS / 2 + 1,
      codeS - 6,
      `900 23px ${fStack}`,
      isNow ? "#1D4ED8" : "#E2E8F0",
      "center",
    );

    let badgeW = 0;
    if (badge) {
      const bFont = `900 20px ${fStack}`;
      g.font = bFont;
      badgeW = Math.min(78, Math.max(44, g.measureText(badge).width + 18));
      const bx = x0 + w - 10 - badgeW;
      const by = curY + 16;
      const bh = 32;
      roundRect(g, bx, by, badgeW, bh, 7);
      const isTop = /^(T1|首选|推荐|第一|✓)$/.test(badge);
      g.fillStyle = isTop ? GOLD : "rgba(255,255,255,0.20)";
      g.fill();
      drawFittedText(g, badge, bx + badgeW / 2, by + bh / 2 + 1, badgeW - 8, bFont, isTop ? "#0F172A" : "#FFFFFF", "center");
    }

    const nameMaxW = w - 64 - (badgeW ? badgeW + 14 : 12);
    if (it.sub) {
      drawFittedText(g, it.name, x0 + 58, curY + 22, nameMaxW, `900 26px ${fStack}`, "#FFFFFF", "left");
      drawFittedText(
        g,
        it.sub,
        x0 + 58,
        curY + 47,
        nameMaxW,
        `600 19px ${fStack}`,
        isNow ? "rgba(219,234,254,0.95)" : "rgba(203,213,225,0.82)",
        "left",
      );
    } else {
      drawFittedText(g, it.name, x0 + 58, curY + rowH / 2 + 1, nameMaxW, `900 27px ${fStack}`, "#FFFFFF", "left");
    }
    g.restore();
    curY += rowH + gap;
  });
  g.restore();
}

function drawTierBoard(
  g: CanvasRenderingContext2D,
  project: ReviewEditableProject,
  t: number,
  c: ReviewEditableCue | null,
): void {
  const tb = project.tierBoard;
  if (!tb || !Array.isArray(tb.rows) || !tb.rows.length) return;
  if (c && c.layout === "pip_full") return;
  const startCue = project.cues.find((x) => x.id === tb.startCueId) || project.cues[0];
  const startT = startCue && project.cues[0] && startCue.id === project.cues[0].id ? 0 : startCue ? startCue.start : 0;
  if (t < startT) return;

  const introP = Math.min(1, Math.max(0, (t - startT) / 0.28));
  const introEase = 1 - Math.pow(1 - introP, 3);
  const activeIdx = c && typeof c.tierActive === "number" ? c.tierActive : -1;
  const prevCueIdx = c ? project.cues.indexOf(c) - 1 : -1;
  const prevCue = prevCueIdx >= 0 ? project.cues[prevCueIdx] : null;
  const prevActive = prevCue && typeof prevCue.tierActive === "number" ? prevCue.tierActive : -1;
  const transP = c ? Math.min(1, Math.max(0, (t - c.start) / 0.22)) : 1;
  const transEase = 1 - Math.pow(1 - transP, 3);

  const rows = tb.rows.slice(0, 5);
  const boardW = 996;
  const x0 = Math.round((1080 - boardW) / 2);
  const rowH = rows.length >= 5 ? 58 : rows.length === 4 ? 64 : 70;
  const gap = rows.length >= 5 ? 8 : 10;
  const titleH = tb.title ? 42 : 0;
  const totalH = titleH + rows.length * rowH + Math.max(0, rows.length - 1) * gap;
  const baseBottom = typeof tb.y === "number" && tb.y > 600 ? Math.min(1415, tb.y) : 1386;
  const y0 = Math.max(660, baseBottom - totalH);
  const fStack = fontStack(project);

  g.save();
  g.globalAlpha *= introEase;
  g.translate(0, (1 - introEase) * 22);

  let curY = y0;
  if (tb.title) {
    const tf = `900 26px ${fStack}`;
    g.font = tf;
    const tw = Math.min(boardW, Math.max(180, g.measureText(tb.title).width + 42));
    roundRect(g, 540 - tw / 2, curY, tw, 34, 17);
    g.fillStyle = "rgba(12,16,24,0.78)";
    g.fill();
    g.strokeStyle = "rgba(243,223,135,0.55)";
    g.lineWidth = 1.6;
    g.stroke();
    drawFittedText(g, tb.title, 540, curY + 18, tw - 24, tf, GOLD, "center");
    curY += titleH;
  }

  rows.forEach((row, idx) => {
    const isNow = idx === activeIdx;
    const wasBefore = idx === prevActive;
    const blend = isNow ? (wasBefore ? 1 : transEase) : wasBefore ? 1 - transEase : 0;
    const bounce = isNow && !wasBefore ? Math.sin(Math.min(1, transP) * Math.PI) * 0.032 : 0;
    const sc = 1 + blend * 0.022 + bounce;

    g.save();
    const cx = x0 + boardW / 2;
    const cy = curY + rowH / 2;
    g.translate(cx, cy);
    g.scale(sc, sc);
    g.translate(-cx, -cy);

    roundRect(g, x0, curY, boardW, rowH, 13);
    const rCol = Math.round(12 + (37 - 12) * blend);
    const gCol = Math.round(16 + (99 - 16) * blend);
    const bCol = Math.round(24 + (235 - 24) * blend);
    const aCol = (0.74 + (0.94 - 0.74) * blend).toFixed(3);
    g.shadowColor = "rgba(0,0,0,0.45)";
    g.shadowBlur = blend > 0.4 ? 16 : 8;
    g.shadowOffsetY = 4;
    g.fillStyle = `rgba(${rCol},${gCol},${bCol},${aCol})`;
    g.fill();
    g.shadowColor = "transparent";
    g.strokeStyle = blend > 0.4 ? `rgba(243,223,135,${(0.55 + 0.4 * blend).toFixed(2)})` : "rgba(255,255,255,0.18)";
    g.lineWidth = blend > 0.4 ? 2.4 : 1.3;
    g.stroke();

    const tierLabel = String(row.tier || `T${idx + 1}`).trim();
    const tierFont = `900 ${tierLabel.length > 4 ? 22 : 24}px ${fStack}`;
    g.font = tierFont;
    const badgeW = Math.min(156, Math.max(92, g.measureText(tierLabel).width + 28));
    const badgeH = rowH - 16;
    roundRect(g, x0 + 10, curY + 8, badgeW, badgeH, 9);
    g.fillStyle = blend > 0.4 ? GOLD : idx === 0 ? "rgba(243,223,135,0.28)" : "rgba(255,255,255,0.16)";
    g.fill();
    drawFittedText(
      g,
      tierLabel,
      x0 + 10 + badgeW / 2,
      curY + rowH / 2 + 1,
      badgeW - 12,
      tierFont,
      blend > 0.4 ? "#0F172A" : idx === 0 ? GOLD : "#F1F5F9",
      "center",
    );

    const items = (Array.isArray(row.items) ? row.items : []).map((s) => String(s || "").trim()).filter(Boolean);
    const areaX = x0 + badgeW + 24;
    const areaW = boardW - badgeW - 38;
    if (items.length <= 5) {
      const chipGap = 10;
      const itemFont = `900 ${items.length <= 3 ? 28 : 25}px ${fStack}`;
      g.font = itemFont;
      const widths = items.map((it) => Math.max(76, g.measureText(it).width + 28));
      const rawTotal = widths.reduce((s, w) => s + w, 0) + Math.max(0, items.length - 1) * chipGap;
      const fitScale = rawTotal > areaW ? areaW / rawTotal : 1;
      let px = areaX;
      const chipH = rowH - 18;
      items.forEach((it, ii) => {
        const cw = widths[ii]! * fitScale;
        roundRect(g, px, curY + 9, cw, chipH, 8);
        g.fillStyle = blend > 0.4 ? "rgba(255,255,255,0.20)" : "rgba(255,255,255,0.09)";
        g.fill();
        drawFittedText(g, it, px + cw / 2, curY + rowH / 2 + 1, cw - 12, itemFont, "#FFFFFF", "center");
        px += cw + chipGap * fitScale;
      });
    } else {
      drawFittedText(g, items.join("  ·  "), areaX, curY + rowH / 2 + 1, areaW, `800 24px ${fStack}`, "#FFFFFF", "left");
    }
    g.restore();
    curY += rowH + gap;
  });
  g.restore();
}

export function isVideoPipActive(project: ReviewEditableProject | null | undefined, t: number): boolean {
  const pip = project?.videoPip;
  if (!pip || !pip.enabled) return false;
  if (typeof pip.startSec === "number" && t < pip.startSec) return false;
  if (typeof pip.endSec === "number" && t > pip.endSec) return false;
  return true;
}

function drawVideoPipBackdrop(g: CanvasRenderingContext2D, project: ReviewEditableProject, t: number): void {
  const pip = project.videoPip;
  if (!pip || !pip.enabled) return;
  const style = pip.backdrop || "flowing_dark";
  g.save();
  if (style === "pure_black") {
    g.fillStyle = "#04060A";
    g.fillRect(0, 0, 1080, 1920);
  } else if (style === "starfield") {
    const bg = g.createLinearGradient(0, 0, 0, 1920);
    bg.addColorStop(0, "#05070D");
    bg.addColorStop(0.5, "#0B1120");
    bg.addColorStop(1, "#05070D");
    g.fillStyle = bg;
    g.fillRect(0, 0, 1080, 1920);
  } else {
    // flowing_dark: rich animated midnight slate with drifting royal-blue & warm-gold luminous waves
    const base = g.createLinearGradient(0, 0, 1080, 1920);
    base.addColorStop(0, "#070B16");
    base.addColorStop(0.5, "#0D1529");
    base.addColorStop(1, "#060912");
    g.fillStyle = base;
    g.fillRect(0, 0, 1080, 1920);

    const cx1 = 540 + Math.sin(t * 0.55) * 280;
    const cy1 = 420 + Math.cos(t * 0.42) * 180;
    const g1 = g.createRadialGradient(cx1, cy1, 40, cx1, cy1, 720);
    g1.addColorStop(0, "rgba(37, 99, 235, 0.30)");
    g1.addColorStop(0.55, "rgba(29, 78, 216, 0.10)");
    g1.addColorStop(1, "rgba(0, 0, 0, 0)");
    g.fillStyle = g1;
    g.fillRect(0, 0, 1080, 1920);

    const cx2 = 540 + Math.cos(t * 0.48 + 1.4) * 300;
    const cy2 = 1320 + Math.sin(t * 0.38) * 220;
    const g2 = g.createRadialGradient(cx2, cy2, 30, cx2, cy2, 660);
    g2.addColorStop(0, "rgba(243, 223, 135, 0.16)");
    g2.addColorStop(0.5, "rgba(180, 130, 40, 0.06)");
    g2.addColorStop(1, "rgba(0, 0, 0, 0)");
    g.fillStyle = g2;
    g.fillRect(0, 0, 1080, 1920);

    g.strokeStyle = "rgba(243, 223, 135, 0.08)";
    g.lineWidth = 2;
    for (let k = 0; k < 3; k += 1) {
      const yWave = 360 + k * 520 + Math.sin(t * 0.6 + k * 1.7) * 45;
      g.beginPath();
      g.moveTo(0, yWave);
      g.bezierCurveTo(360, yWave - 90, 720, yWave + 90, 1080, yWave - 20);
      g.stroke();
    }
  }

  if (style !== "pure_black") {
    for (let j = 1; j <= 68; j += 1) {
      const x = (j * 251 + Math.round(t * 10 * ((j % 3) + 1))) % 1080;
      const y = (j * j * 47 + 83) % 1920;
      const r = j % 4 === 0 ? 2.1 : 1.25;
      const twinkle = 0.12 + 0.14 * (0.5 + 0.5 * Math.sin(t * 1.4 + j));
      g.fillStyle = `rgba(255,255,255,${twinkle.toFixed(2)})`;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
  }
  g.restore();
}

function drawSafeZoneOverlay(g: CanvasRenderingContext2D): void {
  g.save();
  // Subtle caution shading for Douyin & WeChat Channels UI chrome zones
  g.fillStyle = "rgba(239, 68, 68, 0.12)";
  g.fillRect(0, 0, 1080, 180); // Top status / tab bar
  g.fillRect(0, 1525, 1080, 395); // Bottom caption / account / music bar
  g.fillRect(940, 780, 140, 745); // Right avatar / like / comment / share buttons

  // Crisp dashed inner safe zone border
  g.strokeStyle = "rgba(56, 189, 248, 0.92)";
  g.lineWidth = 4;
  g.setLineDash([18, 12]);
  g.strokeRect(42, 180, 898, 1345);
  g.setLineDash([]);

  // Clear compact Chinese hints
  g.font = `700 26px "PingFang SC", "Microsoft YaHei", sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "rgba(255, 255, 255, 0.85)";
  g.fillText("顶部状态区（抖音 / 视频号）", 540, 90);
  g.fillText("底部文案 / 账号遮挡区", 540, 1720);

  g.save();
  g.translate(1010, 1152);
  g.rotate(-Math.PI / 2);
  g.fillText("右侧点赞互动区", 0, 0);
  g.restore();

  // Badge at top-left corner of safe box
  roundRect(g, 56, 194, 242, 42, 10);
  g.fillStyle = "rgba(14, 165, 233, 0.85)";
  g.fill();
  g.fillStyle = "#FFFFFF";
  g.textAlign = "left";
  g.fillText("✓ 平台安全区参考", 72, 216);
  g.restore();
}

/**
 * Renders top-most z-index:3 overlays ABOVE custom HTML layers:
 * 1) Real live teacher PiP window (100% z-order parity with FFmpeg MP4 export!)
 * 2) Optional Douyin + WeChat Channels safe-zone guide overlay (preview only)
 * 3) Optional active AI box-picker rectangle so it is always visible above custom boards
 */
export function renderTopPreviewOverlays(opts: {
  ctx: CanvasRenderingContext2D;
  video: HTMLVideoElement | null;
  project: ReviewEditableProject | null | undefined;
  t: number;
  showSafeZone?: boolean;
  selectedBox?: NormalizedBox | null;
  draftBox?: NormalizedBox | null;
}): void {
  const { ctx: g, video, project, t, showSafeZone = false, selectedBox, draftBox } = opts;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, g.canvas.width, g.canvas.height);
  g.scale(g.canvas.width / 1080, g.canvas.height / 1920);

  if (project && isVideoPipActive(project, t)) {
    const pip = project.videoPip!;
    const pw = Math.max(140, Math.min(600, Math.round(pip.w * 1080)));
    const ph = Math.max(140, Math.min(720, Math.round(pip.h * 1920)));
    const px = Math.max(12, Math.min(1080 - pw - 12, Math.round(pip.x * 1080)));
    const py = Math.max(12, Math.min(1920 - ph - 12, Math.round(pip.y * 1920)));
    const radius = Math.max(8, Math.min(48, Math.round(pip.borderRadius ?? 24)));
    const borderColor = pip.borderColor || GOLD;

    g.save();
    g.shadowColor = "rgba(0, 0, 0, 0.65)";
    g.shadowBlur = 24;
    g.shadowOffsetY = 8;
    roundRect(g, px, py, pw, ph, radius);
    g.fillStyle = "#0F172A";
    g.fill();
    g.restore();

    if (video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      const cropY = project.blackBandMode ? 440 : 510;
      const baseCropW = 680;
      const baseCropH = 760;
      const targetAspect = pw / ph;
      const baseAspect = baseCropW / baseCropH;
      let cw = baseCropW;
      let ch = baseCropH;
      let cx = 60;
      let cy = cropY;
      if (targetAspect > baseAspect) {
        ch = Math.round(baseCropW / targetAspect);
        cy = cropY + Math.round((baseCropH - ch) / 2);
      } else {
        cw = Math.round(baseCropH * targetAspect);
        cx = 60 + Math.round((baseCropW - cw) / 2);
      }
      const sx = (cx / 1080) * video.videoWidth;
      const sy = (cy / 1920) * video.videoHeight;
      const sw = (cw / 1080) * video.videoWidth;
      const sh = (ch / 1920) * video.videoHeight;

      g.save();
      roundRect(g, px, py, pw, ph, radius);
      g.clip();
      g.drawImage(video, sx, sy, sw, sh, px, py, pw, ph);
      g.restore();
    }

    g.save();
    roundRect(g, px, py, pw, ph, radius);
    g.strokeStyle = borderColor;
    g.lineWidth = 6;
    g.stroke();
    g.restore();
  }

  if (showSafeZone) {
    drawSafeZoneOverlay(g);
  }

  const boxToShow = draftBox || selectedBox;
  if (boxToShow) {
    const bx = boxToShow.x * 1080;
    const by = boxToShow.y * 1920;
    const bw = boxToShow.w * 1080;
    const bh = boxToShow.h * 1920;
    g.save();
    g.strokeStyle = "#EF4444";
    g.lineWidth = 6;
    g.setLineDash(draftBox ? [14, 10] : []);
    g.strokeRect(bx, by, bw, bh);
    g.fillStyle = "rgba(239, 68, 68, 0.14)";
    g.fillRect(bx, by, bw, bh);
    g.restore();
  }

  g.restore();
}

export interface RenderLivePreviewOptions {
  ctx: CanvasRenderingContext2D;
  video: HTMLVideoElement | null;
  project: ReviewEditableProject;
  t: number;
  schoolNames: string[];
  assetsBaseUrl?: string;
  assetsToken?: string;
  logoUrls?: Record<string, string>;
  onAssetLoaded?: () => void;
  selectedBox?: NormalizedBox | null;
  draftBox?: NormalizedBox | null;
  highlightMosaic?: boolean;
  activeMosaicIdx?: number;
  showSafeZone?: boolean;
}

/**
 * 100% pixel-faithful LiveClip renderer on a 1080×1920 logical canvas directly over base_clean.mp4.
 * Renders real crests, persistent sidebar, summary/compare/group/school cards, semantic subtitles,
 * live mosaic boxes, and optional selection box in one unified stage — ZERO dual-mode mismatch!
 */
export function renderLiveClipPreviewFrame(opts: RenderLivePreviewOptions): void {
  const {
    ctx: g,
    video,
    project,
    t,
    schoolNames,
    assetsBaseUrl,
    assetsToken,
    logoUrls,
    onAssetLoaded,
    selectedBox,
    draftBox,
    highlightMosaic = false,
    activeMosaicIdx = -1,
    showSafeZone = false,
  } = opts;

  const getLogo = (name: string) => getLogoImage(name, assetsBaseUrl, assetsToken, logoUrls, onAssetLoaded);
  const fStack = fontStack(project);
  const pipActive = isVideoPipActive(project, t);

  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, g.canvas.width, g.canvas.height);
  g.scale(g.canvas.width / 1080, g.canvas.height / 1920);

  // 0. Full-screen flowing dark backdrop (when AI / user enabled videoPip!)
  if (pipActive) {
    drawVideoPipBackdrop(g, project, t);
  }

  // 1. Real-time Mosaic / Blur directly over moving video (skip when covered by full-screen videoPip backdrop)
  if (!pipActive && project.mosaicBoxes && project.mosaicBoxes.length > 0) {
    drawLiveMosaicBoxes(g, video, project.mosaicBoxes, t, highlightMosaic, activeMosaicIdx);
  }

  // 2. Subtle starfield dust on black bands (exact match to app.js)
  if (!pipActive && project.blackBandMode) {
    g.save();
    for (let j = 1; j <= 72; j += 1) {
      const x = (j * 251 + 37) % 1080;
      const yTop = (j * j * 23 + 19) % 414;
      const yBot = 1528 + ((j * j * 31 + 43) % 388);
      const r = j % 3 === 0 ? 1.9 : 1.2;
      const al = (0.14 + (j % 5) * 0.055).toFixed(2);
      g.fillStyle = `rgba(255,255,255,${al})`;
      g.beginPath();
      g.arc(x, yTop, r, 0, Math.PI * 2);
      g.fill();
      g.beginPath();
      g.arc((x + 413) % 1080, yBot, r, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }

  // 3. Top Double-Line Title (exact editable coordinates & size!)
  const tt = project.topTitle;
  if (tt && tt.visible && (tt.main || tt.sub)) {
    if (tt.main) {
      drawLine(g, project, schoolNames, tt.main, tt.x, tt.yMain, tt.sizeMain, "#FFFFFF", null, "", 940);
    }
    if (tt.sub) {
      drawLine(g, project, schoolNames, tt.sub, tt.x, tt.ySub, tt.sizeSub, GOLD, null, "", 940);
    }
  }

  // Active cue
  const c =
    project.cues.find((x) => x.start <= t && t < x.end) ||
    (t >= project.duration - 0.02 ? project.cues[project.cues.length - 1] ?? null : null);

  if (c) {
    const isFullPip = c.layout === "pip_full" && Boolean(c.upper);
    const next = project.cues[project.cues.indexOf(c) + 1];
    const continuing = Boolean(next?.cardContinued && next.upper === c.upper && next.start - c.end < 0.035);
    const ease = (p: number) => {
      const cl = Math.min(1, Math.max(0, p));
      return cl * cl * (3 - 2 * cl);
    };
    const exit = continuing ? 1 : ease((c.end - t) / 0.18);

    // Full-screen summary backdrop + live video PiP corner preview!
    if (isFullPip) {
      g.save();
      g.globalAlpha *= exit;
      g.fillStyle = "#000000";
      g.fillRect(0, 416, 1080, 1116);
      const glow = g.createRadialGradient(240, 540, 30, 240, 540, 600);
      glow.addColorStop(0, "rgba(243,223,135,0.16)");
      glow.addColorStop(1, "rgba(243,223,135,0)");
      g.fillStyle = glow;
      g.fillRect(0, 416, 1080, 1116);
      g.fillStyle = "rgba(243,223,135,0.36)";
      g.fillRect(48, 422, 984, 2);
      g.fillRect(48, 1524, 984, 2);
      g.restore();
    }

    // Persistent Left Big-Picture Sidebar + Chest Multi-Row Tier Board (100% real!)
    drawPersistentSidebar(g, project, t, c);
    drawTierBoard(g, project, t, c);

    const a = t - c.start - (c.delay || 0);
    const chestOccupied =
      !isFullPip &&
      (pipActive || Boolean(project.tierBoard?.rows?.length) || hasActiveChestCustomLayer(project.customLayers, t, c));
    const hasUpper = Boolean(c.upper) && !chestOccupied && (a >= 0 || Boolean(c.cardContinued));
    const light = ["stagger", "underline", "breathe"].includes(c.motion);
    const captionRows = semanticLines(c.caption || "", Math.max(5, Math.floor(910 / c.size)), schoolNames);
    const upperY =
      captionRows.length > 1 && c.uy < c.y
        ? Math.min(c.uy, c.y - c.size * captionRows.length * 0.58 - c.us * 1.3 - 22)
        : c.uy;

    let solo = false;
    if (light && (a >= 0 || c.cardContinued)) {
      const txt = (c.upper || c.caption || "").replace(/[|^]/g, " · ");
      const enter = c.cardContinued ? 1 : ease(a / 0.2);
      const sz = c.upper ? c.us : c.size;
      g.save();
      g.translate(c.upper ? c.ux : c.x, c.upper ? upperY : c.y);
      g.globalAlpha *= exit * enter;
      if (c.motion === "stagger") {
        let rows = semanticLines(txt, Math.max(4, Math.round(txt.length * 0.58)), schoolNames);
        if (rows.length === 1 && c.upper && c.caption && c.caption !== txt) {
          rows = [c.caption, txt];
          solo = true;
        }
        if (rows.length > 1) drawLine(g, project, schoolNames, rows[0]!, 0, -sz * 0.64, sz * 0.78, "white", null);
        const p = rows.length === 1 || c.cardContinued ? 1 : ease((a - 0.15) / 0.22);
        g.globalAlpha *= p;
        drawLine(
          g,
          project,
          schoolNames,
          rows.length === 1 ? txt : rows.slice(1).join("\n"),
          0,
          (rows.length === 1 ? 0 : sz * 0.53) + (1 - p) * 14,
          sz * 1.12,
          GOLD,
          null,
        );
      } else {
        const k =
          c.motion === "breathe"
            ? 1 + 0.04 * Math.sin((Math.PI * Math.max(0, a)) / Math.max(0.1, c.end - c.start - (c.delay || 0))) ** 2
            : 1;
        g.scale(k, k);
        drawLine(g, project, schoolNames, txt, 0, 0, sz, "white", null, c.highlight);
        if (c.motion === "underline") {
          const rows = semanticLines(txt, Math.max(5, Math.floor(910 / sz)), schoolNames);
          const idx = Math.max(0, rows.findIndex((s) => c.highlight && s.includes(c.highlight)));
          const row = rows[idx] || txt;
          const key = c.highlight && row.includes(c.highlight) ? c.highlight : row;
          g.font = `900 ${sz}px ${fStack}`;
          const w = g.measureText(row).width;
          const ratio = Math.min(1, 910 / (w + 30));
          const left = (g.measureText(row.slice(0, Math.max(0, row.indexOf(key)))).width - w / 2) * ratio;
          g.strokeStyle = GOLD;
          g.lineWidth = 6;
          g.lineCap = "round";
          g.beginPath();
          const uyLine = sz * (0.62 + (idx - (rows.length - 1) / 2) * 1.16);
          g.moveTo(left, uyLine);
          g.lineTo(left + g.measureText(key).width * ratio * ease((a - 0.08) / 0.36), uyLine);
          g.stroke();
        }
      }
      g.restore();
    } else if (hasUpper) {
      const anchorX = isFullPip ? 540 : c.ux;
      const anchorY = isFullPip ? 940 : upperY;
      const st = STYLE_COLOR[c.style] || STYLE_COLOR.plain!;
      g.save();
      g.globalAlpha *= exit;
      g.translate(anchorX, anchorY);

      if (c.upper.includes("\n")) {
        drawLine(g, project, schoolNames, c.upper, 0, 0, c.us, GOLD, null);
      } else if (c.style === "school") {
        const [rawSchool, rawTags] = c.upper.includes("^") ? c.upper.split("^") : [c.upper, ""];
        const schoolName = (rawSchool || "").trim();
        const tags = (rawTags || "").split("|").map((s) => s.trim()).filter(Boolean).slice(0, 2);
        const sLogo = getLogo(schoolName);
        if (sLogo) {
          drawCrest(g, sLogo, -235, 0, 104);
          if (tags.length) {
            drawFittedText(g, schoolName, -96, tags.length === 2 ? -56 : -34, 570, `900 50px ${fStack}`, GOLD, "left");
            tags.forEach((tg, ti) => {
              const tf = `900 38px ${fStack}`;
              g.save();
              g.font = tf;
              const tw = Math.min(540, Math.max(140, g.measureText(tg).width + 44));
              const ty = (tags.length === 2 ? -4 : 12) + ti * 66;
              roundRect(g, -96, ty, tw, 54, 10);
              g.shadowColor = "rgba(0,0,0,0.42)";
              g.shadowBlur = 10;
              g.shadowOffsetY = 4;
              g.fillStyle = "#FFFFFF";
              g.fill();
              g.shadowColor = "transparent";
              drawFittedText(g, tg, -96 + tw / 2, ty + 28, tw - 20, tf, "#0F172A", "center");
              g.restore();
            });
          } else {
            drawLine(g, project, schoolNames, schoolName, 145, 0, Math.min(c.us, 62), GOLD, null, "", 596);
          }
        } else {
          drawLine(g, project, schoolNames, schoolName, 0, tags.length ? -34 : 0, Math.min(c.us, 62), GOLD, null, "", 820);
          if (tags.length) {
            drawLine(g, project, schoolNames, tags.join("  ·  "), 0, 34, 40, "#0F172A", "#FFFFFF", "", 760);
          }
        }
      } else if (c.style === "schoolgrid") {
        const names = c.upper.split("|");
        const slot = Math.min(310, 900 / Math.max(1, names.length));
        names.forEach((rawName, i) => {
          const [name, subTag] = rawName.split("^");
          const x = (i - (names.length - 1) / 2) * slot;
          const im = getLogo(name || "");
          const r = Math.min(82, slot * 0.32);
          if (im) drawCrest(g, im, x, -18, r);
          drawLine(g, project, schoolNames, (name || "").trim(), x, im ? 96 : 0, Math.min(c.us, 44), "#FFFFFF", null, "", slot - 12);
          if (subTag) drawLine(g, project, schoolNames, subTag.trim(), x, im ? 144 : 52, 30, GOLD, null, "", slot - 12);
        });
      } else if (c.style === "compare") {
        const parsedItems = c.upper.split("|").slice(0, 2).map((it) => it.split("^").map((s) => s.trim()));
        const hasCrests = parsedItems.some(([name]) => Boolean(getLogo(name || "")));
        if (hasCrests) {
          parsedItems.forEach(([name, desc, num], i) => {
            const x = i ? 235 : -235;
            const im = getLogo(name || "");
            if (im) drawCrest(g, im, x, -52, 78);
            drawLine(g, project, schoolNames, name || "", x, im ? 58 : -24, Math.min(c.us, 46), "#FFFFFF", null, "", 400);
            if (desc) drawLine(g, project, schoolNames, desc, x, im ? 108 : 30, 32, GOLD, null, "", 390);
            if (num) {
              const tf = `900 28px ${fStack}`;
              g.save();
              g.font = tf;
              const tw = Math.min(360, g.measureText(num).width + 36);
              roundRect(g, x - tw / 2, im ? 134 : 64, tw, 44, 10);
              g.fillStyle = "#FFFFFF";
              g.fill();
              drawFittedText(g, num, x, im ? 157 : 87, tw - 16, tf, "#0F172A", "center");
              g.restore();
            }
          });
          if (parsedItems.length === 2) drawLine(g, project, schoolNames, "VS", 0, -52, 48, "#FFFFFF", null, "", 110);
        } else {
          parsedItems.forEach(([badge, head, sub], i) => {
            const x = i ? 240 : -240;
            const mainLabel = head || (badge || "").replace(/[❌✅✕✓]/g, "").trim();
            const mf = `900 38px ${fStack}`;
            g.save();
            g.font = mf;
            const mw = Math.min(430, Math.max(180, g.measureText(mainLabel).width + 48));
            roundRect(g, x - mw / 2, -36, mw, 68, 14);
            g.fillStyle = i === 0 ? "#FFFFFF" : GOLD;
            g.fill();
            drawFittedText(g, mainLabel, x, -1, mw - 24, mf, "#0F172A", "center");
            g.restore();
            if (sub) drawLine(g, project, schoolNames, sub, x, 62, 32, "#FFFFFF", null, "", 420);
          });
        }
      } else if (c.style === "pair") {
        const [l, r] = c.upper.split("|");
        const lLogo = getLogo(l || "");
        const rLogo = getLogo(r || "");
        if (lLogo) drawCrest(g, lLogo, -240, -68, 78);
        drawLine(g, project, schoolNames, (l || "").trim(), -240, lLogo ? 44 : 0, Math.min(c.us, 48), lLogo ? "#FFFFFF" : st.color, null, "", 395);
        if (r) {
          if (rLogo) drawCrest(g, rLogo, 240, -68, 78);
          drawLine(g, project, schoolNames, r.trim(), 240, rLogo ? 44 : 0, Math.min(c.us, 48), rLogo ? "#FFFFFF" : st.color, null, "", 395);
        }
      } else if (c.style === "group") {
        const items = c.upper.split("|").map((s) => s.trim()).filter(Boolean).slice(0, 6);
        const maxRowW = 920;
        const pillH = 64;
        const gapX = 18;
        const gapY = 16;
        const pillFont = `900 ${items.length <= 3 ? 40 : 34}px ${fStack}`;
        g.save();
        g.font = pillFont;
        const placed: Array<{ items: Array<{ label: string; pw: number; isStar: boolean }>; totalW: number }> = [];
        let curLine: Array<{ label: string; pw: number; isStar: boolean }> = [];
        let curW = 0;
        for (const raw of items) {
          const isStar = raw.startsWith("*") || raw.startsWith("✦");
          const label = raw.replace(/^[*✦]\s*/, "").trim();
          const pw = Math.min(maxRowW, Math.max(124, g.measureText(label).width + 52));
          if (curLine.length > 0 && curW + gapX + pw > maxRowW) {
            placed.push({ items: curLine, totalW: curW });
            curLine = [];
            curW = 0;
          }
          curLine.push({ label, pw, isStar });
          curW += (curLine.length > 1 ? gapX : 0) + pw;
        }
        if (curLine.length) placed.push({ items: curLine, totalW: curW });
        g.restore();

        const totalH = placed.length * pillH + Math.max(0, placed.length - 1) * gapY;
        const startY = -totalH / 2;
        placed.forEach((ln, li) => {
          let px = -ln.totalW / 2;
          const py = startY + li * (pillH + gapY);
          ln.items.forEach((pl) => {
            roundRect(g, px, py, pl.pw, pillH, 12);
            g.fillStyle = pl.isStar ? "#FFFFFF" : GOLD;
            g.fill();
            drawFittedText(g, pl.label, px + pl.pw / 2, py + pillH / 2 + 1, pl.pw - 24, pillFont, "#0F172A", "center");
            px += pl.pw + gapX;
          });
        });
      } else if (c.style === "summary" || c.style === "specs" || c.style === "flowchart" || c.style === "bars") {
        const sepIdx = c.upper.indexOf("^") >= 0 ? c.upper.indexOf("^") : c.upper.indexOf("#");
        const head = sepIdx >= 0 ? c.upper.slice(0, sepIdx).trim() : "核心总结";
        const body = sepIdx >= 0 ? c.upper.slice(sepIdx + 1).trim() : c.upper;
        const pts = body.split("|").map((s) => s.trim()).filter(Boolean).slice(0, 5);
        if (isFullPip) {
          const leftX = -490;
          const fullW = 980;
          const topY = 458 - anchorY;
          roundRect(g, leftX, topY, 300, 48, 24);
          g.fillStyle = "rgba(243,223,135,0.28)";
          g.fill();
          g.strokeStyle = "rgba(243,223,135,0.55)";
          g.lineWidth = 1.8;
          g.stroke();
          drawFittedText(g, "核心结论 · 建议收藏", leftX + 150, topY + 25, 270, `900 26px ${fStack}`, "#FFFFFF", "center");
          drawFittedText(g, head, leftX, topY + 106, fullW, `900 56px ${fStack}`, "#FFFFFF", "left");
          let curY = topY + 172;
          const pipCorner = c.pipCorner || "bottom-right";
          const availH = Math.max(460, 1405 - (anchorY + curY));
          const gap = 20;
          const cardH = Math.min(176, Math.max(122, Math.floor((availH - (pts.length - 1) * gap) / Math.max(1, pts.length))));
          pts.forEach((rawPt, i) => {
            const colonIdx = rawPt.search(/[:：]/);
            const ptTitle = colonIdx > 0 && colonIdx <= 14 ? rawPt.slice(0, colonIdx).replace(/^[0-9①②③④⑤.\s]+/, "").trim() : rawPt.replace(/^[0-9①②③④⑤.\s]+/, "").trim();
            const ptSub = colonIdx > 0 && colonIdx <= 14 ? rawPt.slice(colonIdx + 1).trim() : "";
            const numTag = String(i + 1).padStart(2, "0");
            const absBottom = anchorY + curY + cardH;
            const absTop = anchorY + curY;
            const overlapsPip = (pipCorner === "bottom-right" && absBottom >= 1120) || (pipCorner === "top-right" && absTop <= 730);
            const rowW = overlapsPip ? 686 : fullW;
            roundRect(g, leftX, curY, rowW, cardH, 20);
            g.fillStyle = "rgba(255,255,255,0.08)";
            g.fill();
            g.strokeStyle = "rgba(255,255,255,0.14)";
            g.lineWidth = 1.8;
            g.stroke();
            roundRect(g, leftX, curY + 16, 8, cardH - 32, 4);
            g.fillStyle = i === 0 ? GOLD : "#FFFFFF";
            g.fill();
            const textX = leftX + 34;
            const textMaxW = rowW - 60;
            if (ptSub) {
              drawFittedText(g, `${numTag}  ${ptTitle}`, textX, curY + cardH * 0.33, textMaxW, `900 38px ${fStack}`, GOLD, "left");
              drawWrappedBlock(g, ptSub, textX, curY + cardH * 0.70, textMaxW, 38, `600 32px ${fStack}`, "#FFFFFF", schoolNames, 2, "left");
            } else {
              drawFittedText(g, numTag, textX, curY + cardH * 0.28, 80, `900 30px ${fStack}`, GOLD, "left");
              drawWrappedBlock(g, ptTitle, textX, curY + cardH * 0.64, textMaxW, 42, `800 36px ${fStack}`, "#FFFFFF", schoolNames, 2, "left");
            }
            curY += cardH + gap;
          });
        } else {
          const cardW = 880;
          const rowH = 80;
          const gap = 10;
          const headerH = 72;
          const cardH = headerH + pts.length * rowH + Math.max(0, pts.length - 1) * gap + 20;
          const topY = Math.min(175, 1395 - anchorY) - cardH;
          g.shadowColor = "#000d";
          g.shadowBlur = 9;
          g.shadowOffsetY = 3;
          drawFittedText(g, head, -cardW / 2 + 30, topY + headerH / 2, cardW - 60, `900 35px ${fStack}`, "#FFFFFF", "left");
          pts.forEach((rawPt, i) => {
            const colonIdx = rawPt.search(/[:：]/);
            const ptTitle = colonIdx > 0 && colonIdx <= 14 ? rawPt.slice(0, colonIdx).trim() : rawPt;
            const ptSub = colonIdx > 0 && colonIdx <= 14 ? rawPt.slice(colonIdx + 1).trim() : "";
            const ry = topY + headerH + i * (rowH + gap);
            roundRect(g, -cardW / 2 + 22, ry, cardW - 44, rowH, 14);
            g.fillStyle = "rgba(255,255,255,0.08)";
            g.fill();
            roundRect(g, -cardW / 2 + 22, ry + 12, 6, rowH - 24, 3);
            g.fillStyle = GOLD;
            g.fill();
            const numTag = String(i + 1).padStart(2, "0");
            if (ptSub) {
              drawFittedText(g, `${numTag} ${ptTitle}`, -cardW / 2 + 44, ry + rowH * 0.33, cardW - 88, `900 30px ${fStack}`, GOLD, "left");
              drawWrappedBlock(g, ptSub, -cardW / 2 + 44, ry + rowH * 0.70, cardW - 88, 28, `600 26px ${fStack}`, "#FFFFFF", schoolNames, 2, "left");
            } else {
              drawWrappedBlock(g, `${numTag}  ${ptTitle}`, -cardW / 2 + 44, ry + rowH / 2, cardW - 88, 32, `800 30px ${fStack}`, "#FFFFFF", schoolNames, 2, "left");
            }
          });
        }
      } else {
        drawLine(g, project, schoolNames, c.upper.replace(/\^/g, " · "), 0, 0, c.us, st.color, st.bg);
      }
      g.restore();
    }

    // Bottom Subtitle (exact match to app.js including 0.18s fade-out + auto-dodge teacher PiP window!)
    if (c.caption && !solo && (!light || c.upper)) {
      let captionY = c.y;
      if (pipActive && project.videoPip) {
        const pipTop = Math.round(project.videoPip.y * 1920);
        const pipBot = pipTop + Math.round(project.videoPip.h * 1920);
        if (captionY >= pipTop - 42 && captionY <= pipBot + 42) {
          captionY = Math.min(1685, pipBot + 56);
        }
      }
      g.save();
      g.globalAlpha *= ease((c.end - t) / 0.18);
      drawLine(g, project, schoolNames, c.caption, c.x, captionY, c.size, "white", null, c.highlight);
      g.restore();
    }

    // Full-screen summary PiP live camera thumbnail in bottom-right / top-right corner!
    if (isFullPip && video && video.readyState >= 2 && video.videoWidth > 0) {
      const pipX = 778;
      const pipY = c.pipCorner === "top-right" ? 432 : 1148;
      const pipW = 256;
      const pipH = 276;
      const cropY = project.blackBandMode ? 445 : 510;
      const sx = (60 / 1080) * video.videoWidth;
      const sy = (cropY / 1920) * video.videoHeight;
      const sw = (680 / 1080) * video.videoWidth;
      const sh = (736 / 1920) * video.videoHeight;
      g.save();
      roundRect(g, pipX, pipY, pipW, pipH, 28);
      g.clip();
      g.drawImage(video, sx, sy, sw, sh, pipX, pipY, pipW, pipH);
      g.restore();
      g.save();
      roundRect(g, pipX, pipY, pipW, pipH, 28);
      g.strokeStyle = GOLD;
      g.lineWidth = 6;
      g.stroke();
      g.restore();
    }
  }

  // 4. Optional Douyin + WeChat Channels Safe-Zone Guide Overlay (preview only, never exported)
  if (showSafeZone) {
    drawSafeZoneOverlay(g);
  }

  // 5. Optional active selection box (when user clicked「框选画面」next to AI chat!)
  const boxToShow = draftBox || selectedBox;
  if (boxToShow) {
    const bx = boxToShow.x * 1080;
    const by = boxToShow.y * 1920;
    const bw = boxToShow.w * 1080;
    const bh = boxToShow.h * 1920;
    g.save();
    g.strokeStyle = "#EF4444";
    g.lineWidth = 6;
    g.setLineDash(draftBox ? [14, 10] : []);
    g.strokeRect(bx, by, bw, bh);
    g.fillStyle = "rgba(239, 68, 68, 0.14)";
    g.fillRect(bx, by, bw, bh);
    g.restore();
  }

  g.restore();
}
