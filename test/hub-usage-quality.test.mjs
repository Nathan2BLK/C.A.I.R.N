// View models of the hub Usage and Quality screens (hub/ui/lib/model-usage.mjs, model-quality.mjs).
// They hold the product rules the screens rely on: units never mixed, AIU from nano_aiu, exact vs estimated,
// zero-usage sessions labelled, gate verdicts and their plain reasons, nothing dropped silently.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { usageModel, dailySeries, sortSessions, classifyNotes, coverageFromAudit } from '../hub/ui/lib/model-usage.mjs';
import { goalsModel, scenariosModel, baselineModel, auditModel, splitWindows, changeTone, failingSessions, sortScenarios, SCENARIO_CATALOG } from '../hub/ui/lib/model-quality.mjs';

const NOW = new Date('2026-12-08T10:00:00Z');
const mock = (name) => JSON.parse(readFileSync(new URL(`../hub/ui/mock/${name}.json`, import.meta.url), 'utf8')
  .replace(/"@(now|day|monday|at)\([^)]*\)"/g, '"2026-12-07T10:00:00.000Z"'));

const usageData = {
  days: 7, since: '2026-12-01T10:00:00.000Z',
  ledger: { path: '~/.cairn/usage/ledger.jsonl', exists: true, rows: 50, invalidRows: 2, updated: '2026-12-06T08:00:00.000Z' },
  units: { credit: { total: 3, exact: true }, nano_aiu: { total: 30e9, exact: true } },
  byDay: [{ key: '2026-12-05', rows: 10, cost: { nano_aiu: 10e9 } }, { key: '2026-12-08', rows: 40, cost: { nano_aiu: 20e9, credit: 3 } }],
  byModel: [{ key: 'm', rows: 50, cost: { nano_aiu: 30e9 } }],
  byTool: [{ key: 'copilot', rows: 40, cost: { nano_aiu: 30e9 } }, { key: 'kiro', rows: 10, cost: { credit: 3 } }],
  sessions: [
    { harness: 'copilot', session: 'a', start: '2026-12-08T09:00:00Z', agent: 'coordinator', dispatches: 4, turns: 9, cost: { nano_aiu: 20e9 }, precision: 'exact', rows: 30,
      calls: [
        { order: 1, agent: 'developer', ts: '2026-12-08T09:00:01Z', sub: false, ok: true, model: 'claude-sonnet-5.5', tokens: 4000, toolCalls: 3, durationMs: 4000, durationExact: true, aiuNano: 1e9 },
        { order: 2, agent: 'developer', ts: '2026-12-08T09:01:00Z', sub: false, ok: false, model: 'claude-sonnet-5.5', tokens: 2000, toolCalls: 1, durationMs: 1000, durationExact: true, aiuNano: 0.5e9 },
        { order: 3, agent: 'qa', ts: '2026-12-08T09:02:00Z', sub: false, ok: null, model: null, tokens: null, toolCalls: null, durationMs: null, durationExact: false, aiuNano: null },
      ],
      callsOmitted: 1 },
    { harness: 'copilot', session: 'b', start: '2026-12-05T09:00:00Z', agent: null, dispatches: null, turns: null, cost: { nano_aiu: 10e9 }, precision: 'exact', rows: 10 },
    { harness: 'copilot', session: 'z', start: '2026-12-04T09:00:00Z', agent: 'planner', dispatches: 0, turns: 1, cost: { nano_aiu: 0 }, precision: 'exact', rows: 1 },
    { harness: 'kiro', session: 'sess_k', start: '2026-12-08T08:00:00Z', agent: 'developer', dispatches: 2, turns: 5, cost: { credit: 3 }, precision: 'exact', rows: 10 },
  ],
  sessionCount: 4,
};

