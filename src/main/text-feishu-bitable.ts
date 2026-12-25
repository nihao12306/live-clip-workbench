import { createHash } from 'node:crypto';
import { finalVersionMatches } from '../shared/text-behavior';
import {
  readingOrder,
  textClipRoleLabels,
  type TextClip,
} from '../shared/text-selection';
import {
  canonicalTeacherKey,
  type TeacherAccountIdentity,
} from '../shared/teacher-matching';
import type { FeishuDriveService } from './feishu-drive';

export const DEFAULT_FEISHU_BITABLE_CONFIG = {
  appToken: 'IWejb9zTYaVzT6s0cvgc3Xv0n8P',
  /** 各账号真实切片排期 */
  scheduleTableId: 'tblqdxAIcisOVCCk',
  scheduleTableName: '各账号真实切片排期',
  /** 双平台内容表现明细（底层按 table_id 绑定，改中文表名不影响读写） */
  performanceTableId: 'tblzEnb4mUtw9Up3',
  performanceTableName: '双平台内容表现明细',
  transcriptFieldName: '文字稿',
} as const;

export const FEISHU_BITABLE_TARGETS_SETTING_KEY = 'text-feishu-bitable-targets-v1';

export interface ResolvedBitableConfig {
  scheduleAppToken: string;
  scheduleTableId: string;
  scheduleTableName: string;
  performanceAppToken: string;
  performanceTableId: string;
  performanceTableName: string;
  performanceEnabled: boolean;
  transcriptFieldName: string;
}

export interface StandardFieldSpec {
  name: string;
  /** Feishu Bitable field type to create if missing: 1=Text, 5=Date */
  createType: number;
  /** Compatible existing field types when writing */
  compatibleTypes: number[];
}

export const SCHEDULE_STANDARD_FIELDS: StandardFieldSpec[] = [
  { name: '出镜老师', createType: 1, compatibleTypes: [1, 3] },
  { name: '内容类型', createType: 1, compatibleTypes: [1, 3] },
  { name: '视频标题', createType: 1, compatibleTypes: [1] },
  { name: '排期占用状态', createType: 1, compatibleTypes: [1, 3] },
  { name: '剪辑进度', createType: 1, compatibleTypes: [1, 3] },
  { name: '计划发布时间', createType: 5, compatibleTypes: [5] },
  { name: '更新节奏', createType: 1, compatibleTypes: [1, 3] },
  { name: '文档链接', createType: 1, compatibleTypes: [1, 15] },
  { name: '文字稿', createType: 1, compatibleTypes: [1] },
  { name: 'clip_uid', createType: 1, compatibleTypes: [1] },
];

export const PERFORMANCE_STANDARD_FIELDS: StandardFieldSpec[] = [
  { name: '出镜老师', createType: 1, compatibleTypes: [1, 3] },
  { name: '视频标题', createType: 1, compatibleTypes: [1] },
  { name: 'clip_uid', createType: 1, compatibleTypes: [1] },
  { name: '文字稿', createType: 1, compatibleTypes: [1] },
];

export type BitableFieldInfo = {
  field_id: string;
  field_name: string;
  type: number;
  property?: { options?: Array<{ name: string }> };
};

export type FeishuBitableClient = Pick<
  FeishuDriveService,
  | 'listBitableFields'
  | 'createBitableField'
  | 'updateBitableField'
  | 'listBitableRecords'
  | 'createBitableRecord'
  | 'updateBitableRecord'
>;

export type FeishuBitableResolverClient = Pick<
  FeishuDriveService,
  'resolveBitableUrl' | 'listBitableTables' | 'listBitableFields'
>;

export async function resolveFeishuBitableTargetUrl(
  client: FeishuBitableResolverClient,
  url: string,
  role: 'schedule' | 'performance',
): Promise<{ appToken: string; tableId: string; tableName: string; url: string }> {
  const resolved = await client.resolveBitableUrl(url);
  const tables = await client.listBitableTables(resolved.appToken);
  if (!tables.length) {
    throw new Error('该飞书多维表格下没有可读取的数据表，请检查权限或链接');
  }
  let target = resolved.tableId
    ? tables.find(t => t.table_id === resolved.tableId)
    : undefined;
  if (resolved.tableId && !target) {
    throw new Error('链接里指定的数据表不存在或已被删除，请重新复制当前数据表的链接');
  }
  if (!target) {
    const keywords = role === 'schedule' ? ['排期', '切片'] : ['表现', '明细', '数据'];
    target = tables.find(t => keywords.some(kw => t.name.includes(kw)));
  }
  if (!target) {
    if (tables.length === 1) {
      target = tables[0];
    } else {
      const label = role === 'schedule' ? '排期表' : '表现明细表';
      throw new Error(`这个多维表格有 ${tables.length} 张数据表，请先在飞书里切到具体的「${label}」标签页再复制浏览器链接`);
    }
  }
  await client.listBitableFields(resolved.appToken, target.table_id);
  return {
    appToken: resolved.appToken,
    tableId: target.table_id,
    tableName: target.name,
    url: resolved.url,
  };
}

