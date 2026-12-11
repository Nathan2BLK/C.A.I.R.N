import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { parseNote } from './frontmatter.mjs';
import { searchBrain } from './retrieval.mjs';
import { isRawLayerFile, listNotes } from './vault.mjs';

function percentile(values, percentileValue) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * percentileValue) - 1)];
}

function round(value) {
  return Number(value.toFixed(4));
}

function expectedPaths(vault) {
  const paths = new Map();
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    const parsed = parseNote(readFileSync(file, 'utf8'));
    if (!parsed.props.type || isRawLayerFile(path, parsed.props)) continue;
    const id = String(parsed.props.id ?? '');
    paths.set(path.toLocaleLowerCase(), path);
    if (id) paths.set(id.toLocaleLowerCase(), path);
  }
  return paths;
}

export async function evaluateBrain(vault, {
  set = 'evals/brain/queries.json',
  k = 5,
  strategy,
} = {}) {
  if (!Number.isInteger(k) || k < 1 || k > 100) {
    throw new Error('brain eval --k must be an integer from 1 to 100');
  }
  const setPath = isAbsolute(set) ? set : resolve(process.cwd(), set);
  let entries;
  try {
    entries = JSON.parse(readFileSync(setPath, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read eval set ${set}: ${error.message}`);
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('Eval set must be a non-empty JSON array');
  }
  const knownPaths = expectedPaths(vault);
  const latencies = [];
  const queries = [];
  // Entries may carry a `kind` (for example same-language, cross-language, no-space script): recall is
  // then also reported per kind, so one weak family of questions cannot hide behind a good average.
  const kinds = new Map();
  let recallTotal = 0;
  let reciprocalRankTotal = 0;

  for (const [index, entry] of entries.entries()) {
    if (!entry || typeof entry.query !== 'string' || !entry.query.trim()
      || !Array.isArray(entry.expect) || entry.expect.length === 0) {
      throw new Error(`Eval set entry ${index + 1} requires query and a non-empty expect array`);
    }
    const expected = entry.expect.map((value) => {
      const label = String(value);
      return knownPaths.get(label.toLocaleLowerCase()) ?? label.replaceAll('\\', '/');
    });
    const started = process.hrtime.bigint();
    const hits = await searchBrain(vault, entry.query, { limit: k, mcp: true, ...(strategy ? { strategy } : {}) });
    latencies.push(Number(process.hrtime.bigint() - started) / 1e6);
    const hitPaths = hits.map(({ path }) => path);
    const found = expected.filter((path) => hitPaths.includes(path));
    const missed = expected.filter((path) => !hitPaths.includes(path));
    const ranks = hitPaths
      .map((path, hitIndex) => (expected.includes(path) ? hitIndex + 1 : null))
      .filter(Boolean);
    const recall = found.length / expected.length;
    const reciprocalRank = ranks.length ? 1 / Math.min(...ranks) : 0;
    recallTotal += recall;
    reciprocalRankTotal += reciprocalRank;
    if (typeof entry.kind === 'string' && entry.kind) {
      const kind = kinds.get(entry.kind) ?? { queries: 0, recall: 0, reciprocalRank: 0 };
      kind.queries += 1;
      kind.recall += recall;
      kind.reciprocalRank += reciprocalRank;
      kinds.set(entry.kind, kind);
    }
    queries.push({
      ...(typeof entry.kind === 'string' && entry.kind ? { kind: entry.kind } : {}),
      query: entry.query,
      expected,
      hits: hitPaths,
      missed,
      recallAtK: round(recall),
      reciprocalRank: round(reciprocalRank),
    });
  }

  return {
    schemaVersion: 1,
    set: setPath,
    queries: entries.length,
    k,
    recallAtK: round(recallTotal / entries.length),
    mrr: round(reciprocalRankTotal / entries.length),
    ...(kinds.size ? {
      byKind: Object.fromEntries([...kinds].sort(([a], [b]) => a.localeCompare(b)).map(([kind, value]) => [kind, {
        queries: value.queries,
        recallAtK: round(value.recall / value.queries),
        mrr: round(value.reciprocalRank / value.queries),
      }])),
    } : {}),
    latencyMs: {
      p50: round(percentile(latencies, 0.5)),
      p95: round(percentile(latencies, 0.95)),
    },
    misses: queries.filter(({ missed }) => missed.length > 0),
    results: queries,
  };
}
