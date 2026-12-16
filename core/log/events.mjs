// The diagnostic journal: one JSON line per event in ~/.cairn/logs/events-YYYY-MM-DD.jsonl.
// Anonymous by construction: only events from the catalogue (core/log/catalog.mjs) with their declared,
// typed fields are written. No free text, no message, no path, no note title, no brain name: an error
// is kept as its code, its class and the Cairn source lines it came from. Nothing is ever sent anywhere.
// Writing never throws: a full disk or a read-only home must not stop Cairn.
import { createHmac, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from '../fs/atomic.mjs';
import { parseJson } from '../fs/json.mjs';
import { currentVersion } from '../version.mjs';
import { cairnHome } from '../install/state.mjs';
import { EVENTS, LEVELS } from './catalog.mjs';

export const LOG_SCHEMA = 'cairn.event/1';
export const LOG_CONFIG_SCHEMA = 'cairn.log-config/1';
export const RETENTION_DAYS = 14;
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const DETAILED_HOURS = 24;
export const MAX_DETAILED_HOURS = 72;
const CONFIG_TTL_MS = 10_000;
const DAY = 86_400_000;
const FILE = /^(events|app)-(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.jsonl$/;
// Cairn's own source folder: frames outside it (Node internals, other modules, user files) are dropped.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const PATTERNS = {
  code: /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,47}$/,
  word: /^[a-z][a-z0-9-]{0,31}$/,
  version: /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.]{1,24})?$/,
  alias: /^b[0-9a-f]{6}$/,
  frame: /^(?:core|cli|hub|adapters|brain-adapters|scripts|packs|desktop)\/[A-Za-z0-9_./-]{1,120}\.m?js:\d{1,6}$/,
};

let routeLabels = new Set();
/** The hub registers its route table: only those labels pass as a `route`. */
export function registerRoutes(labels) {
  routeLabels = new Set([...routeLabels, ...labels, 'static', 'docs', 'unmatched']);
}

export const logsDir = (home) => join(resolve(home), 'logs');
export const logConfigPath = (home) => join(logsDir(home), 'config.json');


/**
 * Checks one field against its declared type. Returns the value to write, or undefined to drop it.
 */
export function cleanField(type, value) {
  if (value === undefined || value === null) return undefined;
  if (type === 'int') return Number.isInteger(value) ? value : undefined;
  if (type === 'ms') return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
  if (type === 'bool') return typeof value === 'boolean' ? value : undefined;
  if (type === 'frames') {
    if (!Array.isArray(value)) return undefined;
    const kept = value.filter((frame) => typeof frame === 'string' && PATTERNS.frame.test(frame)).slice(0, 8);
    return kept.length ? kept : undefined;
  }
  if (typeof value !== 'string') return undefined;
  if (type === 'route') return routeLabels.has(value) ? value : undefined;
  if (type.startsWith('enum:')) return type.slice(5).split('|').includes(value) ? value : undefined;
  const pattern = PATTERNS[type];
  return pattern?.test(value) ? value : undefined;
}

/**
 * sanitizeEvent(raw) -> { line, dropped } | null: the event as it may be written, or null when the event
 * is not in the catalogue. Also used on every line read back (the app writes its own lines).
 */
export function sanitizeEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const spec = EVENTS[raw.ev];
  if (!spec) return null;
  const line = {
    t: typeof raw.t === 'string' && Number.isFinite(Date.parse(raw.t)) ? new Date(Date.parse(raw.t)).toISOString() : new Date().toISOString(),
    lvl: LEVELS.includes(raw.lvl) ? raw.lvl : 'info',
    ev: raw.ev,
  };
  const v = cleanField('version', raw.v);
  if (v) line.v = v;
  if (typeof raw.run === 'string' && /^[0-9a-z]{4,12}$/.test(raw.run)) line.run = raw.run;
  let dropped = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (['t', 'lvl', 'ev', 'v', 'run', 'dropped'].includes(key)) continue;
    const type = spec[key];
    const clean = type ? cleanField(type, value) : undefined;
    if (clean === undefined) { if (value !== undefined && value !== null) dropped += 1; continue; }
    line[key] = clean;
  }
  const previous = Number.isInteger(raw.dropped) && raw.dropped > 0 ? raw.dropped : 0;
  if (dropped + previous) line.dropped = dropped + previous;
  return { line, dropped };
}

