import { existsSync } from 'node:fs';
import { formatCollect } from '../usage/collect.mjs';
import { readLedgerReport } from '../usage/ledger.mjs';
import { isZeroUsage } from './copilot.mjs';
import { judge, likeForLike } from './like-for-like.mjs';
import { SCHEMA, compareResults, evaluateScenario, loadScenarios, matchesToken, readTranscripts, significantDrop, summarize } from './replay.mjs';

export const BASELINE_SCHEMA = 'cairn.eval-baseline/1';
export const G1_TARGET = -0.3;
export const MIN_SESSIONS = 5;
export const LEDGER_COVERAGE = 0.8;
export const SPLIT_DAYS = 30;
// Units whose ledger value is the harness's own billed figure; every other unit is an estimate.
// Units read from the tool's own totals. Copilot nano_aiu; Kiro credit (per-turn usage_summary and its
// quota matched the Kiro UI by test, docs/usage/SOURCES.md).
export const EXACT_UNITS = new Set(['nano_aiu', 'credit', 'token']);
const DAY = 86400000;
const EPSILON = 1e-9;

export function parseDay(value, flag) {
  const date = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value)) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error(`Invalid ${flag} date (expected YYYY-MM-DD): ${value}`);
  }
  return date;
}

const day = (date) => date.toISOString().slice(0, 10);

// A window covers whole UTC days: `from` 00:00 up to the end of `to`.
export function makeWindow(from, to, flag) {
  const start = parseDay(from, flag);
  const last = parseDay(to, flag);
  if (last < start) throw new Error(`${flag} ends before it starts: ${from}..${to}`);
  return { from, to, start, end: new Date(last.getTime() + DAY) };
}

export function parseRange(value, flag) {
  const match = /^([^.]+)\.\.([^.]+)$/.exec(String(value ?? ''));
  if (!match) throw new Error(`Invalid ${flag} range (expected YYYY-MM-DD..YYYY-MM-DD): ${value}`);
  return makeWindow(match[1], match[2], flag);
}

// --split D: before = the 30 days before D, after = D through today (UTC).
export function splitWindows(split, now = new Date()) {
  const start = parseDay(split, '--split');
  const today = day(now);
  if (split > today) throw new Error(`--split ${split} is after today (${today})`);
  return {
    before: makeWindow(day(new Date(start.getTime() - SPLIT_DAYS * DAY)), day(new Date(start.getTime() - DAY)), '--split'),
    after: makeWindow(split, today, '--split'),
  };
}

const inWindow = (date, window) => date >= window.start && date < window.end;

export function checkWindows(before, after) {
  if (before.end > after.start) throw new Error(`The before window (${before.from}..${before.to}) must end before the after window starts (${after.from})`);
}
const describe = ({ from, to }) => ({ from, to });
const ratio = (value, count) => (count > 0 ? value / count : null);
const keyOf = (tool, id) => `${tool}:${id}`;

const isAgent = (agent, name) => matchesToken({ name: 'task', args: { agent } }, `task:${name}`);

// A repair loop: within one turn (one user.message of any origin, with the subagent
// work it started), a developer dispatch that follows a qa dispatch. Each qa dispatch
// opens at most one loop: developer, qa, developer, qa, developer counts 2.
// A developer dispatch whose latest preceding qa dispatch is in an earlier turn is not
// a repair loop; it is counted separately as `crossTurn` so it is not silently lost.
export function countRepairLoops(session) {
  let loops = 0;
  let crossTurn = 0;
  let reviewedTurn = null;
  for (const turn of session.turns) {
    if (turn.duplicate) continue;
    for (const tool of turn.tools) {
      if (tool.name !== 'task') continue;
      if (isAgent(tool.args.agent, 'qa')) reviewedTurn = turn.userIndex;
      else if (reviewedTurn !== null && isAgent(tool.args.agent, 'developer')) {
        if (reviewedTurn === turn.userIndex) loops += 1;
        else crossTurn += 1;
        reviewedTurn = null;
      }
    }
  }
  return { loops, crossTurn };
}

