import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { resolveLiveClipAssetsDir } from "./auto-production-visuals";

export type AssetSourceKind = "shared_drive" | "local_cache" | "builtin";

export interface AssetProvenance {
  kind: "backdrop" | "crest" | "logo" | "font" | "sfx";
  name: string;
  filePath: string;
  source: AssetSourceKind;
  sourceLabel: string;
}

export interface CoverBackdropAsset {
  id: string;
  name: string;
  category: "campus" | "library" | "finance" | "law" | "general";
  filePath: string;
  source: AssetSourceKind;
  sourceLabel: string;
}

export interface AssetLibraryStatus {
  shareRootPath: string;
  shareLibPath: string;
  sharedDriveOnline: boolean;
  warning?: string;
  backdrops: CoverBackdropAsset[];
  crestCount: number;
  logoCount: number;
  fontNames: string[];
}

export const UNIVERSITY_ALIAS_MAP: Record<string, string> = {
  北大: "北京大学",
  清华: "清华大学",
  复旦: "复旦大学",
  上交: "上海交通大学",
  上交大: "上海交通大学",
  上海交大: "上海交通大学",
  浙大: "浙江大学",
  南大: "南京大学",
  中科大: "中国科学技术大学",
  北航: "北京航空航天大学",
  北理: "北京理工大学",
  北理工: "北京理工大学",
  北邮: "北京邮电大学",
  武大: "武汉大学",
  华科: "华中科技大学",
  西交: "西安交通大学",
  西交大: "西安交通大学",
  西安交大: "西安交通大学",
  哈工大: "哈尔滨工业大学",
  川大: "四川大学",
  厦大: "厦门大学",
  山大: "山东大学",
  中大: "中山大学",
  南开: "南开大学",
  天大: "天津大学",
  同济: "同济大学",
  吉大: "吉林大学",
  成电: "电子科技大学",
  西电: "西安电子科技大学",
  北师大: "北京师范大学",
  北京师范: "北京师范大学",
  华师大: "华东师范大学",
  华东师范: "华东师范大学",
  人大: "中国人民大学",
  央财: "中央财经大学",
  中财: "中央财经大学",
  外经贸: "对外经济贸易大学",
  贸大: "对外经济贸易大学",
  对外经贸: "对外经济贸易大学",
  上财: "上海财经大学",
  西财: "西南财经大学",
  中南财: "中南财经政法大学",
  中南财经: "中南财经政法大学",
  中政: "中国政法大学",
  中国政法: "中国政法大学",
  法大: "中国政法大学",
  华政: "华东政法大学",
  华东政法: "华东政法大学",
  西政: "西南政法大学",
  西南政法: "西南政法大学",
  西北政法: "西北政法大学",
  深大: "深圳大学",
  南科大: "南方科技大学",
  国科大: "中国科学院大学",
  北外: "北京外国语大学",
  上外: "上海外国语大学",
  中传: "中国传媒大学",
  北交大: "北京交通大学",
  华电: "华北电力大学",
  东大: "东南大学",
  东南: "东南大学",
  湖大: "湖南大学",
  中南: "中南大学",
  兰大: "兰州大学",
  重医: "重庆医科大学",
  首医: "首都医科大学",
  协和: "北京协和医学院",
};

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

function formatSourceLabel(source: AssetSourceKind): string {
  if (source === "shared_drive") return "共享盘 _素材库";
  if (source === "local_cache") return "本机缓存镜像";
  return "工作台内置库";
}

function inferBackdropCategory(fileName: string): CoverBackdropAsset["category"] {
  const lower = fileName.toLowerCase();
  if (/经管|金融|职场|cbd|商科|财经|finance|office/.test(lower)) return "finance";
  if (/法政|法学|大理石|经典建筑|政法|law|hall/.test(lower)) return "law";
  if (/图书|书架|阅读|学习|library|study/.test(lower)) return "library";
  if (/校园|名校|大学|campus|university/.test(lower)) return "campus";
  return "general";
}

function safeReadImageFiles(dir: string): string[] {
  if (!dir || !fs.existsSync(dir)) return [];
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter(
        (e) =>
          e.isFile() &&
          !e.name.startsWith(".") &&
          !e.name.startsWith("~$") &&
          IMAGE_EXTS.has(path.extname(e.name).toLowerCase()),
      )
      .map((e) => path.join(dir, e.name))
      .sort((a, b) => path.basename(a).localeCompare(path.basename(b), "zh-CN"));
  } catch {
    return [];
  }
}

