// The Control screen: its view models, the slots other parts of Cairn fill, and what the screen promises.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nowModel, rightsModel, modelsModel, ownSignals } from '../hub/ui/lib/model-control.mjs';
import { ROUTES } from '../hub/ui/lib/router.mjs';

const ui = fileURLToPath(new URL('../hub/ui/', import.meta.url));
const read = (path) => readFileSync(join(ui, path), 'utf8');
const mock = (name) => JSON.parse(read(`mock/${name}.json`).replace(/"@now\(([^)]*)\)"/g, '"2026-01-01T00:00:00Z"')).data;
// panels/index.mjs imports no browser code, but a filled panel does: the registry is read as text, its helpers imported alone.
globalThis.location ??= { search: '', hash: '' };
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const { PANEL_SLOTS, panelProblem, cleanSignal } = await import('../hub/ui/panels/index.mjs');

const session = (over) => ({ id: 's', tool: 'claude-code', status: 'working', live: true, mode: 'ask', title: 'Fix the export', updatedAt: '2026-01-01T10:00:00Z', ...over });

test('control: Now lists the running sessions, what needs an answer first, and leaves ended ones out', () => {
  const m = nowModel({ limits: { live: 8 }, sessions: [
    session({ id: 'a', status: 'working', doing: 'Running the tests' }),
    session({ id: 'b', status: 'needs-you', question: 'Run npm test?', mode: 'edits' }),
    session({ id: 'c', status: 'ended' }),
    session({ id: 'd', status: 'ready', live: false }),
  ] });
  assert.deepEqual([m.active, m.needs, m.working, m.limit], [2, 1, 1, 8]);
  assert.deepEqual(m.rows.map((r) => [r.id, r.word, r.line, r.level]), [['b', 'Needs you', 'Run npm test?', 'Accept edits'], ['a', 'Working', 'Running the tests', 'Controlled']]);
  assert.deepEqual(nowModel(null), { active: 0, needs: 0, working: 0, rows: [], more: 0, limit: null });
  const many = nowModel({ sessions: Array.from({ length: 30 }, (_, i) => session({ id: `s${i}` })) });
  assert.deepEqual([many.rows.length, many.more], [4, 26], 'a long list stays four rows and a count');
});

test('control: Rights counts the running sessions per level and names the ones that act alone', () => {
  const soon = new Date(Date.parse('2026-01-01T10:00:00Z') + 20 * 60000).toISOString();
  const m = rightsModel({ levels: ['ask', 'edits', 'plan'], sessions: [session({ id: 'a' }), session({ id: 'b', mode: 'full', trustUntil: soon }), session({ id: 'c', status: 'ended', mode: 'edits' })] }, new Date('2026-01-01T10:00:00Z'));
  assert.deepEqual(m.levels.map((l) => [l.value, l.count]), [['ask', 1], ['edits', 0], ['full', 1], ['plan', 0]], 'a level in use shows even when it is not offered for new sessions');
  assert.deepEqual(m.trusted, [{ id: 'b', name: 'Fix the export', minutes: 20 }]);
  assert.equal(rightsModel({ sessions: [session({ mode: 'full', trustUntil: '2026-01-01T09:00:00Z' })] }, new Date('2026-01-01T10:00:00Z')).trusted.length, 0, 'trust that ran out is not announced');
});

test('control: Models says which model each tool uses per level, from the sample team', () => {
  const m = modelsModel(mock('agents'));
  assert.deepEqual(m.tiers.map((t) => [t.id, t.agents]), [['light', 3], ['standard', 5], ['deep', 2]]);
  assert.equal(m.tiers.reduce((n, t) => n + t.agents, 0), m.agents);
  const light = m.tiers[0].models;
  assert.deepEqual(light.map((x) => [x.tool, x.model]), [['copilot', 'example-fast-model'], ['kiro', null]], 'no mapping reads as the tool\'s own default');
  assert.equal(m.set, 'Balanced (org list)');
  assert.equal(m.own, 1);
  assert.deepEqual(modelsModel(null).tiers.map((t) => t.agents), [0, 0, 0]);
});

