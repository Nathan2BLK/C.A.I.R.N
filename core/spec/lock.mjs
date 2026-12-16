// ~/.cairn/packs.lock.json: which source each installed pack id comes from (docs/SPEC.md, "Lock file").
// One source per id and one id per source. Read, validate and write only; install does not use it yet.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SHA256 } from './hash.mjs';
import { packIdProblem } from './ids.mjs';
import { isExtensionKey } from './kinds.mjs';
import { LAYERS } from './layers.mjs';
import { VERSION } from './semver.mjs';
import { parseJson } from '../fs/json.mjs';

export const LOCK_SCHEMA = 'cairn.packs-lock/1';
export const LOCK_FILE = 'packs.lock.json';
// repo:<path> (Cairn repository), home:<path> (Cairn home: the personal pack, or a pack added from a
// local folder). git+https: is a pack added from a git repository; https: is reserved. Every entry
// carries a sha256 pin; no other scheme is read.
export const SOURCE_SCHEMES = Object.freeze(['repo', 'home', 'git+https', 'https']);
const ENTRY_FIELDS = new Set(['id', 'source', 'version', 'sha256', 'layer', 'ref', 'commit']);
const REF = /^[A-Za-z0-9][A-Za-z0-9._/+-]{0,199}$/;
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const MAX_SOURCE = 512;

export class LockError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.name = 'LockError';
    this.problems = problems;
  }
}

/**
 * Whether a lock entry pins an external pack (added with `cairn pack add`) rather than a pack shipped
 * in the Cairn repository or the personal pack. External entries are written only by the pack commands.
 */
export function isExternalSource(entry) {
  if (!entry || typeof entry.source !== 'string') return false;
  if (/^(git\+https|https):/.test(entry.source)) return true;
  return entry.source.startsWith('home:packs/') && entry.id !== 'personal' && entry.source === `home:packs/${entry.id}`;
}

/** `home` is the Cairn home (~/.cairn). */
export const lockPath = (home) => join(resolve(home), LOCK_FILE);
export const emptyLock = () => ({ schema: LOCK_SCHEMA, packs: [] });

/** Why a source string is not acceptable, or null. Never echoes URL credentials. */
export function sourceProblem(source) {
  if (typeof source !== 'string' || source.length === 0 || source.length > MAX_SOURCE || /\s/.test(source)) {
    return `must be a non-empty string without spaces, at most ${MAX_SOURCE} characters`;
  }
  const colon = source.indexOf(':');
  const scheme = colon > 0 ? source.slice(0, colon) : '';
  if (!SOURCE_SCHEMES.includes(scheme)) return `must start with one of ${SOURCE_SCHEMES.map((name) => `${name}:`).join(', ')}`;
  const rest = source.slice(colon + 1);
  if (scheme === 'repo' || scheme === 'home') {
    const parts = rest.split('/');
    if (rest === '' || rest.startsWith('/') || rest.includes('\\') || parts.some((part) => part === '' || part === '.' || part === '..')) {
      return `${scheme}: needs a relative "/" path that stays inside its root`;
    }
    return null;
  }
  let url;
  try { url = new URL(source.replace(/^git\+/, '')); } catch { return 'is not a valid URL'; }
  if (url.protocol !== 'https:') return 'must use https';
  if (url.username || url.password) return 'must not contain credentials';
  return null;
}

/**
 * Validates a parsed lock. Returns every problem (never throws) and a normalised copy
 * (entries sorted by id) when valid.
 * @returns {{ok: boolean, problems: Array<{path: string, message: string}>, lock: object|null}}
 */
