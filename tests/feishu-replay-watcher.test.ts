import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_FEISHU_REPLAY_WATCH_URLS,
  extractReplayEntriesFromRecords,
  FEISHU_WATCH_IN_PROGRESS_STATUS,
  FeishuReplayWatcher,
  inferTeacherFromText,
  normalizeFeishuWatchUrl,
  shouldSkipSliceStatus,
  type FeishuReplayWatchClient,
  type FeishuReplayWatchWorkbench,
} from "../src/main/feishu-replay-watcher";
import type { DatabaseService } from "../src/main/database";
import type { TextJob, TextJobInput } from "../shared/text-selection";
import type { AccountProfile } from "../shared/types";

function createMemoryDatabase(accounts: AccountProfile[] = []): DatabaseService {
  const settings = new Map<string, unknown>();
  return {
    getSetting: <T>(key: string, fallback: T): T =>
      settings.has(key) ? (settings.get(key) as T) : fallback,
    setSetting: (key: string, value: unknown) => {
      settings.set(key, value);
    },
    listAccounts: () => accounts,
  } as unknown as DatabaseService;
}

const sampleAccounts: AccountProfile[] = [
  { id: "acc-liu", name: "刘老师", aliases: ["刘总", "老刘"] } as AccountProfile,
  { id: "acc-hu", name: "胡老师", aliases: ["胡校长"] } as AccountProfile,
];

describe("FeishuReplayWatcher helpers", () => {
  it("normalizes /base and /wiki Bitable URLs while preserving table param", () => {
    expect(
      normalizeFeishuWatchUrl(
        "https://xcnxnapo6t9s.feishu.cn/base/FCyIbE50maFAhrsfRB6cO1IHnzd?from=from_copylink",
      ),
    ).toBe("https://xcnxnapo6t9s.feishu.cn/base/FCyIbE50maFAhrsfRB6cO1IHnzd");

    expect(
      normalizeFeishuWatchUrl(
        "https://xcnxnapo6t9s.feishu.cn/wiki/Nu1DwZ5rAibKN8kt5sIcyCc0n4P?table=tbl123&from=from_copylink",
      ),
    ).toBe("https://xcnxnapo6t9s.feishu.cn/wiki/Nu1DwZ5rAibKN8kt5sIcyCc0n4P?table=tbl123");

    expect(() => normalizeFeishuWatchUrl("https://example.com/foo")).toThrow();
  });

  it("extracts replay URLs, maps 回放备注 to sessionTopic, and parses 切片状态", () => {
    const records = [
      {
        record_id: "rec1",
        fields: {
          回放日期: Date.parse("2026-12-01T00:00:00+08:00"),
          回放链接: {
            link: "https://tingwu.aliyun.com/doc/transcripts/47z39varmz7p9edg?sl=1",
            text: "通义听悟回放",
          },
          回放备注: "1.强基计划适合“冲”，不适合“求稳”\n2.哪两类学生更适合报强基？",
          切片状态: "待切片，勿删",
        },
      },
      {
        record_id: "rec2",
        fields: {
          回放日期: "2026-11-16",
          回放链接: "https://tingwu.aliyun.com/doc/transcripts/dej8nbmg4o649pog?sl=1",
          回放备注: "旧话题",
          切片状态: "已切片，可删",
        },
      },
    ];

    const entries = extractReplayEntriesFromRecords(records, {
      sourceName: "胡老师直播回放汇总",
      accounts: sampleAccounts,
      appToken: "app-hu",
      tableId: "tbl-hu",
    });

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      url: "https://tingwu.aliyun.com/doc/transcripts/47z39varmz7p9edg?sl=1",
      teacher: "胡老师",
      name: "12-01 胡老师直播回放",
      sessionTopic: "1.强基计划适合“冲”，不适合“求稳”；2.哪两类学生更适合报强基？",
      statusFieldName: "切片状态",
      sliceStatus: "待切片，勿删",
      skipByStatus: false,
    });
    expect(entries[1]).toMatchObject({
      sliceStatus: "已切片，可删",
      skipByStatus: true,
    });
    expect(shouldSkipSliceStatus("已切片，可删")).toBe(true);
    expect(shouldSkipSliceStatus("不切片，可删")).toBe(true);
    expect(shouldSkipSliceStatus("已删除")).toBe(true);
    expect(shouldSkipSliceStatus("待切片，勿删")).toBe(false);
    expect(shouldSkipSliceStatus("切片中，勿删")).toBe(false);
    expect(shouldSkipSliceStatus(undefined)).toBe(false);
  });

  it("infers teacher from title or alias", () => {
    expect(inferTeacherFromText("胡老师直播回放汇总", sampleAccounts)).toBe("胡老师");
    expect(inferTeacherFromText("曾老师直播回放表", sampleAccounts)).toBe("曾老师");
  });
});

