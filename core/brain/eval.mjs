import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { parseNote } from './frontmatter.mjs';
import { searchBrain } from './retrieval.mjs';
import { isRawLayerFile, listNotes } from './vault.mjs';
import { parseJson } from '../fs/json.mjs';

function percentile(values, percentileValue) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * percentileValue) - 1)];
}

function round(value) {
  return Number(value.toFixed(4));
}

// Percentile bootstrap over questions, with a fixed seed so the same run prints the same interval. About
// 40 labelled questions give a trustworthy 95 % interval for IR metrics (arXiv 2407.02464); with fewer, the
// report says the interval is wide instead of hiding it.
const BOOTSTRAP_SAMPLES = 2000;
export const RECOMMENDED_QUESTIONS = 40;

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** 95 % percentile bootstrap interval of the mean of `values`. */
export function bootstrapInterval(values, { samples = BOOTSTRAP_SAMPLES, seed = 42 } = {}) {
  if (values.length === 0) return [0, 0];
  const random = seededRandom(seed);
  const means = new Array(samples);
  for (let sample = 0; sample < samples; sample += 1) {
    let total = 0;
    for (let draw = 0; draw < values.length; draw += 1) total += values[Math.floor(random() * values.length)];
    means[sample] = total / values.length;
  }
  means.sort((a, b) => a - b);
  return [round(means[Math.floor(samples * 0.025)]), round(means[Math.min(samples - 1, Math.ceil(samples * 0.975) - 1)])];
}

/** nDCG at k with binary relevance: every expected note counts 1, wherever it is listed. */
function ndcg(hitPaths, expected, k) {
  let gain = 0;
  hitPaths.slice(0, k).forEach((path, position) => { if (expected.includes(path)) gain += 1 / Math.log2(position + 2); });
  let ideal = 0;
  for (let position = 0; position < Math.min(k, expected.length); position += 1) ideal += 1 / Math.log2(position + 2);
  return ideal ? gain / ideal : 0;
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
    entries = parseJson(readFileSync(setPath, 'utf8'));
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
  const perQuery = { recall: [], reciprocalRank: [], ndcg: [] };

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
    const hits = await searchBrain(vault, entry.query, {
      limit: k, mcp: true, ...(strategy ? { strategy } : {}), ...(Array.isArray(entry.also) && entry.also.length ? { also: entry.also } : {}),
    });
    latencies.push(Number(process.hrtime.bigint() - started) / 1e6);
    const hitPaths = hits.map(({ path }) => path);
    const found = expected.filter((path) => hitPaths.includes(path));
    const missed = expected.filter((path) => !hitPaths.includes(path));
    const ranks = hitPaths
      .map((path, hitIndex) => (expected.includes(path) ? hitIndex + 1 : null))
      .filter(Boolean);
    const recall = found.length / expected.length;
    const reciprocalRank = ranks.length ? 1 / Math.min(...ranks) : 0;
    const gain = ndcg(hitPaths, expected, k);
    perQuery.recall.push(recall);
    perQuery.reciprocalRank.push(reciprocalRank);
    perQuery.ndcg.push(gain);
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
      ndcgAtK: round(gain),
    });
  }

  return {
    schemaVersion: 1,
    set: setPath,
    queries: entries.length,
    k,
    recallAtK: round(recallTotal / entries.length),
    mrr: round(reciprocalRankTotal / entries.length),
    ndcgAtK: round(perQuery.ndcg.reduce((total, value) => total + value, 0) / entries.length),
    // 95 % bootstrap intervals: two runs whose intervals overlap are not shown to differ.
    interval: {
      level: 0.95,
      recallAtK: bootstrapInterval(perQuery.recall),
      mrr: bootstrapInterval(perQuery.reciprocalRank),
      ndcgAtK: bootstrapInterval(perQuery.ndcg),
      ...(entries.length < RECOMMENDED_QUESTIONS ? {
        note: `${entries.length} question(s): the interval is wide; about ${RECOMMENDED_QUESTIONS} labelled questions make it trustworthy.`,
      } : {}),
    },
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