export function validateLock(value) {
  const problems = [];
  const problem = (path, message) => problems.push({ path, message });
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    problem('$', 'must be an object');
    return { ok: false, problems, lock: null };
  }
  if (value.schema !== LOCK_SCHEMA) problem('$.schema', `must be "${LOCK_SCHEMA}"`);
  for (const key of Object.keys(value)) {
    if (!['schema', 'packs'].includes(key) && !isExtensionKey(key)) problem(`$.${key}`, 'unknown field');
  }
  if (!Array.isArray(value.packs)) {
    problem('$.packs', 'must be an array');
    return { ok: false, problems, lock: null };
  }
  const ids = new Map();
  const sources = new Map();
  value.packs.forEach((entry, index) => {
    const at = `$.packs[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { problem(at, 'must be an object'); return; }
    for (const key of Object.keys(entry)) if (!ENTRY_FIELDS.has(key) && !isExtensionKey(key)) problem(`${at}.${key}`, 'unknown field');
    // The reserved id of a shipped pack (`core`) is only ever locked from the Cairn repository; so was
    // the pack it replaced (`team`), whose entry stays readable until the next install removes it.
    const fromRepo = typeof entry.source === 'string' && entry.source.startsWith('repo:');
    const idProblem = packIdProblem(entry.id, { system: true, shipped: fromRepo, retired: fromRepo });
    if (idProblem) problem(`${at}.id`, idProblem.message);
    const source = sourceProblem(entry.source);
    if (source) problem(`${at}.source`, source);
    if (typeof entry.version !== 'string' || !VERSION.test(entry.version)) problem(`${at}.version`, 'must be a semantic version x.y.z');
    if (typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) problem(`${at}.sha256`, 'must be 64 lowercase hex characters');
    if (entry.layer !== undefined && !LAYERS.includes(entry.layer)) problem(`${at}.layer`, `must be one of ${LAYERS.join(', ')}`);
    if (entry.ref !== undefined && (typeof entry.ref !== 'string' || !REF.test(entry.ref) || entry.ref.includes('..'))) problem(`${at}.ref`, 'must be a git tag, branch or commit name');
    if (entry.commit !== undefined && (typeof entry.commit !== 'string' || !COMMIT.test(entry.commit))) problem(`${at}.commit`, 'must be a full git commit id');
    if (typeof entry.id === 'string') {
      if (ids.has(entry.id)) problem(`${at}.id`, `pack ${entry.id} is locked twice (also $.packs[${ids.get(entry.id)}]); one source per id`);
      else ids.set(entry.id, index);
    }
    if (typeof entry.source === 'string' && !source) {
      if (sources.has(entry.source)) problem(`${at}.source`, `source is locked for two ids (also $.packs[${sources.get(entry.source)}])`);
      else sources.set(entry.source, index);
    }
  });
  if (problems.length > 0) return { ok: false, problems, lock: null };
  const packs = value.packs.map((entry) => ({ ...entry })).sort((a, b) => a.id.localeCompare(b.id));
  return { ok: true, problems, lock: { ...value, packs } };
}

/**
 * Reads the lock. A missing file is an empty lock (`exists: false`); unreadable or invalid
 * content is returned as problems, never thrown and never replaced silently.
 */
export function readLock(path) {
  if (!existsSync(path)) return { exists: false, ok: true, problems: [], lock: emptyLock() };
  let value;
  try {
    value = parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    return { exists: true, ok: false, problems: [{ path: '$', message: `not valid JSON: ${error.message}` }], lock: null };
  }
  return { exists: true, ...validateLock(value) };
}

/** Deterministic text: entries sorted by id, keys in a fixed order, two-space indent, LF, final newline. */
export function serializeLock(lock) {
  const result = validateLock(lock);
  if (!result.ok) throw new LockError('Refused: the lock is invalid', result.problems);
  const order = (entry) => {
    const fixed = Object.fromEntries(['id', 'source', 'version', 'sha256', 'layer', 'ref', 'commit']
      .filter((key) => entry[key] !== undefined).map((key) => [key, entry[key]]));
    const extensions = Object.keys(entry).filter(isExtensionKey).sort().map((key) => [key, entry[key]]);
    return { ...fixed, ...Object.fromEntries(extensions) };
  };
  const extensions = Object.keys(result.lock).filter(isExtensionKey).sort().map((key) => [key, result.lock[key]]);
  return `${JSON.stringify({ schema: LOCK_SCHEMA, packs: result.lock.packs.map(order), ...Object.fromEntries(extensions) }, null, 2)}\n`;
}

/**
 * Adds or updates one entry. Refuses (LockError) a different source for a locked id unless
 * `replaceSource`, and a source already locked for another id.
 * @returns {{lock: object, change: 'added'|'updated'|'unchanged', previous: object|null}}
 */
export function upsertLockEntry(lock, entry, { replaceSource = false } = {}) {
  const current = validateLock(lock);
  if (!current.ok) throw new LockError('Refused: the lock is invalid', current.problems);
  const invalidSource = sourceProblem(entry?.source);
  if (invalidSource) throw new LockError(`Refused: the source for ${entry?.id} ${invalidSource}.`);
  const previous = current.lock.packs.find((item) => item.id === entry.id) ?? null;
  if (previous && previous.source !== entry.source && !replaceSource) {
    throw new LockError(`Refused: pack ${entry.id} is locked to ${previous.source}; replacing it with ${entry.source} needs an explicit source change.`);
  }
  const other = current.lock.packs.find((item) => item.source === entry.source && item.id !== entry.id);
  if (other) throw new LockError(`Refused: source ${entry.source} is already locked for pack ${other.id}.`);
  const packs = [...current.lock.packs.filter((item) => item.id !== entry.id), { ...entry }];
  const next = validateLock({ ...current.lock, packs });
  if (!next.ok) throw new LockError(`Refused: invalid lock entry for ${entry.id}`, next.problems);
  const same = previous && JSON.stringify(Object.entries(previous).sort()) === JSON.stringify(Object.entries(entry).sort());
  return { lock: next.lock, change: previous ? (same ? 'unchanged' : 'updated') : 'added', previous };
}

/** Removes one entry; `removed` is null when the id was not locked. */
export function removeLockEntry(lock, id) {
  const current = validateLock(lock);
  if (!current.ok) throw new LockError('Refused: the lock is invalid', current.problems);
  const removed = current.lock.packs.find((item) => item.id === id) ?? null;
  return { lock: { ...current.lock, packs: current.lock.packs.filter((item) => item.id !== id) }, removed };
}

/** Validates, then writes atomically (temporary file and rename). UTF-8 without BOM. */
export function writeLock(path, lock) {
  const text = serializeLock(lock);
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, 'utf8');
  renameSync(temporary, path);
  return text;
}
