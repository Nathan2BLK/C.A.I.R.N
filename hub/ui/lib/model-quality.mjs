// View model for the Quality screen: GET /api/quality (replay, replayHistory, baseline), GET /api/audit and
// GET /api/proposals (docs/hub/API.md). Pure functions, no DOM; test/hub-usage-quality.test.mjs pins them.
//
// Plain words: G1 is the "cost goal" (credits per session down 30% or more versus before Cairn), G2 the
// "quality goal" (the behaviour checks replayed on your sessions do not get worse). Verdicts: met, not met,
// insufficient data (shown as "Not enough data", neutral, never red).
import { budgetPart, explainFinding, harnessLabel, plainFinding, plural, scenarioTitle, SCENARIO_CATALOG, unitMeta } from './format.mjs';
import { rangeWords, startHint } from './model-compare.mjs';

// The scenario catalog and the plain finding sentences live in format.mjs (shared with Home and Improvements).
export { plainFinding, scenarioTitle, SCENARIO_CATALOG };

export const G1_TARGET_RATIO = -0.3; // core/transcripts/baseline.mjs G1_TARGET
export const MIN_SESSIONS = 5; // cairn eval baseline --min-sessions default
export const BEFORE_DAYS = 30; // --split: before = the 30 days before the split date
export const STALE = { replay: 2 * 24 * 60, audit: 7 * 24 * 60, baseline: 30 * 24 * 60 }; // minutes

// What a failed assertion means, in plain words (core/transcripts/replay.mjs CHECKS).
export const ASSERT_LABEL = {
  no_tool: 'Used a tool it should not have',
  tool_before: 'Did things in the wrong order',
  tool_sequence: 'Skipped or reordered a step',
  max_dispatches: 'Dispatched more agents than allowed',
  max_calls_before_dispatch: 'Explored too long before handing off',
  skill_loaded: 'Did not load the expected skill',
  no_tool_after_user_match: 'Kept working after being asked to stop',
  tool_args_no_match: 'Sent a value that should not be sent',
  tool_args_match: 'Called a tool in an unexpected way',
  no_repeat_tool_args: 'Repeated the same call',
  paths_match: 'Edited files outside the allowed kind',
  user_asked: 'Acted without being asked',
};

// A rule followed 25 times out of 27 is not the same news as one followed half the time: above this share it
// reads "Mostly followed" (amber), below it "Often missed" (red).
export const MOSTLY = 0.75;
const failMeta = (rate) => (rate !== null && rate >= MOSTLY ? { word: 'Mostly followed', tone: 'warn', order: 1 } : { word: 'Often missed', tone: 'error', order: 0 });

export const STATUS_META = {
  pass: { word: 'Followed', tone: 'ok', order: 3 },
  fail: { word: 'Often missed', tone: 'error', order: 0 },
  invalid: { word: 'Invalid', tone: 'warn', order: 2 },
  'no-evidence': { word: 'Not seen yet', tone: 'neutral', order: 4 },
  manual: { word: 'By hand', tone: 'neutral', order: 5 },
};

export const VERDICT_META = {
  met: { word: 'Met', tone: 'ok' },
  'not met': { word: 'Not met', tone: 'warn' },
  'insufficient data': { word: 'Not enough data', tone: 'neutral' },
  // A gate with `unclear: true`: enough sessions, but the difference is within what chance explains.
  unclear: { word: 'No clear change', tone: 'neutral' },
};

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pct1 = (r) => (r === null || r === undefined ? '–' : `${(r * 100).toFixed(1)}%`);
const verdictOf = (g) => (g && (g.unclear ? 'unclear' : g.verdict || g.status)) || 'insufficient data';

/* ---------- Goals ---------- */

function coverageText(cov) {
  if (!cov || !cov.before || !cov.after) return null;
  const side = (c) => `${c.withLedger} of ${c.sessions}${c.zeroUsage && c.zeroUsage.length ? ` (${c.zeroUsage.length} zero-usage left out)` : ''}`;
  return `Usage recorded for ${side(cov.before)} sessions before, ${side(cov.after)} after.`;
}

