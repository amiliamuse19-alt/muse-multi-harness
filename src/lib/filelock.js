'use strict';

const fs = require('node:fs');

/**
 * Cross-process lockfile so the desktop app and the CLI companion cannot
 * interleave their read-merge-write of the shared state JSON. The lock is
 * `<target>.lock`, created with O_EXCL; a lock older than `staleMs` is
 * assumed abandoned (crashed holder) and stolen.
 */
const STALE_MS = 15_000;
const TIMEOUT_MS = 5_000;

function tryAcquire(lockPath) {
  try {
    const fd = fs.openSync(lockPath, 'wx');
    fs.writeSync(fd, `${process.pid}\n`);
    fs.closeSync(fd);
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    try {
      const stat = fs.statSync(lockPath);
      if (Date.now() - stat.mtimeMs > STALE_MS) {
        fs.unlinkSync(lockPath);
        return tryAcquire(lockPath);
      }
    } catch { /* lock vanished; caller retries */ }
    return false;
  }
}

function release(lockPath) {
  try { fs.unlinkSync(lockPath); } catch { /* already gone */ }
}

async function withFileLock(target, fn) {
  const lockPath = `${target}.lock`;
  const deadline = Date.now() + TIMEOUT_MS;
  while (!tryAcquire(lockPath)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for lock ${lockPath} (another harness process?).`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  try {
    return await fn();
  } finally {
    release(lockPath);
  }
}

function withFileLockSync(target, fn) {
  const lockPath = `${target}.lock`;
  const deadline = Date.now() + TIMEOUT_MS;
  while (!tryAcquire(lockPath)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for lock ${lockPath} (another harness process?).`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  try {
    return fn();
  } finally {
    release(lockPath);
  }
}

module.exports = { withFileLock, withFileLockSync };