/**
 * errorInfo(error) -> { error, errname, frames }: what the journal keeps of an error. The message is never
 * kept (it may hold a path, a note title or a value a person typed); the code, the class and the Cairn source
 * lines are enough to find where it was thrown in that version.
 */
export function errorInfo(error) {
  if (!error) return {};
  const code = typeof error.code === 'string' && PATTERNS.code.test(error.code) ? error.code
    : typeof error.code === 'number' && Number.isInteger(error.code) ? `exit-${error.code}` : undefined;
  const name = typeof error.name === 'string' && PATTERNS.code.test(error.name) ? error.name : 'Error';
  return { error: code ?? name, errname: name, frames: cairnFrames(error.stack) };
}

/** Stack frames inside Cairn's own folder, as forward-slash relative-path:line. */
export function cairnFrames(stack, root = ROOT) {
  if (typeof stack !== 'string') return undefined;
  const frames = [];
  for (const raw of stack.split('\n').slice(1)) {
    const match = /\(?((?:file:\/\/)?[^()\s]+?):(\d+):\d+\)?\s*$/.exec(raw.trim());
    if (!match) continue;
    let file = match[1];
    if (file.startsWith('file://')) {
      try { file = fileURLToPath(file); } catch { continue; }
    }
    const absolute = resolve(file);
    const lowerRoot = root.toLowerCase();
    const inside = process.platform === 'win32' ? absolute.toLowerCase().startsWith(lowerRoot + sep) : absolute.startsWith(root + sep);
    if (!inside) continue;
    const relative = absolute.slice(root.length + 1).split(sep).join('/');
    if (relative.includes('node_modules/')) continue;
    const frame = `${relative}:${match[2]}`;
    if (PATTERNS.frame.test(frame)) frames.push(frame);
    if (frames.length >= 8) break;
  }
  return frames.length ? frames : undefined;
}

// ---- configuration (~/.cairn/logs/config.json) ----

const configCache = new Map();

/** readLogConfig(home) -> { enabled, detailedUntil, salt }: defaults when the file is missing or broken. */
export function readLogConfig(home, { fresh = false } = {}) {
  const path = logConfigPath(home);
  const cached = configCache.get(path);
  if (!fresh && cached && Date.now() - cached.at < CONFIG_TTL_MS) return cached.value;
  let stored = null;
  try { stored = existsSync(path) ? parseJson(readFileSync(path, 'utf8')) : null; } catch { stored = null; }
  const value = {
    enabled: stored?.enabled !== false,
    detailedUntil: typeof stored?.detailedUntil === 'string' && Number.isFinite(Date.parse(stored.detailedUntil)) ? stored.detailedUntil : null,
    salt: typeof stored?.salt === 'string' && /^[0-9a-f]{32}$/.test(stored.salt) ? stored.salt : null,
  };
  configCache.set(path, { at: Date.now(), value });
  return value;
}

/**
 * writeLogConfig(home, { enabled?, detailedHours? }) -> the new config. detailedHours 0 turns detailed off;
 * otherwise detailed mode ends by itself after that many hours (at most 72).
 */
export function writeLogConfig(home, { enabled, detailedHours } = {}, now = new Date()) {
  const current = readLogConfig(home, { fresh: true });
  const next = { schema: LOG_CONFIG_SCHEMA, enabled: current.enabled, detailedUntil: current.detailedUntil, salt: current.salt ?? randomBytes(16).toString('hex') };
  if (enabled !== undefined) {
    if (typeof enabled !== 'boolean') throw new Error('enabled must be true or false');
    next.enabled = enabled;
    if (!enabled) next.detailedUntil = null;
  }
  if (detailedHours !== undefined) {
    if (!Number.isInteger(detailedHours) || detailedHours < 0 || detailedHours > MAX_DETAILED_HOURS) throw new Error(`detailed hours must be a whole number from 0 to ${MAX_DETAILED_HOURS}`);
    next.detailedUntil = detailedHours === 0 ? null : new Date(now.getTime() + detailedHours * 3_600_000).toISOString();
    if (detailedHours > 0) next.enabled = true;
  }
  mkdirSync(logsDir(home), { recursive: true });
  writeFileAtomic(logConfigPath(home), `${JSON.stringify(next, null, 2)}\n`);
  configCache.delete(logConfigPath(home));
  return readLogConfig(home, { fresh: true });
}

