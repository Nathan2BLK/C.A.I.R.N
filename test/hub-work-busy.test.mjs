// A busy session on Team › Work (hub/ui/lib/model-work.mjs): runs of one agent at the same time are
// stacked in rows, trails stay faint, the trace zooms on a passage, requests can be picked, and the messages switch hides at once.
import assert from 'node:assert/strict';
import test from 'node:test';
import { traceLayout, shownMessages, zoomFor, passageOf, requestModel, MAX_ROWS, BUSY_RUNS, MAX_ZOOM } from '../hub/ui/lib/model-work.mjs';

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

test('close requests are one marker with a count, and zooming spreads them apart', () => {
  const asks = { ...detail, turnsAt: [0, 0.2, 0.4, 50].map((m) => ({ ts: T(m), origin: 'user' })) };
  const L = traceLayout(asks, { width: 960 });
  assert.deepEqual(L.askGroups.map((g) => g.asks.length), [3, 1]);
  assert.ok(Math.abs(L.timeAt(L.xAt(Date.parse(T(7)))) - Date.parse(T(7))) < 5000, 'a point of the drawing reads back as its time');
  const range = { from: Date.parse(T(0)), to: Date.parse(T(0.4)) };
  const k = zoomFor(asks, { ...range, width: 960, view: 960 });
  assert.ok(k > 1 && k <= MAX_ZOOM);
  const Z = traceLayout(asks, { width: 960 * k });
  assert.deepEqual(Z.askGroups.map((g) => g.asks.length), [1, 1, 1, 1]);
  assert.ok(Z.xAt(range.to) - Z.xAt(range.from) <= 960, 'the passage fits in the view');
});

test('labels of folds and times never sit on each other', () => {
  const calls = [run(1, 'developer', 0, 1), run(2, 'developer', 97, 98), run(3, 'developer', 184, 185), run(4, 'developer', 270, 271)];
  const L = traceLayout({ lead: 'coordinator', ended: T(271), turnsAt: [], calls }, { width: 720 });
  for (const row of [0, 1]) {
    const shown = L.folds.filter((f) => f.row === row);
    shown.slice(1).forEach((f, i) => assert.ok(f.x - 9 - f.text.length * 6.2 > shown[i].x - 9));
  }
  const ticks = L.ticks.filter((t) => t.label).map((t) => (t.atEnd ? t.x - 44 : t.x));
  ticks.slice(1).forEach((x, i) => assert.ok(x >= ticks[i] + 44));
});

test('a request reads in figures and has a passage to zoom on', () => {
  const r = requestModel(detail, 0);
  assert.equal(r.n, 1);
  assert.deepEqual(r.runs, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(r.failed, 1);
  assert.equal(r.agents.find((a) => a.agent === 'developer').n, 4);
  assert.equal(r.ms, 25 * 60000);
  assert.equal(requestModel(detail, 9), null);
  const p = passageOf(detail, { run: 7 });
  assert.ok(p.from < Date.parse(T(17)) && p.to > Date.parse(T(20)));
  assert.ok(passageOf(detail, { turn: 1 }).from < Date.parse(T(50)));
  assert.equal(passageOf(detail, { run: 99 }), null);
});

test('the messages switch hides what was read as soon as it is off', () => {
  const env = { data: { available: true, messages: [{ kind: 'ask', from: 'you', to: 'coordinator', text: 'hi' }] } };
  assert.equal(shownMessages({ on: true, supported: true, env }).messages.length, 1);
  assert.equal(shownMessages({ on: false, supported: true, env }), null);
  assert.equal(shownMessages({ on: true, supported: false, env }), null);
  assert.equal(shownMessages({ on: true, supported: true, env: null }), null);
});