export function normalizeUniversityName(rawName: string): string {
  const clean = String(rawName || "").trim();
  if (!clean) return "";
  return UNIVERSITY_ALIAS_MAP[clean] || clean;
}

export function listAvailableBackdrops(options: {
  shareRootPath?: string;
  assetsDir?: string;
} = {}): {
  backdrops: CoverBackdropAsset[];
  sharedDriveOnline: boolean;
  warning?: string;
} {
  const assetsDir = options.assetsDir || resolveLiveClipAssetsDir();
  const shareRoot = String(options.shareRootPath || "").trim();
  const shareLib = shareRoot ? path.join(shareRoot, "_素材库") : "";
  const sharedDriveOnline = Boolean(shareRoot && fs.existsSync(shareRoot));
  const warning =
    shareRoot && !sharedDriveOnline
      ? `共享盘素材库（${shareLib}）当前未连通，本次封面与素材改用工作台内置库（未做任何假调取）`
      : undefined;

  const seenNames = new Set<string>();
  const backdrops: CoverBackdropAsset[] = [];

  if (sharedDriveOnline) {
    const shareBgDir = path.join(shareLib, "封面背景");
    for (const fp of safeReadImageFiles(shareBgDir)) {
      const base = path.basename(fp);
      const stem = path.basename(fp, path.extname(fp));
      seenNames.add(stem);
      backdrops.push({
        id: `share:${base}`,
        name: stem,
        category: inferBackdropCategory(stem),
        filePath: fp,
        source: "shared_drive",
        sourceLabel: formatSourceLabel("shared_drive"),
      });
    }
  }

  const builtinBgDir = path.join(assetsDir, "backdrops");
  for (const fp of safeReadImageFiles(builtinBgDir)) {
    const base = path.basename(fp);
    const stem = path.basename(fp, path.extname(fp));
    if (seenNames.has(stem)) continue;
    seenNames.add(stem);
    backdrops.push({
      id: `builtin:${base}`,
      name: stem,
      category: inferBackdropCategory(stem),
      filePath: fp,
      source: "builtin",
      sourceLabel: formatSourceLabel("builtin"),
    });
  }

  return { backdrops, sharedDriveOnline, warning };
}

export function pickBackdropForTopic(input: {
  title: string;
  subtitle?: string;
  shareRootPath?: string;
  assetsDir?: string;
  explicitBackdropPath?: string;
}): {
  backdrop: CoverBackdropAsset | null;
  sharedDriveOnline: boolean;
  warning?: string;
} {
  const listed = listAvailableBackdrops({
    shareRootPath: input.shareRootPath,
    assetsDir: input.assetsDir,
  });

  if (input.explicitBackdropPath && fs.existsSync(input.explicitBackdropPath)) {
    const matched = listed.backdrops.find((b) => b.filePath === input.explicitBackdropPath);
    if (matched) {
      return {
        backdrop: matched,
        sharedDriveOnline: listed.sharedDriveOnline,
        warning: listed.warning,
      };
    }
    const stem = path.basename(input.explicitBackdropPath, path.extname(input.explicitBackdropPath));
    const isShare =
      Boolean(input.shareRootPath) &&
      path.resolve(input.explicitBackdropPath).startsWith(path.resolve(input.shareRootPath!));
    const src: AssetSourceKind = isShare ? "shared_drive" : "builtin";
    return {
      backdrop: {
        id: `custom:${path.basename(input.explicitBackdropPath)}`,
        name: stem,
        category: inferBackdropCategory(stem),
        filePath: input.explicitBackdropPath,
        source: src,
        sourceLabel: formatSourceLabel(src),
      },
      sharedDriveOnline: listed.sharedDriveOnline,
      warning: listed.warning,
    };
  }

  if (listed.backdrops.length === 0) {
    return {
      backdrop: null,
      sharedDriveOnline: listed.sharedDriveOnline,
      warning: listed.warning,
    };
  }

  const txt = `${input.title || ""} ${input.subtitle || ""}`;
  let desired: CoverBackdropAsset["category"] = "campus";
  if (/央财|上财|外经贸|贸大|金融|财经|国贸|保险|券商|投行|银行|经济|商科|会计|大厂|职场|薪资|高薪/.test(txt)) {
    desired = "finance";
  } else if (/法学|政法|律师|考公|体制|选调|法大|华政|西政/.test(txt)) {
    desired = "law";
  } else if (/社会学|心理学|就业|岗位|校招|专业|考研|保研|读研|学习|图书/.test(txt)) {
    desired = "library";
  }

  const exact = listed.backdrops.find((b) => b.category === desired);
  const fallback =
    listed.backdrops.find((b) => b.category === "campus") ||
    listed.backdrops.find((b) => b.category === "library") ||
    listed.backdrops[0]!;

  return {
    backdrop: exact || fallback,
    sharedDriveOnline: listed.sharedDriveOnline,
    warning: listed.warning,
  };
}