async function ensureStandardFields(
  client: FeishuBitableClient,
  appToken: string,
  tableId: string,
  existingFields: BitableFieldInfo[],
  specs: StandardFieldSpec[],
): Promise<{ fields: BitableFieldInfo[]; created: string[]; mismatched: string[] }> {
  const fields = [...existingFields];
  const created: string[] = [];
  const mismatched: string[] = [];
  for (const spec of specs) {
    const found = fields.find(f => f.field_name === spec.name);
    if (!found) {
      const added = await client.createBitableField(appToken, tableId, spec.name, spec.createType);
      fields.push({
        field_id: added?.field_id || `created_${spec.name}`,
        field_name: spec.name,
        type: spec.createType,
      });
      created.push(spec.name);
    } else if (!spec.compatibleTypes.includes(found.type)) {
      mismatched.push(spec.name);
    }
  }
  return { fields, created, mismatched };
}

async function ensureSingleSelectValue(
  client: FeishuBitableClient,
  appToken: string,
  tableId: string,
  fields: BitableFieldInfo[],
  fieldName: string,
  value: string,
): Promise<void> {
  const field = fields.find(f => f.field_name === fieldName);
  if (!field || field.type !== 3 || !value) return;
  const options = field.property?.options ?? [];
  if (options.some(opt => opt.name === value)) return;
  const nextOptions = [...options.map(opt => ({ name: opt.name })), { name: value }];
  await client.updateBitableField(appToken, tableId, field.field_id, {
    field_name: field.field_name,
    type: field.type,
    property: { options: nextOptions },
  });
  field.property = { options: nextOptions };
}

function buildSafeWritePayload(
  rawFields: Record<string, unknown>,
  tableFields: BitableFieldInfo[],
  mismatchedNames: Set<string>,
): Record<string, unknown> {
  const byName = new Map(tableFields.map(f => [f.field_name, f]));
  const safe: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(rawFields)) {
    if (value === undefined || mismatchedNames.has(name)) continue;
    const field = byName.get(name);
    if (!field) continue;
    if (field.type === 15 && typeof value === 'string') {
      safe[name] = { link: value, text: value };
    } else if (field.type === 5 && typeof value !== 'number') {
      continue;
    } else if ((field.type === 1 || field.type === 3) && typeof value !== 'string') {
      continue;
    } else {
      safe[name] = value;
    }
  }
  return safe;
}

export interface BitableSyncResult {
  scheduleSynced: boolean;
  transcriptBackfilled: number;
  scheduleRecordId?: string;
  message: string;
}

function readPlainText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) {
    return value
      .map(item =>
        typeof item === 'string'
          ? item
          : typeof item === 'object' && item && 'text' in item
            ? String((item as { text?: unknown }).text ?? '')
            : '',
      )
      .join('')
      .trim();
  }
  return '';
}

function normalizeMatchKey(value: string): string {
  return value.normalize('NFC').replace(/[\s\p{P}]+/gu, '').toLowerCase();
}

function readTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim()) {
    const asNum = Number(value.trim());
    if (Number.isFinite(asNum) && asNum > 1_000_000_000_000) return asNum;
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function shanghaiDayIndex(epochMs: number): number {
  return Math.floor((epochMs + SHANGHAI_OFFSET_MS) / DAY_MS);
}

function shanghaiDateAt1800Ms(dayIndex: number): number {
  // Day start in UTC+8 is dayIndex * DAY_MS - SHANGHAI_OFFSET_MS; add 18 hours.
  return dayIndex * DAY_MS - SHANGHAI_OFFSET_MS + 18 * 60 * 60 * 1000;
}

function shanghaiWeekday(dayIndex: number): number {
  // 1970-01-01 (dayIndex 0) was Thursday (4). Sunday=0 .. Saturday=6.
  return (((dayIndex + 4) % 7) + 7) % 7;
}

function formatShanghaiDate(epochMs: number): string {
  const shifted = new Date(epochMs + SHANGHAI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}/${m}/${d}`;
}

const WEEKDAY_CHAR_MAP: Record<string, number> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};

function parseExplicitWeekdays(cadence: string): number[] {
  // Match weekday lists such as "(二/四/六/日)", "一/三/五", "周一、周三、周五"
  const paren = /[（(]([^()（）]+)[）)]/u.exec(cadence)?.[1];
  const candidate = paren ?? cadence;
  if (!/[一二三四五六日天][/、,，\s]+[一二三四五六日天]/u.test(candidate) && !/周[一二三四五六日天]/u.test(candidate)) {
    return [];
  }
  const days = new Set<number>();
  for (const ch of candidate) {
    if (ch in WEEKDAY_CHAR_MAP) days.add(WEEKDAY_CHAR_MAP[ch]);
  }
  return [...days].sort((a, b) => a - b);
}

function extractCanonicalCadence(cadences: string[]): string | undefined {
  // Prioritize explicit structured cadence labels (e.g., "周更3~4条(二/四/六/日)", "两天一更", "日更")
  const explicitWeekday = cadences.find(text => parseExplicitWeekdays(text).length > 0);
  if (explicitWeekday) return explicitWeekday;
  const exactInterval = cadences.find(text => /(?:两天|2天|三天|3天|隔日|隔天)一?更/u.test(text));
  if (exactInterval) return exactInterval;
  const weeklyCount = cadences.find(text => /(?:周更|每周)\s*\d+/u.test(text));
  if (weeklyCount) return weeklyCount;
  const exactDaily = cadences.find(text => text.trim() === '日更');
  if (exactDaily) return exactDaily;
  const dailyLike = cadences.find(text => /日更|每天/u.test(text));
  if (dailyLike) return '日更';
  return undefined;
}

const BITABLE_RETRY_DELAYS_MS = [800, 2000, 4000];

function isPermanentBitableError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /20064|99991679|1770032|bitable:app|scope|权限|登录态已失效|尚未连接飞书|HTTP 40[134]/i.test(msg);
}

function isRetryableBitableError(error: unknown): boolean {
  if (isPermanentBitableError(error)) return false;
  const msg = error instanceof Error ? error.message : String(error);
  return /429|99991400|1254290|frequency|rate.?limit|too many requests|fetch failed|terminated|econnreset|etimedout|timeout|timed out|aborted|HTTP 5\d\d|502|503|504/i.test(msg);
}

async function withBitableRetry<T>(action: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= BITABLE_RETRY_DELAYS_MS.length; attempt++) {
    try {
      return await action();
    } catch (error) {
      lastError = error;
      if (attempt >= BITABLE_RETRY_DELAYS_MS.length || !isRetryableBitableError(error)) {
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, BITABLE_RETRY_DELAYS_MS[attempt]));
    }
  }
  throw lastError;
}

function createRetryingBitableClient(client: FeishuBitableClient): FeishuBitableClient {
  return {
    listBitableFields: (...args) => withBitableRetry(() => client.listBitableFields(...args)),
    createBitableField: (...args) => withBitableRetry(() => client.createBitableField(...args)),
    updateBitableField: (...args) => withBitableRetry(() => client.updateBitableField(...args)),
    listBitableRecords: (...args) => withBitableRetry(() => client.listBitableRecords(...args)),
    createBitableRecord: (...args) => withBitableRetry(() => client.createBitableRecord(...args)),
    updateBitableRecord: (...args) => withBitableRetry(() => client.updateBitableRecord(...args)),
  };
}

function isSmallAccountLabel(name: string): boolean {
  return /[（(]\s*小号\s*[)）]|小号$/u.test(name.trim());
}

function isLargeAccountLabel(name: string): boolean {
  return /[（(]\s*大号\s*[)）]|大号$/u.test(name.trim());
}

function teacherCoreName(name: string): string {
  return name
    .trim()
    .normalize('NFC')
    .replace(/[（(][^()（）]*[)）]/gu, '')
    .replace(/[\s\p{P}]+/gu, '')
    .toLowerCase();
}

/**
 * Safely match a teacher name to a UNIQUE existing option in the table (e.g. "苗老师" -> "江苏苗老师"),
 * strictly guarding against small/large account confusion and ambiguous multi-matches (e.g. "周老师").
 */
export function findUniqueSimilarTeacherName(
  teacher: string,
  candidates: string[],
): string | undefined {
  const targetCore = teacherCoreName(teacher);
  if (targetCore.length < 2) return undefined;
  const targetSmall = isSmallAccountLabel(teacher);
  const targetLarge = isLargeAccountLabel(teacher);
  const targetNorm = teacher.trim().normalize('NFC').replace(/\s+/g, '').toLowerCase();

  const uniqueCandidates = [...new Set(candidates.map(item => item.trim()).filter(Boolean))];
  const matched = uniqueCandidates.filter(candidate => {
    const candidateNorm = candidate.normalize('NFC').replace(/\s+/g, '').toLowerCase();
    if (candidateNorm === targetNorm) return false;
    const candidateCore = teacherCoreName(candidate);
    if (candidateCore.length < 2) return false;
    // Include same-core variants like "周老师（小号）" so they count as ambiguity conflicts!
    if (candidateCore === targetCore) return true;
    return (candidateCore.endsWith(targetCore) || candidateCore.startsWith(targetCore))
      || (targetCore.endsWith(candidateCore) || targetCore.startsWith(candidateCore));
  });

  // Never guess when multiple candidates share the same affix or core (e.g. 文科周老师 + 周老师（小号）).
  if (matched.length !== 1) return undefined;
  const only = matched[0];
  if (targetSmall !== isSmallAccountLabel(only)) return undefined;
  if (targetLarge !== isLargeAccountLabel(only)) return undefined;
  return only;
}

/**
 * Compute the next publish timestamp (18:00 Asia/Shanghai) for a teacher based on
 * their existing non-paused rows in the schedule table.
 * When `options.fallbackDaily` is true and no cadence is found, falls back to +1 day 18:00
 * so the clip still appears on the teacher's personal calendar.
 */
export function computeNextPublishSlot(
  existingRows: Array<{ fields: Record<string, unknown> }>,
  teacher: string,
  accounts: TeacherAccountIdentity[] = [],
  nowMs = Date.now(),
  options?: { fallbackDaily?: boolean },
): { publishMs: number; cadence: string; formattedDate: string; usedFallback?: boolean } | undefined {
  const targetKey = canonicalTeacherKey(teacher, accounts);
  if (!targetKey) return undefined;

  const teacherRows = existingRows.filter(row => {
    const rowTeacher = canonicalTeacherKey(readPlainText(row.fields['出镜老师']), accounts);
    if (rowTeacher !== targetKey) return false;
    const status = readPlainText(row.fields['排期占用状态']);
    return status !== '暂停';
  });

  const cadences = teacherRows
    .map(row => readPlainText(row.fields['更新节奏']))
    .filter(Boolean);
  const cadence = extractCanonicalCadence(cadences);
  if (!cadence && !options?.fallbackDaily) return undefined;

  const latestExistingMs = teacherRows
    .map(row => readTimestampMs(row.fields['计划发布时间']))
    .filter((ms): ms is number => ms !== undefined)
    .reduce<number | undefined>((max, ms) => (max === undefined || ms > max ? ms : max), undefined);

  const todayDay = shanghaiDayIndex(nowMs);
  const anchorDay = latestExistingMs !== undefined
    ? Math.max(todayDay, shanghaiDayIndex(latestExistingMs))
    : todayDay;

  let targetDay: number;
  if (!cadence) {
    // Default fallback: next day at 18:00 so clips without cadence still appear on personal calendars.
    targetDay = anchorDay + 1;
  } else {
    const weekdays = parseExplicitWeekdays(cadence);
    if (weekdays.length > 0) {
      targetDay = anchorDay + 1;
      while (!weekdays.includes(shanghaiWeekday(targetDay))) {
        targetDay += 1;
      }
    } else if (/(?:三天|3天)一?更/u.test(cadence)) {
      targetDay = anchorDay + 3;
    } else if (/(?:两天|2天|隔日|隔天)一?更?/u.test(cadence)) {
      targetDay = anchorDay + 2;
    } else if (/(?:周更|每周)\s*(\d+)/u.test(cadence)) {
      const count = Number(/(?:周更|每周)\s*(\d+)/u.exec(cadence)?.[1] ?? 1);
      const step = Math.max(1, Math.floor(7 / Math.max(1, count)));
      targetDay = anchorDay + step;
    } else {
      // 日更 / 每天
      targetDay = anchorDay + 1;
    }
  }

  const publishMs = shanghaiDateAt1800Ms(targetDay);
  return {
    publishMs,
    cadence: cadence ?? '',
    formattedDate: formatShanghaiDate(publishMs),
    usedFallback: !cadence,
  };
}

export function stableClipUid(clipId: string): string {
  return 'clip_' + createHash('sha256').update(JSON.stringify(clipId)).digest('hex').slice(0, 32);
}

async function ensureTeacherOption(
  client: FeishuBitableClient,
  appToken: string,
  tableId: string,
  fields: Awaited<ReturnType<FeishuBitableClient['listBitableFields']>>,
  teacher: string,
  accounts: TeacherAccountIdentity[] = [],
  existingRecordTeachers: string[] = [],
): Promise<{ name: string; autoAlignedFrom?: string }> {
  const teacherField = fields.find(f => f.field_name === '出镜老师');
  if (!teacherField) return { name: teacher };
  const options = teacherField.property?.options ?? [];
  const key = canonicalTeacherKey(teacher, accounts);
  const existing = options.find(opt => canonicalTeacherKey(opt.name, accounts) === key);
  if (existing) return { name: existing.name };

  // Safe unique similar-name adsorption (e.g. "苗老师" -> "江苏苗老师"), never guesses across ambiguous or 小号/大号 names.
  const optionNames = options.map(opt => opt.name);
  const similarFromOptions = findUniqueSimilarTeacherName(teacher, [...optionNames, ...existingRecordTeachers]);
  if (similarFromOptions) {
    return { name: similarFromOptions, autoAlignedFrom: teacher !== similarFromOptions ? teacher : undefined };
  }

  // 若为新加入的老师，自动追加到「出镜老师」单选下拉项中，无需新建表
  if (teacherField.type === 3 && teacherField.field_id) {
    await client.updateBitableField(appToken, tableId, teacherField.field_id, {
      field_name: teacherField.field_name,
      type: teacherField.type,
      property: {
        ...teacherField.property,
        options: [...options, { name: teacher }],
      },
    });
  }
  return { name: teacher };
}

/**
 * 导出到飞书文档后，静默同步两张多维表格（绝不污染飞书文档正文）：
 * 1. 「各账号真实切片排期」：
 *    - 自动确保最后一列存在「文字稿」；若为新老师自动补入「出镜老师」下拉选项；
 *    - 按 clip_uid 幂等写入/更新；按更新节奏自动顺延下一个 18:00 计划发布时间上日历（绝不覆盖手工日期）；
 *    - 新建行仅填「排期占用状态=待安排」，「剪辑进度」彻底留空不填（交由剪辑侧更新）。
 * 2. 「双平台内容表现明细」：
 *    - 自动确保最后一列存在「文字稿」与「出镜老师」选项；
 *    - 按「出镜老师（含别名）严格一致 + 视频标题归一化匹配」查重：
 *      · 无匹配行（导出时通常尚未发布）：预建 1 条空行（仅填「出镜老师」「视频标题」和最后一列「文字稿」，其余数据列留空，供内容工厂扫描复用）；
 *      · 已有匹配行：仅刷新最后一列「文字稿」，绝不重复建行，也不动播放/涨粉/平台数据。
 */
export async function syncExportToFeishuBitables(
  rawClient: FeishuBitableClient,
  input: {
    clip: TextClip;
    teacher: string;
    docUrl?: string;
    accounts?: TeacherAccountIdentity[];
    config?: Partial<ResolvedBitableConfig> & { appToken?: string };
  },
): Promise<BitableSyncResult> {
  const client = createRetryingBitableClient(rawClient);
  const baseApp = input.config?.appToken ?? DEFAULT_FEISHU_BITABLE_CONFIG.appToken;
  const cfg: ResolvedBitableConfig = {
    scheduleAppToken: input.config?.scheduleAppToken ?? baseApp,
    scheduleTableId: input.config?.scheduleTableId ?? DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableId,
    scheduleTableName: input.config?.scheduleTableName ?? DEFAULT_FEISHU_BITABLE_CONFIG.scheduleTableName,
    performanceAppToken: input.config?.performanceAppToken ?? baseApp,
    performanceTableId: input.config?.performanceTableId ?? DEFAULT_FEISHU_BITABLE_CONFIG.performanceTableId,
    performanceTableName: input.config?.performanceTableName ?? DEFAULT_FEISHU_BITABLE_CONFIG.performanceTableName,
    performanceEnabled: input.config?.performanceEnabled ?? true,
    transcriptFieldName: input.config?.transcriptFieldName ?? DEFAULT_FEISHU_BITABLE_CONFIG.transcriptFieldName,
  };
  const accounts = input.accounts ?? [];
  const teacher = input.teacher.trim();
  const clipUid = stableClipUid(input.clip.id);
  const cleanText = readingOrder(input.clip).map(part => part.text).join('').trim();
  const isActiveConfirmedFinal =
    input.clip.confirmedFinal?.status === 'confirmed' && finalVersionMatches(input.clip);

  let scheduleSynced = false;
  let transcriptBackfilled = 0;
  let scheduleRecordId: string | undefined;
  let scheduledDateLabel: string | undefined;
  let scheduledUsedFallback = false;
  let alignedTeacherNote: string | undefined;
  let perfPrecreated = false;
  const createdFieldsNotes: string[] = [];
  const mismatchedFieldsNotes: string[] = [];
  const errors: string[] = [];

  // 1) 写入排期表（标准列缺啥自动按规范建啥；绝不新建杂列；已有行原地更新）
  try {
    const rawScheduleFields = await client.listBitableFields(cfg.scheduleAppToken, cfg.scheduleTableId);
    const scheduleSpecs = SCHEDULE_STANDARD_FIELDS.map(spec =>
      spec.name === '文字稿' ? { ...spec, name: cfg.transcriptFieldName } : spec,
    );
    const ensured = await ensureStandardFields(
      client,
      cfg.scheduleAppToken,
      cfg.scheduleTableId,
      rawScheduleFields,
      scheduleSpecs,
    );
    const scheduleFields = ensured.fields;
    if (ensured.created.length) createdFieldsNotes.push(`自动补齐排期列：${ensured.created.join('、')}`);
    if (ensured.mismatched.length) mismatchedFieldsNotes.push(`排期表列类型不匹配已跳过：${ensured.mismatched.join('、')}`);

    const existing = await client.listBitableRecords(cfg.scheduleAppToken, cfg.scheduleTableId);
    const existingTeacherNames = existing.map(row => readPlainText(row.fields['出镜老师'])).filter(Boolean);
    const resolvedTeacherResult = await ensureTeacherOption(
      client,
      cfg.scheduleAppToken,
      cfg.scheduleTableId,
      scheduleFields,
      teacher,
      accounts,
      existingTeacherNames,
    );
    const resolvedTeacher = resolvedTeacherResult.name;
    if (resolvedTeacherResult.autoAlignedFrom) {
      alignedTeacherNote = `已自动对齐至「${resolvedTeacher}」`;
    }
    await ensureSingleSelectValue(client, cfg.scheduleAppToken, cfg.scheduleTableId, scheduleFields, '内容类型', '切片');
    await ensureSingleSelectValue(client, cfg.scheduleAppToken, cfg.scheduleTableId, scheduleFields, '排期占用状态', '待安排');

    const currentTeacherKey = canonicalTeacherKey(resolvedTeacher, accounts);
    const currentTitleKey = normalizeMatchKey(input.clip.title);
    const isPlaceholderRow = (row: { fields: Record<string, unknown> }): boolean => {
      const uid = readPlainText(row.fields['clip_uid']);
      if (uid) return false;
      const rowTitle = readPlainText(row.fields['视频标题']);
      const rowStatus = readPlainText(row.fields['排期占用状态']);
      return rowStatus === '已占坑' || /^【占坑】|^切片[一二三四五六七八九十\d]+$/.test(rowTitle);
    };
    const placeholderMatch = existing
      .filter(row =>
        currentTeacherKey
        && canonicalTeacherKey(readPlainText(row.fields['出镜老师']), accounts) === currentTeacherKey
        && isPlaceholderRow(row),
      )
      .sort((a, b) => (readTimestampMs(a.fields['计划发布时间']) ?? Number.MAX_SAFE_INTEGER)
        - (readTimestampMs(b.fields['计划发布时间']) ?? Number.MAX_SAFE_INTEGER))[0];
    const matched = existing.find(row => readPlainText(row.fields['clip_uid']) === clipUid)
      ?? existing.find(row =>
        currentTeacherKey
        && currentTitleKey
        && canonicalTeacherKey(readPlainText(row.fields['出镜老师']), accounts) === currentTeacherKey
        && normalizeMatchKey(readPlainText(row.fields['视频标题'])) === currentTitleKey,
      )
      ?? placeholderMatch;
    const matchedHasDate = Boolean(matched && readTimestampMs(matched.fields['计划发布时间']) !== undefined);
    const nextSlot = !matchedHasDate
      ? computeNextPublishSlot(existing, resolvedTeacher, accounts, Date.now(), { fallbackDaily: true })
      : undefined;
    if (nextSlot) {
      scheduledDateLabel = nextSlot.formattedDate;
      scheduledUsedFallback = Boolean(nextSlot.usedFallback);
    }
    const rawCommonFields: Record<string, unknown> = {
      出镜老师: resolvedTeacher,
      内容类型: '切片',
      视频标题: input.clip.title,
      clip_uid: clipUid,
      ...(cleanText ? { [cfg.transcriptFieldName]: cleanText } : {}),
      ...(input.docUrl ? { 文档链接: input.docUrl } : {}),
      ...(input.clip.primaryRole ? { primary_role: textClipRoleLabels[input.clip.primaryRole] } : {}),
      ...(input.clip.ruleVersion ? { rule_version: input.clip.ruleVersion } : {}),
      ...(nextSlot
        ? {
            计划发布时间: nextSlot.publishMs,
            ...(nextSlot.cadence && !(matched && readPlainText(matched.fields['更新节奏']))
              ? { 更新节奏: nextSlot.cadence }
              : {}),
          }
        : {}),
      ...(isActiveConfirmedFinal && input.clip.confirmedFinal
        ? {
            ...(input.docUrl ? { 定稿链接: input.docUrl } : {}),
            final_revision: `v${input.clip.confirmedFinal.revision}`,
            ...(input.clip.confirmedFinal.note?.trim()
              ? { edit_delta_note: input.clip.confirmedFinal.note.trim() }
              : {}),
          }
        : {}),
    };
    const mismatchedSet = new Set(ensured.mismatched);

    if (matched) {
      const filledFromPlaceholder = Boolean(placeholderMatch && matched.record_id === placeholderMatch.record_id);
      const safeUpdate = buildSafeWritePayload(
        filledFromPlaceholder ? { ...rawCommonFields, 排期占用状态: '待安排' } : rawCommonFields,
        scheduleFields,
        mismatchedSet,
      );
      await client.updateBitableRecord(cfg.scheduleAppToken, cfg.scheduleTableId, matched.record_id, safeUpdate);
      scheduleRecordId = matched.record_id;
    } else {
      const safeCreate = buildSafeWritePayload(
        { ...rawCommonFields, 排期占用状态: '待安排' },
        scheduleFields,
        mismatchedSet,
      );
      const created = await client.createBitableRecord(cfg.scheduleAppToken, cfg.scheduleTableId, safeCreate);
      scheduleRecordId = created.record_id;
    }
    scheduleSynced = true;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    errors.push(`排期表同步失败：${msg}`);
  }

  // 2) 同步表现明细表（只维护 3 个标准列，缺列自动建，已有匹配行原地刷新文字稿）
  if (cfg.performanceEnabled) {
    try {
      const currentTeacherKey = canonicalTeacherKey(teacher, accounts);
      const currentTitleKey = normalizeMatchKey(input.clip.title);

      if (currentTeacherKey && currentTitleKey && cleanText) {
        const rawPerfFields = await client.listBitableFields(cfg.performanceAppToken, cfg.performanceTableId);
        const perfSpecs = PERFORMANCE_STANDARD_FIELDS.map(spec =>
          spec.name === '文字稿' ? { ...spec, name: cfg.transcriptFieldName } : spec,
        );
        const ensuredPerf = await ensureStandardFields(
          client,
          cfg.performanceAppToken,
          cfg.performanceTableId,
          rawPerfFields,
          perfSpecs,
        );
        const perfFields = ensuredPerf.fields;
        if (ensuredPerf.created.length) createdFieldsNotes.push(`自动补齐表现列：${ensuredPerf.created.join('、')}`);
        if (ensuredPerf.mismatched.length) mismatchedFieldsNotes.push(`表现表列类型不匹配已跳过：${ensuredPerf.mismatched.join('、')}`);

        const perfRecords = await client.listBitableRecords(cfg.performanceAppToken, cfg.performanceTableId);
        const perfTeacherNames = perfRecords.map(row => readPlainText(row.fields['出镜老师'])).filter(Boolean);
        const resolvedPerfTeacherResult = await ensureTeacherOption(
          client,
          cfg.performanceAppToken,
          cfg.performanceTableId,
          perfFields,
          teacher,
          accounts,
          perfTeacherNames,
        );
        const resolvedPerfTeacher = resolvedPerfTeacherResult.name;
        const perfTeacherKey = canonicalTeacherKey(resolvedPerfTeacher, accounts);
        const byClipUid: Array<{ recordId: string; existingTranscript: string; hasClipUid: boolean }> = [];
        const byTeacherTitle: Array<{ recordId: string; existingTranscript: string; hasClipUid: boolean }> = [];
        for (const row of perfRecords) {
          const rowClipUid = readPlainText(row.fields['clip_uid']);
          const item = {
            recordId: row.record_id,
            existingTranscript: readPlainText(row.fields[cfg.transcriptFieldName]),
            hasClipUid: rowClipUid === clipUid,
          };
          if (rowClipUid && rowClipUid === clipUid) {
            byClipUid.push(item);
            continue;
          }
          const rowTeacher = canonicalTeacherKey(readPlainText(row.fields['出镜老师']), accounts);
          const rowTitle = normalizeMatchKey(readPlainText(row.fields['视频标题']));
          if (!rowTeacher || !rowTitle) continue;
          if ((rowTeacher === perfTeacherKey || rowTeacher === currentTeacherKey) && rowTitle === currentTitleKey) {
            byTeacherTitle.push(item);
          }
        }
        const matchedRows = byClipUid.length > 0 ? byClipUid : byTeacherTitle;

        const perfMismatchSet = new Set(ensuredPerf.mismatched);
        if (matchedRows.length > 0) {
          for (const item of matchedRows) {
            const needTranscript = !item.existingTranscript || item.existingTranscript !== cleanText;
            const needClipUid = !item.hasClipUid;
            if (needTranscript || needClipUid) {
              const safePerfUpdate = buildSafeWritePayload(
                {
                  ...(needTranscript ? { [cfg.transcriptFieldName]: cleanText } : {}),
                  ...(needClipUid ? { clip_uid: clipUid } : {}),
                },
                perfFields,
                perfMismatchSet,
              );
              if (Object.keys(safePerfUpdate).length) {
                await client.updateBitableRecord(cfg.performanceAppToken, cfg.performanceTableId, item.recordId, safePerfUpdate);
                if (needTranscript) transcriptBackfilled += 1;
              }
            }
          }
        } else {
          const safePerfCreate = buildSafeWritePayload(
            {
              出镜老师: resolvedPerfTeacher,
              视频标题: input.clip.title,
              clip_uid: clipUid,
              [cfg.transcriptFieldName]: cleanText,
            },
            perfFields,
            perfMismatchSet,
          );
          if (Object.keys(safePerfCreate).length) {
            await client.createBitableRecord(cfg.performanceAppToken, cfg.performanceTableId, safePerfCreate);
            perfPrecreated = true;
            transcriptBackfilled = 1;
          }
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      errors.push(`表现明细同步跳过：${msg}`);
    }
  }

  if (scheduleSynced) {
    const dateNote = scheduledDateLabel
      ? ` · 计划发布 ${scheduledDateLabel}${scheduledUsedFallback ? '（默认顺延）' : ''}`
      : '';
    const perfNote = !cfg.performanceEnabled
      ? ''
      : perfPrecreated
        ? `，并在「${cfg.performanceTableName}」预建行写入文字稿`
        : transcriptBackfilled > 0
          ? `，并更新了「${cfg.performanceTableName}」${transcriptBackfilled} 条文字稿`
          : '';
    const extraNotes = [...(alignedTeacherNote ? [alignedTeacherNote] : []), ...createdFieldsNotes, ...mismatchedFieldsNotes];
    const extraSuffix = extraNotes.length ? `（${extraNotes.join('；')}）` : '';
    return {
      scheduleSynced: true,
      transcriptBackfilled,
      scheduleRecordId,
      message: `已写入「${cfg.scheduleTableName}」（待安排 · 剪辑进度留空${dateNote} · 含文字稿）${perfNote}${extraSuffix}`,
    };
  }

  const needsScopeHint = errors.some(err => /99991679|bitable|scope|权限/i.test(err));
  const detail = errors.join('；');
  return {
    scheduleSynced: false,
    transcriptBackfilled,
    scheduleRecordId,
    message: needsScopeHint
      ? '飞书标注稿已正常导出；排期与表现明细暂未写入（当前飞书应用尚未开通多维表格权限 bitable:app，开通并发布后点「授权飞书文档」再点重试即可）。'
      : `飞书标注稿已正常导出；${detail}`,
  };
}
