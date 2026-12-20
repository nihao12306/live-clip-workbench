import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AccountProfile } from "../shared/types";
import {
  buildSnapshotFromAccount,
  cloneRuleValue,
  diffRuleSnapshots,
  ensureTeacherRuleConfig,
  FEEDBACK_REMINDER_THRESHOLD,
  GLOBAL_RULE_ACCOUNT_ID,
  MAX_ACTIVE_SHORT_EXAMPLES,
  normalizeStringList,
  RULE_CHANGE_ACTION_LABELS,
  RULE_CHANGE_TARGET_LABELS,
  RULE_VERSION_SOURCE_LABELS,
  snapshotFromGlobalProfile,
  type GlobalRuleProfile,
  type TeacherFeedbackEntry,
  type TeacherRuleItem,
  type TeacherRuleProposalBatch,
  type TeacherRuleProposalChange,
  type TeacherRuleSnapshot,
  type TeacherShortExample,
} from "../shared/teacher-rules";

type RuleTab = "current" | "upgrade" | "versions";
type Toast = { kind: "success" | "error" | "info"; text: string };

function TagEditor({
  label,
  hint,
  values,
  placeholder,
  tone = "neutral",
  onChange,
}: {
  label: string;
  hint?: string;
  values: string[];
  placeholder: string;
  tone?: "neutral" | "accent" | "danger";
  onChange: (next: string[]) => void;
}) {
  const [input, setInput] = useState("");
  const commit = () => {
    const tokens = input
      .split(/[，,、\n]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (!tokens.length) return;
    onChange(normalizeStringList([...values, ...tokens]));
    setInput("");
  };
  return (
    <div className="tr-field">
      <div className="tr-field-head">
        <span className="tr-label">{label}</span>
        {hint && <small className="tr-hint">{hint}</small>}
      </div>
      <div className="tr-tag-list">
        {values.length ? (
          values.map((tag) => (
            <span key={tag} className={`tr-tag tr-tag-${tone}`}>
              {tag}
              <button
                type="button"
                aria-label={`移除 ${tag}`}
                onClick={() => onChange(values.filter((item) => item !== tag))}
              >
                ×
              </button>
            </span>
          ))
        ) : (
          <span className="tr-empty-inline">暂未添加</span>
        )}
      </div>
      <div className="tr-inline-add">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
          placeholder={placeholder}
        />
        <button type="button" className="button small" onClick={commit} disabled={!input.trim()}>
          添加
        </button>
      </div>
    </div>
  );
}

export function TeacherRulesView({
  accounts,
  notify,
  refresh,
}: {
  accounts: AccountProfile[];
  notify: (toast: Toast) => void;
  refresh: () => Promise<void>;
}) {
  const [globalProfile, setGlobalProfile] = useState<GlobalRuleProfile | null>(null);
  const [selectedId, setSelectedId] = useState<string>(GLOBAL_RULE_ACCOUNT_ID);
  const [tab, setTab] = useState<RuleTab>("current");
  const [draft, setDraft] = useState<TeacherRuleSnapshot | null>(null);
  const [aliasesInput, setAliasesInput] = useState("");
  const [dirty, setDirty] = useState(false);
  const lastSyncedKeyRef = useRef("");
  const lastFeedbackKeyRef = useRef("");
  const [busy, setBusy] = useState(false);
  const [newRuleText, setNewRuleText] = useState("");
  const [batchPasteOpen, setBatchPasteOpen] = useState(false);
  const [batchPasteText, setBatchPasteText] = useState("");

  // New teacher modal
  const [creatingTeacher, setCreatingTeacher] = useState(false);
  const [newTeacherName, setNewTeacherName] = useState("");

  // Short example inline composer
  const [addingExample, setAddingExample] = useState(false);
  const [exKind, setExKind] = useState<"positive" | "negative">("positive");
  const [exTitle, setExTitle] = useState("");
  const [exHook, setExHook] = useState("");
  const [exExcerpt, setExExcerpt] = useState("");
  const [exNote, setExNote] = useState("");
  const [exSource, setExSource] = useState("");

  // Upgrade / external import
  const [feedbacks, setFeedbacks] = useState<TeacherFeedbackEntry[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importFilePath, setImportFilePath] = useState("");
  const [importSourceLabel, setImportSourceLabel] = useState("");
  const [editingChanges, setEditingChanges] = useState<Record<string, TeacherRuleProposalChange[]>>({});

  // Version diff preview
  const [expandedVersion, setExpandedVersion] = useState<number | null>(null);

  const isGlobal = selectedId === GLOBAL_RULE_ACCOUNT_ID;
  const selectedAccount = useMemo(
    () => (isGlobal ? undefined : accounts.find((item) => item.id === selectedId)),
    [accounts, isGlobal, selectedId],
  );

  const loadGlobal = useCallback(async () => {
    try {
      const profile = await window.workbench.getGlobalRules();
      setGlobalProfile(profile);
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    }
  }, [notify]);

  const loadFeedbacks = useCallback(async (targetId: string) => {
    try {
      const list = await window.workbench.listTeacherFeedbacks(targetId);
      setFeedbacks(list);
    } catch {
      setFeedbacks([]);
    }
  }, []);

  useEffect(() => {
    void loadGlobal();
  }, [loadGlobal]);

  useEffect(() => {
    if (!isGlobal && !selectedAccount && accounts.length) {
      setSelectedId(GLOBAL_RULE_ACCOUNT_ID);
    }
  }, [accounts.length, isGlobal, selectedAccount]);

  // Sync draft ONLY when switching target or when server data actually changes while clean.
  // App.tsx polls getSnapshot() every 2.5s, which produces fresh AccountProfile object
  // references even when nothing changed — never overwrite user edits on background polls!
  const syncSignature = useMemo(() => {
    if (isGlobal) {
      if (!globalProfile) return "";
      return `global::${globalProfile.updatedAt ?? ""}::${globalProfile.ruleConfig?.currentVersion ?? 0}`;
    }
    if (!selectedAccount) return "";
    return `acc::${selectedAccount.id}::${selectedAccount.updatedAt ?? ""}::${selectedAccount.ruleConfig?.currentVersion ?? 0}`;
  }, [globalProfile, isGlobal, selectedAccount]);

  useEffect(() => {
    if (!syncSignature) return;
    const switchedTarget = !lastSyncedKeyRef.current.startsWith(
      isGlobal ? "global::" : `acc::${selectedAccount?.id ?? ""}::`,
    );
    if (!switchedTarget && (dirty || lastSyncedKeyRef.current === syncSignature)) {
      return;
    }
    if (isGlobal && globalProfile) {
      const next = snapshotFromGlobalProfile(globalProfile);
      setDraft(next);
      setAliasesInput(next.aliases.join("，"));
      setDirty(false);
      lastSyncedKeyRef.current = syncSignature;
    } else if (!isGlobal && selectedAccount) {
      const next = buildSnapshotFromAccount(selectedAccount);
      setDraft(next);
      setAliasesInput(next.aliases.join("，"));
      setDirty(false);
      lastSyncedKeyRef.current = syncSignature;
    }
    if (switchedTarget) {
      setExpandedVersion(null);
    }
    if (lastFeedbackKeyRef.current !== syncSignature) {
      lastFeedbackKeyRef.current = syncSignature;
      void loadFeedbacks(selectedId);
    }
  }, [dirty, globalProfile, isGlobal, loadFeedbacks, selectedAccount, selectedId, syncSignature]);

  const currentRuleConfig = useMemo(() => {
    if (isGlobal) return globalProfile?.ruleConfig;
    return selectedAccount ? ensureTeacherRuleConfig(selectedAccount) : undefined;
  }, [globalProfile, isGlobal, selectedAccount]);

  const pendingBatches = useMemo(
    () => (currentRuleConfig?.pendingProposals ?? []).filter((b) => b.status === "pending"),
    [currentRuleConfig],
  );

  // Sync editable changes map when pending batches update
  useEffect(() => {
    setEditingChanges((prev) => {
      const next: Record<string, TeacherRuleProposalChange[]> = {};
      for (const batch of pendingBatches) {
        next[batch.id] = prev[batch.id] ?? cloneRuleValue(batch.changes);
      }
      return next;
    });
  }, [pendingBatches]);

  const activeFeedbacks = useMemo(
    () => feedbacks.filter((item) => !item.archived && !item.muted),
    [feedbacks],
  );

  const selectTarget = (targetId: string) => {
    if (targetId === selectedId) return;
    if (dirty && !window.confirm("当前规则有未保存的修改，切换会放弃修改，确定继续吗？")) return;
    setSelectedId(targetId);
    setTab("current");
  };

  const updateDraft = (updater: (current: TeacherRuleSnapshot) => TeacherRuleSnapshot) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    setDirty(true);
  };

  const saveCurrent = async () => {
    if (!draft) return;
    if (!isGlobal && !draft.name.trim()) {
      notify({ kind: "error", text: "请填写老师名称" });
      return;
    }
    setBusy(true);
    try {
      if (isGlobal) {
        const updated = await window.workbench.saveGlobalRules({ snapshot: draft });
        setGlobalProfile(updated);
      } else {
        await window.workbench.saveTeacherRuleProfile({
          accountId: selectedAccount?.id,
          snapshot: draft,
        });
        await refresh();
      }
      setDirty(false);
      notify({ kind: "success", text: "规则已保存，并生成新版本快照" });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const createNewTeacher = async () => {
    const name = newTeacherName.trim();
    if (!name) {
      notify({ kind: "error", text: "请先填写老师名称" });
      return;
    }
    setBusy(true);
    try {
      const created = await window.workbench.saveTeacherRuleProfile({
        snapshot: {
          name,
          aliases: [],
          vertical: "教育",
          audience: "",
          selectionRules: [],
          recallKeywords: [],
          editingStyle: "",
          fillerWords: [],
          forbiddenTopics: [],
          sensitiveWords: [],
          shortExamples: [],
        },
        summary: `新建「${name}」规则档案`,
      });
      setCreatingTeacher(false);
      setNewTeacherName("");
      await refresh();
      setSelectedId(created.id);
      setTab("current");
      notify({ kind: "success", text: `已创建「${created.name}」，可随时补充规则或导入外部复盘` });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const deleteSelectedTeacher = async () => {
    if (!selectedAccount) return;
    if (!window.confirm(`确认删除「${selectedAccount.name}」的规则档案？删除后不可撤销。`)) return;
    setBusy(true);
    try {
      await window.workbench.deleteAccount(selectedAccount.id);
      setSelectedId(GLOBAL_RULE_ACCOUNT_ID);
      await refresh();
      notify({ kind: "success", text: `已删除「${selectedAccount.name}」` });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const addSingleRule = () => {
    const text = newRuleText.trim();
    if (!text) return;
    const item: TeacherRuleItem = {
      id: `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      text,
      enabled: true,
      source: "manual",
      updatedAt: new Date().toISOString(),
    };
    updateDraft((cur) => ({ ...cur, selectionRules: [...cur.selectionRules, item] }));
    setNewRuleText("");
  };

  const addBatchRules = () => {
    const lines = batchPasteText
      .split(/\r?\n/)
      .map((line) => line.replace(/^(?:\d+[.、)）]|[-•*])\s*/u, "").trim())
      .filter(Boolean);
    if (!lines.length) return;
    const now = new Date().toISOString();
    const added: TeacherRuleItem[] = lines.map((text, index) => ({
      id: `rule_${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 5)}`,
      text,
      enabled: true,
      source: "manual",
      updatedAt: now,
    }));
    updateDraft((cur) => ({ ...cur, selectionRules: [...cur.selectionRules, ...added] }));
    setBatchPasteText("");
    setBatchPasteOpen(false);
  };

  const addShortExample = () => {
    if (!exTitle.trim() || !exExcerpt.trim()) {
      notify({ kind: "error", text: "请至少填写短例标题和正文摘要" });
      return;
    }
    const activeCount = (draft?.shortExamples ?? []).filter((item) => item.enabled).length;
    const item: TeacherShortExample = {
      id: `ex_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      kind: exKind,
      title: exTitle.trim(),
      hook: exHook.trim() || undefined,
      excerpt: exExcerpt.trim(),
      note: exNote.trim() || undefined,
      sourceLabel: exSource.trim() || "手动录入",
      enabled: activeCount < MAX_ACTIVE_SHORT_EXAMPLES,
      createdAt: new Date().toISOString(),
    };
    updateDraft((cur) => ({ ...cur, shortExamples: [item, ...cur.shortExamples] }));
    setExTitle("");
    setExHook("");
    setExExcerpt("");
    setExNote("");
    setExSource("");
    setAddingExample(false);
    if (activeCount >= MAX_ACTIVE_SHORT_EXAMPLES) {
      notify({ kind: "info", text: `已收录短例（已启用数已达 ${MAX_ACTIVE_SHORT_EXAMPLES} 条上限，新短例暂为未启用状态，可手动切换）` });
    }
  };

  const handleDistillFeedback = async () => {
    setBusy(true);
    try {
      const batch = await window.workbench.distillFeedbackProposals(selectedId);
      if (isGlobal) await loadGlobal();
      else await refresh();
      setEditingChanges((prev) => ({ ...prev, [batch.id]: cloneRuleValue(batch.changes) }));
      notify({ kind: "success", text: `已提炼出 ${batch.changes.length} 条规则建议，请勾选确认后合入` });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const handlePickProposalFile = async () => {
    try {
      const files = await window.workbench.selectFiles({ type: "document", multiple: false });
      if (files[0]) {
        setImportFilePath(files[0]);
      }
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    }
  };

  const handleImportExternal = async () => {
    if (!importText.trim() && !importFilePath.trim()) {
      notify({ kind: "error", text: "请粘贴复盘文字 / 飞书文档链接，或选择一个本地文档" });
      return;
    }
    setBusy(true);
    try {
      const batch = await window.workbench.importExternalProposal({
        targetId: selectedId,
        rawText: importText.trim() || undefined,
        filePath: importFilePath.trim() || undefined,
        sourceLabel: importSourceLabel.trim() || undefined,
      });
      if (isGlobal) await loadGlobal();
      else await refresh();
      setEditingChanges((prev) => ({ ...prev, [batch.id]: cloneRuleValue(batch.changes) }));
      setImportOpen(false);
      setImportText("");
      setImportFilePath("");
      setImportSourceLabel("");
      notify({ kind: "success", text: `解析完成：共整理出 ${batch.changes.length} 条差异建议，请审查后合入` });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const handleApplyBatch = async (batch: TeacherRuleProposalBatch) => {
    const changes = editingChanges[batch.id] ?? batch.changes;
    if (!changes.some((item) => item.selected !== false)) {
      notify({ kind: "error", text: "请至少勾选一条要合入的建议" });
      return;
    }
    setBusy(true);
    try {
      await window.workbench.applyRuleProposalBatch({
        targetId: selectedId,
        batchId: batch.id,
        changes,
      });
      if (isGlobal) await loadGlobal();
      else await refresh();
      await loadFeedbacks(selectedId);
      notify({ kind: "success", text: "已合入正式规则并生成新版本（涉及的近期反馈已自动归档，不再重复喂料）" });
      setTab("current");
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const handleDismissBatch = async (batchId: string) => {
    setBusy(true);
    try {
      await window.workbench.dismissRuleProposalBatch(selectedId, batchId);
      if (isGlobal) await loadGlobal();
      else await refresh();
      notify({ kind: "info", text: "已忽略本批建议" });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleMuteFeedback = async (entry: TeacherFeedbackEntry) => {
    try {
      await window.workbench.toggleFeedbackMuted(selectedId, entry.key, !entry.muted);
      await loadFeedbacks(selectedId);
      notify({ kind: "info", text: entry.muted ? "已恢复参考该条反馈" : "已屏蔽该条反馈，后续切片不再参考" });
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    }
  };

  const handleRollback = async (version: number) => {
    if (!window.confirm(`确定恢复到 v${version} 的规则配置吗？当前规则会被保留在版本历史里，随时可再切回。`)) return;
    setBusy(true);
    try {
      if (isGlobal) {
        const updated = await window.workbench.rollbackGlobalRules(version);
        setGlobalProfile(updated);
      } else if (selectedAccount) {
        await window.workbench.rollbackTeacherRuleVersion(selectedAccount.id, version);
        await refresh();
      }
      notify({ kind: "success", text: `已恢复到 v${version} 并生成新版本记录` });
      setTab("current");
    } catch (error) {
      notify({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const activeExampleCount = (draft?.shortExamples ?? []).filter((item) => item.enabled).length;
  const versions = [...(currentRuleConfig?.versions ?? [])].sort((a, b) => b.version - a.version);
  const globalPendingCount = (globalProfile?.ruleConfig.pendingProposals ?? []).filter((b) => b.status === "pending").length;

  return (
    <div className="page teacher-rules-page">
      <header className="page-header tr-page-header">
        <div>
          <span className="eyebrow">TEACHER RULES</span>
          <h1>老师规则</h1>
          <p>管理所有老师共用的通用规则，以及每位老师的专属选题标准、编稿风格、硬红线与精选短例。</p>
        </div>
        <button className="button primary" onClick={() => setCreatingTeacher(true)} disabled={busy}>
          + 新建老师
        </button>
      </header>

      {creatingTeacher && (
        <div className="tr-create-bar panel">
          <input
            autoFocus
            value={newTeacherName}
            onChange={(e) => setNewTeacherName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void createNewTeacher();
            }}
            placeholder="输入老师名称（只填名字即可保存使用，其余规则后续随时补充）"
          />
          <button className="button primary" onClick={() => void createNewTeacher()} disabled={busy || !newTeacherName.trim()}>
            立即创建
          </button>
          <button className="button ghost" onClick={() => { setCreatingTeacher(false); setNewTeacherName(""); }}>
            取消
          </button>
        </div>
      )}

      <div className="tr-layout">
        <aside className="tr-sidebar panel">
          <div className="tr-sidebar-group-label">全员共用</div>
          <button
            type="button"
            className={`tr-teacher-item tr-global-item ${isGlobal ? "active" : ""}`}
            onClick={() => selectTarget(GLOBAL_RULE_ACCOUNT_ID)}
          >
            <div className="tr-teacher-item-top">
              <strong>全局通用规则</strong>
              <span className="tr-version-pill">v{globalProfile?.ruleConfig.currentVersion ?? 1}</span>
            </div>
            <small>所有老师共用 · 支持跨老师共性反馈提炼</small>
            {globalPendingCount > 0 && <span className="tr-dot-badge">{globalPendingCount} 批待审</span>}
          </button>

          <div className="tr-sidebar-group-label">老师专属规则（{accounts.length}）</div>
          <div className="tr-teacher-list">
            {accounts.length === 0 ? (
              <div className="tr-empty-sidebar">还没有老师，点右上角「+ 新建老师」开始。</div>
            ) : (
              accounts.map((account) => {
                const cfg = ensureTeacherRuleConfig(account);
                const pendingCount = cfg.pendingProposals.filter((b) => b.status === "pending").length;
                return (
                  <button
                    type="button"
                    key={account.id}
                    className={`tr-teacher-item ${selectedId === account.id ? "active" : ""}`}
                    onClick={() => selectTarget(account.id)}
                  >
                    <div className="tr-teacher-item-top">
                      <strong>{account.name}</strong>
                      <span className="tr-version-pill">v{cfg.currentVersion || 1}</span>
                    </div>
                    <small>{account.audience || account.vertical || "受众待补充"}</small>
                    {pendingCount > 0 && <span className="tr-dot-badge">{pendingCount} 批待审</span>}
                  </button>
                );
              })
            )}
          </div>
        </aside>

        <section className="tr-main panel">
          {draft && (
            <>
              <div className="tr-main-head">
                <div>
                  <h2>
                    {isGlobal ? "全局通用规则" : draft.name || "未命名老师"}
                    <span className="tr-version-pill large">v{currentRuleConfig?.currentVersion ?? 1}</span>
                    {dirty && <span className="tr-unsaved-tag">有未保存修改</span>}
                  </h2>
                  <p className="tr-subcopy">
                    {isGlobal
                      ? "底层唯一一套全局通用规则：切片 4 个环节都会先读这里，再叠加各老师自己的专属规则（不做三角色均衡）。"
                      : "按切片 4 环节生效：初扫加分 → 原文复审红线拦截 → 择优排序 → 编稿风格与口癖清理。"}
                  </p>
                </div>
                <div className="tr-head-actions">
                  {tab === "current" && (
                    <button className="button primary" onClick={() => void saveCurrent()} disabled={busy || !dirty}>
                      {busy ? "保存中…" : "保存规则"}
                    </button>
                  )}
                  {!isGlobal && selectedAccount && (
                    <button className="button ghost danger-text" onClick={() => void deleteSelectedTeacher()} disabled={busy}>
                      删除老师
                    </button>
                  )}
                </div>
              </div>

              <div className="tr-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "current"}
                  className={tab === "current" ? "active" : ""}
                  onClick={() => setTab("current")}
                >
                  1. 当前规则
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "upgrade"}
                  className={tab === "upgrade" ? "active" : ""}
                  onClick={() => setTab("upgrade")}
                >
                  2. 规则升级
                  {(pendingBatches.length > 0 || activeFeedbacks.length >= FEEDBACK_REMINDER_THRESHOLD) && (
                    <span className="tr-tab-badge">
                      {pendingBatches.length > 0 ? `${pendingBatches.length} 待审` : `${activeFeedbacks.length} 新反馈`}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "versions"}
                  className={tab === "versions" ? "active" : ""}
                  onClick={() => setTab("versions")}
                >
                  3. 版本记录（{versions.length}）
                </button>
              </div>

              {tab === "current" && (
                <div className="tr-tab-body">
                  {!isGlobal && (
                    <div className="tr-section">
                      <h3>基础信息</h3>
                      <div className="tr-grid-two">
                        <label className="tr-field">
                          <span className="tr-label">老师名称</span>
                          <input
                            value={draft.name}
                            onChange={(e) => updateDraft((cur) => ({ ...cur, name: e.target.value }))}
                            placeholder="例如：胡老师"
                          />
                        </label>
                        <label className="tr-field">
                          <span className="tr-label">常用别名（选填）</span>
                          <input
                            value={aliasesInput}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setAliasesInput(raw);
                              updateDraft((cur) => ({
                                ...cur,
                                aliases: raw.split(/[，,]+/).map((s) => s.trim()).filter(Boolean),
                              }));
                            }}
                            placeholder="逗号分隔，例如：胡老师(文科)，老胡"
                          />
                        </label>
                        <label className="tr-field">
                          <span className="tr-label">细分领域（选填）</span>
                          <input
                            value={draft.vertical}
                            onChange={(e) => updateDraft((cur) => ({ ...cur, vertical: e.target.value }))}
                            placeholder="例如：高考志愿 · 全国文科"
                          />
                        </label>
                        <label className="tr-field">
                          <span className="tr-label">目标受众（选填）</span>
                          <input
                            value={draft.audience}
                            onChange={(e) => updateDraft((cur) => ({ ...cur, audience: e.target.value }))}
                            placeholder="例如：全国文科生与家长"
                          />
                        </label>
                      </div>
                    </div>
                  )}

                  <div className="tr-section">
                    <div className="tr-section-head">
                      <div>
                        <h3>{isGlobal ? "通用选稿与改稿规则" : "核心选题规则"}</h3>
                        <small>每条可独立开关、修改或删减；按初扫、复审、择优环节精准生效。</small>
                      </div>
                      <button
                        type="button"
                        className="button small"
                        onClick={() => setBatchPasteOpen((open) => !open)}
                      >
                        {batchPasteOpen ? "收起批量粘贴" : "批量粘贴拆条"}
                      </button>
                    </div>

                    {batchPasteOpen && (
                      <div className="tr-batch-paste">
                        <textarea
                          rows={4}
                          value={batchPasteText}
                          onChange={(e) => setBatchPasteText(e.target.value)}
                          placeholder="粘贴多行规则（每行一条，自动去掉开头的 1. 2. 序号）"
                        />
                        <div className="tr-inline-actions">
                          <button type="button" className="button primary small" onClick={addBatchRules} disabled={!batchPasteText.trim()}>
                            拆成规则卡片加入
                          </button>
                          <button type="button" className="button ghost small" onClick={() => setBatchPasteOpen(false)}>
                            取消
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="tr-rule-cards">
                      {draft.selectionRules.length === 0 ? (
                        <div className="tr-empty-box">暂无规则条目，可在下方直接添加，或去「2. 规则升级」导入外部复盘自动生成。</div>
                      ) : (
                        draft.selectionRules.map((rule, index) => (
                          <div key={rule.id} className={`tr-rule-card ${rule.enabled ? "" : "disabled"}`}>
                            <label className="tr-rule-toggle" title={rule.enabled ? "已启用" : "已停用"}>
                              <input
                                type="checkbox"
                                checked={rule.enabled}
                                onChange={(e) =>
                                  updateDraft((cur) => ({
                                    ...cur,
                                    selectionRules: cur.selectionRules.map((item) =>
                                      item.id === rule.id ? { ...item, enabled: e.target.checked } : item,
                                    ),
                                  }))
                                }
                              />
                              <span>{index + 1}</span>
                            </label>
                            <textarea
                              rows={2}
                              value={rule.text}
                              onChange={(e) =>
                                updateDraft((cur) => ({
                                  ...cur,
                                  selectionRules: cur.selectionRules.map((item) =>
                                    item.id === rule.id ? { ...item, text: e.target.value } : item,
                                  ),
                                }))
                              }
                            />
                            <button
                              type="button"
                              className="button ghost small danger-text"
                              onClick={() =>
                                updateDraft((cur) => ({
                                  ...cur,
                                  selectionRules: cur.selectionRules.filter((item) => item.id !== rule.id),
                                }))
                              }
                            >
                              删除
                            </button>
                          </div>
                        ))
                      )}
                    </div>

                    <div className="tr-inline-add">
                      <input
                        value={newRuleText}
                        onChange={(e) => setNewRuleText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addSingleRule();
                          }
                        }}
                        placeholder="输入一条新规则，按回车添加…"
                      />
                      <button type="button" className="button" onClick={addSingleRule} disabled={!newRuleText.trim()}>
                        添加规则
                      </button>
                    </div>

                    {!isGlobal && (
                      <TagEditor
                        label="优先关注词（召回词库）"
                        hint="仅用于初扫召回与排序加分，绝不作为硬杀门槛"
                        values={draft.recallKeywords}
                        placeholder="输入关键词（逗号分隔），例如：法学，五院四系，两财一贸"
                        tone="accent"
                        onChange={(next) => updateDraft((cur) => ({ ...cur, recallKeywords: next }))}
                      />
                    )}
                  </div>

                  <div className="tr-section">
                    <h3>编稿风格与必删口癖</h3>
                    <label className="tr-field">
                      <span className="tr-label">编稿风格、标题与开头要求</span>
                      <textarea
                        rows={3}
                        value={draft.editingStyle}
                        onChange={(e) => updateDraft((cur) => ({ ...cur, editingStyle: e.target.value }))}
                        placeholder="例如：标题简短抓痛点；开头优先挑最炸裂的观点句；砍掉开场专业目录铺垫。"
                      />
                    </label>
                    <TagEditor
                      label={isGlobal ? "通用必删直播间口癖" : "这位老师的专属必删口癖"}
                      hint="逐条编稿阶段会优先清理这些直播间互动词与口癖"
                      values={draft.fillerWords}
                      placeholder="输入口癖（逗号分隔），例如：家长朋友们，对不对，好不好"
                      onChange={(next) => updateDraft((cur) => ({ ...cur, fillerWords: next }))}
                    />
                  </div>

                  <div className="tr-section tr-redline-section">
                    <h3>合规红线（原文复审硬拦截）</h3>
                    <div className="tr-grid-two">
                      <TagEditor
                        label="禁止话题"
                        hint="触碰禁止话题的候选将在复审阶段直接拦下"
                        values={draft.forbiddenTopics}
                        placeholder="输入禁止话题（逗号分隔）"
                        tone="danger"
                        onChange={(next) => updateDraft((cur) => ({ ...cur, forbiddenTopics: next }))}
                      />
                      <TagEditor
                        label="敏感词"
                        hint="原文或标题命中敏感词将立即硬拦截并标明原因"
                        values={draft.sensitiveWords}
                        placeholder="输入敏感词（逗号分隔）"
                        tone="danger"
                        onChange={(next) => updateDraft((cur) => ({ ...cur, sensitiveWords: next }))}
                      />
                    </div>
                  </div>

                  {!isGlobal && (
                    <div className="tr-section">
                      <div className="tr-section-head">
                        <div>
                          <h3>
                            精选短例库（已启用 {activeExampleCount}/{MAX_ACTIVE_SHORT_EXAMPLES} 条）
                          </h3>
                          <small>
                            只学标题、开头和剪裁节奏，严禁照搬旧例事实；也可在「文字选稿」页把改好的稿子一键收进来。
                          </small>
                        </div>
                        <button
                          type="button"
                          className="button small"
                          onClick={() => setAddingExample((open) => !open)}
                        >
                          {addingExample ? "收起" : "+ 粘贴短例"}
                        </button>
                      </div>

                      {addingExample && (
                        <div className="tr-example-form">
                          <div className="tr-inline-actions">
                            <label>
                              <input
                                type="radio"
                                name="exKind"
                                checked={exKind === "positive"}
                                onChange={() => setExKind("positive")}
                              />{" "}
                              正例（推荐学习）
                            </label>
                            <label>
                              <input
                                type="radio"
                                name="exKind"
                                checked={exKind === "negative"}
                                onChange={() => setExKind("negative")}
                              />{" "}
                              反例（需要避坑）
                            </label>
                          </div>
                          <input
                            value={exTitle}
                            onChange={(e) => setExTitle(e.target.value)}
                            placeholder="短例标题（必填）"
                          />
                          <input
                            value={exHook}
                            onChange={(e) => setExHook(e.target.value)}
                            placeholder="开头句（选填）"
                          />
                          <textarea
                            rows={3}
                            value={exExcerpt}
                            onChange={(e) => setExExcerpt(e.target.value)}
                            placeholder="正文结构摘要或精选文字稿（必填）"
                          />
                          <div className="tr-grid-two">
                            <input
                              value={exNote}
                              onChange={(e) => setExNote(e.target.value)}
                              placeholder="一句话点评：好在哪 / 避什么坑（选填）"
                            />
                            <input
                              value={exSource}
                              onChange={(e) => setExSource(e.target.value)}
                              placeholder="来源备注，如：6.21 千赞场（选填）"
                            />
                          </div>
                          <div className="tr-inline-actions">
                            <button type="button" className="button primary small" onClick={addShortExample}>
                              加入短例库
                            </button>
                            <button type="button" className="button ghost small" onClick={() => setAddingExample(false)}>
                              取消
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="tr-example-list">
                        {draft.shortExamples.length === 0 ? (
                          <div className="tr-empty-box">暂无短例，点右上角「+ 粘贴短例」或在文字选稿页一键收录。</div>
                        ) : (
                          draft.shortExamples.map((ex) => (
                            <div key={ex.id} className={`tr-example-card ${ex.enabled ? "" : "disabled"}`}>
                              <div className="tr-example-head">
                                <div className="tr-example-title-row">
                                  <span className={`tr-kind-pill ${ex.kind}`}>
                                    {ex.kind === "negative" ? "反例" : "正例"}
                                  </span>
                                  <strong>{ex.title}</strong>
                                  {ex.sourceLabel && <small className="tr-muted">{ex.sourceLabel}</small>}
                                </div>
                                <div className="tr-inline-actions">
                                  <label className="tr-switch">
                                    <input
                                      type="checkbox"
                                      checked={ex.enabled}
                                      onChange={(e) => {
                                        if (e.target.checked && activeExampleCount >= MAX_ACTIVE_SHORT_EXAMPLES) {
                                          notify({
                                            kind: "info",
                                            text: `最多同时启用 ${MAX_ACTIVE_SHORT_EXAMPLES} 条短例，请先停用一条再启用新的`,
                                          });
                                          return;
                                        }
                                        updateDraft((cur) => ({
                                          ...cur,
                                          shortExamples: cur.shortExamples.map((item) =>
                                            item.id === ex.id ? { ...item, enabled: e.target.checked } : item,
                                          ),
                                        }));
                                      }}
                                    />
                                    <span>{ex.enabled ? "已启用" : "已停用"}</span>
                                  </label>
                                  <button
                                    type="button"
                                    className="button ghost small danger-text"
                                    onClick={() =>
                                      updateDraft((cur) => ({
                                        ...cur,
                                        shortExamples: cur.shortExamples.filter((item) => item.id !== ex.id),
                                      }))
                                    }
                                  >
                                    删除
                                  </button>
                                </div>
                              </div>
                              {ex.hook && <p className="tr-example-hook"><b>开头：</b>{ex.hook}</p>}
                              <p className="tr-example-excerpt">{ex.excerpt}</p>
                              {ex.note && <p className="tr-example-note"><b>点评：</b>{ex.note}</p>}
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {tab === "upgrade" && (
                <div className="tr-tab-body">
                  <div className="tr-upgrade-actions">
                    <div className="tr-upgrade-card">
                      <div>
                        <strong>{isGlobal ? "从跨老师共同反馈提炼" : "从近期反馈提炼"}</strong>
                        <p>
                          {isGlobal
                            ? `当前共有 ${activeFeedbacks.length} 条未归档跨老师反馈；AI 将自动找出多位老师共同出现的问题，提炼成通用规则建议。`
                            : `当前有 ${activeFeedbacks.length} 条未归档的新反馈 / 改稿记录；AI 将对照现有规则生成差异建议。`}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="button primary"
                        disabled={busy || activeFeedbacks.length === 0}
                        onClick={() => void handleDistillFeedback()}
                      >
                        {busy ? "AI 提炼中…" : isGlobal ? "提炼跨老师共同规律" : "从近期反馈提炼"}
                      </button>
                    </div>

                    <div className="tr-upgrade-card">
                      <div>
                        <strong>导入外部复盘</strong>
                        <p>
                          支持直接粘贴飞书复制的复盘文字、粘贴飞书文档/知识库链接，或选择本地 Word / Markdown / TXT 文档，AI 自动对照当前规则做差异融合。
                        </p>
                      </div>
                      <button
                        type="button"
                        className="button"
                        disabled={busy}
                        onClick={() => setImportOpen((open) => !open)}
                      >
                        {importOpen ? "收起导入框" : "导入外部复盘"}
                      </button>
                    </div>
                  </div>

                  {importOpen && (
                    <div className="tr-import-box">
                      <h3>导入外部复盘 / 规则提案</h3>
                      <textarea
                        rows={6}
                        value={importText}
                        onChange={(e) => {
                          setImportText(e.target.value);
                          if (e.target.value.trim()) setImportFilePath("");
                        }}
                        placeholder="直接粘贴飞书或外部复盘文字，或者直接粘贴一条飞书文档 / 知识库链接（工作台将自动读取正文）…"
                      />
                      <div className="tr-import-file-row">
                        <button type="button" className="button small" onClick={() => void handlePickProposalFile()} disabled={busy}>
                          选择本地文档（.docx / .md / .txt）
                        </button>
                        {importFilePath && (
                          <span className="tr-file-chip">
                            已选：{importFilePath.split(/[\\/]/).pop()}
                            <button type="button" onClick={() => setImportFilePath("")}>×</button>
                          </span>
                        )}
                        <input
                          value={importSourceLabel}
                          onChange={(e) => setImportSourceLabel(e.target.value)}
                          placeholder="来源备注（选填，例如：12月第1周数据复盘）"
                        />
                      </div>
                      <div className="tr-inline-actions">
                        <button
                          type="button"
                          className="button primary"
                          disabled={busy || (!importText.trim() && !importFilePath.trim())}
                          onClick={() => void handleImportExternal()}
                        >
                          {busy ? "AI 对比解析中…" : "解析并对比现有规则"}
                        </button>
                        <button type="button" className="button ghost" onClick={() => setImportOpen(false)}>
                          取消
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="tr-section">
                    <h3>待审查建议（{pendingBatches.length} 批）</h3>
                    {pendingBatches.length === 0 ? (
                      <div className="tr-empty-box">
                        目前没有待审查的规则建议。点上方按钮即可从近期反馈提炼，或导入外部复盘文档对比整合。
                      </div>
                    ) : (
                      pendingBatches.map((batch) => {
                        const editableList = editingChanges[batch.id] ?? batch.changes;
                        const selectedCount = editableList.filter((item) => item.selected !== false).length;
                        return (
                          <div key={batch.id} className="tr-proposal-batch">
                            <div className="tr-proposal-batch-head">
                              <div>
                                <strong>{batch.sourceLabel}</strong>
                                <small className="tr-muted">
                                  {new Date(batch.createdAt).toLocaleString("zh-CN")} · 已勾选 {selectedCount}/{editableList.length} 条
                                </small>
                              </div>
                              <div className="tr-inline-actions">
                                <button
                                  type="button"
                                  className="button primary small"
                                  disabled={busy || selectedCount === 0}
                                  onClick={() => void handleApplyBatch(batch)}
                                >
                                  合入正式规则
                                </button>
                                <button
                                  type="button"
                                  className="button ghost small"
                                  disabled={busy}
                                  onClick={() => void handleDismissBatch(batch.id)}
                                >
                                  忽略本批
                                </button>
                              </div>
                            </div>

                            <div className="tr-proposal-list">
                              {editableList.map((change, idx) => (
                                <div key={change.id} className={`tr-proposal-card ${change.selected === false ? "unselected" : ""}`}>
                                  <div className="tr-proposal-card-top">
                                    <label className="tr-proposal-check">
                                      <input
                                        type="checkbox"
                                        checked={change.selected !== false}
                                        onChange={(e) =>
                                          setEditingChanges((prev) => ({
                                            ...prev,
                                            [batch.id]: (prev[batch.id] ?? batch.changes).map((c, i) =>
                                              i === idx ? { ...c, selected: e.target.checked } : c,
                                            ),
                                          }))
                                        }
                                      />
                                      <span className={`tr-action-pill tr-action-${change.action}`}>
                                        {RULE_CHANGE_ACTION_LABELS[change.action]}
                                      </span>
                                      <span className="tr-target-pill">
                                        {RULE_CHANGE_TARGET_LABELS[change.target]}
                                      </span>
                                    </label>
                                  </div>

                                  {change.beforeText && (
                                    <div className="tr-diff-before">
                                      <span>原内容：</span>
                                      <p>{change.beforeText}</p>
                                    </div>
                                  )}

                                  {change.action !== "disable" && change.target !== "short_example" && (
                                    <div className="tr-diff-after">
                                      <span>{change.action === "update" ? "改后内容（可直接微调）：" : "新增内容（可直接微调）："}</span>
                                      <textarea
                                        rows={2}
                                        value={change.afterText ?? ""}
                                        onChange={(e) =>
                                          setEditingChanges((prev) => ({
                                            ...prev,
                                            [batch.id]: (prev[batch.id] ?? batch.changes).map((c, i) =>
                                              i === idx ? { ...c, afterText: e.target.value } : c,
                                            ),
                                          }))
                                        }
                                      />
                                    </div>
                                  )}

                                  {change.target === "short_example" && change.action !== "disable" && (
                                    <div className="tr-diff-after">
                                      <span>拟收录{change.exampleKind === "negative" ? "反例" : "正例"}短例：</span>
                                      <p><b>《{change.exampleTitle || change.afterText}》</b> — {change.exampleExcerpt || change.afterText}</p>
                                    </div>
                                  )}

                                  <p className="tr-proposal-reason"><b>依据：</b>{change.reason}</p>
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  <details className="tr-feedback-details">
                    <summary>
                      查看近期原始反馈与改稿记录（未归档 {activeFeedbacks.length} 条 · 共 {feedbacks.length} 条）
                    </summary>
                    {feedbacks.length === 0 ? (
                      <p className="tr-muted">暂无历史反馈记录。</p>
                    ) : (
                      <div className="tr-feedback-list">
                        {feedbacks.slice(0, 30).map((entry) => (
                          <div key={entry.key} className={`tr-feedback-row ${entry.archived || entry.muted ? "muted" : ""}`}>
                            <div>
                              <div className="tr-feedback-meta">
                                <strong>{entry.teacher}</strong>
                                <span>{entry.kind === "topic" ? "选题反馈" : "改稿经验"}</span>
                                {entry.archived && <span className="tr-status-chip archived">已归档入规则</span>}
                                {entry.muted && <span className="tr-status-chip muted">已屏蔽</span>}
                                <small>{new Date(entry.updatedAt).toLocaleDateString("zh-CN")}</small>
                              </div>
                              <p className="tr-feedback-summary">{entry.summary}</p>
                              <small className="tr-muted">原题：{entry.title}</small>
                            </div>
                            {!entry.archived && (
                              <button
                                type="button"
                                className="button ghost small"
                                onClick={() => void handleToggleMuteFeedback(entry)}
                              >
                                {entry.muted ? "恢复参考" : "屏蔽此条"}
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </details>
                </div>
              )}

              {tab === "versions" && (
                <div className="tr-tab-body">
                  <div className="tr-version-list">
                    {versions.length === 0 ? (
                      <div className="tr-empty-box">暂无历史版本记录。</div>
                    ) : (
                      versions.map((ver) => {
                        const isLatest = ver.version === currentRuleConfig?.currentVersion;
                        const isOpen = expandedVersion === ver.version;
                        const diffs = isOpen && draft ? diffRuleSnapshots(ver.snapshot, draft) : [];
                        return (
                          <div key={ver.version} className={`tr-version-card ${isLatest ? "current" : ""}`}>
                            <div className="tr-version-head">
                              <div>
                                <span className="tr-version-pill">v{ver.version}</span>
                                <span className="tr-source-pill">{RULE_VERSION_SOURCE_LABELS[ver.source]}</span>
                                {isLatest && <span className="tr-current-pill">当前生效</span>}
                                <small className="tr-muted">{new Date(ver.createdAt).toLocaleString("zh-CN")}</small>
                              </div>
                              <div className="tr-inline-actions">
                                {!isLatest && (
                                  <>
                                    <button
                                      type="button"
                                      className="button ghost small"
                                      onClick={() => setExpandedVersion(isOpen ? null : ver.version)}
                                    >
                                      {isOpen ? "收起对比" : "查看与当前差异"}
                                    </button>
                                    <button
                                      type="button"
                                      className="button small"
                                      disabled={busy}
                                      onClick={() => void handleRollback(ver.version)}
                                    >
                                      恢复到此版本
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                            <p className="tr-version-summary">{ver.summary}</p>
                            {isOpen && (
                              <div className="tr-version-diff">
                                <strong>若恢复到 v{ver.version}，将撤销以下变动：</strong>
                                <ul>
                                  {diffs.map((line, i) => (
                                    <li key={i}>{line}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