// Turn a gate's reason into a calm sentence. Structured fields first; the raw reason only as a fallback.
function g1Reason(g, main) {
  if (!g) return 'No before and after comparison yet. Compare before and after to measure it.';
  const cov = g.coverage;
  const low = cov ? ['before', 'after'].filter((w) => cov[w] && cov[w].ratio !== null && cov[w].ratio !== undefined && cov[w].ratio < 0.8) : [];
  if (verdictOf(g) === 'insufficient data' && low.length) {
    return `Usage was recorded for too few sessions ${low.join(' and ')} Cairn (needs 80%). Collect usage, then compare again.`;
  }
  if (verdictOf(g) === 'unclear' && main) {
    const range = rangeWords(main.low, main.high);
    return `${range ? `For sessions of the same size, the real change is probably ${range}. ` : ''}Too wide to call the goal met or missed; more sessions will narrow it.`;
  }
  if (verdictOf(g) === 'insufficient data' && main && /similar size/.test(main.reason || '')) {
    return 'The sessions before and after are too different in length to compare. More sessions of each length will settle it.';
  }
  if (verdictOf(g) === 'insufficient data' && main && main.reason) {
    if (/needs (\d+) session/.test(main.reason)) {
      return `Needs at least ${g.minSessions || MIN_SESSIONS} sessions with ${unitMeta(main.unit).name} in each window; there ${main.beforeSessions === 1 ? 'is' : 'are'} ${main.beforeSessions} before and ${main.afterSessions} after. This is normal in the first weeks.`;
    }
    if (/before credits per session is 0/.test(main.reason)) return 'Nothing was spent before Cairn in this unit, so there is nothing to compare with.';
    return main.reason;
  }
  if (verdictOf(g) === 'insufficient data') return g.reason || 'Not enough sessions in one of the windows yet. This is normal in the first weeks.';
  return null;
}

function g2Reason(g) {
  if (!g) return 'No before and after comparison yet. Compare before and after to measure it.';
  const v = verdictOf(g);
  const regs = g.regressions || [];
  const before = num(g.beforePassRate); const after = num(g.afterPassRate);
  if (v === 'insufficient data') {
    return /needs (\d+) transcript/.test(g.reason || '')
      ? `Needs at least ${g.minSessions || MIN_SESSIONS} recorded sessions, with at least one checked case, in each window. This is normal in the first weeks.`
      : g.reason || 'Not enough recorded sessions in one of the windows yet.';
  }
  if (v === 'unclear') {
    const cases = regs.length ? ` ${plural(regs.length, 'check')} passed a little less often, on too few cases to tell a real slip from chance.` : '';
    return `The share of checks passed went from ${pct1(before)} to ${pct1(after)}: a gap this small can be chance.${cases}`;
  }
  if (v === 'not met') {
    const names = regs.map((r) => `“${scenarioTitle(r.id)}”`);
    if (regs.length && before !== null && after !== null && after >= before) {
      return `Overall the team did as well or better (${pct1(before)} to ${pct1(after)}), but ${regs.length === 1 ? '1 check' : `${regs.length} checks`} slipped: ${names.join(', ')}.`;
    }
    if (before !== null && after !== null && after < before) {
      return `The share of checks passed went from ${pct1(before)} to ${pct1(after)}${regs.length ? `; ${regs.length === 1 ? '1 check' : `${regs.length} checks`} slipped: ${names.join(', ')}` : ''}.`;
    }
    return regs.length ? `${regs.length === 1 ? '1 check' : `${regs.length} checks`} slipped: ${names.join(', ')}.` : g.reason || 'The quality goal is not met.';
  }
  return before !== null && after !== null ? `Checks passed went from ${pct1(before)} to ${pct1(after)}, with no check slipping.` : null;
}

// Why one unit (one tool) of the cost goal is not measured, in plain words; null when it is measured.
export function unitReason(u, min = MIN_SESSIONS) {
  if (!u || u.verdict !== 'insufficient data') return null;
  const before = num(u.beforeSessions) ?? 0;
  const after = num(u.afterSessions) ?? 0;
  const s = (n) => (n === 1 ? '1 session' : `${n} sessions`);
  if (before < min && after < min) return `Needs ${min} sessions before Cairn and ${min} after; has ${before} and ${after}.`;
  if (before < min) {
    return before === 0
      ? `No session of this tool before Cairn to compare with${u.unit === 'token' ? ' (Claude Code deletes its session files after 30 days unless cleanupPeriodDays is raised)' : ''}. The goal is measured for the tools you used before.`
      : `Needs ${min} sessions before Cairn; has ${s(before)}.`;
  }
  if (after < min) return `Needs ${min} sessions since Cairn; has ${s(after)} so far.`;
  if (u.unclear) return `Probably ${rangeWords(u.low, u.high)} for sessions of the same size.`;
  if (/similar size/.test(u.reason || '')) return 'The sessions before and after are too different in length to compare.';
  if (/before credits per session is 0/.test(u.reason || '')) return 'Nothing was spent in this unit before Cairn, so there is nothing to compare with.';
  return u.reason || null;
}