export function resolveUniversityCrestAsset(
  schoolName: string,
  options: { shareRootPath?: string; assetsDir?: string } = {},
): AssetProvenance | null {
  const fullName = normalizeUniversityName(schoolName);
  if (!fullName) return null;
  const assetsDir = options.assetsDir || resolveLiveClipAssetsDir();
  const shareRoot = String(options.shareRootPath || "").trim();

  // 1. Prefer team shared-drive override/supplement (`_素材库/校徽补充/`)
  if (shareRoot && fs.existsSync(shareRoot)) {
    const shareCrest = path.join(shareRoot, "_素材库", "校徽补充", `${fullName}.png`);
    if (fs.existsSync(shareCrest)) {
      return {
        kind: "crest",
        name: fullName,
        filePath: shareCrest,
        source: "shared_drive",
        sourceLabel: formatSourceLabel("shared_drive"),
      };
    }
  }

  // 2. Built-in 145 university crests
  const builtinDir = path.join(assetsDir, "crests");
  const exactBuiltin = path.join(builtinDir, `${fullName}.png`);
  if (fs.existsSync(exactBuiltin)) {
    return {
      kind: "crest",
      name: fullName,
      filePath: exactBuiltin,
      source: "builtin",
      sourceLabel: formatSourceLabel("builtin"),
    };
  }

  // 3. Safe substring fallback for close university names (only if unambiguous, >= 3 chars)
  if (fullName.length >= 3 && fs.existsSync(builtinDir)) {
    try {
      const files = fs.readdirSync(builtinDir).filter((f) => f.endsWith(".png"));
      const hit = files.find((f) => {
        const stem = f.slice(0, -4);
        return stem.includes(fullName) || fullName.includes(stem);
      });
      if (hit) {
        return {
          kind: "crest",
          name: hit.slice(0, -4),
          filePath: path.join(builtinDir, hit),
          source: "builtin",
          sourceLabel: formatSourceLabel("builtin"),
        };
      }
    } catch {
      // Ignore
    }
  }

  return null;
}

export function resolveCompanyLogoAsset(
  companyName: string,
  options: { shareRootPath?: string } = {},
): AssetProvenance | null {
  const clean = String(companyName || "").trim();
  if (!clean) return null;
  const shareRoot = String(options.shareRootPath || "").trim();
  if (!shareRoot || !fs.existsSync(shareRoot)) return null;
  const logoDir = path.join(shareRoot, "_素材库", "企业Logo");
  for (const ext of [".png", ".webp", ".jpg", ".jpeg"]) {
    const fp = path.join(logoDir, `${clean}${ext}`);
    if (fs.existsSync(fp)) {
      return {
        kind: "logo",
        name: clean,
        filePath: fp,
        source: "shared_drive",
        sourceLabel: formatSourceLabel("shared_drive"),
      };
    }
  }
  return null;
}

export function listSharedCompanyLogos(shareRootPath?: string): AssetProvenance[] {
  const shareRoot = String(shareRootPath || "").trim();
  if (!shareRoot || !fs.existsSync(shareRoot)) return [];
  const logoDir = path.join(shareRoot, "_素材库", "企业Logo");
  return safeReadImageFiles(logoDir).map((fp) => ({
    kind: "logo",
    name: path.basename(fp, path.extname(fp)),
    filePath: fp,
    source: "shared_drive",
    sourceLabel: formatSourceLabel("shared_drive"),
  }));
}

