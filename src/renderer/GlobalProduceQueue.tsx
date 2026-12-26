import { useEffect, useRef, useState } from "react";
import type { AutoProductionTaskItem } from "../shared/publisher";

export function GlobalProduceQueue({
  onOpenReview,
}: {
  onOpenReview?: () => void;
}) {
  const [tasks, setTasks] = useState<AutoProductionTaskItem[]>([]);
  const [minimized, setMinimized] = useState(false);
  const prevIdsRef = useRef<string>("");
  const prevFailedCountRef = useRef<number>(0);

  useEffect(() => {
    let alive = true;
    const applyTasks = (list: AutoProductionTaskItem[]) => {
      if (!alive || !Array.isArray(list)) return;
      const idsSig = list.map((t) => t.id).join(",");
      const failedNow = list.filter((t) => t.status === "failed").length;
      // Auto-expand when a brand-new task is enqueued OR a task newly fails so it never hides silently!
      if ((idsSig && idsSig !== prevIdsRef.current && list.some((t) => t.status === "running" || t.status === "queued")) || failedNow > prevFailedCountRef.current) {
        setMinimized(false);
      }
      prevIdsRef.current = idsSig;
      prevFailedCountRef.current = failedNow;
      setTasks(list);
    };

    void window.workbench.listAutoProductionTasks?.().then(applyTasks).catch(() => {});
    const unsub = window.workbench.onAutoProductionTasksUpdate?.(applyTasks);
    return () => {
      alive = false;
      unsub?.();
    };
  }, []);

  if (tasks.length === 0) return null;

  const activeCount = tasks.filter((t) => t.status === "running" || t.status === "queued").length;
  const failedCount = tasks.filter((t) => t.status === "failed").length;
  const doneCount = tasks.filter((t) => t.status === "done").length;
  const hasFinished = tasks.some((t) => t.status === "done" || t.status === "failed" || t.status === "canceled");

  if (minimized) {
    return (
      <button
        type="button"
        aria-label="展开后台出片队列"
        onClick={() => setMinimized(false)}
        style={{
          position: "fixed",
          right: 20,
          bottom: 20,
          zIndex: 85,
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          padding: "9px 14px",
          borderRadius: 999,
          cursor: "pointer",
          background: "var(--crystal-surface, rgba(255, 255, 255, 0.94))",
          backdropFilter: "blur(24px)",
          WebkitBackdropFilter: "blur(24px)",
          border: failedCount > 0 ? "1.5px solid rgba(220, 38, 38, 0.55)" : "1px solid var(--crystal-border, rgba(148, 163, 184, 0.35))",
          boxShadow: failedCount > 0 ? "0 10px 28px rgba(220, 38, 38, 0.18)" : "0 10px 28px rgba(15, 23, 42, 0.16)",
          color: "inherit",
          fontSize: 13,
          fontWeight: 600,
        }}
      >
        <span>后台出片</span>
        {activeCount > 0 && (
          <span style={{ padding: "1px 8px", borderRadius: 999, background: "rgba(37, 99, 235, 0.15)", color: "#1d4ed8", fontSize: 12 }}>
            进行中 {activeCount}
          </span>
        )}
        {failedCount > 0 && (
          <span style={{ padding: "1px 8px", borderRadius: 999, background: "rgba(220, 38, 38, 0.16)", color: "#dc2626", fontSize: 12 }}>
            失败 {failedCount}
          </span>
        )}
        {doneCount > 0 && (
          <span style={{ padding: "1px 8px", borderRadius: 999, background: "rgba(16, 185, 129, 0.16)", color: "#047857", fontSize: 12 }}>
            完成 {doneCount}
          </span>
        )}
        <span style={{ opacity: 0.6, fontSize: 12 }}>展开 ▴</span>
      </button>
    );
  }

  return (
    <aside
      aria-label="后台出片队列"
      style={{
        position: "fixed",
        right: 20,
        bottom: 20,
        width: 372,
        maxHeight: "54vh",
        overflowY: "auto",
        zIndex: 85,
        borderRadius: 18,
        padding: "14px 16px",
        background: "var(--crystal-surface, rgba(255, 255, 255, 0.94))",
        backdropFilter: "blur(24px)",
        WebkitBackdropFilter: "blur(24px)",
        border: failedCount > 0 ? "1.5px solid rgba(220, 38, 38, 0.42)" : "1px solid var(--crystal-border, rgba(148, 163, 184, 0.35))",
        boxShadow: "0 14px 38px rgba(15, 23, 42, 0.2)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <strong style={{ fontSize: 13.5 }}>后台出片</strong>
          {activeCount > 0 && (
            <span style={{ fontSize: 11.5, padding: "1px 7px", borderRadius: 999, background: "rgba(37, 99, 235, 0.14)", color: "#1d4ed8", fontWeight: 700 }}>
              进行中 {activeCount}
            </span>
          )}
          {failedCount > 0 && (
            <span style={{ fontSize: 11.5, padding: "1px 7px", borderRadius: 999, background: "rgba(220, 38, 38, 0.16)", color: "#dc2626", fontWeight: 700 }}>
              失败 {failedCount}
            </span>
          )}
          {doneCount > 0 && (
            <span style={{ fontSize: 11.5, padding: "1px 7px", borderRadius: 999, background: "rgba(16, 185, 129, 0.16)", color: "#047857", fontWeight: 700 }}>
              完成 {doneCount}
            </span>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {hasFinished && (
            <button
              type="button"
              className="button ghost small"
              style={{ padding: "2px 8px", fontSize: 12 }}
              onClick={() => void window.workbench.clearFinishedAutoProductionTasks?.()}
            >
              清空
            </button>
          )}
          <button
            type="button"
            className="button ghost small"
            style={{ padding: "2px 8px", fontSize: 12 }}
            onClick={() => setMinimized(true)}
          >
            收起
          </button>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 10 }}>
        {tasks.map((task) => (
          <div
            key={task.id}
            style={{
              padding: "10px 12px",
              borderRadius: 12,
              background: task.status === "failed" ? "rgba(220, 38, 38, 0.06)" : "rgba(148, 163, 184, 0.1)",
              border: task.status === "failed" ? "1px solid rgba(220, 38, 38, 0.25)" : "1px solid rgba(148, 163, 184, 0.18)",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {task.teacher} · {task.title}
              </span>
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  whiteSpace: "nowrap",
                  color:
                    task.status === "failed"
                      ? "#dc2626"
                      : task.status === "done"
                        ? "#059669"
                        : task.status === "running"
                          ? "#1d4ed8"
                          : undefined,
                }}
              >
                {task.status === "running"
                  ? `${Math.max(0, Math.min(100, Math.round(task.percent)))}%`
                  : task.status === "queued"
                    ? "排队中"
                    : task.status === "done"
                      ? "已完成"
                      : task.status === "canceled"
                        ? "已取消"
                        : "失败"}
              </span>
            </div>

            {(task.status === "running" || task.status === "queued") && (
              <>
                <div style={{ fontSize: 12, opacity: 0.78 }}>{task.message}</div>
                <div style={{ height: 5, borderRadius: 999, background: "rgba(148, 163, 184, 0.22)", overflow: "hidden" }}>
                  <div
                    style={{
                      width: `${Math.max(4, Math.min(100, task.percent))}%`,
                      height: "100%",
                      borderRadius: 999,
                      background: "linear-gradient(90deg, #2563eb, #3b82f6)",
                      transition: "width 0.35s ease",
                    }}
                  />
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="button ghost small"
                    style={{ padding: "2px 8px", fontSize: 12 }}
                    onClick={() => void window.workbench.cancelAutoProductionTask?.(task.id)}
                  >
                    取消
                  </button>
                </div>
              </>
            )}

            {task.status === "done" && task.result && (
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 12, color: "#059669" }}>{task.message}</span>
                <div style={{ display: "flex", gap: 6 }}>
                  {onOpenReview && (
                    <button
                      type="button"
                      className="button primary small"
                      style={{ padding: "3px 10px", fontSize: 12 }}
                      onClick={onOpenReview}
                    >
                      去审阅
                    </button>
                  )}
                  <button
                    type="button"
                    className="button secondary small"
                    style={{ padding: "3px 10px", fontSize: 12 }}
                    onClick={() => void window.workbench.openPath(task.result!.outputDir)}
                  >
                    打开
                  </button>
                </div>
              </div>
            )}

            {task.status === "failed" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={{ fontSize: 12, color: "#dc2626", wordBreak: "break-word" }}>
                  {task.error || task.message}
                </span>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="button secondary small"
                    style={{ padding: "3px 10px", fontSize: 12 }}
                    onClick={() => {
                      void window.workbench.enqueueClipAutoProduction?.({
                        jobId: task.jobId,
                        clipId: task.clipId,
                        templateId: task.templateId,
                      });
                    }}
                  >
                    重试
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}