function replayOf(scenarios, sessions) {
  const results = scenarios.map((scenario) => {
    const { failures, title, proves, ...result } = evaluateScenario(scenario, sessions);
    return result;
  });
  return { schema: SCHEMA, summary: summarize(results), scenarios: results };
}

function metrics(entries, scenarios) {
  const transcripts = entries.filter((entry) => entry.transcript).map((entry) => entry.transcript);
  const ledgered = entries.filter((entry) => entry.rows.length > 0);
  const byTool = {};
  for (const entry of entries) byTool[entry.tool] = (byTool[entry.tool] ?? 0) + 1;

  const credits = {};
  for (const entry of ledgered) {
    const units = new Set();
    for (const row of entry.rows) {
      const unit = credits[row.unit] ??= { exactness: EXACT_UNITS.has(row.unit) ? 'exact' : 'estimated', sessions: 0, total: 0, perSession: null };
      unit.total += Number(row.cost_native) || 0;
      units.add(row.unit);
    }
    for (const unit of units) credits[unit].sessions += 1;
  }
  for (const unit of Object.values(credits)) unit.perSession = ratio(unit.total, unit.sessions);

  const input = ledgered.reduce((sum, entry) => sum + entry.rows.reduce((total, row) => total + (Number(row.input_tokens) || 0), 0), 0);
  const output = ledgered.reduce((sum, entry) => sum + entry.rows.reduce((total, row) => total + (Number(row.output_tokens) || 0), 0), 0);

  const byAgent = {};
  let dispatches = 0;
  for (const session of transcripts) {
    for (const dispatch of session.dispatches) {
      if (session.turns[dispatch.userIndex]?.duplicate) continue;
      dispatches += 1;
      const agent = dispatch.agent || '(unknown)';
      byAgent[agent] = (byAgent[agent] ?? 0) + 1;
    }
  }
  const counted = transcripts.map(countRepairLoops);
  const loops = counted.map((item) => item.loops);
  const loopTotal = loops.reduce((sum, value) => sum + value, 0);
  const crossTurn = counted.reduce((sum, item) => sum + item.crossTurn, 0);

  return {
    sessions: { total: entries.length, withTranscript: transcripts.length, withLedger: ledgered.length, byTool },
    credits: Object.fromEntries(Object.keys(credits).sort().map((unit) => [unit, credits[unit]])),
    tokens: { sessions: ledgered.length, input, output, inputPerSession: ratio(input, ledgered.length), outputPerSession: ratio(output, ledgered.length) },
    dispatches: {
      sessions: transcripts.length,
      total: dispatches,
      perSession: ratio(dispatches, transcripts.length),
      byAgent: Object.fromEntries(Object.entries(byAgent).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))),
    },
    repairLoops: { sessions: transcripts.length, total: loopTotal, perSession: ratio(loopTotal, transcripts.length), sessionsWithLoops: loops.filter((value) => value > 0).length,
      crossTurn, crossTurnPerSession: ratio(crossTurn, transcripts.length) },
    replay: replayOf(scenarios, transcripts),
  };
}

export function delta(before, after) {
  const has = (value) => typeof value === 'number' && Number.isFinite(value);
  return {
    before: has(before) ? before : null,
    after: has(after) ? after : null,
    change: has(before) && has(after) ? after - before : null,
    pct: has(before) && has(after) && before !== 0 ? (after - before) / before : null,
  };
}

