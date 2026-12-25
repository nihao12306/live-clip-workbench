import fs from "node:fs";
import path from "node:path";
import type { TimedSubtitleCue } from "./auto-production-cut";

export type VisualCardKind = "hook" | "points" | "compare" | "bars" | "summary";

export interface VisualCardItem {
  label: string;
  detail?: string;
  school?: string; // Matches LiveClip crests/<school>.png if present
  percent?: number; // 0..100 for "bars" chart
  emphasis?: "gold" | "white" | "accent";
}

export interface VisualSectionCard {
  kind: VisualCardKind;
  startSec: number;
  endSec: number;
  badge?: string;
  title: string;
  subtitle?: string;
  items?: VisualCardItem[];
  leftTitle?: string;
  leftItems?: string[];
  rightTitle?: string;
  rightItems?: string[];
}

export interface VisualCueAnnotation {
  cueId: number;
  highlight?: string;
  upperTag?: string;
}

export interface VisualStoryboardPlan {
  hookMain: string;
  hookSub: string;
  cards: VisualSectionCard[];
  annotations: VisualCueAnnotation[];
  source: "ai" | "fallback";
}

export interface VisualPlannerLlmConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export function resolveLiveClipAssetsDir(): string {
  const candidates = [
    path.join(process.resourcesPath ?? "", "live-clip-assets"),
    path.join(process.cwd(), "vendor", "live-clip-assets"),
    path.resolve(__dirname, "../../vendor/live-clip-assets"),
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(dir)) return dir;
  }
  return path.join(process.cwd(), "vendor", "live-clip-assets");
}

function fileToDataUrl(filePath: string, mime: string): string | null {
  if (!fs.existsSync(filePath)) return null;
  return `data:${mime};base64,${fs.readFileSync(filePath).toString("base64")}`;
}

export function loadLiveClipFontFacesCss(assetsDir: string): string {
  const fontsDir = path.join(assetsDir, "fonts");
  const mappings: Array<[string, string]> = [
    ["DouyinSans", path.join(fontsDir, "DouyinSansBold.ttf")],
    ["AlibabaPuHuiTiBold", path.join(fontsDir, "AlibabaPuHuiTi-3-85-Bold.ttf")],
    ["AlibabaPuHuiTiExtraBold", path.join(fontsDir, "AlibabaPuHuiTi-3-95-ExtraBold.ttf")],
    ["AlibabaPuHuiTiHeavy", path.join(fontsDir, "AlibabaPuHuiTi-3-105-Heavy.ttf")],
    ["AlimamaShuHeiTi", path.join(fontsDir, "AlimamaShuHeiTi-Bold.ttf")],
    ["SmileySans", path.join(fontsDir, "SmileySans-Oblique.ttf")],
    ["LiveCaption", path.join(fontsDir, "caption.ttf")],
    ["LiveUpper", path.join(fontsDir, "upper.ttf")],
    ["LiveSchool", path.join(fontsDir, "school.ttf")],
  ];
  const css: string[] = [];
  for (const [family, fp] of mappings) {
    const url = fileToDataUrl(fp, "font/ttf");
    if (url) {
      css.push(
        `@font-face{font-family:"${family}";src:url("${url}") format("truetype");font-weight:100 900;font-style:normal;font-display:block;}`,
      );
    }
  }
  return css.join("\n");
}

function findUniversityCrestDataUrl(assetsDir: string, schoolName?: string): string | null {
  if (!schoolName?.trim()) return null;
  const crestsDir = path.join(assetsDir, "crests");
  if (!fs.existsSync(crestsDir)) return null;
  const clean = schoolName.trim();
  const direct = path.join(crestsDir, `${clean}.png`);
  if (fs.existsSync(direct)) return fileToDataUrl(direct, "image/png");
  const aliases: Record<string, string> = {
    北大: "北京大学",
    清华: "清华大学",
    复旦: "复旦大学",
    上交: "上海交通大学",
    上交大: "上海交通大学",
    浙大: "浙江大学",
    南大: "南京大学",
    人大: "中国人民大学",
    武大: "武汉大学",
    中大: "中山大学",
    吉大: "吉林大学",
    华政: "华东政法大学",
    华师大: "华东师范大学",
    西政: "西南政法大学",
    中政: "中国政法大学",
    北邮: "北京邮电大学",
    北航: "北京航空航天大学",
    哈工大: "哈尔滨工业大学",
    川大: "四川大学",
    厦大: "厦门大学",
    同济: "同济大学",
    南开: "南开大学",
  };
  const mapped = aliases[clean];
  if (mapped) {
    const p = path.join(crestsDir, `${mapped}.png`);
    if (fs.existsSync(p)) return fileToDataUrl(p, "image/png");
  }
  return null;
}

