import { randomUUID } from "node:crypto";
import { findMatchingTeacherAccount } from "../shared/teacher-matching";
import { originalTextSource, type TextJob, type TextJobInput } from "../shared/text-selection";
import type {
  AccountProfile,
  FeishuConnectionInfo,
  FeishuReplaySyncResult,
  FeishuReplayWatchSource,
  FeishuReplayWatchState,
} from "../shared/types";
import type { DatabaseService } from "./database";
import { isFeishuBitableUrl, type FeishuDriveService } from "./feishu-drive";
import { identifyTextSource } from "./text-sources";

const WATCH_CONFIG_KEY = "feishu-replay-watch-v1";
const DEFAULT_POLL_INTERVAL_MINUTES = 5;
const STARTUP_DELAY_MS = 10_000;
const QUEUE_DRAIN_INTERVAL_MS = 10_000;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_SESSION_TOPIC_LENGTH = 300;
export const FEISHU_WATCH_IN_PROGRESS_STATUS = "切片中，勿删";

export const DEFAULT_FEISHU_REPLAY_WATCH_URLS: readonly string[] = [
  "https://xcnxnapo6t9s.feishu.cn/base/FCyIbE50maFAhrsfRB6cO1IHnzd",
  "https://xcnxnapo6t9s.feishu.cn/wiki/Nu1DwZ5rAibKN8kt5sIcyCc0n4P",
];

interface StoredWatchSource extends Omit<FeishuReplayWatchSource, "seenCount"> {
  seenUrls: string[];
}

interface StoredWatchConfig {
  enabled: boolean;
  pollIntervalMinutes: number;
  defaultsSeeded: boolean;
  lastCheckedAt?: string;
  lastMessage?: string;
  sources: StoredWatchSource[];
}

export interface ExtractedReplayEntry {
  url: string;
  originalUrl: string;
  name?: string;
  teacher?: string;
  sessionTopic?: string;
  statusFieldName?: string;
  sliceStatus?: string;
  skipByStatus: boolean;
  appToken?: string;
  tableId?: string;
  recordId: string;
  sortTimestamp: number;
  rowOrder: number;
}

interface QueuedReplayItem {
  sourceId: string;
  url: string;
  originalUrl: string;
  name?: string;
  teacher?: string;
  sessionTopic?: string;
  appToken?: string;
  tableId?: string;
  recordId?: string;
  statusFieldName?: string;
  sliceStatus?: string;
}

export type FeishuReplayWatchClient = Pick<
  FeishuDriveService,
  "getStatus" | "resolveBitableUrl" | "listBitableTables" | "listBitableRecords"
> &
  Partial<Pick<FeishuDriveService, "updateBitableRecord">>;

export interface FeishuReplayWatchWorkbench {
  list(): TextJob[];
  start(inputs: TextJobInput[]): TextJob[];
}

export function normalizeFeishuWatchUrl(input: string): string {
  const trimmed = input.trim();
  if (!isFeishuBitableUrl(trimmed)) {
    throw new Error("请填写飞书多维表格（/base/...）或知识库多维表格（/wiki/...）链接");
  }
  const url = new URL(trimmed);
  const table = url.searchParams.get("table")?.trim();
  url.search = "";
  url.hash = "";
  if (table) url.searchParams.set("table", table);
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.href;
}

function collectStringsAndLinks(value: unknown, out: string[]): void {
  if (value === null || value === undefined) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed) out.push(trimmed);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringsAndLinks(item, out);
    return;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.link === "string" && record.link.trim()) out.push(record.link.trim());
    if (typeof record.url === "string" && record.url.trim()) out.push(record.url.trim());
    if (typeof record.text === "string" && record.text.trim()) out.push(record.text.trim());
    if (typeof record.name === "string" && record.name.trim()) out.push(record.name.trim());
    if (Array.isArray(record.value)) collectStringsAndLinks(record.value, out);
  }
}

function readPlainFieldText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const obj = item as Record<string, unknown>;
          if (typeof obj.text === "string") return obj.text;
          if (typeof obj.name === "string") return obj.name;
        }
        return "";
      })
      .join("")
      .trim();
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text.trim();
    if (typeof obj.name === "string") return obj.name.trim();
  }
  return "";
}

