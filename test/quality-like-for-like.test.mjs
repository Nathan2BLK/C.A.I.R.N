import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compareUnit, judge, ledByCoordinator, median, sessionsOf, sizeBand, weeklyCost } from '../core/transcripts/like-for-like.mjs';
import { parseRange, runBaseline } from '../core/transcripts/baseline.mjs';
import { fillModels, kiroAgentModel } from '../core/usage/model-gaps.mjs';
import { sessionStarts, usageView } from '../core/hub/usage.mjs';
import { compareModel, rangeWords, readUnit, sideCounts, startHint } from '../hub/ui/lib/model-compare.mjs';
import { auditModel, baselineModel, changeTone, goalsModel, scenariosModel, splitWindows } from '../hub/ui/lib/model-quality.mjs';
import { budgetPart } from '../hub/ui/lib/format.mjs';
import { modelGapsText } from '../hub/ui/lib/model-usage.mjs';

const session = (cost, requests, extra = {}) => ({ tool: 'copilot', cost, requests, input: null, output: null, dispatches: null, start: new Date('2026-12-01T10:00:00Z'), ...extra });
const many = (n, cost, requests) => Array.from({ length: n }, (_, i) => session(cost * (0.9 + (i % 5) * 0.05), requests));

test('like for like: a new mix of long and short sessions is not a change of cost', () => {
  // Every session costs 10 per request on both sides; only the mix moves, so the plain average jumps.
  const before = [...many(20, 20, 2), ...many(5, 200, 20)];
  const after = [...many(5, 20, 2), ...many(20, 200, 20)];
  const result = compareUnit(before, after, { minSessions: 5 });
  assert.equal(result.status, 'compared');
  assert.ok(result.after.average > result.before.average * 2, 'the average says more than double');
  assert.ok(Math.abs(result.pct) < 0.05, `like for like says no change, got ${result.pct}`);
  assert.equal(result.direction, 'unclear');
});

test('like for like: one giant session does not decide, and its share is reported', () => {
  const after = [...many(20, 20, 2), session(5000, 2)];
  const result = compareUnit(many(20, 20, 2), after, { minSessions: 5 });
  assert.ok(Math.abs(result.pct) < 0.05);
  assert.ok(result.after.topShare > 0.9);
});

test('like for like: a real drop is found, deterministic, and one session against forty is never a percentage', () => {
  const drop = compareUnit(many(20, 20, 2), many(20, 10, 2), { minSessions: 5 });
  assert.equal(drop.direction, 'lower');
  assert.ok(Math.abs(drop.pct + 0.5) < 0.05);
  assert.deepEqual(drop, compareUnit(many(20, 20, 2), many(20, 10, 2), { minSessions: 5 }));
  const thin = compareUnit([session(0.2, 1)], many(41, 21, 5), { minSessions: 5 });
  assert.deepEqual([thin.status, thin.pct, thin.low], ['few', null, null]);
  const apart = compareUnit(many(10, 20, 2), many(10, 200, 20), { minSessions: 5 });
  assert.deepEqual([apart.status, apart.compared], ['few', { before: 0, after: 0 }], 'no size is held by both windows');
});

test('like for like: verdicts need the interval, sizes and weeks are cut as documented', () => {
  assert.equal(judge({ pct: -0.4, low: -0.5, high: -0.2 }, -0.3), 'met');
  assert.equal(judge({ pct: -0.4, low: -0.7, high: 0.1 }, -0.3), 'unclear');
  assert.equal(judge({ pct: 0.05, low: -0.35, high: 0.6 }, -0.3), 'unclear');
  assert.equal(judge({ pct: -0.1, low: -0.2, high: 0.1 }, -0.3), 'not met');
  assert.deepEqual([1, 3, 4, 10, 11, null].map(sizeBand), ['short', 'short', 'medium', 'medium', 'long', 'unsized']);
  assert.deepEqual([median([]), median([3, 1, 2]), median([4, 1, 2, 3])], [null, 2, 2.5]);
  const weeks = weeklyCost([session(10, 2, { start: new Date('2026-12-06T23:00:00Z') }), session(30, 3, { start: new Date('2026-12-14T01:00:00Z') })]);
  assert.deepEqual(weeks, [{ week: '2026-11-30', sessions: 1, perRequest: 5 }, { week: '2026-12-07', sessions: 0, perRequest: null }, { week: '2026-12-14', sessions: 1, perRequest: 10 }]);
});