function deltas(before, after) {
  const units = [...new Set([...Object.keys(before.credits), ...Object.keys(after.credits)])].sort();
  return {
    sessions: delta(before.sessions.total, after.sessions.total),
    credits: Object.fromEntries(units.map((unit) => [unit, {
      total: delta(before.credits[unit]?.total ?? 0, after.credits[unit]?.total ?? 0),
      perSession: delta(before.credits[unit]?.perSession, after.credits[unit]?.perSession),
    }])),
    inputTokensPerSession: delta(before.tokens.inputPerSession, after.tokens.inputPerSession),
    outputTokensPerSession: delta(before.tokens.outputPerSession, after.tokens.outputPerSession),
    dispatchesPerSession: delta(before.dispatches.perSession, after.dispatches.perSession),
    repairLoopsPerSession: delta(before.repairLoops.perSession, after.repairLoops.perSession),
    replayPassRate: delta(before.replay.summary.passRate, after.replay.summary.passRate),
  };
}

// G1: credits per session drop by at least 30%, judged per unit (units are never mixed) on sessions of a
// similar size (like-for-like.mjs). `pct` is that like-for-like change, `averagePct` the change of the plain
// average, kept for reference. A change the sessions are too few or too different to settle is
// `insufficient data` with `unclear: true`: more sessions may settle it, a verdict now would be a guess.
// A ledger that covers less than LEDGER_COVERAGE of the transcript sessions in either
// window makes G1 insufficient data: the ledger is stale or the sessions carry no usage.
function gateG1(before, after, minSessions, coverage, comparison) {
  const units = [...new Set([...Object.keys(before.credits), ...Object.keys(after.credits)])].sort();
  const perUnit = units.map((unit) => {
    const old = before.credits[unit];
    const current = after.credits[unit];
    const counts = { beforeSessions: old?.sessions ?? 0, afterSessions: current?.sessions ?? 0 };
    if (counts.beforeSessions < minSessions || counts.afterSessions < minSessions) {
      return { unit, verdict: 'insufficient data', ...counts, pct: null, reason: `needs ${minSessions} session(s) with ${unit} rows in each window` };
    }
    if (!(old.perSession > 0)) return { unit, verdict: 'insufficient data', ...counts, pct: null, reason: 'before credits per session is 0' };
    const averagePct = (current.perSession - old.perSession) / old.perSession;
    const like = comparison.units[unit];
    if (!like || like.status !== 'compared') {
      return { unit, verdict: 'insufficient data', ...counts, pct: null, averagePct, reason: `too few sessions of a similar size: ${like?.compared.before ?? 0} before and ${like?.compared.after ?? 0} after can be compared, needs ${minSessions} each` };
    }
    const verdict = judge(like, G1_TARGET);
    const measured = { ...counts, pct: like.pct, low: like.low, high: like.high, averagePct };
    return verdict === 'unclear'
      ? { unit, verdict: 'insufficient data', unclear: true, ...measured, reason: 'the sessions differ too much to tell: the interval holds both a reached and a missed goal' }
      : { unit, verdict, ...measured };
  });
  const verdicts = perUnit.map((item) => item.verdict);
  const verdict = verdicts.includes('not met') ? 'not met' : verdicts.includes('met') ? 'met' : 'insufficient data';
  const side = (name) => `${coverage[name].withLedger} of ${coverage[name].sessions}${coverage[name].zeroUsage.length ? ` (${coverage[name].zeroUsage.length} zero-usage excluded)` : ''}`;
  const note = `ledger covers ${side('before')} transcript session(s) before, ${side('after')} after`;
  const low = ['before', 'after'].filter((name) => coverage[name].ratio !== null && coverage[name].ratio < LEDGER_COVERAGE);
  if (low.length > 0) {
    return { target: G1_TARGET, minSessions, verdict: 'insufficient data', reason: `${note}: below ${LEDGER_COVERAGE * 100}% in ${low.join(' and ')}`, note, coverage, units: perUnit };
  }
  const unclear = verdict === 'insufficient data' && perUnit.some((item) => item.unclear);
  return { target: G1_TARGET, minSessions, verdict, ...(unclear ? { unclear } : {}), note, coverage, units: perUnit };
}