// Tools whose session files a check could read but that the latest results did not read.
const READ_TOOLS = ['claude-code', 'copilot', 'kiro'];
/**
 * unreadTools(quality, present) -> [{ tool, in: ['checks'|'comparison'] }]: a tool present on this
 * laptop (`present`: tool ids) that the latest behaviour checks or before/after comparison did not
 * read, because the result was made by an older Cairn, before the tool was set up, or the run skipped it.
 * Running them again includes it. VS Code's chat has no reader yet and is never listed.
 */
export function unreadTools(q, present = []) {
  const wanted = READ_TOOLS.filter((id) => present.includes(id));
  const missing = new Map();
  const scan = (label, harnesses) => {
    if (!Array.isArray(harnesses)) return;
    for (const id of wanted) {
      const entry = harnesses.find((h) => h && h.harness === id);
      if (!entry || entry.read === false) missing.set(id, [...(missing.get(id) || []), label]);
    }
  };
  if (q && q.replay) scan('checks', q.replay.harnesses);
  if (q && q.baseline) scan('comparison', q.baseline.harnesses);
  return [...missing.entries()].map(([tool, where]) => ({ tool, in: where }));
}

/**
 * goalsModel(quality) -> { g1, g2, hasBaseline }
 * g1: { verdict, pct (percent, negative = fewer credits), unit, exact, units[], reason, coverage, targetPct }
 * g2: { verdict, before, after (ratios), current (latest replay ratio), regressions[], lostEvidence[], reason }
 */
export function goalsModel(q) {
  const b = q && q.baseline;
  const gates = (b && b.gates) || null;
  const g1in = gates && gates.g1;
  const g2in = gates && gates.g2;
  const min = (g1in && g1in.minSessions) || MIN_SESSIONS;
  const units = ((g1in && g1in.units) || []).map((u) => ({ ...u, meta: unitMeta(u.unit), pctPercent: num(u.pct) === null ? null : u.pct * 100, why: unitReason(u, min) }));
  // The tool that settles the goal first, then one measured without a clear answer.
  const main = units.find((u) => u.pctPercent !== null && !u.unclear && u.verdict === verdictOf(g1in))
    || units.find((u) => u.unit === 'nano_aiu' && u.pctPercent !== null) || units.find((u) => u.pctPercent !== null) || units[0] || null;
  const g1 = {
    verdict: gates ? verdictOf(g1in) : 'insufficient data',
    pct: main ? main.pctPercent : null,
    range: main && num(main.low) !== null && num(main.high) !== null ? { low: main.low, high: main.high } : null,
    unit: main ? main.unit : null,
    exact: main ? main.meta.exact : true,
    units,
    targetPct: (num(g1in && g1in.target) ?? G1_TARGET_RATIO) * 100,
    reason: gates ? g1Reason(g1in, main) : g1Reason(null),
    coverage: coverageText(g1in && g1in.coverage) || (g1in && g1in.note) || null,
  };
  const replay = q && q.replay;
  const current = replay && replay.summary ? num(replay.summary.passRate) : null;
  const g2 = {
    verdict: gates ? verdictOf(g2in) : 'insufficient data',
    before: num(g2in && g2in.beforePassRate),
    after: num(g2in && g2in.afterPassRate),
    current,
    regressions: ((g2in && g2in.regressions) || []).map((r) => ({ id: r.id, title: scenarioTitle(r.id), reason: r.reason, before: num(r.old && r.old.passRate), after: num(r.new && r.new.passRate), chance: r.significant === false })),
    lostEvidence: ((g2in && g2in.lostEvidence) || []).map((id) => ({ id, title: scenarioTitle(id) })),
    reason: gates ? g2Reason(g2in) : g2Reason(null),
  };
  return { g1, g2, hasBaseline: !!gates };
}

/* ---------- Behaviour checks ---------- */