export function resolveFontAsset(
  fileName: string,
  label: string,
  options: { shareRootPath?: string; assetsDir?: string; fallbackFileName?: string } = {},
): AssetProvenance | null {
  const shareRoot = String(options.shareRootPath || "").trim();
  const assetsDir = options.assetsDir || resolveLiveClipAssetsDir();

  // 1. Prefer team shared-drive `_素材库/字体/` when connected
  if (shareRoot && fs.existsSync(shareRoot)) {
    const shareFont = path.join(shareRoot, "_素材库", "字体", fileName);
    if (fs.existsSync(shareFont)) {
      return {
        kind: "font",
        name: label,
        filePath: shareFont,
        source: "shared_drive",
        sourceLabel: formatSourceLabel("shared_drive"),
      };
    }
  }

  // 2. Built-in bundled font
  const builtinDir = path.join(assetsDir, "fonts");
  const primary = path.join(builtinDir, fileName);
  if (fs.existsSync(primary)) {
    return {
      kind: "font",
      name: label,
      filePath: primary,
      source: "builtin",
      sourceLabel: formatSourceLabel("builtin"),
    };
  }
  if (options.fallbackFileName) {
    const fb = path.join(builtinDir, options.fallbackFileName);
    if (fs.existsSync(fb)) {
      return {
        kind: "font",
        name: label,
        filePath: fb,
        source: "builtin",
        sourceLabel: formatSourceLabel("builtin"),
      };
    }
  }
  return null;
}

export interface MotionPresetSpec {
  id: string;
  label: string;
  usage: string;
  duration: number;
  source: AssetSourceKind;
  sourceLabel: string;
  filePath?: string;
  /** Optional custom transform definition loaded from `_素材库/动效/*.json` */
  customSpec?: {
    from?: { tx?: number; ty?: number; scale?: number; rotateDeg?: number; alpha?: number };
    overshoot?: number;
    wipeDir?: "left" | "up";
  };
}

export interface SfxAssetItem {
  id: string;
  name: string;
  usage: string;
  filePath: string;
  source: AssetSourceKind;
  sourceLabel: string;
}

export const BUILTIN_MOTION_PRESETS: MotionPresetSpec[] = [
  { id: "pop", label: "轻弹缩放", usage: "适合关键词、核心岗位、痛点短语", duration: 0.24, source: "builtin", sourceLabel: "工作台内置库" },
  { id: "rise", label: "柔和上浮", usage: "适合单校亮牌、常规要点", duration: 0.26, source: "builtin", sourceLabel: "工作台内置库" },
  { id: "fade", label: "柔焦渐显", usage: "适合安静衔接或温和提示", duration: 0.26, source: "builtin", sourceLabel: "工作台内置库" },
  { id: "slideLeft", label: "右侧切入", usage: "适合转折观点、对比切换", duration: 0.28, source: "builtin", sourceLabel: "工作台内置库" },
  { id: "slideRight", label: "左侧切入", usage: "适合并列展开、步骤递进", duration: 0.28, source: "builtin", sourceLabel: "工作台内置库" },
  { id: "wipe", label: "遮罩擦除展开", usage: "适合流程图、要点清单、柱图横条", duration: 0.34, source: "builtin", sourceLabel: "工作台内置库" },
  { id: "stamp", label: "沉稳盖章落稳", usage: "适合反常识金句、破除误区、重磅结论", duration: 0.26, source: "builtin", sourceLabel: "工作台内置库" },
  { id: "scaleFade", label: "缩放呼吸缓显", usage: "适合大卡片、全屏总结与高校/企业亮牌", duration: 0.30, source: "builtin", sourceLabel: "工作台内置库" },
];

const AUDIO_EXTS = new Set([".wav", ".mp3", ".m4a", ".ogg", ".aac"]);

function inferSfxUsage(name: string): string {
  if (/横扫|气声|whoosh|转场|切入/i.test(name)) return "适合图表/流程图/对比板切入";
  if (/盖章|重音|thump|stamp|落地|震撼/i.test(name)) return "适合核心金句/破误区/强结论";
  if (/风铃|叮|chime|bell|清脆/i.test(name)) return "适合高校校徽/企业大厂亮牌";
  if (/翻页|纸页|卡纸|flip|slide/i.test(name)) return "适合要点清单/一图总结展开";
  if (/刻度|上升|tick|计分|柱图/i.test(name)) return "适合柱状图/多维度对比推进";
  if (/木质|轻点|click|tap/i.test(name)) return "适合轻量重点标签点缀";
  return "团队自定义音效（按文件名语义选用）";
}

