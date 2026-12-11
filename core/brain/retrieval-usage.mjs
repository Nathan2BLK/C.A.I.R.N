import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { estimateTokens } from './text.mjs';

// The retrieval stream of the usage ledger: one line per brain search, next to `ledger.jsonl` (the model
// usage rows), so "what does the brain cost me in context" has a measured answer. It records how many tokens
// an answer put in front of the model, never the question or the notes.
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

/**
 * Append one retrieval row. Never throws: a search that answered must not fail because its accounting
 * could not be written; the reason is returned for the caller to show.
 */
export function recordRetrieval({
  op, surface, brain = 'own', answer, results = 0, confidence = null, strategy = null, ms = null,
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

/** Totals of the retrieval ledger over the last `days` days, by operation, brain and confidence band. */
export function retrievalUsage({ days = 30, env = process.env, now = new Date() } = {}) {
  const path = retrievalLedgerPath(env);
  const since = new Date(now.getTime() - days * 86_400_000);
  const rows = [];
  let invalid = 0;
  if (existsSync(path)) {
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (typeof row?.ts === 'string' && Number.isFinite(new Date(row.ts).getTime()) && Number.isFinite(row.tokens)
          && typeof row.op === 'string') {
          if (new Date(row.ts) >= since) rows.push(row);
        } else invalid += 1;
      } catch {
        invalid += 1;
      }
    }
  }
  const group = (key) => {
    const groups = {};
    for (const row of rows) (groups[row[key] ?? 'unknown'] ??= []).push(row);
    return Object.fromEntries(Object.entries(groups).sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) => [name, summarize(list)]));
  };
  return {
    schemaVersion: 1,
    ledger: path,
    exists: existsSync(path),
    days,
    unit: 'estimated tokens returned to the model',
    ...summarize(rows),
    byOperation: group('op'),
    byBrain: group('brain'),
    byConfidence: group('confidence'),
    invalidRows: invalid,
  };
}
