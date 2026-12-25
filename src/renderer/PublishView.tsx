import { useCallback, useEffect, useMemo, useState } from "react";
import type { AccountProfile } from "../shared/types";
import {
  defaultTestScheduleAt,
  formatBeijingDateTimeInput,
  PUBLISHER_PLATFORM_LABELS,
  type PublisherPlatform,
  type PublisherRunView,
  type PublisherStateSnapshot,
  type SchedulePublishItem,
} from "../shared/publisher";

type ToastFn = (toast: { kind: "success" | "error" | "info"; text: string }) => void;

const ACTIVE_RUN_STATUSES = new Set([
  "queued",
  "preparing",
  "ready_to_submit",
  "awaiting_confirmation",
  "approved",
  "submitting",
  "verifying_result",
]);

const RUN_STATUS_LABELS: Record<string, string> = {
  queued: "排队中",
  preparing: "上传填写中",
  ready_to_submit: "准备提交",
  awaiting_confirmation: "等待确认",
  approved: "已确认",
  submitting: "提交中",
  verifying_result: "核验中",
  submitted: "已提交",
  awaiting_verification: "待核查",
  failed: "失败",
  canceled: "已取消",
};

interface ManualMediaOverride {
  videoPath?: string;
  portraitCoverPath?: string;
  landscapeCoverPath?: string;
}