export function listAvailableMotions(options: {
  shareRootPath?: string;
  assetsDir?: string;
} = {}): MotionPresetSpec[] {
  const byId = new Map<string, MotionPresetSpec>();
  for (const m of BUILTIN_MOTION_PRESETS) {
    byId.set(m.id, m);
  }

  const scanDir = (dir: string, source: AssetSourceKind) => {
    if (!dir || !fs.existsSync(dir)) return;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".json") || entry.name.startsWith(".")) continue;
        const fp = path.join(dir, entry.name);
        try {
          const raw = JSON.parse(fs.readFileSync(fp, "utf8")) as Record<string, unknown>;
          const id = String(raw.id || path.basename(entry.name, ".json")).trim();
          if (!id) continue;
          byId.set(id, {
            id,
            label: String(raw.label || id),
            usage: String(raw.usage || "团队自定义动效"),
            duration: Math.max(0.12, Math.min(1.5, Number(raw.duration) || 0.3)),
            source,
            sourceLabel: formatSourceLabel(source),
            filePath: fp,
            customSpec: {
              from: (raw.from && typeof raw.from === "object" ? raw.from : undefined) as MotionPresetSpec["customSpec"] extends infer U ? U extends { from?: infer F } ? F : never : never,
              overshoot: Number.isFinite(Number(raw.overshoot)) ? Number(raw.overshoot) : undefined,
              wipeDir: raw.wipeDir === "left" || raw.wipeDir === "up" ? raw.wipeDir : undefined,
            },
          });
        } catch {
          // Ignore invalid JSON preset
        }
      }
    } catch {
      // Ignore unreadable dir
    }
  };

  const assetsDir = options.assetsDir || resolveLiveClipAssetsDir();
  scanDir(path.join(assetsDir, "motions"), "builtin");
  const shareRoot = String(options.shareRootPath || "").trim();
  if (shareRoot && fs.existsSync(shareRoot)) {
    scanDir(path.join(shareRoot, "_素材库", "动效"), "shared_drive");
  }
  return [...byId.values()];
}

export function listAvailableSfx(options: {
  shareRootPath?: string;
  assetsDir?: string;
} = {}): SfxAssetItem[] {
  const byName = new Map<string, SfxAssetItem>();
  const scanAudio = (dir: string, source: AssetSourceKind) => {
    if (!dir || !fs.existsSync(dir)) return;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name.startsWith(".") || entry.name.startsWith("~$")) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!AUDIO_EXTS.has(ext)) continue;
        const stem = path.basename(entry.name, ext);
        byName.set(stem, {
          id: stem,
          name: stem,
          usage: inferSfxUsage(stem),
          filePath: path.join(dir, entry.name),
          source,
          sourceLabel: formatSourceLabel(source),
        });
      }
    } catch {
      // Ignore
    }
  };

  const assetsDir = options.assetsDir || resolveLiveClipAssetsDir();
  scanAudio(path.join(assetsDir, "sfx"), "builtin");
  const shareRoot = String(options.shareRootPath || "").trim();
  if (shareRoot && fs.existsSync(shareRoot)) {
    scanAudio(path.join(shareRoot, "_素材库", "音效"), "shared_drive");
  }
  return [...byName.values()];
}

export interface SharedAssetWhitelist {
  sharedDriveOnline: boolean;
  warning?: string;
  companyLogos: AssetProvenance[];
  backdrops: CoverBackdropAsset[];
  motions: MotionPresetSpec[];
  sfxList: SfxAssetItem[];
}

export function scanSharedAssetWhitelist(options: {
  shareRootPath?: string;
  assetsDir?: string;
} = {}): SharedAssetWhitelist {
  const bg = listAvailableBackdrops(options);
  const companyLogos = bg.sharedDriveOnline
    ? listSharedCompanyLogos(options.shareRootPath)
    : [];
  const motions = listAvailableMotions(options);
  const sfxList = listAvailableSfx(options);
  return {
    sharedDriveOnline: bg.sharedDriveOnline,
    warning: bg.warning,
    companyLogos,
    backdrops: bg.backdrops,
    motions,
    sfxList,
  };
}

/**
 * Build a concise, transparent 1-line Chinese summary of which real assets were used
 * (shown right on the completion card & Review Studio — zero junk files dumped on disk!).
 */
export function formatAssetUsageSummary(
  assets: AssetProvenance[],
  sharedDriveWarning?: string,
): string {
  const shareItems = assets.filter((a) => a.source === "shared_drive");
  const builtinItems = assets.filter((a) => a.source !== "shared_drive");
  if (shareItems.length > 0) {
    const names = [...new Set(shareItems.map((a) => a.name))].slice(0, 4).join("、");
    const extra = builtinItems.length > 0 ? ` ＋ 内置 ${builtinItems.length} 项` : "";
    return `已调取共享盘素材 ${shareItems.length} 项（${names}）${extra}`;
  }
  if (sharedDriveWarning) {
    return `共享盘未连通，本次仅用内置素材 ${builtinItems.length} 项`;
  }
  return builtinItems.length > 0
    ? `共享盘无新增匹配项，本次使用内置素材 ${builtinItems.length} 项`
    : "本次未调用额外图片素材";
}