function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value >= 1_577_836_800_000 && value <= 2_147_483_647_000) return value;
    if (value >= 1_577_836_800 && value <= 2_147_483_647) return value * 1000;
    return undefined;
  }
  const text = readPlainFieldText(value);
  if (!text) return undefined;
  if (/^\d{13}$/.test(text)) return Number(text);
  if (/^\d{10}$/.test(text)) return Number(text) * 1000;
  const cnMatch = /(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})/.exec(text);
  if (cnMatch) {
    const [, y, m, d] = cnMatch;
    const parsed = Date.parse(`${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}T00:00:00+08:00`);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function formatShanghaiMonthDay(epochMs: number): string {
  const shifted = new Date(epochMs + SHANGHAI_OFFSET_MS);
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${m}-${d}`;
}

export function inferTeacherFromText(
  text: string | undefined,
  accounts: AccountProfile[],
): string | undefined {
  const clean = text?.trim();
  if (!clean) return undefined;
  const direct = findMatchingTeacherAccount(clean, accounts);
  if (direct) return direct.name;

  for (const account of accounts) {
    const candidates = [account.name, ...(account.aliases ?? [])]
      .map((item) => item.trim())
      .filter((item) => item.length >= 2)
      .sort((a, b) => b.length - a.length);
    for (const alias of candidates) {
      if (clean.includes(alias)) return account.name;
    }
  }

  const pattern = /([\u4e00-\u9fa5A-Za-z]{1,6}老师)/u.exec(clean);
  if (pattern?.[1]) {
    const matched = findMatchingTeacherAccount(pattern[1], accounts);
    return matched ? matched.name : pattern[1];
  }
  return undefined;
}

function extractSupportedReplayUrls(fields: Record<string, unknown>): Array<{ url: string; originalUrl: string }> {
  const rawChunks: string[] = [];
  for (const value of Object.values(fields)) {
    collectStringsAndLinks(value, rawChunks);
  }
  const seen = new Set<string>();
  const results: Array<{ url: string; originalUrl: string }> = [];
  const urlRegex = /https:\/\/[^\s<>"'，。；、）)》】]+/gi;

  for (const chunk of rawChunks) {
    const matches = chunk.match(urlRegex) ?? [];
    for (const raw of matches) {
      const cleaned = raw.replace(/[.,;!?]+$/, "");
      try {
        const identified = identifyTextSource(cleaned);
        if (seen.has(identified.url)) continue;
        seen.add(identified.url);
        results.push({ url: identified.url, originalUrl: cleaned });
      } catch {
        // Ignore non-replay URLs (docs, images, cover links, etc.).
      }
    }
  }
  return results;
}

function cleanSingleLine(input: string, maxLength: number, joiner = " "): string | undefined {
  const oneLine = input
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(joiner)
    .replace(/\s+/g, " ")
    .trim();
  if (!oneLine) return undefined;
  return oneLine.length > maxLength ? oneLine.slice(0, maxLength).trim() : oneLine;
}

export function shouldSkipSliceStatus(status: string | undefined): boolean {
  const text = status?.trim();
  if (!text) return false;
  return /已切片|不切片|已删除|跳过|忽略|废弃/u.test(text);
}

export function extractReplayEntriesFromRecords(
  records: Array<{ record_id: string; fields: Record<string, unknown> }>,
  options: {
    sourceName?: string;
    sourceTeacher?: string;
    accounts: AccountProfile[];
    appToken?: string;
    tableId?: string;
  },
): ExtractedReplayEntry[] {
  const entries: ExtractedReplayEntry[] = [];
  const seenUrls = new Set<string>();

  // Detect the table's status column name across ALL rows so rows with an empty status cell
  // (omitted by Feishu Bitable API) still inherit `statusFieldName` and get marked "切片中，勿删"!
  let tableStatusFieldName: string | undefined;
  for (const record of records) {
    for (const fieldName of Object.keys(record.fields ?? {})) {
      if (/切片状态|状态/i.test(fieldName)) {
        tableStatusFieldName = fieldName;
        break;
      }
    }
    if (tableStatusFieldName) break;
  }

  records.forEach((record, index) => {
    const fields = record.fields ?? {};
    const urls = extractSupportedReplayUrls(fields);
    if (!urls.length) return;

    let rowTeacher: string | undefined;
    let dateMs: number | undefined;
    let rowTitle: string | undefined;
    let rowTopicNote: string | undefined;
    let statusFieldName: string | undefined;
    let sliceStatus: string | undefined;

    for (const [fieldName, value] of Object.entries(fields)) {
      if (!rowTeacher && /老师|主播|讲师|出镜|账号/i.test(fieldName)) {
        const text = readPlainFieldText(value);
        if (text && !/^https?:\/\//i.test(text)) {
          rowTeacher = inferTeacherFromText(text, options.accounts) ?? cleanSingleLine(text, 40);
        }
      }
      if (dateMs === undefined && /日期|时间|开播|场次/i.test(fieldName)) {
        dateMs = parseTimestampMs(value);
      }
      if (!statusFieldName && /切片状态|状态/i.test(fieldName)) {
        statusFieldName = fieldName;
        const text = readPlainFieldText(value);
        if (text) sliceStatus = text;
      }
      if (!rowTopicNote && /备注|话题|主题|重点|推荐/i.test(fieldName)) {
        const text = readPlainFieldText(value);
        if (text && !/^https?:\/\//i.test(text)) {
          rowTopicNote = cleanSingleLine(text, MAX_SESSION_TOPIC_LENGTH, "；");
        }
      }
      if (!rowTitle && /标题|名称|场次|直播内容/i.test(fieldName)) {
        const text = readPlainFieldText(value);
        if (text && !/^https?:\/\//i.test(text)) {
          rowTitle = cleanSingleLine(text, 80);
        }
      }
    }

    if (dateMs === undefined) {
      for (const value of Object.values(fields)) {
        const ts = parseTimestampMs(value);
        if (ts !== undefined) {
          dateMs = ts;
          break;
        }
      }
    }

    const teacher =
      options.sourceTeacher?.trim() ||
      rowTeacher ||
      inferTeacherFromText(options.sourceName, options.accounts);
    if (!statusFieldName && tableStatusFieldName) {
      statusFieldName = tableStatusFieldName;
    }

    const dateLabel = dateMs ? formatShanghaiMonthDay(dateMs) : undefined;
    const rawName = rowTitle
      ? [dateLabel, rowTitle].filter(Boolean).join(" ")
      : dateLabel && teacher
        ? `${dateLabel} ${teacher}直播回放`
        : dateLabel;
    const name = rawName ? cleanSingleLine(rawName, 96) : undefined;

    for (const item of urls) {
      if (seenUrls.has(item.url)) continue;
      seenUrls.add(item.url);
      entries.push({
        url: item.url,
        originalUrl: item.originalUrl,
        name,
        teacher,
        sessionTopic: rowTopicNote,
        statusFieldName,
        sliceStatus,
        skipByStatus: shouldSkipSliceStatus(sliceStatus),
        appToken: options.appToken,
        tableId: options.tableId,
        recordId: record.record_id,
        sortTimestamp: dateMs ?? 0,
        rowOrder: index,
      });
    }
  });

  return entries;
}

function existingJobNormalizedUrls(jobs: TextJob[]): Set<string> {
  const urls = new Set<string>();
  for (const job of jobs) {
    for (const candidate of [job.url, originalTextSource(job)]) {
      if (!candidate) continue;
      try {
        urls.add(identifyTextSource(candidate).url);
      } catch {
        urls.add(candidate.trim());
      }
    }
  }
  return urls;
}

function summarizeError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  if (/尚未连接飞书|授权已过期|授权已失效|登录态已失效|20064|99991663|99991668|99991677/i.test(detail)) {
    return "飞书登录态已失效，请在「本地设置 → 飞书授权」重新连接并授权飞书";
  }
  if (/forbidden|permission|91403|1254302|403/i.test(detail)) {
    return "当前飞书账号没有该多维表格的查看权限，请联系管理员开通读权限";
  }
  return detail;
}

export class FeishuReplayWatcher {
  private readonly pendingQueue: QueuedReplayItem[] = [];
  private checking = false;
  private suspended = false;
  private startupTimer?: NodeJS.Timeout;
  private pollTimer?: NodeJS.Timeout;
  private drainTimer?: NodeJS.Timeout;
  private resumeTimer?: NodeJS.Timeout;

  constructor(
    private readonly database: DatabaseService,
    private readonly feishu: FeishuReplayWatchClient,
    private readonly workbench: FeishuReplayWatchWorkbench,
    private readonly onStateChange?: (state: FeishuReplayWatchState) => void,
  ) {
    this.ensureConfig();
  }

  private ensureConfig(): StoredWatchConfig {
    const saved = this.database.getSetting<Partial<StoredWatchConfig> | null>(WATCH_CONFIG_KEY, null);
    if (saved && Array.isArray(saved.sources)) {
      const config: StoredWatchConfig = {
        enabled: saved.enabled ?? false,
        pollIntervalMinutes: Math.max(1, Math.min(60, Number(saved.pollIntervalMinutes) || DEFAULT_POLL_INTERVAL_MINUTES)),
        defaultsSeeded: saved.defaultsSeeded ?? true,
        lastCheckedAt: saved.lastCheckedAt,
        lastMessage: saved.lastMessage,
        sources: saved.sources.map((source) => ({
          ...source,
          seenUrls: Array.isArray(source.seenUrls) ? source.seenUrls : [],
          baselineCount: Number(source.baselineCount) || 0,
          initialized: Boolean(source.initialized),
          enabled: source.enabled ?? false,
        })),
      };
      if (!config.defaultsSeeded && config.sources.length === 0) {
        config.sources = this.buildDefaultSources();
        config.defaultsSeeded = true;
        this.saveConfig(config);
      }
      return config;
    }

    // Fresh install: pre-seed known teacher tables as disabled so each operator
    // explicitly enables only the teacher(s) they own without cross-cutting others.
    const initial: StoredWatchConfig = {
      enabled: false,
      pollIntervalMinutes: DEFAULT_POLL_INTERVAL_MINUTES,
      defaultsSeeded: true,
      sources: this.buildDefaultSources(),
    };
    this.saveConfig(initial);
    return initial;
  }

  private buildDefaultSources(): StoredWatchSource[] {
    return DEFAULT_FEISHU_REPLAY_WATCH_URLS.map((url, idx) => ({
      id: `default-feishu-watch-${idx + 1}`,
      url: normalizeFeishuWatchUrl(url),
      name: `飞书直播回放汇总表 ${idx + 1}`,
      enabled: false,
      initialized: false,
      baselineCount: 0,
      seenUrls: [],
    }));
  }

  private saveConfig(config: StoredWatchConfig): void {
    this.database.setSetting(WATCH_CONFIG_KEY, config);
    this.onStateChange?.(this.toPublicState(config));
  }

  private toPublicState(config: StoredWatchConfig): FeishuReplayWatchState {
    return {
      enabled: config.enabled,
      pollIntervalMinutes: config.pollIntervalMinutes,
      checking: this.checking,
      pendingCount: this.pendingQueue.length,
      lastCheckedAt: config.lastCheckedAt,
      lastMessage: config.lastMessage,
      sources: config.sources.map(({ seenUrls, ...rest }) => ({
        ...rest,
        seenCount: seenUrls.length,
      })),
    };
  }

  getState(): FeishuReplayWatchState {
    return this.toPublicState(this.ensureConfig());
  }

  start(): void {
    this.stop();
    const config = this.ensureConfig();
    this.startupTimer = setTimeout(() => {
      void this.backgroundTick();
    }, STARTUP_DELAY_MS);
    this.pollTimer = setInterval(() => {
      void this.backgroundTick();
    }, config.pollIntervalMinutes * 60 * 1000);
    this.drainTimer = setInterval(() => {
      this.drainQueue();
    }, QUEUE_DRAIN_INTERVAL_MS);
  }

  stop(): void {
    if (this.startupTimer) clearTimeout(this.startupTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.drainTimer) clearInterval(this.drainTimer);
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.startupTimer = undefined;
    this.pollTimer = undefined;
    this.drainTimer = undefined;
    this.resumeTimer = undefined;
  }

  /** Pause background Feishu polling when the computer goes to sleep so we never fire a half-dropped token refresh. */
  suspend(): void {
    this.suspended = true;
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = undefined;
    }
  }

  /** Wait for Wi-Fi / network to stabilize after wake-up before resuming background polling. */
  resume(cooldownMs = 20_000): void {
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    if (cooldownMs <= 0) {
      this.suspended = false;
      this.resumeTimer = undefined;
      void this.backgroundTick();
      return;
    }
    this.suspended = true;
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = undefined;
      this.suspended = false;
      void this.backgroundTick();
    }, cooldownMs);
  }

  private async backgroundTick(): Promise<void> {
    if (this.suspended) return;
    const config = this.ensureConfig();
    if (!config.enabled || !config.sources.some((s) => s.enabled)) return;
    const status: FeishuConnectionInfo = await this.feishu.getStatus();
    if (!status.connected) return;
    await this.syncNow({ silentWhenDisconnected: true }).catch(() => undefined);
  }

  setEnabled(enabled: boolean): FeishuReplayWatchState {
    const config = this.ensureConfig();
    config.enabled = Boolean(enabled);
    config.lastMessage = config.enabled
      ? "已开启自动读取，工作台运行期间每 5 分钟静默检查一次新回放"
      : "已暂停自动读取飞书回放表";
    this.saveConfig(config);
    if (config.enabled) {
      void this.backgroundTick();
    }
    return this.toPublicState(config);
  }

  async addSource(input: { url: string; teacher?: string }): Promise<FeishuReplayWatchState> {
    const normalizedUrl = normalizeFeishuWatchUrl(input.url);
    const config = this.ensureConfig();
    if (config.sources.some((s) => s.url === normalizedUrl)) {
      throw new Error("这张飞书回放表已在监听列表中，无需重复添加");
    }

    const accounts = this.database.listAccounts();
    const explicitTeacher = input.teacher?.trim() || undefined;
    const newSource: StoredWatchSource = {
      id: randomUUID(),
      url: normalizedUrl,
      name: "飞书直播回放表",
      teacher: explicitTeacher,
      enabled: true,
      initialized: false,
      baselineCount: 0,
      seenUrls: [],
    };

    if ((await this.feishu.getStatus()).connected) {
      try {
        const resolved = await this.feishu.resolveBitableUrl(normalizedUrl);
        newSource.appToken = resolved.appToken;
        newSource.tableId = resolved.tableId;
        if (resolved.name) newSource.name = resolved.name;
        if (!newSource.teacher) {
          newSource.teacher = inferTeacherFromText(resolved.name, accounts);
        }
        const entries = await this.fetchSourceEntries(newSource, accounts);
        const hasStatusColumn = entries.some((e) => Boolean(e.statusFieldName));
        if (hasStatusColumn) {
          // Status-driven table: only skip records explicitly marked done/ignored.
          const skipped = entries.filter((e) => e.skipByStatus);
          newSource.seenUrls = skipped.map((e) => e.url);
          newSource.baselineCount = skipped.length;
        } else {
          // Tables without a status column fall back to baseline-skipping all existing rows.
          newSource.seenUrls = entries.map((e) => e.url);
          newSource.baselineCount = entries.length;
        }
        newSource.initialized = true;
        newSource.lastCheckedAt = new Date().toISOString();
      } catch (error) {
        newSource.lastError = summarizeError(error);
      }
    }

    config.sources.push(newSource);
    // Adding a personal table automatically enables auto-watch so there is no extra click.
    config.enabled = true;
    config.lastMessage = newSource.initialized
      ? `已添加「${newSource.name}」并开启自动监听（已跳过 ${newSource.baselineCount} 条历史/已切记录）`
      : `已添加回放表并开启自动监听，连接飞书后将自动开始读取`;
    this.saveConfig(config);
    return this.toPublicState(config);
  }

  updateSource(input: { id: string; teacher?: string; enabled?: boolean }): FeishuReplayWatchState {
    const config = this.ensureConfig();
    const target = config.sources.find((s) => s.id === input.id);
    if (!target) throw new Error("未找到对应的飞书回放表配置");
    if (input.teacher !== undefined) {
      target.teacher = input.teacher.trim() || undefined;
    }
    if (input.enabled !== undefined) {
      target.enabled = Boolean(input.enabled);
      // Turning on a teacher table automatically activates global watch so the user never misses a second switch.
      if (target.enabled && !config.enabled) {
        config.enabled = true;
      }
    }
    this.saveConfig(config);
    if (input.enabled) {
      void this.backgroundTick();
    }
    return this.toPublicState(config);
  }

  removeSource(id: string): FeishuReplayWatchState {
    const config = this.ensureConfig();
    const before = config.sources.length;
    config.sources = config.sources.filter((s) => s.id !== id);
    if (config.sources.length === before) throw new Error("未找到对应的飞书回放表配置");
    for (let i = this.pendingQueue.length - 1; i >= 0; i -= 1) {
      if (this.pendingQueue[i].sourceId === id) this.pendingQueue.splice(i, 1);
    }
    this.saveConfig(config);
    return this.toPublicState(config);
  }

  private async fetchSourceEntries(
    source: StoredWatchSource,
    accounts: AccountProfile[],
  ): Promise<ExtractedReplayEntry[]> {
    const resolved = await this.feishu.resolveBitableUrl(source.url);
    source.appToken = resolved.appToken;
    if (resolved.tableId) source.tableId = resolved.tableId;
    if (resolved.name) source.name = resolved.name;
    if (!source.teacher) {
      const inferred = inferTeacherFromText(resolved.name, accounts);
      if (inferred) source.teacher = inferred;
    }

    const tableIds: string[] = [];
    if (source.tableId) {
      tableIds.push(source.tableId);
    } else {
      const tables = await this.feishu.listBitableTables(resolved.appToken);
      for (const table of tables) {
        if (table.table_id) tableIds.push(table.table_id);
      }
    }
    if (!tableIds.length) {
      throw new Error("该多维表格下没有可读取的数据表");
    }

    const allEntries: ExtractedReplayEntry[] = [];
    const seenInScan = new Set<string>();
    for (const tableId of tableIds) {
      const records = await this.feishu.listBitableRecords(resolved.appToken, tableId);
      const entries = extractReplayEntriesFromRecords(records, {
        sourceName: source.name,
        sourceTeacher: source.teacher,
        accounts,
        appToken: resolved.appToken,
        tableId,
      });
      for (const entry of entries) {
        if (seenInScan.has(entry.url)) continue;
        seenInScan.add(entry.url);
        allEntries.push(entry);
      }
    }
    return allEntries;
  }

  async syncNow(options?: { silentWhenDisconnected?: boolean }): Promise<FeishuReplaySyncResult> {
    const config = this.ensureConfig();
    if (!(await this.feishu.getStatus()).connected) {
      const message = "请先在上方连接并授权飞书，再读取回放表格";
      if (!options?.silentWhenDisconnected) {
        config.lastMessage = message;
        this.saveConfig(config);
      }
      return {
        checkedSources: 0,
        initializedSources: 0,
        queuedCount: 0,
        startedCount: 0,
        errors: [message],
        message,
        state: this.toPublicState(config),
      };
    }

    if (this.checking) {
      return {
        checkedSources: 0,
        initializedSources: 0,
        queuedCount: 0,
        startedCount: 0,
        errors: [],
        message: "正在检查飞书回放表，请稍候…",
        state: this.toPublicState(config),
      };
    }

    this.checking = true;
    this.onStateChange?.(this.toPublicState(config));

    const accounts = this.database.listAccounts();
    const existingUrls = existingJobNormalizedUrls(this.workbench.list());
    const queuedUrls = new Set(this.pendingQueue.map((item) => item.url));
    const errors: string[] = [];
    let checkedSources = 0;
    let initializedSources = 0;
    let queuedCount = 0;
    let totalEntriesScanned = 0;
    let skippedDoneCount = 0;
    let alreadyInWorkbenchCount = 0;
    const nowIso = new Date().toISOString();

    try {
      for (const source of config.sources) {
        if (!source.enabled) continue;
        checkedSources += 1;
        try {
          const entries = await this.fetchSourceEntries(source, accounts);
          source.lastCheckedAt = nowIso;
          source.lastError = undefined;
          totalEntriesScanned += entries.length;

          const hasStatusColumn = entries.some((e) => Boolean(e.statusFieldName));
          if (hasStatusColumn) {
            // Status-driven table: skip rows marked 已切片/不切片/已删除,
            // and queue any remaining row (待切片/空/切片中) that isn't already in the workbench!
            const skippedEntries = entries.filter((e) => e.skipByStatus);
            skippedDoneCount += skippedEntries.length;
            alreadyInWorkbenchCount += entries.filter(
              (e) => !e.skipByStatus && existingUrls.has(e.url),
            ).length;
            source.baselineCount = skippedEntries.length;
            source.initialized = true;
            const seenSet = new Set(source.seenUrls);
            for (const skipped of skippedEntries) seenSet.add(skipped.url);

            const actionable = entries
              .filter(
                (entry) =>
                  !entry.skipByStatus &&
                  !existingUrls.has(entry.url) &&
                  !queuedUrls.has(entry.url),
              )
              .sort((a, b) => (b.sortTimestamp - a.sortTimestamp) || (b.rowOrder - a.rowOrder));

            source.seenUrls = [...seenSet];
            for (const entry of actionable) {
              this.pendingQueue.push({
                sourceId: source.id,
                url: entry.url,
                originalUrl: entry.originalUrl,
                name: entry.name,
                teacher: entry.teacher,
                sessionTopic: entry.sessionTopic,
                appToken: entry.appToken,
                tableId: entry.tableId,
                recordId: entry.recordId,
                statusFieldName: entry.statusFieldName,
                sliceStatus: entry.sliceStatus,
              });
              queuedUrls.add(entry.url);
              queuedCount += 1;
            }
            continue;
          }

          // Fallback for tables without a status column: baseline historical rows on first run.
          if (!source.initialized) {
            source.seenUrls = entries.map((e) => e.url);
            source.baselineCount = entries.length;
            source.initialized = true;
            initializedSources += 1;
            continue;
          }

          const seenSet = new Set(source.seenUrls);
          const fresh = entries
            .filter((entry) => !seenSet.has(entry.url) && !existingUrls.has(entry.url) && !queuedUrls.has(entry.url))
            .sort((a, b) => (b.sortTimestamp - a.sortTimestamp) || (b.rowOrder - a.rowOrder));

          for (const entry of fresh) {
            this.pendingQueue.push({
              sourceId: source.id,
              url: entry.url,
              originalUrl: entry.originalUrl,
              name: entry.name,
              teacher: entry.teacher,
              sessionTopic: entry.sessionTopic,
              appToken: entry.appToken,
              tableId: entry.tableId,
              recordId: entry.recordId,
              statusFieldName: entry.statusFieldName,
              sliceStatus: entry.sliceStatus,
            });
            queuedUrls.add(entry.url);
            queuedCount += 1;
          }
        } catch (error) {
          const msg = summarizeError(error);
          source.lastCheckedAt = nowIso;
          source.lastError = msg;
          errors.push(`${source.name}：${msg}`);
        }
      }

      config.lastCheckedAt = nowIso;
      const startedCount = this.drainQueueInternal(config);

      let message: string;
      if (checkedSources === 0) {
        message = "尚未启用任何飞书回放表，请先在下方对你负责的老师表点「启用」";
      } else if (errors.length === checkedSources) {
        message = errors[0];
      } else if (startedCount > 0 || queuedCount > 0) {
        const parts: string[] = [];
        if (startedCount > 0) parts.push(`已自动开始切 ${startedCount} 场`);
        if (this.pendingQueue.length > 0) parts.push(`另有 ${this.pendingQueue.length} 场排队中`);
        message = parts.join("，");
      } else if (initializedSources > 0) {
        message = `已完成 ${initializedSources} 张表的首次基线建档（已跳过历史旧回放，此后新增将自动开切）`;
      } else {
        const detailParts: string[] = [];
        if (skippedDoneCount > 0) detailParts.push(`${skippedDoneCount} 条已切跳过`);
        if (alreadyInWorkbenchCount > 0) detailParts.push(`${alreadyInWorkbenchCount} 条已在工作台`);
        const detail = detailParts.length > 0 ? `（共扫到 ${totalEntriesScanned} 条链接：${detailParts.join("、")}）` : "";
        message = `已检查 ${checkedSources} 张回放表，暂无待切回放${detail}`;
      }
      if (errors.length > 0 && errors.length < checkedSources) {
        message += `（${errors.length} 张表读取异常）`;
      }

      config.lastMessage = message;
      this.saveConfig(config);
      return {
        checkedSources,
        initializedSources,
        queuedCount,
        startedCount,
        errors,
        message,
        state: this.toPublicState(config),
      };
    } finally {
      this.checking = false;
      this.onStateChange?.(this.toPublicState(this.ensureConfig()));
    }
  }

  async importLatestFromSource(sourceId: string): Promise<FeishuReplaySyncResult> {
    const config = this.ensureConfig();
    if (!(await this.feishu.getStatus()).connected) {
      throw new Error("请先连接并授权飞书，再读取回放表格");
    }
    const source = config.sources.find((s) => s.id === sourceId);
    if (!source) throw new Error("未找到对应的飞书回放表");

    const accounts = this.database.listAccounts();
    const nowIso = new Date().toISOString();
    const entries = await this.fetchSourceEntries(source, accounts);
    source.lastCheckedAt = nowIso;
    source.lastError = undefined;
    if (!source.initialized) {
      const hasStatusColumn = entries.some((e) => Boolean(e.statusFieldName));
      const skipped = hasStatusColumn ? entries.filter((e) => e.skipByStatus) : entries;
      source.seenUrls = skipped.map((e) => e.url);
      source.baselineCount = skipped.length;
      source.initialized = true;
    }

    if (!entries.length) {
      const message = `「${source.name}」中暂未找到可识别的飞书妙记 / 通义听悟 / 千问转写链接`;
      config.lastMessage = message;
      this.saveConfig(config);
      return {
        checkedSources: 1,
        initializedSources: 0,
        queuedCount: 0,
        startedCount: 0,
        errors: [],
        message,
        state: this.toPublicState(config),
      };
    }

    const existingUrls = existingJobNormalizedUrls(this.workbench.list());
    const sorted = [...entries]
      .filter((item) => !item.skipByStatus)
      .sort((a, b) => (b.sortTimestamp - a.sortTimestamp) || (b.rowOrder - a.rowOrder));
    const candidate = sorted.find((item) => !existingUrls.has(item.url));
    if (!candidate) {
      const message = `「${source.name}」中没有未切的待处理回放（最新回放已在工作台列表或已标为已切片）`;
      config.lastMessage = message;
      this.saveConfig(config);
      return {
        checkedSources: 1,
        initializedSources: 0,
        queuedCount: 0,
        startedCount: 0,
        errors: [],
        message,
        state: this.toPublicState(config),
      };
    }

    for (let i = this.pendingQueue.length - 1; i >= 0; i -= 1) {
      if (this.pendingQueue[i].url === candidate.url) this.pendingQueue.splice(i, 1);
    }
    this.pendingQueue.unshift({
      sourceId: source.id,
      url: candidate.url,
      originalUrl: candidate.originalUrl,
      name: candidate.name,
      teacher: candidate.teacher,
      sessionTopic: candidate.sessionTopic,
      appToken: candidate.appToken,
      tableId: candidate.tableId,
      recordId: candidate.recordId,
      statusFieldName: candidate.statusFieldName,
      sliceStatus: candidate.sliceStatus,
    });

    const startedCount = this.drainQueueInternal(config);
    const label = candidate.name || candidate.teacher || "最新回放";
    const message = startedCount > 0
      ? `已从「${source.name}」导入并开始切：${label}`
      : `当前有场次正在切片，已将「${label}」排入队首，完成后自动开切`;
    config.lastCheckedAt = nowIso;
    config.lastMessage = message;
    this.saveConfig(config);
    return {
      checkedSources: 1,
      initializedSources: 0,
      queuedCount: 1,
      startedCount,
      errors: [],
      message,
      state: this.toPublicState(config),
    };
  }

  drainQueue(): number {
    if (!this.pendingQueue.length) return 0;
    const config = this.ensureConfig();
    const started = this.drainQueueInternal(config);
    if (started > 0) {
      this.saveConfig(config);
    }
    return started;
  }

  private markRecordInProgress(item: QueuedReplayItem): void {
    if (
      !this.feishu.updateBitableRecord ||
      !item.appToken ||
      !item.tableId ||
      !item.recordId ||
      !item.statusFieldName
    ) {
      return;
    }
    if (item.sliceStatus?.trim() === FEISHU_WATCH_IN_PROGRESS_STATUS) return;
    void this.feishu
      .updateBitableRecord(item.appToken, item.tableId, item.recordId, {
        [item.statusFieldName]: FEISHU_WATCH_IN_PROGRESS_STATUS,
      })
      .catch(() => undefined);
  }

  private drainQueueInternal(config: StoredWatchConfig): number {
    if (!this.pendingQueue.length) return 0;
    const jobs = this.workbench.list();
    if (jobs.some((job) => job.status === "running")) return 0;

    const existingUrls = existingJobNormalizedUrls(jobs);
    while (this.pendingQueue.length > 0) {
      const next = this.pendingQueue.shift()!;
      const source = config.sources.find((s) => s.id === next.sourceId);
      if (existingUrls.has(next.url)) {
        if (source && !source.seenUrls.includes(next.url)) source.seenUrls.push(next.url);
        continue;
      }
      try {
        this.workbench.start([
          {
            url: next.originalUrl,
            name: next.name,
            teacher: next.teacher,
            sessionTopic: next.sessionTopic,
          },
        ]);
        this.markRecordInProgress(next);
        if (source) {
          if (!source.seenUrls.includes(next.url)) source.seenUrls.push(next.url);
          source.lastImportedAt = new Date().toISOString();
          source.lastImportedCount = (source.lastImportedCount ?? 0) + 1;
          source.lastError = undefined;
        }
        return 1;
      } catch (error) {
        if (source) {
          source.lastError = `自动开切失败：${summarizeError(error)}`;
        }
      }
    }
    return 0;
  }
}
