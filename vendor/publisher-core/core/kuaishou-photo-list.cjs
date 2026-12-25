'use strict';

const { parseAt } = require('./publish-schedule.cjs');

const PHOTO_LIST_ORIGIN = 'https://cp.kuaishou.com';
const PHOTO_LIST_PATH_RE = /^\/rest\/cp\/works\/v2\/video\/pc\/photo\/list$/;
const PHOTO_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

function normalizeText(value) {
  return String(value || '').replace(/[\u200b\u00a0]/g, ' ').replace(/\s+/g, ' ').trim();
}

function formatBeijingMinute(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const bj = new Date(ms + 8 * 3600_000);
  const pad = n => String(n).padStart(2, '0');
  return `${bj.getUTCFullYear()}年${pad(bj.getUTCMonth() + 1)}月${pad(bj.getUTCDate())}日 ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`;
}

function formatDuration(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return '';
  const seconds = num > 1000 ? Math.round(num / 1000) : Math.round(num);
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function parseTimeMs(raw) {
  const num = Number(raw);
  if (Number.isFinite(num) && num > 0) return num > 1e12 ? num : num * 1000;
  if (typeof raw === 'string') {
    const m = raw.trim().match(/^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?\s+(\d{2}):(\d{2})(?::(\d{2}))?$/);
    if (m) {
      const ms = Date.parse(`${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}T${m[4]}:${m[5]}:${m[6] || '00'}+08:00`);
      if (Number.isFinite(ms)) return ms;
    }
  }
  return NaN;
}

function extractWorkId(item) {
  for (const cand of [item?.photoId, item?.workId, item?.id, item?.photo_id]) {
    if (typeof cand === 'string' && PHOTO_ID_RE.test(cand.trim())) return cand.trim();
    if (typeof cand === 'number' && Number.isSafeInteger(cand) && cand > 0 && PHOTO_ID_RE.test(String(cand))) return String(cand);
  }
  return '';
}

function extractVisibility(item) {
  const raw = item?.publishRange ?? item?.privacy ?? item?.visibleType ?? item?.permission ?? item?.viewPermission;
  const text = normalizeText(item?.privacyDesc || item?.visibleDesc || '');
  if (raw === 2 || /仅自己可见|私密/.test(text)) return 'self';
  if (raw === 4 || /好友可见/.test(text)) return 'friends';
  if (raw === 1 || /所有人可见|公开/.test(text)) return 'public';
  return 'unverified';
}

function extractPlatformStatus(item) {
  const schedMs = parseTimeMs(item?.publishTime ?? item?.scheduleTime ?? item?.timerPublishTime ?? item?.scheduledPublishTime);
  const statusText = normalizeText(item?.statusDesc || item?.auditStatusDesc || item?.stateDesc || '');
  if (item?.isScheduled === true || item?.publishType === 2 || /定时发布|待发布/.test(statusText) || (Number.isFinite(schedMs) && schedMs > Date.now() + 30_000)) {
    return 'scheduled';
  }
  if (/未通过|驳回|违规|拒绝/.test(statusText)) return 'rejected';
  if (/审核中|转码中|处理中/.test(statusText)) return 'under_review';
  if (/已发布|发布成功|正常/.test(statusText) || item?.status === 1) return 'published';
  return 'unknown';
}

function parseKuaishouPhotoListResponse(payload) {
  if (!payload || typeof payload !== 'object') return { items: [], schema: null };
  if (payload.result !== 1) return { items: [], schema: null };
  const rawList = Array.isArray(payload.data?.list) ? payload.data.list : null;
  if (!rawList) return { items: [], schema: null };

  const items = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const workId = extractWorkId(raw);
    const caption = normalizeText(raw.caption || raw.title || raw.desc || '');
    const createTimeMs = parseTimeMs(raw.createTime ?? raw.uploadTime ?? raw.timestamp);
    const scheduledTimeMs = parseTimeMs(raw.scheduleTime ?? raw.timerPublishTime ?? raw.scheduledPublishTime ?? (raw.publishType === 2 ? raw.publishTime : undefined));
    const displayMs = Number.isFinite(scheduledTimeMs) ? scheduledTimeMs : createTimeMs;
    items.push({
      workId,
      caption,
      createTimeMs,
      scheduledTimeMs,
      publishedAt: formatBeijingMinute(displayMs),
      duration: formatDuration(raw.duration ?? raw.videoDuration),
      visibility: extractVisibility(raw),
      platformStatus: extractPlatformStatus(raw),
    });
  }

  const first = rawList[0] && typeof rawList[0] === 'object' ? rawList[0] : null;
  const schema = {
    result: payload.result,
    count: rawList.length,
    total: Number.isFinite(Number(payload.data?.total)) ? Number(payload.data.total) : null,
    itemKeys: first ? Object.keys(first).filter(k => /^[A-Za-z0-9_]{1,40}$/.test(k)).slice(0, 40) : [],
  };
  return { items, schema };
}

