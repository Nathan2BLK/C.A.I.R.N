import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { withFileLock, writeFileAtomic } from '../fs/atomic.mjs';
import { parseJson } from '../fs/json.mjs';

export const KEEP_BACKUPS = 3;

// Rows with a call id (one row per model call, from session-store.db) are keyed by it; older rows
// keep the tool, session, time and model key, so existing ledgers deduplicate as before.
export function usageKey(row) {
  const base = [row.tool, row.session_id, row.ts, row.model];
  return (row.call_id ? [...base, row.call_id] : base).join('\u0000');
}

/**
 * Removes the valid rows for which `drop(row)` is true, keeping every other line (malformed ones
 * included) in order. The ledger is copied to `<path>.bak-<time>` first and rewritten atomically;
 * the oldest backup (before the first migration) and the last KEEP_BACKUPS are kept. Returns { removed, backup, pruned }. Nothing is written
 * when no row matches. Runs under the ledger's lock (core/fs/atomic.mjs), like appendLedger, so a collect
 * running at the same moment waits instead of appending rows that the rename would then drop.
 */
export function removeLedgerRows(path, drop, now = new Date()) {
  return withFileLock(path, () => removeRowsLocked(path, drop, now));
}

function removeRowsLocked(path, drop, now) {
  if (!existsSync(path)) return { removed: 0, backup: null, pruned: [] };
  const kept = [];
  let removed = 0;
  for (const line of readFileSync(path, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row = null;
    try {
      row = parseJson(line);
    } catch {
      // malformed lines are kept as they are
    }
    if (row && typeof row === 'object' && drop(row)) removed += 1;
    else kept.push(line);
  }
  if (removed === 0) return { removed: 0, backup: null, pruned: [] };
  const backup = `${path}.bak-${now.toISOString().replace(/[:.]/g, '-')}`;
  copyFileSync(path, backup);
  writeFileAtomic(path, kept.length ? `${kept.join('\n')}\n` : '');
  const prefix = `${basename(path)}.bak-`;
  const backups = readdirSync(dirname(path)).filter((name) => name.startsWith(prefix)).sort();
  // The oldest backup is the ledger as it was before the first migration: always kept, plus the last KEEP_BACKUPS.
  const pruned = backups.slice(1, Math.max(1, backups.length - KEEP_BACKUPS)).map((name) => join(dirname(path), name));
  for (const old of pruned) rmSync(old, { force: true });
  return { removed, backup, pruned };
}

// Valid rows plus a count of non-blank lines that were malformed JSON or missing required fields.
// A row's time in ms, parsed once per row object: the hub keeps the parsed ledger in memory and filters
// it by date on every screen (Home, Brief, Usage, Team); parsing each `ts` again for each filter cost
// hundreds of milliseconds with a large ledger. A symbol key: never written back to the file.
const TIME = Symbol('cairn.ledger.time');
export function rowTime(row) {
  const known = row[TIME];
  if (known !== undefined) return known;
  const time = new Date(row.ts).getTime();
  Object.defineProperty(row, TIME, { value: time, enumerable: false });
  return time;
}

export function readLedgerReport(path) {
  const rows = [];
  let invalid = 0;
  if (!existsSync(path)) return { rows, invalid };
  for (const line of readFileSync(path, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = parseJson(line);
      if (
        typeof row?.tool === 'string'
        && typeof row.session_id === 'string'
        && typeof row.ts === 'string'
        && Number.isFinite(rowTime(row))
        && typeof row.model === 'string'
        && typeof row.unit === 'string'
      ) rows.push(row);
      else invalid += 1;
    } catch {
      // A partial final write must not prevent the remaining ledger from being read.
      invalid += 1;
    }
  }
  return { rows, invalid };
}

export function readLedger(path) {
  return readLedgerReport(path).rows;
}

// Under the ledger's lock: two collects at once would both read the ledger before either appends, and
// append the same rows twice. Readers never take the lock; a half-written last line reads as one invalid row.
export function appendLedger(path, incoming) {
  mkdirSync(dirname(path), { recursive: true });
  return withFileLock(path, () => appendLocked(path, incoming));
}

function appendLocked(path, incoming) {
  const existing = readLedger(path);
  const seen = new Set(existing.map(usageKey));
  const added = [];
  for (const row of incoming) {
    const key = usageKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    added.push(row);
  }
  if (added.length > 0) {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${added.map((row) => JSON.stringify(row)).join('\n')}\n`);
  }
  return { added, total: existing.length + added.length };
}

export function aggregateUsage(rows, by) {
  const groups = new Map();
  for (const row of rows) {
    const key = by === 'day' ? row.ts.slice(0, 10) : row[by];
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        rows: 0,
        input_tokens: 0,
        output_tokens: 0,
        cached: 0,
        cost: {},
      });
    }
    const group = groups.get(key);
    group.rows += 1;
    group.input_tokens += Number(row.input_tokens) || 0;
    group.output_tokens += Number(row.output_tokens) || 0;
    group.cached += Number(row.cached) || 0;
    group.cost[row.unit] = (group.cost[row.unit] ?? 0) + (Number(row.cost_native) || 0);
    // Prompt-cache hit rate, only from rows that tell cache reads and writes apart (Claude Code): the share
    // of input tokens read from the cache. Caching saves 41 to 80 % of an agent loop's cost (arXiv
    // 2601.06007), so a falling rate is the first sign that something keeps changing the prompt prefix.
    if (row.cache_write_tokens !== undefined) {
      const read = Number(row.cached) || 0;
      group.cacheReadInput = (group.cacheReadInput ?? 0) + read;
      group.cacheInput = (group.cacheInput ?? 0) + read + (Number(row.cache_write_tokens) || 0) + (Number(row.input_tokens) || 0);
    }
  }
  return [...groups.values()].map(({ cacheReadInput, cacheInput, ...group }) => (cacheInput
    ? { ...group, cache_hit_rate: Number((cacheReadInput / cacheInput).toFixed(4)) } : group))
    .sort((left, right) => left.key.localeCompare(right.key));
}