// Share of the transcript sessions in a window that have ledger rows (null without transcripts).
// Zero-usage sessions are left out of both counts and listed apart.
function ledgerCoverage(window) {
  const zeroUsage = window.gaps.zeroUsage;
  const sessions = window.sessions.withTranscript - zeroUsage.length;
  const withLedger = sessions - window.gaps.transcriptWithoutLedger.length;
  return { sessions, withLedger, ratio: sessions > 0 ? withLedger / sessions : null, zeroUsage };
}

// G2: no scenario regresses (compareResults) and the overall replay pass rate is not lower.
function gateG2(before, after, minSessions) {
  const comparison = compareResults(before.replay, after.replay);
  // Every drop says whether it is more than chance, a pass-to-fail one included: one slip in 400 cases also
  // turns a check from pass to fail. A check that vanished or broke has no rate to weigh: always significant.
  const byId = (replay) => new Map(replay.scenarios.map((item) => [item.id, item]));
  const [oldById, newById] = [byId(before.replay), byId(after.replay)];
  const regressions = comparison.changes.filter((item) => item.change === 'regression').map((item) => {
    const [was, now] = [oldById.get(item.id), newById.get(item.id)];
    const measured = item.old.passRate !== null && item.new?.passRate !== null && was && now;
    return { ...item, significant: measured ? significantDrop(was, now) : true, ...(measured ? { cases: { before: was.matched, after: now.matched } } : {}) };
  });
  const lostEvidence = comparison.changes.filter((item) => item.change === 'lost-evidence').map((item) => item.id);
  const old = before.replay.summary;
  const current = after.replay.summary;
  const base = { minSessions, beforePassRate: old.passRate, afterPassRate: current.passRate, regressions, lostEvidence };
  if (before.sessions.withTranscript < minSessions || after.sessions.withTranscript < minSessions || old.units === 0 || current.units === 0) {
    return { ...base, verdict: 'insufficient data', reason: `needs ${minSessions} transcript session(s) and at least one evaluated replay unit in each window` };
  }
  const overallDropped = current.passRate < old.passRate - EPSILON;
  const verdict = regressions.length > 0 || overallDropped ? 'not met' : 'met';
  const overallSignificant = overallDropped && significantDrop({ pass: old.unitsPassed, matched: old.units }, { pass: current.unitsPassed, matched: current.units });
  const noisy = verdict === 'not met' && !overallSignificant && regressions.every((item) => item.significant === false);
  return {
    ...base,
    overallDropped,
    verdict,
    // Not met stays not met (--strict does not loosen); `unclear` says the evidence is weak, so the next step is
    // more sessions, not a fix, and the hub shows it as such.
    ...(noisy ? { unclear: true, reason: 'every drop is within noise (the 95 % intervals overlap): record more sessions before changing anything' } : {}),
  };
}

/**
 * Deterministic before/after report: no model calls. Sessions are assigned to a window
 * by start time (transcript start, else the first ledger row). Output holds session ids,
 * agent and scenario names and counts only; message text never leaves the transcript reader.
 */