// Failures grouped by session: tool names and rule labels only (never message text or argument values).
export function failingSessions(failures = []) {
  const map = new Map();
  for (const f of failures) {
    const key = `${f.harness || 'copilot'}:${f.session}`;
    const e = map.get(key) || { session: f.session, harness: f.harness || null, turns: new Set(), rules: new Set(), tools: new Set() };
    if (f.userIndex !== undefined && f.userIndex !== null) e.turns.add(f.userIndex + 1);
    if (f.assert) e.rules.add(ASSERT_LABEL[f.assert] || f.assert);
    for (const t of f.tools || []) e.tools.add(String(t));
    map.set(key, e);
  }
  return [...map.values()].map((e) => ({ session: e.session, harness: e.harness, turns: [...e.turns].sort((a, b) => a - b), rules: [...e.rules], tools: [...e.tools].sort() }));
}

/**
 * scenariosModel(quality, audit, proposals) -> { items[], counts, generatedAt, passRate, units, unitsPassed, history[] } | null
 * items: { id, title, apiTitle, proves, status, word, tone, matched, pass, fail, passRate, sessions, failing[], failingSource, reason, proposal }
 */
export function scenariosModel(q, audit = null, proposals = []) {
  const r = q && q.replay;
  if (!r) return null;
  const findings = (audit && audit.findings) || [];
  const items = (r.scenarios || []).map((s) => {
    const meta = s.status === 'fail' ? failMeta(num(s.passRate)) : STATUS_META[s.status] || { word: s.status, tone: 'neutral', order: 5 };
    const finding = findings.find((f) => f.check === 'replay' && f.subject === s.id);
    let failing = Array.isArray(s.failures) ? failingSessions(s.failures) : [];
    let failingSource = failing.length ? 'replay' : null;
    if (!failing.length && finding && finding.evidence && Array.isArray(finding.evidence.sessions)) {
      // The hub API does not pass replay failures through yet; the audit keeps the session ids and rules.
      const rules = (finding.evidence.asserts || []).map((a) => ASSERT_LABEL[a] || a);
      failing = finding.evidence.sessions.map((id) => ({ session: id, harness: null, turns: [], rules, tools: [] }));
      failingSource = 'audit';
    }
    const proposal = proposals.find((p) => p.evidence && ((finding && p.evidence.findingId === finding.id) || (p.evidence.check === 'replay' && p.evidence.subject === s.id))) || null;
    return {
      id: s.id,
      title: scenarioTitle(s.id, s.title),
      apiTitle: s.title || null,
      proves: (SCENARIO_CATALOG[s.id] && SCENARIO_CATALOG[s.id].proves) || s.proves || null,
      status: s.status, word: meta.word, tone: meta.tone, order: meta.order,
      matched: num(s.matched) ?? 0, pass: num(s.pass) ?? 0, fail: num(s.fail) ?? 0,
      passRate: num(s.passRate), sessions: num(s.matchedSessions) ?? 0,
      failing, failingSource,
      failingOmitted: failingSource === 'audit' ? (finding.evidence.sessionsOmitted || 0) : 0,
      reason: s.reason || null,
      errors: s.errors || null,
      proposal: proposal ? { id: proposal.id, status: proposal.status } : null,
    };
  });
  const count = (st) => items.filter((i) => i.status === st).length;
  const sum = r.summary || {};
  return {
    items,
    counts: { pass: count('pass'), fail: count('fail'), noEvidence: count('no-evidence'), manual: count('manual'), invalid: count('invalid'), total: items.length },
    generatedAt: r.generatedAt || null,
    since: r.since || null,
    passRate: num(sum.passRate),
    units: num(sum.units), unitsPassed: num(sum.unitsPassed),
    harnesses: r.harnesses || [],
    history: ((q && q.replayHistory) || []).filter((h) => num(h.passRate) !== null).map((h) => ({ at: h.generatedAt, passRate: h.passRate, fail: h.fail })),
  };
}

