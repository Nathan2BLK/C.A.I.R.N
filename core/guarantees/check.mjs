// `cairn guarantees`: every promise Cairn makes, with how it is held and what a look at this computer found.
// Read-only, offline, no model: the checks are in probes.mjs, the promises in registry.mjs.
import { cairnHome } from '../install/state.mjs';
import { currentVersion } from '../version.mjs';
import { CHECKS } from './probes.mjs';
import { GUARANTEES } from './registry.mjs';

const BASIS_WORDS = { 'checked-here': 'checked on this computer', tests: 'held by tests before every release', declared: 'words only, no mechanism yet' };
const MARK = { held: 'ok  ', proven: 'ok  ', attention: 'look', broken: 'FAIL', declared: 'said', unchecked: '--  ' };
const SUMMARY_ORDER = ['broken', 'attention', 'held', 'proven', 'declared', 'unchecked'];

function runOne(entry, context) {
  if (entry.basis === 'declared') return { status: 'declared', evidence: [] };
  if (!entry.check) return { status: 'proven', evidence: [] };
  const check = CHECKS[entry.check];
  try {
    const result = check(context);
    return { status: result.status, evidence: result.evidence ?? [], ...(result.fix ? { fix: result.fix } : {}) };
  } catch (error) {
    // A check that crashes has proved nothing: say so, never "held".
    return { status: 'unchecked', evidence: [`This check could not run here (${String(error?.code ?? error?.name ?? 'error')}).`] };
  }
}

/**
 * checkGuarantees({ home, env, vault, only, now }) -> { version, ok, summary, guarantees }.
 * `ok` is false when a promise is broken on this computer. `only` keeps one promise by id.
 */
export function checkGuarantees({ home, env = process.env, vault = null, only = null, now = new Date() } = {}) {
  const root = cairnHome(home, env);
  const context = { home: root, env, vault, now };
  const list = only ? GUARANTEES.filter(({ id }) => id === only) : GUARANTEES;
  if (only && list.length === 0) throw new Error(`Unknown guarantee: ${only} (one of ${GUARANTEES.map(({ id }) => id).join(', ')})`);
  const guarantees = list.map((entry) => {
    const result = runOne(entry, context);
    return {
      id: entry.id, title: entry.title, promise: entry.promise, why: entry.why, basis: entry.basis,
      status: result.status, evidence: result.evidence, ...(result.fix ? { fix: result.fix } : {}),
      adjust: entry.adjust, limits: entry.limits,
      proof: entry.proof.map(({ file, test }) => ({ file, test })),
      said: entry.said.map(({ file }) => file).filter((file, index, all) => all.indexOf(file) === index),
    };
  });
  const summary = Object.fromEntries(SUMMARY_ORDER.map((status) => [status, guarantees.filter((row) => row.status === status).length]));
  return { version: currentVersion(), ok: summary.broken === 0, summary, guarantees };
}

/** The short view for a tile or a signal: { held, attention, broken, declared, total, worst }. */
export function guaranteesSummary(result) {
  const { summary } = result;
  return {
    held: summary.held + summary.proven, attention: summary.attention, broken: summary.broken, declared: summary.declared,
    unchecked: summary.unchecked, total: result.guarantees.length,
    worst: summary.broken > 0 ? 'broken' : summary.attention > 0 ? 'attention' : 'held',
  };
}

const wrap = (text, indent) => {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    if (line && (line.length + word.length + 1) > 96 - indent.length) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.map((part) => `${indent}${part}`).join('\n');
};

