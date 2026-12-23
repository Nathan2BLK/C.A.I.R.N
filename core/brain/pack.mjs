import { doubtLine, doubtsOnAnswer } from './doubts.mjs';
import { DATA_NOTICE, instructionSignals } from './injection.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadVaultConfig } from './config.mjs';
import { foreignProfile } from './foreign.mjs';
import { parseNote } from './frontmatter.mjs';
import { redactSecrets } from '../security/secrets.mjs';
import { CROSS_BRAIN_AUDIENCE, retrieveFromBrain } from './retrieval.mjs';
import { describeMissing, OWN_BRAIN, routeQuestion } from './route.mjs';
import { estimateTokens, stem, tokenize } from './text.mjs';

export const DEFAULT_PACK_BUDGET = 2_000;
const MIN_BUDGET = 200;
const MAX_BUDGET = 20_000;
const DEFAULT_RESULTS = 6;
// Share of the budget one excerpt may take: the best hit gets the most room.
const TOP_SHARE = 0.45;
const OTHER_SHARE = 0.2;
const ENVELOPE_TOKENS = 80;
// A hit scoring under this share of the top hit is listed without its excerpt. Text that is not the answer
// costs accuracy (one distractor passage already lowers it, several lower it more: Chroma "context rot",
// 18 models; arXiv 2505.06914) and budget. On the shipped eval sets this drops 55 of 80 excerpts from
// notes that were not expected and 1 of 67 from expected ones, whose title and summary stay listed.
export const EXCERPT_FLOOR = 0.3;

function clip(text, tokens) {
  if (tokens <= 0) return '';
  if (estimateTokens(text) <= tokens) return text;
  let end = Math.min(text.length, tokens * 4);
  while (end > 0 && estimateTokens(text.slice(0, end)) > tokens - 1) end = Math.floor(end * 0.9);
  const cut = text.slice(0, end);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('\n'), cut.lastIndexOf('。'));
  return `${(stop > end * 0.6 ? cut.slice(0, stop + 1) : cut).trimEnd()} …`;
}

function bodyOf(vault, row) {
  if (typeof row.body === 'string') return row.body;
  try {
    return parseNote(readFileSync(join(vault, row.path), 'utf8')).body;
  } catch {
    return '';
  }
}

/**
 * The passage of a note that best answers the plan: the paragraph (with the ones that follow, while room
 * remains) covering the most query terms, under its nearest heading. Headings alone are never an excerpt.
 */
