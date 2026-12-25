'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const LOCK_TIMEOUT_MS = 5000;
const LOCK_RETRY_MS = 15;
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === 'EPERM';
  }
}

function sameFingerprint(a, b) {
  return Boolean(a && b && a.mtimeMs === b.mtimeMs && a.size === b.size && a.ino === b.ino);
}

function statFingerprint(filePath) {
  const stat = fs.statSync(filePath);
  return { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino };
}

function clone(value) {
  return structuredClone(value);
}

function assertRoot(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError('数据根节点必须是对象');
  }
}

class JsonStore {
  constructor(filePath, initialObject) {
    if (typeof filePath !== 'string' || !filePath) throw new TypeError('filePath必须是非空字符串');
    assertRoot(initialObject);
    this.filePath = path.resolve(filePath);
    this.initialObject = clone(initialObject);
    this.state = undefined;
    this.fingerprint = undefined;
  }

  #readFromDiskOrInit() {
    try {
      const contents = fs.readFileSync(this.filePath, 'utf8');
      let parsed;
      try {
        parsed = JSON.parse(contents);
        assertRoot(parsed);
      } catch (error) {
        throw new Error('数据文件损坏', { cause: error });
      }
      this.state = parsed;
      this.fingerprint = statFingerprint(this.filePath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const initial = clone(this.initialObject);
      this.#writeAtomically(initial);
      this.state = initial;
      this.fingerprint = statFingerprint(this.filePath);
    }
  }

  #syncFromDiskIfChanged() {
    if (this.state === undefined) {
      this.#readFromDiskOrInit();
      return;
    }
    try {
      const stat = fs.statSync(this.filePath);
      if (!stat.isFile()) return;
      const current = { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino };
      if (!sameFingerprint(this.fingerprint, current)) {
        this.#readFromDiskOrInit();
      }
    } catch (error) {
      if (error.code === 'ENOENT') {
        this.#readFromDiskOrInit();
        return;
      }
      throw error;
    }
  }

  #acquireLock() {
    const lockPath = `${this.filePath}.lock`;
    const directory = path.dirname(lockPath);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    while (true) {
      try {
        const fd = fs.openSync(lockPath, 'wx', 0o600);
        try {
          fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: Date.now() }), 'utf8');
        } finally {
          fs.closeSync(fd);
        }
        return () => {
          try { fs.unlinkSync(lockPath); } catch {}
        };
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        let stale = false;
        try {
          const raw = fs.readFileSync(lockPath, 'utf8');
          const info = JSON.parse(raw);
          if (!isPidAlive(info?.pid)) stale = true;
        } catch (readError) {
          if (readError.code === 'ENOENT') continue;
          stale = true;
        }
        if (stale) {
          try { fs.unlinkSync(lockPath); } catch {}
          continue;
        }
        if (Date.now() >= deadline) {
          throw new Error(`获取数据文件锁超时: ${lockPath}`);
        }
        sleepSync(LOCK_RETRY_MS);
      }
    }
  }

  load() {
    this.#syncFromDiskIfChanged();
    return clone(this.state);
  }

  update(mutator) {
    if (typeof mutator !== 'function') throw new TypeError('mutator必须是函数');
    const release = this.#acquireLock();
    try {
      this.#syncFromDiskIfChanged();
      const next = clone(this.state);
      const result = mutator(next);
      if (result && typeof result.then === 'function') throw new TypeError('mutator必须同步完成');
      assertRoot(next);
      this.#writeAtomically(next);
      this.state = next;
      this.fingerprint = statFingerprint(this.filePath);
      return clone(this.state);
    } finally {
      release();
    }
  }

  #writeAtomically(value) {
    const directory = path.dirname(this.filePath);
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new TypeError('数据无法序列化');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporaryPath = path.join(directory, `.${path.basename(this.filePath)}.${randomUUID()}.tmp`);
    let handle;
    try {
      handle = fs.openSync(temporaryPath, 'wx', 0o600);
      fs.writeFileSync(handle, serialized, 'utf8');
      fs.fsyncSync(handle);
      fs.closeSync(handle);
      handle = undefined;
      fs.renameSync(temporaryPath, this.filePath);
    } catch (error) {
      if (handle !== undefined) { try { fs.closeSync(handle); } catch {} }
      try { fs.unlinkSync(temporaryPath); } catch {}
      throw error;
    }
  }
}

module.exports = { JsonStore };