test('usage model: units stay apart, exact unit first, AIU per session over sessions that used it', () => {
  const m = usageModel(usageData, { requestedDays: 7, now: NOW, notes: [] });
  assert.deepEqual(m.units.map((u) => [u.unit, u.label, u.exact]), [['nano_aiu', 'AIU', true], ['credit', 'Kiro credits', true]]);
  assert.equal(m.units[0].perSession, 10e9, '30 AIU over the 3 Copilot sessions');
  assert.equal(m.units[1].perSession, 3, 'Kiro credits over the 1 Kiro session');
  assert.equal(m.dispatches.total, 6); assert.equal(m.dispatches.unknown, 1);
  assert.equal(m.sessions.find((s) => s.id === 'z').zero, true, 'zero-usage session is labelled, not dropped');
  assert.equal(m.sessions.length, 4);
  assert.equal(m.byTool.find((t) => t.key === 'kiro').values[0].meta.exact, true, 'Kiro credits are exact (confirmed by test)');
  assert.ok(m.ledger.stale, 'ledger older than a day is stale');
  assert.ok(m.alerts.some((a) => a.id === 'stale' && a.action === 'collect'));
  assert.equal(m.rangeMismatch, false);
});

test('usage model: per hand-off detail carries order, agent, outcome, model, tokens, duration and exact aiu, and aggregates honestly by agent', () => {
  const m = usageModel(usageData, { requestedDays: 7, now: NOW, notes: [] });
  const a = m.sessions.find((s) => s.id === 'a');
  assert.equal(a.calls.length, 3);
  assert.equal(a.callsOmitted, 1);
  assert.deepEqual(a.calls.map((c) => c.agentLabel), ['Developer', 'Developer', 'QA']);
  const developer = a.callsAgg.find((g) => g.agent === 'developer');
  assert.equal(developer.count, 2);
  assert.equal(developer.ok, 1); assert.equal(developer.failed, 1);
  assert.equal(developer.timed, 2); assert.equal(developer.durationMs, 5000, 'both developer calls had a recorded duration');
  assert.equal(developer.tokenCalls, 2); assert.equal(developer.tokens, 6000);
  assert.equal(developer.aiuCalls, 2); assert.equal(developer.aiuNano, 1.5e9, 'exact aiu summed only over the calls that carried it');
  const qa = a.callsAgg.find((g) => g.agent === 'qa');
  assert.equal(qa.timed, 0, 'qa call never completed: no duration guessed');
  assert.equal(qa.aiuCalls, 0, 'no aiu invented for a call Copilot never recorded it for');
  // A session without per-call detail (dispatches known from the summary, calls not) is still safe to render.
  const b = m.sessions.find((s) => s.id === 'b');
  assert.deepEqual(b.calls, []);
  assert.equal(b.callsOmitted, 0);
});

test('usage model: the day series fills the window and keeps every API day', () => {
  const s = dailySeries(usageData.byDay, 7, NOW);
  assert.equal(s.length, 7);
  assert.equal(s[s.length - 1].day, '2026-12-08');
  assert.equal(s.find((d) => d.day === '2026-12-05').cost.nano_aiu, 10e9);
  assert.equal(s.find((d) => d.day === '2026-12-03').recorded, false);
  assert.ok(dailySeries([{ key: '2026-11-01', rows: 1, cost: {} }], 7, NOW).some((d) => d.day === '2026-11-01'), 'an API day outside the window is kept');
});

test('usage model: credits sort within a unit, never across units', () => {
  const m = usageModel(usageData, { requestedDays: 7, now: NOW });
  const desc = sortSessions(m.sessions, 'credits', 'desc', m.unitOrder).map((s) => s.id);
  assert.deepEqual(desc, ['a', 'b', 'z', 'sess_k'], 'AIU sessions by value first, then Kiro credits');
  const asc = sortSessions(m.sessions, 'credits', 'asc', m.unitOrder).map((s) => s.id);
  assert.deepEqual(asc, ['z', 'b', 'a', 'sess_k']);
  assert.deepEqual(sortSessions(m.sessions, 'agent', 'asc').map((s) => s.agent), ['coordinator', 'developer', 'planner', null], 'unknown agents last');
});

test('usage model: notes become alerts or stay listed; no ledger and no rows are empty states', () => {
  const notes = ['1 malformed or invalid ledger row(s) skipped', 'agent and dispatch counts need a session summary: run the collect action', 'native units are kept separate; no currency conversion is inferred', 'something new'];
  const { known, other } = classifyNotes(notes);
  assert.ok(known.invalid && known['no-summary'] && known.units);
  assert.deepEqual(other, ['something new']);
  const m = usageModel(usageData, { requestedDays: 7, now: NOW, notes });
  assert.deepEqual(m.notes, ['something new'], 'unknown server notes are shown verbatim');
  assert.ok(m.alerts.some((a) => a.id === 'invalid') && m.alerts.some((a) => a.id === 'summary'));
  assert.equal(usageModel({ ...usageData, ledger: { exists: false }, units: {}, sessions: [], byDay: [] }, { now: NOW }).empty, 'no-ledger');
  assert.equal(usageModel({ ...usageData, units: {}, sessions: [], byDay: [] }, { now: NOW }).empty, 'no-rows');
  assert.equal(usageModel({ ...usageData, days: 30 }, { requestedDays: 7, now: NOW }).rangeMismatch, true);
});