export function runBaseline({ before, after, sessionsDir, kiroSessionsDir, claudeSessionsDir, scenariosDir, ledgerPath, roots, minSessions = MIN_SESSIONS, budget = null, usageCollect = null, now = new Date() }) {
  checkWindows(before, after);
  const scenarios = loadScenarios(scenariosDir);
  // A transcript last written before the before window cannot have started in a window.
  const transcripts = readTranscripts({ sessionsDir, kiroSessionsDir, claudeSessionsDir, since: before.start, roots });
  const { sessions } = transcripts;
  // Harnesses whose transcripts were read in this run.
  const read = new Set(transcripts.read);
  const ledger = readLedgerReport(ledgerPath);

  const entries = new Map();
  const entry = (tool, id) => {
    const key = keyOf(tool, id);
    if (!entries.has(key)) entries.set(key, { key, tool, id, transcript: null, rows: [], start: null });
    return entries.get(key);
  };
  // A Kiro specialist runs in a session of its own; its credits count under the session that started it,
  // and it is not a session of its own for any per-session average (the report counts them).
  const owner = new Map(sessions.filter((session) => session.parentSession).map((session) => [keyOf(session.harness, session.id), session.parentSession]));
  for (const session of sessions) {
    if (session.parentSession) continue;
    const item = entry(session.harness, session.id);
    item.transcript = session;
    const start = session.started ? new Date(session.started) : null;
    if (start && Number.isFinite(start.getTime())) item.start = start;
  }
  for (const row of ledger.rows) {
    const item = entry(row.tool, owner.get(keyOf(row.tool, row.session_id)) ?? row.session_id);
    item.rows.push(row);
    const ts = new Date(row.ts);
    if (!item.transcript?.started && (!item.start || ts < item.start)) item.start = ts;
  }

  const windows = { before: [], after: [] };
  const excluded = [];
  const noStart = [];
  for (const item of [...entries.values()].sort((a, b) => a.key.localeCompare(b.key))) {
    if (!item.start || !Number.isFinite(item.start.getTime())) noStart.push(item.key);
    else if (inWindow(item.start, before)) windows.before.push(item);
    else if (inWindow(item.start, after)) windows.after.push(item);
    else excluded.push(item.key);
  }

  const gaps = (list) => ({
    transcriptWithoutLedger: list.filter((item) => item.transcript && item.rows.length === 0 && !isZeroUsage(item.transcript)).map((item) => item.key),
    // Shutdown totals all 0: no model call, so no ledger row is expected; out of the ledger coverage.
    zeroUsage: list.filter((item) => item.transcript && item.rows.length === 0 && isZeroUsage(item.transcript)).map((item) => item.key),
    ledgerWithoutTranscript: list.filter((item) => !item.transcript && read.has(item.tool)).map((item) => item.key),
    // No transcript reader for the harness, or its transcripts were not read in this run.
    ledgerNoTranscriptReader: list.filter((item) => !item.transcript && !read.has(item.tool)).map((item) => item.key),
  });
  const result = {
    before: { window: describe(before), ...metrics(windows.before, scenarios), gaps: gaps(windows.before) },
    after: { window: describe(after), ...metrics(windows.after, scenarios), gaps: gaps(windows.after) },
  };
  const comparison = likeForLike(windows.before, windows.after, { minSessions });
  return {
    schema: BASELINE_SCHEMA,
    generated: now.toISOString(),
    windows: { before: describe(before), after: describe(after), basis: 'session start time, whole UTC days' },
    usageCollect,
    before: result.before,
    after: result.after,
    deltas: deltas(result.before, result.after),
    likeForLike: comparison,
    gates: {
      g1: gateG1(result.before, result.after, minSessions, { before: ledgerCoverage(result.before), after: ledgerCoverage(result.after) }, comparison),
      g2: gateG2(result.before, result.after, minSessions),
      costAlertOnly: true,
    },
    currentWords: budget,
    skipped: {
      transcripts: transcriptGaps(transcripts.copilot),
      kiroTranscripts: transcripts.kiro ? { ...transcriptGaps(transcripts.kiro), cliSessionsSkipped: transcripts.kiro.cliSessionsSkipped, refusedHandoffs: transcripts.kiro.refusedHandoffs, subagentSessions: transcripts.kiro.subagentSessions, subagentSessionsUnlinked: transcripts.kiro.subagentSessionsUnlinked, unmappedTools: transcripts.kiro.unmappedTools } : null,
      claudeTranscripts: transcripts.claude ? { ...transcriptGaps(transcripts.claude), subagentRuns: transcripts.claude.subagentRuns, orphanSubagents: transcripts.claude.orphanSubagents, unmappedTools: transcripts.claude.unmappedTools } : null,
      ledger: { path: ledgerPath, exists: existsSync(ledgerPath), rows: ledger.rows.length, invalidRows: ledger.invalid },
      excludedByWindow: { count: excluded.length, sessions: excluded },
      noStartTime: noStart,
      harnesses: transcripts.harnesses,
    },
  };
}