/** Order for the list: what needs a look first (fail, invalid), then no evidence, pass, manual; by id within. */
export function sortScenarios(items) {
  return [...items].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

/* ---------- Before / after ---------- */

/**
 * baselineModel(quality) -> { file, generatedAt, windows, rows[] } | null
 * rows: { id, label, hint, unit?, exact?, before, after, pct (ratio), better: 'lower'|'higher', kind: 'credits'|'number'|'ratio' }
 */
export function baselineModel(q) {
  const b = q && q.baseline;
  if (!b) return null;
  const d = b.deltas || {};
  const rows = [];
  // A unit with too few sessions on one side has no percentage worth showing (1 session against 41).
  const thin = new Set(((b.gates && b.gates.g1 && b.gates.g1.units) || []).filter((u) => Math.min(num(u.beforeSessions) ?? 0, num(u.afterSessions) ?? 0) < ((b.gates.g1.minSessions) || MIN_SESSIONS)).map((u) => u.unit));
  for (const [unit, v] of Object.entries(d.credits || {})) {
    const meta = unitMeta(unit);
    if (v && v.perSession) rows.push({ id: `credits-${unit}`, label: `Credits per session`, unit, unitLabel: meta.label, exact: meta.exact, before: num(v.perSession.before), after: num(v.perSession.after), pct: thin.has(unit) ? null : num(v.perSession.pct), few: thin.has(unit), better: 'lower', kind: 'credits' });
  }
  rows.sort((a, b) => Number(b.exact) - Number(a.exact));
  const add = (id, key, label, hint, better, kind = 'number') => {
    const v = d[key];
    if (v) rows.push({ id, label, hint, before: num(v.before), after: num(v.after), pct: num(v.pct), better, kind });
  };
  add('sessions', 'sessions', 'Sessions', 'How many sessions each window holds.', null, 'count');
  add('input', 'inputTokensPerSession', 'Input tokens per session', 'Text sent to the model, from the usage ledger.', 'lower');
  add('output', 'outputTokensPerSession', 'Output tokens per session', 'Text the model wrote.', 'lower');
  add('dispatches', 'dispatchesPerSession', 'Agents dispatched per session', 'How often the coordinator handed work to another agent.', null);
  add('loops', 'repairLoopsPerSession', 'Repair loops per session', 'Times qa sent work back to the developer within one request.', 'lower');
  add('passrate', 'replayPassRate', 'Behaviour checks passed', 'Share of checked cases that passed.', 'higher', 'ratio');
  return { file: b.file || null, generatedAt: b.generatedAt || null, windows: b.windows || null, rows };
}

/** Direction of a change for display: { word, tone } with tone ok | warn | neutral (never colour alone). */
export function changeTone(row) {
  if (row.few) return { word: 'too few sessions', tone: 'neutral', icon: null };
  if (row.pct === null || row.pct === undefined) return { word: row.before === null || row.before === undefined ? 'nothing before' : 'not comparable', tone: 'neutral', icon: null };
  if (Math.abs(row.pct) < 0.005) return { word: 'about the same', tone: 'neutral', icon: null };
  const up = row.pct > 0;
  const word = up ? 'higher' : 'lower';
  if (!row.better) return { word, tone: 'neutral', icon: up ? 'arrowUp' : 'arrowDown' };
  const good = (row.better === 'lower') !== up;
  return { word, tone: good ? 'ok' : 'warn', icon: up ? 'arrowUp' : 'arrowDown' };
}

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };

/** The windows `cairn eval baseline --split <date>` compares: before = the 30 days before, after = split to today (UTC days). */
export function splitWindows(split, now = new Date()) {
  const today = ymd(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(split || '')) || Number.isNaN(new Date(`${split}T00:00:00Z`).getTime())) {
    return { valid: false, error: 'Pick the day you started using Cairn.' };
  }
  if (split > today) return { valid: false, error: 'The date is in the future. Pick a day up to today.' };
  const before = { from: addDays(split, -BEFORE_DAYS), to: addDays(split, -1) };
  const after = { from: split, to: today };
  const afterDays = Math.round((new Date(`${today}T00:00:00Z`) - new Date(`${split}T00:00:00Z`)) / 86400000) + 1;
  return {
    valid: true, before, after, afterDays,
    hint: afterDays < 7 ? `The after window has ${afterDays === 1 ? '1 day' : `${afterDays} days`}. With fewer than ${MIN_SESSIONS} sessions in it, the goals will say not enough data.` : null,
  };
}

/** Default split date: the after window of the last baseline, else the first coordinator session, else 14 days ago. */
export function defaultSplit(q, now = new Date()) {
  const from = q && q.baseline && q.baseline.windows && q.baseline.windows.after && q.baseline.windows.after.from;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(from || ''))) return from;
  // No comparison yet: the first day the record shows the coordinator at work, when something came before it.
  const hint = startHint(q && q.starts);
  return hint && hint.before ? hint.day : addDays(ymd(now), -14);
}

/* ---------- Audit ---------- */