describe("FeishuReplayWatcher status-driven sync & sessionTopic handoff", () => {
  it("defaults seeded tables to disabled, cuts 待切片/空/切片中 rows with sessionTopic, skips 已切片, and updates status to 切片中，勿删", async () => {
    const db = createMemoryDatabase(sampleAccounts);
    const updateBitableRecord = vi.fn(async () => {});
    const huRecords = [
      {
        record_id: "rec-done",
        fields: {
          回放日期: "2026-11-16",
          回放链接: "https://tingwu.aliyun.com/doc/transcripts/done001",
          回放备注: "旧的已切",
          切片状态: "已切片，可删",
        },
      },
      {
        record_id: "rec-inprog",
        fields: {
          回放日期: "2026-12-01",
          回放链接: "https://tingwu.aliyun.com/doc/transcripts/inprog001",
          回放备注: "1.强基计划\n2.法学转金融",
          切片状态: "切片中，勿删",
        },
      },
      {
        record_id: "rec-pending",
        fields: {
          回放日期: "2026-12-09",
          回放链接: "https://tingwu.aliyun.com/doc/transcripts/pending001",
          回放备注: "重点切上海财经vs华东师范",
          切片状态: "待切片，勿删",
        },
      },
    ];

    const feishu: FeishuReplayWatchClient = {
      getStatus: async () => ({
        connected: true,
        appIdConfigured: true,
        updateFolderConfigured: false,
        message: "已连接",
      }),
      resolveBitableUrl: vi.fn(async (url: string) => ({
        appToken: "app-hu",
        name: "胡老师直播回放汇总",
        url,
      })),
      listBitableTables: vi.fn(async () => [{ table_id: "tbl-hu", name: "数据表" }]),
      listBitableRecords: vi.fn(async () => huRecords),
      updateBitableRecord,
    };

    const jobs: TextJob[] = [];
    const startedInputs: TextJobInput[] = [];
    const workbench: FeishuReplayWatchWorkbench = {
      list: () => jobs,
      start: (inputs) => {
        startedInputs.push(...inputs);
        const created = inputs.map((input, idx) => ({
          id: `job-${jobs.length + idx + 1}`,
          url: input.url,
          originalUrl: input.url,
          name: input.name,
          teacher: input.teacher,
          sessionTopic: input.sessionTopic,
          source: "tingwu" as const,
          createdAt: new Date().toISOString(),
          status: "running" as const,
          message: "",
          clips: [],
        }));
        jobs.push(...created);
        return created;
      },
    };

    const watcher = new FeishuReplayWatcher(db, feishu, workbench);
    const initial = watcher.getState();
    expect(initial.enabled).toBe(false);
    expect(initial.sources.map((s) => s.url)).toEqual(DEFAULT_FEISHU_REPLAY_WATCH_URLS);
    expect(initial.sources.every((s) => s.enabled === false)).toBe(true);

    // Operator enables only 胡老师's table -> auto-enables global watch
    const afterEnable = watcher.updateSource({ id: initial.sources[0].id, enabled: true });
    expect(afterEnable.enabled).toBe(true);
    expect(afterEnable.sources[0].enabled).toBe(true);
    expect(afterEnable.sources[1].enabled).toBe(false);

    // Sync: skips rec-done (已切片), queues rec-pending (newest) + rec-inprog, starts ONLY 1 serially!
    const res = await watcher.syncNow();
    expect(res.queuedCount).toBe(2);
    expect(res.startedCount).toBe(1);
    expect(startedInputs[0]).toMatchObject({
      url: "https://tingwu.aliyun.com/doc/transcripts/pending001",
      teacher: "胡老师",
      name: "12-09 胡老师直播回放",
      sessionTopic: "重点切上海财经vs华东师范",
    });
    // Status updated in Feishu from 待切片，勿删 -> 切片中，勿删
    expect(updateBitableRecord).toHaveBeenCalledWith("app-hu", "tbl-hu", "rec-pending", {
      切片状态: FEISHU_WATCH_IN_PROGRESS_STATUS,
    });

    // Finish job 1 -> drainQueue starts rec-inprog with multi-line sessionTopic joined by ；
    jobs[0].status = "ready";
    updateBitableRecord.mockClear();
    expect(watcher.drainQueue()).toBe(1);
    expect(startedInputs[1]).toMatchObject({
      url: "https://tingwu.aliyun.com/doc/transcripts/inprog001",
      sessionTopic: "1.强基计划；2.法学转金融",
    });
    // Already 切片中，勿删 -> no redundant Feishu write
    expect(updateBitableRecord).not.toHaveBeenCalled();
  });
});

import { buildTextJobNotification } from "../src/main/text-workbench";

describe("buildTextJobNotification", () => {
  it("formats ready and failed notifications cleanly and ignores running jobs", () => {
    expect(
      buildTextJobNotification({
        status: "ready",
        teacher: "胡老师",
        name: "12-09 胡老师直播回放",
        clips: Array.from({ length: 6 }, () => ({}) as TextJob["clips"][number]),
        message: "",
      }),
    ).toEqual({
      title: "文字选稿已完成 · 胡老师",
      body: "「12-09 胡老师直播回放」已出稿，共 6 条备选稿，点击前往审稿",
    });

    expect(
      buildTextJobNotification({
        status: "failed",
        teacher: "刘老师",
        name: "12-01 刘老师直播回放",
        clips: [],
        message: "通义听悟逐字稿暂时无法读取，请稍后重试",
      }),
    ).toEqual({
      title: "文字选稿未完成 · 刘老师",
      body: "「12-01 刘老师直播回放」处理失败：通义听悟逐字稿暂时无法读取，请稍后重试（点击查看并可重试）",
    });

    expect(
      buildTextJobNotification({
        status: "running",
        teacher: "胡老师",
        name: "进行中",
        clips: [],
        message: "",
      }),
    ).toBeUndefined();
  });
});
