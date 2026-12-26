import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BeautyAdjustmentItem,
  BeautyWorkerState,
  CutSegmentItem,
  JianyingBeautyJobStatus,
  JianyingReviewPatchV1,
  NormalizedBox,
  PollJianyingTaskResult,
  PortraitControls,
  ReviewAiChatTurn,
  ReviewAiReferenceImage,
  ReviewContext,
  ReviewCustomLayer,
  ReviewEditableCue,
  ReviewEditableProject,
  ReviewJob,
  TeacherBeautyParams,
  TeacherBeautyProfile,
  TextEditItem,
} from "../shared/jianying-review";
import {
  buildCustomLayersBodyMarkup,
  buildCustomLayersStyles,
  resolveCustomLayerState,
} from "../shared/custom-visual-layer";
import {
  ensureLiveClipFontsLoaded,
  renderLiveClipPreviewFrame,
  renderTopPreviewOverlays,
} from "./liveclip-preview-renderer";

type ToastFn = (toast: { kind: "success" | "error" | "info"; text: string }) => void;
type MainMode = "video" | "cover";
type QuickDrawer = "none" | "cue" | "title" | "beauty";

interface ReviewableClip {
  candidateId: string;
  title: string;
  teacher: string;
  contentCode: string;
  videoPath: string;
  srtPath?: string;
  hasDraft: boolean;
}

interface ReviewHistorySnapshot {
  project: ReviewEditableProject | null;
  cutSegments: CutSegmentItem[];
  beautyParams: TeacherBeautyParams | null;
}

interface ChatMessageItem {
  id: string;
  role: "user" | "assistant";
  content: string;
  images?: ReviewAiReferenceImage[];
  summary?: string;
  undoSnapshot?: ReviewHistorySnapshot;
}

async function compressImageFileToDataUrl(file: File, maxDim = 1024): Promise<ReviewAiReferenceImage> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("图片读取失败，请重新粘贴或换一张图"));
      el.src = objectUrl;
    });
    const ratio = Math.min(1, maxDim / Math.max(1, img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * ratio));
    const h = Math.max(1, Math.round(img.naturalHeight * ratio));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器画布不可用");
    ctx.fillStyle = "#111827";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return {
      dataUrl: canvas.toDataURL("image/jpeg", 0.82),
      name: file.name || "参考图.jpg",
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

interface PendingWordSelection {
  text: string;
  startSec: number;
  endSec: number;
  isMidSentence: boolean;
}

type BeautySliderKey =
  | "smooth"
  | "whiten"
  | "even_skin"
  | "remove_dark_circles"
  | "remove_blemish"
  | "slim_face"
  | "big_eye";

const BEAUTY_SLIDERS: Array<{ key: BeautySliderKey; label: string }> = [
  { key: "smooth", label: "磨皮" },
  { key: "whiten", label: "美白" },
  { key: "even_skin", label: "匀肤" },
  { key: "remove_dark_circles", label: "祛黑眼圈" },
  { key: "remove_blemish", label: "祛斑祛痘" },
  { key: "slim_face", label: "瘦脸" },
  { key: "big_eye", label: "大眼" },
];

type MosaicResizeHandle = "move" | "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

function hitTestMosaicHandle(
  pt: { x: number; y: number },
  boxes: ReviewEditableProject["mosaicBoxes"],
  t: number,
): { idx: number; handle: MosaicResizeHandle } | null {
  if (!boxes || !boxes.length) return null;
  const tolX = 0.028;
  const tolY = 0.018;
  for (let i = boxes.length - 1; i >= 0; i -= 1) {
    const b = boxes[i]!;
    if (b.startSec !== undefined && b.endSec !== undefined && (t < b.startSec || t > b.endSec)) continue;
    const x1 = b.x;
    const y1 = b.y;
    const x2 = b.x + b.w;
    const y2 = b.y + b.h;
    const nearL = Math.abs(pt.x - x1) <= tolX;
    const nearR = Math.abs(pt.x - x2) <= tolX;
    const nearT = Math.abs(pt.y - y1) <= tolY;
    const nearB = Math.abs(pt.y - y2) <= tolY;
    const inX = pt.x >= x1 - tolX && pt.x <= x2 + tolX;
    const inY = pt.y >= y1 - tolY && pt.y <= y2 + tolY;
    if (!inX || !inY) continue;
    if (nearL && nearT) return { idx: i, handle: "nw" };
    if (nearR && nearT) return { idx: i, handle: "ne" };
    if (nearR && nearB) return { idx: i, handle: "se" };
    if (nearL && nearB) return { idx: i, handle: "sw" };
    if (nearT) return { idx: i, handle: "n" };
    if (nearB) return { idx: i, handle: "s" };
    if (nearL) return { idx: i, handle: "w" };
    if (nearR) return { idx: i, handle: "e" };
    if (pt.x >= x1 && pt.x <= x2 && pt.y >= y1 && pt.y <= y2) return { idx: i, handle: "move" };
  }
  return null;
}

function cursorForMosaicHandle(handle: MosaicResizeHandle | null): string {
  switch (handle) {
    case "nw":
    case "se":
      return "nwse-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
    case "move":
      return "move";
    default:
      return "grab";
  }
}

const DEFAULT_BEAUTY_PARAMS: TeacherBeautyParams = {
  smooth: 18,
  whiten: 14,
  even_skin: 24,
  plump: 10,
  remove_blemish: 18,
  remove_nasolabial: 16,
  remove_dark_circles: 20,
  skin_tone_preset: 1,
  skin_tone_temp: 0,
  skin_tone_intensity: 35,
  face_shape_enabled: true,
  slim_face: 10,
  big_eye: 6,
};

const BEAUTY_PRESETS: Record<
  "male_natural" | "female_fresh" | "zeng_ref",
  { label: string; params: TeacherBeautyParams }
> = {
  male_natural: {
    label: "男生自然",
    params: { ...DEFAULT_BEAUTY_PARAMS },
  },
  female_fresh: {
    label: "女生清透",
    params: {
      smooth: 30,
      whiten: 32,
      even_skin: 42,
      plump: 22,
      remove_blemish: 28,
      remove_nasolabial: 24,
      remove_dark_circles: 28,
      skin_tone_preset: 2,
      skin_tone_temp: 0,
      skin_tone_intensity: 55,
      face_shape_enabled: true,
      slim_face: 16,
      big_eye: 10,
    },
  },
  zeng_ref: {
    label: "曾老师精修",
    params: {
      smooth: 26,
      whiten: 28,
      even_skin: 44,
      plump: 25,
      remove_blemish: 27,
      remove_nasolabial: 26,
      remove_dark_circles: 24,
      skin_tone_preset: 2,
      skin_tone_temp: 0,
      skin_tone_intensity: 60,
      face_shape_enabled: true,
      slim_face: 12,
      big_eye: 8,
    },
  },
};

function parseBeautyParamsFromText(
  raw: string,
  base: TeacherBeautyParams,
): { params: TeacherBeautyParams; matchedCount: number } {
  const next: TeacherBeautyParams = { ...base };
  let matchedCount = 0;
  const trimmed = raw.trim();
  if (!trimmed) return { params: next, matchedCount: 0 };

  const patterns: Array<[keyof TeacherBeautyParams, RegExp]> = [
    ["smooth", /磨皮[^\d-]{0,6}(\d{1,3})/],
    ["whiten", /美白[^\d-]{0,6}(\d{1,3})/],
    ["even_skin", /匀肤[^\d-]{0,6}(\d{1,3})/],
    ["plump", /丰盈[^\d-]{0,6}(\d{1,3})/],
    ["remove_blemish", /(?:祛斑祛痘|祛斑痘|祛痘|祛斑)[^\d-]{0,6}(\d{1,3})/],
    ["remove_nasolabial", /(?:祛法令纹|法令纹)[^\d-]{0,6}(\d{1,3})/],
    ["remove_dark_circles", /(?:祛黑眼圈|黑眼圈)[^\d-]{0,6}(\d{1,3})/],
    ["slim_face", /瘦脸[^\d-]{0,6}(\d{1,3})/],
    ["big_eye", /大眼[^\d-]{0,6}(\d{1,3})/],
  ];
  for (const [key, re] of patterns) {
    const m = trimmed.match(re);
    if (m?.[1]) {
      const val = Math.max(0, Math.min(100, Number(m[1])));
      if (Number.isFinite(val)) {
        (next as unknown as Record<string, number>)[key] = val;
        matchedCount += 1;
      }
    }
  }
  return { params: next, matchedCount };
}

function formatSec(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = (s % 60).toFixed(1).padStart(4, "0");
  return `${String(m).padStart(2, "0")}:${rem}`;
}

const PREVIEW_CREST_SHORTHAND: Record<string, string> = {
  人大: "中国人民大学",
  法大: "中国政法大学",
  上交: "上海交通大学",
  武大: "武汉大学",
  吉大: "吉林大学",
  北师大: "北京师范大学",
  厦大: "厦门大学",
  贸大: "对外经济贸易大学",
  对外经贸: "对外经济贸易大学",
  中大: "中山大学",
  南开: "南开大学",
  北外: "北京外国语大学",
  西政: "西南政法大学",
  华政: "华东政法大学",
  中南财大: "中南财经政法大学",
  北大: "北京大学",
  清华: "清华大学",
  复旦: "复旦大学",
  浙大: "浙江大学",
  南大: "南京大学",
  中科大: "中国科学技术大学",
  哈工大: "哈尔滨工业大学",
  北航: "北京航空航天大学",
  北理工: "北京理工大学",
  同济: "同济大学",
  天大: "天津大学",
  川大: "四川大学",
  山大: "山东大学",
  华科: "华中科技大学",
  华工: "华南理工大学",
  中传: "中国传媒大学",
  央财: "中央财经大学",
  上财: "上海财经大学",
};

function CustomLayersOverlay({
  layers,
  fontFamily,
  assetsBaseUrl,
  assetsToken,
  schoolNames,
  currentTime,
  activeCue,
}: {
  layers: ReviewCustomLayer[];
  fontFamily: ReviewEditableProject["fontFamily"];
  assetsBaseUrl?: string;
  assetsToken?: string;
  schoolNames: string[];
  currentTime: number;
  activeCue: ReviewEditableCue | null;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const shadowRef = useRef<ShadowRoot | null>(null);
  const [scale, setScale] = useState(0.31);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const syncScale = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 20) setScale(w / 1080);
    };
    syncScale();
    const ro = new ResizeObserver(syncScale);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const shadowContent = useMemo(() => {
    const schoolSet = new Set(schoolNames);
    const resolveCrestUrl = (rawName: string): string | null => {
      if (!assetsBaseUrl || !assetsToken) return null;
      const clean = String(rawName || "").trim();
      if (!clean) return null;
      const mapped = PREVIEW_CREST_SHORTHAND[clean] || clean;
      const hit = schoolSet.has(mapped)
        ? mapped
        : schoolNames.find((s) => s === clean || s.includes(clean));
      return hit ? `${assetsBaseUrl}/crests/${encodeURIComponent(hit)}.png?token=${assetsToken}` : null;
    };
    const css = buildCustomLayersStyles({
      fontFamily,
      fontUrls:
        assetsBaseUrl && assetsToken
          ? {
              puhuiti: `${assetsBaseUrl}/fonts/AlibabaPuHuiTi-3-85-Bold.ttf?token=${assetsToken}`,
              douyin: `${assetsBaseUrl}/fonts/DouyinSansBold.otf?token=${assetsToken}`,
              caption: `${assetsBaseUrl}/fonts/AlimamaShuHeiTi-Bold.ttf?token=${assetsToken}`,
            }
          : undefined,
    });
    const markup = buildCustomLayersBodyMarkup(layers, resolveCrestUrl);
    return `<style>${css}</style><div class="lc-stage-root">${markup}</div>`;
  }, [layers, fontFamily, assetsBaseUrl, assetsToken, schoolNames]);

  const applyStates = useCallback(
    (shadow: ShadowRoot) => {
      const nodes = shadow.querySelectorAll(".lc-layer[data-layer-id]");
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i] as HTMLElement;
        const id = el.getAttribute("data-layer-id") || "";
        const layer = layers.find((l) => String(l.id || "").replace(/[^a-zA-Z0-9_-]/g, "") === id);
        if (!layer) continue;
        const st = resolveCustomLayerState(layer, currentTime, activeCue);
        if (!st.visible) {
          el.classList.add("is-hidden");
          continue;
        }
        el.classList.remove("is-hidden");
        const stepEls = el.querySelectorAll("[data-step]");
        for (let j = 0; j < stepEls.length; j += 1) {
          const sEl = stepEls[j] as HTMLElement;
          const key = sEl.getAttribute("data-step") || "";
          if (st.activeStep && key === st.activeStep) {
            sEl.classList.add("active");
            sEl.classList.remove("done");
          } else if (st.completedSteps.includes(key)) {
            sEl.classList.remove("active");
            sEl.classList.add("done");
          } else {
            sEl.classList.remove("active");
            sEl.classList.remove("done");
          }
        }
      }
    },
    [layers, currentTime, activeCue],
  );

  // Render strictly transparent Shadow DOM (ZERO iframe white-canvas backing over video!)
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (!shadowRef.current) {
      shadowRef.current = host.shadowRoot || host.attachShadow({ mode: "open" });
    }
    shadowRef.current.innerHTML = shadowContent;
    applyStates(shadowRef.current);
  }, [shadowContent, applyStates]);

  useEffect(() => {
    if (shadowRef.current) applyStates(shadowRef.current);
  }, [applyStates]);

  if (!layers.length) return null;
  return (
    <div ref={wrapRef} className="rev-custom-stage-wrap">
      <div
        ref={hostRef}
        className="rev-custom-stage-host"
        style={{ transform: `scale(${scale})` }}
      />
    </div>
  );
}

