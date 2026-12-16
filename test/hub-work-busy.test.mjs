// A busy session on Team › Work (hub/ui/lib/model-work.mjs): runs of one agent at the same time are
// stacked in rows, trails stay faint, the steps read in words, and the messages switch hides at once.
import assert from 'node:assert/strict';
import test from 'node:test';
import { traceLayout, workSteps, shownMessages, MAX_ROWS, BUSY_RUNS } from '../hub/ui/lib/model-work.mjs';

const T = (min) => new Date(Date.UTC(2026, 11, 1, 10, 0) + min * 60000).toISOString();
const run = (order, agent, start, end, o = {}) => ({ order, agent, ts: T(start), doneTs: T(end), ok: true, parent: null, turn: 0, ...o });
const detail = {
  lead: 'coordinator', ended: T(60),
  turnsAt: [{ ts: T(0), origin: 'user' }, { ts: T(50), origin: 'user' }],
  calls: [
    run(1, 'planner', 1, 4),
    run(2, 'developer', 5, 15), run(3, 'developer', 5.2, 16), run(4, 'developer', 5.4, 14),
    run(5, 'explore', 6, 7, { parent: 2 }), run(6, 'explore', 6.1, 7, { parent: 3 }),
    run(7, 'qa', 17, 20, { ok: false }), run(8, 'reviewer', 17.1, 19),
    run(9, 'developer', 21, 25),
    run(10, 'committer', 51, 52, { turn: 1 }),
  ],
};

test('runs of one agent at the same time get their own rows', () => {
  const L = traceLayout(detail, { width: 960 });
  const dev = L.lanes.find((l) => l.name === 'developer');
  assert.equal(dev.rows, 3);
  const devRuns = L.runs.filter((r) => r.agent === 'developer');
  assert.deepEqual(devRuns.map((r) => r.row), [0, 1, 2, 0], 'the later run reuses the first free row');
  assert.equal(new Set(devRuns.slice(0, 3).map((r) => r.y)).size, 3);
  const qa = L.lanes.find((l) => l.name === 'qa');
  assert.ok(qa.top >= dev.top + dev.h, 'the next lane starts under all the rows');
  const e6 = L.runs.find((r) => r.n === 6);
  assert.equal(e6.fromY, L.runs.find((r) => r.n === 3).y, 'a nested trail starts at its parent run, not the lane');
  assert.equal(L.height, L.lanes.at(-1).top + L.lanes.at(-1).h + 8);
  assert.equal(L.busy, false);
  const many = { ...detail, calls: Array.from({ length: BUSY_RUNS + 1 }, (_, i) => run(i + 1, 'developer', i * 0.1, 30)) };
  const M = traceLayout(many);
  assert.equal(M.busy, true);
  assert.equal(M.lanes.find((l) => l.name === 'developer').rows, MAX_ROWS, 'rows are capped; the rest share the row that frees first');
});

test('the steps of a session read in words', () => {
  const steps = workSteps(detail);
  assert.deepEqual(steps.map((s) => s.title), ['Planner', '3 × Developer at once', 'QA and Reviewer at once', 'Developer, again', 'Committer']);
  assert.equal(steps[1].sub, 'asked Explore 2 times');
  assert.deepEqual(steps[1].runs, [2, 3, 4, 5, 6]);
  assert.deepEqual(steps[2].failed, ['QA']);
  assert.equal(steps[4].newRequest, true);
  assert.equal(steps[4].turn, 1);
  assert.equal(steps[1].ms, 11 * 60000);
  assert.deepEqual(workSteps({ calls: [] }), []);
});

test('the messages switch hides what was read as soon as it is off', () => {
  const env = { data: { available: true, messages: [{ kind: 'ask', from: 'you', to: 'coordinator', text: 'hi' }] } };
  assert.equal(shownMessages({ on: true, supported: true, env }).messages.length, 1);
  assert.equal(shownMessages({ on: false, supported: true, env }), null);
  assert.equal(shownMessages({ on: true, supported: false, env }), null);
  assert.equal(shownMessages({ on: true, supported: true, env: null }), null);
});
