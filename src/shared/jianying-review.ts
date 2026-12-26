/**
 * 切片审阅台 × 剪映 MCP 协同契约（jianying-review-patch/v1）
 * 建议直接放入 Electron 切片工作台：src/shared/jianying-review.ts
 * 并在 src/preload/index.ts 中按现有 window.workbench.* 风格挂载下方 ReviewWorkbenchApi。
 */

/** 绑定的剪映草稿目标 */
export interface JianyingTargetRef {
  /** 剪映草稿名称（用于日志与人工核对） */
  project_name: string;
  /** 剪映工程 ID（由 list_projects / create_project / create_and_submit_task 返回） */
  project_id: string;
  /** 剪映时间线 ID（可选，多时间线草稿建议必填） */
  timeline_id?: string;
  /** 内部讲师唯一标识（如 "zeng"） */
  teacher_id?: string;
  /** 关联的美颜底表档名（如 "曾老师_默认精修档"） */
  teacher_beauty_profile?: string;
}

/** 文字直改项（顶部标题或单条字幕/标黄词） */
export type TextEditItem =
  | {
      scope: "title";
      field: "main" | "sub1" | "sub2";
      old_text: string;
      new_text: string;
    }
  | {
      scope: "caption";
      /** 从 0 开始的字幕句序号 */
      index: number;
      /** 起始时间（秒） */
      start: number;
      /** 结束时间（秒） */
      end: number;
      old_text: string;
      new_text: string;
      old_highlight: string;
      new_highlight: string;
    };

/** 波纹删除视频片段项（来自简易分段视频轨） */
export interface CutSegmentItem {
  /** segment = 整段镜头删除；range = 设起点/终点自定义区间删除 */
  kind: "segment" | "range";
  /** kind 为 segment 时的镜头序号（0-based） */
  index?: number;
  /** 起始时间（秒） */
  start: number;
  /** 结束时间（秒） */
  end: number;
  /** 原字幕摘要或 "自定义区间"，仅作人类可读提示 */
  text?: string;
}

/** 美颜参数数值调整项（由程序按固定底表换算成绝对数值后写入） */
export interface BeautyAdjustmentItem {
  /** 参数键名，对齐剪映面板项（如 "smooth" | "whiten" | "slim_face" 等） */
  param: keyof TeacherBeautyParams | string;
  /** 参数中文名（用于生成剪映指令） */
  label?: string;
  /** 调整前绝对值（0-100，或肤色档位序号） */
  old_value: number;
  /** 调整后绝对值（必须明确写出，禁止只发“再白点”） */
  new_value: number;
  /** 相对变化量（如 +8 / -8） */
  delta?: number;
  /** 来源：固定底表 / 相对微调预设 / 手动滑块 */
  source: "profile_default" | "relative_tweak" | "manual";
}

/** 画面归一化坐标框（0.0 ~ 1.0，相对视频实际渲染区域） */
export interface NormalizedBox {
  mode: "circle" | "rect";
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 画圈 / 自由文字修改意见 */
export interface VisualAnnotationItem {
  /** 批注所在时间点（秒） */
  t: number;
  /** 同事填写的修改意见 */
  comment: string;
  /** 若画了红圈/红框则带归一化坐标，纯文字意见为 null */
  box: NormalizedBox | null;
}

/** 审阅修改单主协议（约 1~2 KB，可直接落库、同步飞书或交由 Electron 主进程直调 jianying-mcp） */
export interface JianyingReviewPatchV1 {
  schema: "jianying-review-patch/v1";
  exported_at: string;
  /** 切片台内部候选片段 ID（嵌入切片台后必填，用于自动回写状态） */
  candidate_id?: string;
  jianying_target: JianyingTargetRef;
  text_edits: TextEditItem[];
  cut_segments: CutSegmentItem[];
  /** 可选：美颜调整记录（若未改美颜可省略或为空数组） */
  beauty_adjustments?: BeautyAdjustmentItem[];
  visual_annotations: VisualAnnotationItem[];
  /** 自动暂存的审阅工程状态（含自由画板/梯队榜/打码/文字微调），重开或重装后无损恢复 */
  saved_project?: ReviewEditableProject | null;
  /** 自动暂存的美颜参数 */
  saved_beauty_params?: TeacherBeautyParams | null;
  /** 自动暂存的 AI 改片对话记录 */
  saved_chat?: ReviewAiChatTurn[];
}

/** 剪映 12.0.0 美颜参数（0~100 滑块 + 肤色档位 + 脸型开关/子项预留） */
export interface TeacherBeautyParams {
  // === 以下 9 项已在剪映 12.0.0 真机实测确认写入生效 ===
  /** 磨皮（0~100） */
  smooth: number;
  /** 美白（0~100） */
  whiten: number;
  /** 匀肤（0~100，VIP 项） */
  even_skin: number;
  /** 丰盈（0~100，VIP 项） */
  plump: number;
  /** 祛斑祛痘（0~100，VIP 项） */
  remove_blemish: number;
  /** 祛法令纹（0~100，VIP 项） */
  remove_nasolabial: number;
  /** 祛黑眼圈（0~100，VIP 项） */
  remove_dark_circles: number;
  /** 肤色档位索引（0=关，1起按剪映面板从左到右序号，实测第 2 档生效） */
  skin_tone_preset: number;
  /** 肤色冷暖（-50~50，实测 0 生效） */
  skin_tone_temp: number;
  /** 肤色程度（0~100，实测 60 生效） */
  skin_tone_intensity: number;
  /** 脸型总开关（已实测开启勾选生效） */
  face_shape_enabled: boolean;