export function ReviewStudioView({
  active,
  notify,
}: {
  active: boolean;
  notify: ToastFn;
}) {
  const [clips, setClips] = useState<ReviewableClip[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const selectedIdRef = useRef<string>("");
  selectedIdRef.current = selectedId;
  const [refreshTick, setRefreshTick] = useState(0);
  const [ctx, setCtx] = useState<ReviewContext | null>(null);
  const [loading, setLoading] = useState(false);
  const [videoError, setVideoError] = useState("");
  const [jobs, setJobs] = useState<ReviewJob[]>([]);
  const [shareWarn, setShareWarn] = useState<string>("");
  const [reconnectingShare, setReconnectingShare] = useState(false);

  // ONLY 2 top-level tabs: 改视频 | 改封面
  const [mode, setMode] = useState<MainMode>("video");
  const [drawer, setDrawer] = useState<QuickDrawer>("none");

  // Video & unified canvas refs
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pipCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const transcriptBoxRef = useRef<HTMLDivElement | null>(null);
  const chatLogRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLInputElement | null>(null);
  const refImgInputRef = useRef<HTMLInputElement | null>(null);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [skipDeleted, setSkipDeleted] = useState(true);
  const [transcriptExpanded, setTranscriptExpanded] = useState(false);
  const [pendingWordSel, setPendingWordSel] = useState<PendingWordSelection | null>(null);
  const [selectedCueIdx, setSelectedCueIdx] = useState<number>(0);

  // Unified editable state (every edit stacks on previous state & supports Undo/Cmd+Z!)
  const [origProject, setOrigProject] = useState<ReviewEditableProject | null>(null);
  const [project, setProject] = useState<ReviewEditableProject | null>(null);
  const [cutSegments, setCutSegments] = useState<CutSegmentItem[]>([]);
  const [beautyProfile, setBeautyProfile] = useState<TeacherBeautyProfile | null>(null);
  const [beautyParams, setBeautyParams] = useState<TeacherBeautyParams | null>(null);
  const [showBeautyImport, setShowBeautyImport] = useState(false);
  const [beautyImportText, setBeautyImportText] = useState("");

  // Undo / Redo stacks
  const [undoStack, setUndoStack] = useState<ReviewHistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<ReviewHistorySnapshot[]>([]);

  // Conversational AI Editor + Box Picker + Reference Images right next to chat input
  const [chatMessages, setChatMessages] = useState<ChatMessageItem[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [pendingRefImages, setPendingRefImages] = useState<ReviewAiReferenceImage[]>([]);
  const [aiBusy, setAiBusy] = useState(false);
  const [pickingBox, setPickingBox] = useState(false);
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [selectedBox, setSelectedBox] = useState<NormalizedBox | null>(null);
  const [draftBox, setDraftBox] = useState<NormalizedBox | null>(null);
  const [hoveredMosaic, setHoveredMosaic] = useState<{ idx: number; handle: MosaicResizeHandle } | null>(null);
  const [rangeCutStart, setRangeCutStart] = useState<number | null>(null);
  const drawingOriginRef = useRef<{ x: number; y: number } | null>(null);
  const dragTargetRef = useRef<{ kind: "title" | "upper" | "caption"; cueIdx: number; moved: boolean } | null>(null);
  const mosaicDragRef = useRef<{
    idx: number;
    handle: MosaicResizeHandle;
    startPt: { x: number; y: number };
    origBox: { x: number; y: number; w: number; h: number };
    moved: boolean;
  } | null>(null);

  // Dual-channel Jianying Native Beauty (local MCP / cloud 192.168.12.2 queue)
  const [beautyJob, setBeautyJob] = useState<JianyingBeautyJobStatus | null>(null);
  const [beautySubmitting, setBeautySubmitting] = useState(false);
  const [beautyWorker, setBeautyWorker] = useState<BeautyWorkerState | null>(null);
  const beautyDoneRef = useRef<string>("");

  // Cover Real-Time Stage state
  const [coverRatio, setCoverRatio] = useState<"portrait" | "landscape">("portrait");
  const [portrait, setPortrait] = useState<PortraitControls>({});
  const [coverMain, setCoverMain] = useState("");
  const [coverSub, setCoverSub] = useState("");
  const [coverBeauty, setCoverBeauty] = useState(0.68);
  const [coverMaskOpacity, setCoverMaskOpacity] = useState(0.42);
  const [coverBackdropPath, setCoverBackdropPath] = useState("");
  const [coverSelectedFrame, setCoverSelectedFrame] = useState("");
  const [liveCutoutUrl, setLiveCutoutUrl] = useState<string | undefined>(undefined);
  const [cutoutLoading, setCutoutLoading] = useState(false);
  const [tallCandidateMap, setTallCandidateMap] = useState<Record<string, boolean>>({});
  const [renderingCover, setRenderingCover] = useState(false);

  // Save / Jianying secondary state
  const [rerendering, setRerendering] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [activeTask, setActiveTask] = useState<PollJianyingTaskResult | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  // Asset reload tick so canvas redraws instantaneously once crests/fonts arrive
  const [assetTick, setAssetTick] = useState(0);

  const captureSnapshot = useCallback(
    (): ReviewHistorySnapshot => ({
      project: project ? structuredClone(project) : null,
      cutSegments: structuredClone(cutSegments),
      beautyParams: beautyParams ? structuredClone(beautyParams) : null,
    }),
    [project, cutSegments, beautyParams],
  );

  const pushUndoSnapshot = useCallback(() => {
    setUndoStack((prev) => [...prev.slice(-39), captureSnapshot()]);
    setRedoStack([]);
  }, [captureSnapshot]);

  const applySnapshot = useCallback((snap: ReviewHistorySnapshot) => {
    setProject(snap.project ? structuredClone(snap.project) : null);
    setCutSegments(structuredClone(snap.cutSegments));
    setBeautyParams(snap.beautyParams ? structuredClone(snap.beautyParams) : null);
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1]!;
      setRedoStack((r) => [...r.slice(-39), captureSnapshot()]);
      applySnapshot(last);
      notify({ kind: "info", text: "已撤回上一步" });
      return prev.slice(0, -1);
    });
  }, [captureSnapshot, applySnapshot, notify]);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[prev.length - 1]!;
      setUndoStack((u) => [...u.slice(-39), captureSnapshot()]);
      applySnapshot(next);
      notify({ kind: "info", text: "已重做" });
      return prev.slice(0, -1);
    });
  }, [captureSnapshot, applySnapshot, notify]);

  // Global Cmd+Z / Ctrl+Z shortcut
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, handleUndo, handleRedo]);

  const loadClips = useCallback(
    async (manualRefresh = false) => {
      setLoading(true);
      try {
        const shareSt = await window.workbench.getShareStorageStatus().catch(() => null);
        if (shareSt && shareSt.configured && !shareSt.connected) {
          setShareWarn(shareSt.message || "共享盘未连接，请检查网络或代理直连设置。");
        } else {
          setShareWarn("");
        }
        const list = await window.workbench.listReviewableClips();
        setClips(list);
        const cur = selectedIdRef.current;
        if (list.length === 0) {
          setSelectedId("");
          setCtx(null);
        } else if (!cur || !list.some((item) => item.candidateId === cur)) {
          setSelectedId(list[0]!.candidateId);
        } else if (manualRefresh) {
          setRefreshTick((t) => t + 1);
        }
        if (manualRefresh) {
          notify({
            kind: list.length > 0 ? "success" : "info",
            text: list.length > 0 ? `已刷新 ${list.length} 条成片` : "暂无可审阅成片",
          });
        }
      } catch (error) {
        notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
      } finally {
        setLoading(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    if (!active || selectedIdRef.current) return;
    void loadClips(false);
  }, [active, loadClips]);

  const loadContext = useCallback(
    async (candidateId: string) => {
      if (!candidateId) return;
      setLoading(true);
      setPlaying(false);
      setCurrentTime(0);
      setVideoError("");
      try {
        const next = await window.workbench.getReviewContext(candidateId);
        if (selectedIdRef.current !== candidateId) return;
        setCtx(next);
        setDuration(next.duration || 0);

        const baseProj = next.editable_project ? structuredClone(next.editable_project) : null;
        setOrigProject(baseProj ? structuredClone(baseProj) : null);
        const saved = next.draft_patch;
        // Auto-restore unsaved AI edits (e.g. chest tier board, custom layers, mosaics) across restarts/reinstalls!
        const restoredProj =
          saved?.saved_project &&
          baseProj &&
          saved.saved_project.revision >= baseProj.revision
            ? structuredClone(saved.saved_project)
            : baseProj;
        setProject(restoredProj);
        setBeautyProfile(next.teacher_beauty_profile ?? null);

        // Initialize active beauty params: unsaved draft -> project saved -> teacher profile -> default
        const initBeauty =
          saved?.saved_beauty_params ||
          restoredProj?.beautyParams ||
          next.teacher_beauty_profile?.params ||
          null;
        setBeautyParams(initBeauty ? structuredClone(initBeauty) : null);

        setCutSegments(saved?.cut_segments || []);
        setUndoStack([]);
        setRedoStack([]);
        setPendingWordSel(null);
        setSelectedCueIdx(0);
        setChatMessages(
          Array.isArray(saved?.saved_chat) && saved.saved_chat.length > 0
            ? saved.saved_chat.map((t, idx) => ({
                id: `restored_${idx}_${Date.now()}`,
                role: t.role,
                content: t.content,
              }))
            : [],
        );
        setChatInput("");
        setPendingRefImages([]);
        setPickingBox(false);
        setSelectedBox(null);
        setDraftBox(null);
        setBeautyJob(null);
        void window.workbench.pollJianyingBeautyStatus(candidateId).then((st) => {
          if (selectedIdRef.current === candidateId && st.status !== "idle") {
            setBeautyJob(st);
          }
        }).catch(() => undefined);
        void window.workbench.getBeautyWorkerState().then(setBeautyWorker).catch(() => undefined);

        // Cover stage state
        const { personScale, personOffset, mainSizeDelta, subSizeDelta, portraitId } = next.cover || {};
        setPortrait({ personScale, personOffset, mainSizeDelta, subSizeDelta, portraitId });
        setCoverMain(next.cover?.mainHeadline || next.top_title.main || "");
        setCoverSub(next.cover?.subHeadline || next.top_title.sub1 || "");
        setCoverBeauty(next.cover?.beautyStrength ?? 0.68);
        setCoverMaskOpacity(next.cover?.maskOpacity ?? 0.42);
        setCoverBackdropPath(next.cover?.backdropPath || next.available_backdrops?.[0]?.filePath || "");
        setCoverSelectedFrame(next.cover?.selectedFrameFile || next.cover?.candidates?.[0]?.file || "");
        setLiveCutoutUrl(next.cover?.cutoutUrl);
        setTallCandidateMap({});

        setActiveTask(next.latest_task ?? null);
        setCopiedPrompt(false);
        setShowBeautyImport(false);
        setBeautyImportText("");

        if (next.assets_base_url && next.assets_token) {
          ensureLiveClipFontsLoaded(next.assets_base_url, next.assets_token, () =>
            setAssetTick((t) => t + 1),
          );
        }
      } catch (error) {
        notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
      } finally {
        setLoading(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    if (!selectedId) return;
    void loadContext(selectedId);
  }, [selectedId, refreshTick, loadContext]);

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    const refresh = async () => {
      const list = await window.workbench.reviewJobs(selectedId);
      if (!cancelled) setJobs(list);
    };
    void refresh();
    const interval = setInterval(refresh, 800);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [selectedId, rerendering, renderingCover]);

  const busy = rerendering || renderingCover || jobs.some((j) => j.candidateId === selectedId && j.state === "running");

  useEffect(() => {
    if (!active || mode !== "video") videoRef.current?.pause();
  }, [active, mode]);

  useEffect(() => {
    const v = videoRef.current;
    if (v) v.playbackRate = speed;
  }, [speed]);

  // ONE unified video source: ALWAYS clean local-cached base when editable layers exist (zero mode toggle!)
  const hasLiveCanvas = Boolean(ctx?.has_editable_layers && ctx.base_video_url && project);
  const playerVideoUrl = hasLiveCanvas ? ctx!.base_video_url : ctx?.video_url;

  // Poll dual-channel Jianying Native Beauty job every 3s while queued/running, auto-refreshing preview on completion!
  useEffect(() => {
    if (!ctx || !beautyJob) return;
    if (beautyJob.status !== "queued" && beautyJob.status !== "running") return;
    const targetId = ctx.candidate_id;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const nextSt = await window.workbench.pollJianyingBeautyStatus(targetId);
        if (cancelled || selectedIdRef.current !== targetId) return;
        setBeautyJob(nextSt);
        if (nextSt.status === "done") {
          const doneKey = `${targetId}:${nextSt.updated_at || nextSt.job_id || "done"}`;
          if (beautyDoneRef.current !== doneKey) {
            beautyDoneRef.current = doneKey;
            notify({ kind: "success", text: nextSt.message || "剪映原生美颜已完成，正在刷新预览！" });
            void loadContext(targetId);
          }
        } else if (nextSt.status === "failed" || nextSt.status === "needs_upgrade") {
          notify({ kind: "error", text: nextSt.message });
        }
      } catch {
        // retry next tick
      }
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [ctx, beautyJob, notify, loadContext]);

  // Keep latest render inputs in ref for butter-smooth 60fps canvas loop (zero FaceMesh WASM lag!)
  const renderStateRef = useRef({
    project,
    ctx,
    selectedBox,
    draftBox,
    pickingBox,
    showSafeZone,
    hoveredMosaicIdx: hoveredMosaic?.idx ?? -1,
  });
  renderStateRef.current = {
    project,
    ctx,
    selectedBox,
    draftBox,
    pickingBox,
    showSafeZone,
    hoveredMosaicIdx: hoveredMosaic?.idx ?? -1,
  };

  const drawCanvasAt = useCallback((tSec: number) => {
    const cv = canvasRef.current;
    const st = renderStateRef.current;
    if (!cv || !st.project || !st.ctx?.has_editable_layers) return;
    const g = cv.getContext("2d");
    if (!g) return;
    renderLiveClipPreviewFrame({
      ctx: g,
      video: videoRef.current,
      project: st.project,
      t: tSec,
      schoolNames: st.ctx.schoolNames || [],
      assetsBaseUrl: st.ctx.assets_base_url,
      assetsToken: st.ctx.assets_token,
      logoUrls: st.ctx.logo_urls,
      onAssetLoaded: () => setAssetTick((x) => x + 1),
      highlightMosaic: st.pickingBox,
      activeMosaicIdx: st.hoveredMosaicIdx,
    });
    const pipCv = pipCanvasRef.current;
    if (pipCv) {
      const pg = pipCv.getContext("2d");
      if (pg) {
        renderTopPreviewOverlays({
          ctx: pg,
          video: videoRef.current,
          project: st.project,
          t: tSec,
          showSafeZone: st.showSafeZone,
          selectedBox: st.selectedBox,
          draftBox: st.draftBox,
        });
      }
    }
  }, []);

  // Redraw immediately whenever project / time / boxes / safe-zone / assets change!
  useEffect(() => {
    if (mode !== "video" || !hasLiveCanvas) return;
    drawCanvasAt(videoRef.current?.currentTime ?? currentTime);
  }, [
    mode,
    hasLiveCanvas,
    project,
    currentTime,
    selectedBox,
    draftBox,
    pickingBox,
    showSafeZone,
    hoveredMosaic,
    assetTick,
    drawCanvasAt,
  ]);

  // Smooth 60fps canvas sync during video playback
  useEffect(() => {
    if (!playing || mode !== "video" || !hasLiveCanvas) return;
    let rafId = 0;
    const tick = () => {
      const v = videoRef.current;
      if (v) drawCanvasAt(v.currentTime);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, mode, hasLiveCanvas, drawCanvasAt]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onTimeUpdate = () => {
      const t = v.currentTime;
      if (skipDeleted && cutSegments.length > 0) {
        const hit = cutSegments.find((seg) => t >= seg.start && t < seg.end - 0.04);
        if (hit) {
          v.currentTime = Math.min(v.duration || hit.end, hit.end + 0.02);
          return;
        }
      }
      setCurrentTime(t);
    };
    const onLoaded = () => {
      v.playbackRate = speed;
      setVideoError("");
      if (Number.isFinite(v.duration) && v.duration > 0) setDuration(v.duration);
      drawCanvasAt(v.currentTime);
    };
    const onSeeked = () => {
      setCurrentTime(v.currentTime);
      drawCanvasAt(v.currentTime);
    };
    const onEnded = () => {
      setPlaying(false);
      if (Number.isFinite(v.duration) && v.duration > 0) {
        setDuration(v.duration);
        setCurrentTime(v.duration);
        drawCanvasAt(v.duration);
      }
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => {
      setPlaying(false);
      drawCanvasAt(v.currentTime);
    };
    v.addEventListener("timeupdate", onTimeUpdate);
    v.addEventListener("loadedmetadata", onLoaded);
    v.addEventListener("loadeddata", onLoaded);
    v.addEventListener("seeked", onSeeked);
    v.addEventListener("ended", onEnded);
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    return () => {
      v.removeEventListener("timeupdate", onTimeUpdate);
      v.removeEventListener("loadedmetadata", onLoaded);
      v.removeEventListener("loadeddata", onLoaded);
      v.removeEventListener("seeked", onSeeked);
      v.removeEventListener("ended", onEnded);
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
    };
  }, [skipDeleted, cutSegments, playerVideoUrl, speed, drawCanvasAt]);

  // Active cue at playhead
  const activeCueIdx = useMemo(() => {
    const cues = project?.cues || [];
    if (!cues.length) return -1;
    const idx = cues.findIndex((c) => currentTime >= c.start && currentTime < c.end);
    return idx >= 0 ? idx : cues.findIndex((c) => currentTime <= c.end);
  }, [project, currentTime]);

  useEffect(() => {
    if (activeCueIdx >= 0) setSelectedCueIdx(activeCueIdx);
  }, [activeCueIdx]);

  useEffect(() => {
    if (!playing || activeCueIdx < 0 || !transcriptBoxRef.current) return;
    const el = transcriptBoxRef.current.querySelector(`[data-cue-idx="${activeCueIdx}"]`) as HTMLElement | null;
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeCueIdx, playing]);

  const seekTo = (sec: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(duration || 9999, sec));
    setCurrentTime(v.currentTime);
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      setVideoError("");
      void v.play().catch((err) => {
        setVideoError(`播放失败：${err instanceof Error ? err.message : "请刷新片单重试"}`);
      });
    } else {
      v.pause();
    }
  };

  // Unified pointer handler: drag text/title/cards directly OR draw selection box for AI!
  const getNormPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const onCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getNormPoint(e);
    if (pickingBox) {
      videoRef.current?.pause();
      drawingOriginRef.current = pt;
      setDraftBox({ mode: "rect", x: pt.x, y: pt.y, w: 0.01, h: 0.01 });
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (hasLiveCanvas && project) {
      // Priority 1: Direct drag-move or 4-edge/4-corner resize on any existing mosaic box!
      const mHit = hitTestMosaicHandle(pt, project.mosaicBoxes, currentTime);
      if (mHit && project.mosaicBoxes?.[mHit.idx]) {
        const b = project.mosaicBoxes[mHit.idx]!;
        videoRef.current?.pause();
        pushUndoSnapshot();
        mosaicDragRef.current = {
          idx: mHit.idx,
          handle: mHit.handle,
          startPt: pt,
          origBox: { x: b.x, y: b.y, w: b.w, h: b.h },
          moved: false,
        };
        setHoveredMosaic(mHit);
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }

      const py = pt.y * 1920;
      const cueIdx = activeCueIdx >= 0 ? activeCueIdx : 0;
      const cue = project.cues[cueIdx];
      if (project.topTitle.visible && py < 430) {
        videoRef.current?.pause();
        pushUndoSnapshot();
        dragTargetRef.current = { kind: "title", cueIdx: -1, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
      if (cue && cue.upper && Math.abs(py - cue.uy) < 130) {
        videoRef.current?.pause();
        pushUndoSnapshot();
        dragTargetRef.current = { kind: "upper", cueIdx, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
      if (cue && cue.caption && Math.abs(py - cue.y) < 130) {
        videoRef.current?.pause();
        pushUndoSnapshot();
        dragTargetRef.current = { kind: "caption", cueIdx, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }

    togglePlay();
  };

  const onCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getNormPoint(e);
    if (drawingOriginRef.current && pickingBox) {
      const origin = drawingOriginRef.current;
      setDraftBox({
        mode: "rect",
        x: Math.min(origin.x, pt.x),
        y: Math.min(origin.y, pt.y),
        w: Math.max(0.02, Math.abs(pt.x - origin.x)),
        h: Math.max(0.02, Math.abs(pt.y - origin.y)),
      });
      return;
    }

    const mDrag = mosaicDragRef.current;
    if (mDrag && project?.mosaicBoxes?.[mDrag.idx]) {
      const dx = pt.x - mDrag.startPt.x;
      const dy = pt.y - mDrag.startPt.y;
      if (Math.abs(dx) > 0.002 || Math.abs(dy) > 0.002) mDrag.moved = true;
      const { x, y, w, h } = mDrag.origBox;
      let nx = x;
      let ny = y;
      let nw = w;
      let nh = h;
      const minW = 0.03;
      const minH = 0.02;
      if (mDrag.handle === "move") {
        nx = Math.max(0, Math.min(1 - w, x + dx));
        ny = Math.max(0, Math.min(1 - h, y + dy));
      } else {
        if (mDrag.handle.includes("w")) {
          const maxLeft = x + w - minW;
          nx = Math.max(0, Math.min(maxLeft, x + dx));
          nw = x + w - nx;
        }
        if (mDrag.handle.includes("e")) {
          nw = Math.max(minW, Math.min(1 - nx, w + dx));
        }
        if (mDrag.handle.includes("n")) {
          const maxTop = y + h - minH;
          ny = Math.max(0, Math.min(maxTop, y + dy));
          nh = y + h - ny;
        }
        if (mDrag.handle.includes("s")) {
          nh = Math.max(minH, Math.min(1 - ny, h + dy));
        }
      }
      setProject((prev) => {
        if (!prev?.mosaicBoxes?.[mDrag.idx]) return prev;
        const next = structuredClone(prev);
        next.mosaicBoxes![mDrag.idx] = {
          ...next.mosaicBoxes![mDrag.idx]!,
          x: Number(nx.toFixed(4)),
          y: Number(ny.toFixed(4)),
          w: Number(nw.toFixed(4)),
          h: Number(nh.toFixed(4)),
        };
        return next;
      });
      return;
    }

    const drag = dragTargetRef.current;
    if (drag && project) {
      drag.moved = true;
      const px = Math.round(pt.x * 1080);
      const py = Math.round(pt.y * 1920);
      setProject((prev) => {
        if (!prev) return prev;
        const next = structuredClone(prev);
        if (drag.kind === "title") {
          const dy = next.topTitle.ySub - next.topTitle.yMain;
          next.topTitle.x = Math.max(120, Math.min(960, px));
          next.topTitle.yMain = Math.max(80, Math.min(400, py));
          next.topTitle.ySub = next.topTitle.yMain + dy;
        } else if (drag.cueIdx >= 0 && next.cues[drag.cueIdx]) {
          if (drag.kind === "upper") {
            next.cues[drag.cueIdx]!.ux = Math.max(120, Math.min(960, px));
            next.cues[drag.cueIdx]!.uy = Math.max(460, Math.min(1650, py));
          } else {
            next.cues[drag.cueIdx]!.x = Math.max(120, Math.min(960, px));
            next.cues[drag.cueIdx]!.y = Math.max(460, Math.min(1820, py));
          }
        }
        return next;
      });
      return;
    }

    // Hover affordance for mosaic boxes
    if (!pickingBox && hasLiveCanvas && project?.mosaicBoxes?.length) {
      const mHit = hitTestMosaicHandle(pt, project.mosaicBoxes, currentTime);
      setHoveredMosaic((prev) => {
        if (!mHit && !prev) return prev;
        if (mHit && prev && mHit.idx === prev.idx && mHit.handle === prev.handle) return prev;
        return mHit;
      });
    } else if (hoveredMosaic) {
      setHoveredMosaic(null);
    }
  };

  const onCanvasPointerUp = () => {
    if (drawingOriginRef.current && pickingBox) {
      drawingOriginRef.current = null;
      if (draftBox && draftBox.w >= 0.03 && draftBox.h >= 0.03) {
        setSelectedBox(draftBox);
        setPickingBox(false);
        setTimeout(() => chatInputRef.current?.focus(), 40);
      }
      setDraftBox(null);
      return;
    }
    if (mosaicDragRef.current) {
      if (!mosaicDragRef.current.moved) {
        setUndoStack((prev) => prev.slice(0, -1));
      }
      mosaicDragRef.current = null;
      return;
    }
    if (dragTargetRef.current && !dragTargetRef.current.moved) {
      // User simply tapped without dragging — drop redundant undo snapshot & toggle play
      setUndoStack((prev) => prev.slice(0, -1));
      togglePlay();
    }
    dragTargetRef.current = null;
  };

  // Drag-select 1..N chars in transcript to delete
  const handleTranscriptMouseUp = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !transcriptBoxRef.current) {
      setPendingWordSel(null);
      return;
    }
    const text = sel.toString().replace(/\s+/g, "").trim();
    if (!text) {
      setPendingWordSel(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!transcriptBoxRef.current.contains(range.commonAncestorContainer)) {
      setPendingWordSel(null);
      return;
    }
    const findSpan = (node: Node): HTMLElement | null => {
      let cur: Node | null = node;
      while (cur && cur !== transcriptBoxRef.current) {
        if (cur instanceof HTMLElement && cur.dataset.cueIdx !== undefined) return cur;
        cur = cur.parentNode;
      }
      return null;
    };
    const startEl = findSpan(range.startContainer);
    const endEl = findSpan(range.endContainer);
    const cues = project?.cues || [];
    if (!startEl || !endEl || cues.length === 0) {
      setPendingWordSel(null);
      return;
    }
    const sIdx = Number(startEl.dataset.cueIdx);
    const eIdx = Number(endEl.dataset.cueIdx);
    const loIdx = Math.min(sIdx, eIdx);
    const hiIdx = Math.max(sIdx, eIdx);
    const startCue = cues[loIdx];
    const endCue = cues[hiIdx];
    if (!startCue || !endCue) return;

    const computeCharTime = (
      cue: ReviewEditableCue,
      spanEl: HTMLElement,
      node: Node,
      offset: number,
      isEnd: boolean,
    ): number => {
      const fullText = spanEl.textContent || cue.caption || cue.raw;
      const totalChars = Math.max(1, fullText.replace(/\n/g, "").length);
      let charPos = isEnd ? totalChars : 0;
      try {
        const pre = document.createRange();
        pre.selectNodeContents(spanEl);
        pre.setEnd(node, offset);
        charPos = Math.max(0, Math.min(totalChars, pre.toString().replace(/\n/g, "").length));
      } catch {
        // fallback
      }
      return cue.start + (cue.end - cue.start) * (charPos / totalChars);
    };

    const rawStart =
      sIdx <= eIdx
        ? computeCharTime(startCue, startEl, range.startContainer, range.startOffset, false)
        : computeCharTime(startCue, endEl, range.endContainer, range.endOffset, false);
    const rawEnd =
      sIdx <= eIdx
        ? computeCharTime(endCue, endEl, range.endContainer, range.endOffset, true)
        : computeCharTime(endCue, startEl, range.startContainer, range.startOffset, true);

    const isMidSentence =
      loIdx === hiIdx && text.length < Math.max(1, (startCue.caption || startCue.raw).length - 1);

    setPendingWordSel({
      text: text.slice(0, 24),
      startSec: Number(Math.max(0, Math.min(rawStart, rawEnd)).toFixed(2)),
      endSec: Number(Math.max(Math.min(rawStart, rawEnd) + 0.12, Math.max(rawStart, rawEnd)).toFixed(2)),
      isMidSentence,
    });
  };

  const confirmDeleteSelectedWords = () => {
    if (!pendingWordSel) return;
    pushUndoSnapshot();
    setCutSegments((prev) => [
      ...prev,
      {
        kind: pendingWordSel.isMidSentence ? "range" : "segment",
        start: pendingWordSel.startSec,
        end: pendingWordSel.endSec,
        text: pendingWordSel.text,
      },
    ]);
    setPendingWordSel(null);
    window.getSelection()?.removeAllRanges();
  };

  const restoreCutSegment = (idx: number) => {
    pushUndoSnapshot();
    setCutSegments((prev) => prev.filter((_, i) => i !== idx));
  };

  const removeMosaicBox = (idx: number) => {
    if (!project?.mosaicBoxes?.length) return;
    pushUndoSnapshot();
    setProject((prev) => {
      if (!prev) return prev;
      const list = [...(prev.mosaicBoxes || [])];
      list.splice(idx, 1);
      return { ...prev, mosaicBoxes: list };
    });
  };

  const removeSidebar = () => {
    if (!project?.sidebar) return;
    pushUndoSnapshot();
    setProject((prev) => {
      if (!prev) return prev;
      const next = structuredClone(prev);
      delete next.sidebar;
      next.cues.forEach((c) => {
        delete c.railActive;
        delete c.railBadges;
      });
      return next;
    });
  };

  const removeTierBoard = () => {
    if (!project?.tierBoard) return;
    pushUndoSnapshot();
    setProject((prev) => {
      if (!prev) return prev;
      const next = structuredClone(prev);
      delete next.tierBoard;
      next.cues.forEach((c) => {
        delete c.tierActive;
      });
      return next;
    });
  };

  const removeCustomLayer = (layerId: string) => {
    if (!project?.customLayers?.length) return;
    pushUndoSnapshot();
    setProject((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        customLayers: (prev.customLayers || []).filter((l) => l.id !== layerId),
      };
    });
  };

  const removeVideoPip = () => {
    if (!project?.videoPip?.enabled) return;
    pushUndoSnapshot();
    setProject((prev) => {
      if (!prev) return prev;
      return { ...prev, videoPip: null };
    });
  };

  const attachReferenceFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (!arr.length) return;
    const remaining = Math.max(0, 2 - pendingRefImages.length);
    if (remaining <= 0) {
      notify({ kind: "info", text: "每轮最多附 2 张参考图" });
      return;
    }
    try {
      const compressed = await Promise.all(arr.slice(0, remaining).map((f) => compressImageFileToDataUrl(f)));
      setPendingRefImages((prev) => [...prev, ...compressed].slice(0, 2));
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : "图片处理失败" });
    }
  };

  const handleToggleRangeCut = () => {
    if (rangeCutStart === null) {
      setRangeCutStart(Number(currentTime.toFixed(2)));
      return;
    }
    const s = Math.min(rangeCutStart, currentTime);
    const e = Math.max(rangeCutStart, currentTime);
    if (e - s < 0.12) {
      notify({ kind: "info", text: "请把进度条移到要删的结尾再点「设终点」" });
      return;
    }
    pushUndoSnapshot();
    setCutSegments((prev) => [
      ...prev,
      {
        kind: "range",
        start: Number(s.toFixed(2)),
        end: Number(e.toFixed(2)),
        text: `删片段 ${formatSec(s)}–${formatSec(e)}`,
      },
    ]);
    setRangeCutStart(null);
    notify({ kind: "success", text: `已标记删除 ${formatSec(s)}–${formatSec(e)}` });
  };

  // Send message (text + optional reference images + optional drawn box) to real DeepSeek conversational AI editor
  const handleSendAiMessage = async (overrideMsg?: string) => {
    const attachedImages = overrideMsg ? [] : pendingRefImages;
    const rawMsg = String(overrideMsg ?? chatInput).trim();
    const msg = rawMsg || (attachedImages.length > 0 ? "请参考这张图的排版和风格来改这条片子" : "");
    if (!msg || !ctx || !project || aiBusy) return;
    setChatInput("");
    if (!overrideMsg) setPendingRefImages([]);
    setAiBusy(true);
    const beforeSnap = captureSnapshot();
    const userMsg: ChatMessageItem = {
      id: `u_${Date.now()}`,
      role: "user",
      content: selectedBox ? `${msg}（已附框选区域）` : msg,
      images: attachedImages.length > 0 ? attachedImages : undefined,
    };
    const priorHistory: ReviewAiChatTurn[] = chatMessages.map((m) => ({
      role: m.role,
      content: m.content,
    }));
    setChatMessages((prev) => [...prev, userMsg]);
    setTimeout(() => {
      if (chatLogRef.current) chatLogRef.current.scrollTop = chatLogRef.current.scrollHeight;
    }, 30);

    try {
      const res = await window.workbench.aiEditReviewClip({
        candidate_id: ctx.candidate_id,
        message: msg,
        history: priorHistory,
        currentTime,
        selectedBox,
        referenceImages: attachedImages.length > 0 ? attachedImages : undefined,
        project,
        cut_segments: cutSegments,
        beauty_params: beautyParams,
      });
      if (selectedIdRef.current !== ctx.candidate_id) return;

      if (res.appliedCount > 0) {
        setUndoStack((prev) => [...prev.slice(-39), beforeSnap]);
        setRedoStack([]);
        setProject(res.project);
        setCutSegments(res.cut_segments);
        if (res.beauty_params !== undefined) setBeautyParams(res.beauty_params);
        setSelectedBox(null);
        // Jump playhead straight to where the AI change appears so the user sees it immediately!
        if (res.firstChangedTime !== undefined && Number.isFinite(res.firstChangedTime)) {
          seekTo(Math.min(Math.max(0, res.firstChangedTime + 0.08), Math.max(0.2, duration - 0.1)));
        }
      }

      setChatMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: "assistant",
          content: res.reply,
          summary: res.appliedCount > 0 ? res.summary : undefined,
          undoSnapshot: res.appliedCount > 0 ? beforeSnap : undefined,
        },
      ]);
    } catch (error) {
      const rawText = error instanceof Error ? error.message : String(error);
      const text = rawText.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "").trim() || "请求暂时失败，请稍后重试。";
      setChatMessages((prev) => [
        ...prev,
        { id: `e_${Date.now()}`, role: "assistant", content: text },
      ]);
    } finally {
      setAiBusy(false);
      setTimeout(() => {
        if (chatLogRef.current) chatLogRef.current.scrollTop = chatLogRef.current.scrollHeight;
      }, 40);
    }
  };

  // Update single cue field cleanly
  const updateCueField = (idx: number, patch: Partial<ReviewEditableCue>) => {
    setProject((prev) => {
      if (!prev || !prev.cues[idx]) return prev;
      const next = structuredClone(prev);
      next.cues[idx] = { ...next.cues[idx]!, ...patch };
      if (patch.motion || patch.upper !== undefined) next.cues[idx]!.cardContinued = false;
      if (patch.motion && ["stagger", "underline", "breathe"].includes(patch.motion)) {
        next.cues[idx]!.layout = "lower_card";
        next.cues[idx]!.delay = 0;
        next.cues[idx]!.zoom = 1;
      }
      return next;
    });
  };

  // Dual-Channel Jianying Native Beauty helpers (local MCP / cloud 192.168.12.2 queue)
  const activeBeauty: TeacherBeautyParams = beautyParams || beautyProfile?.params || DEFAULT_BEAUTY_PARAMS;

  const setBeautyValue = (key: BeautySliderKey, val: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(val)));
    setBeautyParams((prev) => {
      const base = prev ? { ...prev } : { ...activeBeauty };
      base[key] = clamped;
      return base;
    });
  };

  const applyBeautyPreset = (presetKey: keyof typeof BEAUTY_PRESETS) => {
    pushUndoSnapshot();
    setBeautyParams({ ...BEAUTY_PRESETS[presetKey].params });
  };

  const handleApplyJianyingBeauty = async () => {
    if (!ctx || !project || beautySubmitting) return;
    setBeautySubmitting(true);
    try {
      const st = await window.workbench.applyJianyingBeauty({
        candidate_id: ctx.candidate_id,
        video_path: ctx.video_path,
        teacher_name: ctx.teacher_name,
        beauty_params: activeBeauty,
        project,
        cut_segments: cutSegments,
      });
      setBeautyJob(st);
      notify({
        kind: st.ok ? "info" : "error",
        text: st.message,
      });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBeautySubmitting(false);
    }
  };

  const handleToggleBeautyWorker = async () => {
    const nextEnabled = !(beautyWorker?.enabled ?? false);
    try {
      const st = await window.workbench.setBeautyWorkerEnabled(nextEnabled);
      setBeautyWorker(st);
      notify({
        kind: "success",
        text: nextEnabled
          ? "已开启云端美颜接单模式，每 15 秒自动用本机剪映处理同事派单"
          : "已关闭云端美颜接单模式",
      });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    }
  };

  const saveBeautyAsTeacherDefault = async () => {
    const teacherName = ctx?.teacher_name || "老师";
    const profile: TeacherBeautyProfile = {
      teacher_id: beautyProfile?.teacher_id || teacherName.replace(/\s+/g, "_").toLowerCase(),
      teacher_name: teacherName,
      profile_name: beautyProfile?.profile_name || `${teacherName}_默认美颜`,
      updated_at: new Date().toISOString(),
      params: { ...activeBeauty },
      tweak_steps: beautyProfile?.tweak_steps ?? {
        whiten_more: 8,
        whiten_less: -8,
        smooth_more: 6,
        smooth_less: -6,
        slim_face_more: 8,
        slim_face_less: -8,
      },
    };
    const saved = await window.workbench.saveTeacherBeautyProfile(profile);
    setBeautyProfile(saved);
    notify({ kind: "success", text: `已存为「${teacherName}」默认美颜` });
  };

  const importBeautyFromText = async () => {
    const { params, matchedCount } = parseBeautyParamsFromText(beautyImportText, activeBeauty);
    if (matchedCount === 0) {
      notify({ kind: "error", text: "未识别到数值，请按「磨皮20 美白15」粘贴" });
      return;
    }
    pushUndoSnapshot();
    setBeautyParams(params);
    setBeautyImportText("");
    setShowBeautyImport(false);
    notify({ kind: "success", text: `已导入 ${matchedCount} 项美颜数值` });
  };

  // Save & Re-render Clip (persists text, sidebar, cards, mosaics, beauty, cuts cleanly!)
  const handleSaveClip = async () => {
    if (!ctx || !project) return;
    setRerendering(true);
    try {
      const res = await window.workbench.rerenderReviewClip({
        candidate_id: ctx.candidate_id,
        video_path: ctx.video_path,
        project: { ...project, beautyParams },
        cut_segments: cutSegments,
        visual_annotations: [],
        beauty_params: beautyParams,
      });
      notify({ kind: "success", text: res.message });

      const cleanPatch = buildPatch();
      if (cleanPatch) {
        await window.workbench.saveReviewDraft({
          ...cleanPatch,
          cut_segments: [],
          visual_annotations: [],
          text_edits: [],
          saved_project: null,
          saved_beauty_params: null,
          saved_chat: chatMessages.slice(-12).map((m) => ({ role: m.role, content: m.content })),
        });
      }
      if (selectedIdRef.current !== ctx.candidate_id) return;
      const updated = await window.workbench.getReviewContext(ctx.candidate_id);
      if (selectedIdRef.current !== ctx.candidate_id) return;
      setCtx(updated);
      setPlaying(false);
      setCurrentTime(0);
      setOrigProject(updated.editable_project ?? null);
      setProject(updated.editable_project ?? null);
      setCutSegments([]);
      setUndoStack([]);
      setRedoStack([]);
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setRerendering(false);
    }
  };

  // Fast live cutout swap (~0.7s on Mac Apple Vision) when switching expression frame or portrait!
  const refreshLiveCutoutPreview = useCallback(
    async (opts: { frameFile?: string; portraitId?: string; beauty?: number }) => {
      if (!ctx) return;
      const targetId = ctx.candidate_id;
      setCutoutLoading(true);
      try {
        const res = await window.workbench.previewCoverCutout({
          candidate_id: targetId,
          video_path: ctx.video_path,
          selectedFrameFile: opts.frameFile,
          portraitId: opts.portraitId,
          beautyStrength: opts.beauty ?? coverBeauty,
        });
        if (selectedIdRef.current === targetId && res.cutoutUrl) {
          setLiveCutoutUrl(res.cutoutUrl);
        }
      } catch (error) {
        if (selectedIdRef.current === targetId) {
          const msg = error instanceof Error ? error.message : String(error);
          notify({
            kind: "error",
            text: `切换表情抠图失败：${msg.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "")}`,
          });
        }
      } finally {
        if (selectedIdRef.current === targetId) setCutoutLoading(false);
      }
    },
    [ctx, coverBeauty, notify],
  );

  // Save & Re-render HD Dual Covers
  const handleSaveCovers = async () => {
    if (!ctx) return;
    setRenderingCover(true);
    try {
      const res = await window.workbench.rerenderReviewCovers({
        candidate_id: ctx.candidate_id,
        video_path: ctx.video_path,
        mainHeadline: coverMain.trim() || ctx.top_title.main,
        subHeadline: coverSub.trim(),
        beautyStrength: coverBeauty,
        maskOpacity: coverMaskOpacity,
        backdropPath: coverBackdropPath,
        selectedFrameFile: coverSelectedFrame,
        ...portrait,
      });
      if (selectedIdRef.current !== ctx.candidate_id) return;
      setCtx((prev) =>
        prev?.cover
          ? {
              ...prev,
              cover: {
                ...prev.cover,
                ...portrait,
                portraitId: res.portraitId,
                canStore: res.canStore,
                portraitWarning: res.portraitWarning,
                mainHeadline: coverMain,
                subHeadline: coverSub,
                maskOpacity: coverMaskOpacity,
                beautyStrength: coverBeauty,
                backdropPath: coverBackdropPath,
                selectedFrameFile: coverSelectedFrame,
                portraitUrl: res.portraitUrl,
                landscapeUrl: res.landscapeUrl,
              },
            }
          : prev,
      );
      setPortrait((prev) => ({ ...prev, portraitId: res.portraitId }));
      notify({ kind: "success", text: res.message });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setRenderingCover(false);
    }
  };

  const restoreCoverSettings = () => {
    if (!ctx?.cover) return;
    const { personScale, personOffset, mainSizeDelta, subSizeDelta, portraitId } = ctx.cover;
    setPortrait({ personScale, personOffset, mainSizeDelta, subSizeDelta, portraitId });
    setCoverMain(ctx.cover.mainHeadline);
    setCoverSub(ctx.cover.subHeadline);
    setCoverBeauty(ctx.cover.beautyStrength);
    setCoverMaskOpacity(ctx.cover.maskOpacity);
    setCoverBackdropPath(ctx.cover.backdropPath);
    setCoverSelectedFrame(ctx.cover.selectedFrameFile);
    setLiveCutoutUrl(ctx.cover.cutoutUrl);
  };

  // Secondary: Build patch & Send to Jianying
  const buildPatch = useCallback((): JianyingReviewPatchV1 | null => {
    if (!ctx || !project) return null;
    const textEdits: TextEditItem[] = [];
    if (origProject) {
      if (project.topTitle.main !== origProject.topTitle.main) {
        textEdits.push({ scope: "title", field: "main", old_text: origProject.topTitle.main, new_text: project.topTitle.main });
      }
      if (project.topTitle.sub !== origProject.topTitle.sub) {
        textEdits.push({ scope: "title", field: "sub1", old_text: origProject.topTitle.sub, new_text: project.topTitle.sub });
      }
      project.cues.forEach((c, idx) => {
        const orig = origProject.cues[idx];
        if (!orig) return;
        if (c.caption !== orig.caption || c.highlight !== orig.highlight) {
          textEdits.push({
            scope: "caption",
            index: idx,
            start: c.start,
            end: c.end,
            old_text: orig.caption,
            new_text: c.caption,
            old_highlight: orig.highlight || "",
            new_highlight: c.highlight || "",
          });
        }
      });
    }
    const beautyAdj: BeautyAdjustmentItem[] = beautyParams
      ? BEAUTY_SLIDERS.map(({ key, label }) => ({
          param: key,
          label,
          old_value: beautyProfile?.params[key] ?? 0,
          new_value: beautyParams[key] ?? 0,
          source: "manual",
        }))
      : [];
    return {
      schema: "jianying-review-patch/v1",
      exported_at: new Date().toISOString(),
      candidate_id: ctx.candidate_id,
      jianying_target: ctx.jianying_target,
      text_edits: textEdits,
      cut_segments: cutSegments,
      beauty_adjustments: beautyAdj,
      visual_annotations: [],
      saved_project: project,
      saved_beauty_params: beautyParams,
      saved_chat: chatMessages.slice(-16).map((m) => ({ role: m.role, content: m.content })),
    };
  }, [ctx, project, origProject, cutSegments, beautyParams, beautyProfile, chatMessages]);

  // Auto-persist unsaved Review Studio edits (chest tier board, custom layers, mosaics, beauty, chat) every 600ms
  // so quitting, restarting, or reinstalling NEVER loses work!
  useEffect(() => {
    if (!ctx || !project || loading || rerendering) return;
    const timer = window.setTimeout(() => {
      const patch = buildPatch();
      if (patch) {
        void window.workbench.saveReviewDraft(patch).catch(() => undefined);
      }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [ctx, project, cutSegments, beautyParams, chatMessages, loading, rerendering, buildPatch]);

  const handleSendToJianying = async () => {
    const patch = buildPatch();
    if (!patch) return;
    setSubmitting(true);
    try {
      const res = await window.workbench.submitReviewToJianying({
        patch,
        request_id: `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        export_after_edit: false,
      });
      if (res.task_id) {
        setActiveTask({
          task_id: res.task_id,
          status: res.status === "queued" ? "pending" : res.status === "cancelled" ? "cancelled" : res.status,
          mode: res.mode,
          stage_label: res.stage_label,
          draft_name: res.draft_name,
          draft_path: res.draft_path,
          prompt_text: res.prompt_text,
          summary: res.message,
          updated_at: new Date().toISOString(),
        });
      }
      notify({ kind: res.ok ? "success" : "error", text: res.message || "已发到剪映草稿" });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSubmitting(false);
    }
  };

  const isCueDeleted = (cue: ReviewEditableCue): boolean =>
    cutSegments.some((s) => Math.min(cue.end, s.end) - Math.max(cue.start, s.start) > 0.1);

  // Exact live cover backdrop URL & typography scaling matching buildRouteACoverHtml 1:1
  const selectedBackdropPreviewUrl = useMemo(() => {
    const hit = ctx?.available_backdrops?.find((b) => b.filePath === coverBackdropPath);
    return hit?.previewUrl || ctx?.available_backdrops?.[0]?.previewUrl;
  }, [ctx, coverBackdropPath]);

  const coverLiveGeometry = useMemo(() => {
    const mainLen = Math.max(1, Array.from(coverMain || "封面标题").length);
    const subLen = Math.max(1, Array.from(coverSub || "").length);
    const scale = coverRatio === "portrait" ? 0.30 : 0.27;
    const baseMain =
      coverRatio === "portrait"
        ? Math.min(188, Math.floor(912 / Math.max(4.6, mainLen)))
        : Math.min(156, Math.floor(694 / Math.max(4.8, mainLen)));
    const baseSub =
      coverRatio === "portrait"
        ? Math.min(144, Math.floor(896 / Math.max(4.8, subLen)))
        : Math.min(132, Math.floor(664 / Math.max(4.8, subLen)));
    const mainPx = Math.max(18, Math.round((baseMain + (portrait.mainSizeDelta ?? 0)) * scale));
    const subPx = Math.max(14, Math.round((baseSub + (portrait.subSizeDelta ?? 0)) * scale));
    const offsetPx = Math.round((portrait.personOffset ?? 0) * scale);
    const pScale = portrait.personScale ?? 1;
    const coverBeautyFilter = `brightness(${(1 + coverBeauty * 0.09).toFixed(3)}) saturate(${(1 + coverBeauty * 0.04).toFixed(3)})`;
    return { mainPx, subPx, offsetPx, pScale, coverBeautyFilter };
  }, [coverRatio, coverMain, coverSub, portrait, coverBeauty]);

  const currentCue = project?.cues[selectedCueIdx] || project?.cues[0] || null;

  return (
    <div className="rev-studio">
      {/* Clean Minimal Top Bar: Clip Dropdown | 改视频 / 改封面 | Undo / Redo / Refresh */}
      <header className="rev-topbar">
        <div className="rev-topbar-left">
          <h2 style={{ margin: 0, fontSize: "1.1em" }}>审阅</h2>
          <select
            className="rev-clip-select"
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            disabled={busy || loading || clips.length === 0}
          >
            {clips.length === 0 ? (
              <option value="">暂无可审阅成片</option>
            ) : (
              clips.map((c) => (
                <option key={c.candidateId} value={c.candidateId}>
                  {c.teacher} · {c.title}
                </option>
              ))
            )}
          </select>
        </div>

        {/* THE ONLY 2 TABS */}
        <div className="rev-mode-switch" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "video"}
            className={mode === "video" ? "active" : ""}
            onClick={() => setMode("video")}
          >
            改视频
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "cover"}
            className={mode === "cover" ? "active" : ""}
            onClick={() => setMode("cover")}
          >
            改封面
          </button>
        </div>

        <div className="rev-topbar-right">
          <button
            type="button"
            className="button small ghost"
            disabled={undoStack.length === 0}
            onClick={handleUndo}
            title="撤回 (⌘Z)"
          >
            ↶ 撤回{undoStack.length > 0 ? ` (${undoStack.length})` : ""}
          </button>
          <button
            type="button"
            className="button small ghost"
            disabled={redoStack.length === 0}
            onClick={handleRedo}
            title="重做 (⌘⇧Z)"
          >
            ↷ 重做
          </button>
          <button type="button" className="button small secondary" disabled={busy} onClick={() => void loadClips(true)}>
            刷新
          </button>
        </div>
      </header>

      {/* Share Drive Disconnected / VPN Hijack Non-Blocking Banner */}
      {shareWarn && (
        <div
          role="alert"
          className="pub-banner warn"
          style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}
        >
          <span>{shareWarn}</span>
          <button
            type="button"
            className="button small primary"
            disabled={reconnectingShare}
            onClick={async () => {
              setReconnectingShare(true);
              try {
                const st = await window.workbench.reconnectShareStorage();
                if (st.connected) {
                  setShareWarn("");
                  notify({ kind: "success", text: st.message || "共享盘已重连" });
                  await loadClips(true);
                } else {
                  setShareWarn(st.message || "共享盘仍未连通");
                  notify({ kind: "error", text: st.message || "共享盘重连失败" });
                }
              } finally {
                setReconnectingShare(false);
              }
            }}
          >
            {reconnectingShare ? "重连中…" : "重新连接"}
          </button>
        </div>
      )}

      {/* Active Save Job Banner (only shown when running / just finished) */}
      <div className="rev-job-log">
        {jobs
          .filter((j) => j.candidateId === selectedId)
          .map((job) => (
            <div
              key={job.kind}
              role="status"
              className={`pub-banner ${job.state === "failed" ? "error" : job.state === "done" ? "ok" : "warn"}`}
            >
              <strong>
                {job.kind === "clip" ? "成片" : "双封面"} ·{" "}
                {job.state === "running" ? "保存中" : job.state === "failed" ? "失败" : "已完成"}
              </strong>
              {" · "}
              {job.elapsedSec.toFixed(1)} 秒
              {job.message ? ` · ${job.message}` : ""}
            </div>
          ))}
      </div>

      {!ctx ? (
        <div className="rev-empty-card">
          <p>{loading ? "正在加载成片…" : "暂无可审阅成片，请先在「文字选稿」生成成片。"}</p>
        </div>
      ) : mode === "video" ? (
        /* ==================== MODE 1: 改视频 ==================== */
        <div className="rev-body">
          {/* LEFT: ONE Unified Real Preview Stage + Playback + Compact Transcript */}
          <div className="rev-left">
            <div className="rev-player-shell">
              <div className="rev-video-stage">
                <video
                  key={playerVideoUrl}
                  ref={videoRef}
                  src={playerVideoUrl}
                  preload="auto"
                  playsInline
                  className="rev-video-el"
                  onClick={togglePlay}
                  onError={() => {
                    setVideoError("视频加载失败，请确认共享盘连通后点「刷新」。");
                  }}
                />
                {hasLiveCanvas && (
                  <canvas
                    ref={canvasRef}
                    width={540}
                    height={960}
                    className="rev-canvas-overlay"
                    style={{
                      cursor: pickingBox
                        ? "crosshair"
                        : hoveredMosaic
                          ? cursorForMosaicHandle(hoveredMosaic.handle)
                          : "grab",
                    }}
                    onPointerDown={onCanvasPointerDown}
                    onPointerMove={onCanvasPointerMove}
                    onPointerUp={onCanvasPointerUp}
                    onPointerLeave={() => {
                      if (!mosaicDragRef.current) setHoveredMosaic(null);
                    }}
                  />
                )}
                {hasLiveCanvas && project?.customLayers && project.customLayers.length > 0 && (
                  <CustomLayersOverlay
                    layers={project.customLayers}
                    fontFamily={project.fontFamily || "puhuiti"}
                    assetsBaseUrl={ctx.assets_base_url}
                    assetsToken={ctx.assets_token}
                    schoolNames={ctx.schoolNames || []}
                    currentTime={currentTime}
                    activeCue={activeCueIdx >= 0 ? project.cues[activeCueIdx] ?? null : null}
                  />
                )}
                {hasLiveCanvas && (
                  <canvas
                    ref={pipCanvasRef}
                    width={540}
                    height={960}
                    className="rev-pip-overlay"
                  />
                )}
                {pickingBox && (
                  <div className="rev-pick-hint">在画面上拖拽框出区域</div>
                )}
              </div>
              {videoError && <div className="pub-banner error">{videoError}</div>}
            </div>

            {/* Clean Playback + Compact 2-3 Line Transcript */}
            <div className="rev-timeline-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button type="button" className="button small primary" onClick={togglePlay}>
                  {playing ? "暂停" : "播放"}
                </button>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0.01, duration)}
                  step={0.05}
                  value={Math.min(currentTime, Math.max(0.01, duration))}
                  onChange={(e) => seekTo(Number(e.target.value))}
                  style={{ flex: 1, minWidth: 0 }}
                />
                <span style={{ fontSize: 12, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                  {formatSec(currentTime)} / {formatSec(duration)}
                </span>
                <select
                  value={speed}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                  style={{ fontSize: 12, padding: "2px 6px", borderRadius: 6 }}
                >
                  <option value={1}>1.0x</option>
                  <option value={1.25}>1.25x</option>
                  <option value={1.5}>1.5x</option>
                </select>
              </div>
              {rangeCutStart !== null && (
                <small style={{ color: "#DC2626", fontSize: 12 }}>
                  已定起点 {formatSec(rangeCutStart)}，把进度条移到这段声音结尾后点「设终点」即可删掉
                </small>
              )}

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                <small style={{ opacity: 0.72 }}>点文字跳转，拖选删字</small>
                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className={`button small ${showSafeZone ? "primary" : "ghost"}`}
                    onClick={() => setShowSafeZone((v) => !v)}
                    title="显示抖音 / 视频号安全区参考线（仅预览参考，不会导出进成片）"
                  >
                    安全框
                  </button>
                  <button
                    type="button"
                    className={`button small ${rangeCutStart !== null ? "primary" : "ghost"}`}
                    style={rangeCutStart !== null ? { background: "#DC2626", borderColor: "#DC2626" } : undefined}
                    onClick={handleToggleRangeCut}
                    title="删掉没进字幕的杂音或家长应答声：先点设起点，移到结尾再点设终点"
                  >
                    {rangeCutStart !== null ? "设终点" : "剪片段"}
                  </button>
                  {rangeCutStart !== null && (
                    <button
                      type="button"
                      className="button small ghost"
                      onClick={() => setRangeCutStart(null)}
                    >
                      取消
                    </button>
                  )}
                  {pendingWordSel && (
                    <button
                      type="button"
                      className="button small primary"
                      style={{ background: "#DC2626", borderColor: "#DC2626" }}
                      onClick={confirmDeleteSelectedWords}
                    >
                      删掉「{pendingWordSel.text.slice(0, 8)}」
                    </button>
                  )}
                  {cutSegments.length > 0 && (
                    <button
                      type="button"
                      className={`button small ${skipDeleted ? "primary" : "ghost"}`}
                      onClick={() => setSkipDeleted((v) => !v)}
                    >
                      {skipDeleted ? "跳过已删" : "播全部"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="button small ghost"
                    onClick={() => setTranscriptExpanded((v) => !v)}
                  >
                    {transcriptExpanded ? "收起" : "展开"}
                  </button>
                </div>
              </div>

              <div
                ref={transcriptBoxRef}
                onMouseUp={handleTranscriptMouseUp}
                style={{
                  maxHeight: transcriptExpanded ? 240 : 88,
                  overflowY: "auto",
                  padding: "8px 10px",
                  borderRadius: 10,
                  background: "rgba(15, 23, 42, 0.04)",
                  border: "1px solid rgba(148, 163, 184, 0.22)",
                  lineHeight: 1.72,
                  fontSize: "0.9em",
                  userSelect: "text",
                  cursor: "text",
                }}
              >
                {(project?.cues || []).map((cue, idx) => {
                  const isActive = idx === activeCueIdx;
                  const deleted = isCueDeleted(cue);
                  return (
                    <span
                      key={cue.id}
                      data-cue-idx={idx}
                      onClick={() => {
                        const sel = window.getSelection();
                        if (!sel || sel.isCollapsed) {
                          setSelectedCueIdx(idx);
                          seekTo(cue.start + 0.02);
                        }
                      }}
                      style={{
                        display: "inline",
                        whiteSpace: "pre-wrap",
                        padding: "1px 3px",
                        marginRight: 4,
                        borderRadius: 4,
                        background: isActive ? "rgba(37, 99, 235, 0.18)" : "transparent",
                        color: deleted ? "rgba(148, 163, 184, 0.85)" : isActive ? "#1D4ED8" : "inherit",
                        fontWeight: isActive ? 700 : 400,
                        textDecoration: deleted ? "line-through" : "none",
                      }}
                    >
                      {cue.caption || cue.raw}
                    </span>
                  );
                })}
              </div>

              {cutSegments.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                  <small style={{ opacity: 0.72 }}>待删：</small>
                  {cutSegments.map((seg, idx) => (
                    <span key={`${seg.start}-${seg.end}-${idx}`} className="pub-pill warn" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <span>{seg.text ? `「${seg.text.slice(0, 10)}」` : `${formatSec(seg.start)}–${formatSec(seg.end)}`}</span>
                      <button
                        type="button"
                        onClick={() => restoreCutSegment(idx)}
                        style={{ border: "none", background: "transparent", cursor: "pointer", color: "#1D4ED8", fontWeight: 700, padding: 0, fontSize: 12 }}
                      >
                        恢复
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* RIGHT: Clean Conversational AI Editor + Box Picker + Compact Quick Tweaks */}
          <div className="rev-right">
            {/* Active Independent Layer Chips (remove any single mosaic/sidebar/tierBoard/customLayer/videoPip without undoing other edits!) */}
            {(Boolean(project?.mosaicBoxes?.length) ||
              Boolean(project?.sidebar) ||
              Boolean(project?.tierBoard) ||
              Boolean(project?.customLayers?.length) ||
              Boolean(project?.videoPip?.enabled)) && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                <small style={{ opacity: 0.72 }}>画面图层：</small>
                {project?.videoPip?.enabled && (
                  <span className="pub-pill" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span>全屏画中画</span>
                    <button
                      type="button"
                      onClick={removeVideoPip}
                      style={{ border: "none", background: "transparent", cursor: "pointer", color: "inherit", fontWeight: 700, padding: 0 }}
                      title="仅关闭全屏底幕与老师小窗，恢复原画"
                    >
                      ×
                    </button>
                  </span>
                )}
                {project?.sidebar && (
                  <span className="pub-pill" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span>左侧榜单 ({project.sidebar.items.length})</span>
                    <button
                      type="button"
                      onClick={removeSidebar}
                      style={{ border: "none", background: "transparent", cursor: "pointer", color: "inherit", fontWeight: 700, padding: 0 }}
                      title="仅移除左侧榜单，不影响其他修改"
                    >
                      ×
                    </button>
                  </span>
                )}
                {project?.tierBoard && (
                  <span className="pub-pill" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span>胸前分级榜 ({project.tierBoard.rows.length} 级)</span>
                    <button
                      type="button"
                      onClick={removeTierBoard}
                      style={{ border: "none", background: "transparent", cursor: "pointer", color: "inherit", fontWeight: 700, padding: 0 }}
                      title="仅移除胸前分级榜，不影响其他修改"
                    >
                      ×
                    </button>
                  </span>
                )}
                {(project?.customLayers || []).map((layer) => (
                  <span key={layer.id} className="pub-pill" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span>{layer.label}</span>
                    <button
                      type="button"
                      onClick={() => removeCustomLayer(layer.id)}
                      style={{ border: "none", background: "transparent", cursor: "pointer", color: "inherit", fontWeight: 700, padding: 0 }}
                      title="仅移除这层自定义画面，不影响其他修改"
                    >
                      ×
                    </button>
                  </span>
                ))}
                {(project?.mosaicBoxes || []).map((m, i) => (
                  <span key={m.id || i} className="pub-pill ok" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span>
                      {m.label || (m.mode === "blur" ? "区域模糊" : m.strength === "fine" ? "全篇细码" : m.strength === "coarse" ? "全篇粗码" : "全篇打码")}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeMosaicBox(i)}
                      style={{ border: "none", background: "transparent", cursor: "pointer", color: "inherit", fontWeight: 700, padding: 0 }}
                      title="仅删掉这块打码（也可直接在左边画面拖边缘微调）"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}

            {/* Conversational AI Editor */}
            <div className="rev-chat-panel">
              <div ref={chatLogRef} className="rev-chat-log">
                {chatMessages.length === 0 ? (
                  <div className="rev-chat-welcome">
                    <p style={{ margin: "0 0 10px" }}>直接说你想怎么改这条片子；可点「框选画面」圈位置，也可直接粘贴截图（⌘V）或点「参考图」给 AI 照着做。</p>
                    <div className="rev-chat-chips">
                      <button
                        type="button"
                        onClick={() =>
                          void handleSendAiMessage(
                            "把左侧榜单撤掉，用流光深色全屏背景铺大四级法学梯度榜，把老师放到右下角真人小窗露脸，讲到哪一级哪一级高亮",
                          )
                        }
                      >
                        流光黑幕＋老师小窗
                      </button>
                      <button type="button" onClick={() => void handleSendAiMessage("把右侧直播间贴片全篇打细一点的码")}>
                        右侧贴片全篇打细码
                      </button>
                      <button type="button" onClick={() => void handleSendAiMessage("在画面右上角加一个红色的「选校避坑」圆形印章")}>
                        右上角加避坑印章
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleSendAiMessage(
                            "把左侧榜单撤掉，在人物胸前字幕上方做一个按梯队分行的分级榜单，讲到哪一级哪一级高亮",
                          )
                        }
                      >
                        胸前多行分级榜
                      </button>
                    </div>
                  </div>
                ) : (
                  (() => {
                    const lastUndoIdx = (() => {
                      for (let i = chatMessages.length - 1; i >= 0; i -= 1) {
                        if (chatMessages[i]?.undoSnapshot) return i;
                      }
                      return -1;
                    })();
                    return chatMessages.map((msg, mIdx) => {
                      const canUndoThis = Boolean(msg.undoSnapshot) && mIdx === lastUndoIdx;
                      return (
                        <div key={msg.id} className={`rev-chat-bubble ${msg.role}`}>
                          {msg.images && msg.images.length > 0 && (
                            <div className="rev-chat-imgs">
                              {msg.images.map((im, ii) => (
                                <img key={ii} src={im.dataUrl} alt={im.name || "参考图"} />
                              ))}
                            </div>
                          )}
                          <div>{msg.content}</div>
                          {(msg.summary || canUndoThis) && (
                            <div className="rev-chat-meta">
                              {msg.summary && <span>{msg.summary}</span>}
                              {canUndoThis && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRedoStack((r) => [...r.slice(-39), captureSnapshot()]);
                                    applySnapshot(msg.undoSnapshot!);
                                    setChatMessages((prev) =>
                                      prev.map((item, idx) =>
                                        idx === mIdx ? { ...item, undoSnapshot: undefined } : item,
                                      ),
                                    );
                                    notify({ kind: "info", text: "已撤回上一轮修改" });
                                  }}
                                >
                                  撤回这轮
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    });
                  })()
                )}
                {aiBusy && (
                  <div className="rev-chat-bubble assistant" style={{ opacity: 0.72 }}>
                    正在理解并调整画面…
                  </div>
                )}
              </div>

              {/* Attached Drawn Box Chip */}
              {selectedBox && (
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="pub-pill error" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span>已选画面区域</span>
                    <button
                      type="button"
                      onClick={() => setSelectedBox(null)}
                      style={{ border: "none", background: "transparent", cursor: "pointer", color: "inherit", fontWeight: 700, padding: 0 }}
                    >
                      ×
                    </button>
                  </span>
                  <small style={{ opacity: 0.72 }}>直接说对这块做什么，例如「全篇打细码」</small>
                </div>
              )}

              {/* Pending Reference Images Strip */}
              {pendingRefImages.length > 0 && (
                <div className="rev-ref-strip">
                  {pendingRefImages.map((im, idx) => (
                    <div key={idx} className="rev-ref-thumb">
                      <img src={im.dataUrl} alt={im.name || "参考图"} />
                      <button
                        type="button"
                        onClick={() => setPendingRefImages((prev) => prev.filter((_, i) => i !== idx))}
                        title="移除这张参考图"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                  <small style={{ opacity: 0.72 }}>AI 会照着参考图来排版或做特效</small>
                </div>
              )}

              {/* Chat Input Bar + Box Picker + Reference Image Picker Right Next to It! */}
              <div className="rev-chat-input-row">
                <input
                  ref={refImgInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) => {
                    if (e.target.files?.length) void attachReferenceFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  className={`button small ${pickingBox ? "primary" : "secondary"}`}
                  disabled={!hasLiveCanvas || aiBusy}
                  onClick={() => setPickingBox((v) => !v)}
                  title="点一下，在左边视频上拖出要改的区域"
                >
                  {pickingBox ? "取消框选" : "框选画面"}
                </button>
                <button
                  type="button"
                  className="button small secondary"
                  disabled={aiBusy || pendingRefImages.length >= 2}
                  onClick={() => refImgInputRef.current?.click()}
                  title="选一张参考截图给 AI 照着做，也可以直接在输入框按 ⌘V / Ctrl+V 粘贴截图"
                >
                  参考图
                </button>
                <input
                  ref={chatInputRef}
                  value={chatInput}
                  disabled={aiBusy}
                  onChange={(e) => setChatInput(e.target.value)}
                  onPaste={(e) => {
                    const items = e.clipboardData?.items;
                    if (!items) return;
                    const files: File[] = [];
                    for (let i = 0; i < items.length; i += 1) {
                      const it = items[i];
                      if (it && it.type.startsWith("image/")) {
                        const f = it.getAsFile();
                        if (f) files.push(f);
                      }
                    }
                    if (files.length > 0) {
                      e.preventDefault();
                      void attachReferenceFiles(files);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendAiMessage();
                    }
                  }}
                  placeholder={
                    selectedBox
                      ? "对这块做什么？比如：把老师小窗放这里"
                      : pendingRefImages.length > 0
                        ? "说说想照参考图怎么改，直接回车也可以…"
                        : "说说怎么改，也可 ⌘V 贴参考图…"
                  }
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="button small primary"
                  disabled={aiBusy || (!chatInput.trim() && pendingRefImages.length === 0)}
                  onClick={() => void handleSendAiMessage()}
                >
                  发送
                </button>
              </div>
            </div>

            {/* Compact 3-Pill Precision Drawer */}
            <div className="rev-drawer-bar">
              {(
                [
                  ["cue", "改文字"],
                  ["title", "改标题"],
                  ["beauty", "调美颜"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className={`rev-drawer-pill ${drawer === k ? "active" : ""}`}
                  onClick={() => setDrawer((prev) => (prev === k ? "none" : k))}
                >
                  {label}
                </button>
              ))}
            </div>

            {drawer === "cue" && project && currentCue && (
              <div className="rev-card-block">
                <div className="rev-cap-head">
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      type="button"
                      className="button small ghost"
                      disabled={selectedCueIdx <= 0}
                      onClick={() => {
                        const ni = Math.max(0, selectedCueIdx - 1);
                        setSelectedCueIdx(ni);
                        seekTo(project.cues[ni]!.start + 0.02);
                      }}
                    >
                      ‹
                    </button>
                    <strong style={{ fontSize: 13 }}>
                      第 {selectedCueIdx + 1} / {project.cues.length} 句
                    </strong>
                    <button
                      type="button"
                      className="button small ghost"
                      disabled={selectedCueIdx >= project.cues.length - 1}
                      onClick={() => {
                        const ni = Math.min(project.cues.length - 1, selectedCueIdx + 1);
                        setSelectedCueIdx(ni);
                        seekTo(project.cues[ni]!.start + 0.02);
                      }}
                    >
                      ›
                    </button>
                  </div>
                  <small style={{ opacity: 0.65 }}>{formatSec(currentCue.start)}–{formatSec(currentCue.end)}</small>
                </div>
                <textarea
                  rows={2}
                  value={currentCue.caption}
                  onFocus={pushUndoSnapshot}
                  onChange={(e) => updateCueField(selectedCueIdx, { caption: e.target.value })}
                  placeholder="字幕（回车可换行）"
                />
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    value={currentCue.highlight}
                    onFocus={pushUndoSnapshot}
                    onChange={(e) => updateCueField(selectedCueIdx, { highlight: e.target.value })}
                    placeholder="标黄重点词"
                    style={{ flex: 1 }}
                  />
                  <input
                    type="number"
                    min={36}
                    max={96}
                    value={currentCue.size}
                    onFocus={pushUndoSnapshot}
                    onChange={(e) => updateCueField(selectedCueIdx, { size: Number(e.target.value) || 62 })}
                    style={{ width: 64 }}
                    title="字号"
                  />
                  <select
                    value={["still", "fade", "stagger", "underline", "breathe"].includes(currentCue.motion) ? currentCue.motion : "fade"}
                    onChange={(e) => {
                      pushUndoSnapshot();
                      updateCueField(selectedCueIdx, { motion: e.target.value });
                    }}
                  >
                    <option value="still">静止</option>
                    <option value="fade">淡入</option>
                    <option value="stagger">双行错拍</option>
                    <option value="underline">金线重点</option>
                    <option value="breathe">轻推呼吸</option>
                  </select>
                </div>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <input
                    value={currentCue.upper}
                    onFocus={pushUndoSnapshot}
                    onChange={(e) => updateCueField(selectedCueIdx, { upper: e.target.value })}
                    placeholder="画面上方卡片文字（留空即无卡片）"
                    style={{ flex: 1 }}
                  />
                  {currentCue.upper && (
                    <button
                      type="button"
                      className="button small ghost"
                      onClick={() => {
                        pushUndoSnapshot();
                        updateCueField(selectedCueIdx, { upper: "" });
                      }}
                    >
                      删卡片
                    </button>
                  )}
                </div>
              </div>
            )}

            {drawer === "title" && project && (
              <div className="rev-card-block">
                <div className="rev-cap-head">
                  <strong style={{ fontSize: 13 }}>顶部标题与字体</strong>
                  <div style={{ display: "flex", gap: 6 }}>
                    <select
                      value={project.fontFamily || "puhuiti"}
                      onChange={(e) => {
                        pushUndoSnapshot();
                        setProject({ ...project, fontFamily: e.target.value as ReviewEditableProject["fontFamily"] });
                      }}
                    >
                      <option value="puhuiti">阿里巴巴普惠体</option>
                      <option value="douyin">抖音美好体</option>
                      <option value="default">阿里妈妈数黑体</option>
                    </select>
                    <button
                      type="button"
                      className="button small ghost"
                      onClick={() => {
                        pushUndoSnapshot();
                        setProject({ ...project, topTitle: { ...project.topTitle, visible: !project.topTitle.visible } });
                      }}
                    >
                      {project.topTitle.visible ? "隐藏" : "显示"}
                    </button>
                  </div>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <input
                    value={project.topTitle.main}
                    onFocus={pushUndoSnapshot}
                    onChange={(e) => setProject({ ...project, topTitle: { ...project.topTitle, main: e.target.value } })}
                    placeholder="主标题"
                  />
                  <input
                    value={project.topTitle.sub}
                    onFocus={pushUndoSnapshot}
                    onChange={(e) => setProject({ ...project, topTitle: { ...project.topTitle, sub: e.target.value } })}
                    placeholder="副标题（可留空）"
                  />
                </div>
                <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
                  <span>主标题字号</span>
                  <input
                    type="range"
                    min={48}
                    max={110}
                    value={project.topTitle.sizeMain}
                    onPointerDown={pushUndoSnapshot}
                    onChange={(e) => setProject({ ...project, topTitle: { ...project.topTitle, sizeMain: Number(e.target.value) } })}
                    style={{ flex: 1 }}
                  />
                  <strong>{project.topTitle.sizeMain}</strong>
                </label>
              </div>
            )}

            {drawer === "beauty" && (
              <div className="rev-card-block">
                <div className="rev-cap-head">
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {(Object.keys(BEAUTY_PRESETS) as Array<keyof typeof BEAUTY_PRESETS>).map((k) => (
                      <button key={k} type="button" className="button small ghost" onClick={() => applyBeautyPreset(k)}>
                        {BEAUTY_PRESETS[k].label}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button type="button" className="button small ghost" onClick={() => setShowBeautyImport((v) => !v)}>
                      导入数值
                    </button>
                    <button type="button" className="button small secondary" onClick={() => void saveBeautyAsTeacherDefault()}>
                      存为默认
                    </button>
                  </div>
                </div>
                {showBeautyImport && (
                  <div style={{ display: "flex", gap: 6 }}>
                    <input
                      value={beautyImportText}
                      onChange={(e) => setBeautyImportText(e.target.value)}
                      placeholder="例如：磨皮25 美白20 匀肤35"
                      style={{ flex: 1 }}
                    />
                    <button type="button" className="button small primary" onClick={() => void importBeautyFromText()}>
                      填入
                    </button>
                  </div>
                )}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px 14px" }}>
                  {BEAUTY_SLIDERS.map(({ key, label }) => {
                    const val = activeBeauty[key] ?? 0;
                    return (
                      <label key={key} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                        <span style={{ width: 56 }}>{label}</span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={val}
                          onPointerDown={pushUndoSnapshot}
                          onChange={(e) => setBeautyValue(key, Number(e.target.value))}
                          style={{ flex: 1 }}
                        />
                        <span style={{ width: 26, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{val}</span>
                      </label>
                    );
                  })}
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 4 }}>
                  <button
                    type="button"
                    className="button small primary"
                    disabled={beautySubmitting || beautyJob?.status === "running" || beautyJob?.status === "queued"}
                    onClick={() => void handleApplyJianyingBeauty()}
                  >
                    {beautySubmitting || beautyJob?.status === "running" || beautyJob?.status === "queued"
                      ? "剪映美颜处理中…"
                      : "用剪映加美颜"}
                  </button>
                  <button
                    type="button"
                    className={`button small ${beautyWorker?.enabled ? "secondary" : "ghost"}`}
                    onClick={() => void handleToggleBeautyWorker()}
                    title="在办公室常开机（192.168.12.2）开启后，会自动替没装剪映的同事处理美颜单"
                  >
                    {beautyWorker?.enabled ? "云端接单：开" : "云端接单（192.168.12.2）"}
                  </button>
                </div>
                {beautyJob && beautyJob.status !== "idle" && (
                  <div
                    className={`pub-banner ${beautyJob.status === "done" ? "ok" : beautyJob.status === "failed" || beautyJob.status === "needs_upgrade" ? "error" : "warn"}`}
                    style={{ fontSize: 12, padding: "6px 10px" }}
                  >
                    {beautyJob.message}
                  </div>
                )}
                {beautyWorker?.enabled && beautyWorker.lastMessage && (
                  <small style={{ opacity: 0.72, fontSize: 11.5 }}>
                    接单状态：{beautyWorker.lastMessage}
                  </small>
                )}
              </div>
            )}

            {/* Jianying Draft Receipt (only when user clicked 发到剪映) */}
            {activeTask && (
              <div className="pub-banner ok" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                <span>{activeTask.summary || "已发到剪映"}</span>
                <div style={{ display: "flex", gap: 6 }}>
                  {activeTask.draft_name && (
                    <button type="button" className="button small primary" onClick={() => void window.workbench.openInJianying(activeTask.draft_name!)}>
                      打开剪映
                    </button>
                  )}
                  {activeTask.prompt_text && (
                    <button
                      type="button"
                      className="button small secondary"
                      onClick={async () => {
                        await navigator.clipboard.writeText(activeTask.prompt_text!);
                        setCopiedPrompt(true);
                        setTimeout(() => setCopiedPrompt(false), 2500);
                      }}
                    >
                      {copiedPrompt ? "已复制" : "复制指令"}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Clean Footer */}
            <div className="rev-footer">
              <div style={{ display: "flex", gap: 8 }}>
                {ctx.video_path && (
                  <button type="button" className="button small ghost" onClick={() => void window.workbench.revealFileInFinder(ctx.video_path!)}>
                    打开位置
                  </button>
                )}
                <button
                  type="button"
                  className="button secondary"
                  disabled={submitting || busy}
                  onClick={() => void handleSendToJianying()}
                >
                  {submitting ? "发送中…" : "发到剪映"}
                </button>
                <button
                  type="button"
                  className="button primary"
                  disabled={busy || !project}
                  onClick={() => void handleSaveClip()}
                  style={{ flex: 1 }}
                >
                  {rerendering ? "正在保存成片…" : "保存成片"}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ==================== MODE 2: 改封面 (Pinned Live Stage Left + Controls Right) ==================== */
        <div className="rev-body">
          {/* LEFT: FIXED REAL-TIME COVER STAGE (NEVER SCROLLS AWAY!) */}
          <div className="rev-left">
            <div className="rev-player-shell">
              <div className="rev-scale-group" style={{ marginBottom: 4 }}>
                <button
                  type="button"
                  className={`button small ${coverRatio === "portrait" ? "primary" : "ghost"}`}
                  onClick={() => setCoverRatio("portrait")}
                >
                  竖 3:4
                </button>
                <button
                  type="button"
                  className={`button small ${coverRatio === "landscape" ? "primary" : "ghost"}`}
                  onClick={() => setCoverRatio("landscape")}
                >
                  横 4:3
                </button>
              </div>

              <div className={`rev-cover-stage ${coverRatio}`}>
                {/* Real Blurred Backdrop */}
                {selectedBackdropPreviewUrl && (
                  <div
                    className="rev-cover-bg"
                    style={{ backgroundImage: `url("${selectedBackdropPreviewUrl}")` }}
                  />
                )}
                {/* Adjustable Dark Translucent Mask */}
                <div className="rev-cover-mask" style={{ opacity: coverMaskOpacity }} />
                <div className="rev-cover-vignette" />

                {/* Portrait vs Landscape Exact Layout */}
                {coverRatio === "portrait" ? (
                  <>
                    <div className="rev-cover-main-p" style={{ fontSize: `${coverLiveGeometry.mainPx}px` }}>
                      {coverMain || "封面主标题"}
                    </div>
                    <div className="rev-cover-person-p">
                      {liveCutoutUrl ? (
                        <img
                          src={liveCutoutUrl}
                          alt="人像"
                          style={{
                            transform: `translateX(${coverLiveGeometry.offsetPx}px) scale(${coverLiveGeometry.pScale})`,
                            filter: `${coverLiveGeometry.coverBeautyFilter} drop-shadow(0 6px 14px rgba(0,0,0,0.52))`,
                          }}
                        />
                      ) : (
                        <div className="rev-cover-person-placeholder">点「保存双封面」生成人像</div>
                      )}
                    </div>
                    {coverSub && (
                      <div className="rev-cover-sub-p" style={{ fontSize: `${coverLiveGeometry.subPx}px` }}>
                        {coverSub}
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div className="rev-cover-person-l">
                      {liveCutoutUrl && (
                        <img
                          src={liveCutoutUrl}
                          alt="人像"
                          style={{
                            transform: `translateX(${coverLiveGeometry.offsetPx}px) scale(${coverLiveGeometry.pScale})`,
                            filter: `${coverLiveGeometry.coverBeautyFilter} drop-shadow(0 6px 14px rgba(0,0,0,0.52))`,
                          }}
                        />
                      )}
                    </div>
                    <div className="rev-cover-copy-l">
                      <div className="rev-cover-main-l" style={{ fontSize: `${coverLiveGeometry.mainPx}px` }}>
                        {coverMain || "封面主标题"}
                      </div>
                      {coverSub && (
                        <div className="rev-cover-sub-l" style={{ fontSize: `${coverLiveGeometry.subPx}px` }}>
                          {coverSub}
                        </div>
                      )}
                    </div>
                  </>
                )}

                {cutoutLoading && <div className="rev-cutout-loading">正在切换人物抠图…</div>}
              </div>
            </div>
          </div>

          {/* RIGHT: CLEAN COVER CONTROLS (EVERY CHANGE UPDATES LEFT STAGE IMMEDIATELY!) */}
          <div className="rev-right">
            <div className="rev-tab-body">
              {/* Clear Portrait Face Expression Picker */}
              {ctx.cover && ctx.cover.candidates.length > 0 && (
                <div className="rev-card-block">
                  <strong style={{ fontSize: 13 }}>选表情</strong>
                  <div className="rev-expr-grid">
                    {ctx.cover.candidates.map((cand, i) => {
                      const isTall = Boolean(tallCandidateMap[cand.file]);
                      const activeExpr = !portrait.portraitId && coverSelectedFrame === cand.file;
                      return (
                        <button
                          key={cand.file}
                          type="button"
                          className={`rev-expr-card ${activeExpr ? "active" : ""}`}
                          onClick={() => {
                            setCoverSelectedFrame(cand.file);
                            setPortrait((p) => ({ ...p, portraitId: "" }));
                            void refreshLiveCutoutPreview({ frameFile: cand.file });
                          }}
                        >
                          <img
                            src={cand.url}
                            alt={`表情 ${i + 1}`}
                            className={isTall ? "tall-zoom" : "face-fit"}
                            onLoad={(e) => {
                              const img = e.currentTarget;
                              if (img.naturalHeight > img.naturalWidth * 1.35 && !tallCandidateMap[cand.file]) {
                                setTallCandidateMap((prev) => ({ ...prev, [cand.file]: true }));
                              }
                            }}
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Teacher Portrait Library */}
              <div className="rev-card-block rev-portraits">
                <div className="rev-cap-head">
                  <strong style={{ fontSize: 13 }}>老师人像</strong>
                  <div className="rev-portrait-actions">
                    <button
                      type="button"
                      className={`button small ${!portrait.portraitId ? "primary" : "ghost"}`}
                      onClick={() => {
                        setPortrait((p) => ({ ...p, portraitId: "" }));
                        if (coverSelectedFrame) void refreshLiveCutoutPreview({ frameFile: coverSelectedFrame });
                      }}
                    >
                      视频取帧
                    </button>
                    <button
                      type="button"
                      className={`button small ${portrait.portraitId?.startsWith("local:") ? "primary" : "ghost"}`}
                      onClick={async () => {
                        try {
                          const id = await window.workbench.chooseReviewPortrait(ctx.candidate_id);
                          if (id && selectedIdRef.current === ctx.candidate_id) {
                            setPortrait((p) => ({ ...p, portraitId: id }));
                            void refreshLiveCutoutPreview({ portraitId: id });
                          }
                        } catch (e) {
                          notify({ kind: "error", text: String(e) });
                        }
                      }}
                    >
                      本地图片
                    </button>
                    <button
                      type="button"
                      className="button small secondary"
                      disabled={!ctx.cover?.canStore || busy}
                      onClick={async () => {
                        try {
                          const item = await window.workbench.storeReviewPortrait(ctx.candidate_id);
                          setCtx((old) =>
                            old?.candidate_id === ctx.candidate_id && old.cover
                              ? { ...old, cover: { ...old.cover, portraits: [item, ...(old.cover.portraits || [])], libraryWarning: undefined } }
                              : old,
                          );
                          notify({ kind: "success", text: "已存入该老师形象库" });
                        } catch (e) {
                          notify({ kind: "error", text: `保存失败：${String(e)}` });
                        }
                      }}
                    >
                      存入形象库
                    </button>
                  </div>
                </div>
                {ctx.cover?.portraits && ctx.cover.portraits.length > 0 && (
                  <div className="rev-portrait-list">
                    {ctx.cover.portraits.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={portrait.portraitId === item.id}
                        onClick={() => {
                          setPortrait((p) => ({ ...p, portraitId: item.id }));
                          void refreshLiveCutoutPreview({ portraitId: item.id });
                        }}
                      >
                        <img loading="lazy" src={item.url} alt="库内人像" />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Cover Headline */}
              <div className="rev-card-block">
                <strong style={{ fontSize: 13 }}>封面标题</strong>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <input value={coverMain} onChange={(e) => setCoverMain(e.target.value)} placeholder="主标题（金色）" />
                  <input value={coverSub} onChange={(e) => setCoverSub(e.target.value)} placeholder="副标题（白色）" />
                </div>
              </div>

              {/* Live Sliders */}
              <div className="rev-card-block rev-portraits">
                <strong style={{ fontSize: 13 }}>构图与美颜</strong>
                {(
                  [
                    ["personScale", "人物大小", 0.65, 1.4, 0.01, 1],
                    ["personOffset", "左右位置", -240, 240, 4, 0],
                    ["mainSizeDelta", "主标题字号", -32, 32, 1, 0],
                    ["subSizeDelta", "副标题字号", -32, 32, 1, 0],
                  ] as const
                ).map(([key, label, min, max, step, def]) => (
                  <label key={key}>
                    {label}
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={step}
                      value={portrait[key] ?? def}
                      onChange={(e) => setPortrait({ ...portrait, [key]: Number(e.target.value) })}
                    />
                    <output>
                      {key === "personScale"
                        ? `${Math.round((portrait[key] ?? def) * 100)}%`
                        : `${portrait[key] ?? def}`}
                    </output>
                  </label>
                ))}
                <label>
                  封面美颜
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={coverBeauty}
                    onChange={(e) => setCoverBeauty(Number(e.target.value))}
                  />
                  <output>{Math.round(coverBeauty * 100)}%</output>
                </label>
                <label>
                  背景暗度
                  <input
                    type="range"
                    min={0.15}
                    max={0.8}
                    step={0.02}
                    value={coverMaskOpacity}
                    onChange={(e) => setCoverMaskOpacity(Number(e.target.value))}
                  />
                  <output>{Math.round(coverMaskOpacity * 100)}%</output>
                </label>
              </div>

              {/* Backdrops */}
              {ctx.available_backdrops && ctx.available_backdrops.length > 0 && (
                <div className="rev-card-block">
                  <strong style={{ fontSize: 13 }}>换背景</strong>
                  <div className="rev-bg-grid">
                    {ctx.available_backdrops.map((bg) => (
                      <button
                        key={bg.id}
                        type="button"
                        className={`rev-bg-card ${coverBackdropPath === bg.filePath ? "active" : ""}`}
                        onClick={() => setCoverBackdropPath(bg.filePath)}
                      >
                        <img src={bg.previewUrl} alt={bg.name} />
                        <span>{bg.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="rev-footer">
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" className="button ghost" onClick={restoreCoverSettings}>
                  还原
                </button>
                <button
                  type="button"
                  className="button primary"
                  disabled={busy}
                  onClick={() => void handleSaveCovers()}
                  style={{ flex: 1 }}
                >
                  {renderingCover ? "正在保存双封面…" : "保存双封面"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
