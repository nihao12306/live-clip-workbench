import { contextBridge, ipcRenderer } from "electron";
import type { WorkbenchApi } from "../shared/types";

const api: WorkbenchApi = {
  rateTextTopic: (jobId, clipId, verdict, reason) => ipcRenderer.invoke('text:topic-feedback', jobId, clipId, verdict, reason),
  clearTextTopicFeedback: (jobId, clipId) => ipcRenderer.invoke('text:clear-topic-feedback', jobId, clipId),
  confirmTextFinal: (jobId, clipId, note, expectedEdit) => ipcRenderer.invoke('text:confirm-final', jobId, clipId, note, expectedEdit),
  withdrawTextFinal: (jobId, clipId) => ipcRenderer.invoke('text:withdraw-final', jobId, clipId),
  listTextJobs: () => ipcRenderer.invoke('text:list'),
  getTextLearningSummary: () => ipcRenderer.invoke('text:learning-summary'),
  getTextExportDestinations: () => ipcRenderer.invoke('text:export-destinations'),
  startTextJobs: inputs => ipcRenderer.invoke('text:start', inputs),
  retryTextJob: jobId => ipcRenderer.invoke('text:retry', jobId),
  resliceTextJob: (jobId, ranges) => ipcRenderer.invoke('text:reslice', jobId, ranges),
  dismissTextJob: jobId => ipcRenderer.invoke('text:dismiss', jobId),
  deleteTextJob: jobId => ipcRenderer.invoke('text:delete', jobId),
  renameTextJob: (jobId, name, teacher) => ipcRenderer.invoke('text:rename', jobId, name, teacher),
  readTextTranscript: jobId => ipcRenderer.invoke('text:transcript', jobId),
  supplementTextJob: (jobId, startMs, endMs) => ipcRenderer.invoke('text:supplement', jobId, startMs, endMs),
  importTextSubtitle: jobId => ipcRenderer.invoke('text:subtitle', jobId),
  saveTextClip: (jobId, clipId, edit) => ipcRenderer.invoke('text:save', jobId, clipId, edit),
  reviewTextClip: (jobId, clipId) => ipcRenderer.invoke('text:review', jobId, clipId),
  syncTextClip: (jobId, clipId) => ipcRenderer.invoke('text:sync', jobId, clipId),
  syncTextClipBitable: (jobId, clipId) => ipcRenderer.invoke('text:sync-bitable', jobId, clipId),
  exportTextClip: (jobId, clipId, folder, teacher) => ipcRenderer.invoke('text:export', jobId, clipId, folder, teacher),
  connectFeishuDocument: () => ipcRenderer.invoke('text:connect-feishu'),
  cancelFeishuConnect: () => ipcRenderer.invoke('feishu:cancel-connect'),
  openFeishuDocument: url => ipcRenderer.invoke('text:open-feishu-document', url),
  openTextSource: jobId => ipcRenderer.invoke('text:open-source', jobId),
  getSnapshot: () => ipcRenderer.invoke("snapshot:get"),
  listAccounts: () => ipcRenderer.invoke("accounts:list"),
  saveAccount: (input) => ipcRenderer.invoke("accounts:save", input),
  learnAccountSamples: (accountId, samplePaths) =>
    ipcRenderer.invoke("accounts:learn-samples", { accountId, samplePaths }),
  deleteAccount: (id) => ipcRenderer.invoke("accounts:delete", id),
  selectFiles: (options) => ipcRenderer.invoke("files:select", options),
  getGlobalRules: () => ipcRenderer.invoke("rules:get-global"),
  saveGlobalRules: (input) => ipcRenderer.invoke("rules:save-global", input),
  rollbackGlobalRules: (version) => ipcRenderer.invoke("rules:rollback-global", version),
  saveTeacherRuleProfile: (input) => ipcRenderer.invoke("rules:save-teacher", input),
  rollbackTeacherRuleVersion: (accountId, version) => ipcRenderer.invoke("rules:rollback-teacher", accountId, version),
  listTeacherFeedbacks: (targetId) => ipcRenderer.invoke("rules:list-feedbacks", targetId),
  toggleFeedbackMuted: (targetId, feedbackKey, muted) =>
    ipcRenderer.invoke("rules:toggle-feedback-muted", targetId, feedbackKey, muted),
  distillFeedbackProposals: (targetId) => ipcRenderer.invoke("rules:distill-feedback", targetId),
  importExternalProposal: (input) => ipcRenderer.invoke("rules:import-external", input),
  applyRuleProposalBatch: (input) => ipcRenderer.invoke("rules:apply-proposal", input),
  dismissRuleProposalBatch: (targetId, batchId) => ipcRenderer.invoke("rules:dismiss-proposal", targetId, batchId),
  addShortExampleFromClip: (input) => ipcRenderer.invoke("rules:add-short-example", input),
  createTask: (input) => ipcRenderer.invoke("tasks:create", input),
  attachTaskFiles: (input) => ipcRenderer.invoke("tasks:attach-files", input),
  importBatch: (csvPath) => ipcRenderer.invoke("tasks:import-batch", csvPath),
  inspectSource: (url) => ipcRenderer.invoke("sources:inspect", url),
  openSourceLogin: (url) => ipcRenderer.invoke("sources:login", url),
  runTask: (taskId) => ipcRenderer.invoke("tasks:run", taskId),
  pauseTask: (taskId) => ipcRenderer.invoke("tasks:pause", taskId),
  rebuildCandidates: (taskId) => ipcRenderer.invoke("tasks:rebuild-candidates", taskId),
  deleteTask: (taskId) => ipcRenderer.invoke("tasks:delete", taskId),
  listCandidates: (taskId) => ipcRenderer.invoke("candidates:list", taskId),
  generateCandidatePreview: (candidateId) =>
    ipcRenderer.invoke("candidates:preview", candidateId),
  deleteCandidate: (candidateId) => ipcRenderer.invoke("candidates:delete", candidateId),
  saveCandidate: (candidate) =>
    ipcRenderer.invoke("candidates:save", candidate),
  ensureCandidateWordTimings: (candidate) =>
    ipcRenderer.invoke("candidates:ensure-word-timings", candidate),
  saveCandidateAndPreview: (candidate) =>
    ipcRenderer.invoke("candidates:save-and-preview", candidate),
  reviewCandidate: (input) => ipcRenderer.invoke("candidates:review", input),
  acknowledgeRisk: (input) => ipcRenderer.invoke("candidates:ack-risk", input),
  exportCandidate: (candidateId) =>
    ipcRenderer.invoke("export:candidate", candidateId),
  exportCandidates: (candidateIds) =>
    ipcRenderer.invoke("export:candidates", candidateIds),
  getSettings: () => ipcRenderer.invoke("settings:get"),
  saveSettings: (input) => ipcRenderer.invoke("settings:save", input),
  testModelConnection: (input) => ipcRenderer.invoke("model:test-connection", input),
  openPath: (targetPath) => ipcRenderer.invoke("shell:open-path", targetPath),
  savePerformance: (input) => ipcRenderer.invoke("performance:save", input),
  listPerformance: (candidateId) =>
    ipcRenderer.invoke("performance:list", candidateId),
  getBlindTestSnapshot: () => ipcRenderer.invoke("blind-test:snapshot"),
  saveBlindTestSession: (input) =>
    ipcRenderer.invoke("blind-test:save-session", input),
  backupNow: () => ipcRenderer.invoke("backup:now"),
  checkForUpdate: () => ipcRenderer.invoke("updates:check"),
  getFeishuStatus: () => ipcRenderer.invoke("feishu:status"),
  connectFeishu: () => ipcRenderer.invoke("feishu:connect"),
  disconnectFeishu: () => ipcRenderer.invoke("feishu:disconnect"),
  getFeishuBitableTargets: () => ipcRenderer.invoke("feishu:get-bitable-targets"),
  saveFeishuBitableTargets: (input) => ipcRenderer.invoke("feishu:save-bitable-targets", input),
  getFeishuReplayWatchState: () => ipcRenderer.invoke("feishu-watch:state"),
  setFeishuReplayWatchEnabled: (enabled) => ipcRenderer.invoke("feishu-watch:set-enabled", enabled),
  addFeishuReplayWatchSource: (input) => ipcRenderer.invoke("feishu-watch:add-source", input),
  updateFeishuReplayWatchSource: (input) => ipcRenderer.invoke("feishu-watch:update-source", input),
  removeFeishuReplayWatchSource: (id) => ipcRenderer.invoke("feishu-watch:remove-source", id),
  syncFeishuReplayWatchNow: () => ipcRenderer.invoke("feishu-watch:sync-now"),
  importLatestFromFeishuWatchSource: (id) => ipcRenderer.invoke("feishu-watch:import-latest", id),
  installUpdate: (request) => ipcRenderer.invoke("updates:install", request),
  openExternalUrl: (url) => ipcRenderer.invoke("shell:open-external", url),
  onUpdateDownloadProgress: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof listener>[0]) => {
      listener(progress);
    };
    ipcRenderer.on("updates:download-progress", wrapped);
    return () => ipcRenderer.removeListener("updates:download-progress", wrapped);
  },
};

contextBridge.exposeInMainWorld("workbench", api);