function transcriptGaps(report) {
  return {
    root: report.root,
    exists: report.exists,
    skippedBeforeWindow: report.skippedBeforeSince,
    missingEvents: report.missingEvents,
    unreadable: report.unreadable,
    malformedLines: report.malformedLines,
    unattributedTools: report.unattributedTools,
    toolsWithoutResult: report.toolsWithoutResult ?? 0,
    duplicateTurns: report.duplicateTurns ?? 0,
  };
}

// Always-loaded words from the current install, per harness. Labelled current: not historical.
export function currentWords(budget) {
  return {
    note: 'current install, not historical',
    harnesses: budget.harnesses.map((item) => (item.error
      ? { harness: item.harness, error: item.error }
      : { harness: item.harness, words: item.alwaysLoaded.words, limit: item.alwaysLoaded.limit, status: item.alwaysLoaded.status })),
  };
}

const percent = (value) => (value === null || value === undefined ? '-' : `${value > 0 ? '+' : ''}${(value * 100).toFixed(1)}%`);
const rate = (value) => (value === null || value === undefined ? '-' : `${(value * 100).toFixed(1)}%`);
const number = (value, digits = 1) => (value === null || value === undefined ? '-' : Number(value).toFixed(digits));
const amount = (unit, value) => (value === null || value === undefined ? '-' : unit === 'nano_aiu' ? `${(value / 1e9).toFixed(2)} AIU` : `${Number(value).toFixed(2)} ${unit}`);
const listed = (items, max = 5) => (items.length === 0 ? '' : `: ${items.slice(0, max).join(', ')}${items.length > max ? `, ${items.length - max} more in --json` : ''}`);

