// Things (hub/ui/lib/things.mjs): the preview card, the right-click menu and sliders with stops. The rules that
// make them natural are pure functions: when a card shows, where it goes, what a diagonal move means.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { thing, thingInfo, thingKind, TIMING, restDelay, headingTo, placeCard, placeMenu, menuMove, snapToStop } from '../hub/ui/lib/things.mjs';
import { compareRows, comparable, keptInfo } from '../hub/ui/lib/shelf-model.mjs';
import { daySpan, spanStats } from '../hub/ui/lib/chart-range.mjs';
import { filterSessions, sessionFilters } from '../hub/ui/lib/model-usage.mjs';

const ui = (path) => readFileSync(new URL(`../hub/ui/${path}`, import.meta.url), 'utf8');

// The cards' texts come from modules of the page, which read its address when they load.
globalThis.location ??= { hash: '', search: '', pathname: '/' };
const { askThing, runThing, workSessionThing } = await import('../hub/ui/components/thing-kinds.mjs');

test('things: an element carries only a key; its info is built when a gesture asks, without empty actions', () => {
  let built = 0;
  assert.deepEqual(thing('agent', 'coach', () => { built += 1; return { title: 'Coach', actions: [{ id: 'open', label: 'Open' }, null] }; }), { 'data-thing': 'agent:coach' });
  assert.equal(built, 0);
  assert.deepEqual(thingInfo('agent:coach'), { title: 'Coach', key: 'agent:coach', actions: [{ id: 'open', label: 'Open' }] });
  assert.equal(thingInfo('agent:nobody'), null);
  assert.equal(thingKind('brain:a:b'), 'brain');
});

test('things: long lists do not pile up in memory; what was drawn last stays known', () => {
  for (let i = 0; i < 2000; i += 1) thing('session', String(i), { title: String(i) });
  assert.equal(thingInfo('session:0'), null);
  assert.equal(thingInfo('session:1999').title, '1999');
});

test('preview: a passing pointer shows nothing, a resting one does, the next one follows at once', () => {
  assert.ok(TIMING.rest >= 300 && TIMING.rest <= 500);
  assert.equal(restDelay({}), TIMING.rest);
  assert.equal(restDelay({ open: true }), TIMING.warm);
  assert.equal(restDelay({ closedAt: 1000, now: 1200 }), TIMING.warm);
  assert.equal(restDelay({ closedAt: 1000, now: 1000 + TIMING.warmFor }), TIMING.rest);
});

test('preview: moving diagonally towards the card keeps it, moving away does not', () => {
  const box = { left: 80, right: 400, top: 100, bottom: 400 };
  const from = { x: 40, y: 250 };
  assert.equal(headingTo(from, { x: 60, y: 300 }, box), true);
  assert.equal(headingTo(from, { x: 60, y: 200 }, box), true);
  assert.equal(headingTo(from, { x: 40, y: 320 }, box), false);
  assert.equal(headingTo(from, { x: 20, y: 250 }, box), false);
  const under = { left: 100, right: 400, top: 300, bottom: 500 };
  assert.equal(headingTo({ x: 200, y: 260 }, { x: 220, y: 285 }, under), true);
  assert.equal(headingTo({ x: 200, y: 260 }, { x: 220, y: 230 }, under), false);
  assert.equal(headingTo(null, from, box), false);
});

test('preview and menu: always inside the window, beside a narrow thing, under a wide one', () => {
  const view = { width: 1000, height: 700 }; const size = { width: 320, height: 240 };
  assert.equal(placeCard({ rect: { left: 0, right: 70, top: 200, bottom: 250 }, size, view }).side, 'right');
  assert.equal(placeCard({ rect: { left: 700, right: 980, top: 200, bottom: 400 }, size, view }).side, 'left');
  assert.equal(placeCard({ rect: { left: 100, right: 980, top: 200, bottom: 250 }, size, view, pointer: { x: 500, y: 220 } }).side, 'below');
  assert.equal(placeCard({ rect: { left: 100, right: 980, top: 600, bottom: 660 }, size, view, pointer: { x: 950, y: 620 } }).side, 'above');
  for (const point of [{ x: 0, y: 0 }, { x: 999, y: 699 }, { x: 500, y: 690 }]) {
    const m = placeMenu({ point, size, view });
    assert.ok(m.x >= 8 && m.x + size.width <= 992 && m.y >= 8 && m.y + size.height <= 692, JSON.stringify(m));
  }
});