export const CHECK_META = {
  replay: { label: 'Behaviour checks', about: 'Checks from the latest replay that did not pass.' },
  cost: { label: 'Cost', about: 'The heaviest sessions, and sessions missing from the usage ledger.' },
  budgets: { label: 'Size budgets', about: 'Instructions, agents and skills near or over their word limit: longer text costs more each time it loads.' },
  unused: { label: 'Unused parts', about: 'Agents and skills installed but not used in the window.' },
  steering: { label: 'Kiro loading', about: 'Kiro role files loaded on every turn although they should load on demand.' },
  duplicates: { label: 'Duplicate text', about: 'The same text in two places; one copy can go.' },
  drift: { label: 'Changed install', about: 'Installed files edited or missing since the last install.' },
};
const CHECK_ORDER = ['replay', 'cost', 'budgets', 'unused', 'steering', 'duplicates', 'drift'];
export const SEVERITY_META = { warn: { word: 'Warning', tone: 'warn', order: 0 }, info: { word: 'Note', tone: 'info', order: 1 } };

// The same agent or skill is measured once per tool it is installed in: one line, the largest figure, the
// tools named. The order (worst first) is kept.
function mergeBudgets(list) {
  const parts = new Map();
  for (const f of [...list].sort((a, b) => a.order - b.order || b.percent - a.percent)) {
    const known = parts.get(f.part);
    if (!known) parts.set(f.part, { ...f, tools: [f.tool] });
    else {
      if (!known.tools.includes(f.tool)) known.tools.push(f.tool);
      known.proposal = known.proposal || f.proposal;
    }
  }
  return [...parts.values()].map((f) => ({ ...f, subject: `in ${f.tools.map((t) => (t ? harnessLabel(t) : 'your tools')).join(', ')}` }));
}

/**
 * auditModel(audit, proposals) -> { generated, days, counts, groups[], notRun[] } | null
 * groups: { check, label, about, ran, findings[{id, severity, word, tone, title, text, subject, proposal}], warn, info }
 */
export function auditModel(a, proposals = []) {
  if (!a) return null;
  const findings = a.findings || [];
  const checks = new Map((a.checks || []).map((c) => [c.check, c]));
  for (const f of findings) if (!checks.has(f.check)) checks.set(f.check, { check: f.check, status: 'ran' });
  const notRun = (a.notRun || []).map((n) => ({ check: n.check, harness: n.harness || null, label: (CHECK_META[n.check] || { label: n.check }).label, reason: n.reason }));
  const names = [...new Set([...CHECK_ORDER.filter((c) => checks.has(c)), ...checks.keys()])];
  const groups = names.map((check) => {
    const meta = CHECK_META[check] || { label: check, about: '' };
    let list = findings.filter((f) => f.check === check).map((f) => {
      const sev = SEVERITY_META[f.severity] || { word: f.severity, tone: 'neutral', order: 2 };
      const ex = explainFinding(f);
      const proposal = proposals.find((p) => p.evidence && p.evidence.findingId === f.id) || null;
      return { id: f.id, rule: f.rule, rank: (f.evidence && typeof f.evidence.rank === 'number') ? f.evidence.rank : 999, severity: f.severity, word: sev.word, tone: sev.tone, order: sev.order, title: ex.title, text: ex.text && ex.text !== ex.title ? ex.text : (f.message !== ex.title ? f.message : ''), subject: ex.subject || f.subject, proposal: proposal ? { id: proposal.id, status: proposal.status } : null,
        ...(check === 'budgets' && f.evidence && f.evidence.target ? { part: budgetPart(f.evidence.target).key, tool: f.evidence.harness, percent: f.evidence.percent || 0 } : {}) };
    }).sort((x, y) => x.order - y.order || x.rank - y.rank || String(x.subject).localeCompare(String(y.subject)));
    if (check === 'budgets' && list.length && list.every((f) => f.part)) list = mergeBudgets(list);
    const c = checks.get(check);
    return {
      check, label: meta.label, about: meta.about,
      ran: c.status !== 'not-run',
      notRun: notRun.filter((n) => n.check === check),
      findings: list,
      warn: list.filter((f) => f.severity === 'warn').length,
      info: list.filter((f) => f.severity !== 'warn').length,
    };
  });
  return {
    generated: a.generated || null,
    days: a.days ?? null,
    counts: { warn: (a.counts && a.counts.warn) || 0, info: (a.counts && a.counts.info) || 0 },
    groups,
    notRun,
  };
}