  // === 以下脸型子滑块为预留字段，首次接入时请用真机草稿实测一次数值写入 ===
  /** 瘦脸（0~100） */
  slim_face?: number;
  /** 大眼（0~100） */
  big_eye?: number;
  /** 下颌/小脸（0~100，待实测） */
  jawline?: number;
  /** 下巴（-50~50，待实测） */
  chin?: number;
  /** 小头（0~100，待实测） */
  head_size?: number;
}

/** “再白点儿 / 脸再小点儿”相对微调步进表 */
export interface BeautyTweakSteps {
  whiten_more: number;
  whiten_less: number;
  smooth_more: number;
  smooth_less: number;
  slim_face_more: number;
  slim_face_less: number;
}

/** 老师固定美颜底表 */
export interface TeacherBeautyProfile {
  teacher_id: string;
  teacher_name: string;
  profile_name: string;
  updated_at: string;
  /** 哪些字段已实测验证、哪些待补测 */
  verified_notes?: string;
  params: TeacherBeautyParams;
  tweak_steps: BeautyTweakSteps;
}

/** 嵌入切片台后：审阅页初始化上下文（替代原型中的手动选择视频/字幕/草稿弹窗） */
export interface ReviewWordTiming {
  text: string;
  startSec: number;
  endSec: number;
}

export interface ReviewAssetSourceItem {
  kind: "backdrop" | "crest" | "logo" | "font" | "sfx";
  name: string;
  filePath: string;
  source: "shared_drive" | "local_cache" | "builtin";
  sourceLabel: string;
}

export interface ReviewBackdropOption {
  id: string;
  name: string;
  category: string;
  filePath: string;
  source: "shared_drive" | "local_cache" | "builtin";
  sourceLabel: string;
  previewUrl: string;
}

export interface ReviewJob {
  candidateId: string;
  kind: "clip" | "cover";
  state: "running" | "done" | "failed";
  message: string;
  startedAt: number;
  finishedAt?: number;
  elapsedSec: number;
}

export interface PortraitControls {
  personScale?: number;
  personOffset?: number;
  mainSizeDelta?: number;
  subSizeDelta?: number;
  portraitId?: string;
}

export interface ReviewMosaicBox {
  id?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  startSec?: number;
  endSec?: number;
  strength: "fine" | "medium" | "coarse";
  mode: "mosaic" | "blur";
  label?: string;
}

export interface ReviewSidebarRail {
  title?: string;
  startCueId: number;
  items: Array<{ code: string; name: string; sub?: string }>;
}

/** 胸前中下方（字幕上方）多行分级梯队榜单：支持 12~20 所学校按梯队分行，讲到哪一行自动高亮跳动 */
export interface ReviewTierBoard {
  title?: string;
  startCueId: number;
  /** 可选自定义垂直中心/底边锚点（默认 1390，稳压字幕上方不挡脸） */
  y?: number;
  rows: Array<{
    tier: string;
    items: string[];
  }>;
}

export interface ReviewCoverState extends PortraitControls {
  portraits?: Array<{id: string; url: string}>;
  portraitWarning?: string;
  libraryWarning?: string;
  canStore?: boolean;
  cutoutUrl?: string;
  portraitUrl?: string;
  landscapeUrl?: string;
  portraitPath?: string;
  landscapePath?: string;
  mainHeadline: string;
  subHeadline: string;
  beautyStrength: number;
  maskOpacity: number;
  backdropPath: string;
  backdropName: string;
  backdropSource?: "shared_drive" | "local_cache" | "builtin";
  backdropSourceLabel?: string;
  selectedFrameFile: string;
  candidates: Array<{ file: string; url: string }>;
}

export interface ReviewEditableCue {
  id: number;
  start: number;
  stop: number;
  end: number;
  raw: string;
  upper: string;
  caption: string;
  style: string;
  motion: string;
  cardContinued?: boolean;
  layout?: "lower_card" | "pip_full";
  pipCorner?: "bottom-right" | "top-right";
  stepCues?: number[];
  railActive?: number[];
  railBadges?: Record<string, string>;
  /** 胸前分级梯队榜当前正在讲的梯队行序号（0-based，讲哪级亮哪级） */
  tierActive?: number;
  second?: number;
  x: number;
  y: number;
  size: number;
  ux: number;
  uy: number;
  us: number;
  highlight: string;
  delay: number;
  zoom: number;
}

/** AI 万能自由画板图层（HTML/CSS/SVG 离线安全渲染，预览与 MP4 导出 100% 同源一致） */
export interface ReviewCustomLayer {
  id: string;
  label: string;
  startSec: number;
  endSec: number;
  html: string;
  css?: string;
  timeline?: Array<{
    cueIds?: number[];
    startSec?: number;
    endSec?: number;
    activeStep: string;
  }>;
}

/** 真实全屏底幕＋老师真人小窗画中画配置（预览与导出 100% 同源缩放真人视频，绝不画空黑框） */
export interface ReviewVideoPipConfig {
  enabled: boolean;
  /** 底幕风格：flowing_dark（流光暗夜渐变）｜starfield（微星光黑幕）｜pure_black（纯黑） */
  backdrop: "flowing_dark" | "starfield" | "pure_black";
  /** 老师真人小窗在 1080×1920 画面上的归一化位置与尺寸（0..1） */
  x: number;
  y: number;
  w: number;
  h: number;
  startSec?: number;
  endSec?: number;
  borderColor?: string;
  borderRadius?: number;
}

export interface ReviewEditableProject {
  version: number;
  duration: number;
  fps: string;
  blackBandMode: boolean;
  fontFamily: "puhuiti" | "default" | "douyin";
  title: string[];
  topTitle: {
    main: string;
    sub: string;
    x: number;
    yMain: number;
    ySub: number;
    sizeMain: number;
    sizeSub: number;
    visible: boolean;
  };
  sidebar?: ReviewSidebarRail;
  tierBoard?: ReviewTierBoard;
  customLayers?: ReviewCustomLayer[];
  videoPip?: ReviewVideoPipConfig | null;
  mosaicBoxes?: ReviewMosaicBox[];
  beautyParams?: TeacherBeautyParams | null;
  fonts: Record<string, string>;
  logos: Record<string, string>;
  assetSources: ReviewAssetSourceItem[];
  sharedDriveWarning?: string;
  revision: number;
  cues: ReviewEditableCue[];
}

export interface ReviewContext {
  candidate_id: string;
  /** 当前视频出镜老师名（用于无美颜底表时一键建档） */
  teacher_name?: string;
  /** 主进程提供的本地可播放预览路径或自定义协议 URL */
  video_url: string;
  video_path?: string;
  schoolNames?: string[];
  /** 本机静态资源目录基址（用于审阅页 100% 同款加载 147 枚校徽、字体与企业 Logo） */
  assets_base_url?: string;
  assets_token?: string;
  /** 离线 468 点人脸网格资源基址（供审阅页实时纯人脸美颜使用，零联网） */
  face_mesh_base_url?: string;
  face_mesh_token?: string;
  /** 共享盘/本地真实企业 Logo 名称 → HTTP 预览地址 */
  logo_urls?: Record<string, string>;
  /** 若存在未烧字的干净底片，提供给画布实时交互叠加预览（已本机缓存防掉盘） */
  base_video_url?: string;
  /** 本条成片是否支持审阅台内直接拖拽/重出成片 */
  has_editable_layers?: boolean;
  editable_project?: ReviewEditableProject | null;
  word_timings?: ReviewWordTiming[];
  cover?: ReviewCoverState | null;
  available_backdrops?: ReviewBackdropOption[];
  asset_sources?: ReviewAssetSourceItem[];
  shared_drive_warning?: string;
  top_title: { main: string; sub1: string; sub2: string };
  duration: number;
  captions: Array<{ start: number; end: number; text: string; highlight?: string }>;
  jianying_target: JianyingTargetRef;
  teacher_beauty_profile?: TeacherBeautyProfile | null;
  /** 上次未提交的审阅暂存（替代 localStorage） */
  draft_patch?: JianyingReviewPatchV1 | null;
  /** 本条最近一次提交剪映/剪辑机的真实状态（刷新或重开页面仍可见） */
  latest_task?: PollJianyingTaskResult | null;
  /** 当前机器是否已就绪剪映 12.0.0 客户端 */
  jianying_available: boolean;
}

export interface RerenderReviewClipInput {
  candidate_id: string;
  video_path?: string;
  project: ReviewEditableProject;
  cut_segments: CutSegmentItem[];
  visual_annotations: VisualAnnotationItem[];
  beauty_params?: TeacherBeautyParams | null;
}

export interface ReviewAiReferenceImage {
  /** Base64 Data URL（image/jpeg;base64,...），自动压缩至 <=1024px 防卡顿 */
  dataUrl: string;
  name?: string;
}

export interface ReviewAiChatTurn {
  role: "user" | "assistant";
  content: string;
  images?: ReviewAiReferenceImage[];
}

export interface ReviewAiEditInput {
  candidate_id: string;
  message: string;
  history: ReviewAiChatTurn[];
  currentTime: number;
  selectedBox?: NormalizedBox | null;
  referenceImages?: ReviewAiReferenceImage[];
  project: ReviewEditableProject;
  cut_segments: CutSegmentItem[];
  beauty_params?: TeacherBeautyParams | null;
}

export interface ReviewAiEditResult {
  ok: boolean;
  reply: string;
  summary?: string;
  appliedCount: number;
  /** 本轮 AI 改动最早出现的秒数，供左侧播放器自动跳转定位给用户看 */
  firstChangedTime?: number;
  project: ReviewEditableProject;
  cut_segments: CutSegmentItem[];
  beauty_params?: TeacherBeautyParams | null;
}

export interface PreviewCoverCutoutInput {
  candidate_id: string;
  video_path?: string;
  selectedFrameFile?: string;
  portraitId?: string;
  beautyStrength?: number;
}

export interface PreviewCoverCutoutResult {
  ok: boolean;
  cutoutUrl: string;
  portraitWarning?: string;
}

export interface ApplyJianyingBeautyInput {
  candidate_id: string;
  video_path?: string;
  teacher_name?: string;
  beauty_params: TeacherBeautyParams;
  project: ReviewEditableProject;
  cut_segments?: CutSegmentItem[];
}

export interface JianyingBeautyJobStatus {
  ok: boolean;
  candidate_id: string;
  mode: "local_mcp" | "remote_queue" | "unavailable";
  status: "idle" | "queued" | "running" | "done" | "failed" | "needs_upgrade";
  message: string;
  updated_at?: string;
  job_id?: string;
}

export interface BeautyWorkerState {
  enabled: boolean;
  mcpInstalled: boolean;
  jianyingInstalled: boolean;
  busy: boolean;
  lastMessage?: string;
  processedCount: number;
}

export interface RerenderReviewClipResult {
  ok: boolean;
  duration_sec: number;
  elapsed_sec: number;
  applied_mosaic_count: number;
  applied_cut_count: number;
  message: string;
}

export interface RerenderReviewCoversInput extends PortraitControls {
  candidate_id: string;
  video_path?: string;
  mainHeadline: string;
  subHeadline: string;
  beautyStrength: number;
  maskOpacity: number;
  backdropPath: string;
  selectedFrameFile: string;
}

export interface RerenderReviewCoversResult {
  canStore?: boolean;
  portraitWarning?: string;
  portraitId?: string;
  ok: boolean;
  elapsed_sec: number;
  portraitUrl: string;
  landscapeUrl: string;
  message: string;
}

/** 剪映客户端就绪状态（映射 get_jianying_state({ kind: "editor" })） */
export interface JianyingClientStatus {
  available: boolean;
  /** 工程已打开且就绪 */
  ready: boolean;
  /** 剪映 Agent 消息入口就绪 */
  agent_ready: boolean;
  /** 客户端会话列表探测成功（提交组合修改任务应等待此项为 true） */
  agent_session_ready: boolean;
  logged_in?: boolean;
  reason?: string;
}

/** 提交修改到剪映的回执 */
export interface SubmitJianyingResult {
  ok: boolean;
  /** 幂等请求编号（重试必须沿用同一 request_id） */
  request_id: string;
  task_id?: string;
  project_id?: string;
  mode?: "local_draft" | "local_mcp" | "remote_queue";
  draft_name?: string;
  draft_path?: string;
  prompt_text?: string;
  stage_label?: string;
  status: "queued" | "running" | "needs_user_action" | "completed" | "failed" | "cancelled";
  /** 若需展示登录/积分/交互卡片，透传原始提示信息 */
  message?: string;
  raw_card?: unknown;
}

/** 轮询剪映任务进度（映射 get_task({ kind: "editor", ... })） */
export interface PollJianyingTaskInput {
  task_id: string;
  cursor?: number;
  sync_token?: string;
  wait_seconds?: number;
}

export interface PollJianyingTaskResult {
  task_id: string;
  status: "pending" | "running" | "needs_user_action" | "completed" | "failed" | "cancelled";
  mode?: "local_draft" | "local_mcp" | "remote_queue";
  stage_label?: string;
  draft_name?: string;
  draft_path?: string;
  prompt_text?: string;
  updated_at?: string;
  cursor?: number;
  sync_token?: string;
  /** 建议下次轮询等待秒数（来自 MCP heartbeat） */
  heartbeat_seconds?: number;
  /** 最新回复摘要 */
  summary?: string;
  /** 权益/登录/交互卡片（前端原样渲染给用户，勿自动吞掉） */
  card_presentation?: unknown;
  failure?: { code?: string; message?: string };
}

/**
 * 建议新增到 Electron src/preload/index.ts（window.workbench）与 src/main/index.ts 的 IPC 方法。
 * 嵌入切片台后，渲染层统一通过这些 IPC 自动读写，去掉所有手动复制 JSON / 下载文件 / 手输草稿 ID 操作。
 */
export interface ReviewWorkbenchApi {
  /** 1. 根据 candidateId 自动读取视频、字幕、绑定草稿、老师美颜底表和未提交草稿 */
  getReviewContext: (candidateId: string) => Promise<ReviewContext>;
  /** 2. 自动防抖保存审阅草稿到本地数据库（替代原型 localStorage） */
  saveReviewDraft: (patch: JianyingReviewPatchV1) => Promise<{ ok: boolean; saved_at: string }>;
  /** 3. 检查本机剪映客户端与 Agent 是否就绪 */
  getJianyingStatus: () => Promise<JianyingClientStatus>;
  /** 4. 主进程直接调用 jianying-mcp 提交修改单（无须同事手动复制粘贴） */
  submitReviewToJianying: (input: {
    patch: JianyingReviewPatchV1;
    request_id: string;
    /** 固定使用本地 1080x1920 规范，且默认停在草稿不自动导出成片 */
    export_after_edit?: false;
    /** 可选：校徽 PNG / 音效等本地素材绝对路径（每批最多 10 个） */
    attachment_paths?: string[];
  }) => Promise<SubmitJianyingResult>;
  /** 5. 按 heartbeat 轮询原任务状态 */
  pollJianyingTask: (input: PollJianyingTaskInput) => Promise<PollJianyingTaskResult>;
  /** 6. 在本机剪映客户端直接打开对应草稿（用于终审或导出） */
  openInJianying: (projectId: string) => Promise<{ ok: boolean; message?: string }>;
  /** 7. 读取全部老师固定美颜底表 */
  listTeacherBeautyProfiles: () => Promise<TeacherBeautyProfile[]>;
  /** 8. 新增或更新某位老师的固定美颜底表（支持“连续微调后一键存为新底表”） */
  saveTeacherBeautyProfile: (profile: TeacherBeautyProfile) => Promise<TeacherBeautyProfile>;
  /** 9. 无剪映电脑降级路径：自动把 1-2 KB patch 同步到共享目录 / 飞书协同表，派给剪辑机执行 */
  syncPatchToEditMachine: (patch: JianyingReviewPatchV1) => Promise<{
    ok: boolean;
    sync_target?: string;
    message?: string;
  }>;
}