function formatMb(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function pathLeaf(value?: string): string {
  if (!value) return "";
  return value.split(/[\\/]/).pop() || value;
}

function latestRunsByRecord(runs: PublisherRunView[]): Map<string, Partial<Record<PublisherPlatform, PublisherRunView>>> {
  const map = new Map<string, Partial<Record<PublisherPlatform, PublisherRunView>>>();
  for (const run of runs) {
    if (!run.recordId) continue;
    const entry = map.get(run.recordId) ?? {};
    if (!entry[run.platform]) {
      entry[run.platform] = run;
    }
    map.set(run.recordId, entry);
  }
  return map;
}

export function PublishView({
  active,
  accounts,
  notify,
}: {
  active: boolean;
  accounts: AccountProfile[];
  notify: ToastFn;
}) {
  const [state, setState] = useState<PublisherStateSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [reconnectingShare, setReconnectingShare] = useState(false);
  const [showAccounts, setShowAccounts] = useState(false);
  const [showReserveSlots, setShowReserveSlots] = useState(false);
  const [reserveTeacher, setReserveTeacher] = useState("");
  const [reserveCount, setReserveCount] = useState(3);
  const [reserving, setReserving] = useState(false);
  const [dueBusyId, setDueBusyId] = useState<string | null>(null);
  const [generatingCopy, setGeneratingCopy] = useState(false);
  const [teacherFilter, setTeacherFilter] = useState<string>("all");
  const [onlyMatched, setOnlyMatched] = useState(false);
  const [query, setQuery] = useState("");
  const [expandedRecordId, setExpandedRecordId] = useState<string | null>(null);
  const [manualOverrides, setManualOverrides] = useState<Record<string, ManualMediaOverride>>({});

  // Add account form
  const [newTeacherName, setNewTeacherName] = useState("");
  const [newPlatform, setNewPlatform] = useState<PublisherPlatform>("douyin");
  const [accountBusy, setAccountBusy] = useState<string | null>(null);

  // Per-clip publish drawer state
  const [selectedPlatforms, setSelectedPlatforms] = useState<PublisherPlatform[]>(["douyin", "tencent"]);
  const [scheduleMode, setScheduleMode] = useState<"scheduled" | "immediate">("scheduled");
  const [scheduleAt, setScheduleAt] = useState<string>(() => defaultTestScheduleAt());
  const [douyinVisibility, setDouyinVisibility] = useState<"public" | "self">("public");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftDesc, setDraftDesc] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [publishingRecordId, setPublishingRecordId] = useState<string | null>(null);

  const loadState = useCallback(async () => {
    try {
      const next = await window.workbench.getPublisherState();
      setState(next);
      if (next.accounts.filter((a) => a.status === "bound").length === 0) {
        setShowAccounts(true);
      }
    } catch (error) {
      notify({
        kind: "error",
        text: error instanceof Error ? error.message : String(error),
      });
    }
  }, [notify]);

  useEffect(() => {
    if (!active) return;
    setLoading(true);
    void loadState().finally(() => setLoading(false));
    const unsubscribe = window.workbench.onPublisherUpdate(() => {
      void loadState();
    });
    return unsubscribe;
  }, [active, loadState]);

  const handleChooseRoot = async () => {
    try {
      const picked = await window.workbench.selectFiles({ type: "directory", multiple: false });
      const folder = picked[0];
      if (!folder) return;
      const next = await window.workbench.setPublisherShareRoot(folder);
      setState(next);
      notify({ kind: "success", text: `已设置成片目录：${folder}` });
      if (next.feishuConnected) {
        setSyncing(true);
        try {
          setState(await window.workbench.syncPublisherSchedule());
        } finally {
          setSyncing(false);
        }
      }
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    }
  };

  const handleReconnectShare = async () => {
    setReconnectingShare(true);
    try {
      const status = await window.workbench.reconnectShareStorage();
      notify({
        kind: status.connected ? "success" : "error",
        text: status.message,
      });
      if (status.connected) {
        await handleSyncSchedule();
      } else {
        await loadState();
      }
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setReconnectingShare(false);
    }
  };

  const handleSyncSchedule = async () => {
    setSyncing(true);
    try {
      const next = await window.workbench.syncPublisherSchedule();
      setState(next);
      if (next.lastError) {
        notify({ kind: "error", text: next.lastError });
      } else {
        const matchedCount = next.scheduleItems.filter((item) => Boolean(item.media.videoPath)).length;
        notify({
          kind: "success",
          text: `已同步 ${next.scheduleItems.length} 条排期（${matchedCount} 条已匹配到本地成片）`,
        });
      }
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSyncing(false);
    }
  };

  const handleAddAccount = async () => {
    const teacherName = newTeacherName.trim();
    if (!teacherName) {
      notify({ kind: "error", text: "请先输入老师姓名" });
      return;
    }
    setAccountBusy("add");
    try {
      const next = await window.workbench.ensurePublisherAccount({
        teacherName,
        platform: newPlatform,
      });
      setState(next);
      setNewTeacherName("");
      notify({
        kind: "success",
        text: `已添加「${teacherName} · ${PUBLISHER_PLATFORM_LABELS[newPlatform]}」，请点「打开 Chrome 登录」完成扫码绑定`,
      });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setAccountBusy(null);
    }
  };

  const handleAccountAction = async (
    accountId: string,
    action: "open" | "confirm" | "inspect" | "close" | "unbind",
  ) => {
    setAccountBusy(`${accountId}:${action}`);
    try {
      if (action === "open") {
        await window.workbench.openPublisherAccountBrowser(accountId);
        notify({ kind: "info", text: "已打开专属 Chrome 窗口，请扫码登录并等待识别完成后点「确认绑定」" });
      } else if (action === "confirm") {
        await window.workbench.confirmPublisherAccountBinding(accountId);
        notify({ kind: "success", text: "账号绑定已确认，本机登录态已就绪" });
      } else if (action === "inspect") {
        const res = await window.workbench.inspectPublisherAccount(accountId);
        notify({
          kind: res.state === "verified" ? "success" : "info",
          text: res.message || `检查结果：${res.state}`,
        });
      } else if (action === "close") {
        await window.workbench.closePublisherAccountBrowser(accountId);
      } else if (action === "unbind") {
        await window.workbench.unbindPublisherAccount(accountId);
        notify({ kind: "info", text: "已解除绑定（不退出浏览器里的账号）" });
      }
      await loadState();
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setAccountBusy(null);
    }
  };

  const openPublishDrawer = (item: SchedulePublishItem) => {
    if (expandedRecordId === item.recordId) {
      setExpandedRecordId(null);
      return;
    }
    setExpandedRecordId(item.recordId);
    setDraftTitle(item.title);
    setDraftDesc(item.description);
    setDraftTags(item.tags.join(" "));
    const validFromItem =
      item.publishTimeMs && item.publishTimeMs >= Date.now() + 150 * 60_000
        ? formatBeijingDateTimeInput(item.publishTimeMs)
        : defaultTestScheduleAt();
    setScheduleAt(validFromItem);
    setScheduleMode("scheduled");
    setSelectedPlatforms(["douyin", "tencent"]);
  };

  const pickManualFile = async (
    recordId: string,
    kind: "videoPath" | "portraitCoverPath" | "landscapeCoverPath",
  ) => {
    try {
      const picked = await window.workbench.selectFiles({
        type: kind === "videoPath" ? "video" : "media",
        multiple: false,
      });
      if (!picked[0]) return;
      setManualOverrides((prev) => ({
        ...prev,
        [recordId]: { ...prev[recordId], [kind]: picked[0] },
      }));
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    }
  };

  const effectiveMediaFor = (item: SchedulePublishItem) => {
    const ov = manualOverrides[item.recordId];
    return {
      videoPath: ov?.videoPath || item.media.videoPath,
      videoName: ov?.videoPath ? pathLeaf(ov.videoPath) : item.media.videoName,
      videoSize: ov?.videoPath ? undefined : item.media.videoSize,
      portraitCoverPath: ov?.portraitCoverPath || item.media.portraitCoverPath,
      portraitCoverName: ov?.portraitCoverPath ? pathLeaf(ov.portraitCoverPath) : item.media.portraitCoverName,
      landscapeCoverPath: ov?.landscapeCoverPath || item.media.landscapeCoverPath,
      landscapeCoverName: ov?.landscapeCoverPath ? pathLeaf(ov.landscapeCoverPath) : item.media.landscapeCoverName,
    };
  };

  const handleDownloadLocal = async (item: SchedulePublishItem) => {
    const media = effectiveMediaFor(item);
    try {
      const result = await window.workbench.downloadPublisherClipToLocal({
        contentCode: item.contentCode,
        title: item.title,
        videoPath: media.videoPath,
        landscapeCoverPath: media.landscapeCoverPath,
        portraitCoverPath: media.portraitCoverPath,
      });
      if (result.canceled) return;
      notify({
        kind: "success",
        text: `已保存 ${result.copiedFiles.length} 个文件到本机：${result.folderPath}`,
      });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    }
  };

  const handleStartPublish = async (
    item: SchedulePublishItem,
    overridePlatforms?: PublisherPlatform[],
    overrideScheduleAt?: string,
  ) => {
    const media = effectiveMediaFor(item);
    const platforms = overridePlatforms ?? selectedPlatforms;
    if (!media.videoPath) {
      notify({ kind: "error", text: "请先匹配或手动补选成片视频文件" });
      return;
    }
    if (platforms.length === 0) {
      notify({ kind: "error", text: "请至少选择一个发布平台" });
      return;
    }
    setPublishingRecordId(item.recordId);
    try {
      const tagList = draftTags
        .split(/[\s,，;；#]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const started = await window.workbench.startPublisherJob({
        recordId: item.recordId,
        clipUid: item.clipUid,
        contentCode: item.contentCode,
        teacherName: item.teacher,
        title: draftTitle.trim() || item.title,
        description: draftDesc.trim(),
        tags: tagList,
        videoPath: media.videoPath,
        landscapeCoverPath: media.landscapeCoverPath,
        portraitCoverPath: media.portraitCoverPath,
        platforms,
        accountIds: {},
        scheduleMode,
        scheduleAt: overrideScheduleAt || scheduleAt,
        douyinVisibility,
      });
      notify({
        kind: "success",
        text: `已发起 ${started.runs.length} 个平台发布任务，正在调起本机浏览器自动执行`,
      });
      await loadState();
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setPublishingRecordId(null);
    }
  };

  const handleGenerateCopy = async (item: SchedulePublishItem) => {
    setGeneratingCopy(true);
    try {
      const res = await window.workbench.generatePublishCopy({
        teacher: item.teacher,
        title: draftTitle.trim() || item.title,
        transcript: item.transcript,
      });
      setDraftDesc(res.description);
      setDraftTags(res.tags.join(" "));
      notify({
        kind: "success",
        text: res.source === "ai" ? "AI 已生成简介与话题标签" : "已按规则生成简介与话题标签",
      });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setGeneratingCopy(false);
    }
  };

  const handleReserveSlots = async () => {
    const teacher = reserveTeacher.trim();
    if (!teacher) {
      notify({ kind: "error", text: "请选择要提前占坑的老师" });
      return;
    }
    setReserving(true);
    try {
      const res = await window.workbench.reserveScheduleSlots({ teacher, count: reserveCount });
      setState(res.state);
      setShowReserveSlots(false);
      notify({
        kind: "success",
        text: `已为「${teacher}」预留 ${res.createdCount} 个坑位：${res.labels.join("、")}`,
      });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setReserving(false);
    }
  };

  const handleDueAction = async (
    recordId: string,
    action: "defer_1d" | "mark_urgent" | "cancel_slot",
  ) => {
    setDueBusyId(recordId);
    try {
      const next = await window.workbench.handleDueMissingSlot({ recordId, action });
      setState(next);
      const label =
        action === "defer_1d" ? "已顺延改期 +1 天" : action === "mark_urgent" ? "已标为加急" : "已取消占坑";
      notify({ kind: "success", text: label });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setDueBusyId(null);
    }
  };

  const teacherOptions = useMemo(() => {
    const names = new Set<string>();
    for (const acc of accounts) if (acc.name?.trim()) names.add(acc.name.trim());
    for (const item of state?.scheduleItems ?? []) if (item.teacher?.trim()) names.add(item.teacher.trim());
    for (const t of state?.teachers ?? []) if (t.name?.trim()) names.add(t.name.trim());
    return [...names];
  }, [accounts, state]);

  const scheduleTeachers = useMemo(() => {
    const names = new Set<string>();
    for (const item of state?.scheduleItems ?? []) {
      if (item.teacher?.trim()) names.add(item.teacher.trim());
    }
    return [...names];
  }, [state]);

  const runsByRecord = useMemo(
    () => latestRunsByRecord(state?.runs ?? []),
    [state?.runs],
  );

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (state?.scheduleItems ?? []).filter((item) => {
      if (teacherFilter !== "all" && item.teacher !== teacherFilter) return false;
      const media = effectiveMediaFor(item);
      if (onlyMatched && !media.videoPath) return false;
      if (q) {
        const hay = `${item.title} ${item.contentCode} ${item.clipUid} ${item.teacher}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [state?.scheduleItems, teacherFilter, onlyMatched, query, manualOverrides]);

  const boundCountFor = (teacherName: string, platform: PublisherPlatform) => {
    const teacher = state?.teachers.find((t) => t.name === teacherName);
    if (!teacher) return undefined;
    return state?.accounts.find(
      (a) => a.teacherId === teacher.id && a.platform === platform && a.status === "bound",
    );
  };

  const chromeAvailable = state?.browserAvailability.some((b) => b.available) ?? true;

  return (
    <div className="pub-view">
      <header className="pub-header crystal-card">
        <div className="pub-header-copy">
          <h1>发布</h1>
          <p>读取共享盘成片与双封面，用本机账号定时发抖音 / 视频号并自动回标排期表</p>
        </div>
        <div className="pub-header-actions">
          <button
            type="button"
            className={`button small ${state?.shareRootExists ? "secondary" : "primary"}`}
            onClick={() => void handleChooseRoot()}
          >
            {state?.shareRootExists
              ? `目录：${pathLeaf(state.shareRootPath)}`
              : "选择成片共享盘根目录"}
          </button>
          <button
            type="button"
            className="button small secondary"
            disabled={syncing}
            onClick={() => void handleSyncSchedule()}
          >
            {syncing ? "同步中…" : "刷新排期"}
          </button>
          <button
            type="button"
            className={`button small ${showReserveSlots ? "primary" : "secondary"}`}
            onClick={() => setShowReserveSlots((prev) => !prev)}
          >
            提前占坑
          </button>
          <button
            type="button"
            className={`button small ${showAccounts ? "primary" : "secondary"}`}
            onClick={() => setShowAccounts((prev) => !prev)}
          >
            本机账号（{state?.accounts.filter((a) => a.status === "bound").length ?? 0}）
          </button>
        </div>
      </header>

      {showReserveSlots && (
        <section className="crystal-card pub-accounts-card">
          <div className="pub-section-head">
            <div>
              <h2>提前占坑（排期表自动按节奏排空位）</h2>
              <small>先在飞书排期表预留「【占坑】切片一 / 二 / 三」，之后导出新切片时自动按序填坑，无需手改日期。</small>
            </div>
          </div>
          <div className="pub-account-add">
            <input
              list="pub-reserve-teachers"
              value={reserveTeacher}
              onChange={(e) => setReserveTeacher(e.target.value)}
              placeholder="老师姓名（如：刘老师、胡老师）"
            />
            <datalist id="pub-reserve-teachers">
              {teacherOptions.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <select
              value={reserveCount}
              onChange={(e) => setReserveCount(Number(e.target.value))}
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>预留 {n} 个坑位</option>
              ))}
            </select>
            <button
              type="button"
              className="button small primary"
              disabled={reserving}
              onClick={() => void handleReserveSlots()}
            >
              {reserving ? "正在占坑…" : "一键写入排期表"}
            </button>
          </div>
        </section>
      )}

      {state && state.shareRootPath && !state.shareRootExists && (
        <section className="pub-banner warn" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <span>
            <strong>共享盘未连接：</strong>
            {state.shareStatus?.message || `当前无法访问 ${state.shareRootPath}，可能因电脑休眠已断开。`}
          </span>
          <button
            type="button"
            className="button small primary"
            disabled={reconnectingShare}
            onClick={() => void handleReconnectShare()}
          >
            {reconnectingShare ? "正在重连…" : "重新连接共享盘"}
          </button>
        </section>
      )}

      {state && state.scheduleItems.some((item) => item.isDueTodayMissingMedia) && (
        <section className="pub-banner warn pub-due-card">
          <strong>今日有 {state.scheduleItems.filter((item) => item.isDueTodayMissingMedia).length} 条排期已到发布当天，但共享盘尚未匹配到成片：</strong>
          <div className="pub-due-list">
            {state.scheduleItems
              .filter((item) => item.isDueTodayMissingMedia)
              .map((due) => (
                <div key={due.recordId} className="pub-due-row">
                  <span>
                    <b>{due.teacher}</b> · {due.title}（{due.publishTimeLabel}）
                  </span>
                  <div className="pub-run-btns">
                    <button
                      type="button"
                      className="button small secondary"
                      disabled={dueBusyId === due.recordId}
                      onClick={() => void handleDueAction(due.recordId, "defer_1d")}
                    >
                      顺延 +1 天
                    </button>
                    <button
                      type="button"
                      className="button small secondary"
                      disabled={dueBusyId === due.recordId}
                      onClick={() => void handleDueAction(due.recordId, "mark_urgent")}
                    >
                      标加急
                    </button>
                    <button
                      type="button"
                      className="button small ghost"
                      disabled={dueBusyId === due.recordId}
                      onClick={() => void handleDueAction(due.recordId, "cancel_slot")}
                    >
                      取消占坑
                    </button>
                  </div>
                </div>
              ))}
          </div>
        </section>
      )}

      {!chromeAvailable && (
        <div className="pub-banner warn">
          未检测到 Google Chrome 或 Microsoft Edge，请先安装浏览器后再扫码绑定与定时发布。
        </div>
      )}

      {state?.lastError && (
        <div className="pub-banner error">{state.lastError}</div>
      )}

      {showAccounts && (
        <section className="crystal-card pub-accounts-card">
          <div className="pub-section-head">
            <div>
              <h2>本机发布账号</h2>
              <small>登录态只保存在你当前电脑本地，每个老师与平台使用独立 Chrome 窗口，互不串号。</small>
            </div>
          </div>
          <div className="pub-account-add">
            <input
              list="pub-teacher-suggestions"
              value={newTeacherName}
              onChange={(e) => setNewTeacherName(e.target.value)}
              placeholder="老师姓名（如：刘老师、胡老师）"
            />
            <datalist id="pub-teacher-suggestions">
              {teacherOptions.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <select
              value={newPlatform}
              onChange={(e) => setNewPlatform(e.target.value as PublisherPlatform)}
            >
              <option value="douyin">抖音</option>
              <option value="tencent">视频号</option>
              <option value="xiaohongshu">小红书</option>
              <option value="kuaishou">快手</option>
              <option value="bilibili">B站</option>
            </select>
            <button
              type="button"
              className="button small primary"
              disabled={accountBusy === "add"}
              onClick={() => void handleAddAccount()}
            >
              添加本机账号
            </button>
          </div>
          {state && state.accounts.length > 0 ? (
            <div className="pub-account-list">
              {state.accounts.map((acc) => {
                const teacherName =
                  state.teachers.find((t) => t.id === acc.teacherId)?.name || "未命名老师";
                const session = state.browserSessions[acc.id];
                const check = state.browserChecks[acc.id];
                const isBound = acc.status === "bound";
                const awaitingConfirm = session?.state === "awaiting_confirmation";
                return (
                  <div key={acc.id} className="pub-account-row">
                    <div className="pub-account-meta">
                      <strong>
                        {teacherName} · {PUBLISHER_PLATFORM_LABELS[acc.platform]}
                      </strong>
                      <span className={`pub-pill ${isBound ? "ok" : awaitingConfirm ? "warn" : ""}`}>
                        {isBound
                          ? `已绑定${acc.binding?.displayName ? `（${acc.binding.displayName}）` : ""}`
                          : awaitingConfirm
                            ? "待确认绑定"
                            : "未绑定"}
                      </span>
                      {(session?.message || check?.message) && (
                        <small>{session?.message || check?.message}</small>
                      )}
                    </div>
                    <div className="pub-account-btns">
                      <button
                        type="button"
                        className="button small secondary"
                        disabled={Boolean(accountBusy)}
                        onClick={() => void handleAccountAction(acc.id, "open")}
                      >
                        {session?.windowOpen ? "聚焦 Chrome" : "打开 Chrome 登录"}
                      </button>
                      {awaitingConfirm && (
                        <button
                          type="button"
                          className="button small primary"
                          disabled={Boolean(accountBusy)}
                          onClick={() => void handleAccountAction(acc.id, "confirm")}
                        >
                          确认绑定
                        </button>
                      )}
                      {isBound && (
                        <button
                          type="button"
                          className="button small secondary"
                          disabled={Boolean(accountBusy)}
                          onClick={() => void handleAccountAction(acc.id, "inspect")}
                        >
                          检查登录
                        </button>
                      )}
                      {session?.windowOpen && (
                        <button
                          type="button"
                          className="button small ghost"
                          disabled={Boolean(accountBusy)}
                          onClick={() => void handleAccountAction(acc.id, "close")}
                        >
                          关闭窗口
                        </button>
                      )}
                      {isBound && (
                        <button
                          type="button"
                          className="button small ghost"
                          disabled={Boolean(accountBusy)}
                          onClick={() => void handleAccountAction(acc.id, "unbind")}
                        >
                          解绑
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <small className="pub-empty-hint">
              暂未添加本机发布账号。输入老师姓名并选择抖音或视频号，扫码登录一次即可。
            </small>
          )}
        </section>
      )}

      <section className="crystal-card pub-filter-bar">
        <div className="pub-filter-pills">
          <select
            className="pub-teacher-select"
            value={teacherFilter}
            onChange={(e) => setTeacherFilter(e.target.value)}
            aria-label="按老师筛选"
          >
            <option value="all">全部老师（{state?.scheduleItems.length ?? 0}）</option>
            {scheduleTeachers.map((name) => {
              const count = (state?.scheduleItems ?? []).filter((i) => i.teacher === name).length;
              return (
                <option key={name} value={name}>
                  {name}（{count}）
                </option>
              );
            })}
          </select>
          <button
            type="button"
            className={`button small ${onlyMatched ? "primary" : "secondary"}`}
            onClick={() => setOnlyMatched((v) => !v)}
          >
            只看已匹配成片
          </button>
        </div>
        <input
          className="pub-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜标题或编号"
        />
      </section>

      <section className="pub-list">
        {loading && !state ? (
          <div className="crystal-card pub-empty">正在读取发布状态…</div>
        ) : filteredItems.length === 0 ? (
          <div className="crystal-card pub-empty">
            {state?.scheduleItems.length
              ? "当前筛选条件下没有切片，可清空搜索或切换老师。"
              : "还没有拉取到排期切片，请先点右上角「刷新排期」。"}
          </div>
        ) : (
          filteredItems.map((item) => {
            const media = effectiveMediaFor(item);
            const itemRuns = runsByRecord.get(item.recordId);
            const isOpen = expandedRecordId === item.recordId;
            return (
              <article key={item.recordId} className="crystal-card pub-item-card">
                <div className="pub-item-main">
                  <div className="pub-item-info">
                    <div className="pub-item-meta">
                      {item.contentCode && (
                        <span className="pub-code-pill">{item.contentCode}</span>
                      )}
                      <span className="pub-teacher-pill">{item.teacher || "未标老师"}</span>
                      <span className="pub-time-label">{item.publishTimeLabel}</span>
                      {item.douyinStatus && item.douyinStatus !== "不发" && (
                        <span className="pub-pill ok">抖音：{item.douyinStatus}</span>
                      )}
                      {item.tencentStatus && item.tencentStatus !== "不发" && (
                        <span className="pub-pill ok">视频号：{item.tencentStatus}</span>
                      )}
                    </div>
                    <h3>{item.title}</h3>
                    <div className="pub-media-strip">
                      <span className={`pub-asset-dot ${media.videoPath ? "ok" : "miss"}`}>
                        成片：{media.videoName ? `${media.videoName}${media.videoSize ? ` (${formatMb(media.videoSize)})` : ""}` : "未匹配"}
                      </span>
                      <span className={`pub-asset-dot ${media.portraitCoverPath ? "ok" : "miss"}`}>
                        竖封面：{media.portraitCoverName || "未匹配"}
                      </span>
                      <span className={`pub-asset-dot ${media.landscapeCoverPath ? "ok" : "miss"}`}>
                        横封面：{media.landscapeCoverName || "未匹配"}
                      </span>
                    </div>
                  </div>
                  <div className="pub-item-actions">
                    <button
                      type="button"
                      className="button small secondary"
                      disabled={!media.videoPath}
                      onClick={() => void handleDownloadLocal(item)}
                      title="把当前成片与封面保存到本机电脑文件夹"
                    >
                      下载到本地
                    </button>
                    <button
                      type="button"
                      className={`button small ${isOpen ? "ghost" : "primary"}`}
                      onClick={() => openPublishDrawer(item)}
                    >
                      {isOpen ? "收起" : "定时发布"}
                    </button>
                  </div>
                </div>

                {itemRuns && Object.keys(itemRuns).length > 0 && (
                  <div className="pub-run-strip">
                    {(["douyin", "tencent", "xiaohongshu", "kuaishou", "bilibili"] as PublisherPlatform[]).map((platform) => {
                      const run = itemRuns[platform];
                      if (!run) return null;
                      const isActive = ACTIVE_RUN_STATUSES.has(run.status);
                      return (
                        <div key={run.id} className="pub-run-row">
                          <span className={`pub-pill ${run.status === "submitted" ? "ok" : run.status === "failed" ? "err" : isActive ? "warn" : ""}`}>
                            {PUBLISHER_PLATFORM_LABELS[platform]} · {RUN_STATUS_LABELS[run.status] || run.status}
                            {typeof run.progress === "number" && isActive ? ` ${run.progress}%` : ""}
                          </span>
                          <small>{run.error || run.detail || run.events.at(-1)?.message || ""}</small>
                          <div className="pub-run-btns">
                            {isActive && (
                              <button
                                type="button"
                                className="button small ghost"
                                onClick={() => void window.workbench.cancelPublisherRun(run.id).then(loadState)}
                              >
                                停止
                              </button>
                            )}
                            {(run.status === "awaiting_verification" || run.status === "submitted") && (
                              <button
                                type="button"
                                className="button small secondary"
                                onClick={() =>
                                  void window.workbench
                                    .inspectPublisherRunResult(run.id)
                                    .then(() => {
                                      notify({ kind: "info", text: "已刷新平台核查结果" });
                                      return loadState();
                                    })
                                    .catch((e) => notify({ kind: "error", text: String(e?.message || e) }))
                                }
                              >
                                核查作品
                              </button>
                            )}
                            {run.workUrl && (
                              <button
                                type="button"
                                className="button small ghost"
                                onClick={() =>
                                  void window.workbench
                                    .openPublisherWorkUrl(run.id)
                                    .catch((e) => notify({ kind: "error", text: String(e?.message || e) }))
                                }
                              >
                                查看作品
                              </button>
                            )}
                            {run.status === "failed" && (
                              <button
                                type="button"
                                className="button small secondary"
                                disabled={publishingRecordId === item.recordId}
                                onClick={() => void handleStartPublish(item, [platform], run.schedule?.at)}
                              >
                                仅重试{PUBLISHER_PLATFORM_LABELS[platform]}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {isOpen && (
                  <div className="pub-drawer">
                    <div className="pub-drawer-grid">
                      <div className="pub-field">
                        <span>手动补选素材（如共享盘未命中）</span>
                        <div className="pub-manual-btns">
                          <button type="button" className="button small secondary" onClick={() => void pickManualFile(item.recordId, "videoPath")}>
                            选成片
                          </button>
                          <button type="button" className="button small secondary" onClick={() => void pickManualFile(item.recordId, "portraitCoverPath")}>
                            选竖封面
                          </button>
                          <button type="button" className="button small secondary" onClick={() => void pickManualFile(item.recordId, "landscapeCoverPath")}>
                            选横封面
                          </button>
                        </div>
                      </div>
                      <div className="pub-field">
                        <span>发布平台（需先在本机扫码绑定）</span>
                        <div className="pub-checks">
                          {(["douyin", "tencent"] as PublisherPlatform[]).map((platform) => {
                            const bound = boundCountFor(item.teacher, platform);
                            const checked = selectedPlatforms.includes(platform);
                            return (
                              <label key={platform} className="pub-check-chip">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    setSelectedPlatforms((prev) =>
                                      e.target.checked
                                        ? [...new Set([...prev, platform])]
                                        : prev.filter((p) => p !== platform),
                                    );
                                  }}
                                />
                                <span>{PUBLISHER_PLATFORM_LABELS[platform]}</span>
                                <small>{bound ? "已绑" : "未绑"}</small>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                      <div className="pub-field">
                        <span>发布时间（北京时间）</span>
                        <div className="pub-time-row">
                          <select
                            value={scheduleMode}
                            onChange={(e) => setScheduleMode(e.target.value as "scheduled" | "immediate")}
                          >
                            <option value="scheduled">定时发布</option>
                            <option value="immediate">立即发布</option>
                          </select>
                          {scheduleMode === "scheduled" && (
                            <input
                              type="datetime-local"
                              value={scheduleAt}
                              onChange={(e) => setScheduleAt(e.target.value)}
                            />
                          )}
                        </div>
                        <small>抖音要求至少 2 小时后（含准备余量）；视频号至少 5 分钟后。</small>
                      </div>
                      {selectedPlatforms.includes("douyin") && (
                        <div className="pub-field">
                          <span>抖音可见性</span>
                          <div className="pub-checks">
                            <label className="pub-check-chip">
                              <input
                                type="radio"
                                name={`vis-${item.recordId}`}
                                checked={douyinVisibility === "public"}
                                onChange={() => setDouyinVisibility("public")}
                              />
                              <span>公开</span>
                            </label>
                            <label className="pub-check-chip">
                              <input
                                type="radio"
                                name={`vis-${item.recordId}`}
                                checked={douyinVisibility === "self"}
                                onChange={() => setDouyinVisibility("self")}
                              />
                              <span>仅自己可见</span>
                            </label>
                          </div>
                        </div>
                      )}
                      <label className="pub-field pub-full">
                        <span>发布标题（抖音上限 30 字）</span>
                        <input value={draftTitle} onChange={(e) => setDraftTitle(e.target.value)} />
                      </label>
                      <label className="pub-field pub-full">
                        <span className="pub-field-head">
                          <span>简介正文与话题标签（空格或逗号分隔，无需加 #）</span>
                          <button
                            type="button"
                            className="button small secondary"
                            disabled={generatingCopy}
                            onClick={() => void handleGenerateCopy(item)}
                          >
                            {generatingCopy ? "AI 生成中…" : "AI 一键生成简介与标签"}
                          </button>
                        </span>
                        <textarea rows={2} value={draftDesc} onChange={(e) => setDraftDesc(e.target.value)} placeholder="简介正文（可点右上角 AI 生成）" />
                        <input value={draftTags} onChange={(e) => setDraftTags(e.target.value)} placeholder="话题标签，如：高考志愿 大学生就业 校招" />
                        {(state?.commonTagsByTeacher[item.teacher]?.length ?? 0) > 0 && (
                          <div className="pub-tag-chips">
                            <small>常用标签：</small>
                            {(state?.commonTagsByTeacher[item.teacher] ?? []).slice(0, 8).map((tag) => (
                              <button
                                key={tag}
                                type="button"
                                className="pub-tag-chip"
                                onClick={() => {
                                  const existing = draftTags
                                    .split(/[\s,，;；#]+/)
                                    .map((t) => t.trim())
                                    .filter(Boolean);
                                  if (!existing.includes(tag)) {
                                    setDraftTags([...existing, tag].join(" "));
                                  }
                                }}
                              >
                                +{tag}
                              </button>
                            ))}
                          </div>
                        )}
                      </label>
                    </div>
                    <div className="pub-drawer-foot">
                      <small>提交成功后自动回标飞书排期表；某平台失败仅需单独重试该平台。</small>
                      <button
                        type="button"
                        className="button primary"
                        disabled={publishingRecordId === item.recordId}
                        onClick={() => void handleStartPublish(item)}
                      >
                        {publishingRecordId === item.recordId
                          ? "正在发起…"
                          : scheduleMode === "scheduled"
                            ? "确认发起定时发布"
                            : "确认立即发布"}
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })
        )}
      </section>
    </div>
  );
}
