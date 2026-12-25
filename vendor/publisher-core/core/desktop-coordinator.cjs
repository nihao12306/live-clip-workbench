'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');

const RELEASE_MESSAGE = '已为外部无头发布让出专属浏览器，登录态保留；发布完成后可重新打开';

function timingSafeBearerMatch(authHeader, expectedToken) {
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return false;
  const provided = authHeader.slice('Bearer '.length).trim();
  if (!provided || provided.length !== expectedToken.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expectedToken, 'utf8'));
}

function readJsonBody(req, limitBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(new Error('JSON 格式无效', { cause: error }));
      }
    });
    req.on('error', reject);
  });
}

async function waitForSingletonLockRelease(profilesRoot, envId, timeoutMs = 4000) {
  if (!profilesRoot || !envId) return true;
  const lockPath = path.join(profilesRoot, envId, 'SingletonLock');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!fs.existsSync(lockPath)) return true;
    await new Promise(r => setTimeout(r, 80));
  }
  return !fs.existsSync(lockPath);
}

function createDesktopCoordinator({
  userDataDir,
  profilesRoot,
  version = '0.0.0',
  store,
  browsers,
  managedPublisher,
  preparationTests,
  notify = () => {},
}) {
  if (!userDataDir) throw new Error('userDataDir 不能为空');
  const controlFile = path.join(userDataDir, 'desktop-control.json');
  const token = crypto.randomBytes(32).toString('hex');
  let server = null;
  let port = 0;

  function listOpenEnvIds() {
    if (!browsers?.sessions) return [];
    const envIds = new Set();
    for (const session of browsers.sessions.values()) {
      if (session?.envId && session.driver?.isOpen?.()) {
        envIds.add(session.envId);
      }
    }
    return [...envIds];
  }

  function isEnvBusyInDesktop(envId) {
    if (!envId) return false;
    if (preparationTests?.sessions) {
      for (const s of preparationTests.sessions.values()) {
        if (s?.envId === envId && ['running', 'stopping', 'preparing', 'ready_to_submit'].includes(s.state)) {
          return true;
        }
      }
    }
    if (managedPublisher?.snapshot && store) {
      const snap = managedPublisher.snapshot();
      const accounts = store.load()?.accounts || [];
      const activeAccountIds = new Set(
        Object.entries(snap)
          .filter(([, s]) => ['queued', 'preparing', 'ready_to_submit', 'awaiting_confirmation', 'approved', 'submitting', 'verifying_result'].includes(s?.state))
          .map(([accountId]) => accountId)
      );
      if (activeAccountIds.size > 0) {
        for (const acc of accounts) {
          if (acc.envId === envId && activeAccountIds.has(acc.id)) return true;
        }
      }
    }
    return false;
  }

  async function releaseEnv(envId) {
    if (!envId) return { ok: true, released: false, closedAccounts: [] };
    const closedAccounts = [];
    if (browsers?.sessions) {
      for (const [accountId, session] of browsers.sessions.entries()) {
        if (session?.envId !== envId) continue;
        try { browsers.stopWatch?.(session); } catch {}
        try {
          await browsers.close(accountId);
          closedAccounts.push(accountId);
        } catch {}
        if (browsers.set && session) {
          try {
            session.message = RELEASE_MESSAGE;
          } catch {}
        }
      }
    }
    await waitForSingletonLockRelease(profilesRoot, envId, 4000);
    if (closedAccounts.length > 0) {
      try { notify({ type: 'data' }); } catch {}
    }
    return { ok: true, released: true, closedAccounts, message: RELEASE_MESSAGE };
  }

  function writeControlFile() {
    fs.mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
    const payload = JSON.stringify({
      pid: process.pid,
      port,
      token,
      startedAt: new Date().toISOString(),
      version,
    });
    fs.writeFileSync(controlFile, payload, { mode: 0o600 });
  }

  function removeControlFile() {
    try {
      if (fs.existsSync(controlFile)) {
        const current = JSON.parse(fs.readFileSync(controlFile, 'utf8'));
        if (current?.pid === process.pid) {
          fs.unlinkSync(controlFile);
        }
      }
    } catch {
      try { fs.unlinkSync(controlFile); } catch {}
    }
  }

  function sendJson(res, status, body) {
    const data = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(data),
    });
    res.end(data);
  }

  async function start() {
    if (server) return { port, controlFile };
    server = http.createServer(async (req, res) => {
      if (!timingSafeBearerMatch(req.headers.authorization, token)) {
        sendJson(res, 401, { ok: false, error: '未授权' });
        return;
      }
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'GET' && reqUrl.pathname === '/v1/health') {
        sendJson(res, 200, { ok: true, pid: process.pid, openEnvs: listOpenEnvIds(), version });
        return;
      }
      if (req.method === 'POST' && reqUrl.pathname === '/v1/release-env') {
        try {
          const body = await readJsonBody(req);
          const envId = String(body?.envId || '').trim();
          if (!envId) {
            sendJson(res, 400, { ok: false, error: '缺少 envId' });
            return;
          }
          if (isEnvBusyInDesktop(envId)) {
            sendJson(res, 409, { ok: false, error: '桌面端正在该账号上执行活跃任务，拒绝释放' });
            return;
          }
          const result = await releaseEnv(envId);
          sendJson(res, 200, result);
        } catch (error) {
          sendJson(res, 400, { ok: false, error: error.message || '请求处理失败' });
        }
        return;
      }
      if (req.method === 'POST' && reqUrl.pathname === '/v1/notify-sync') {
        try {
          store?.load?.();
          notify({ type: 'data' });
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 500, { ok: false, error: error.message || '同步失败' });
        }
        return;
      }
      sendJson(res, 404, { ok: false, error: '未找到接口' });
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    writeControlFile();
    return { port, controlFile };
  }

  async function stop() {
    removeControlFile();
    if (!server) return;
    const current = server;
    server = null;
    await new Promise(resolve => current.close(() => resolve()));
  }

  return { start, stop, controlFile, getPort: () => port, releaseEnv, isEnvBusyInDesktop };
}

module.exports = { createDesktopCoordinator, RELEASE_MESSAGE };
