export type PublisherPlatform =
  | "douyin"
  | "tencent"
  | "xiaohongshu"
  | "kuaishou"
  | "bilibili";

export const PUBLISHER_PLATFORM_LABELS: Record<PublisherPlatform, string> = {
  douyin: "抖音",
  tencent: "视频号",
  xiaohongshu: "小红书",
  kuaishou: "快手",
  bilibili: "B站",
};

export interface PublisherBrowserAvailability {
  id: string;
  label: string;
  available: boolean;
  path?: string;
}

export interface PublisherTeacherView {
  id: string;
  name: string;
  defaultPlatforms?: PublisherPlatform[];
}

export interface PublisherAccountView {
  id: string;
  teacherId: string;
  platform: PublisherPlatform;
  label: string;
  status: "unconnected" | "connected" | "bound";
  browserEnvironmentId?: string;
  binding?: {
    source?: string;
    environmentId?: string;
    platformAccountId?: string;
    displayName?: string;
    revision?: number;
    boundAt?: string;
  };
}

export interface PublisherBrowserSessionView {
  accountId: string;
  environmentId?: string;
  platform: PublisherPlatform;
  state: string;
  message: string;
  windowOpen: boolean;
  checkedAt?: string | null;
  candidate?: {
    platformAccountId?: string;
    displayName?: string;
  };
  expiresAt?: string;
}

export interface PublisherCheckView {
  accountId: string;
  state: string;
  message: string;
  pending?: boolean;
}

export interface MatchedMediaFiles {
  folderPath?: string;
  videoPath?: string;
  videoName?: string;
  videoSize?: number;
  landscapeCoverPath?: string;
  landscapeCoverName?: string;
  portraitCoverPath?: string;
  portraitCoverName?: string;
  matchedBy?: "relative_path" | "content_code" | "clip_uid" | "title" | "manual";
}

export interface SchedulePublishItem {
  recordId: string;
  clipUid: string;
  contentCode: string;
  teacher: string;
  title: string;
  description: string;
  transcript: string;
  tags: string[];
  publishTimeMs?: number;
  publishTimeLabel: string;
  scheduleStatus: string;
  clipProgress: string;
  douyinStatus: string;
  tencentStatus: string;
  xhsStatus: string;
  douyinWorkId: string;
  tencentWorkId: string;
  docUrl: string;
  relativePathHint: string;
  legacyLocalDir: string;
  isPlaceholderSlot: boolean;
  isDueTodayMissingMedia: boolean;
  media: MatchedMediaFiles;
}

export interface PublisherRunView {
  id: string;
  requestId?: string;
  batchId?: string;
  platform: PublisherPlatform;
  accountId: string;
  teacherId?: string;
  status: string;
  progress?: number;
  detail?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  schedule?: { mode: "immediate" | "scheduled"; at: string; timeZone: string };
  recordId?: string;
  clipUid?: string;
  contentCode?: string;
  title?: string;
  workId?: string;
  workUrl?: string;
  events: Array<{ at: string; status?: string; message: string }>;
}

export interface PublisherStateSnapshot {
  shareRootPath: string;
  shareRootExists: boolean;
  shareRemoteUrl?: string;
  shareStatus?: import("./types").ShareConnectionStatus;
  browserAvailability: PublisherBrowserAvailability[];
  teachers: PublisherTeacherView[];
  accounts: PublisherAccountView[];
  browserSessions: Record<string, PublisherBrowserSessionView>;
  browserChecks: Record<string, PublisherCheckView>;
  runs: PublisherRunView[];
  scheduleItems: SchedulePublishItem[];
  commonTagsByTeacher: Record<string, string[]>;
  lastSyncedAt?: string;
  lastError?: string;
  feishuConnected: boolean;
}

export interface GeneratedPublishCopy {
  description: string;
  tags: string[];
  source: "ai" | "fallback";
}

export interface ReserveSlotsRequest {
  teacher: string;
  count: number;
}

export interface DueSlotActionRequest {
  recordId: string;
  action: "defer_1d" | "mark_urgent" | "cancel_slot";
}

export type AutoProductionTemplateId =
  | "black_gold"
  | "navy_list"
  | "split_card"
  | "clean";

export type AutoProductionFramingPreset =
  | "standard"
  | "trim_right_poster"
  | "clean_full";

export interface AutoProductionRequest {
  jobId: string;
  clipId: string;
  templateId: AutoProductionTemplateId;
  framingPreset?: AutoProductionFramingPreset;
  headline?: string;
  subHeadline?: string;
  localSourcePath?: string;
  contentCode?: string;
}

export interface AutoProductionProgress {
  stage:
    | "resolving"
    | "prefetching"
    | "cutting"
    | "planning"
    | "rendering"
    | "covers"
    | "saving";
  percent: number;
  message: string;
}

export interface AutoProductionResult {
  outputDir: string;
  relativeDir?: string;
  videoPath: string;
  portraitCoverPath: string;
  landscapeCoverPath: string;
  srtPath: string;
  durationSec: number;
  usedFallbackLocalSource: boolean;
  syncedFeishuNote?: string;
  assetUsageSummary?: string;
}

export type AutoProductionTaskStatus =
  | "queued"
  | "running"
  | "done"
  | "failed"
  | "canceled";

export interface AutoProductionTaskItem {
  id: string;
  jobId: string;
  clipId: string;
  title: string;
  teacher: string;
  templateId: AutoProductionTemplateId;
  status: AutoProductionTaskStatus;
  percent: number;
  message: string;
  createdAt: string;
  updatedAt: string;
  result?: AutoProductionResult;
  error?: string;
}

export interface StartPublishRequest {
  recordId: string;
  clipUid: string;
  contentCode: string;
  teacherName: string;
  title: string;
  description: string;
  tags: string[];
  videoPath: string;
  landscapeCoverPath?: string;
  portraitCoverPath?: string;
  platforms: PublisherPlatform[];
  accountIds: Partial<Record<PublisherPlatform, string>>;
  scheduleMode: "immediate" | "scheduled";
  scheduleAt: string;
  douyinVisibility: "public" | "self";
}

export interface DownloadClipResult {
  canceled: boolean;
  folderPath?: string;
  copiedFiles: string[];
}

export function formatBeijingDateTimeInput(ms: number): string {
  const d = new Date(ms + 8 * 3600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function defaultTestScheduleAt(nowMs = Date.now()): string {
  const shifted = new Date(nowMs + 8 * 3600_000);
  const y = shifted.getUTCFullYear();
  const m = shifted.getUTCMonth();
  const d = shifted.getUTCDate();
  const today1830 = Date.UTC(y, m, d, 18 - 8, 30, 0);
  // Douyin requires >= 2h + 30m prepare margin.
  if (today1830 >= nowMs + 150 * 60_000) {
    return formatBeijingDateTimeInput(today1830);
  }
  const tomorrow1830 = Date.UTC(y, m, d + 1, 18 - 8, 30, 0);
  return formatBeijingDateTimeInput(tomorrow1830);
}