test('like for like: tokens that were not recorded are unknown, and coordinator-led sessions are counted', () => {
  const entry = { tool: 'kiro', start: null, transcript: { agent: 'cairn-coordinator', turns: [{ origin: 'user' }, { origin: 'automation' }, { origin: 'user', duplicate: true }], dispatches: [] }, rows: [{ unit: 'credit', cost_native: 2, input_tokens: 0, output_tokens: 0 }, { unit: 'nano_aiu', cost_native: 9, input_tokens: 5 }] };
  assert.deepEqual(sessionsOf([entry], 'credit').map(({ cost, requests, input }) => [cost, requests, input]), [[2, 1, null]]);
  assert.deepEqual(ledByCoordinator([entry, { transcript: { agent: 'not-a-coordinator-helper' } }, { transcript: null }]), { sessions: 2, coordinator: 1 });
});

test('baseline: G1 reads like for like and says unclear; a pass-to-fail within noise leaves G2 not met but unclear', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-like-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = join(root, 'sessions');
  mkdirSync(join(root, 'scenarios'), { recursive: true });
  writeFileSync(join(root, 'scenarios', 's.json'), JSON.stringify({ id: 's', title: 'S', proves: 's', match: { user_message: 'analyze' }, assert: [{ type: 'no_tool', tools: ['edit'] }] }));
  const ledger = [];
  const costs = { b: [10, 200, 30, 90, 60, 15], a: [12, 25, 300, 40, 110, 70] };
  for (const [side, list] of Object.entries(costs)) {
    list.forEach((cost, i) => {
      const ts = `2026-11-${String((side === 'b' ? 1 : 11) + i).padStart(2, '0')}T10:00:00.000Z`;
      const id = `${side}${i}`;
      mkdirSync(join(sessions, id), { recursive: true });
      writeFileSync(join(sessions, id, 'events.jsonl'), [
        { type: 'session.start', data: { startTime: ts }, timestamp: ts }, { type: 'user.message', data: { content: 'analyze' }, timestamp: ts },
        { type: 'tool.execution_start', data: { toolName: side === 'a' && i === 0 ? 'edit' : 'view', toolCallId: 'c', arguments: { path: 'x' } }, timestamp: ts },
      ].map((event) => JSON.stringify(event)).join('\n'));
      ledger.push(JSON.stringify({ tool: 'copilot', session_id: id, ts, model: 'm', input_tokens: 1, output_tokens: 1, cached: 0, cost_native: cost, unit: 'nano_aiu' }));
    });
  }
  writeFileSync(join(root, 'ledger.jsonl'), ledger.join('\n'));
  const { gates, likeForLike } = runBaseline({
    before: parseRange('2026-11-01..2026-11-10', '--before'), after: parseRange('2026-11-11..2026-11-20', '--after'), sessionsDir: sessions, scenariosDir: join(root, 'scenarios'),
    ledgerPath: join(root, 'ledger.jsonl'), roots: { copilot: join(root, 'x'), kiro: join(root, 'x'), vscode: join(root, 'x') }, now: new Date('2026-12-07T00:00:00Z'),
  });
  assert.deepEqual([gates.g1.verdict, gates.g1.unclear], ['insufficient data', true]);
  assert.equal(likeForLike.units.nano_aiu.status, 'compared');
  assert.equal(gates.g2.verdict, 'not met', '--strict does not loosen');
  assert.equal(gates.g2.unclear, true);
  assert.equal(gates.g2.regressions[0].significant, false);
});

