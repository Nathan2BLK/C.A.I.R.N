import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { estimateTokens } from './text.mjs';
import { parseJson } from '../fs/json.mjs';

// The retrieval stream of the usage ledger: one line per brain search, next to `ledger.jsonl` (the model
// usage rows), so "what does the brain cost me in context" has a measured answer. It records how many tokens
// an answer put in front of the model, never the question or the notes: which notes were given is kept as
// opaque keys (a hash of the note's id), so `brain garden` can count use without the file naming anything.
// Ask and search rows now
// also carry the size of the notes the answer came from (`source_tokens`, `source_notes`), so
// `cairn usage savings` can compare the two; older rows lack them and are reported as not measurable.
export const RETRIEVAL_LEDGER = 'retrieval.jsonl';

export function retrievalLedgerPath(env = process.env) {
  if (env.CAIRN_RETRIEVAL_LEDGER) return env.CAIRN_RETRIEVAL_LEDGER;
  return join(env.CAIRN_USAGE_DIR ?? join(homedir(), '.cairn', 'usage'), RETRIEVAL_LEDGER);
}

function enabled(env) {
  if (env.CAIRN_RETRIEVAL_LEDGER === 'off') return false;
  // A test run must not write into the real profile: under `node --test` a row is only written when the
  // test names where the ledger lives.
  if (env.NODE_TEST_CONTEXT && !env.CAIRN_RETRIEVAL_LEDGER && !env.CAIRN_USAGE_DIR) return false;
  return true;
}

/** The key a note has in the ledger: a short hash of its id (its path when it has none). Says nothing on its own. */
export function useKey(id) {
  return createHash('sha256').update(String(id)).digest('hex').slice(0, 12);
}