export function isDetailed(config, now = new Date()) {
  return Boolean(config.enabled && config.detailedUntil && Date.parse(config.detailedUntil) > now.getTime());
}

/** A brain's alias in the journal: stable on this computer, not reversible without its salt. */
export function brainAlias(home, id) {
  return privateAlias(home, 'b', id);
}

/**
 * privateAlias(home, prefix, name) -> prefix + 6 hex: the same salted alias for the same name on this
 * install (the salt of logs/config.json), so the journal and the support report name a brain, pack or
 * agent the same way without its name. undefined when there is no name or no salt can be kept.
 */
export function privateAlias(home, prefix, name) {
  if (typeof name !== 'string' || !name) return undefined;
  let { salt } = readLogConfig(home);
  if (!salt) {
    try { salt = writeLogConfig(home, {}).salt; } catch { return undefined; }
  }
  return `${prefix}${createHmac('sha256', salt).update(name).digest('hex').slice(0, 6)}`;
}

// ---- writing ----

const RUN = randomBytes(4).toString('hex').slice(0, 6);
const writers = new Map();

function isOff(env) {
  const flag = String(env.CAIRN_LOG ?? process.env.CAIRN_LOG ?? '').toLowerCase();
  if (flag === 'off' || flag === '0') return true;
  if (flag === 'on' || flag === '1') return false;
  // Under `node --test` (and every process a test starts) the journal is off unless a test turns it on:
  // tests must not write into the person's own ~/.cairn. A test that passes its own env is still a test.
  return Boolean(env.NODE_TEST_CONTEXT || process.env.NODE_TEST_CONTEXT);
}

const dayOf = (date) => date.toISOString().slice(0, 10);

function fileFor(dir, day, state) {
  if (state.day === day && state.path && state.checks++ % 200 !== 0) return state.path;
  let index = state.day === day ? state.index : 0;
  for (;;) {
    const path = join(dir, `events-${day}${index ? `.${index}` : ''}.jsonl`);
    let size = 0;
    try { size = statSync(path).size; } catch { /* new file */ }
    if (size < MAX_FILE_BYTES || index >= 50) {
      Object.assign(state, { day, index, path, checks: 1 });
      return path;
    }
    index += 1;
  }
}

/**
 * logEvent(ev, fields, { home, env, now, level }) -> the written line, or null.
 * level defaults to 'info'; 'debug' lines are written only while detailed mode is on.
 */
export function logEvent(ev, fields = {}, { home, env = process.env, now = new Date(), level = 'info' } = {}) {
  try {
    if (isOff(env)) return null;
    const root = cairnHome(home, env);
    const config = readLogConfig(root);
    if (!config.enabled) return null;
    if (level === 'debug' && !isDetailed(config, now)) return null;
    const clean = sanitizeEvent({ ...fields, t: now.toISOString(), lvl: level, ev, v: currentVersion(), run: RUN });
    if (!clean) return null;
    const dir = logsDir(root);
    let state = writers.get(dir);
    if (!state) {
      state = { day: null, index: 0, path: null, checks: 0, pruned: null };
      writers.set(dir, state);
    }
    mkdirSync(dir, { recursive: true });
    const day = dayOf(now);
    if (state.pruned !== day) {
      state.pruned = day;
      pruneLogs(root, { now });
    }
    appendFileSync(fileFor(dir, day, state), `${JSON.stringify(clean.line)}\n`);
    return clean.line;
  } catch {
    return null;
  }
}

/** A logger bound to one home: log(ev, fields, level). */
export function journal(home, options = {}) {
  return (ev, fields = {}, level = 'info') => logEvent(ev, fields, { ...options, home, level });
}