export function getAssetLibraryStatus(shareRootPath?: string): AssetLibraryStatus {
  const assetsDir = resolveLiveClipAssetsDir();
  const shareRoot = String(shareRootPath || "").trim();
  const shareLibPath = shareRoot ? path.join(shareRoot, "_素材库") : "";
  const listed = listAvailableBackdrops({ shareRootPath: shareRoot, assetsDir });

  let crestCount = 0;
  const builtinCrests = path.join(assetsDir, "crests");
  if (fs.existsSync(builtinCrests)) {
    crestCount += fs.readdirSync(builtinCrests).filter((f) => f.endsWith(".png")).length;
  }
  if (listed.sharedDriveOnline) {
    const extraCrests = path.join(shareLibPath, "校徽补充");
    if (fs.existsSync(extraCrests)) {
      crestCount += fs.readdirSync(extraCrests).filter((f) => f.endsWith(".png")).length;
    }
  }

  const logoCount = listed.sharedDriveOnline
    ? safeReadImageFiles(path.join(shareLibPath, "企业Logo")).length
    : 0;

  const fontsDir = path.join(assetsDir, "fonts");
  const fontNames = fs.existsSync(fontsDir)
    ? fs
        .readdirSync(fontsDir)
        .filter((f) => /\.(ttf|otf)$/i.test(f))
        .sort()
    : [];

  return {
    shareRootPath: shareRoot,
    shareLibPath,
    sharedDriveOnline: listed.sharedDriveOnline,
    warning: listed.warning,
    backdrops: listed.backdrops,
    crestCount,
    logoCount,
    fontNames,
  };
}

/** Exact folder names only. Never guess teacher identity or follow a library junction. */
async function teacherFolder(root: string, teacher: string, create: boolean) {
  if (!root || !(await fs.promises.stat(root).catch(() => null))?.isDirectory()) {
    throw new Error("共享盘未连通，请重新连接或选择本地图片。");
  }
  if (!teacher || teacher !== teacher.trim() || /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(teacher) ||
      /^(未知|未指定|老师|未知老师|未分老师|未分类|未命名|con|prn|aux|nul|com\d|lpt\d)$/i.test(teacher)) {
    throw new Error("请先确认该片的出镜老师，或选择本地图片。");
  }
  let folder = root;
  for (const component of ["_素材库", "老师形象库", teacher]) {
    folder = path.join(folder, component);
    if (create) await fs.promises.mkdir(folder).catch(e => { if (e.code !== "EEXIST") throw e; });
    const stat = await fs.promises.lstat(folder);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("形象库路径异常，请联系共享盘管理员。");
  }
  return folder;
}

export async function teacherPortraits(root: string, teacher: string): Promise<string[]> {
  try {
    const dir = await teacherFolder(root, teacher, false);
    return (await fs.promises.readdir(dir, { withFileTypes: true }))
      .filter(e => e.isFile() && !e.name.startsWith(".") && /\.png$/i.test(e.name))
      .map(e => path.join(dir, e.name)).sort().reverse();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function storeTeacherPortrait(root: string, teacher: string, source: string) {
  const dir = await teacherFolder(root, teacher, true);
  const name = Date.now() + "-" + crypto.randomUUID() + ".png";
  const dest = path.join(dir, name);
  await fs.promises.copyFile(source, dest, fs.constants.COPYFILE_EXCL);
  return name;
}

let cachedKnownCrestNames: string[] | null = null;
export function listKnownCrestNames(): string[] {
  if (cachedKnownCrestNames) return cachedKnownCrestNames;
  const names = new Set<string>(Object.values(UNIVERSITY_ALIAS_MAP));
  try {
    const dir = path.join(resolveLiveClipAssetsDir(), "crests");
    if (fs.existsSync(dir)) {
      for (const ent of fs.readdirSync(dir)) {
        if (ent.endsWith(".png")) {
          const base = ent.slice(0, -4).trim();
          if (base.length >= 2) names.add(base);
        }
      }
    }
  } catch {
    // ignore
  }
  cachedKnownCrestNames = [...names].sort((a, b) => b.length - a.length);
  return cachedKnownCrestNames;
}
