'use strict';

const { parseAt } = require('./publish-schedule.cjs');

const ARCHIVE_LIST_ORIGIN = 'https://member.bilibili.com';
const ARCHIVE_LIST_PATH_RE = /^\/x\/web\/archives$/;
const BVID_RE = /^BV[A-Za-z0-9]{10}$/;

function normalizeText(value) {
  return String(value || '').replace(/[\u200b\u00a0]/g, ' ').replace(/\s+/g, ' ').trim();
}

function formatBeijingMinute(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const bj = new Date(ms + 8 * 3600_000);
  const pad = n => String(n).padStart(2, '0');
  return `${bj.getUTCFullYear()}年${pad(bj.getUTCMonth() + 1)}月${pad(bj.getUTCDate())}日 ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`;
}

function formatDurationSeconds(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return '';
  const seconds = Math.round(num);
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function unixToMs(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return NaN;
  return num > 1e12 ? num : num * 1000;
}

function extractVisibility(archive) {
  if (archive?.is_only_self === 1) return 'self';
  if (archive?.is_only_self === 0) return 'public';
  return 'unverified';
}

function extractPlatformStatus(archive) {
  const dtimeMs = unixToMs(archive?.dtime);
  if (Number.isFinite(dtimeMs) && dtimeMs > 0) return 'scheduled';
  if (Number(archive?.state_descv3?.delay_tag) > 0) return 'scheduled';
  const stateDesc = normalizeText(archive?.state_desc || '');
  const state = Number(archive?.state);
  if (archive?.reject_reason || /退回|未通过|锁定|拒绝/.test(stateDesc)) return 'rejected';
  if (state === 0 || /开放浏览|已通过/.test(stateDesc)) return 'published';
  if ([-30, -20, -10, -1, -6].includes(state) || /审核|转码|处理中|提交/.test(stateDesc)) return 'under_review';
  return 'unknown';
}

function parseBilibiliArchiveListResponse(payload) {
  if (!payload || typeof payload !== 'object') return { items: [], schema: null };
  if (payload.code !== 0) return { items: [], schema: null };
  const rawList = Array.isArray(payload.data?.arc_audits) ? payload.data.arc_audits : null;
  if (!rawList) return { items: [], schema: null };

  const items = [];
  for (const entry of rawList) {
    const archive = entry?.Archive || entry;
    if (!archive || typeof archive !== 'object') continue;
    const rawBvid = typeof archive.bvid === 'string' ? archive.bvid.trim() : '';
    const workId = BVID_RE.test(rawBvid) ? rawBvid : '';
    const title = normalizeText(archive.title || '');
    const createTimeMs = unixToMs(archive.ctime);
    const publishTimeMs = unixToMs(archive.ptime);
    const scheduledTimeMs = unixToMs(archive.dtime);
    const displayMs = Number.isFinite(scheduledTimeMs) ? scheduledTimeMs : (Number.isFinite(publishTimeMs) ? publishTimeMs : createTimeMs);
    items.push({
      workId,
      title,
      createTimeMs,
      publishTimeMs,
      scheduledTimeMs,
      publishedAt: formatBeijingMinute(displayMs),
      duration: formatDurationSeconds(archive.duration),
      visibility: extractVisibility(archive),
      platformStatus: extractPlatformStatus(archive),
    });
  }

  const firstArchive = rawList[0]?.Archive || rawList[0] || null;
  const schema = {
    code: payload.code,
    count: rawList.length,
    total: Number.isFinite(Number(payload.data?.page?.count)) ? Number(payload.data.page.count) : null,
    itemKeys: firstArchive && typeof firstArchive === 'object'
      ? Object.keys(firstArchive).filter(k => /^[A-Za-z0-9_]{1,40}$/.test(k)).slice(0, 40)
      : [],
  };
  return { items, schema };
}

function matchesBilibiliTitle(item, job) {
  const expectedTitle = normalizeText(job.copy?.title || '');
  if (!expectedTitle) return false;
  return item.title === expectedTitle;
}

function matchBilibiliArchiveItem(items, job = {}) {
  if (!Array.isArray(items) || !items.length) return { status: 'none', item: null, count: 0 };
  const expectedId = typeof job.expectedWorkId === 'string' && BVID_RE.test(job.expectedWorkId.trim())
    ? job.expectedWorkId.trim()
    : '';
  const startedMs = job.runCreatedAt ? Date.parse(job.runCreatedAt) : NaN;
  const minTimeMs = Number.isFinite(startedMs) ? Math.floor(startedMs / 60_000) * 60_000 : NaN;

  if (expectedId) {
    const byId = items.filter(it => it.workId === expectedId);
    if (byId.length === 1) {
      const it = byId[0];
      if (!normalizeText(job.copy?.title) || matchesBilibiliTitle(it, job)) {
        return { status: 'matched', item: it, count: 1 };
      }
      return { status: 'conflict', item: it, count: 1 };
    }
  }

  const isScheduledJob = job.schedule?.mode === 'scheduled';
  const expectedSchedDate = isScheduledJob ? parseAt(job.schedule?.at) : null;
  const expectedSchedMin = expectedSchedDate ? Math.floor(expectedSchedDate.getTime() / 60_000) : NaN;

  const matched = items.filter(it => {
    if (!it.workId) return false;
    if (!matchesBilibiliTitle(it, job)) return false;
    if (isScheduledJob) {
      if (it.platformStatus !== 'scheduled') return false;
      if (Number.isFinite(expectedSchedMin)) {
        if (!Number.isFinite(it.scheduledTimeMs) || Math.floor(it.scheduledTimeMs / 60_000) !== expectedSchedMin) return false;
      }
      return true;
    }
    if (!expectedId && Number.isFinite(minTimeMs)) {
      const t = Number.isFinite(it.createTimeMs) ? it.createTimeMs : it.publishTimeMs;
      if (!Number.isFinite(t) || t < minTimeMs) return false;
    }
    return true;
  });

  const unique = [...new Map(matched.map(it => [it.workId, it])).values()];
  if (unique.length === 0) return { status: 'none', item: null, count: 0 };
  if (unique.length > 1) return { status: 'ambiguous', item: null, count: unique.length };
  if (expectedId && unique[0].workId !== expectedId) return { status: 'conflict', item: unique[0], count: 1 };
  return { status: 'matched', item: unique[0], count: 1 };
}

function observeBilibiliArchiveList(page) {
  const byWorkId = new Map();
  let latest = { items: [], schema: null, capturedAt: 0, responseCount: 0 };
  const pending = new Set();

  const onResponse = response => {
    try {
      const u = new URL(response.url());
      if (u.origin !== ARCHIVE_LIST_ORIGIN || !ARCHIVE_LIST_PATH_RE.test(u.pathname)) return;
      if (response.status() !== 200) return;
      const ct = (response.headers()['content-type'] || '').toLowerCase();
      if (ct && !ct.includes('json')) return;
      const task = response.json()
        .then(payload => {
          const parsed = parseBilibiliArchiveListResponse(payload);
          if (parsed.schema) {
            for (const item of parsed.items) {
              if (item.workId) byWorkId.set(item.workId, item);
            }
            const merged = [...byWorkId.values()];
            latest = {
              items: merged.length ? merged : parsed.items,
              schema: parsed.schema.count >= (latest.schema?.count || 0) ? parsed.schema : latest.schema,
              capturedAt: Date.now(),
              responseCount: latest.responseCount + 1,
            };
          }
        })
        .catch(() => {})
        .finally(() => pending.delete(task));
      pending.add(task);
    } catch {}
  };

  page.on('response', onResponse);
  return {
    async flush() {
      if (pending.size) await Promise.all([...pending]);
      return latest;
    },
    snapshot() {
      return latest;
    },
    detach() {
      try { page.off('response', onResponse); } catch {}
    },
  };
}

module.exports = {
  ARCHIVE_LIST_ORIGIN,
  ARCHIVE_LIST_PATH_RE,
  parseBilibiliArchiveListResponse,
  matchBilibiliArchiveItem,
  observeBilibiliArchiveList,
};