export function splitNaturalCoverTitle(title: string, explicitMain?: string, explicitSub?: string): { main: string; sub: string } {
  if (explicitMain?.trim()) {
    return { main: explicitMain.trim(), sub: explicitSub?.trim() || "" };
  }
  const clean = String(title || "").trim().replace(/[。！!？?]+$/, "");
  const splitPunct = clean.split(/[，,：:！!？?\s]+/).filter(Boolean);
  if (splitPunct.length >= 2) {
    return { main: splitPunct[0]!.slice(0, 9), sub: splitPunct.slice(1).join(" ").slice(0, 9) };
  }
  const deIdx = clean.indexOf("的");
  if (clean.length >= 7 && deIdx >= 3 && deIdx <= clean.length - 3) {
    return { main: clean.slice(0, deIdx), sub: clean.slice(deIdx + 1) };
  }
  if (clean.length >= 8) {
    const mid = Math.ceil(clean.length / 2);
    return { main: clean.slice(0, mid), sub: clean.slice(mid) };
  }
  return { main: clean, sub: "" };
}

/**
 * Deterministic fallback visual planner (used if LLM is offline or fails).
 */
export function buildFallbackStoryboard(
  title: string,
  teacher: string,
  cues: TimedSubtitleCue[],
  totalDurationSec: number,
  explicitMain?: string,
  explicitSub?: string,
): VisualStoryboardPlan {
  const { main, sub } = splitNaturalCoverTitle(title, explicitMain, explicitSub);
  const fullText = cues.map((c) => c.text).join(" ");
  const keywords = [
    "互联网", "大厂", "字节跳动", "腾讯", "用户研究", "社会学", "数据分析", "计算机",
    "心理学", "市场营销", "新闻", "体制内", "考公", "保研", "校招", "薪资", "高分段",
  ].filter((k) => fullText.includes(k));

  const hookEnd = Math.min(totalDurationSec * 0.22, Math.max(4.5, cues.find((c) => !c.isHook)?.startSec ?? 5.5));
  const summaryStart = Math.max(hookEnd + 4, totalDurationSec - Math.min(7, totalDurationSec * 0.22));

  const cards: VisualSectionCard[] = [
    {
      kind: "hook",
      startSec: 0,
      endSec: hookEnd,
      badge: teacher ? `${teacher} · 核心拆解` : "核心拆解",
      title: main,
      subtitle: sub || title,
    },
  ];

  if (keywords.length >= 3 && summaryStart > hookEnd + 3) {
    cards.push({
      kind: "points",
      startSec: hookEnd,
      endSec: summaryStart,
      badge: "核心要点提炼",
      title: "关键方向与岗位拆解",
      items: keywords.slice(0, 4).map((k, idx) => ({
        label: k,
        detail: idx === 0 ? "核心赛道" : "关键维度",
        emphasis: idx === 0 ? "gold" : "white",
      })),
    });
  }

  cards.push({
    kind: "summary",
    startSec: summaryStart,
    endSec: totalDurationSec,
    badge: "一图总结 · 建议收藏",
    title: main,
    subtitle: sub || "记住这几点不踩坑",
    items: (keywords.length >= 2 ? keywords.slice(0, 3) : [main, "看清真实就业方向"]).map((k) => ({
      label: k,
      emphasis: "gold",
    })),
  });

  const annotations: VisualCueAnnotation[] = cues.map((c) => {
    const hit = keywords.find((k) => c.text.includes(k));
    return { cueId: c.id, highlight: hit };
  });

  return {
    hookMain: main,
    hookSub: sub,
    cards,
    annotations,
    source: "fallback",
  };
}

/**
 * Use the workbench's configured LLM to distill the finalized script into structured
 * visual summary cards & keyword highlights (styled strictly in LiveClip's editor aesthetic).
 */