test('model gaps: a Kiro row without a model takes its agent’s own, from its runs then its file; the rest stays unknown', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-gaps-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'agents'));
  writeFileSync(join(root, 'agents', 'cairn-planner.json'), JSON.stringify({ name: 'cairn-planner', model: 'model-file' }));
  const kiroRoot = join(root, 'sessions');
  assert.equal(kiroAgentModel(kiroRoot, 'planner'), 'model-file');
  assert.equal(kiroAgentModel(kiroRoot, '../planner'), null);
  assert.equal(kiroAgentModel(kiroRoot, 'nobody'), null);
  const row = (session_id, ts, model, extra = {}) => ({ tool: 'kiro', session_id, ts, model, input_tokens: 0, output_tokens: 0, cached: 0, cost_native: 10, unit: 'credit', ...extra });
  const rows = [
    row('d1', '2026-12-01T10:00:00Z', 'model-old'), row('d2', '2026-12-10T10:00:00Z', 'model-new'),
    row('x1', '2026-12-09T10:00:00Z', 'unknown', { agent: 'developer' }), row('x2', '2026-12-09T10:00:00Z', 'unknown', { agent: 'planner' }),
    row('x3', '2026-12-09T10:00:00Z', 'unknown'), row('d2', '2026-12-10T11:00:00Z', 'unknown', { call_id: 'crew-bg:4' }),
  ];
  const summary = { sessions: { 'kiro:d1': { agent: 'developer' }, 'kiro:d2': { agent: 'developer' } } };
  const filled = fillModels(rows, { summary, modelOf: (agent) => kiroAgentModel(kiroRoot, agent) });
  assert.deepEqual(filled.rows.map(({ model }) => model), ['model-old', 'model-new', 'model-new', 'model-file', 'unknown', 'unknown']);
  assert.deepEqual(filled.gaps, { deduced: { rows: 2, cost: { credit: 20 } }, unknown: { rows: 2, cost: { credit: 20 } } });
  assert.equal(rows[2].model, 'unknown', 'the ledger rows are not changed');
  assert.match(modelGapsText(filled.gaps), /20\.0 Kiro credits came without a model name.*20\.0 Kiro credits stay without a model/);
  assert.equal(fillModels(rows.slice(0, 2)).gaps, null);
  assert.equal(modelGapsText(null), null);
  const { data } = usageView({ ledger: { rows, invalid: 0, exists: true, path: 'l' }, days: 30, now: new Date('2026-12-12T00:00:00Z'), summary, modelOf: () => null });
  assert.equal(data.byModel.find(({ key }) => key === 'model-new').cost.credit, 20);
  assert.equal(data.modelGaps.unknown.rows, 3);
});

test('start day: sessions per day without specialists, the first coordinator day, and enough on both sides or not', () => {
  const summary = { sessions: Object.fromEntries([
    ...Array.from({ length: 6 }, (_, i) => [`copilot:b${i}`, { harness: 'copilot', started: `2026-11-2${i}T10:00:00Z`, agent: null }]),
    ...Array.from({ length: 6 }, (_, i) => [`copilot:a${i}`, { harness: 'copilot', started: `2026-12-0${i + 1}T10:00:00Z`, agent: 'coordinator' }]),
    ['kiro:k', { harness: 'kiro', started: '2026-12-02T10:00:00Z', agent: 'coordinator' }],
    ['kiro:s', { harness: 'kiro', started: '2026-12-02T10:00:00Z', agent: 'qa', parent: 'k', subagent: true }],
  ]) };
  const starts = sessionStarts(summary);
  assert.equal(starts.firstCoordinator, '2026-12-01');
  assert.equal(starts.days.find(({ day }) => day === '2026-12-02').tools.kiro, 1);
  assert.equal(sessionStarts(summary, ['kiro']).days.some(({ tools }) => tools.kiro), false);
  assert.equal(sessionStarts(null), null);
  const counts = sideCounts(starts, splitWindows('2026-12-01', new Date('2026-12-08T10:00:00Z')));
  assert.deepEqual(counts.map(({ tool, before, after, enough }) => [tool, before, after, enough]), [['copilot', 6, 6, true], ['kiro', 0, 1, false]]);
  assert.match(startHint(starts).text, /after 6 sessions without it/);
  assert.match(startHint({ firstCoordinator: '2026-12-01', days: [] }).text, /no “before” left/);
});