export function formatBaseline(result, file) {
  const { before, after, deltas: change, gates } = result;
  const lines = [
    `Baseline: before ${before.window.from}..${before.window.to} vs after ${after.window.from}..${after.window.to} (${result.windows.basis})`,
    ...(result.usageCollect ? [formatCollect(result.usageCollect)] : []),
    '',
    `${'metric'.padEnd(36)}${'before'.padStart(16)}${'after'.padStart(16)}${'delta'.padStart(10)}`,
  ];
  const row = (label, left, right, pct = '') => lines.push(`${label.padEnd(36)}${String(left).padStart(16)}${String(right).padStart(16)}${String(pct).padStart(10)}`);
  row('sessions', before.sessions.total, after.sessions.total, percent(change.sessions.pct));
  row('  with transcript / with ledger', `${before.sessions.withTranscript} / ${before.sessions.withLedger}`, `${after.sessions.withTranscript} / ${after.sessions.withLedger}`);
  for (const [unit, item] of Object.entries(change.credits)) {
    const exactness = (before.credits[unit] ?? after.credits[unit]).exactness;
    row(`credits/session ${unit} (${exactness})`, amount(unit, item.perSession.before), amount(unit, item.perSession.after), percent(item.perSession.pct));
    row(`  total, sessions with ${unit}`, `${amount(unit, item.total.before)}, ${before.credits[unit]?.sessions ?? 0}`, `${amount(unit, item.total.after)}, ${after.credits[unit]?.sessions ?? 0}`, percent(item.total.pct));
  }
  const spread = (item) => (item.status === 'compared' ? `${percent(item.pct)} (90 % interval ${percent(item.low)} to ${percent(item.high)})` : 'not comparable');
  for (const [unit, item] of Object.entries(result.likeForLike.units)) {
    lines.push(`  like for like ${unit}: ${spread(item)}, ${item.compared.before} -> ${item.compared.after} sessions of a similar size; a typical session ${amount(unit, item.before.typical)} -> ${amount(unit, item.after.typical)}, per request ${amount(unit, item.before.perRequest)} -> ${amount(unit, item.after.perRequest)}`);
  }
  if (Object.keys(change.credits).length === 0) lines.push('  credits: no ledger rows in either window');
  row('input tokens/session', number(change.inputTokensPerSession.before, 0), number(change.inputTokensPerSession.after, 0), percent(change.inputTokensPerSession.pct));
  row('output tokens/session', number(change.outputTokensPerSession.before, 0), number(change.outputTokensPerSession.after, 0), percent(change.outputTokensPerSession.pct));
  row('dispatches/session', number(change.dispatchesPerSession.before, 2), number(change.dispatchesPerSession.after, 2), percent(change.dispatchesPerSession.pct));
  const agents = [...new Set([...Object.keys(before.dispatches.byAgent), ...Object.keys(after.dispatches.byAgent)])];
  for (const agent of agents) row(`  task:${agent}`, before.dispatches.byAgent[agent] ?? 0, after.dispatches.byAgent[agent] ?? 0);
  row('repair loops/session', number(change.repairLoopsPerSession.before, 2), number(change.repairLoopsPerSession.after, 2), percent(change.repairLoopsPerSession.pct));
  row('  sessions with a repair loop', before.repairLoops.sessionsWithLoops, after.repairLoops.sessionsWithLoops);
  row('  qa -> developer across turns/session', number(before.repairLoops.crossTurnPerSession, 2), number(after.repairLoops.crossTurnPerSession, 2),
    percent(delta(before.repairLoops.crossTurnPerSession, after.repairLoops.crossTurnPerSession).pct));
  row('replay pass rate (units)', `${rate(before.replay.summary.passRate)} (${before.replay.summary.unitsPassed}/${before.replay.summary.units})`,
    `${rate(after.replay.summary.passRate)} (${after.replay.summary.unitsPassed}/${after.replay.summary.units})`, percent(change.replayPassRate.pct));
  const afterById = new Map(after.replay.scenarios.map((item) => [item.id, item]));
  for (const item of before.replay.scenarios) {
    const other = afterById.get(item.id);
    const cell = (value) => (!value ? 'absent' : value.matched ? `${rate(value.passRate)} (${value.pass}/${value.matched})` : value.status);
    row(`  ${item.id}`.slice(0, 35), cell(item), cell(other));
  }

  lines.push('', `G1 credits/session ${percent(gates.g1.target)} (min ${gates.g1.minSessions} sessions per window): ${gates.g1.verdict}${gates.g1.unclear ? ' (unclear)' : ''}${gates.g1.reason ? `; ${gates.g1.reason}` : ''}`);
  if (gates.g1.note) lines.push(`  coverage: ${gates.g1.note}`);
  for (const unit of gates.g1.units) lines.push(`  ${unit.unit}: ${unit.verdict}${unit.pct !== null ? ` (${percent(unit.pct)})` : ''}, sessions ${unit.beforeSessions} -> ${unit.afterSessions}${unit.reason ? `; ${unit.reason}` : ''}`);
  lines.push(`G2 replay pass rate not lower: ${gates.g2.verdict} (${rate(gates.g2.beforePassRate)} -> ${rate(gates.g2.afterPassRate)})${gates.g2.reason ? `; ${gates.g2.reason}` : ''}`);
  for (const item of gates.g2.regressions) lines.push(`  regression ${item.id}: ${item.reason}${item.significant === false && !/noise/.test(item.reason) ? ' (within noise)' : ''}`);
  if (gates.g2.lostEvidence.length > 0) lines.push(`  lost evidence: ${gates.g2.lostEvidence.join(', ')}`);
  const led = result.likeForLike.coordinatorLed.before;
  if (led.coordinator > 0) lines.push(`Before window: ${led.coordinator} of ${led.sessions} session(s) were already led by the coordinator; if that was Cairn's, pick an earlier split.`);
  lines.push('Cost is alert-only (D53): exit 0, unless --strict and G2 is not met.');

  const words = result.currentWords;
  if (words) {
    lines.push('', `Always-loaded words (${words.note}): ${words.harnesses.map((item) => (item.error ? `${item.harness} not measured (${item.error})` : `${item.harness} ${item.words}/${item.limit} ${item.status}`)).join('; ')}`);
  }

  const { skipped } = result;
  const transcriptLine = (label, item, file) => `  ${label}: ${item.skippedBeforeWindow} last written before the before window, ${item.missingEvents} without ${file}, `
    + `${item.unreadable.length} unreadable, ${item.malformedLines} malformed line(s), ${item.unattributedTools} tool call(s) before any user message, ${item.toolsWithoutResult ?? 0} without a recorded result, ${item.duplicateTurns} turn(s) copied by forked sessions${item.exists ? '' : ` (root not found: ${item.root})`}`;
  lines.push('', 'Skipped and excluded:');
  lines.push(transcriptLine('transcripts', skipped.transcripts, 'events.jsonl'));
  if (skipped.kiroTranscripts) {
    const unmapped = Object.entries(skipped.kiroTranscripts.unmappedTools).map(([name, count]) => `${name} ${count}`);
    lines.push(`${transcriptLine('kiro transcripts', skipped.kiroTranscripts, 'messages.jsonl')}, ${skipped.kiroTranscripts.cliSessionsSkipped} Kiro CLI session(s) not read, `
      + `${skipped.kiroTranscripts.refusedHandoffs ?? 0} refused hand-off(s) not counted, ${skipped.kiroTranscripts.subagentSessions ?? 0} sub-agent session(s) (${skipped.kiroTranscripts.subagentSessionsUnlinked ?? 0} without a parent session read, kept as sessions), `
      + `${unmapped.length} unmapped tool name(s)${unmapped.length ? `: ${unmapped.join(', ')}` : ''}`);
  }
  if (skipped.claudeTranscripts) {
    const item = skipped.claudeTranscripts;
    const unmapped = Object.entries(item.unmappedTools).map(([name, count]) => `${name} ${count}`);
    lines.push(`${transcriptLine('claude code transcripts', item, '<session>.jsonl')}, ${item.subagentRuns} sub-agent run(s) attached, ${item.orphanSubagents} sub-agent run(s) without a known dispatch (not replayed), `
      + `${unmapped.length} unmapped tool name(s)${unmapped.length ? `: ${unmapped.join(', ')}` : ''}`);
  }
  lines.push(`  ledger: ${skipped.ledger.exists ? `${skipped.ledger.rows} row(s), ${skipped.ledger.invalidRows} invalid` : `not found at ${skipped.ledger.path}`}`);
  lines.push(`  sessions outside both windows: ${skipped.excludedByWindow.count}`);
  if (skipped.noStartTime.length > 0) lines.push(`  sessions without a start time: ${skipped.noStartTime.length}${listed(skipped.noStartTime)}`);
  for (const name of ['before', 'after']) {
    const gap = result[name].gaps;
    lines.push(`  ${name}: ${gap.transcriptWithoutLedger.length} transcript(s) without ledger rows${listed(gap.transcriptWithoutLedger)}`);
    lines.push(`  ${name}: ${gap.zeroUsage.length} zero-usage transcript(s) without ledger rows (shutdown totals all 0, out of the ledger coverage)${listed(gap.zeroUsage)}`);
    lines.push(`  ${name}: ${gap.ledgerWithoutTranscript.length} ledger session(s) without transcript${listed(gap.ledgerWithoutTranscript)}`);
    lines.push(`  ${name}: ${gap.ledgerNoTranscriptReader.length} ledger session(s) from a harness without transcript reader or not read (credits counted, no dispatch or replay data)${listed(gap.ledgerNoTranscriptReader)}`);
  }
  for (const harness of skipped.harnesses.filter((item) => item.status !== 'supported' || item.read === false)) {
    lines.push(`  ${harness.harness}: ${harness.status}${harness.read === false ? ', not read' : ''}${harness.detected ? ' (detected)' : ' (not found)'}: ${harness.reason}`);
  }
  if (file) lines.push('', `Report: ${file}`);
  return lines.join('\n');
}