export async function planVisualStoryboard(input: {
  title: string;
  teacher: string;
  cues: TimedSubtitleCue[];
  totalDurationSec: number;
  explicitMain?: string;
  explicitSub?: string;
  llm?: VisualPlannerLlmConfig;
}): Promise<VisualStoryboardPlan> {
  const { title, teacher, cues, totalDurationSec, explicitMain, explicitSub, llm } = input;
  const fallback = buildFallbackStoryboard(title, teacher, cues, totalDurationSec, explicitMain, explicitSub);

  if (!llm?.apiKey || !llm?.baseUrl || !llm?.model || cues.length === 0) {
    return fallback;
  }

  const cueLines = cues
    .map((c) => `#${c.id} [${c.startSec.toFixed(1)}s-${c.endSec.toFixed(1)}s] ${c.text}`)
    .join("\n");

  const systemPrompt = `你是顶级教育/升学口播短视频的「信息可视化导演」。
你的核心价值：把老师口播的干货信息提炼成清晰、直观、值得观众截屏收藏的「结构化可视化卡片」（如路径拆解、双栏误区vs真相、权重/能力对比条、结尾一图总结），让普通剪辑师懒得做的信息总结一步到位。

必须严格遵守以下视觉与内容铁律：
1. 所有信息必须 100% 忠于原话，严禁编造原话里没提的数据、校名或结论。
2. 文案极度精炼：卡片标题 <= 10 字，每条要点标签 <= 8 字、短说明 <= 14 字（绝不写大段啰嗦文字）。
3. 卡片按口播时间段自然衔接，覆盖全片 0s 到 ${totalDurationSec.toFixed(1)}s，一般设计 3–4 张有递进关系的卡片：
   - 第 1 张（开篇钩子，kind="hook"）：紧扣前几秒痛点或反常识结论，给出封面/片头最吸睛的两行主副标题（各 4–8 字）。
   - 中间 1–2 张：根据内容真实结构选择最合适的可视化类型：
     * "compare"：适合破除误解/两类路线对比/两校 PK（leftTitle/leftItems vs rightTitle/rightItems，各 2–3 短条）
     * "points"：适合步骤/路径/盘点多个大厂或院校/专业（items 3–4 项，每项 label + detail，若是高校写全称进 school 字段）
     * "bars"：适合展示并列核心能力/梯队权重/重要程度（items 3–4 项，label + detail + percent 60–100，如“社会学 100 / 数据分析 100 / 计算机 100”表示同等重要！）
   - 最后 1 张（结尾一图总结，kind="summary"，覆盖最后 4–7 秒）：提炼 3 条最核心干货，方便观众截屏收藏。
4. 为每条字幕挑选 0 或 1 个最值得标金色的核心关键词（highlight 必须是该条字幕原文字串，2–6 字）。

仅返回合法 JSON，不要任何 markdown 代码块或额外解释，格式：
{
  "hookMain": "4-7字封面主标题",
  "hookSub": "4-7字封面副标题",
  "cards": [
    {
      "kind": "hook|points|compare|bars|summary",
      "startSec": 0,
      "endSec": 8.5,
      "badge": "顶部小标签(4-8字)",
      "title": "卡片主标题(<=10字)",
      "subtitle": "可选短副标(<=14字)",
      "items": [{"label": "短词", "detail": "短说明", "school": "可选高校全称", "percent": 95, "emphasis": "gold|white"}],
      "leftTitle": "compare左标题",
      "leftItems": ["短条1", "短条2"],
      "rightTitle": "compare右标题",
      "rightItems": ["短条1", "短条2"]
    }
  ],
  "annotations": [{"cueId": 1, "highlight": "社会学"}]
}`;

  const userPrompt = `出镜老师：${teacher || "老师"}
切片标题：${title}
总时长：${totalDurationSec.toFixed(1)} 秒
带时间码字幕：
${cueLines}`;

  try {
    const endpoint = `${llm.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${llm.apiKey}`,
      },
      body: JSON.stringify({
        model: llm.model,
        temperature: 0.25,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(45_000),
    });

    if (!resp.ok) return fallback;
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = data.choices?.[0]?.message?.content?.trim() ?? "";
    const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return fallback;
    const parsed = JSON.parse(jsonMatch[0]) as Partial<VisualStoryboardPlan>;

    const validKinds = new Set<VisualCardKind>(["hook", "points", "compare", "bars", "summary"]);
    const rawCards = Array.isArray(parsed.cards)
      ? parsed.cards.filter(
          (c): c is VisualSectionCard =>
            Boolean(c && validKinds.has(c.kind) && typeof c.title === "string" && c.title.trim()),
        )
      : [];

    if (rawCards.length === 0) return fallback;

    // Normalize contiguous card boundaries covering 0..totalDurationSec cleanly
    const sortedCards = rawCards
      .map((c) => ({
        ...c,
        startSec: Math.max(0, Math.min(totalDurationSec, Number(c.startSec) || 0)),
        endSec: Math.max(0, Math.min(totalDurationSec, Number(c.endSec) || totalDurationSec)),
      }))
      .sort((a, b) => a.startSec - b.startSec);

    sortedCards[0]!.startSec = 0;
    for (let i = 0; i < sortedCards.length - 1; i += 1) {
      const nextStart = Math.max(sortedCards[i]!.startSec + 2.0, sortedCards[i + 1]!.startSec);
      sortedCards[i]!.endSec = nextStart;
      sortedCards[i + 1]!.startSec = nextStart;
    }
    sortedCards[sortedCards.length - 1]!.endSec = totalDurationSec;

    const cueMap = new Map(cues.map((c) => [c.id, c.text]));
    const annotations: VisualCueAnnotation[] = Array.isArray(parsed.annotations)
      ? parsed.annotations
          .filter((a) => a && typeof a.cueId === "number" && cueMap.has(a.cueId))
          .map((a) => {
            const txt = cueMap.get(a.cueId)!;
            const hl = typeof a.highlight === "string" && a.highlight.trim() && txt.includes(a.highlight.trim())
              ? a.highlight.trim()
              : undefined;
            return { cueId: a.cueId, highlight: hl };
          })
      : fallback.annotations;

    return {
      hookMain: explicitMain?.trim() || String(parsed.hookMain || fallback.hookMain).trim().slice(0, 10),
      hookSub: explicitSub?.trim() || String(parsed.hookSub || fallback.hookSub).trim().slice(0, 10),
      cards: sortedCards,
      annotations,
      source: "ai",
    };
  } catch {
    return fallback;
  }
}