/** The terminal view. `detail` adds why, limits, what you can adjust and the tests behind each promise. */
export function formatGuarantees(result, { detail = false } = {}) {
  const out = [`Cairn ${result.version}: what it promises, checked on this computer`, ''];
  for (const row of result.guarantees) {
    out.push(`${MARK[row.status]}  ${row.title}  (${row.id}; ${BASIS_WORDS[row.basis]})`);
    out.push(wrap(row.promise, '      '));
    for (const line of row.evidence) out.push(wrap(line, '      > '));
    if (row.fix) out.push(wrap(`Do: ${row.fix}`, '      '));
    if (detail) {
      out.push(wrap(`Why: ${row.why}`, '      '));
      if (row.limits) out.push(wrap(`Not covered: ${row.limits}`, '      '));
      if (row.adjust) out.push(wrap(`Yours to adjust: ${row.adjust}`, '      '));
      for (const proof of row.proof) out.push(`      test: ${proof.file}${proof.test ? ` "${proof.test}"` : ''}`);
    }
    out.push('');
  }
  const s = guaranteesSummary(result);
  const parts = [`${s.held} held`];
  if (s.attention) parts.push(`${s.attention} to look at`);
  if (s.broken) parts.push(`${s.broken} broken`);
  if (s.unchecked) parts.push(`${s.unchecked} with nothing to check yet`);
  if (s.declared) parts.push(`${s.declared} in words only`);
  out.push(`${parts.join(', ')}.${detail ? '' : ' cairn guarantees <id> shows why, the limits and the tests behind one.'}`);
  out.push('Nothing was changed, nothing went online and no model was called to make this list.');
  return out.join('\n');
}

/** docs/GUARANTEES.md, rendered from the registry (test/guarantees.test.mjs keeps the file equal to this). */
export function renderGuaranteesDoc() {
  const lines = [
    '# What Cairn guarantees',
    '',
    '<!-- Generated from core/guarantees/registry.mjs. Change the registry, then run: UPDATE_SNAPSHOTS=1 node --test test/guarantees.test.mjs -->',
    '',
    'A promise in a document protects nobody unless something holds it. This page lists every promise Cairn makes, how it is held, and what it does not cover. `cairn guarantees` (and **Control**, **Guarantees** in the app) checks them on your own computer: it only reads, stays offline and calls no model.',
    '',
    'Each promise is held in one of three ways:',
    '',
    '- **Checked on your computer**: a check looks at your installation each time you ask.',
    '- **Held by tests**: there is nothing to look at on a computer; the tests named here run before every release and fail if the promise stops being true.',
    '- **Words only**: no mechanism holds it yet. Cairn says so instead of calling it a guarantee.',
    '',
    'A promise cannot join this page without an entry in the registry, and an entry cannot name a test that does not exist: `test/guarantees.test.mjs` checks both.',
    '',
  ];
  for (const entry of GUARANTEES) {
    lines.push(`## ${entry.title}`, '', `\`${entry.id}\` · ${BASIS_WORDS[entry.basis]}`, '', entry.promise, '', `**Why.** ${entry.why}`, '');
    if (entry.limits) lines.push(`**Not covered.** ${entry.limits}`, '');
    if (entry.adjust) lines.push(`**Yours to adjust.** ${entry.adjust}`, '');
    if (entry.proof.length) lines.push(`**Held by.** ${entry.proof.map(({ file, test }) => `\`${file}\`${test ? ` (“${test}”)` : ''}`).join('; ')}${entry.check ? '; and the live check of `cairn guarantees`' : ''}.`, '');
  }
  lines.push(
    '## The list of outbound calls',
    '',
    'Each time Cairn itself reaches another computer it adds one line to `~/.cairn/state/egress.jsonl`: the time, the way out (git, a direct request, the GitHub CLI), the verb and the host. Never a path, a whole address, a login or a branch. The file stays on your computer, only your user can read it, it keeps a recent window (about 512 kB) and it is not part of the support bundle. `cairn guarantees journal` shows it; `cairn guarantees journal off` stops it and `cairn guarantees journal clear` empties it.',
    '',
    'What it does not see: the AI tools themselves (Claude Code, Copilot, Kiro, Codex) and what they start, the desktop app asking GitHub whether a new version exists, and a link you open in your browser.',
    '',
  );
  return lines.join('\n');
}

// The hub asks often (a tile, a signal, the page): one look serves them all for a few seconds.
const VIEW_MAX_AGE_MS = 15_000;
const views = new Map();

/** The hub resource `guarantees`: { notes, data: { version, ok, summary, totals, guarantees } }, kept for 15 s. */
export function guaranteesView({ home, env = process.env, vault = null, now = Date.now() } = {}) {
  const key = `${cairnHome(home, env)}\n${vault ?? ''}`;
  const kept = views.get(key);
  if (kept && now - kept.at < VIEW_MAX_AGE_MS && now >= kept.at) return kept.value;
  const result = checkGuarantees({ home, env, vault });
  const value = { notes: [], data: { ...result, totals: guaranteesSummary(result) } };
  views.set(key, { at: now, value });
  return value;
}