/** How often each note was given to a tool in the last `days` days: { counts: Map(useKey -> times), questions, since }. */
export function noteUse({ days = 180, env = process.env, now = new Date() } = {}) {
  const counts = new Map();
  let questions = 0;
  let since = null;
  const { rows } = readRetrievalRows(retrievalLedgerPath(env), new Date(now.getTime() - days * 86_400_000));
  for (const row of rows) {
    if (!Array.isArray(row.notes)) continue;
    questions += 1;
    if (!since || row.ts < since) since = row.ts;
    for (const key of row.notes) if (typeof key === 'string') counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return { counts, questions, since };
}

/**
 * sourceSizes(results, vaultFor) -> { notes, tokens, missing, keys }: the estimated tokens of the full notes
 * a set of results came from (each distinct note once, the whole file, with the estimator the budgets
 * use). `vaultFor(result)` gives the folder a result's `path` is relative to. A note that cannot be read
 * (or whose path leaves its folder) is counted in `missing`, never guessed. `keys` are the notes' opaque keys
 * (useKey), for the count of use. Never throws.
 */
export function sourceSizes(results, vaultFor) {
  const seen = new Set();
  let notes = 0;
  let tokens = 0;
  let missing = 0;
  const keys = [];
  for (const result of Array.isArray(results) ? results : []) {
    let root = null;
    try { root = vaultFor(result); } catch { root = null; }
    const path = typeof result?.path === 'string' ? result.path : null;
    if (!root || !path) { missing += 1; continue; }
    const file = resolve(root, path);
    const rel = relative(resolve(root), file);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) { missing += 1; continue; }
    if (seen.has(file)) continue;
    seen.add(file);
    try {
      const text = readFileSync(file, 'utf8');
      tokens += estimateTokens(text);
      notes += 1;
      keys.push(useKey(text.slice(0, 4_000).match(/^id:[ \t]*["']?([^"'\s]+)/m)?.[1] ?? path));
    } catch { missing += 1; }
  }
  return { notes, tokens, missing, keys };
}

/**
 * Append one retrieval row. Never throws: a search that answered must not fail because its accounting
 * could not be written; the reason is returned for the caller to show.
 */
export function recordRetrieval({
  op, surface, brain = 'own', answer, results = 0, confidence = null, strategy = null, ms = null, sources = null,
}, { env = process.env, now = new Date() } = {}) {
  if (!enabled(env)) return { status: 'off' };
  const row = {
    ts: now.toISOString(),
    op,
    surface,
    brain,
    tokens: typeof answer === 'number' ? answer : estimateTokens(typeof answer === 'string' ? answer : JSON.stringify(answer ?? '')),
    results,
    ...(confidence ? { confidence } : {}),
    ...(strategy ? { strategy } : {}),
    ...(Number.isFinite(ms) ? { ms } : {}),
    ...(Array.isArray(sources?.keys) ? { notes: sources.keys } : {}),
    ...(sources && Number.isFinite(sources.tokens) ? {
      source_tokens: sources.tokens,
      source_notes: sources.notes,
      ...(sources.missing ? { source_missing: sources.missing } : {}),
    } : {}),
  };
  const path = retrievalLedgerPath(env);
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(row)}\n`);
    return { status: 'written', row };
  } catch (error) {
    return { status: 'failed', reason: error.message };
  }
}

function percentile(values, share) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)];
}

function summarize(rows) {
  const tokens = rows.map((row) => row.tokens);
  const total = tokens.reduce((sum, value) => sum + value, 0);
  return {
    calls: rows.length,
    tokens: total,
    average: rows.length ? Math.round(total / rows.length) : 0,
    p95: percentile(tokens, 0.95),
    max: tokens.length ? Math.max(...tokens) : 0,
  };
}

/** Valid rows of the retrieval ledger at `path` since `since`, and a count of invalid lines. */
export function readRetrievalRows(path, since = new Date(0)) {
  const rows = [];
  let invalid = 0;
  if (existsSync(path)) {
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const row = parseJson(line);
        if (typeof row?.ts === 'string' && Number.isFinite(new Date(row.ts).getTime()) && Number.isFinite(row.tokens)
          && typeof row.op === 'string') {
          if (new Date(row.ts) >= since) rows.push(row);
        } else invalid += 1;
      } catch {
        invalid += 1;
      }
    }
  }
  return { rows, invalid, exists: existsSync(path) };
}

/** Totals of the retrieval ledger over the last `days` days, by operation, brain and confidence band. */
export function retrievalUsage({ days = 30, env = process.env, now = new Date() } = {}) {
  const path = retrievalLedgerPath(env);
  const since = new Date(now.getTime() - days * 86_400_000);
  const { rows, invalid, exists } = readRetrievalRows(path, since);
  const group = (key) => {
    const groups = {};
    for (const row of rows) (groups[row[key] ?? 'unknown'] ??= []).push(row);
    return Object.fromEntries(Object.entries(groups).sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) => [name, summarize(list)]));
  };
  return {
    schemaVersion: 1,
    ledger: path,
    exists,
    days,
    unit: 'estimated tokens returned to the model',
    ...summarize(rows),
    byOperation: group('op'),
    byBrain: group('brain'),
    byConfidence: group('confidence'),
    invalidRows: invalid,
  };
}

export const SAVINGS_SCHEMA = 'cairn.usage-savings/1';
export const SAVINGS_METHOD = 'Estimate: for each brain ask or search, tokens of the full source notes (whole files, the same ~4 characters per token estimator as the budgets) minus the tokens the answer returned; not billed tokens.';
const SAVINGS_OPS = new Set(['ask', 'search']);

/**
 * retrievalSavings({ days, path, env, now }) -> what the brain saved, as an estimate.
 * Questions are the ask and search rows of the window; `answered` the ones that returned results.
 * A row is measurable when it records `source_tokens`; rows written before that field existed are counted in
 * `notMeasurable` and never estimated. Avoided tokens per row: max(0, source - served).
 */
export function retrievalSavings({ days = 30, path, env = process.env, now = new Date() } = {}) {
  const ledger = path ?? retrievalLedgerPath(env);
  const since = new Date(now.getTime() - days * 86_400_000);
  const { rows: all, invalid, exists } = readRetrievalRows(ledger, since);
  const rows = all.filter((row) => SAVINGS_OPS.has(row.op));
  const measured = rows.filter((row) => Number.isFinite(row.source_tokens));
  const old = rows.filter((row) => !Number.isFinite(row.source_tokens));
  const sum = (list, pick) => list.reduce((total, row) => total + (Number(pick(row)) || 0), 0);
  const served = sum(measured, (row) => row.tokens);
  const sources = sum(measured, (row) => row.source_tokens);
  const avoided = sum(measured, (row) => Math.max(0, row.source_tokens - row.tokens));
  const latestOld = old.reduce((latest, row) => (typeof row.ts === 'string' && (!latest || row.ts > latest) ? row.ts : latest), null);
  const oldSurfaces = {};
  for (const row of old) oldSurfaces[row.surface || 'unknown'] = (oldSurfaces[row.surface || 'unknown'] ?? 0) + 1;
  const stillWritten = Boolean(latestOld) && Date.parse(latestOld) > now.getTime() - 86_400_000;
  const otherOps = {};
  for (const row of all) if (!SAVINGS_OPS.has(row.op)) otherOps[row.op] = (otherOps[row.op] ?? 0) + 1;
  return {
    schema: SAVINGS_SCHEMA,
    estimate: true,
    method: SAVINGS_METHOD,
    ledger,
    exists,
    days,
    since: since.toISOString(),
    questions: rows.length,
    answered: rows.filter((row) => (Number(row.results) || 0) > 0).length,
    measured: {
      questions: measured.length,
      tokensServed: served,
      tokensOfSources: sources,
      tokensAvoided: avoided,
      // How many times smaller the answers were than their full sources; null when nothing is measurable.
      ratio: served > 0 && sources > 0 ? Math.round((sources / served) * 10) / 10 : null,
      sourceNotes: sum(measured, (row) => row.source_notes),
      sourcesUnreadable: sum(measured, (row) => row.source_missing),
    },
    notMeasurable: {
      questions: old.length,
      tokensServed: sum(old, (row) => row.tokens),
      latest: latestOld,
      surfaces: oldSurfaces,
      stillWritten,
      reason: !old.length ? null
        // Rows without sizes written lately mean the Cairn a tool starts (its MCP server) is older than this
        // one: it keeps writing unmeasurable rows until the tool restarts or Cairn is applied to it again.
        : stillWritten ? `still written in the last day${oldSurfaces.mcp ? ' by your tools' : ''}, so ${oldSurfaces.mcp ? 'the Cairn your tools start is older than this one: restart them (VS Code, Kiro, Claude Code), or apply Cairn to your tools again from Setup' : 'an older Cairn command line is still in use: update it'}`
          : 'rows written before Cairn recorded source note sizes',
    },
    otherOperations: otherOps,
    invalidRows: invalid,
  };
}
