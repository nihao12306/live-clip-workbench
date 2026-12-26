import { semanticLines } from "../shared/subtitle-lines";
import type { PortraitControls, ReviewJob } from "../shared/jianying-review";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BeautyAdjustmentItem,
  CutSegmentItem,
  JianyingReviewPatchV1,
  NormalizedBox,
  PollJianyingTaskResult,
  ReviewContext,
  ReviewEditableCue,
  ReviewEditableProject,
  TeacherBeautyParams,
  TeacherBeautyProfile,
  TextEditItem,
  VisualAnnotationItem,
} from "../shared/jianying-review";

type ToastFn = (toast: { kind: "success" | "error" | "info"; text: string }) => void;
type ReviewTab = "text" | "cover" | "annot" | "beauty";
type DrawMode = "drag" | "circle" | "rect";
type UiScale = "normal" | "large" | "xlarge";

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
  annotations: VisualAnnotationItem[];
  beautyAdjustments: BeautyAdjustmentItem[];
}

interface PendingWordSelection {
  text: string;
  startSec: number;
  endSec: number;
  isMidSentence: boolean;
}

const SCALE_VALUES: Record<UiScale, number> = {
  normal: 1,
  large: 1.12,
  xlarge: 1.24,
};

const QUICK_COMMENTS = [
  "这里全篇打细一点的码，不要太粗",
  "这里画面模糊遮挡一下",
  "换校徽：把这里换成正确校徽",
  "调位置/大小：稍微往上挪，避开底部遮挡区",
];

type BeautySliderKey =
  | "smooth"
  | "whiten"
  | "even_skin"
  | "plump"
  | "remove_blemish"
  | "remove_nasolabial"
  | "remove_dark_circles"
  | "slim_face"
  | "big_eye"
  | "skin_tone_intensity";

const BEAUTY_SLIDERS: Array<{ key: BeautySliderKey; label: string }> = [
  { key: "smooth", label: "磨皮" },
  { key: "whiten", label: "美白" },
  { key: "slim_face", label: "瘦脸" },
  { key: "big_eye", label: "大眼" },
  { key: "even_skin", label: "匀肤" },
  { key: "remove_dark_circles", label: "祛黑眼圈" },
  { key: "remove_nasolabial", label: "祛法令纹" },
  { key: "remove_blemish", label: "祛斑祛痘" },
  { key: "plump", label: "丰盈" },
  { key: "skin_tone_intensity", label: "肤色程度" },
];

const BEAUTY_STARTER_PRESETS: Record<
  "male_natural" | "female_fresh" | "zeng_ref",
  { label: string; desc: string; params: TeacherBeautyParams }
