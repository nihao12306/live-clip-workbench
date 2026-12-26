export type Platform = "douyin" | "wechat_channels" | "xiaohongshu";

export type TaskStatus =
  | "queued"
  | "paused"
  | "imported"
  | "validating"
  | "analyzing"
  | "generating_candidates"
  | "generating_previews"
  | "awaiting_review"
  | "rendering"
  | "exported"
  | "failed";

export type ReviewDecision = "pending" | "approved" | "rejected";

export type RejectionReason =
  | "not_debatable"
  | "incomplete"
  | "off_brand"
  | "duplicate"
  | "high_risk"
  | "rough_edit";

export type RiskLevel = "none" | "medium" | "high";

export interface CropPreset {
  topPercent: number;
  rightPercent: number;
  bottomPercent: number;
  leftPercent: number;
}

export interface SubtitleTemplate {
  fontFamily: string;
  fontSize: number;
  primaryColor: string;
  highlightColor: string;
  outlineColor: string;
  bottomMargin: number;
}

export interface SafeAreaPreset {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface SamplePerformance {
  path: string;
  platform?: Platform;
  views?: number;
  completionRate?: number;
  likes?: number;
  comments?: number;
  shares?: number;
}

export type SampleLearningSource =
  | "sidecar_transcript"
  | "embedded_subtitle"
  | "local_whisper"
  | "manual"
  | "unavailable";

export interface SampleLearningItem {
  path: string;
  source: SampleLearningSource;
  status: "learned" | "skipped" | "failed";
  textLength: number;
  message?: string;
}

/**
 * A compact, explainable style/content profile derived from sample text.
 * It contains patterns rather than copied sample wording or sample facts.
 */
export interface SampleLearningProfile {
  version: 1;
  generatedAt: string;
  sampleCount: number;
  learnedSampleCount: number;
  summary: string;
  hookPatterns: string[];
  structurePatterns: string[];
  audienceSignals: string[];
  evidenceSignals: string[];
  toneSignals: string[];
  recommendationPatterns: string[];
  avoidPatterns: string[];
  performanceSignals: string[];
}

export interface SampleLearningState {
  learnedAt: string;
  model: string;
  transcriptChars: number;
  items: SampleLearningItem[];
  profile?: SampleLearningProfile;
}

export interface SampleLearningReport {
  accountId: string;
  state: SampleLearningState;
  transcript: string;
}

export interface AccountProfile {
  id: string;
  name: string;
  aliases?: string[];
  vertical: string;
  audience: string;
  persona: string;
  stance: string;
  forbiddenTopics: string[];
  sensitiveWords: string[];
  preferenceSummary: string;
  samplePaths: string[];
  sampleProfiles?: SamplePerformance[];
  /**
   * Optional text extracted or pasted from representative samples. DeepSeek
   * receives this as style/content reference only; it must never reuse the
   * sample's wording or segment ids in a new clip.
   */
  sampleTranscript?: string;
  /** Local sample-learning audit: what was read and by which local source. */
  sampleLearning?: SampleLearningState;
  /**
   * Account-specific topic selection rules. Kept synced with ruleConfig for compatibility.
   */
  selectionPrinciples?: string;
  /** Structured teacher rules, short examples, upgrade proposals & version history (Module 3). */
  ruleConfig?: import("./teacher-rules").TeacherRuleConfig;
  fillerWords?: string[];
  platformSafeAreas?: Partial<Record<Platform, SafeAreaPreset>>;
  subtitleTemplate: SubtitleTemplate;
  cropPreset: CropPreset;
  introPath?: string;
  outroPath?: string;
  logoPath?: string;
  musicPath?: string;
  coverTemplate: "bold" | "clean" | "academic";
  minClipSeconds: number;
  maxClipSeconds: number;
  createdAt: string;
  updatedAt: string;
}

export interface TranscriptSegment {
  id: string;
  start: number;
  end: number;
  text: string;
  confidence: "source" | "estimated";
  /** Granularity of the timestamp carried by this transcript cue. */
  timingPrecision?: "word" | "sentence" | "estimated";
}

/** A source word/token with an absolute media timestamp. */
export interface TranscriptWordTiming {
  start: number;
  end: number;
  text: string;
  probability?: number;
}

export interface EditSegment {
  id: string;
  sourceStart: number;
  sourceEnd: number;
  text: string;
  topicId: string;
  order: number;
  /** Multiple pieces from one edited subtitle unit share this preview group. */
  subtitleGroupId?: string;
  /** Stable logical subtitle unit assigned during subtitle/audio sync. */
  subtitleUnitIndex?: number;
  /** Whether both audible cut edges came from word/token timestamps. */
  timingPrecision?: "word" | "estimated";
}

export interface TopicContextSegment {
  id: string;
  sourceStart: number;
  sourceEnd: number;
  text: string;
  confidence: "source" | "estimated";
  timingPrecision?: "word" | "sentence" | "estimated";
  relation: "before" | "selected" | "after";
  included: boolean;
}

export interface RiskFlag {
  type:
    | "platform"
    | "misleading"
    | "context"
    | "fact"
    | "minor"
    | "education_claim";
  level: RiskLevel;
  reason: string;
  contextBefore: string;
  contextAfter: string;
  acknowledged: boolean;
}

export interface RenderPlan {
  version: 1;
  sourceVideoPath: string;
  segments: EditSegment[];
  hookText: string;
  title: string;
  subtitleText: string;
  cropPreset: CropPreset;
  subtitleTemplate: SubtitleTemplate;
  transitionSeconds: number;
  templateVersion: string;
  overlayPreset?: OverlayPreset;
  effectPreset?: EffectPreset;
  platformSafeAreas?: Partial<Record<Platform, SafeAreaPreset>>;
}

/** A persisted snapshot of the editable parts of a candidate. */
export interface CandidateEditVersion {
  version: number;
  savedAt: string;
  label: string;
  title: string;
  hookText: string;
  transcriptText: string;
  duration: number;
  contextSegments?: TopicContextSegment[];
  renderPlan: RenderPlan;
}

export interface EffectPreset {
  name: "light";
  pushInPercent: number;
  transitionSeconds: number;
}

export interface OverlayPreset {
  topPercent: number;
  heightPercent: number;
  color: string;
  confidence: number;
}

export interface Candidate {
  id: string;
  taskId: string;
  rank: number;
  tier: "featured" | "more";
  topicId: string;
  title: string;
  hookText: string;
  transcriptText: string;
  duration: number;
  previewPath?: string;
  /** Fingerprint of the render plan used to create previewPath. */
  previewPlanFingerprint?: string;
  /** Last preview error for the current render plan, if any. */
  previewError?: string;
  /** Original transcript cues around the selected topic for human comparison and extension. */
  contextSegments?: TopicContextSegment[];
  /** Cached absolute word timings used for safe in-sentence subtitle edits. */
  wordTimings?: TranscriptWordTiming[];
  /** Saved edit snapshots used by the review page's undo/history controls. */
  editHistory?: CandidateEditVersion[];
  originalRenderPlan?: RenderPlan;
  renderPlan: RenderPlan;
  riskFlags: RiskFlag[];
  decision: ReviewDecision;
  rejectionReason?: RejectionReason;
  rejectionNote?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ClipTask {
  id: string;
  accountId: string;
  name: string;
  sourceType: "link" | "file";
  sourceUrl?: string;
  sourceVideoPath?: string;
  transcriptPath?: string;
  transcriptConfidence?: "source" | "estimated";
  status: TaskStatus;
  progress: number;
  statusMessage: string;
  duration?: number;
  overlayPreset?: OverlayPreset;
  checkpoint?: TaskCheckpoint;
  exportCheckpoint?: {
    candidateId: string;
    outputDirectory: string;
    completedPlatforms: Platform[];
  };
  error?: string;
  workDir: string;
  createdAt: string;
  updatedAt: string;
}

export type TaskCheckpointStage =
  | "none"
  | "validated"
  | "analyzed"
  | "candidates"
  | "previews";

export interface TaskCheckpoint {
  stage: TaskCheckpointStage;
  normalizedTranscriptPath?: string;
  modelCandidates?: ModelCandidate[];
  modelCall?: ModelCallInfo;
  candidateIds?: string[];
  previewIds?: string[];
  updatedAt: string;
}

export interface PlatformPackage {
  platform: Platform;
  videoPath: string;
  coverPath: string;
  title: string;
  body: string;
  hashtags: string[];
  pinnedComment: string;
  metadataPath: string;
}

export interface FeedbackRecord {
  id: string;
  accountId: string;
  taskId: string;
  candidateId: string;
  decision: Exclude<ReviewDecision, "pending">;
  rejectionReason?: RejectionReason;
  note?: string;
  originalPlan: RenderPlan;
  finalPlan: RenderPlan;
  createdAt: string;
}

export interface PerformanceRecord {
  id: string;
  accountId: string;
  candidateId: string;
  platform: Platform;
  publishedAt: string;
  publicationUrl: string;
  window: "published" | "day3" | "day7";
  views: number;
  completionRate: number;
  likes: number;
  comments: number;
  shares: number;
  relativeScore?: number;
  createdAt: string;
}

/** A concrete T+3/T+7 performance window that still needs local data entry. */
export interface PerformanceReminder {
  id: string;
  accountId: string;
  taskId: string;
  candidateId: string;
  candidateTitle: string;
  taskName: string;
  accountName: string;
  platform: Platform;
  publishedAt: string;
  publicationUrl: string;
  window: "day3" | "day7";
  dueAt: string;
}

export const BLIND_TEST_TOTAL_SESSIONS = 20;
export const BLIND_TEST_LIGHT_EDIT_TARGET = 0.7;
export const BLIND_TEST_MANUAL_MINUTES_TARGET = 12;

export type BlindTestPublishability =
  | "not_assessed"
  | "light_edit_publishable"
  | "major_edit_required"
  | "not_publishable";

export type BlindTestIssueType =
  | "none"
  | "candidate_quality"
  | "transcript"
  | "timing"
  | "subtitle"
  | "render"
  | "model"
  | "workflow"
  | "other";

export type BlindTestGateStatus = "pending" | "passed" | "failed";

export interface BlindTestCandidateRef {
  id?: string;
  taskId?: string;
  title: string;
  rank?: number;
}

export interface BlindTestSession {
  id: string;
  sessionNumber: number;
  taskId?: string;
  taskName?: string;
  candidates: BlindTestCandidateRef[];
  /** A manually entered candidate title/summary when no persisted candidate is available. */
  candidateNote?: string;
  /** Active human editing/review time, in minutes. */
  manualMinutes?: number;
  /** Local processing time, in minutes. */
  processingMinutes?: number;
  publishability: BlindTestPublishability;
  issueType: BlindTestIssueType;
  notes: string;
  testedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type SaveBlindTestSessionInput = Omit<
  BlindTestSession,
  "id" | "createdAt" | "updatedAt"
> & {
  id?: string;
  createdAt?: string;
  updatedAt?: string;
};

export interface BlindTestMetrics {
  totalSessions: number;
  completedSessions: number;
  remainingSessions: number;
  sessionsWithCandidates: number;
  publishabilityEvaluated: number;
  lightEditPublishable: number;
  lightEditPublishRate?: number;
  lightEditTarget: number;
  lightEditTargetStatus: BlindTestGateStatus;
  manualDurationCount: number;
  averageManualMinutes?: number;
  manualMinutesTarget: number;
  manualMinutesTargetStatus: BlindTestGateStatus;
  processingDurationCount: number;
  averageProcessingMinutes?: number;
  issueCounts: Record<BlindTestIssueType, number>;
  overallStatus: BlindTestGateStatus;
}

export interface BlindTestSnapshot {
  sessions: BlindTestSession[];
  metrics: BlindTestMetrics;
}

export interface AppSettings {
  workspacePath: string;
  feishuSyncPath: string;
  clipShareRootPath?: string;
  clipShareRemoteUrl?: string;
  feishuAppId: string;
  feishuUpdateFolderToken: string;
  ffmpegPath: string;
  ffprobePath: string;
  deepseekBaseUrl: string;
  deepseekModel: string;
  retentionDays: number;
  hasApiKey: boolean;
  updateManifestPath?: string;
}

export interface UpdateDownloadProgress {
  fileName: string;
  receivedBytes: number;
  totalBytes: number;
  percent: number;
}

export interface UpdateInfo {
  currentVersion: string;
  platform: "win32" | "darwin";
  architecture?: string;
  available: boolean;
  source?: "github";
  version?: string;
  githubAssetId?: number;
  releaseUrl?: string;
  installHint?: string;
  installerPath?: string;
  installerFileName?: string;
  installerSize?: number;
  notes?: string;
  message: string;
}

export interface UpdateInstallRequest {
  githubAssetId?: number;
  installerPath?: string;
}

export interface FeishuConnectionInfo {
  connected: boolean;
  appIdConfigured: boolean;
  updateFolderConfigured: boolean;
  message: string;
}

export interface ShareConnectionStatus {
  configured: boolean;
  connected: boolean;
  rootPath: string;
  remoteUrl: string;
  reconnected?: boolean;
  reasonCode?:
    | "ok"
    | "not_configured"
    | "unreachable"
    | "auth_required"
    | "permission_denied"
    | "mount_failed";
  message: string;
}

export interface FeishuFolderSetupResult {
  folderToken: string;
  folderName: string;
  folderUrl?: string;
}

export interface CreateTaskInput {
  accountId: string;
  name: string;
  sourceUrl?: string;
  videoPath?: string;
  transcriptPath?: string;
}

export interface AnalyzeCandidateInput {
  account: AccountProfile;
  task: ClipTask;
  transcript: TranscriptSegment[];
}

export interface ModelCandidate {
  topicId: string;
  title: string;
  hookText: string;
  segmentIds: string[];
  openingSegmentId?: string;
  riskFlags: Omit<RiskFlag, "acknowledged">[];
  internalScore: number;
  principleScore?: number;
}

export interface ModelUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface ModelCallInfo {
  provider: "deepseek";
  operation: "health" | "analysis" | "copy";
  status: "success" | "error";
  model: string;
  baseUrl: string;
  requestId?: string;
  callCount?: number;
  usage?: ModelUsage;
  latencyMs?: number;
  error?: string;
  createdAt: string;
}

export interface ModelHealth {
  ok: boolean;
  model: string;
  baseUrl: string;
  latencyMs: number;
  message: string;
  usage?: ModelUsage;
  requestId?: string;
}

export interface ModelConnectionInput {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

export interface SourceInspection {
  provider: "feishu" | "tingwu" | "qianwen" | "unknown";
  supported: boolean;
  requiresFallback: boolean;
  videoUrl?: string;
  transcriptUrl?: string;
  message: string;
}

export interface BatchTaskRow {
  accountName: string;
  taskName: string;
  sourceUrl?: string;
  videoPath?: string;
  transcriptPath?: string;
}

export interface DashboardSnapshot {
  accounts: AccountProfile[];
  tasks: ClipTask[];
  pendingCandidates: number;
  approvedCandidates: number;
  remindersDue: number;
  dueReminders: PerformanceReminder[];
  sourceStats?: SourceStats[];
}

export interface SourceStats {
  provider: SourceInspection["provider"];
  attempts: number;
  successes: number;
  lastError?: string;
  updatedAt: string;
}

export interface BatchExportResult {
  candidateIds: string[];
  zipPath: string;
  outputDirectories: string[];
}

export interface ExportResult {
  candidateId: string;
  outputDirectory: string;
  zipPath: string;
  packages: PlatformPackage[];
}

export type TextFeishuExport = {
  documentId: string;
  url?: string;
  cutNumber?: number;
  importDate?: string;
  formatVersion?: number;
  bitableSync?: {
    scheduleSynced: boolean;
    transcriptSynced: boolean;
    message: string;
  };
};

export interface FeishuBitableTargetSpec {
  appToken: string;
  tableId: string;
  tableName?: string;
  url?: string;
  enabled?: boolean;
}

export interface FeishuBitableTargetsState {
  schedule: FeishuBitableTargetSpec & { isDefault: boolean };
  performance: FeishuBitableTargetSpec & { isDefault: boolean };
}

export interface FeishuReplayWatchSource {
  id: string;
  url: string;
  appToken?: string;
  tableId?: string;
  name: string;
  teacher?: string;
  enabled: boolean;
  initialized: boolean;
  baselineCount: number;
  seenCount: number;
  lastCheckedAt?: string;
  lastImportedAt?: string;
  lastImportedCount?: number;
  lastError?: string;
}

export interface FeishuReplayWatchState {
  enabled: boolean;
  pollIntervalMinutes: number;
  checking: boolean;
  pendingCount: number;
  lastCheckedAt?: string;
  lastMessage?: string;
  sources: FeishuReplayWatchSource[];
}

export interface FeishuReplaySyncResult {
  checkedSources: number;
  initializedSources: number;
  queuedCount: number;
  startedCount: number;
  errors: string[];
  message: string;
  state: FeishuReplayWatchState;
}

export interface WorkbenchApi {
  listTextJobs(): Promise<import('./text-selection').TextJob[]>;
  rateTextTopic(jobId: string, clipId: string, verdict: import('./text-selection').TextTopicVerdict, reason: string): Promise<import('./text-selection').TextClip>;
  clearTextTopicFeedback(jobId: string, clipId: string): Promise<import('./text-selection').TextClip>;
  confirmTextFinal(jobId: string, clipId: string, note: string, expectedEdit: import('./text-selection').TextEdit): Promise<import('./text-selection').TextClip>;
  withdrawTextFinal(jobId: string, clipId: string): Promise<import('./text-selection').TextClip>;
  getTextLearningSummary(): Promise<import('./text-selection').TextLearningSummary>;
  getTextExportDestinations(): Promise<Record<string, string>>;
  startTextJobs(inputs: import('./text-selection').TextJobInput[]): Promise<import('./text-selection').TextJob[]>;
  retryTextJob(jobId: string, maxCandidates?: number): Promise<import('./text-selection').TextJob>;
  resliceTextJob(jobId: string, ranges: import('./text-selection').TextAnalysisRange[], maxCandidates?: number): Promise<import('./text-selection').TextJob>;
  dismissTextJob(jobId: string): Promise<void>;
  deleteTextJob(jobId: string): Promise<boolean>;
  renameTextJob(jobId: string, name: string, teacher?: string): Promise<import('./text-selection').TextJob>;
  readTextTranscript(jobId: string): Promise<import('./text-selection').TextUnit[]>;
  supplementTextJob(jobId: string, startMs: number, endMs: number): Promise<import('./text-selection').TextClip>;
  importTextSubtitle(jobId: string): Promise<import('./text-selection').TextJob | null>;
  saveTextClip(jobId: string, clipId: string, edit: import('./text-selection').TextEdit): Promise<import('./text-selection').TextClip>;
  reviewTextClip(jobId: string, clipId: string): Promise<import('./text-selection').TextClip>;
  syncTextClip(jobId: string, clipId: string): Promise<void>;
  syncTextClipBitable(jobId: string, clipId: string): Promise<{ scheduleSynced: boolean; transcriptSynced: boolean; message: string }>;
  exportTextClip(jobId: string, clipId: string, folder: string, teacher: string): Promise<TextFeishuExport>;
  connectFeishuDocument(): Promise<FeishuConnectionInfo>;
  cancelFeishuConnect(): Promise<void>;
  openFeishuDocument(url: string): Promise<void>;
  openTextSource(jobId: string): Promise<void>;
  getSnapshot(): Promise<DashboardSnapshot>;
  listAccounts(): Promise<AccountProfile[]>;
  saveAccount(
    input: Partial<AccountProfile> & Pick<AccountProfile, "name">,
  ): Promise<AccountProfile>;
  learnAccountSamples(accountId: string, samplePaths?: string[]): Promise<SampleLearningReport>;
  deleteAccount(id: string): Promise<void>;
  selectFiles(options: {
    type: "video" | "transcript" | "media" | "binary" | "csv" | "directory" | "document";
    multiple?: boolean;
  }): Promise<string[]>;
  getGlobalRules(): Promise<import("./teacher-rules").GlobalRuleProfile>;
  saveGlobalRules(input: {
    snapshot: import("./teacher-rules").TeacherRuleSnapshot;
    summary?: string;
  }): Promise<import("./teacher-rules").GlobalRuleProfile>;
  rollbackGlobalRules(version: number): Promise<import("./teacher-rules").GlobalRuleProfile>;
  saveTeacherRuleProfile(input: {
    accountId?: string;
    snapshot: import("./teacher-rules").TeacherRuleSnapshot;
    summary?: string;
  }): Promise<AccountProfile>;
  rollbackTeacherRuleVersion(accountId: string, version: number): Promise<AccountProfile>;
  listTeacherFeedbacks(targetId: string): Promise<import("./teacher-rules").TeacherFeedbackEntry[]>;
  toggleFeedbackMuted(targetId: string, feedbackKey: string, muted: boolean): Promise<void>;
  distillFeedbackProposals(targetId: string): Promise<import("./teacher-rules").TeacherRuleProposalBatch>;
  importExternalProposal(input: {
    targetId: string;
    rawText?: string;
    filePath?: string;
    sourceLabel?: string;
  }): Promise<import("./teacher-rules").TeacherRuleProposalBatch>;
  applyRuleProposalBatch(input: {
    targetId: string;
    batchId: string;
    changes: import("./teacher-rules").TeacherRuleProposalChange[];
  }): Promise<AccountProfile | import("./teacher-rules").GlobalRuleProfile>;
  dismissRuleProposalBatch(targetId: string, batchId: string): Promise<void>;
  addShortExampleFromClip(input: {
    teacherName: string;
    kind: "positive" | "negative";
    title: string;
    hook?: string;
    excerpt: string;
    note?: string;
    sourceLabel?: string;
  }): Promise<AccountProfile>;
  createTask(input: CreateTaskInput): Promise<ClipTask>;
  attachTaskFiles(input: {
    taskId: string;
    videoPath?: string;
    transcriptPath?: string;
  }): Promise<ClipTask>;
  importBatch(csvPath: string): Promise<ClipTask[]>;
  inspectSource(url: string): Promise<SourceInspection>;
  openSourceLogin(url: string): Promise<void>;
  runTask(taskId: string): Promise<void>;
  pauseTask(taskId: string): Promise<void>;
  rebuildCandidates(taskId: string): Promise<void>;
  deleteTask(taskId: string): Promise<void>;
  listCandidates(taskId: string): Promise<Candidate[]>;
  generateCandidatePreview(candidateId: string): Promise<Candidate>;
  deleteCandidate(candidateId: string): Promise<void>;
  saveCandidate(candidate: Candidate): Promise<Candidate>;
  ensureCandidateWordTimings(candidate: Candidate): Promise<Candidate>;
  saveCandidateAndPreview(candidate: Candidate): Promise<Candidate>;
  reviewCandidate(input: {
    candidateId: string;
    decision: Exclude<ReviewDecision, "pending">;
    reason?: RejectionReason;
    note?: string;
  }): Promise<Candidate>;
  acknowledgeRisk(input: {
    candidateId: string;
    index: number;
  }): Promise<Candidate>;
  exportCandidate(candidateId: string): Promise<ExportResult>;
  exportCandidates(candidateIds: string[]): Promise<BatchExportResult>;
  getSettings(): Promise<AppSettings>;
  saveSettings(
    input: Partial<AppSettings> & { apiKey?: string; feishuAppSecret?: string },
  ): Promise<AppSettings>;
  testModelConnection(input?: ModelConnectionInput): Promise<ModelHealth>;
  openPath(path: string): Promise<void>;
  savePerformance(
    input: Omit<PerformanceRecord, "id" | "createdAt" | "relativeScore">,
  ): Promise<PerformanceRecord>;
  listPerformance(candidateId?: string): Promise<PerformanceRecord[]>;
  getBlindTestSnapshot(): Promise<BlindTestSnapshot>;
  saveBlindTestSession(input: SaveBlindTestSessionInput): Promise<BlindTestSession>;
  backupNow(): Promise<string>;
  getFeishuStatus(): Promise<FeishuConnectionInfo>;
  connectFeishu(): Promise<FeishuConnectionInfo>;
  disconnectFeishu(): Promise<FeishuConnectionInfo>;
  getFeishuBitableTargets(): Promise<FeishuBitableTargetsState>;
  saveFeishuBitableTargets(input: {
    scheduleUrl?: string;
    performanceUrl?: string;
    disablePerformance?: boolean;
    reset?: boolean;
  }): Promise<FeishuBitableTargetsState>;
  getFeishuReplayWatchState(): Promise<FeishuReplayWatchState>;
  setFeishuReplayWatchEnabled(enabled: boolean): Promise<FeishuReplayWatchState>;
  addFeishuReplayWatchSource(input: { url: string; teacher?: string }): Promise<FeishuReplayWatchState>;
  updateFeishuReplayWatchSource(input: { id: string; teacher?: string; enabled?: boolean }): Promise<FeishuReplayWatchState>;
  removeFeishuReplayWatchSource(id: string): Promise<FeishuReplayWatchState>;
  syncFeishuReplayWatchNow(): Promise<FeishuReplaySyncResult>;
  importLatestFromFeishuWatchSource(id: string): Promise<FeishuReplaySyncResult>;
  checkForUpdate(): Promise<UpdateInfo>;
  installUpdate(request: UpdateInstallRequest): Promise<void>;
  openExternalUrl(url: string): Promise<void>;
  onUpdateDownloadProgress(listener: (progress: UpdateDownloadProgress) => void): () => void;
  getPublisherState(): Promise<import("./publisher").PublisherStateSnapshot>;
  syncPublisherSchedule(): Promise<import("./publisher").PublisherStateSnapshot>;
  setPublisherShareRoot(folderPath: string): Promise<import("./publisher").PublisherStateSnapshot>;
  getShareStorageStatus(): Promise<ShareConnectionStatus>;
  reconnectShareStorage(remoteUrlOverride?: string): Promise<ShareConnectionStatus>;
  detectShareRemoteUrl(localPath: string): Promise<string>;
  ensurePublisherAccount(input: {
    teacherName: string;
    platform: import("./publisher").PublisherPlatform;
    label?: string;
  }): Promise<import("./publisher").PublisherStateSnapshot>;
  openPublisherAccountBrowser(accountId: string): Promise<import("./publisher").PublisherBrowserSessionView>;
  confirmPublisherAccountBinding(accountId: string): Promise<import("./publisher").PublisherStateSnapshot>;
  inspectPublisherAccount(accountId: string): Promise<import("./publisher").PublisherCheckView>;
  closePublisherAccountBrowser(accountId: string): Promise<import("./publisher").PublisherStateSnapshot>;
  unbindPublisherAccount(accountId: string): Promise<import("./publisher").PublisherStateSnapshot>;
  startPublisherJob(input: import("./publisher").StartPublishRequest): Promise<{ batchId: string; runs: import("./publisher").PublisherRunView[] }>;
  cancelPublisherRun(runId: string): Promise<import("./publisher").PublisherStateSnapshot>;
  inspectPublisherRunResult(runId: string): Promise<import("./publisher").PublisherStateSnapshot>;
  openPublisherWorkUrl(runId: string): Promise<void>;
  downloadPublisherClipToLocal(input: {
    contentCode?: string;
    title: string;
    videoPath?: string;
    landscapeCoverPath?: string;
    portraitCoverPath?: string;
  }): Promise<import("./publisher").DownloadClipResult>;
  generatePublishCopy(input: {
    teacher: string;
    title: string;
    transcript?: string;
  }): Promise<import("./publisher").GeneratedPublishCopy>;
  saveTeacherCommonTags(input: {
    teacher: string;
    tags: string[];
  }): Promise<import("./publisher").PublisherStateSnapshot>;
  reserveScheduleSlots(
    input: import("./publisher").ReserveSlotsRequest,
  ): Promise<{ createdCount: number; labels: string[]; state: import("./publisher").PublisherStateSnapshot }>;
  handleDueMissingSlot(
    input: import("./publisher").DueSlotActionRequest,
  ): Promise<import("./publisher").PublisherStateSnapshot>;
  onPublisherUpdate(listener: () => void): () => void;
  produceClipAuto(
    input: import("./publisher").AutoProductionRequest,
  ): Promise<import("./publisher").AutoProductionResult>;
  cancelClipAutoProduction(): Promise<{ canceled: boolean }>;
  enqueueClipAutoProduction(
    input: import("./publisher").AutoProductionRequest,
  ): Promise<import("./publisher").AutoProductionTaskItem>;
  listAutoProductionTasks(): Promise<import("./publisher").AutoProductionTaskItem[]>;
  cancelAutoProductionTask(taskId: string): Promise<{ canceled: boolean }>;
  clearFinishedAutoProductionTasks(): Promise<import("./publisher").AutoProductionTaskItem[]>;
  onAutoProductionProgress(
    listener: (progress: import("./publisher").AutoProductionProgress) => void,
  ): () => void;
  onAutoProductionTasksUpdate(
    listener: (tasks: import("./publisher").AutoProductionTaskItem[]) => void,
  ): () => void;
  listReviewableClips(): Promise<Array<{
    candidateId: string;
    title: string;
    teacher: string;
    contentCode: string;
    videoPath: string;
    srtPath?: string;
    hasDraft: boolean;
  }>>;
  getReviewContext(candidateId: string): Promise<import("./jianying-review").ReviewContext>;
  saveReviewDraft(patch: import("./jianying-review").JianyingReviewPatchV1): Promise<{ ok: boolean; saved_at: string }>;
  getJianyingStatus(): Promise<import("./jianying-review").JianyingClientStatus>;
  submitReviewToJianying(input: {
    patch: import("./jianying-review").JianyingReviewPatchV1;
    request_id: string;
    export_after_edit?: false;
    attachment_paths?: string[];
  }): Promise<import("./jianying-review").SubmitJianyingResult>;
  pollJianyingTask(input: import("./jianying-review").PollJianyingTaskInput): Promise<import("./jianying-review").PollJianyingTaskResult>;
  openInJianying(projectId: string): Promise<{ ok: boolean; message?: string }>;
  listTeacherBeautyProfiles(): Promise<import("./jianying-review").TeacherBeautyProfile[]>;
  saveTeacherBeautyProfile(profile: import("./jianying-review").TeacherBeautyProfile): Promise<import("./jianying-review").TeacherBeautyProfile>;
  syncPatchToEditMachine(patch: import("./jianying-review").JianyingReviewPatchV1): Promise<{
    ok: boolean;
    sync_target?: string;
    message?: string;
  }>;
  reviewJobs(candidateId: string): Promise<import("./jianying-review").ReviewJob[]>;
  chooseReviewPortrait(candidateId: string): Promise<string | null>;
  storeReviewPortrait(candidateId: string): Promise<{id: string; url: string}>;
  rerenderReviewClip(
    input: import("./jianying-review").RerenderReviewClipInput,
  ): Promise<import("./jianying-review").RerenderReviewClipResult>;
  rerenderReviewCovers(
    input: import("./jianying-review").RerenderReviewCoversInput,
  ): Promise<import("./jianying-review").RerenderReviewCoversResult>;
  aiEditReviewClip(
    input: import("./jianying-review").ReviewAiEditInput,
  ): Promise<import("./jianying-review").ReviewAiEditResult>;
  previewCoverCutout(
    input: import("./jianying-review").PreviewCoverCutoutInput,
  ): Promise<import("./jianying-review").PreviewCoverCutoutResult>;
  applyJianyingBeauty(
    input: import("./jianying-review").ApplyJianyingBeautyInput,
  ): Promise<import("./jianying-review").JianyingBeautyJobStatus>;
  pollJianyingBeautyStatus(
    candidateId: string,
  ): Promise<import("./jianying-review").JianyingBeautyJobStatus>;
  getBeautyWorkerState(): Promise<import("./jianying-review").BeautyWorkerState>;
  setBeautyWorkerEnabled(
    enabled: boolean,
  ): Promise<import("./jianying-review").BeautyWorkerState>;
  revealFileInFinder(filePath: string): Promise<{ ok: boolean }>;
}
