// The same task on several tools or models, compared (core/workspace/compare.mjs): what kind of task it was, how
// long each really worked, which files each changed, and what the person's past choices say, without ever
// concluding from too few of them. Pure functions, shared by the hub and the screens.
import { stateMeta, toolName, usd } from './model-workspace.mjs';
import { fmtDurationMs, fmtTokens, plural } from './format.mjs';

export const COMPARISON_ID = /^cmp-[a-z0-9-]{4,40}$/;
export const MAX_RUNS = 4;

/** Kinds of task, so past choices are only read next to similar ones. Guessed from the words, changed in one click. */
export const TASK_KINDS = [
  { id: 'fix', label: 'Fix a problem' },
  { id: 'build', label: 'Build something new' },
  { id: 'tests', label: 'Write tests' },
  { id: 'tidy', label: 'Rework existing code' },
  { id: 'write', label: 'Write or edit text' },
  { id: 'answer', label: 'Explain or plan' },
  { id: 'other', label: 'Something else' },
];
export const kindLabel = (id) => (TASK_KINDS.find((k) => k.id === id) ?? TASK_KINDS.at(-1)).label;

const KIND_WORDS = [
  ['tests', /\b(?:(?:write|add|missing|unit|more) (?:\w+ ){0,3}tests?|test coverage|(?:écris|ajoute) (?:\S+ ){0,3}tests?)\b/i],
  ['fix', /\b(?:fix|bug|broken|crash\w*|error|fails?|failing|wrong|repair|regression|corrige\w*|répare\w*|erreur|plante\w*)\b/i],
  ['tidy', /\b(?:refactor\w*|rename|clean ?up|simplif\w*|split|extract|restructure|migrate|upgrade|renomme\w*|nettoie\w*|réorganise\w*)\b/i],
  ['write', /\b(?:readme|documentation|docs?|changelog|letter|email|text|translate|rédige\w*|traduis\w*|texte)\b/i],
  ['build', /\b(?:add|build|create|implement|make|new|support|ajoute\w*|crée\w*|construis\w*)\b/i],
  ['answer', /(?:\?\s*$|\b(?:explain|why|how|plan|review|compare|summari[sz]e|explique\w*|pourquoi|comment|analyse\w*)\b)/i],
];
export const guessKind = (text) => KIND_WORDS.find(([, words]) => words.test(String(text ?? '')))?.[0] ?? 'other';

/** The name of one run: the tool, and its model when the person chose one ("Claude Code, Opus 5"). */
export const runName = (run) => [toolName(run.tool), run.modelName || run.model || null].filter(Boolean).join(', ');

/** What makes two runs of different comparisons "the same contender": the tool and the model asked for. */
export const contender = (run) => `${run.tool}|${run.model ?? ''}`;

/**
 * How long the tool worked, from its events: turns, minus the time it spent waiting for the person's answers
 * (a tool is not slower because you were away). `waited` is that time. Null before the first turn.
 */
export function workingTime(events = [], now = Date.now()) {
  let work = 0; let waited = 0; let turnAt = null; let waitAt = null;
  const open = new Set();
  const settle = (at) => {
    if (waitAt !== null) { waited += Math.max(0, at - waitAt); waitAt = null; }
    open.clear();
  };
  let started = false;
  for (const event of events) {
    const at = Date.parse(event.at);
    if (!Number.isFinite(at)) continue;
    if (event.type === 'turn.started') { if (turnAt === null) turnAt = at; started = true; }
    else if (event.type === 'permission.request') { if (turnAt !== null) { if (!open.size) waitAt = at; open.add(event.id); } }
    else if (event.type === 'permission.resolved') { if (open.delete(event.id) && !open.size && waitAt !== null) { waited += Math.max(0, at - waitAt); waitAt = null; } }
    else if ((event.type === 'turn.ended' || event.type === 'session.ended') && turnAt !== null) { settle(at); work += Math.max(0, at - turnAt); turnAt = null; }
  }
  if (turnAt !== null) { if (waitAt !== null) waited += Math.max(0, now - waitAt); work += Math.max(0, now - turnAt); }
  return started ? { ms: Math.max(0, work - waited), waited } : null;
}

