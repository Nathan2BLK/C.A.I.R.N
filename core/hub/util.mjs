import { featureOffMessage, featureOn } from '../features.mjs';
import { constants as fsConstants, copyFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { plural } from '../plural.mjs';
import { parseJson } from '../fs/json.mjs';

export const HUB_SCHEMA = 'cairn.hub/1';

// An error the API returns as { schema, error: { code, message } } with `status`.
/** Refuse a request for a feature that is switched off (core/features.mjs): 404 `feature_off` with how to turn it on. */
export function requireFeature(name, options) {
  if (!featureOn(name, options)) throw new HubError(404, 'feature_off', featureOffMessage(name), { feature: name });
}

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
  // A Cairn file that cannot be parsed (core/install/state.mjs readJson): the message names it and the fix.
  if (error?.code === 'unreadable_json') {
    const what = /config\.json$/.test(String(error.path ?? '')) ? 'The Cairn config' : 'The Cairn file';
    return new HubError(409, 'config_unreadable', error.path ? `${what} ${error.path} cannot be read (${error.reason ?? message}); fix or remove it, then try again.` : message);
  }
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
  // The default parser ignores a UTF-8 BOM (a file saved by a Windows editor).
  return function read(path, parse = (file) => parseJson(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))) {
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
  // `waitStale`: past its ttl, a value is read again before it is served, waiting at most this many ms (then the old
  // one is served). Without it the old value is served at once, however old, and only the next get() sees the new one.
  constructor(compute, { ttl = 60000, background = false, waitStale = 0 } = {}) {
    this.compute = compute;
    this.ttl = ttl;
    this.waitStale = waitStale;
    this.background = background;
    this.value = null;
    this.error = null;
    this.at = null;
    this.running = null;
    this.run = null;
  }

  refresh() {
    if (this.running) return this.running;
    // invalidate() lets go of a computation under way: it read the state from before the change, so it
    // may finish but must not be kept (it used to be served as fresh for a whole ttl).
    const run = {};
    this.run = run;
    this.running = (async () => {
      let value;
      let failure = null;
      try { value = await this.compute(); } catch (error) { failure = error; }
      if (this.run !== run) return;
      if (failure === null) this.value = value;
      this.error = failure;
      this.at = new Date();
      this.run = null;
      this.running = null;
    })();
    return this.running;
  }

  schedule() {
    if (!this.running) setImmediate(() => { this.refresh(); });
  }

  // The next get() recomputes (a background snapshot keeps its old value meanwhile).
  invalidate() {
    this.at = null;
    this.run = null;
    this.running = null;
  }

  async get() {
    if (this.at === null) {
      if (this.background) this.schedule();
      // Invalidated again while computing: compute again, a few times at most, so the answer is the new state.
      else for (let tries = 0; this.at === null && tries < 3; tries += 1) await this.refresh();
    } else if (Date.now() - this.at.getTime() > this.ttl) {
      if (!this.waitStale) this.schedule();
      else {
        let timer;
        await Promise.race([this.refresh(), new Promise((done) => { timer = setTimeout(done, this.waitStale); })]);
        clearTimeout(timer);
      }
    }
    return { value: this.value, error: this.error, at: this.at?.toISOString() ?? null, pending: this.at === null };
  }
}

/**
 * Before a save replaces a file Cairn could not read (a hand edit gone wrong, a half-written file), keep it as
 * <name>.broken-2026-12-15T18-55-24Z next to it (no ":", so the name is valid on Windows). Never overwrites an
 * earlier copy. Returns the copy's path.
 */
export function keepBrokenCopy(path, now = new Date()) {
  const stamp = now.toISOString().replace(/\.\d+Z$/, 'Z').replaceAll(':', '-');
  for (let n = 0; n < 100; n += 1) {
    const target = `${path}.broken-${stamp}${n ? `-${n}` : ''}`;
    try {
      copyFileSync(path, target, fsConstants.COPYFILE_EXCL);
      return target;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`Refused: could not keep a copy of the unreadable ${path}; it was not overwritten`);
}