function escapeHtml(text: string): string {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderCaptionHtml(cue: TimedSubtitleCue | null, highlight?: string): string {
  if (!cue?.text) return "";
  const txt = cue.text;
  if (highlight && txt.includes(highlight)) {
    const idx = txt.indexOf(highlight);
    const before = escapeHtml(txt.slice(0, idx));
    const mid = escapeHtml(highlight);
    const after = escapeHtml(txt.slice(idx + highlight.length));
    return `${before}<span class="hl">${mid}</span>${after}`;
  }
  return escapeHtml(txt);
}

function renderCardInnerHtml(card: VisualSectionCard, assetsDir: string): string {
  const badgeHtml = card.badge ? `<div class="badge">${escapeHtml(card.badge)}</div>` : "";
  const titleHtml = `<div class="card-title">${escapeHtml(card.title)}</div>`;
  const subHtml = card.subtitle ? `<div class="card-sub">${escapeHtml(card.subtitle)}</div>` : "";

  if (card.kind === "hook") {
    return `
      <div class="hook-wrap">
        ${badgeHtml}
        <div class="hook-main">${escapeHtml(card.title)}</div>
        ${card.subtitle ? `<div class="hook-sub">${escapeHtml(card.subtitle)}</div>` : ""}
      </div>
    `;
  }

  if (card.kind === "compare") {
    const leftLis = (card.leftItems ?? []).slice(0, 3).map((x) => `<li>${escapeHtml(x)}</li>`).join("");
    const rightLis = (card.rightItems ?? []).slice(0, 3).map((x) => `<li>${escapeHtml(x)}</li>`).join("");
    return `
      <div class="panel">
        <div class="panel-head">${badgeHtml}${titleHtml}</div>
        <div class="compare-grid">
          <div class="cmp-col cmp-left">
            <div class="cmp-head">${escapeHtml(card.leftTitle || "常见误区")}</div>
            <ul>${leftLis}</ul>
          </div>
          <div class="cmp-vs">VS</div>
          <div class="cmp-col cmp-right">
            <div class="cmp-head">${escapeHtml(card.rightTitle || "真实出路")}</div>
            <ul>${rightLis}</ul>
          </div>
        </div>
      </div>
    `;
  }

  if (card.kind === "bars") {
    const rows = (card.items ?? []).slice(0, 4).map((it) => {
      const pct = Math.max(25, Math.min(100, Number(it.percent) || 90));
      const crest = findUniversityCrestDataUrl(assetsDir, it.school);
      const isGold = it.emphasis !== "white";
      return `
        <div class="bar-row">
          <div class="bar-label-row">
            <div class="bar-name">
              ${crest ? `<img class="mini-crest" src="${crest}" />` : `<span class="gold-dot"></span>`}
              <span>${escapeHtml(it.label)}</span>
            </div>
            ${it.detail ? `<span class="bar-detail">${escapeHtml(it.detail)}</span>` : ""}
          </div>
          <div class="bar-track">
            <div class="bar-fill ${isGold ? "gold" : "cream"}" style="width:${pct}%"></div>
          </div>
        </div>
      `;
    }).join("");
    return `
      <div class="panel">
        <div class="panel-head">${badgeHtml}${titleHtml}${subHtml}</div>
        <div class="bars-wrap">${rows}</div>
      </div>
    `;
  }

  if (card.kind === "summary") {
    const items = (card.items ?? []).slice(0, 4).map((it, idx) => `
      <div class="sum-item">
        <div class="sum-num">0${idx + 1}</div>
        <div class="sum-body">
          <div class="sum-label">${escapeHtml(it.label)}</div>
          ${it.detail ? `<div class="sum-detail">${escapeHtml(it.detail)}</div>` : ""}
        </div>
      </div>
    `).join("");
    return `
      <div class="panel summary-panel">
        <div class="panel-head">${badgeHtml}${titleHtml}${subHtml}</div>
        <div class="sum-list">${items}</div>
      </div>
    `;
  }

  // Default: "points" (multi-point / school crests / roadmap cards)
  const items = (card.items ?? []).slice(0, 4);
  const colsClass = items.length === 4 ? "pts-grid-2" : items.length === 3 ? "pts-grid-3" : "pts-grid-1";
  const cardsHtml = items.map((it, idx) => {
    const crest = findUniversityCrestDataUrl(assetsDir, it.school);
    const isGold = it.emphasis === "gold" || idx === 0;
    const spanClass = items.length === 3 && idx === 0 ? "span-2" : "";
    return `
      <div class="pt-card ${isGold ? "gold-accent" : ""} ${spanClass}">
        ${crest ? `<img class="pt-crest" src="${crest}" />` : `<div class="pt-idx">0${idx + 1}</div>`}
        <div class="pt-text">
          <div class="pt-label">${escapeHtml(it.label)}</div>
          ${it.detail ? `<div class="pt-detail">${escapeHtml(it.detail)}</div>` : ""}
        </div>
      </div>
    `;
  }).join("");

  return `
    <div class="panel">
      <div class="panel-head">${badgeHtml}${titleHtml}${subHtml}</div>
      <div class="pts-grid ${colsClass}">${cardsHtml}</div>
    </div>
  `;
}

/**
 * Build a full-bleed transparent 1080×1920 overlay page combining:
 * - LiveClip editor visual style (warm gold #FFEA8B/#DFD37C, crisp white #FAFAFA, DouyinSans/PuHuiTi, zero ugly black bars)
 * - Top visual summary card zone (smoothly covers old livestream top posters y:0..750 while leaving teacher y:760..1920 100% uncovered!)
 * - LiveClip V2 bottom caption zone (y=1430 center, safe from Douyin right & bottom UI)
 */
export function buildOverlayFrameHtml(input: {
  assetsDir: string;
  fontCss: string;
  mode: "smart_visual" | "clean_subtitle";
  card: VisualSectionCard | null;
  cue: TimedSubtitleCue | null;
  highlight?: string;
}): string {
  const { assetsDir, fontCss, mode, card, cue, highlight } = input;
  const captionHtml = renderCaptionHtml(cue, highlight);
  const cardHtml = mode === "smart_visual" && card ? renderCardInnerHtml(card, assetsDir) : "";

  return `<!doctype html><html><head><meta charset="utf-8"><style>
    ${fontCss}
    *{box-sizing:border-box;margin:0;padding:0}
    html,body{width:1080px;height:1920px;background:transparent;overflow:hidden;font-family:"LiveCaption","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}

    /* Smooth atmospheric top veil ONLY in smart_visual mode:
       Completely covers old livestream top posters (0..815px) with zero peek-through,
       then feathers softly down to 875px while leaving the teacher's face & shoulders 100% untouched! */
    .top-zone{
      position:absolute;top:0;left:0;right:0;height:875px;
      background:linear-gradient(180deg, rgba(10,14,24,0.98) 0%, rgba(12,17,28,0.98) 89%, rgba(12,17,28,0.88) 94%, rgba(12,17,28,0) 100%);
      padding:96px 56px 96px;
      display:flex;flex-direction:column;justify-content:center;align-items:center;
    }

    .badge{
      display:inline-flex;align-items:center;gap:8px;
      padding:8px 22px;border-radius:999px;
      background:rgba(255,234,139,0.16);
      border:1.5px solid rgba(255,234,139,0.52);
      color:#FFEA8B;font-family:"LiveUpper","LiveCaption",sans-serif;
      font-size:28px;font-weight:800;letter-spacing:1.5px;
    }

    /* Hook style: LiveClip DouyinSans warm gold + crisp white */
    .hook-wrap{display:flex;flex-direction:column;align-items:center;text-align:center;gap:22px;width:100%}
    .hook-main{
      font-family:"DouyinSans","LiveUpper",sans-serif;
      font-size:94px;font-weight:900;line-height:1.12;letter-spacing:2px;
      background:linear-gradient(180deg,#FFF6CE 0%,#F4C963 100%);
      -webkit-background-clip:text;-webkit-text-fill-color:transparent;
      filter:drop-shadow(0 8px 18px rgba(0,0,0,0.85));
    }
    .hook-sub{
      font-family:"DouyinSans","LiveCaption",sans-serif;
      font-size:56px;font-weight:900;line-height:1.2;color:#FAFAFA;
      padding:10px 30px;border-radius:14px;
      background:rgba(255,255,255,0.12);
      border:1.5px solid rgba(255,255,255,0.22);
      text-shadow:0 4px 12px rgba(0,0,0,0.75);
    }

    /* Info visualization panel: LiveClip warm gold + frosted white/dark harmony */
    .panel{
      width:960px;
      background:rgba(20,25,38,0.82);
      border:1.5px solid rgba(255,234,139,0.34);
      border-radius:28px;
      padding:30px 34px 32px;
      box-shadow:0 18px 46px rgba(0,0,0,0.45);
      display:flex;flex-direction:column;gap:20px;
    }
    .summary-panel{
      border-color:rgba(255,234,139,0.65);
      background:linear-gradient(180deg, rgba(28,32,46,0.92) 0%, rgba(16,20,32,0.90) 100%);
    }
    .panel-head{display:flex;flex-direction:column;align-items:flex-start;gap:10px}
    .card-title{
      font-family:"DouyinSans","LiveUpper",sans-serif;
      font-size:50px;font-weight:900;line-height:1.18;color:#FFEA8B;
      text-shadow:0 4px 12px rgba(0,0,0,0.6);
    }
    .card-sub{font-size:28px;font-weight:600;color:rgba(250,250,250,0.84)}

    /* Points grid */
    .pts-grid{display:grid;gap:16px;width:100%}
    .pts-grid-2,.pts-grid-3{grid-template-columns:1fr 1fr}
    .pts-grid-1{grid-template-columns:1fr}
    .pt-card.span-2{grid-column:1 / -1}
    .pt-card{
      display:flex;align-items:center;gap:16px;
      background:rgba(255,255,255,0.09);
      border:1px solid rgba(255,255,255,0.16);
      border-radius:18px;padding:18px 20px;
    }
    .pt-card.gold-accent{
      background:rgba(255,234,139,0.15);
      border-color:rgba(255,234,139,0.5);
    }
    .pt-idx{
      width:46px;height:46px;border-radius:12px;flex-shrink:0;
      background:#FFEA8B;color:#14171f;
      font-family:"DouyinSans",sans-serif;font-size:26px;font-weight:900;
      display:flex;align-items:center;justify-content:center;
    }
    .pt-crest{width:54px;height:54px;border-radius:50%;object-fit:cover;background:#fff;flex-shrink:0;border:2px solid #FFEA8B}
    .pt-text{display:flex;flex-direction:column;gap:4px;min-width:0}
    .pt-label{font-size:34px;font-weight:800;color:#FAFAFA;line-height:1.15}
    .pt-card.gold-accent .pt-label{color:#FFEA8B}
    .pt-detail{font-size:24px;font-weight:600;color:rgba(250,250,250,0.78);line-height:1.25}

    /* Compare PK grid */
    .compare-grid{display:grid;grid-template-columns:1fr 56px 1fr;gap:12px;align-items:stretch}
    .cmp-col{border-radius:20px;padding:20px 22px;display:flex;flex-direction:column;gap:12px}
    .cmp-left{background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.18)}
    .cmp-right{background:rgba(255,234,139,0.16);border:1.5px solid rgba(255,234,139,0.58)}
    .cmp-head{font-family:"LiveUpper","LiveCaption",sans-serif;font-size:32px;font-weight:900;color:#FAFAFA}
    .cmp-right .cmp-head{color:#FFEA8B}
    .cmp-col ul{list-style:none;display:flex;flex-direction:column;gap:10px}
    .cmp-col li{font-size:27px;font-weight:700;color:rgba(250,250,250,0.92);line-height:1.3;padding-left:20px;position:relative}
    .cmp-col li::before{content:"";position:absolute;left:0;top:13px;width:9px;height:9px;border-radius:50%;background:#DFD37C}
    .cmp-vs{
      display:flex;align-items:center;justify-content:center;
      font-family:"DouyinSans",sans-serif;font-size:30px;font-weight:900;color:#FFEA8B;
    }

    /* Weight / Stat Bars */
    .bars-wrap{display:flex;flex-direction:column;gap:18px}
    .bar-row{display:flex;flex-direction:column;gap:8px}
    .bar-label-row{display:flex;justify-content:space-between;align-items:center;gap:12px}
    .bar-name{display:flex;align-items:center;gap:12px;font-size:33px;font-weight:800;color:#FAFAFA}
    .gold-dot{width:12px;height:12px;border-radius:50%;background:#FFEA8B;flex-shrink:0}
    .mini-crest{width:38px;height:38px;border-radius:50%;background:#fff;border:1.5px solid #FFEA8B}
    .bar-detail{font-size:26px;font-weight:700;color:#FFEA8B}
    .bar-track{height:18px;border-radius:999px;background:rgba(255,255,255,0.14);overflow:hidden}
    .bar-fill{height:100%;border-radius:999px}
    .bar-fill.gold{background:linear-gradient(90deg,#DFD37C 0%,#FFEA8B 100%)}
    .bar-fill.cream{background:linear-gradient(90deg,#DCE4F2 0%,#FAFAFA 100%)}

    /* Ending summary card */
    .sum-list{display:flex;flex-direction:column;gap:14px}
    .sum-item{
      display:flex;align-items:center;gap:18px;
      background:rgba(255,255,255,0.08);
      border-left:5px solid #FFEA8B;
      border-radius:14px;padding:16px 20px;
    }
    .sum-num{font-family:"DouyinSans",sans-serif;font-size:32px;font-weight:900;color:#FFEA8B;flex-shrink:0}
    .sum-body{display:flex;flex-direction:column;gap:3px}
    .sum-label{font-size:33px;font-weight:800;color:#FAFAFA;line-height:1.2}
    .sum-detail{font-size:25px;font-weight:600;color:rgba(255,234,139,0.9)}

    /* LiveClip V2 Bottom Caption Standard (y=1430px center, safe from Douyin bottom & right UI) */
    .caption-bar{
      position:absolute;
      left:56px;right:126px;
      top:1430px;transform:translateY(-50%);
      text-align:center;
      font-family:"LiveCaption","PingFang SC","Microsoft YaHei",sans-serif;
      font-size:${(cue?.text?.length ?? 0) >= 14 ? 48 : 54}px;font-weight:900;line-height:1.25;
      color:#FAFAFA;
      text-shadow:0 7px 16px rgba(0,0,0,0.96), 0 2px 6px rgba(0,0,0,0.94);
      letter-spacing:1px;
      word-break:keep-all;
    }
    .caption-bar .hl{
      color:#FFEA8B;
    }
  </style></head><body>
    ${cardHtml ? `<div class="top-zone">${cardHtml}</div>` : ""}
    ${captionHtml ? `<div class="caption-bar">${captionHtml}</div>` : ""}
  </body></html>`;
}

export interface SparseOverlayEntry {
  startSec: number;
  endSec: number;
  pngPath: string;
}

/**
 * Render only unique visual state transitions into sparse transparent PNG overlays
 * (typically 25–55 PNGs for a 60s video — finishes in ~4 seconds!)
 */
export async function renderSparseOverlayPngs(input: {
  browser: any;
  workDir: string;
  assetsDir: string;
  mode: "smart_visual" | "clean_subtitle";
  storyboard: VisualStoryboardPlan;
  cues: TimedSubtitleCue[];
  totalDurationSec: number;
}): Promise<SparseOverlayEntry[]> {
  const { browser, workDir, assetsDir, mode, storyboard, cues, totalDurationSec } = input;
  const fontCss = loadLiveClipFontFacesCss(assetsDir);
  const hlByCue = new Map(storyboard.annotations.map((a) => [a.cueId, a.highlight]));

  // Collect all unique timeline transition points
  const timePoints = new Set<number>([0, Number(totalDurationSec.toFixed(3))]);
  for (const c of cues) {
    timePoints.add(Number(Math.max(0, Math.min(totalDurationSec, c.startSec)).toFixed(3)));
    timePoints.add(Number(Math.max(0, Math.min(totalDurationSec, c.endSec)).toFixed(3)));
  }
  if (mode === "smart_visual") {
    for (const card of storyboard.cards) {
      timePoints.add(Number(Math.max(0, Math.min(totalDurationSec, card.startSec)).toFixed(3)));
      timePoints.add(Number(Math.max(0, Math.min(totalDurationSec, card.endSec)).toFixed(3)));
    }
  }

  const sorted = [...timePoints].sort((a, b) => a - b);
  const intervals: Array<{ startSec: number; endSec: number; cardIdx: number; cueIdx: number }> = [];

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const startSec = sorted[i]!;
    const endSec = sorted[i + 1]!;
    if (endSec - startSec < 0.02) continue;
    const mid = (startSec + endSec) / 2;

    const cardIdx =
      mode === "smart_visual"
        ? storyboard.cards.findIndex((c) => mid >= c.startSec && mid < c.endSec)
        : -1;
    const cueIdx = cues.findIndex((c) => mid >= c.startSec && mid < c.endSec);

    const prev = intervals[intervals.length - 1];
    if (prev && prev.cardIdx === cardIdx && prev.cueIdx === cueIdx) {
      prev.endSec = endSec;
    } else {
      intervals.push({ startSec, endSec, cardIdx, cueIdx });
    }
  }

  const overlayDir = path.join(workDir, "overlays");
  fs.mkdirSync(overlayDir, { recursive: true });

  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
  const results: SparseOverlayEntry[] = [];
  try {
    for (let i = 0; i < intervals.length; i += 1) {
      const iv = intervals[i]!;
      const card = iv.cardIdx >= 0 ? storyboard.cards[iv.cardIdx]! : null;
      const cue = iv.cueIdx >= 0 ? cues[iv.cueIdx]! : null;
      const html = buildOverlayFrameHtml({
        assetsDir,
        fontCss,
        mode,
        card,
        cue,
        highlight: cue ? hlByCue.get(cue.id) : undefined,
      });
      const pngPath = path.join(overlayDir, `ov_${String(i).padStart(3, "0")}.png`);
      await page.setContent(html, { waitUntil: "load" });
      await page.screenshot({ path: pngPath, omitBackground: true });
      results.push({ startSec: iv.startSec, endSec: iv.endSec, pngPath });
    }
  } finally {
    await page.close();
  }

  return results;
}