// ---- retention ----

/** The journal's files, oldest first: { name, path, day, bytes }. */
export function listLogFiles(home) {
  const dir = logsDir(home);
  let names = [];
  try { names = readdirSync(dir); } catch { return []; }
  return names
    .map((name) => ({ name, match: FILE.exec(name) }))
    .filter(({ match }) => match)
    .map(({ name, match }) => {
      const path = join(dir, name);
      let bytes = 0;
      try { bytes = statSync(path).size; } catch { /* gone */ }
      return { name, path, day: match[2], index: Number(match[3] ?? 0), bytes };
    })
    .sort((a, b) => a.day.localeCompare(b.day) || a.index - b.index || a.name.localeCompare(b.name));
}

/**
 * Removes files older than RETENTION_DAYS, then the oldest until the folder holds at most MAX_TOTAL_BYTES.
 * Returns { removed, bytes }.
 */
export function pruneLogs(home, { now = new Date(), retentionDays = RETENTION_DAYS, maxBytes = MAX_TOTAL_BYTES } = {}) {
  const files = listLogFiles(home);
  const cutoff = dayOf(new Date(now.getTime() - retentionDays * DAY));
  let removed = 0;
  let freed = 0;
  const kept = [];
  const remove = (file) => {
    try { unlinkSync(file.path); removed += 1; freed += file.bytes; } catch { /* in use: next time */ }
  };
  for (const file of files) {
    if (file.day < cutoff) remove(file);
    else kept.push(file);
  }
  let total = kept.reduce((sum, file) => sum + file.bytes, 0);
  const today = dayOf(now);
  while (total > maxBytes && kept.length) {
    const oldest = kept.shift();
    // Today's newest file is the one being written: keep it whatever its size.
    if (oldest.day === today && kept.length === 0) break;
    remove(oldest);
    total -= oldest.bytes;
  }
  return { removed, bytes: freed };
}

// ---- reading ----

const RANK = Object.fromEntries(LEVELS.map((level, index) => [level, index]));

/**
 * readEvents(home, { since, level, source, limit }) -> events oldest first, each line checked again against
 * the catalogue (a line the app or an older Cairn wrote that is not valid now is skipped).
 */
export function readEvents(home, { since = null, level = 'debug', source = null, limit = Infinity } = {}) {
  const sinceMs = since ? since.getTime() : -Infinity;
  const sinceDay = since ? dayOf(since) : '';
  const maxRank = RANK[level] ?? 3;
  const out = [];
  for (const file of listLogFiles(home)) {
    if (file.day < sinceDay) continue;
    let text;
    try { text = readFileSync(file.path, 'utf8'); } catch { continue; }
    for (const raw of text.split('\n')) {
      if (!raw.trim()) continue;
      let parsed;
      try { parsed = parseJson(raw); } catch { continue; }
      const clean = sanitizeEvent(parsed);
      if (!clean) continue;
      const { line } = clean;
      if (Date.parse(line.t) < sinceMs) continue;
      if ((RANK[line.lvl] ?? 2) > maxRank) continue;
      if (source && line.ev.split('.')[0] !== source) continue;
      out.push(line);
    }
  }
  out.sort((a, b) => a.t.localeCompare(b.t));
  return Number.isFinite(limit) && out.length > limit ? out.slice(out.length - limit) : out;
}

/** Status for `cairn logs status`, the hub and the report. */
export function logStatus(home, { env = process.env, now = new Date() } = {}) {
  const config = readLogConfig(home, { fresh: true });
  const files = listLogFiles(home);
  return {
    enabled: config.enabled && !isOff(env),
    disabledBy: isOff(env) ? 'CAIRN_LOG' : config.enabled ? null : 'config',
    detailed: isDetailed(config, now),
    detailedUntil: isDetailed(config, now) ? config.detailedUntil : null,
    files: files.length,
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    oldest: files[0]?.day ?? null,
    retentionDays: RETENTION_DAYS,
    maxBytes: MAX_TOTAL_BYTES,
  };
}