function matchesKuaishouCaption(item, job) {
  const title = normalizeText(job.copy?.title || '');
  const desc = normalizeText(job.copy?.description || '');
  if (!item.caption) return false;
  if (title && item.caption.includes(title)) return true;
  if (!title && desc && item.caption.includes(desc)) return true;
  return false;
}

function matchKuaishouPhotoItem(items, job = {}) {
  if (!Array.isArray(items) || !items.length) return { status: 'none', item: null, count: 0 };
  const expectedId = typeof job.expectedWorkId === 'string' && PHOTO_ID_RE.test(job.expectedWorkId.trim())
    ? job.expectedWorkId.trim()
    : '';
  const startedMs = job.runCreatedAt ? Date.parse(job.runCreatedAt) : NaN;
  const minTimeMs = Number.isFinite(startedMs) ? Math.floor(startedMs / 60_000) * 60_000 : NaN;

  if (expectedId) {
    const byId = items.filter(it => it.workId === expectedId);
    if (byId.length === 1) {
      const it = byId[0];
      if ((!normalizeText(job.copy?.title) && !normalizeText(job.copy?.description)) || matchesKuaishouCaption(it, job)) {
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
    if (!matchesKuaishouCaption(it, job)) return false;
    if (isScheduledJob) {
      if (it.platformStatus !== 'scheduled') return false;
      if (Number.isFinite(expectedSchedMin)) {
        if (!Number.isFinite(it.scheduledTimeMs) || Math.floor(it.scheduledTimeMs / 60_000) !== expectedSchedMin) return false;
      }
      return true;
    }
    if (!expectedId && Number.isFinite(minTimeMs)) {
      if (!Number.isFinite(it.createTimeMs) || it.createTimeMs < minTimeMs) return false;
    }
    return true;
  });

  const unique = [...new Map(matched.map(it => [it.workId, it])).values()];
  if (unique.length === 0) return { status: 'none', item: null, count: 0 };
  if (unique.length > 1) return { status: 'ambiguous', item: null, count: unique.length };
  if (expectedId && unique[0].workId !== expectedId) return { status: 'conflict', item: unique[0], count: 1 };
  return { status: 'matched', item: unique[0], count: 1 };
}

function observeKuaishouPhotoList(page) {
  const byWorkId = new Map();
  let latest = { items: [], schema: null, capturedAt: 0, responseCount: 0 };
  const pending = new Set();

  const onResponse = response => {
    try {
      const u = new URL(response.url());
      if (u.origin !== PHOTO_LIST_ORIGIN || !PHOTO_LIST_PATH_RE.test(u.pathname)) return;
      if (response.status() !== 200) return;
      const ct = (response.headers()['content-type'] || '').toLowerCase();
      if (ct && !ct.includes('json')) return;
      const task = response.json()
        .then(payload => {
          const parsed = parseKuaishouPhotoListResponse(payload);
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
  PHOTO_LIST_ORIGIN,
  PHOTO_LIST_PATH_RE,
  parseKuaishouPhotoListResponse,
  matchKuaishouPhotoItem,
  observeKuaishouPhotoList,
};