test('control: Needs you gathers the lines, each with where it is answered', () => {
  const none = ownSignals({});
  assert.deepEqual(none, []);
  const all = ownSignals({
    workspace: { sessions: [session({ status: 'needs-you' }), session({ id: 't', mode: 'full', trustUntil: '2026-01-01T10:30:00Z' })] }, pending: 3,
    meters: [{ name: 'Kiro', tone: 'warn', figure: '20%', pct: 0.2, projPct: 0.8 }, { name: 'Copilot', tone: 'error', figure: '104%', pct: 1, projPct: null }, { name: 'Codex', tone: null }],
  }, new Date('2026-01-01T10:00:00Z'));
  assert.deepEqual(all.map((s) => [s.from, s.tone, s.text, s.href]), [
    ['now', 'attention', '1 session waits for your answer', '#/workspace'],
    ['rights', 'warn', '1 session acts without asking you', '#/workspace'],
    ['improve', 'attention', '3 improvements wait for your review', '#/improvements'],
    ['spend', 'warn', 'Kiro is on the way to 80% of its limit', '#/usage'],
    ['spend', 'error', 'Copilot is at 104% of its limit', '#/usage'],
  ]);
});

test('control: every slot has its file and its stylesheet, and a filled one keeps the contract', async () => {
  const html = read('index.html');
  assert.deepEqual([...PANEL_SLOTS].sort(), readdirSync(join(ui, 'panels')).filter((f) => f !== 'index.mjs').map((f) => f.replace(/\.mjs$/, '')).sort(), 'one file per slot, no other file');
  for (const slot of PANEL_SLOTS) {
    assert.ok(existsSync(join(ui, `styles/panels/${slot}.css`)), `styles/panels/${slot}.css`);
    assert.ok(html.includes(`href="styles/panels/${slot}.css"`), `${slot}.css is linked`);
    const source = read(`panels/${slot}.mjs`);
    assert.match(source, /export default /);
    if (/export default null;/.test(source)) continue;
    assert.match(source, new RegExp(`id: '${slot}'`), `${slot}: id is the file's name`);
    for (const key of ['title', 'lede', 'Tile']) assert.match(source, new RegExp(`\\b${key}\\b`), `${slot}: ${key}`);
    assert.doesNotMatch(read(`styles/panels/${slot}.css`), /^\s*\.(?!cp-)[a-z]/m, `${slot}.css only styles cp-${slot}- classes`);
  }
  const Tile = () => null;
  assert.equal(panelProblem('cost', null), null);
  assert.equal(panelProblem('cost', { id: 'cost', title: 'Cost', lede: 'What it costs.', Tile }), null);
  assert.match(panelProblem('cost', { id: 'spend', title: 'Cost', lede: 'x', Tile }), /file's name/);
  assert.match(panelProblem('cost', { id: 'cost', title: 'Cost', lede: 'x' }), /Tile/);
  assert.match(panelProblem('cost', { id: 'cost', title: '', lede: 'x', Tile }), /title/);
  assert.match(panelProblem('cost', { id: 'cost', title: 'Cost', lede: 'x', Tile, useSignal: 'no' }), /useSignal/);
});

test('control: a panel signal is cleaned before it is shown', () => {
  assert.equal(cleanSignal(null, 'cost'), null);
  assert.equal(cleanSignal({ tone: 'warn', text: '  ' }, 'cost'), null);
  assert.deepEqual(cleanSignal({ tone: 'loud', text: ' One session is at 85% of its context ' }, 'cost'), { from: 'cost', tone: 'attention', text: 'One session is at 85% of its context', href: '#/control/cost' });
  assert.equal(cleanSignal({ tone: 'error', text: 'x', href: 'https://example.com' }, 'cost').href, '#/control/cost', 'only an address inside the hub');
  assert.equal(cleanSignal({ tone: 'error', text: 'x', href: '#/usage' }, 'cost').href, '#/usage');
});

test('control: the screen is second on the rail, starts with a PageHeader and changes nothing by itself', () => {
  const main = ROUTES.filter((r) => r.group === null).map((r) => r.name);
  assert.deepEqual(main.slice(0, 2), ['home', 'control']);
  assert.equal(ROUTES.find((r) => r.name === 'control').key, 'k');
  const screen = read('screens/control.mjs');
  assert.match(screen, /<\$\{PageHeader\} title="Control"/);
  assert.doesNotMatch(screen + read('components/control-panel.mjs') + read('lib/model-control.mjs'), /\baction\(|confirmAction|runAction|putSettings/, 'Control shows and links; each setting is changed where it lives, with its preview');
  assert.doesNotMatch(read('styles/screens/control.css'), /^\s*\.(?!ctl-)[a-z]/m, 'control.css only styles ctl- classes');
});