> = {
  male_natural: {
    label: "男生自然微修",
    desc: "去倦容不假白，适合男老师日常口播",
    params: {
      smooth: 18,
      whiten: 12,
      even_skin: 25,
      plump: 10,
      remove_blemish: 20,
      remove_nasolabial: 18,
      remove_dark_circles: 22,
      skin_tone_preset: 1,
      skin_tone_temp: 0,
      skin_tone_intensity: 35,
      face_shape_enabled: true,
      slim_face: 10,
      big_eye: 6,
    },
  },
  female_fresh: {
    label: "女生清透精修",
    desc: "肤质清透提气色，适合女老师口播",
    params: {
      smooth: 26,
      whiten: 28,
      even_skin: 40,
      plump: 22,
      remove_blemish: 26,
      remove_nasolabial: 24,
      remove_dark_circles: 26,
      skin_tone_preset: 2,
      skin_tone_temp: 0,
      skin_tone_intensity: 55,
      face_shape_enabled: true,
      slim_face: 16,
      big_eye: 10,
    },
  },
  zeng_ref: {
    label: "套用曾老师精修档",
    desc: "复用已验证的曾老师 9 项参数起步",
    params: {
      smooth: 22,
      whiten: 25,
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

  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const src = (obj.params && typeof obj.params === "object" ? obj.params : obj) as Record<string, unknown>;
      for (const key of [
        "smooth", "whiten", "even_skin", "plump", "remove_blemish",
        "remove_nasolabial", "remove_dark_circles", "slim_face", "big_eye",
        "skin_tone_preset", "skin_tone_temp", "skin_tone_intensity",
      ] as const) {
        const val = Number(src[key]);
        if (Number.isFinite(val)) {
          (next as unknown as Record<string, number>)[key] = Math.max(-50, Math.min(100, Math.round(val)));
          matchedCount += 1;
        }
      }
      if (matchedCount > 0) return { params: next, matchedCount };
    } catch {
      // fall through
    }
  }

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
    ["skin_tone_preset", /肤色[^\d]{0,4}第?\s*(\d{1,2})\s*档/],
    ["skin_tone_intensity", /(?:肤色程度|程度)[^\d-]{0,6}(\d{1,3})/],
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

function isMosaicComment(comment: string): boolean {
  return /(?:打码|马赛克|遮挡|遮住|模糊|虚化|盖住|抹掉|隐去|涂掉)/.test(comment || "");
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
  const [videoError, setVideoError] = useState<string>("");
  const [layoutMode, setLayoutMode] = useState(false);
  const resumeAt = useRef(0);
  const [jobs, setJobs] = useState<ReviewJob[]>([]);
  const [portrait, setPortrait] = useState<PortraitControls>({});
  const changeMode = (layout: boolean) => {
    resumeAt.current = videoRef.current?.currentTime || 0;
    setLayoutMode(layout);
    setPlaying(false);
    setVideoError("");
  };
  const [uiScale, setUiScale] = useState<UiScale>("large");
  const [tab, setTab] = useState<ReviewTab>("text");

  // Video & playback state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const transcriptBoxRef = useRef<HTMLDivElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [skipDeleted, setSkipDeleted] = useState(true);
  const [transcriptExpanded, setTranscriptExpanded] = useState(false);
  const [pendingWordSel, setPendingWordSel] = useState<PendingWordSelection | null>(null);

  // Live editable project & review state
  const [origProject, setOrigProject] = useState<ReviewEditableProject | null>(null);
  const [project, setProject] = useState<ReviewEditableProject | null>(null);
  const [cutSegments, setCutSegments] = useState<CutSegmentItem[]>([]);
  const [annotations, setAnnotations] = useState<VisualAnnotationItem[]>([]);
  const [beautyAdjustments, setBeautyAdjustments] = useState<BeautyAdjustmentItem[]>([]);
  const [beautyProfile, setBeautyProfile] = useState<TeacherBeautyProfile | null>(null);

  // Undo / Redo history stacks
  const [undoStack, setUndoStack] = useState<ReviewHistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<ReviewHistorySnapshot[]>([]);

  // Cover editing state
  const [coverMain, setCoverMain] = useState("");
  const [coverSub, setCoverSub] = useState("");
  const [coverBeauty, setCoverBeauty] = useState(0.68);
  const [coverMaskOpacity, setCoverMaskOpacity] = useState(0.42);
  const [coverBackdropPath, setCoverBackdropPath] = useState("");
  const [coverSelectedFrame, setCoverSelectedFrame] = useState("");
  const [coverPortraitUrl, setCoverPortraitUrl] = useState<string | undefined>(undefined);
  const [coverLandscapeUrl, setCoverLandscapeUrl] = useState<string | undefined>(undefined);
  const [renderingCover, setRenderingCover] = useState(false);

  // Canvas interaction state (live drag text/cards OR draw red box/circle)
  const [drawMode, setDrawMode] = useState<DrawMode>("drag");
  const [lastDrawTool, setLastDrawTool] = useState<"circle" | "rect">("rect");
  const [draftBox, setDraftBox] = useState<NormalizedBox | null>(null);
  const [draftComment, setDraftComment] = useState("");
  const drawingOriginRef = useRef<{ x: number; y: number } | null>(null);
  const dragTargetRef = useRef<{ kind: "title" | "upper" | "caption"; cueIdx: number } | null>(null);

  // Re-render & Jianying submission state
  const [rerendering, setRerendering] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [activeTask, setActiveTask] = useState<PollJianyingTaskResult | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [beautyImportText, setBeautyImportText] = useState("");
  const [showBeautyImport, setShowBeautyImport] = useState(false);
  const [showSources, setShowSources] = useState(false);

  const pushUndoSnapshot = useCallback(() => {
    setUndoStack((prev) => [
      ...prev.slice(-39),
      {
        project: project ? structuredClone(project) : null,
        cutSegments: structuredClone(cutSegments),
        annotations: structuredClone(annotations),
        beautyAdjustments: structuredClone(beautyAdjustments),
      },
    ]);
    setRedoStack([]);
  }, [project, cutSegments, annotations, beautyAdjustments]);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1]!;
      setRedoStack((r) => [
        ...r.slice(-39),
        {
          project: project ? structuredClone(project) : null,
          cutSegments: structuredClone(cutSegments),
          annotations: structuredClone(annotations),
          beautyAdjustments: structuredClone(beautyAdjustments),
        },
      ]);
      setProject(last.project);
      setCutSegments(last.cutSegments);
      setAnnotations(last.annotations);
      setBeautyAdjustments(last.beautyAdjustments);
      notify({ kind: "info", text: "已撤回上一步修改" });
      return prev.slice(0, -1);
    });
  }, [project, cutSegments, annotations, beautyAdjustments, notify]);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[prev.length - 1]!;
      setUndoStack((u) => [
        ...u.slice(-39),
        {
          project: project ? structuredClone(project) : null,
          cutSegments: structuredClone(cutSegments),
          annotations: structuredClone(annotations),
          beautyAdjustments: structuredClone(beautyAdjustments),
        },
      ]);
      setProject(next.project);
      setCutSegments(next.cutSegments);
      setAnnotations(next.annotations);
      setBeautyAdjustments(next.beautyAdjustments);
      notify({ kind: "info", text: "已重做上一步修改" });
      return prev.slice(0, -1);
    });
  }, [project, cutSegments, annotations, beautyAdjustments, notify]);

  // Global Cmd+Z / Cmd+Shift+Z shortcut when Review Studio is active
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

  const loadClips = useCallback(async (manualRefresh = false) => {
    setLoading(true);
    try {
      const list = await window.workbench.listReviewableClips();
      setClips(list);
      const currentSelected = selectedIdRef.current;
      if (list.length === 0) {
        setSelectedId("");
        setCtx(null);
      } else {
        const stillExists = list.some((item) => item.candidateId === currentSelected);
        if (!currentSelected || !stillExists) {
          setSelectedId(list[0]!.candidateId);
        } else if (manualRefresh) {
          setRefreshTick((t) => t + 1);
        }
      }
      if (manualRefresh) {
        notify({
          kind: list.length > 0 ? "success" : "info",
          text: list.length > 0 ? `已扫描到 ${list.length} 条可审阅成片` : "共享盘里暂未扫描到可审阅成片",
        });
      }
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    if (!active || selectedIdRef.current) return;
    void loadClips(false);
  }, [active, loadClips]);

  const loadContext = useCallback(async (candidateId: string) => {
    if (!candidateId) return;
    setLoading(true);
    setPlaying(false);
    setCurrentTime(0);
    setVideoError("");
    setLayoutMode(false);
    resumeAt.current = 0;
    try {
      const next = await window.workbench.getReviewContext(candidateId);
      if (selectedIdRef.current !== candidateId) return;
      setCtx(next);
      const {personScale, personOffset, mainSizeDelta, subSizeDelta, portraitId} = next.cover || {};
      setPortrait({personScale, personOffset, mainSizeDelta, subSizeDelta, portraitId});
      setDuration(next.duration || 0);
      const baseProj = next.editable_project ? structuredClone(next.editable_project) : null;
      setOrigProject(baseProj ? structuredClone(baseProj) : null);
      setProject(baseProj);
      setBeautyProfile(next.teacher_beauty_profile ?? null);

      const saved = next.draft_patch;
      setCutSegments(saved?.cut_segments || []);
      setAnnotations(saved?.visual_annotations || []);
      setBeautyAdjustments(saved?.beauty_adjustments || []);
      setUndoStack([]);
      setRedoStack([]);
      setPendingWordSel(null);

      // Cover tab state
      setCoverMain(next.cover?.mainHeadline || next.top_title.main || "");
      setCoverSub(next.cover?.subHeadline || next.top_title.sub1 || "");
      setCoverBeauty(next.cover?.beautyStrength ?? 0.68);
      setCoverMaskOpacity(next.cover?.maskOpacity ?? 0.42);
      setCoverBackdropPath(next.cover?.backdropPath || next.available_backdrops?.[0]?.filePath || "");
      setCoverSelectedFrame(next.cover?.selectedFrameFile || next.cover?.candidates?.[0]?.file || "");
      setCoverPortraitUrl(next.cover?.portraitUrl);
      setCoverLandscapeUrl(next.cover?.landscapeUrl);

      setDraftBox(null);
      setDraftComment("");
      setActiveTask(next.latest_task ?? null);
      setCopiedPrompt(false);
      setShowBeautyImport(false);
      setBeautyImportText("");
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setLoading(false);
    }
  }, [notify]);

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
    const interval = setInterval(refresh, 700);
    return () => { cancelled = true; clearInterval(interval); };
  }, [selectedId, rerendering, renderingCover]);
  const busy = rerendering || renderingCover || jobs.some(j => j.candidateId === selectedId && j.state === "running");
  useEffect(() => {
    if (!active) videoRef.current?.pause();
  }, [active]);

  // Switch canvas mode gently when jumping to/from Annotation tab
  const handleTabChange = (nextTab: ReviewTab) => {
    setTab(nextTab);
    if (nextTab === "annot") {
      setDrawMode(lastDrawTool);
    } else {
      setDrawMode("drag");
      setDraftBox(null);
    }
  };

  // Playback loop + auto-skip deleted spans
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.playbackRate = speed;
  }, [speed]);

  const playerVideoUrl =
    layoutMode && ctx?.has_editable_layers && ctx.base_video_url
      ? ctx.base_video_url
      : ctx?.video_url;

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
      if (resumeAt.current && Number.isFinite(v.duration)) v.currentTime = Math.min(resumeAt.current, v.duration);
      resumeAt.current = 0;
      setVideoError("");
      if (Number.isFinite(v.duration) && v.duration > 0) setDuration(v.duration);
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    v.addEventListener("timeupdate", onTimeUpdate);
    v.addEventListener("loadedmetadata", onLoaded);
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    return () => {
      v.removeEventListener("timeupdate", onTimeUpdate);
      v.removeEventListener("loadedmetadata", onLoaded);
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
    };
  }, [skipDeleted, cutSegments, ctx?.candidate_id, playerVideoUrl, speed]);

  // Active cue at currentTime
  const activeCueIdx = useMemo(() => {
    const cues = project?.cues || [];
    if (!cues.length) return -1;
    const idx = cues.findIndex((c) => currentTime >= c.start && currentTime < c.end);
    return idx >= 0 ? idx : cues.findIndex((c) => currentTime <= c.end);
  }, [project, currentTime]);

  // Auto-scroll active phrase inside the compact transcript bar
  useEffect(() => {
    if (!playing || activeCueIdx < 0 || !transcriptBoxRef.current) return;
    const el = transcriptBoxRef.current.querySelector(`[data-cue-idx="${activeCueIdx}"]`) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [activeCueIdx, playing]);

  // Draw live interactive overlays (top title + upper card + subtitle when clean base exists) + red-box annotations!
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const g = cv.getContext("2d");
    if (!g) return;
    const W = cv.width;
    const H = cv.height;
    g.clearRect(0, 0, W, H);

    if (!layoutMode && tab !== "annot") return;
    // 1. Live editable overlay rendering over clean unburned base_clean.mp4!
    if (layoutMode && ctx?.has_editable_layers && project) {
      const sx = W / 1080;
      const sy = H / 1920;
      const fontStack =
        project.fontFamily === "douyin"
          ? `"DouyinSans", "PingFang SC", sans-serif`
          : `"Alibaba PuHuiTi 3.0", "PingFang SC", "Microsoft YaHei", sans-serif`;

      // Top title
      const tt = project.topTitle;
      if (tt && tt.visible && (tt.main || tt.sub)) {
        g.save();
        g.textAlign = "center";
        g.textBaseline = "middle";
        if (tt.main) {
          g.font = `900 ${Math.round(tt.sizeMain * sy)}px ${fontStack}`;
          g.fillStyle = "#F8D878";
          g.shadowColor = "rgba(0,0,0,0.85)";
          g.shadowBlur = 8;
          g.fillText(tt.main, tt.x * sx, tt.yMain * sy);
        }
        if (tt.sub) {
          g.font = `900 ${Math.round(tt.sizeSub * sy)}px ${fontStack}`;
          g.fillStyle = "#FFFFFF";
          g.fillText(tt.sub, tt.x * sx, tt.ySub * sy);
        }
        g.restore();
      }

      const cue = project.cues[activeCueIdx];
      if (cue) {
        const drawRows = (text: string, x: number, y: number, size: number, color: string) => {
          if (!text) return;
          const rows = semanticLines(text, Math.max(5, Math.floor(910 / size)), ctx.schoolNames);
          const px = Math.min(size, Math.max(34, 180 / rows.length)) * sy;
          g.save();
          g.font = "800 " + px + "px " + fontStack;
          g.textAlign = "center";
          g.textBaseline = "middle";
          g.shadowColor = "#000d";
          g.shadowBlur = 5;
          g.fillStyle = color;
          rows.forEach((row, i) => g.fillText(row, x*sx, y*sy + (i-(rows.length-1)/2)*px*1.16, W*.85));
          g.restore();
        };
        drawRows(cue.upper.replace(/[|^]/g," · "), cue.ux, cue.uy, cue.us, "#F3DF87");
        drawRows(cue.caption, cue.x, cue.y, cue.size, "#fff");
      }
    }
    if (tab !== "annot") return;

    // 2. Red-box / red-circle visual annotations
    const drawBox = (box: NormalizedBox, idxLabel: string, dashed = false) => {
      const bx = box.x * W;
      const by = box.y * H;
      const bw = box.w * W;
      const bh = box.h * H;
      g.save();
      g.strokeStyle = "#EF4444";
      g.lineWidth = 3;
      if (dashed) g.setLineDash([6, 4]);
      if (box.mode === "circle") {
        g.beginPath();
        g.ellipse(bx + bw / 2, by + bh / 2, Math.abs(bw / 2), Math.abs(bh / 2), 0, 0, Math.PI * 2);
        g.stroke();
      } else {
        g.strokeRect(bx, by, bw, bh);
      }
      g.setLineDash([]);
      g.fillStyle = "#EF4444";
      g.fillRect(bx, Math.max(0, by - 20), 30, 18);
      g.fillStyle = "#FFFFFF";
      g.font = "bold 12px sans-serif";
      g.fillText(idxLabel, bx + 5, Math.max(13, by - 7));
      g.restore();
    };

    annotations.forEach((ann, idx) => {
      if (ann.box) drawBox(ann.box, `#${idx + 1}`);
    });
    if (draftBox) drawBox(draftBox, "新", true);
  }, [ctx, project, activeCueIdx, annotations, draftBox, layoutMode, tab]);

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
        setVideoError(`无法开始播放：${err instanceof Error ? err.message : "请确认共享盘已连通后重试"}`);
      });
    } else {
      v.pause();
    }
  };

  // Pointer handlers on canvas: drag live text/card OR draw red box/circle
  const getNormPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const onCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getNormPoint(e);
    if (drawMode === "circle" || drawMode === "rect") {
      if (videoRef.current && !videoRef.current.paused) videoRef.current.pause();
      drawingOriginRef.current = pt;
      setDraftBox({ mode: drawMode, x: pt.x, y: pt.y, w: 0.01, h: 0.01 });
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    // Drag live title / upper card / subtitle if editable layers exist!
    if (layoutMode && ctx?.has_editable_layers && project) {
      const py = pt.y * 1920;
      const cue = activeCueIdx >= 0 ? project.cues[activeCueIdx] : null;
      if (project.topTitle.visible && py < 430) {
        if (videoRef.current && !videoRef.current.paused) videoRef.current.pause();
        pushUndoSnapshot();
        dragTargetRef.current = { kind: "title", cueIdx: -1 };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
      if (cue && cue.upper && Math.abs(py - cue.uy) < 120) {
        if (videoRef.current && !videoRef.current.paused) videoRef.current.pause();
        pushUndoSnapshot();
        dragTargetRef.current = { kind: "upper", cueIdx: activeCueIdx };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
      if (cue && cue.caption && Math.abs(py - cue.y) < 120) {
        if (videoRef.current && !videoRef.current.paused) videoRef.current.pause();
        pushUndoSnapshot();
        dragTargetRef.current = { kind: "caption", cueIdx: activeCueIdx };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }

    // Otherwise clicking video simply toggles play/pause
    togglePlay();
  };

  const onCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getNormPoint(e);
    if (drawingOriginRef.current && (drawMode === "circle" || drawMode === "rect")) {
      const origin = drawingOriginRef.current;
      setDraftBox({
        mode: drawMode,
        x: Math.min(origin.x, pt.x),
        y: Math.min(origin.y, pt.y),
        w: Math.max(0.02, Math.abs(pt.x - origin.x)),
        h: Math.max(0.02, Math.abs(pt.y - origin.y)),
      });
      return;
    }
    const drag = dragTargetRef.current;
    if (drag && project) {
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
    }
  };

  const onCanvasPointerUp = () => {
    drawingOriginRef.current = null;
    dragTargetRef.current = null;
  };

  // Drag-select 1..N characters in the compact transcript bar -> map precisely to [startSec, endSec]!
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

    // Map sub-sentence character offset precisely using proportional timing or word_timings!
    const computeCharTime = (cue: ReviewEditableCue, spanEl: HTMLElement, node: Node, offset: number, isEnd: boolean): number => {
      const fullText = spanEl.textContent || cue.caption || cue.raw;
      const totalChars = Math.max(1, fullText.replace(/\n/g, "").length);
      let charPos = isEnd ? totalChars : 0;
      try {
        const pre = document.createRange();
        pre.selectNodeContents(spanEl);
        pre.setEnd(node, offset);
        charPos = Math.max(0, Math.min(totalChars, pre.toString().replace(/\n/g, "").length));
      } catch {
        // fallback to boundary
      }
      const ratio = charPos / totalChars;
      return cue.start + (cue.end - cue.start) * ratio;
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
    notify({
      kind: "success",
      text: `已标记删除「${pendingWordSel.text}」（重出成片时会自动静音对齐防跳帧）`,
    });
  };

  const restoreCutSegment = (idx: number) => {
    pushUndoSnapshot();
    setCutSegments((prev) => prev.filter((_, i) => i !== idx));
    notify({ kind: "info", text: "已恢复这段内容" });
  };

  const restoreTopTitle = () => {
    if (!origProject || !project) return;
    pushUndoSnapshot();
    setProject({ ...project, topTitle: structuredClone(origProject.topTitle) });
    notify({ kind: "info", text: "已撤回顶部标题修改" });
  };

  const restoreSingleCue = (idx: number) => {
    if (!origProject || !project || !origProject.cues[idx]) return;
    pushUndoSnapshot();
    const next = structuredClone(project);
    next.cues[idx] = structuredClone(origProject.cues[idx]!);
    setProject(next);
    notify({ kind: "info", text: `已撤回第 ${idx + 1} 句修改` });
  };

  const updateCueField = (idx: number, patch: Partial<ReviewEditableCue>) => {
    setProject((prev) => {
      if (!prev || !prev.cues[idx]) return prev;
      const next = structuredClone(prev);
      next.cues[idx] = { ...next.cues[idx]!, ...patch };
      if (patch.motion || patch.upper !== undefined) next.cues[idx]!.cardContinued = false;
      if (patch.motion && ["stagger","underline","breathe"].includes(patch.motion)) {
        next.cues[idx]!.layout = "lower_card";
        next.cues[idx]!.delay = 0;
        next.cues[idx]!.zoom = 1;
      }
      return next;
    });
  };

  const addAnnotation = () => {
    const comment = draftComment.trim();
    if (!comment) {
      notify({ kind: "error", text: "请先输入修改意见" });
      return;
    }
    pushUndoSnapshot();
    setAnnotations((prev) => [
      ...prev,
      { t: Number(currentTime.toFixed(2)), comment, box: draftBox },
    ]);
    setDraftBox(null);
    setDraftComment("");
    notify({
      kind: "success",
      text: isMosaicComment(comment)
        ? "已添加打码意见，点「应用修改并重出成片」即可生效。"
        : "已添加到修改单",
    });
  };

  const removeAnnotation = (idx: number) => {
    pushUndoSnapshot();
    setAnnotations((prev) => prev.filter((_, i) => i !== idx));
  };

  // Beauty helpers
  const currentTeacherName = ctx?.teacher_name || "当前老师";

  const effectiveBeautyValue = (key: BeautySliderKey): number => {
    const adj = beautyAdjustments.find((a) => a.param === key);
    if (adj) return adj.new_value;
    const raw = beautyProfile?.params[key];
    return typeof raw === "number" ? raw : 0;
  };

  const setBeautySliderValue = (key: BeautySliderKey, label: string, nextVal: number) => {
    if (!beautyProfile) return;
    const baseRaw = beautyProfile.params[key];
    const baseVal = typeof baseRaw === "number" ? baseRaw : 0;
    const clamped = Math.max(0, Math.min(100, Math.round(nextVal)));
    setBeautyAdjustments((prev) => {
      const rest = prev.filter((item) => item.param !== key);
      if (clamped === baseVal) return rest;
      return [
        ...rest,
        {
          param: key,
          label,
          old_value: baseVal,
          new_value: clamped,
          delta: clamped - baseVal,
          source: "manual",
        },
      ];
    });
  };

  const createTeacherBeautyFromPreset = async (presetKey: keyof typeof BEAUTY_STARTER_PRESETS) => {
    const preset = BEAUTY_STARTER_PRESETS[presetKey];
    const teacherName = currentTeacherName;
    const profile: TeacherBeautyProfile = {
      teacher_id: teacherName.replace(/\s+/g, "_").toLowerCase(),
      teacher_name: teacherName,
      profile_name: `${teacherName}_${preset.label}`,
      updated_at: new Date().toISOString(),
      verified_notes: `基于「${preset.label}」建档，可在下方滑块继续微调。`,
      params: { ...preset.params },
      tweak_steps: {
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
    setBeautyAdjustments([]);
    notify({ kind: "success", text: `已为「${teacherName}」建好美颜底表` });
  };

  const importBeautyFromPastedText = async () => {
    const baseParams = beautyProfile?.params ?? BEAUTY_STARTER_PRESETS.male_natural.params;
    const { params, matchedCount } = parseBeautyParamsFromText(beautyImportText, baseParams);
    if (matchedCount === 0) {
      notify({ kind: "error", text: "没识别到美颜数值，请按「磨皮20 美白15 瘦脸10」格式粘贴" });
      return;
    }
    const teacherName = beautyProfile?.teacher_name || currentTeacherName;
    const profile: TeacherBeautyProfile = {
      teacher_id: beautyProfile?.teacher_id || teacherName.replace(/\s+/g, "_").toLowerCase(),
      teacher_name: teacherName,
      profile_name: beautyProfile?.profile_name || `${teacherName}_导入精修档`,
      updated_at: new Date().toISOString(),
      verified_notes: `手动导入 ${matchedCount} 项参数（${new Date().toLocaleDateString("zh-CN")}）`,
      params,
      tweak_steps: beautyProfile?.tweak_steps ?? {
        whiten_more: 8, whiten_less: -8, smooth_more: 6, smooth_less: -6, slim_face_more: 8, slim_face_less: -8,
      },
    };
    const saved = await window.workbench.saveTeacherBeautyProfile(profile);
    setBeautyProfile(saved);
    setBeautyAdjustments([]);
    setBeautyImportText("");
    setShowBeautyImport(false);
    notify({ kind: "success", text: `已识别 ${matchedCount} 项数值并存为「${teacherName}」默认美颜底表` });
  };

  const saveAdjustedAsDefaultProfile = async () => {
    if (!beautyProfile) return;
    const nextParams: TeacherBeautyParams = { ...beautyProfile.params };
    for (const adj of beautyAdjustments) {
      (nextParams as unknown as Record<string, number>)[adj.param] = adj.new_value;
    }
    const saved = await window.workbench.saveTeacherBeautyProfile({
      ...beautyProfile,
      params: nextParams,
    });
    setBeautyProfile(saved);
    setBeautyAdjustments([]);
    notify({ kind: "success", text: `已更新「${saved.profile_name}」为新默认底表` });
  };

  // Build patch for Jianying secondary path & draft auto-save
  const buildPatch = useCallback((): JianyingReviewPatchV1 | null => {
    if (!ctx || !project) return null;
    const textEdits: TextEditItem[] = [];
    if (origProject) {
      if (project.topTitle.main !== origProject.topTitle.main) {
        textEdits.push({
          scope: "title",
          field: "main",
          old_text: origProject.topTitle.main,
          new_text: project.topTitle.main,
        });
      }
      if (project.topTitle.sub !== origProject.topTitle.sub) {
        textEdits.push({
          scope: "title",
          field: "sub1",
          old_text: origProject.topTitle.sub,
          new_text: project.topTitle.sub,
        });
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
    return {
      schema: "jianying-review-patch/v1",
      exported_at: new Date().toISOString(),
      candidate_id: ctx.candidate_id,
      jianying_target: ctx.jianying_target,
      text_edits: textEdits,
      cut_segments: cutSegments,
      beauty_adjustments: beautyAdjustments,
      visual_annotations: annotations,
    };
  }, [ctx, project, origProject, cutSegments, beautyAdjustments, annotations]);

  // Count how many edits are pending
  const totalChangeCount = useMemo(() => {
    const p = buildPatch();
    let count =
      (p?.text_edits.length ?? 0) +
      cutSegments.length +
      annotations.length +
      beautyAdjustments.length;
    if (origProject && project) {
      count += project.cues.filter((c,i) => c.upper !== origProject.cues[i]?.upper || c.motion !== origProject.cues[i]?.motion).length;
      if (
        origProject.topTitle.x !== project.topTitle.x ||
        origProject.topTitle.yMain !== project.topTitle.yMain ||
        origProject.topTitle.sizeMain !== project.topTitle.sizeMain ||
        origProject.topTitle.visible !== project.topTitle.visible ||
        origProject.fontFamily !== project.fontFamily
      ) {
        count += 1;
      }
    }
    return count;
  }, [buildPatch, cutSegments, annotations, beautyAdjustments, origProject, project]);

  // Primary CTA: Apply edits & 6-second GPU in-app re-render!
  const handleRerenderClip = async () => {
    if (!ctx || !project) return;
    setRerendering(true);
    try {
      const res = await window.workbench.rerenderReviewClip({
        candidate_id: ctx.candidate_id,
        project,
        cut_segments: cutSegments,
        visual_annotations: annotations,
      });
      notify({ kind: "success", text: res.message });
      // Clear pending cuts/annotations that are now baked into the new成片 and reload fresh context!
      const cleanPatch = buildPatch();
      if (cleanPatch) {
        await window.workbench.saveReviewDraft({
          ...cleanPatch,
          cut_segments: [],
          visual_annotations: [],
          text_edits: [],
        });
      }
      if (selectedIdRef.current !== ctx.candidate_id) return;
      const updated = await window.workbench.getReviewContext(ctx.candidate_id);
      if (selectedIdRef.current !== ctx.candidate_id) return;
      // Only reset edits that were actually submitted. Leave the cover form untouched.
      setCtx(updated);
      setLayoutMode(false);
      setPlaying(false);
      setCurrentTime(0);
      setOrigProject(updated.editable_project ?? null);
      setProject(current => current === project ? updated.editable_project ?? null : current);
      setAnnotations(current => current.filter(a => !annotations.includes(a)));
      setCutSegments(current => current.filter(c => !cutSegments.includes(c)));
      setUndoStack([]);
      setRedoStack([]);
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setRerendering(false);
    }
  };

  // Cover Tab CTA: 3-second cover re-render!
  const handleRerenderCovers = async () => {
    if (!ctx) return;
    setRenderingCover(true);
    try {
      const res = await window.workbench.rerenderReviewCovers({
        candidate_id: ctx.candidate_id,
        mainHeadline: coverMain.trim() || ctx.top_title.main,
        subHeadline: coverSub.trim(),
        beautyStrength: coverBeauty,
        maskOpacity: coverMaskOpacity,
        backdropPath: coverBackdropPath,
        selectedFrameFile: coverSelectedFrame,
        ...portrait,
      });
      if (selectedIdRef.current !== ctx.candidate_id) return;
      setCtx(prev => prev?.cover ? {...prev, cover: {
        ...prev.cover, ...portrait, portraitId: res.portraitId, canStore: res.canStore,
        portraitWarning: res.portraitWarning, mainHeadline: coverMain, subHeadline: coverSub,
        maskOpacity: coverMaskOpacity, beautyStrength: coverBeauty, backdropPath: coverBackdropPath,
        selectedFrameFile: coverSelectedFrame, portraitUrl: res.portraitUrl, landscapeUrl: res.landscapeUrl,
      }} : prev);
      setPortrait(prev => prev === portrait ? {...prev, portraitId:res.portraitId} : prev);
      setCoverPortraitUrl(res.portraitUrl);
      setCoverLandscapeUrl(res.landscapeUrl);
      notify({ kind: "success", text: res.message });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setRenderingCover(false);
    }
  };

  const restoreCoverSettings = () => {
    if (!ctx?.cover) return;
    const {personScale, personOffset, mainSizeDelta, subSizeDelta, portraitId} = ctx.cover;
    setPortrait({personScale, personOffset, mainSizeDelta, subSizeDelta, portraitId});
    setCoverMain(ctx.cover.mainHeadline);
    setCoverSub(ctx.cover.subHeadline);
    setCoverBeauty(ctx.cover.beautyStrength);
    setCoverMaskOpacity(ctx.cover.maskOpacity);
    setCoverBackdropPath(ctx.cover.backdropPath);
    setCoverSelectedFrame(ctx.cover.selectedFrameFile);
    notify({ kind: "info", text: "已还原封面设置" });
  };

  // Secondary CTA: Send to Jianying (instant async, zero copy freeze, independent editable subtitle track!)
  const handleSendToJianying = async () => {
    const patch = buildPatch();
    if (!patch) return;
    setSubmitting(true);
    try {
      const reqId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const res = await window.workbench.submitReviewToJianying({
        patch,
        request_id: reqId,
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
      notify({ kind: res.ok ? "success" : "error", text: res.message || "已生成剪映草稿（含独立可编辑字幕轨）" });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSubmitting(false);
    }
  };

  const copyPromptToClipboard = async () => {
    if (!activeTask?.prompt_text) return;
    try {
      await navigator.clipboard.writeText(activeTask.prompt_text);
      setCopiedPrompt(true);
      notify({ kind: "success", text: "已复制精修指令" });
      setTimeout(() => setCopiedPrompt(false), 3000);
    } catch {
      notify({ kind: "error", text: "复制失败，请重试" });
    }
  };

  // Check if a cue overlaps any deleted segment
  const isCueDeleted = (cue: ReviewEditableCue): boolean =>
    cutSegments.some((s) => Math.min(cue.end, s.end) - Math.max(cue.start, s.start) > 0.1);

  return (
    <div
      className="rev-studio"
      style={{ fontSize: `${SCALE_VALUES[uiScale]}rem` }}
    >
      {/* Top Bar */}
      <header className="rev-topbar">
        <div className="rev-topbar-left">
          <h2 style={{ margin: 0, fontSize: "1.15em" }}>审阅</h2>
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

        <div className="rev-topbar-right">
          <button
            type="button"
            className="button small ghost"
            disabled={undoStack.length === 0}
            onClick={handleUndo}
            title="撤回上一步 (⌘Z)"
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
          <div className="rev-scale-group">
            {(["normal", "large", "xlarge"] as UiScale[]).map((s) => (
              <button
                key={s}
                type="button"
                className={`button small ${uiScale === s ? "primary" : "ghost"}`}
                onClick={() => setUiScale(s)}
              >
                {s === "normal" ? "标准" : s === "large" ? "大字" : "超大"}
              </button>
            ))}
          </div>
          <button type="button" className="button small secondary" disabled={busy} onClick={() => void loadClips(true)}>
            刷新片单
          </button>
        </div>
      </header>

      <div className="rev-job-log">
      {jobs.filter(j => j.candidateId === selectedId).map(job =>
        <div key={job.kind} role="status" className={"pub-banner " + (job.state === "failed" ? "error" : job.state === "done" ? "ok" : "warn")}>
          <strong>{job.kind === "clip" ? "成片" : "双封面"} · {job.state === "running" ? "重出中" : job.state === "failed" ? "失败" : "已完成"}</strong>
          {"　" + job.elapsedSec.toFixed(1) + " 秒　"}
          {job.finishedAt && new Date(job.finishedAt).toLocaleTimeString() + "　"}
          {job.message}
        </div>
      )}
      </div>
      {/* Loud honest warning when shared drive `_素材库` is unreachable */}
      {ctx?.shared_drive_warning && (
        <div className="pub-banner warn" style={{ margin: "0 0 10px 0", fontSize: 13 }}>
          <strong>素材库提示：</strong> {ctx.shared_drive_warning}
        </div>
      )}

      {!ctx ? (
        <div className="rev-empty-card">
          <p>{loading ? "正在异步读取共享盘成片列表…" : "暂无可审阅成片，请先在「文字选稿」生成成片。"}</p>
        </div>
      ) : (
        <div className="rev-body">
          {/* LEFT: Live Interactive Video Preview + Compact 2-3 Line Highlighted Transcript */}
          <div className="rev-left">
            <div className="rev-scale-group" style={{justifyContent:"center"}}>
              <button className={"button small " + (!layoutMode ? "primary" : "ghost")} aria-pressed={!layoutMode} onClick={() => changeMode(false)}>看真实成片</button>
              <button className={"button small " + (layoutMode ? "primary" : "ghost")} aria-pressed={layoutMode}
                disabled={!ctx.has_editable_layers || !ctx.base_video_url} onClick={() => changeMode(true)}>拖字排版模式</button>
            </div>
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
                    if (layoutMode && ctx.base_video_url && ctx.video_url && playerVideoUrl === ctx.base_video_url) {
                      changeMode(false);
                      return;
                    }
                    setVideoError("视频加载失败，请确认共享盘已连通后点「刷新片单」。");
                  }}
                />
                {(layoutMode || tab === "annot") && <canvas
                  ref={canvasRef}
                  width={360}
                  height={640}
                  className="rev-canvas-overlay"
                  style={{
                    cursor:
                      drawMode === "drag"
                        ? ctx.has_editable_layers
                          ? "grab"
                          : "pointer"
                        : "crosshair",
                  }}
                  onPointerDown={onCanvasPointerDown}
                  onPointerMove={onCanvasPointerMove}
                  onPointerUp={onCanvasPointerUp}
                />}
              </div>
              {videoError && <div className="pub-banner error">{videoError}</div>}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, opacity: 0.78, padding: "4px 2px" }}>
                <span>
                  {drawMode === "drag"
                    ? layoutMode && ctx.has_editable_layers
                      ? "拖拽模式：直接按住画面上的标题、字幕或卡片就能挪位置"
                      : "点击画面播放或暂停"
                    : drawMode === "circle"
                      ? "画红圈模式：在画面拖拽圈出要改的区域"
                      : "拉红框模式：在画面拖拽框出区域（如写「全篇打细码」会自动打码）"}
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
            </div>

            {/* Playback bar */}
            <div className="rev-timeline-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <button type="button" className="button small primary" onClick={togglePlay}>
                  {playing ? "暂停" : "播放"}
                </button>
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, duration)}
                  step={0.05}
                  value={currentTime}
                  onChange={(e) => seekTo(Number(e.target.value))}
                  style={{ flex: 1 }}
                />
                <span style={{ fontSize: 12.5, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                  {formatSec(currentTime)} / {formatSec(duration)}
                </span>
                <button
                  type="button"
                  className={`button small ${skipDeleted ? "primary" : "ghost"}`}
                  onClick={() => setSkipDeleted((v) => !v)}
                  title="播放时自动跳过已标记删除的片段"
                >
                  {skipDeleted ? "跳过已删" : "不跳过"}
                </button>
              </div>

              {/* Compact 2-3 Line Live-Highlighted Transcript Bar (drag-select 1..N chars to delete!) */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <small style={{ opacity: 0.78 }}>
                  逐字稿（点文字跳转，<strong>鼠标拖选任意几个字</strong>即可删除）
                </small>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  {pendingWordSel && (
                    <button
                      type="button"
                      className="button small primary"
                      style={{ background: "#DC2626", borderColor: "#DC2626" }}
                      onClick={confirmDeleteSelectedWords}
                    >
                      删掉「{pendingWordSel.text.slice(0, 8)}」({pendingWordSel.text.length}字)
                    </button>
                  )}
                  <button
                    type="button"
                    className="button small ghost"
                    onClick={() => setTranscriptExpanded((v) => !v)}
                  >
                    {transcriptExpanded ? "收起" : "展开全文"}
                  </button>
                </div>
              </div>

              <div
                ref={transcriptBoxRef}
                onMouseUp={handleTranscriptMouseUp}
                style={{
                  maxHeight: transcriptExpanded ? 260 : 96,
                  overflowY: "auto",
                  padding: "8px 10px",
                  borderRadius: 10,
                  background: "rgba(15, 23, 42, 0.04)",
                  border: "1px solid rgba(148, 163, 184, 0.25)",
                  lineHeight: 1.75,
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
                        if (!sel || sel.isCollapsed) seekTo(cue.start + 0.02);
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

              {/* Compact Deleted Snippets with 1-Click Restore */}
              {cutSegments.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                  <small style={{ opacity: 0.72 }}>待删除（{cutSegments.length}）：</small>
                  {cutSegments.map((seg, idx) => (
                    <span
                      key={`${seg.start}-${seg.end}-${idx}`}
                      className="pub-pill warn"
                      style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                    >
                      <span>
                        {formatSec(seg.start)}–{formatSec(seg.end)} {seg.text ? `「${seg.text.slice(0, 10)}」` : ""}
                      </span>
                      <button
                        type="button"
                        onClick={() => restoreCutSegment(idx)}
                        style={{
                          border: "none",
                          background: "transparent",
                          cursor: "pointer",
                          color: "#1D4ED8",
                          fontWeight: 700,
                          padding: 0,
                          fontSize: 12,
                        }}
                      >
                        恢复
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* RIGHT: 4 Clean Tabs (文字与特效 / 封面 / 画框提意见 / 美颜底表) */}
          <div className="rev-right">
            <div className="rev-tabs">
              <button
                type="button"
                className={`rev-tab ${tab === "text" ? "active" : ""}`}
                onClick={() => handleTabChange("text")}
              >
                文字与特效
              </button>
              <button
                type="button"
                className={`rev-tab ${tab === "cover" ? "active" : ""}`}
                onClick={() => handleTabChange("cover")}
              >
                封面
              </button>
              <button
                type="button"
                className={`rev-tab ${tab === "annot" ? "active" : ""}`}
                onClick={() => handleTabChange("annot")}
              >
                画框意见 ({annotations.length})
              </button>
              <button
                type="button"
                className={`rev-tab ${tab === "beauty" ? "active" : ""}`}
                onClick={() => handleTabChange("beauty")}
              >
                美颜底表
              </button>
            </div>

            <div className="rev-tab-body">
              {/* TAB 1: Live Text, Title, Font, Size & Asset Provenance */}
              {tab === "text" && project && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {/* Font selector */}
                  <div className="rev-card-block" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                    <div>
                      <strong>全片主力字体</strong>
                      <small style={{ display: "block", opacity: 0.72 }}>默认使用阿里巴巴普惠体，清晰耐看</small>
                    </div>
                    <select
                      value={project.fontFamily || "puhuiti"}
                      onChange={(e) => {
                        pushUndoSnapshot();
                        setProject({ ...project, fontFamily: e.target.value as ReviewEditableProject["fontFamily"] });
                      }}
                    >
                      <option value="puhuiti">阿里巴巴普惠体（推荐）</option>
                      <option value="default">阿里妈妈数黑体 / 默认</option>
                      <option value="douyin">抖音美好体</option>
                    </select>
                  </div>

                  {/* Top Title Card with Size Slider + Undo */}
                  <div className="rev-card-block" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong>顶部双行标题</strong>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className="button small ghost"
                          onClick={() => {
                            pushUndoSnapshot();
                            setProject({
                              ...project,
                              topTitle: { ...project.topTitle, visible: !project.topTitle.visible },
                            });
                          }}
                        >
                          {project.topTitle.visible ? "隐藏标题" : "显示标题"}
                        </button>
                        <button type="button" className="button small ghost" onClick={restoreTopTitle}>
                          撤回标题
                        </button>
                      </div>
                    </div>
                    <input
                      value={project.topTitle.main}
                      onFocus={pushUndoSnapshot}
                      onChange={(e) =>
                        setProject({ ...project, topTitle: { ...project.topTitle, main: e.target.value } })
                      }
                      placeholder="第一行主标题（金色）"
                    />
                    <input
                      value={project.topTitle.sub}
                      onFocus={pushUndoSnapshot}
                      onChange={(e) =>
                        setProject({ ...project, topTitle: { ...project.topTitle, sub: e.target.value } })
                      }
                      placeholder="第二行副标题（白色，可留空）"
                    />
                    <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12.5 }}>
                      <span>主标题字号</span>
                      <input
                        type="range"
                        min={48}
                        max={110}
                        value={project.topTitle.sizeMain}
                        onChange={(e) =>
                          setProject({
                            ...project,
                            topTitle: { ...project.topTitle, sizeMain: Number(e.target.value) },
                          })
                        }
                        style={{ flex: 1 }}
                      />
                      <strong>{project.topTitle.sizeMain}</strong>
                    </label>
                  </div>

                  {/* Real Asset Provenance (Honest, Zero Fake Loading!) */}
                  {ctx.asset_sources && ctx.asset_sources.length > 0 && (
                    <div className="rev-card-block" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong style={{ fontSize: 13 }}>本片真实调取素材（{ctx.asset_sources.length} 项）</strong>
                        <button
                          type="button"
                          className="button small ghost"
                          onClick={() => setShowSources((v) => !v)}
                        >
                          {showSources ? "收起" : "展开核验"}
                        </button>
                      </div>
                      {showSources && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          {ctx.asset_sources.map((src, idx) => (
                            <div
                              key={`${src.filePath}-${idx}`}
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "center",
                                fontSize: 12,
                                padding: "4px 8px",
                                borderRadius: 6,
                                background: "rgba(148,163,184,0.1)",
                              }}
                            >
                              <span>
                                <strong>{src.name}</strong> · <span style={{ opacity: 0.78 }}>{src.sourceLabel}</span>
                              </span>
                              <button
                                type="button"
                                className="button small ghost"
                                onClick={() => void window.workbench.revealFileInFinder(src.filePath)}
                              >
                                在访达显示
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Per-Cue Subtitle & Upper Card Editor with Per-Cue Undo */}
                  {project.cues.map((cue, idx) => {
                    const orig = origProject?.cues[idx];
                    const dirty =
                      orig &&
                      (orig.caption !== cue.caption ||
                        orig.highlight !== cue.highlight ||
                        orig.motion !== cue.motion ||
                        orig.upper !== cue.upper ||
                        orig.size !== cue.size);
                    return (
                      <div
                        key={cue.id}
                        className="rev-cap-card"
                        style={{
                          borderColor: idx === activeCueIdx ? "#3B82F6" : undefined,
                          background: idx === activeCueIdx ? "rgba(59,130,246,0.06)" : undefined,
                        }}
                      >
                        <div className="rev-cap-head">
                          <button
                            type="button"
                            className="button small ghost"
                            onClick={() => seekTo(cue.start + 0.02)}
                          >
                            #{idx + 1} · {formatSec(cue.start)}–{formatSec(cue.end)}
                          </button>
                          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                            {cue.upper && <span className="pub-pill ok">特效卡</span>}
                            {dirty && (
                              <button
                                type="button"
                                className="button small ghost"
                                onClick={() => restoreSingleCue(idx)}
                              >
                                撤回
                              </button>
                            )}
                          </div>
                        </div>
                        <textarea rows={2} aria-label="底部字幕"
                          value={cue.caption}
                          onFocus={pushUndoSnapshot}
                          onChange={(e) => updateCueField(idx, { caption: e.target.value })}
                          placeholder="底部字幕（清空即隐藏该句字幕）"
                        />
                        <div style={{ display: "flex", gap: 6 }}>
                          <input
                            value={cue.highlight}
                            onFocus={pushUndoSnapshot}
                            onChange={(e) => updateCueField(idx, { highlight: e.target.value })}
                            placeholder="标黄重点词（选填）"
                            style={{ flex: 1 }}
                          />
                          <input
                            type="number"
                            min={36}
                            max={96}
                            value={cue.size}
                            onFocus={pushUndoSnapshot}
                            onChange={(e) => updateCueField(idx, { size: Number(e.target.value) || 62 })}
                            title="字幕字号"
                            style={{ width: 68 }}
                          />
                        </div>
                        <select aria-label="轻动效" value={cue.motion}
                          onChange={e => {
                            pushUndoSnapshot();
                            updateCueField(idx, { motion:e.target.value });
                          }}>
                          {[...new Set([orig?.motion, cue.motion])].filter(m => m && !["stagger", "underline", "breathe", "still", "fade"].includes(m))
                            .map(m => <option value={m} key={m}>原动效 · {m}</option>)}
                          <option value="still">静止</option>
                          <option value="fade">淡入</option>
                          <option value="stagger">双行错拍大字</option>
                          <option value="underline">金线划重点</option>
                          <option value="breathe">轻推呼吸 · 1.04×</option>
                        </select>
                          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                            <textarea rows={2} aria-label="特效文字"
                              value={cue.upper}
                              onFocus={pushUndoSnapshot}
                              onChange={(e) => updateCueField(idx, { upper: e.target.value })}
                              placeholder="上方卡片/校徽文字"
                              style={{ flex: 1 }}
                            />
                            {cue.upper && <button
                              type="button"
                              className="button small ghost"
                              onClick={() => {
                                pushUndoSnapshot();
                                updateCueField(idx, { upper: "" });
                              }}
                            >
                              删卡片
                            </button>}
                          </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* TAB 2: Dedicated Cover Preview & Editor */}
              {tab === "cover" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div className="rev-card-block" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong>竖 3:4 & 横 4:3 双封面预览</strong>
                      <button type="button" className="button small ghost" onClick={restoreCoverSettings}>
                        还原封面设置
                      </button>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1.25fr", gap: 10, alignItems: "start" }}>
                      <div>
                        <small style={{ display: "block", marginBottom: 4, opacity: 0.72 }}>竖封面（3:4）</small>
                        {coverPortraitUrl ? (
                          <img
                            src={coverPortraitUrl}
                            alt="竖封面"
                            style={{ width: "100%", borderRadius: 10, border: "1px solid rgba(148,163,184,0.28)" }}
                          />
                        ) : (
                          <div style={{ padding: 24, textAlign: "center", background: "rgba(148,163,184,0.1)", borderRadius: 10, fontSize: 12 }}>
                            尚未生成竖封面
                          </div>
                        )}
                      </div>
                      <div>
                        <small style={{ display: "block", marginBottom: 4, opacity: 0.72 }}>横封面（4:3）</small>
                        {coverLandscapeUrl ? (
                          <img
                            src={coverLandscapeUrl}
                            alt="横封面"
                            style={{ width: "100%", borderRadius: 10, border: "1px solid rgba(148,163,184,0.28)" }}
                          />
                        ) : (
                          <div style={{ padding: 24, textAlign: "center", background: "rgba(148,163,184,0.1)", borderRadius: 10, fontSize: 12 }}>
                            尚未生成横封面
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="rev-card-block rev-portraits">
                    <strong>老师形象库 · {ctx.teacher_name}</strong>
                    <div className="rev-portrait-actions">
                      <button className={"button small " + (!portrait.portraitId ? "primary" : "ghost")}
                        onClick={() => setPortrait(p => ({...p, portraitId:""}))}>视频取帧</button>
                      <button className={"button small " + (portrait.portraitId?.startsWith("local:") ? "primary" : "ghost")}
                        onClick={async () => {
                          try {
                            const id = await window.workbench.chooseReviewPortrait(ctx.candidate_id);
                            if (id && selectedIdRef.current === ctx.candidate_id) setPortrait(p => ({...p, portraitId:id}));
                          } catch (e) { notify({kind:"error", text:String(e)}); }
                        }}>选本地图片</button>
                      <button className="button small secondary" disabled={!ctx.cover?.canStore || busy}
                        title="重出双封面并确认人像完整后，可保存当前透明 PNG"
                        onClick={async () => {
                          try {
                            const item = await window.workbench.storeReviewPortrait(ctx.candidate_id);
                            setCtx(old => old?.candidate_id === ctx.candidate_id && old.cover ? {...old,
                              cover:{...old.cover, portraits:[item, ...old.cover.portraits || []], libraryWarning:undefined}} : old);
                            notify({kind:"success", text:"已另存为该老师的新透明人像。"});
                          } catch (e) { notify({kind:"error", text:"保存失败，请检查共享盘的写入权限。" + String(e)}); }
                        }}>当前抠图存入形象库</button>
                    </div>
                    {ctx.cover?.portraits?.length ? <div className="rev-portrait-list">
                      {ctx.cover.portraits.map(item => <button key={item.id} type="button" title="使用这张库内人像"
                        aria-pressed={portrait.portraitId === item.id}
                        onClick={() => setPortrait(p => ({...p, portraitId:item.id}))}>
                        <img loading="lazy" src={item.url} alt="库内人像" />
                      </button>)}
                    </div> : <small>{ctx.cover?.libraryWarning || "该老师暂无库内人像。可选本地图片，重出双封面后再存入形象库。"}</small>}
                    {portrait.portraitId === "current" && <small>沿用上次双封面的透明人像</small>}
                    {ctx.cover?.portraitWarning && <small role="alert">{ctx.cover.portraitWarning}</small>}
                    {([
                      ["personScale","人物缩放",.65,1.4,.01,1],
                      ["personOffset","左右偏移",-240,240,2,0],
                      ["mainSizeDelta","主标题字号",-32,32,1,0],
                      ["subSizeDelta","副标题字号",-32,32,1,0],
                    ] as const).map(([key,label,min,max,step,def]) =>
                      <label key={key}>{label}
                        <input type="range" min={min} max={max} step={step} value={portrait[key] ?? def}
                          onChange={e => setPortrait({...portrait, [key]: Number(e.target.value)})}/>
                        <output>{key === "personScale" ? Math.round((portrait[key] ?? def)*100)+"%" : (portrait[key] ?? def)+" px"}</output>
                      </label>)}
                  </div>

                  {/* Cover Headline */}
                  <div className="rev-card-block" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <strong>封面主/副标题</strong>
                    <input
                      value={coverMain}
                      onChange={(e) => setCoverMain(e.target.value)}
                      placeholder="主标题（金色大字，建议 4–8 字）"
                    />
                    <input
                      value={coverSub}
                      onChange={(e) => setCoverSub(e.target.value)}
                      placeholder="副标题（白字棕描边，建议 4–7 字）"
                    />
                  </div>

                  {/* Beauty & Black Mask Opacity Sliders */}
                  <div className="rev-card-block" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span>老师封面自然美颜</span>
                        <strong>{Math.round(coverBeauty * 100)}%</strong>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={coverBeauty}
                        onChange={(e) => setCoverBeauty(Number(e.target.value))}
                      />
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span>底图黑色半透蒙版深度</span>
                        <strong>{Math.round(coverMaskOpacity * 100)}%</strong>
                      </div>
                      <input
                        type="range"
                        min={0.15}
                        max={0.78}
                        step={0.02}
                        value={coverMaskOpacity}
                        onChange={(e) => setCoverMaskOpacity(Number(e.target.value))}
                      />
                    </label>
                  </div>

                  {/* Candidate Speaker Frames */}
                  {ctx.cover && ctx.cover.candidates.length > 0 && (
                    <div className="rev-card-block" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <strong>切换老师表情帧（点击即选）</strong>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
                        {ctx.cover.candidates.map((cand, i) => (
                          <button
                            key={cand.file}
                            type="button"
                            onClick={() => {setCoverSelectedFrame(cand.file); setPortrait(p => ({...p, portraitId:""}));}}
                            style={{
                              padding: 2,
                              borderRadius: 8,
                              border:
                                coverSelectedFrame === cand.file
                                  ? "2.5px solid #2563EB"
                                  : "1px solid rgba(148,163,184,0.3)",
                              background: "transparent",
                              cursor: "pointer",
                              overflow: "hidden",
                            }}
                          >
                            <img
                              src={cand.url}
                              alt={`候选帧 ${i + 1}`}
                              style={{ width: "100%", height: 76, objectFit: "cover", borderRadius: 6, display: "block" }}
                            />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Real Photo Backdrop Picker from Shared Drive _素材库 */}
                  {ctx.available_backdrops && ctx.available_backdrops.length > 0 && (
                    <div className="rev-card-block" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <strong>切换实景底图（来自团队素材库）</strong>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                        {ctx.available_backdrops.map((bg) => (
                          <button
                            key={bg.id}
                            type="button"
                            onClick={() => setCoverBackdropPath(bg.filePath)}
                            style={{
                              padding: 4,
                              borderRadius: 8,
                              border:
                                coverBackdropPath === bg.filePath
                                  ? "2.5px solid #2563EB"
                                  : "1px solid rgba(148,163,184,0.3)",
                              background: "transparent",
                              cursor: "pointer",
                              textAlign: "left",
                            }}
                          >
                            <img
                              src={bg.previewUrl}
                              alt={bg.name}
                              style={{ width: "100%", height: 68, objectFit: "cover", borderRadius: 6, display: "block" }}
                            />
                            <div style={{ fontSize: 12, fontWeight: 600, marginTop: 4 }}>{bg.name}</div>
                            <div style={{ fontSize: 11, opacity: 0.7 }}>{bg.sourceLabel}</div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    className="button primary"
                    disabled={busy}
                    onClick={() => void handleRerenderCovers()}
                  >
                    {renderingCover ? "正在美颜抠图并重出双封面…" : "重出竖/横双封面"}
                  </button>
                </div>
              )}

              {/* TAB 3: Red-Box / Red-Circle Natural-Language Annotations (NO extra mosaic checkbox!) */}
              {tab === "annot" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div className="rev-card-block" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div className="rev-tool-row">
                      <button
                        type="button"
                        className={`button small ${drawMode === "rect" ? "primary" : "secondary"}`}
                        onClick={() => {
                          setLastDrawTool("rect");
                          setDrawMode("rect");
                        }}
                      >
                        拉红框
                      </button>
                      <button
                        type="button"
                        className={`button small ${drawMode === "circle" ? "primary" : "secondary"}`}
                        onClick={() => {
                          setLastDrawTool("circle");
                          setDrawMode("circle");
                        }}
                      >
                        画红圈
                      </button>
                      <button
                        type="button"
                        className={`button small ${drawMode === "drag" ? "primary" : "ghost"}`}
                        onClick={() => setDrawMode("drag")}
                      >
                        暂停画框
                      </button>
                      {draftBox && (
                        <button type="button" className="button small ghost" onClick={() => setDraftBox(null)}>
                          清当前框
                        </button>
                      )}
                    </div>
                    <small style={{ opacity: 0.78 }}>
                      直接框出画面区域并写大白话（如「全篇打细一点的码，不要太粗」），点下方重出成片会自动精准打码，无需额外勾选按钮。
                    </small>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {QUICK_COMMENTS.map((tip) => (
                        <button
                          key={tip}
                          type="button"
                          className="button small ghost"
                          onClick={() => setDraftComment(tip)}
                        >
                          {tip.slice(0, 12)}
                        </button>
                      ))}
                    </div>
                    <textarea
                      rows={3}
                      value={draftComment}
                      onChange={(e) => setDraftComment(e.target.value)}
                      placeholder="例如：这里全篇打细一点的码，不要太粗。要删字请直接在左下角逐字稿拖选删除。"
                    />
                    <button type="button" className="button primary" onClick={addAnnotation}>
                      添加到修改单
                    </button>
                  </div>

                  {annotations.map((ann, idx) => (
                    <div key={idx} className="rev-cap-card">
                      <div className="rev-cap-head">
                        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                          <span className="pub-code-pill">
                            #{idx + 1} · {formatSec(ann.t)}
                          </span>
                          {ann.box && isMosaicComment(ann.comment) && (
                            <span className="pub-pill ok">本地自动打码</span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="button small ghost"
                          onClick={() => removeAnnotation(idx)}
                        >
                          撤回
                        </button>
                      </div>
                      <p style={{ margin: 0 }}>{ann.comment}</p>
                    </div>
                  ))}
                </div>
              )}

              {/* TAB 4: Teacher Beauty Profile Manager */}
              {tab === "beauty" && (
                <div className="rev-beauty-panel">
                  {beautyProfile ? (
                    <div className="rev-card-block" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <div>
                          <strong>{beautyProfile.profile_name}</strong>
                          {beautyProfile.verified_notes && (
                            <small style={{ display: "block", opacity: 0.72 }}>{beautyProfile.verified_notes}</small>
                          )}
                        </div>
                        <div style={{ display: "flex", gap: 6 }}>
                          {beautyAdjustments.length > 0 && (
                            <button
                              type="button"
                              className="button small ghost"
                              onClick={() => {
                                pushUndoSnapshot();
                                setBeautyAdjustments([]);
                              }}
                            >
                              还原默认
                            </button>
                          )}
                          <button
                            type="button"
                            className="button small ghost"
                            onClick={() => setShowBeautyImport((v) => !v)}
                          >
                            {showBeautyImport ? "收起导入" : "粘贴导入参数"}
                          </button>
                        </div>
                      </div>

                      {showBeautyImport && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 10, borderRadius: 10, background: "rgba(148,163,184,0.1)" }}>
                          <small>直接粘贴从剪映抄出来的数值（如：磨皮22 美白25 瘦脸15 大眼10）：</small>
                          <textarea
                            rows={3}
                            value={beautyImportText}
                            onChange={(e) => setBeautyImportText(e.target.value)}
                            placeholder="例如：磨皮20 美白15 匀肤30 瘦脸12 大眼8 祛黑眼圈22 祛法令纹18"
                          />
                          <button
                            type="button"
                            className="button small primary"
                            onClick={() => void importBeautyFromPastedText()}
                          >
                            识别并保存为该老师底表
                          </button>
                        </div>
                      )}

                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px 14px" }}>
                        {BEAUTY_SLIDERS.map(({ key, label }) => {
                          const val = effectiveBeautyValue(key);
                          return (
                            <label key={key} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
                              <div style={{ display: "flex", justifyContent: "space-between" }}>
                                <span>{label}</span>
                                <strong style={{ fontVariantNumeric: "tabular-nums" }}>{val}</strong>
                              </div>
                              <input
                                type="range"
                                min={0}
                                max={100}
                                step={1}
                                value={val}
                                onChange={(e) => setBeautySliderValue(key, label, Number(e.target.value))}
                              />
                            </label>
                          );
                        })}
                      </div>

                      {beautyAdjustments.length > 0 && (
                        <button
                          type="button"
                          className="button small secondary"
                          onClick={() => void saveAdjustedAsDefaultProfile()}
                        >
                          存为「{currentTeacherName}」新默认底表
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="rev-card-block" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      <strong>还没有「{currentTeacherName}」的美颜底表</strong>
                      <small style={{ opacity: 0.78 }}>
                        选一套起始模板，或直接粘贴剪映里现成的美颜数值：
                      </small>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {(Object.entries(BEAUTY_STARTER_PRESETS) as Array<
                          ["male_natural" | "female_fresh" | "zeng_ref", (typeof BEAUTY_STARTER_PRESETS)["male_natural"]]
                        >).map(([key, item]) => (
                          <button
                            key={key}
                            type="button"
                            className="button secondary"
                            style={{ textAlign: "left", justifyContent: "space-between" }}
                            onClick={() => void createTeacherBeautyFromPreset(key)}
                          >
                            <span>{item.label}</span>
                            <small style={{ opacity: 0.72 }}>{item.desc}</small>
                          </button>
                        ))}
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 6, borderTop: "1px solid rgba(148,163,184,0.22)" }}>
                        <small style={{ fontWeight: 600 }}>或直接粘贴「{currentTeacherName}」现有的剪映美颜参数：</small>
                        <textarea
                          rows={3}
                          value={beautyImportText}
                          onChange={(e) => setBeautyImportText(e.target.value)}
                          placeholder="例如：磨皮20 美白15 瘦脸12 大眼8 祛黑眼圈22 祛法令纹18"
                        />
                        <button
                          type="button"
                          className="button primary"
                          onClick={() => void importBeautyFromPastedText()}
                        >
                          一键识别并建档
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer: Primary In-App 6s Re-Render + Secondary Async Jianying Draft */}
            <footer className="rev-footer" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {activeTask && (
                <div
                  className={`pub-banner ${activeTask.status === "failed" ? "error" : activeTask.status === "completed" ? "ok" : "warn"}`}
                  style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12.5 }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong>{activeTask.stage_label || "剪映草稿已就绪"}</strong>
                    {activeTask.draft_name && <span className="pub-code-pill">{activeTask.draft_name}</span>}
                  </div>
                  {activeTask.summary && <div>{activeTask.summary}</div>}
                  <div style={{ display: "flex", gap: 6 }}>
                    {activeTask.mode === "local_draft" && ctx.jianying_available && (
                      <button
                        type="button"
                        className="button small primary"
                        onClick={() =>
                          void window.workbench
                            .openInJianying(activeTask.draft_name || ctx.jianying_target.project_id)
                            .then((r) => notify({ kind: r.ok ? "success" : "error", text: r.message || "" }))
                        }
                      >
                        在剪映中打开
                      </button>
                    )}
                    {activeTask.prompt_text && (
                      <button
                        type="button"
                        className="button small secondary"
                        onClick={() => void copyPromptToClipboard()}
                      >
                        {copiedPrompt ? "已复制精修指令 ✓" : "复制精修指令"}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div style={{ display: "flex", gap: 8 }}>
                <button className="button small ghost" disabled={!ctx.video_path}
                  onClick={async () => {
                    if (ctx.video_path && !(await window.workbench.revealFileInFinder(ctx.video_path)).ok)
                      notify({kind:"error", text:"找不到成片，请重连共享盘后刷新片单。"});
                  }}>打开成片文件</button>
                <button
                  type="button"
                  className="button primary"
                  style={{ flex: 2 }}
                  disabled={busy || submitting}
                  onClick={() => void handleRerenderClip()}
                >
                  {rerendering
                    ? "正在重出成片…"
                    : `应用修改并重出成片${totalChangeCount > 0 ? ` (${totalChangeCount})` : ""}`}
                </button>
                <button
                  type="button"
                  className="button secondary"
                  style={{ flex: 1 }}
                  disabled={submitting || rerendering}
                  onClick={() => void handleSendToJianying()}
                  title="生成含独立可编辑字幕轨的剪映草稿（不再复制大文件卡死）"
                >
                  {submitting ? "生成中…" : "发到剪映精修"}
                </button>
              </div>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