test('usage model: ledger coverage comes from the audit ledger-stale finding', () => {
  const c = coverageFromAudit(mock('audit').data);
  assert.equal(c.sessions, 48); assert.equal(c.withLedger, 47); assert.equal(c.withoutLedger, 1); assert.equal(c.zeroUsage.length, 1);
  assert.equal(coverageFromAudit({ checks: [{ check: 'cost', status: 'ran' }], findings: [] }).complete, true);
  assert.equal(coverageFromAudit(null), null);
  const m = usageModel(usageData, { now: NOW, audit: mock('audit').data });
  assert.ok(m.alerts.some((a) => a.id === 'coverage'));
});

test('quality model: goals from the baseline, pct as percent, plain reasons, neutral without data', () => {
  const q = mock('quality').data;
  const g = goalsModel(q);
  assert.equal(g.g1.verdict, 'met'); assert.equal(g.g1.unit, 'nano_aiu');
  assert.ok(Math.abs(g.g1.pct - -62.8) < 1e-9, 'ratio -0.628 shown as -62.8 percent');
  assert.equal(g.g1.targetPct, -30);
  assert.match(g.g1.coverage, /39 of 41/);
  assert.equal(g.g2.verdict, 'not met');
  assert.match(g.g2.reason, /as well or better .* 2 checks slipped/);
  const none = goalsModel({ replay: null, baseline: null });
  assert.equal(none.g1.verdict, 'insufficient data'); assert.equal(none.g2.verdict, 'insufficient data');
  assert.match(none.g1.reason, /Compare before and after/);
  const few = goalsModel({ baseline: { gates: { g1: { verdict: 'insufficient data', minSessions: 5, units: [{ unit: 'nano_aiu', verdict: 'insufficient data', beforeSessions: 2, afterSessions: 9, pct: null, reason: 'needs 5 session(s) with nano_aiu rows in each window' }] }, g2: { verdict: 'insufficient data', reason: 'needs 5 transcript session(s) and at least one evaluated replay unit in each window' } } } });
  assert.match(few.g1.reason, /at least 5 sessions with GitHub Copilot AIU in each window; there are 2 before and 9 after/);
  assert.match(few.g2.reason, /normal in the first weeks/);
  const low = goalsModel({ baseline: { gates: { g1: { verdict: 'insufficient data', coverage: { before: { sessions: 10, withLedger: 5, ratio: 0.5, zeroUsage: [] }, after: { sessions: 10, withLedger: 10, ratio: 1, zeroUsage: [] } }, units: [] } } } });
  assert.match(low.g1.reason, /too few sessions before Cairn \(needs 80%\)/);
});