function bestPassage(body, plan) {
  const wanted = new Set();
  for (const { variants } of plan.groups) for (const { term } of variants) wanted.add(stem(term));
  const blocks = [];
  let heading = null;
  for (const block of body.split(/\n{2,}/)) {
    const text = block.trim();
    if (!text) continue;
    const title = text.match(/^#{1,6}\s+(.+?)\s*$/);
    if (title && !text.includes('\n')) {
      heading = title[1];
      continue;
    }
    const lines = text.split('\n');
    const first = lines[0].match(/^#{1,6}\s+(.+?)\s*$/);
    if (first) heading = first[1];
    const content = (first ? lines.slice(1) : lines).join('\n').trim();
    if (!content) continue;
    const terms = new Set(tokenize(content).map(stem));
    let hits = 0;
    for (const term of wanted) if (terms.has(term)) hits += 1;
    blocks.push({ heading, content, hits });
  }
  if (!blocks.length) return null;
  let best = 0;
  for (let index = 1; index < blocks.length; index += 1) if (blocks[index].hits > blocks[best].hits) best = index;
  return { section: blocks[best].heading, text: blocks.slice(best).filter((block, offset) => offset === 0 || block.heading === blocks[best].heading)
    .map(({ content }) => content).join('\n\n') };
}

function hintFor(confidence, ladder) {
  if (confidence.band === 'none') {
    return 'Nothing matched. Try other words, the language the notes are written in, or a structure query (type, status, topic, links).';
  }
  if (confidence.band === 'low') {
    return 'Weak match: only part of the question was found, in note bodies. Check the excerpt before relying on it, or retry with the words (and language) the notes would use.';
  }
  if (confidence.basis === 'semantic') return `Found by the index provider ${ladder.providers.join(', ')}, not by the words of the question: check the excerpt.`;
  return null;
}

function budgetFor(vault, requested) {
  let configured = DEFAULT_PACK_BUDGET;
  try {
    configured = loadVaultConfig(vault).retrieval.budget;
  } catch {
    configured = DEFAULT_PACK_BUDGET;
  }
  const budget = requested ?? configured;
  if (!Number.isInteger(budget) || budget < MIN_BUDGET || budget > MAX_BUDGET) {
    throw new Error(`The token budget must be an integer from ${MIN_BUDGET} to ${MAX_BUDGET}.`);
  }
  return budget;
}

/**
 * Fit ranked entries ({ row, score, vault, plan, brain? }, best first) into one answer under the budget:
 * every hit keeps its title, summary and path; excerpts are added best first while room remains.
 */
const DATE = /^\d{4}-\d{2}-\d{2}/;

/** The excerpts of an answer by brain folder (path -> text), leaving out brains in another format. */
function textsByVault(results, top) {
  const groups = new Map();
  for (const [position, { path, excerpt }] of results.entries()) {
    const { vault, foreign } = top[position];
    if (!excerpt || foreign) continue;
    if (!groups.has(vault)) groups.set(vault, new Map());
    groups.get(vault).set(path, excerpt);
  }
  return groups;
}

function assemblePack({ query: asked, entries, confidence, hint, budget, limit, excerpts, reader = {}, extra = {} }) {
  // The question is echoed back, and only the results can be trimmed: a very long question is shortened
  // to a quarter of the budget so the budget stays a guarantee.
  const query = estimateTokens(asked) > Math.floor(budget / 4) ? clip(asked, Math.floor(budget / 4)) : asked;
  const top = entries.slice(0, limit);
  let remaining = budget - ENVELOPE_TOKENS - estimateTokens(query) - (hint ? estimateTokens(hint) : 0)
    - estimateTokens(JSON.stringify(extra));
  const results = [];
  for (const { row, score, brain, retired } of top) {
    const head = {
      ...(brain ? { brain } : {}),
      path: row.path,
      title: String(row.title).slice(0, 120),
      type: row.type,
      summary: String(row.summary ?? '').slice(0, 240),
      // Showing when a note was last updated lets the reader prefer the newer of two notes that disagree
      // (StaleBench, arXiv 2611.19752). A date is about 6 tokens.
      ...(DATE.test(String(row.updated ?? '')) ? { updated: String(row.updated).slice(0, 10) } : {}),
      classification: row.classification ?? null,
      score: Number(score.toFixed(2)),
      ...(retired ? { status: String(row.status).trim().toLocaleLowerCase() } : {}),
    };
    const cost = estimateTokens(JSON.stringify(head)) + 4;
    if (cost > remaining) break;
    remaining -= cost;
    results.push(head);
  }
  if (excerpts !== false) {
    for (const [position, head] of results.entries()) {
      const room = Math.min(remaining - 12, Math.floor(budget * (position === 0 ? TOP_SHARE : OTHER_SHARE)));
      if (room < 30) break;
      if (position > 0 && top[position].score < EXCERPT_FLOOR * top[0].score) continue;
      const passage = bestPassage(bodyOf(top[position].vault, top[position].row), top[position].plan);
      if (!passage) continue;
      const section = passage.section ? passage.section.slice(0, 120) : '';
      // Redacted before it is cut, so a secret at the cut is never sent in part.
      const excerpt = clip(redactSecrets(passage.text).text, room - (section ? estimateTokens(section) + 6 : 0));
      if (!excerpt) continue;
      if (section) head.section = section;
      head.excerpt = excerpt;
      const signals = instructionSignals(excerpt);
      if (signals.length) head.flags = signals;
      // JSON escaping (quotes, line breaks) costs characters too: count what will really be sent.
      remaining -= estimateTokens(JSON.stringify({ section: head.section, excerpt })) + 4;
    }
  }
  // A passage that says "not done yet" while a newer note covers the subject is marked where it is read.
  for (const [root, texts] of textsByVault(results, top)) {
    for (const [path, doubt] of doubtsOnAnswer(root, texts, reader)) {
      const line = doubtLine(doubt);
      const cost = estimateTokens(JSON.stringify({ doubt: line })) + 2;
      if (cost > remaining) break;
      remaining -= cost;
      results.find((result, position) => result.path === path && top[position].vault === root).doubt = line;
    }
  }
  const pack = {
    query,
    confidence: confidence.band,
    coverage: confidence.coverage,
    ...(hint ? { hint } : {}),
    budget,
    ...extra,
    results,
    more: entries.length - results.length,
  };
  if (results.some((result) => result.excerpt !== undefined)) pack.dataNotice = DATA_NOTICE;
  const measure = () => estimateTokens(JSON.stringify(pack)) + 4;
  // The estimate above is per piece; the whole answer is measured once more and trimmed from the end
  // (last excerpt first, then last hit) until it fits, so the budget is a guarantee and not a target.
  while (measure() > budget && results.length) {
    const last = results.findLast((result) => result.excerpt !== undefined);
    if (last) {
      delete last.excerpt;
      delete last.section;
      delete last.flags;
      delete last.doubt;
      if (!results.some((result) => result.excerpt !== undefined)) delete pack.dataNotice;
    } else {
      results.pop();
      pack.more += 1;
    }
  }
  pack.tokens = measure();
  return pack;
}

/**
 * One call, one bounded answer: the best notes for a question as a ranked context pack that never exceeds
 * the token budget (2000 by default; an estimate of about four characters per token, one per character for
 * Chinese or Japanese text). Every hit keeps its title, summary and path; excerpts are added best first
 * while the budget allows. `more` counts ranked notes that did not fit, so nothing is dropped silently.
 */
export async function buildContextPack(vault, query, options = {}) {
  const budget = budgetFor(vault, options.budget);
  const limit = options.limit ?? DEFAULT_RESULTS;
  const { ranked, confidence, plan, index, ladder } = await retrieveFromBrain(vault, query, { ...options, limit });
  const pack = assemblePack({
    query,
    entries: ranked.map((entry) => ({ ...entry, vault, foreign: options.foreign, plan: entry.plan ?? plan })),
    confidence,
    hint: hintFor(confidence, ladder),
    budget,
    limit,
    excerpts: options.excerpts,
    reader: { mcp: options.mcp, audience: options.audience, now: options.now },
  });
  return { pack, index, ladder };
}

const BANDS = ['none', 'low', 'medium', 'high'];

/** Raised when a brain the caller named or an automation requires cannot be read: nothing was searched. */
export class BrainUnavailableError extends Error {
  constructor(lines, route) {
    super(lines.join(' '));
    this.code = 'CAIRN_BRAIN_UNAVAILABLE';
    this.lines = lines;
    this.route = route;
  }
}

/**
 * The same bounded answer across several brains. Cairn picks the brains from their cards (see route.mjs),
 * searches each one under its own rules (another brain is read-only, and only its public and internal notes
 * cross over), then fits the best notes of all of them into ONE budget. The answer names the brains it
 * read, the ones waiting for a confirmation and the ones it could not reach. If a named or required brain
 * cannot be read, it throws instead of answering without it.
 */
export async function buildRoutedPack(vault, query, options = {}) {
  const budget = budgetFor(vault, options.budget);
  const limit = options.limit ?? DEFAULT_RESULTS;
  const route = routeQuestion(vault, query, {
    named: options.brains ?? [], required: options.require ?? [], max: options.maxBrains, surface: options.mcp ? 'mcp' : 'cli',
  });
  if (!route.ok) throw new BrainUnavailableError(describeMissing(route), route);
  const entries = [];
  let confidence = { band: 'none', coverage: 0 };
  let hintLadder = {};
  const read = [];
  for (const { id } of route.selected) {
    const brain = route.brains[id];
    const own = id === OWN_BRAIN;
    const found = await retrieveFromBrain(brain.path, query, {
      ...options,
      limit,
      ...(own ? {} : { mcp: true, audience: CROSS_BRAIN_AUDIENCE, readOnly: true, foreign: foreignProfile(brain) }),
    });
    read.push({ id, results: found.ranked.length, strategy: found.ladder.strategy, index: own ? found.index : null, ladder: found.ladder });
    for (const entry of found.ranked.slice(0, limit)) entries.push({ ...entry, vault: brain.path, foreign: own ? null : foreignProfile(brain), plan: entry.plan ?? found.plan, brain: id });
    if (BANDS.indexOf(found.confidence.band) > BANDS.indexOf(confidence.band)) {
      confidence = found.confidence;
      hintLadder = found.ladder;
    }
  }
  entries.sort((a, b) => b.score - a.score || a.brain.localeCompare(b.brain) || a.row.path.localeCompare(b.row.path));
  const extra = {
    brains: read.map(({ id }) => id),
    ...(route.confirm.length ? { needsConfirmation: route.confirm.map(({ id }) => id) } : {}),
    ...(route.unreachable.length ? { unreachable: route.unreachable.map(({ id, reason }) => ({ id, reason })) } : {}),
  };
  const pack = assemblePack({
    query, entries, confidence, hint: hintFor(confidence, hintLadder), budget, limit, excerpts: options.excerpts, extra,
    // The strictest reader of the route: a newer note of another brain is named only when it may cross over.
    reader: { mcp: true, audience: route.selected.every(({ id }) => id === OWN_BRAIN) ? null : CROSS_BRAIN_AUDIENCE },
  });
  return { pack, route, read };
}
