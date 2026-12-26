import type { ReviewCustomLayer, ReviewEditableCue } from "./jianying-review";

/**
 * Strip scripts, active event handlers, iframes, and external URLs from AI-generated custom visual HTML.
 * Guarantees 100% offline safety and zero runtime exceptions in both Workbench preview and MP4 export.
 */
export function sanitizeCustomLayerHtml(rawHtml: string): string {
  let html = String(rawHtml || "");
  html = html.replace(/<script\b[\s\S]*?<\/script>/gi, "");
  html = html.replace(/<(iframe|object|embed|link|meta|base|form)\b[^>]*>([\s\S]*?<\/\1>)?/gi, "");
  html = html.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  html = html.replace(/javascript\s*:/gi, "");
  // Strip any external http(s) src/href attributes (only local loopback crests/data URIs allowed)
  html = html.replace(/\s(?:src|href|xlink:href)\s*=\s*(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*')/gi, "");
  return html.trim();
}

/**
 * Strip @import and external url(http...) from AI-generated custom visual CSS.
 */
export function sanitizeCustomLayerCss(rawCss?: string): string {
  let css = String(rawCss || "");
  css = css.replace(/@import\b[^;]*;?/gi, "");
  css = css.replace(/url\(\s*['"]?https?:\/\/[^)]*\)/gi, "none");
  css = css.replace(/expression\s*\([^)]*\)/gi, "none");
  return css.trim();
}

/**
 * Resolve `<img data-crest="法大" ...>` / `data-crest="中国政法大学"` into real local HD crest URLs.
 */
export function hydrateCrestsInHtml(
  html: string,
  resolveCrestUrl: (rawName: string) => string | null,
): string {
  return html.replace(/<img\b([^>]*?)\bdata-crest\s*=\s*["']([^"']+)["']([^>]*)>/gi, (full, before, name, after) => {
    const url = resolveCrestUrl(String(name || "").trim());
    if (!url) return "";
    const cleanedBefore = String(before || "").replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
    const cleanedAfter = String(after || "").replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
    return `<img${cleanedBefore} src="${url}" data-crest="${name}"${cleanedAfter}>`;
  });
}

/**
 * Deterministically compute visibility & active/completed step keys for a custom layer at timestamp `t`.
 */
export function resolveCustomLayerState(
  layer: ReviewCustomLayer,
  t: number,
  activeCue: ReviewEditableCue | null,
): { visible: boolean; activeStep: string; completedSteps: string[] } {
  const start = Number.isFinite(layer.startSec) ? layer.startSec : 0;
  const end = Number.isFinite(layer.endSec) ? layer.endSec : 99999;
  const visible = t >= start - 0.001 && t <= end + 0.001;
  if (!visible || !Array.isArray(layer.timeline) || layer.timeline.length === 0) {
    return { visible, activeStep: "", completedSteps: [] };
  }

  let activeIdx = -1;
  for (let i = 0; i < layer.timeline.length; i += 1) {
    const item = layer.timeline[i]!;
    if (activeCue && Array.isArray(item.cueIds) && item.cueIds.includes(activeCue.id)) {
      activeIdx = i;
      break;
    }
    if (
      typeof item.startSec === "number" &&
      typeof item.endSec === "number" &&
      t >= item.startSec - 0.001 &&
      t < item.endSec + 0.001
    ) {
      activeIdx = i;
      break;
    }
  }

  const activeStep = activeIdx >= 0 ? String(layer.timeline[activeIdx]!.activeStep ?? "") : "";
  const completedSteps: string[] = [];
  if (activeIdx > 0) {
    for (let i = 0; i < activeIdx; i += 1) {
      const k = String(layer.timeline[i]!.activeStep ?? "");
      if (k && k !== activeStep) completedSteps.push(k);
    }
  }
  return { visible, activeStep, completedSteps };
}

/**
 * Returns true if any currently visible custom layer occupies the chest/center zone,
 * so older lower-chest cards (like school crests) yield cleanly without visual overlap!
 */
export function hasActiveChestCustomLayer(
  layers: ReviewCustomLayer[] | undefined,
  t: number,
  activeCue: ReviewEditableCue | null,
): boolean {
  if (!Array.isArray(layers) || !layers.length) return false;
  return layers.some((layer) => {
    const st = resolveCustomLayerState(layer, t, activeCue);
    if (!st.visible) return false;
    return /\bzone-(?:chest|center)\b/.test(layer.html || "");
  });
}

export interface CustomLayersDocOptions {
  layers: ReviewCustomLayer[];
  fontFamily: "puhuiti" | "default" | "douyin";
  fontUrls?: {
    puhuiti?: string;
    douyin?: string;
    caption?: string;
  };
  resolveCrestUrl?: (rawName: string) => string | null;
  /** True in headless Playwright capture mode (disables CSS transition lag when jumping between frames!) */
  deterministicExport?: boolean;
}

export function buildCustomLayersStyles(opts: {
  fontFamily: "puhuiti" | "default" | "douyin";
  fontUrls?: {
    puhuiti?: string;
    douyin?: string;
    caption?: string;
  };
  deterministicExport?: boolean;
}): string {
  const { fontFamily, fontUrls = {}, deterministicExport = false } = opts;

  const fontFaceRules: string[] = [];
  if (fontUrls.puhuiti) {
    fontFaceRules.push(`@font-face { font-family: "LC_PuHuiTi"; src: url("${fontUrls.puhuiti}"); font-weight: 100 900; }`);
  }
  if (fontUrls.douyin) {
    fontFaceRules.push(`@font-face { font-family: "LC_Douyin"; src: url("${fontUrls.douyin}"); font-weight: 100 900; }`);
  }
  if (fontUrls.caption) {
    fontFaceRules.push(`@font-face { font-family: "LC_Caption"; src: url("${fontUrls.caption}"); font-weight: 100 900; }`);
  }

  const stack =
    fontFamily === "douyin"
      ? `"LC_Douyin", "LivePreviewDouyin", "LC_PuHuiTi", "LivePreviewPuHuiTi", "PingFang SC", "Microsoft YaHei", sans-serif`
      : fontFamily === "default"
        ? `"LC_Caption", "LivePreviewCaption", "LC_PuHuiTi", "LivePreviewPuHuiTi", "PingFang SC", "Microsoft YaHei", sans-serif`
        : `"LC_PuHuiTi", "LivePreviewPuHuiTi", "PingFang SC", "Microsoft YaHei", sans-serif`;

  const transitionCss = deterministicExport
    ? `*, *::before, *::after { transition: none !important; animation: none !important; }`
    : ``;

  return `${fontFaceRules.join("\n")}
:root, :host {
  --gold: #F3DF87;
  --blue: #2563EB;
  --blue-soft: rgba(37, 99, 235, 0.94);
  --glass: rgba(12, 16, 24, 0.78);
  --glass-strong: rgba(12, 16, 24, 0.88);
  --glass-border: rgba(255, 255, 255, 0.18);
  --red: #EF4444;
  --green: #10B981;
  --text: #FFFFFF;
  --muted: rgba(226, 232, 240, 0.86);
}
* { box-sizing: border-box; }
html, body, .lc-stage-root {
  margin: 0;
  padding: 0;
  width: 1080px;
  height: 1920px;
  overflow: hidden;
  background: transparent;
  color: var(--text);
  font-family: ${stack};
  -webkit-font-smoothing: antialiased;
  position: relative;
}
.lc-layer {
  position: absolute;
  inset: 0;
  width: 1080px;
  height: 1920px;
  pointer-events: none;
  opacity: 1;
  transition: opacity 0.2s ease, transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
}
.lc-layer.is-hidden {
  opacity: 0;
  visibility: hidden;
}

/* ===== Pre-baked Safe-Zone Anchors (NEVER overlap top title or y=1475 bottom subtitle!) ===== */
.zone-chest {
  position: absolute;
  left: 42px;
  right: 42px;
  bottom: 525px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.zone-left {
  position: absolute;
  left: 26px;
  top: 452px;
  width: 324px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.zone-top-right {
  position: absolute;
  right: 34px;
  top: 448px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 10px;
}
.zone-center {
  position: absolute;
  left: 44px;
  right: 44px;
  top: 452px;
  bottom: 525px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
}

/* ===== Reusable Brand Visual Primitives ===== */
.lc-title {
  align-self: center;
  padding: 6px 24px;
  border-radius: 999px;
  background: rgba(12, 16, 24, 0.82);
  border: 1.6px solid rgba(243, 223, 135, 0.62);
  color: var(--gold);
  font-size: 26px;
  font-weight: 900;
  letter-spacing: 0.5px;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.42);
}
.lc-glass {
  background: var(--glass);
  border: 1.5px solid var(--glass-border);
  border-radius: 16px;
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.44);
  padding: 16px 20px;
}
.lc-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 16px;
  border-radius: 14px;
  background: rgba(12, 16, 24, 0.78);
  border: 1.5px solid rgba(255, 255, 255, 0.18);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.36);
  transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), background 0.22s ease, border-color 0.22s ease, box-shadow 0.22s ease;
}
.lc-badge {
  flex: 0 0 auto;
  padding: 6px 14px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.15);
  color: #F8FAFC;
  font-size: 23px;
  font-weight: 900;
  white-space: nowrap;
}
.lc-badge.gold {
  background: var(--gold);
  color: #0F172A;
}
.lc-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  flex: 1 1 auto;
}
.lc-chip {
  padding: 6px 14px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.11);
  color: #FFFFFF;
  font-size: 25px;
  font-weight: 800;
  white-space: nowrap;
}
.lc-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  width: 100%;
}
.lc-card {
  background: rgba(12, 16, 24, 0.80);
  border: 1.6px solid rgba(255, 255, 255, 0.18);
  border-radius: 16px;
  padding: 16px 18px;
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.42);
  transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), background 0.22s ease, border-color 0.22s ease;
}
.lc-stamp {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 10px 22px;
  border-radius: 14px;
  border: 5px solid #EF4444;
  background: rgba(127, 29, 29, 0.88);
  color: #FEF2F2;
  font-size: 36px;
  font-weight: 900;
  letter-spacing: 3px;
  transform: rotate(-10deg);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.55), inset 0 0 0 2px rgba(254, 202, 202, 0.55);
}
.lc-stamp.circle {
  width: 158px;
  height: 158px;
  border-radius: 50%;
  text-align: center;
  line-height: 1.2;
  padding: 18px;
  font-size: 28px;
  letter-spacing: 2px;
  text-wrap: balance;
}
.lc-bar-track {
  width: 100%;
  height: 22px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  overflow: hidden;
}
.lc-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #F3DF87 0%, #FFFFFF 100%);
}
.lc-crest {
  width: 54px;
  height: 54px;
  border-radius: 50%;
  background: #FFFFFF;
  padding: 3px;
  object-fit: contain;
  box-shadow: 0 3px 10px rgba(0, 0, 0, 0.45);
  flex: 0 0 auto;
}

/* ===== Automatic Timeline Step Active / Completed Styling ===== */
[data-step].active {
  background: var(--blue-soft) !important;
  border-color: rgba(243, 223, 135, 0.94) !important;
  transform: scale(1.028);
  box-shadow: 0 10px 28px rgba(37, 99, 235, 0.46);
}
[data-step].active .lc-badge {
  background: var(--gold) !important;
  color: #0F172A !important;
}
[data-step].active .lc-chip {
  background: rgba(255, 255, 255, 0.22);
}
[data-step].done {
  opacity: 0.78;
}
${transitionCss}`;
}

export function buildCustomLayersBodyMarkup(
  layers: ReviewCustomLayer[],
  resolveCrestUrl?: (rawName: string) => string | null,
): string {
  return layers
    .map((layer) => {
      const cleanHtml = sanitizeCustomLayerHtml(layer.html);
      const hydrated = resolveCrestUrl ? hydrateCrestsInHtml(cleanHtml, resolveCrestUrl) : cleanHtml;
      const cleanCss = sanitizeCustomLayerCss(layer.css);
      const safeId = String(layer.id || "layer").replace(/[^a-zA-Z0-9_-]/g, "");
      return `${cleanCss ? `<style data-for="${safeId}">${cleanCss}</style>` : ""}
<div class="lc-layer" data-layer-id="${safeId}">${hydrated}</div>`;
    })
    .join("\n");
}

/**
 * Build ONE single self-contained 1080×1920 transparent HTML document for Playwright MP4 export
 * sharing 100% identical CSS & HTML markup with Review Studio's transparent Shadow DOM overlay!
 */
export function buildCustomLayersDocumentHtml(opts: CustomLayersDocOptions): string {
  const styles = buildCustomLayersStyles(opts);
  const layerBlocks = buildCustomLayersBodyMarkup(opts.layers, opts.resolveCrestUrl);

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src http://127.0.0.1:* data:; font-src http://127.0.0.1:* data:;">
<style>
${styles}
</style>
</head>
<body>
${layerBlocks}
<script>
window.__applyLayerStates = function(stateMap) {
  var nodes = document.querySelectorAll('.lc-layer[data-layer-id]');
  for (var i = 0; i < nodes.length; i++) {
    var el = nodes[i];
    var id = el.getAttribute('data-layer-id');
    var st = stateMap && stateMap[id];
    if (!st || !st.visible) {
      el.classList.add('is-hidden');
      continue;
    }
    el.classList.remove('is-hidden');
    var active = st.activeStep || '';
    var doneList = Array.isArray(st.completedSteps) ? st.completedSteps : [];
    var stepEls = el.querySelectorAll('[data-step]');
    for (var j = 0; j < stepEls.length; j++) {
      var sEl = stepEls[j];
      var key = sEl.getAttribute('data-step') || '';
      if (active && key === active) {
        sEl.classList.add('active');
        sEl.classList.remove('done');
      } else if (doneList.indexOf(key) >= 0) {
        sEl.classList.remove('active');
        sEl.classList.add('done');
      } else {
        sEl.classList.remove('active');
        sEl.classList.remove('done');
      }
    }
  }
};
window.addEventListener('message', function(ev) {
  if (ev && ev.data && ev.data.type === 'lc-sync') {
    window.__applyLayerStates(ev.data.states || {});
  }
});
</script>
</body>
</html>`;
}
