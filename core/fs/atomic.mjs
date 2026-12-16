import { randomUUID } from 'node:crypto';
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseJson } from './json.mjs';

// Every write of Cairn state that another process may read or change at the same time (the CLI, the MCP
// server and the hub all write ~/.cairn/config.json, the brains registry and the notes of a brain) goes
// through this module:
//
// - writeFileAtomic: a temporary file in the same folder, then one rename over the target. A reader sees
//   the old bytes or the new ones, never half a file. On Windows a rename over a file that another process
//   has open (a reader, an antivirus, the search indexer) fails for a moment with EPERM, EACCES or EBUSY:
//   it is retried for up to RETRY_MS before the error is passed on.
// - withFileLock: a lock file next to the target for read-modify-write, so two writers never both read the
//   old value and the second silently drops the first one's change. The lock is a file created with `wx`
//   (exclusive), holding the owner's pid, host and a token. A lock whose owner process is gone (same host),
//   or older than staleMs, is stale and taken over. Re-entrant inside one process.
//
// Appends to JSONL ledgers are not here on purpose: one appendFileSync of one line under 4 KB is written by
// a single write() in append mode, which local file systems (NTFS included) do not interleave.

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RETRY_MS = 2000;
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const held = new Map();

export function sleepSync(ms) {
  Atomics.wait(sleeper, 0, 0, Math.max(1, ms));
}

/** Run `operation` again while it fails with a transient Windows sharing error, up to `retryMs`. */
export function retrySync(operation, { retryMs = RETRY_MS, codes = RETRY_CODES } = {}) {
  const deadline = Date.now() + retryMs;
  for (let wait = 5; ; wait = Math.min(wait * 2, 100)) {
    try {
      return operation();
    } catch (error) {
      if (!codes.has(error.code) || Date.now() >= deadline) throw error;
      sleepSync(wait);
    }
  }
}

/**
 * The permission bits a rewrite of `path` keeps: the file's own mode (never wider on POSIX), or `fallback`
 * for a new file (0600: a config or backup that may hold the user's tokens is private by default).
 */
export function keptMode(path, fallback = 0o600) {
  try { return statSync(path).mode & 0o777; } catch { return fallback; }
}

/** Write `data` to `path` with a temporary file in the same folder and one rename. Returns `path`. */
export function writeFileAtomic(path, data, { mode, encoding = 'utf8', retryMs = RETRY_MS } = {}) {
  const target = resolve(path);
  mkdirSync(dirname(target), { recursive: true });
  const temporary = join(dirname(target), `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    const fd = openSync(temporary, 'wx', mode ?? 0o666);
    try {
      const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data), encoding);
      let offset = 0;
      while (offset < buffer.length) offset += writeSync(fd, buffer, offset, buffer.length - offset);
    } finally {
      closeSync(fd);
    }
    retrySync(() => renameSync(temporary, target), { retryMs });
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return target;
}

function readOwner(lockPath) {
  try {
    return parseJson(readFileSync(lockPath, 'utf8'));
  } catch {
    return null;
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Why a lock is stale (its owner is gone or it is too old), or null while it is held. */
export function lockStaleReason(lockPath, { staleMs = 300_000, now = Date.now() } = {}) {
  const owner = readOwner(lockPath);
  if (owner && owner.host === hostname() && Number.isInteger(owner.pid) && owner.pid !== process.pid && !alive(owner.pid)) {
    return `owner process ${owner.pid} is gone`;
  }
  let age;
  try {
    age = now - statSync(lockPath).mtimeMs;
  } catch {
    return null;
  }
  if (!owner && age > 1000) return 'unreadable lock file';
  return age > staleMs ? `older than ${staleMs} ms` : null;
}

function takeOver(lockPath, judged) {
  // Move the stale lock aside, then check it is the one judged stale: of two processes that both saw it
  // stale, the second may have moved a fresh lock created in between, and puts it back.
  const aside = `${lockPath}.${randomUUID()}.stale`;
  try {
    renameSync(lockPath, aside);
  } catch {
    return;
  }
  if ((readOwner(aside)?.token ?? null) !== judged) {
    try {
      linkSync(aside, lockPath);
    } catch {
      // A third process holds the lock now; the moved one's owner never deletes a lock it did not create.
    }
  }
  rmSync(aside, { force: true });
}

/**
 * Hold `${path}.lock` while `fn` runs (synchronously), so a read-modify-write of `path` by another
 * process waits instead of losing an update. Throws after `timeoutMs` with the owner named.
 */
export function withFileLock(path, fn, { timeoutMs = 30_000, staleMs = 300_000 } = {}) {
  const lockPath = `${resolve(path)}.lock`;
  const depth = held.get(lockPath) ?? 0;
  if (depth > 0) {
    held.set(lockPath, depth + 1);
    try {
      return fn();
    } finally {
      held.set(lockPath, depth);
    }
  }
  mkdirSync(dirname(lockPath), { recursive: true });
  const token = randomUUID();
  const deadline = Date.now() + timeoutMs;
  for (let wait = 2; ; wait = Math.min(wait * 2, 50)) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), token, at: new Date().toISOString() }));
      } finally {
        closeSync(fd);
      }
      break;
    } catch (error) {
      // EPERM: on Windows a lock file being deleted by its owner cannot be opened for a moment.
      if (error.code !== 'EEXIST' && error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
    }
    const judged = readOwner(lockPath)?.token ?? null;
    if (lockStaleReason(lockPath, { staleMs })) {
      takeOver(lockPath, judged);
      if (Date.now() < deadline) continue;
    }
    if (Date.now() >= deadline) {
      const owner = readOwner(lockPath);
      throw new Error(`Timed out after ${timeoutMs} ms waiting for ${lockPath}${owner ? ` (held by process ${owner.pid} since ${owner.at})` : ''}; if no Cairn command is running, delete that file.`);
    }
    sleepSync(wait + Math.floor(Math.random() * wait));
  }
  held.set(lockPath, 1);
  try {
    return fn();
  } finally {
    held.delete(lockPath);
    // Only remove the lock this call created (a stale take-over by another process replaced it otherwise).
    if (readOwner(lockPath)?.token === token) {
      try {
        retrySync(() => rmSync(lockPath, { force: true }));
      } catch {
        // Left behind, it is stale as soon as this process exits.
      }
    }
  }
}