/** What one run used, in its tool's own unit: never converted, never ranked. */
export function runCost(run) {
  const u = run.usage ?? {}; const c = run.counted ?? {};
  const counted = (c.inputTokens || 0) + (c.cacheWriteTokens || 0) + (c.outputTokens || 0);
  const parts = [Number.isFinite(u.costUsd) ? usd(u.costUsd) : null, counted ? `${fmtTokens(counted)} tokens` : null].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

/** Where a run stands, in the words of the page. `settled`: its work can be looked at and kept. */
export function runState(run) {
  if (run.error) return { word: 'Did not start', waymark: 'problem', settled: true, problem: run.error };
  if (run.gone) return { word: 'History deleted', waymark: 'pending', settled: true, problem: null };
  if (run.signedOut) return { word: 'Not signed in', waymark: 'problem', settled: true, problem: null };
  if (run.status === 'needs-you') return { word: 'Waits for you', waymark: stateMeta('needs-you').waymark, settled: false, problem: null };
  if (run.status === 'working' || run.status === 'starting') return { word: run.status === 'starting' ? 'Starting' : 'Working', waymark: stateMeta(run.status).waymark, settled: false, problem: null };
  if (run.status === 'failed') return { word: 'Stopped on an error', waymark: 'problem', settled: true, problem: run.problem ?? null };
  // Ending a session after its work is done is not a stop: `cut` says the work itself was interrupted.
  if (run.status === 'stopped' && run.cut !== false) return { word: 'Stopped by you', waymark: stateMeta('stopped').waymark, settled: true, problem: null };
  if (run.turnError) return { word: 'Ended on an error', waymark: 'problem', settled: true, problem: run.problem ?? null };
  return { word: 'Finished', waymark: 'ok', settled: true, problem: null };
}

export const timeWords = (ms) => (!Number.isFinite(ms) ? null : ms < 1000 ? 'under 1s' : fmtDurationMs(ms));

export const CHECK_WORDS = { passed: 'Passed', failed: 'Failed', timeout: 'Ran too long', stopped: 'Stopped', error: 'Could not run', running: 'Running', waiting: 'Next' };

/**
 * One row per changed file, with the version each run made of it. `same` numbers the versions that are
 * identical, so a file every tool changed the same way is one choice, not two.
 */
export function fileRows(runs = []) {
  const rows = new Map();
  for (const run of runs) for (const file of run.files ?? []) {
    if (!rows.has(file.path)) rows.set(file.path, { path: file.path, care: null, versions: {} });
    const row = rows.get(file.path);
    row.versions[run.key] = file;
    if (file.care) row.care = file.care;
  }
  return [...rows.values()].map((row) => {
    const kinds = [...new Set(Object.values(row.versions).map((v) => `${v.change}:${v.oid ?? ''}`))];
    const versions = Object.fromEntries(Object.entries(row.versions).map(([key, v]) => [key, { ...v, same: kinds.indexOf(`${v.change}:${v.oid ?? ''}`) }]));
    return { ...row, versions, alike: Object.keys(versions).length > 1 && kinds.length === 1 };
  }).sort((a, b) => a.path.localeCompare(b.path));
}

/** The picks to send: `choice` maps a path to the key of the run whose version is kept, or null to leave it out. */
export function picksOf(rows, choice) {
  const byRun = {};
  for (const row of rows) { const key = choice[row.path]; if (key && row.versions[key]?.pending) (byRun[key] ??= []).push(row.path); }
  return Object.entries(byRun).map(([run, paths]) => ({ run, paths }));
}

/** Everything one run changed, as a choice. */
export const allOf = (rows, key) => Object.fromEntries(rows.map((row) => [row.path, row.versions[key]?.pending ? key : null]));

/** Files of a mixed selection come from more than one result: nobody ran them together yet. */
export const isMixed = (picks) => picks.length > 1;

// ---------- What past choices say ----------

/** Two-sided sign test: how often a split at least this uneven happens when neither is better. */
export function signTest(a, b) {
  const n = a + b;
  if (!n) return 1;
  let term = 0.5 ** n; let sum = 0; const low = Math.min(a, b);
  for (let k = 0; k <= low; k += 1) { sum += term; term = (term * (n - k)) / (k + 1); }
  return Math.min(1, 2 * sum);
}
export const ENOUGH = 0.05;

/**
 * Your past choices, one line per kind of task and pair of contenders that met. A comparison counts for a pair
 * when you kept the whole result of one of the two (or preferred its answer). Pieces of both, none, or an undone
 * choice count as "no preference". `says` stays "too early" until chance is an unlikely explanation.
 */
export function pastChoices(comparisons = []) {
  const pairs = new Map();
  for (const c of comparisons) {
    if (!c.decision || c.decision.undone) continue;
    const runs = [...new Map((c.runs ?? []).map((run) => [contender(run), run])).entries()].sort(([a], [b]) => a.localeCompare(b));
    const kept = c.decision.whole ? contender((c.runs ?? []).find((run) => run.key === c.decision.whole) ?? {}) : null;
    for (let i = 0; i < runs.length; i += 1) for (let j = i + 1; j < runs.length; j += 1) {
      const key = `${c.kind}\0${runs[i][0]}\0${runs[j][0]}`;
      if (!pairs.has(key)) pairs.set(key, { kind: c.kind, a: { id: runs[i][0], name: runName(runs[i][1]), kept: 0 }, b: { id: runs[j][0], name: runName(runs[j][1]), kept: 0 }, neither: 0, total: 0 });
      const pair = pairs.get(key);
      pair.total += 1;
      if (kept === pair.a.id) pair.a.kept += 1; else if (kept === pair.b.id) pair.b.kept += 1; else pair.neither += 1;
    }
  }
  return [...pairs.values()].map((pair) => {
    const p = signTest(pair.a.kept, pair.b.kept);
    const clear = p <= ENOUGH;
    const first = pair.a.kept >= pair.b.kept ? pair.a : pair.b;
    return { ...pair, clear, says: clear ? `You usually keep ${first.name} for this kind of task.` : 'Too early to say.' };
  }).sort((x, y) => y.total - x.total || x.kind.localeCompare(y.kind));
}

/** The words of a decision, for the page and the list. */
export function decisionWords(comparison) {
  const d = comparison.decision;
  if (!d) return null;
  const nameOf = (key) => runName(comparison.runs.find((run) => run.key === key) ?? {});
  if (d.none) return 'You kept none of them.';
  if (d.prefer) return `You preferred the answer of ${nameOf(d.prefer)}.`;
  const from = (d.picks ?? []).map((p) => `${plural(p.count, 'file')} from ${nameOf(p.run)}`).join(', ');
  const what = d.whole ? `You kept the result of ${nameOf(d.whole)}` : `You kept ${from}`;
  return d.undone ? `${what}, then undid it.` : `${what}.`;
}

/** What starting will do, said before it starts: how many times the task runs, where, and what it uses. */
export function compareSentence({ names = [], folder = '', plan = false }) {
  if (names.length < 2) return 'Add a second tool or model to compare.';
  const list = `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  const does = plan ? `each read and plan the same task${folder ? ` in ${folder}` : ''}; nothing is edited` : `each do the whole task on a separate copy of ${folder}; your own files stay as they are`;
  return `${list} ${does}.`;
}
export const doubleUse = (n) => `The task runs ${n === 2 ? 'twice' : `${n} times`}, so it uses about ${n === 2 ? 'twice' : `${n} times`} as much: each run counts on its own tool's plan or credits.`;