test('quality screen: readings in words, thin units without a percentage, old reports still open', () => {
  assert.equal(rangeWords(-0.25, 0.48), 'between 25% lower and 48% higher');
  assert.equal(rangeWords(-0.5, -0.2), '20% to 50% lower');
  assert.equal(rangeWords(0.1, 0.3), '10% to 30% higher');
  const entry = compareUnit([session(0.2, 1)], many(41, 21, 5), { minSessions: 5 });
  assert.match(readUnit(entry).text, /there is 1 before and 41 after/);
  const baseline = { windows: { before: { from: '2026-11-01', to: '2026-11-30' }, after: { from: '2026-12-01', to: '2026-12-18' } },
    gates: { g1: { target: -0.3, minSessions: 5, verdict: 'insufficient data', unclear: true, units: [
      { unit: 'credit', verdict: 'insufficient data', beforeSessions: 1, afterSessions: 41, pct: null, reason: 'needs 5 session(s)' },
      { unit: 'nano_aiu', verdict: 'insufficient data', unclear: true, beforeSessions: 44, afterSessions: 37, pct: 0.05, low: -0.25, high: 0.48 }] },
    g2: { verdict: 'not met', unclear: true, beforePassRate: 0.941, afterPassRate: 0.924, regressions: [] } },
    deltas: { credits: { credit: { perSession: { before: 0.2, after: 21, pct: 111.047 } } } } };
  const row = baselineModel({ baseline }).rows[0];
  assert.deepEqual([row.pct, changeTone(row).word], [null, 'too few sessions']);
  const goals = goalsModel({ baseline });
  assert.deepEqual([goals.g1.verdict, goals.g2.verdict], ['unclear', 'unclear']);
  assert.match(goals.g1.reason, /between 25% lower and 48% higher/);
  assert.match(goals.g2.reason, /can be chance/);
  assert.equal(compareModel({ baseline }), null, 'a report of an older Cairn has no like-for-like part');
  const model = compareModel({ baseline: { ...baseline, likeForLike: { minSessions: 5, coordinatorLed: { before: { sessions: 44, coordinator: 12 } }, units: { credit: { ...entry, weeks: [] }, nano_aiu: { ...compareUnit(many(20, 20, 2), many(20, 10, 2), { minSessions: 5 }), weeks: [] } } } } });
  assert.deepEqual(model.tools.map(({ unit, state }) => [unit, state]), [['nano_aiu', 'lower'], ['credit', 'few']]);
  assert.equal(model.early.coordinator, 12);
  const scenarios = scenariosModel({ replay: { scenarios: [{ id: 'x', status: 'fail', pass: 25, fail: 2, matched: 27, passRate: 0.926 }, { id: 'y', status: 'fail', pass: 19, fail: 20, matched: 39, passRate: 0.487 }] } });
  assert.deepEqual(scenarios.items.map(({ word, tone }) => [word, tone]), [['Mostly followed', 'warn'], ['Often missed', 'error']]);
});

test('audit: one line per agent or skill, whatever the number of tools it is installed in', () => {
  const over = (harness, target, percent) => ({ id: `${harness}:${target}`, check: 'budgets', rule: 'over-budget', severity: 'warn', subject: `${harness}:${target}`, message: 'm', evidence: { harness, target, words: percent * 7, limit: 700, percent } });
  const [group] = auditModel({ findings: [over('copilot', 'agents/helper.agent.md', 120), over('kiro', 'agents/cairn-helper.json', 140), over('kiro', 'skills/plan/SKILL.md', 110)] }).groups;
  assert.deepEqual(group.findings.map(({ title, subject }) => [title, subject]), [['Agent “helper” is over its size limit', 'in Kiro, GitHub Copilot'], ['Skill “plan” is over its size limit', 'in Kiro']]);
  assert.equal(group.warn, 2);
  assert.equal(budgetPart('agents/*.md (name and description)').name, 'The list of agents (names and descriptions)');
  assert.equal(budgetPart('agents/coordinator.agent.md').key, 'coordinator');
});