test('menu: arrows wrap, Home and End jump, a letter finds the next label', () => {
  const labels = ['Open', 'Turn off…', 'Copy its name', 'Copy the command'];
  assert.equal(menuMove(labels, -1, 'ArrowDown'), 0);
  assert.equal(menuMove(labels, 3, 'ArrowDown'), 0);
  assert.equal(menuMove(labels, 0, 'ArrowUp'), 3);
  assert.equal(menuMove(labels, 1, 'End'), 3);
  assert.equal(menuMove(labels, 0, 'c'), 2);
  assert.equal(menuMove(labels, 2, 'c'), 3);
  assert.equal(menuMove(labels, 2, 'z'), 2);
});

test('slider stops: near a stop the value lands on it, elsewhere it is left alone', () => {
  const stops = [{ value: 50 }, { value: 70 }];
  assert.equal(snapToStop(68, stops), 70);
  assert.equal(snapToStop(60, stops), 60);
  assert.equal(snapToStop(60, []), 60);
});

test('hover never acts: the layer shows a card on a resting pointer and performs only from the menu', () => {
  const src = ui('components/thing-layer.mjs');
  assert.equal((src.match(/perform\(/g) || []).length, 3, 'the definition, Enter and a click in the menu');
  assert.match(ui('styles/things.css'), /prefers-reduced-motion/);
});

test('shelf: a kept card can be read again, but takes no action of the screen it left', () => {
  const k = keptInfo({ key: 'pack:dev', title: 'Dev', kin: { keys: ['pack:core'] }, actions: [{ id: 'open', group: 'open' }, { id: 'toggle', group: 'do' }, { id: 'agent', group: 'here' }, { id: 'copy', group: 'copy' }] });
  assert.deepEqual(k.actions.map((a) => a.id), ['open', 'copy']);
  assert.equal(k.kin, null);
});

test('shelf: only things of one kind compare', () => {
  assert.deepEqual(comparable([{ key: 'pack:a' }, { key: 'agent:x' }]), []);
  assert.deepEqual(comparable([{ key: 'pack:a' }, { key: 'agent:x' }, { key: 'pack:b' }]).map((g) => [g.kind, g.items.length]), [['pack', 2]]);
});

test('shelf: lists compare on every entry, even when the shortened text of the cards is the same', () => {
  const card = (list) => ({ facts: [{ label: 'Agents', value: 'a and 1 more', list }, { label: 'Tier', value: 'Deep' }] });
  const [agents, tier] = compareRows([card(['a', 'b']), card(['a', 'c'])]);
  assert.equal(agents.same, false);
  assert.deepEqual(agents.cells[1].list, [{ name: 'a', shared: true }, { name: 'c', shared: false }]);
  assert.equal(tier.same, true);
  const [row] = compareRows([{ facts: [{ label: 'Turns', value: 3 }] }, { facts: [] }]);
  assert.deepEqual(row, { label: 'Turns', same: false, cells: [{ text: '3', list: null }, { text: null, list: null }] });
});

test('chart span: any direction, kept inside; compared with as many days before, or not at all', () => {
  assert.deepEqual(daySpan(5, -2, 7), { from: 0, to: 5 });
  assert.deepEqual(spanStats([1, 1, 2, 2], { from: 2, to: 3 }), { days: 2, total: 4, perDay: 2, before: 2, change: 1 });
  assert.equal(spanStats([1, 1, 2, 2], { from: 1, to: 3 }).before, null, 'the chart does not reach that far back');
  assert.equal(spanStats([0, 5], { from: 1, to: 1 }).change, null, 'nothing before: no percentage');
});

test('sessions of picked days: started then, in UTC, both ends in; a broken address shows them all', () => {
  const s = [{ harness: 'kiro', start: '2026-12-17T23:59:00Z' }, { harness: 'kiro', start: '2026-12-18T00:00:00Z' }, { harness: 'kiro', start: '2026-12-19T23:59:00Z' }, { harness: 'kiro', start: null }];
  assert.equal(filterSessions(s, sessionFilters({ from: '2026-12-18', to: '2026-12-19' }, s)).length, 2);
  assert.equal(filterSessions(s, sessionFilters({ from: '2026-12-19', to: '2026-12-18' }, s)).length, 4);
  assert.equal(filterSessions(s, sessionFilters({ from: 'x', to: 'y' }, s)).length, 4);
});

test('rail: every screen says what it is for on its card', () => {
  const names = [...ui('lib/router.mjs').matchAll(/^\s*\{ name: '([a-z-]+)'(?:(?!group: 'none').)*key: '/gm)].map((m) => m[1]);
  assert.ok(names.length >= 10, names.join(' '));
  const kinds = ui('components/thing-kinds.mjs');
  for (const n of names) assert.match(kinds, new RegExp(`^  ${n}: \\{ line: `, 'm'), `${n} has no line in SCREENS`);
});

test('shelf: two things that differ only by what they are for are not called the same', () => {
  const rows = compareRows([{ line: 'Plans', facts: [{ label: 'Pack', value: 'Dev' }] }, { line: 'Reviews', facts: [{ label: 'Pack', value: 'Dev' }] }]);
  assert.deepEqual(rows.map((r) => [r.label, r.same]), [['What it is', false], ['Pack', true]]);
});

test('trace: a request lights up its own hand-offs, a hand-off those of the same agent; nothing is acted on by drawing the card', () => {
  let acted = 0; const act = () => { acted += 1; };
  const runs = [{ n: 1, agent: 'qa' }, { n: 2, agent: 'dev' }, { n: 3, agent: 'qa' }];
  const run = runThing({ ...runs[0], label: 'QA', fromLabel: 'Coordinator', ok: false, ms: 60000, kinds: { read: 2 } }, { session: 'kiro:a', runs, open: act, zoom: act });
  assert.deepEqual(run.kin.keys, ['run:kiro:a/3']);
  assert.equal(run.facts.find((f) => f.label === 'Outcome').value, 'Came back failed');
  assert.ok(!run.facts.some((f) => f.label === 'Tokens'), 'a figure the tool does not give is left out, not shown as zero');
  const ask = askThing({ n: 1, ts: '2026-12-22T10:00:00Z', origin: 'user', ms: 1000, runs: [1, 2], failed: 0, agents: [{ label: 'QA', n: 1 }] }, { session: 'kiro:a', open: act, zoom: act });
  assert.deepEqual(ask.kin.keys, ['run:kiro:a/1', 'run:kiro:a/2']);
  assert.equal(acted, 0);
  assert.deepEqual(keptInfo(run).actions, [], 'kept aside, it offers nothing tied to the trace it left');
});

test('trace: a session opens at its own address, with the period being read', () => {
  const s = { key: 'kiro:a', harness: 'kiro', id: 'a', toolLabel: 'Kiro', leadLabel: 'Coordinator', spanText: '5 min', handoffs: 2, routeSteps: [{ label: 'QA', times: 2 }] };
  const info = workSessionThing(s, { days: 7, sessions: [s, { ...s, key: 'kiro:b' }, { ...s, key: 'kiro:c', routeSteps: [{ label: 'Planner', times: 1 }] }] });
  assert.equal(info.actions[0].href, '#/team?view=work&days=7&session=kiro%3Aa');
  assert.deepEqual(info.kin.keys, ['trace:kiro:b']);
});
