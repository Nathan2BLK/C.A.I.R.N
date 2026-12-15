import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { plural } from '../plural.mjs';

export const HUB_SCHEMA = 'cairn.hub/1';

// An error the API returns as { schema, error: { code, message } } with `status`.
export class HubError extends Error {
  constructor(status, code, message, extra = {}, { close = false } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
    this.close = close;
  }
}

// Core functions refuse with "Refused: ..." (safe writes, proposal state): a conflict, not a crash.
export function toHubError(error) {
  if (error instanceof HubError) return error;
  const message = error?.message ?? String(error);
  if (/^Refused:/.test(message)) return new HubError(409, 'refused', message);
  if (/^(Unknown proposal|Invalid proposal id|Unknown pack|Note not found|Section not found)/.test(message)) {
    return new HubError(404, 'not_found', message);
  }
  return new HubError(500, 'internal', message);
}

/**
 * Shared screens should not show the account name: every string the API returns has the
 * user profile path replaced by "~". Applied to the whole `data` payload.
 */
export function redactHome(value, home = homedir()) {
  if (!home || home.length < 3) return value;
  const variants = [...new Set([home, home.replaceAll('\\', '/'), home.replaceAll('\\', '\\\\')])]
    .sort((a, b) => b.length - a.length)
    .map((item) => item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(variants.join('|'), process.platform === 'win32' ? 'gi' : 'g');
  const visit = (item) => {
    if (typeof item === 'string') return item.replace(pattern, '~');
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, visit(entry)]));
    return item;
  };
  return visit(value);
}

export const ageMs = (fromIso, now = new Date()) => now.getTime() - new Date(fromIso).getTime();

export function ageText(fromIso, now = new Date()) {
  const ms = ageMs(fromIso, now);
  if (!Number.isFinite(ms)) return 'of unknown age';
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 120) return `${plural(minutes, 'minute')} old`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${plural(hours, 'hour')} old`;
  return `${plural(Math.round(hours / 24), 'day')} old`;
}

/** Parsed file cached by path, size and mtime: an unchanged file is not read again. `parse` gets the path. */
export function fileCache() {
  const entries = new Map();
  return function read(path, parse = (file) => JSON.parse(readFileSync(file, 'utf8'))) {
    if (!path || !existsSync(path)) return null;
    const stat = statSync(path);
    const key = `${stat.size}:${stat.mtimeMs}`;
    const hit = entries.get(path);
    if (hit?.key === key) return hit.value;
    const value = { data: parse(path), mtime: stat.mtime.toISOString(), size: stat.size };
    entries.set(path, { key, value });
    return value;
  };
}

/**
 * A computed value kept for `ttl` ms. A stale value is returned at once and refreshed after
 * the current request (setImmediate), so a GET never waits on a refresh. A snapshot marked
 * `background` is never computed inside a request: until its first run ends, `get()`
 * returns { value: null, pending: true }.
 */
export class Snapshot {
  constructor(compute, { ttl = 60000, background = false } = {}) {
    this.compute = compute;
    this.ttl = ttl;
    this.background = background;
    this.value = null;
    this.error = null;
    this.at = null;
    this.running = null;
  }

  refresh() {
    if (this.running) return this.running;
    this.running = (async () => {
      try {
        this.value = await this.compute();
        this.error = null;
      } catch (error) {
        this.error = error;
      } finally {
        this.at = new Date();
        this.running = null;
      }
    })();
    return this.running;
  }

  schedule() {
    if (!this.running) setImmediate(() => { this.refresh(); });
  }

  // The next get() recomputes (a background snapshot keeps its old value meanwhile).
  invalidate() {
    this.at = null;
  }

  async get() {
    if (this.at === null) {
      if (this.background) this.schedule();
      else await this.refresh();
    } else if (Date.now() - this.at.getTime() > this.ttl) this.schedule();
    return { value: this.value, error: this.error, at: this.at?.toISOString() ?? null, pending: this.at === null };
  }
}