test('quality model: the behaviour checks in plain words, failing sessions with tool names only, audit fallback', () => {
  const q = mock('quality').data;
  const a = mock('audit').data;
  const p = mock('proposals').data.proposals;
  const s = scenariosModel(q, a, p);
  assert.equal(s.items.length, 12);
  assert.equal(Object.keys(SCENARIO_CATALOG).length, 13);
  // Every shipped scenario has a plain title, and the catalog names no scenario that does not ship.
  const shipped = readdirSync(fileURLToPath(new URL('../evals/scenarios', import.meta.url))).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5));
  assert.deepEqual(Object.keys(SCENARIO_CATALOG).sort(), shipped.sort());
  const one = s.items.find((x) => x.id === '01-analysis-no-implement');
  assert.equal(one.title, SCENARIO_CATALOG['01-analysis-no-implement'].title);
  assert.equal(one.failingSource, 'replay');
  assert.deepEqual(one.failing.find((f) => f.session === '3f2a91c4-77e1').tools, ['create', 'edit']);
  assert.deepEqual(one.failing.find((f) => f.session === '3f2a91c4-77e1').turns, [3, 6], 'request numbers are 1-based');
  assert.equal(one.proposal.id, '20261208091914-e545eb0e', 'linked to its drafted improvement');
  assert.ok(!JSON.stringify(one.failing).includes('sample'), 'assertion detail text is not carried');
  assert.equal(sortScenarios(s.items)[0].status, 'fail');
  // Hub API without failures: session ids and rules come from the audit finding.
  const stripped = { ...q, replay: { ...q.replay, scenarios: q.replay.scenarios.map(({ failures, title, proves, ...x }) => x) } };
  const t = scenariosModel(stripped, a, p).items.find((x) => x.id === '08-ambiguous-ask-explores-first');
  assert.equal(t.failingSource, 'audit'); assert.deepEqual(t.failing.map((f) => f.session), ['9c04f3aa-5b21', 'd2e8f611-0a7c']);
  assert.ok(t.proves, 'plain proves sentence from the catalog when the API omits it');
  assert.equal(scenariosModel({ replay: null }), null);
  assert.deepEqual(failingSessions([{ session: 's', harness: 'kiro', userIndex: 0, assert: 'no_tool', tools: ['edit'] }])[0].rules, ['Used a tool it should not have']);
});

test('quality model: before and after rows, change tone in words, split windows', () => {
  const b = baselineModel(mock('quality').data);
  assert.equal(b.rows[0].id, 'credits-nano_aiu'); assert.equal(b.rows[0].exact, true);
  assert.deepEqual(changeTone(b.rows[0]), { word: 'lower', tone: 'ok', icon: 'arrowDown' });
  assert.equal(changeTone(b.rows.find((r) => r.id === 'passrate')).tone, 'ok');
  assert.equal(changeTone({ pct: 0.2, better: 'lower' }).tone, 'warn');
  assert.equal(changeTone({ pct: 0.2, better: null }).tone, 'neutral');
  assert.equal(baselineModel({ baseline: null }), null);
  const w = splitWindows('2026-12-01', NOW);
  assert.deepEqual(w.before, { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(w.after, { from: '2026-12-01', to: '2026-12-08' });
  assert.equal(w.afterDays, 8); assert.equal(w.hint, null);
  assert.match(splitWindows('2026-12-07', NOW).hint, /2 days/);
  assert.equal(splitWindows('2026-12-09', NOW).valid, false);
  assert.equal(splitWindows('', NOW).valid, false);
});

test('quality model: audit grouped by check, warnings first, not-run listed, proposals linked', () => {
  const m = auditModel(mock('audit').data, mock('proposals').data.proposals);
  assert.equal(m.groups[0].check, 'replay');
  const cost = m.groups.find((g) => g.check === 'cost');
  assert.equal(cost.findings[0].severity, 'warn');
  assert.equal(m.groups.find((g) => g.check === 'steering').ran, false);
  assert.equal(m.notRun[0].label, 'Kiro loading');
  assert.equal(m.groups.find((g) => g.check === 'budgets').findings[0].proposal.id, '20261208092201-7c1d9a42');
  assert.equal(auditModel(null), null);
  const real = auditModel({ generated: '2026-12-08T09:00:00Z', days: 30, checks: [{ check: 'cost', status: 'ran' }, { check: 'unused', status: 'ran' }], findings: [
    { id: 'c1', check: 'cost', rule: 'cost-hot-spot', severity: 'info', subject: 'kiro:sess_b9:credit', message: 'raw', evidence: { rank: 1, tool: 'kiro', session: 'sess_b9', unit: 'credit', cost: 0.3172, share: 37, dispatches: 0, turns: 1 } },
    { id: 'u1', check: 'unused', rule: 'skill-unused', severity: 'info', subject: 'skill:dev/feature', message: 'Skill "feature" (pack dev) was never loaded in 58 Copilot session(s) over 30 day(s).', evidence: { kind: 'skill', name: 'feature', days: 30 } } ] });
  const hot = real.groups.find((g) => g.check === 'cost').findings[0];
  assert.equal(hot.title, 'One Kiro session used 37% of the Kiro credits (#1)');
  assert.match(hot.text, /^0\.3 Kiro credits, exact, 1 turn/);
  assert.equal(real.groups.find((g) => g.check === 'unused').findings[0].title, 'Skill “feature” not used in 30 days');
});
