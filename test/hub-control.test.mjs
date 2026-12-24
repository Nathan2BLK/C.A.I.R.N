// The Control screen: its view models, the slots other parts of Cairn fill, and what the screen promises.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nowModel, rightsModel, modelsModel, ownSignals, haltTargets, signalAlerts, goKeys, bySeverity, glanceModel, OWN_PARTS } from '../hub/ui/lib/model-control.mjs';
import { ROUTES } from '../hub/ui/lib/router.mjs';

const ui = fileURLToPath(new URL('../hub/ui/', import.meta.url));
const read = (path) => readFileSync(join(ui, path), 'utf8');
const mock = (name) => JSON.parse(read(`mock/${name}.json`).replace(/"@now\(([^)]*)\)"/g, '"2026-01-01T00:00:00Z"')).data;
// A filled panel imports components that need a browser: the contract is read alone, the panels as text.
const { PANEL_SLOTS, panelProblem, cleanSignal } = await import('../hub/ui/panels/contract.mjs');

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
  assert.deepEqual([...PANEL_SLOTS].sort(), readdirSync(join(ui, 'panels')).filter((f) => f !== 'index.mjs' && f !== 'contract.mjs').map((f) => f.replace(/\.mjs$/, '')).sort(), 'one file per slot, no other file');
  for (const slot of PANEL_SLOTS) {
    assert.ok(existsSync(join(ui, `styles/panels/${slot}.css`)), `styles/panels/${slot}.css`);
    assert.ok(html.includes(`href="styles/panels/${slot}.css"`), `${slot}.css is linked`);
    const source = read(`panels/${slot}.mjs`);
    assert.match(source, /export default /);
    assert.match(read('panels/index.mjs'), new RegExp(`import ${slot} from './${slot}\\.mjs';`), `${slot} is read by the registry`);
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

test('control: the screen is second on the rail, starts with a PageHeader and changes nothing without a preview', () => {
  const main = ROUTES.filter((r) => r.group === null).map((r) => r.name);
  assert.deepEqual(main.slice(0, 2), ['home', 'control']);
  assert.equal(ROUTES.find((r) => r.name === 'control').key, 'k');
  const screen = read('screens/control.mjs');
  assert.match(screen, /<\$\{PageHeader\} title="Control"/);
  const all = screen + read('components/control-panel.mjs') + read('components/control-live.mjs') + read('lib/model-control.mjs');
  assert.doesNotMatch(all, /\baction\(|runAction|putSettings|updateSettings/, 'what Control changes goes through the preview dialog');
  assert.deepEqual([...all.matchAll(/confirmAction\(\{ action: '([a-z-]+)'/g)].map((m) => m[1]), ['team-model'], 'one lever: the levels of every agent, previewed');
  // Besides the preview dialog, Control only answers a question (the shared Questions block) and ends turns.
  assert.deepEqual([...all.matchAll(/workspaceRequest\((['`][^'`]*['`])/g)].map((m) => m[1]).sort(), ["'/api/workspace'", '`/api/workspace/sessions/${encodeURIComponent(s.id)}/interrupt`']);
  assert.match(screen, /<\$\{HoldButton\}[^>]*onConfirm=\$\{\(\) => haltAll\(/s, 'stopping every turn takes a press and hold');
  assert.doesNotMatch(read('styles/screens/control.css'), /^\s*\.(?!ctl-)[a-z]/m, 'control.css only styles ctl- classes');
});

test('control: stopping everything reaches the sessions in a turn, and only those', () => {
  const ws = { sessions: [session({ id: 'a' }), session({ id: 'b', status: 'needs-you' }), session({ id: 'c', status: 'starting' }), session({ id: 'd', status: 'ready' }), session({ id: 'e', status: 'ended' }), session({ id: 'f', live: false })] };
  assert.deepEqual(haltTargets(ws).map((s) => s.id), ['a', 'b', 'c']);
  assert.deepEqual(haltTargets(null), []);
});

test('control: Models offers the ready-made choices of levels, by their short name', () => {
  const m = modelsModel(mock('agents'));
  assert.deepEqual(m.presets.map((p) => [p.id, p.label]), [['balanced', 'Balanced'], ['economy', 'Economy'], ['max-quality', 'Max quality'], ['example-org:careful-review', 'Careful review']]);
  assert.equal(m.presets[1].hint, 'Lighter tiers, only coordination stays standard');
  assert.equal(m.preset, null);
  assert.deepEqual(modelsModel(null).presets, []);
});

test('home: what Control knows becomes a line of Needs you, without doubling what Home already says', () => {
  const alerts = signalAlerts([
    { from: 'now', tone: 'attention', text: '2 sessions wait for your answer', href: '#/workspace' },
    { from: 'improve', tone: 'attention', text: '3 improvements wait for your review', href: '#/improvements' },
    { from: 'spend', tone: 'warn', text: 'Kiro is on the way to 80% of its limit', href: '#/usage' },
    { from: 'cost', tone: 'error', text: 'One session filled its context', href: '#/control/cost' },
  ]);
  assert.deepEqual(alerts.map((a) => [a.id, a.level, a.title, a.action.href, a.action.label, a.action.hero || null]), [
    ['signal-now', 'attention', '2 sessions wait for your answer', '#/control', 'Answer', 'Answer 2 sessions'],
    ['signal-cost', 'error', 'One session filled its context', '#/control/cost', 'Open', null],
  ]);
  const home = read('screens/home.mjs');
  assert.match(home, /m\.alerts = \[\.\.\.signalAlerts\(signals\), \.\.\.m\.alerts\]/);
  assert.match(home, /useControlSignals\(useSessionsGlance\(\)\)/, 'Home glances at the sessions, it does not follow them like the Workspace');
  assert.match(read('components/control-live.mjs'), /useSessionsGlance\(every = 15000\)/);
});

test('keys: after g, the hint lists every screen that shows, and the wait ends by itself', () => {
  const keys = goKeys(ROUTES, (r) => r.name !== 'packs');
  assert.ok(keys.some((k) => k.key === 'k' && k.label === 'Control'));
  assert.ok(!keys.some((k) => k.key === 'p'), 'a screen that does not show has no key');
  assert.equal(keys.find((k) => k.key === 'w').label, 'Sessions', 'the same short name as on the rail');
  const app = read('app.mjs');
  assert.match(app, /ui\.set\(\{ goKeys: true \}\)/);
  assert.match(app, /hintTimer\.current = setTimeout\(endGo, GO_MS\)/);
  assert.match(app, /addEventListener\('pointerdown', endGo\)/, 'a click ends the wait: the hint never stays over what comes next');
  assert.match(read('components/go-hint.mjs'), /role="status"/);
});

test('control: a request is answered with the session\'s own card, never one rebuilt here', () => {
  const screen = read('screens/control.mjs');
  assert.match(screen, /import \{ Questions \} from '\.\.\/components\/ws-overview\.mjs'/);
  assert.doesNotMatch(screen, /AskCard|allow_once|allow_session|'answer'|\.options\b/, 'the command, the risk, the asker and the answers offered all come from the request');
  const overview = read('components/ws-overview.mjs');
  assert.match(overview, /sessionName\(session\)/, 'each request names its session');
  assert.match(overview, /ask\.long \?/, 'a request too long for the list is read and answered in its session');
});

test('every AI tool has its colour wherever a tool is drawn', async () => {
  const { TOOLS } = await import('../hub/ui/lib/model-tools.mjs');
  const shared = read('styles/components.css');
  const usage = read('styles/screens/usage.css');
  const quota = read('styles/screens/usage-quota.css');
  const home = read('styles/screens/home.css');
  for (const tool of Object.values(TOOLS)) {
    const n = tool.series;
    assert.ok(shared.includes(`.swatch.series-${n} {`), `${tool.name}: the swatch beside its name`);
    // Series 1 is the accent, the colour a meter has before any class.
    assert.ok(n === 1 || shared.includes(`.meter-bar.series-${n} .meter-fill`), `${tool.name}: its meter on Control and Home`);
    assert.ok(usage.includes(`.bar-fill.tone-series-${n} {`) && usage.includes(`.trend.series-${n} .trend-bar`), `${tool.name}: its bars in Usage`);
    assert.ok(quota.includes(`.uqq-bar-used.series-${n} {`) && quota.includes(`.uqq-key.is-used.series-${n} {`), `${tool.name}: its budget bar`);
    assert.ok(home.includes(`.trail-card-sw.series-${n} {`), `${tool.name}: its stone card on Home`);
  }
});

test('rail: in the compact rail a count stays inside its own entry', () => {
  assert.match(read('styles/components.css'), /@media \(max-height: 960px\) \{[\s\S]*?\.rail-item \.rail-badge \{ top: 0;/);
});

test('control: Needs you starts with what failed, then what waits for you, then what to watch', () => {
  const lines = [{ from: 'spend', tone: 'warn', text: 'a' }, { from: 'now', tone: 'attention', text: 'b' }, { from: 'proof', tone: 'error', text: 'c' }, { from: 'learning', tone: 'attention', text: 'd' }, { from: 'x', tone: 'odd', text: 'e' }];
  assert.deepEqual(bySeverity(lines).map((s) => s.text), ['c', 'b', 'd', 'a', 'e'], 'equals keep their order, an unknown mark goes last');
  assert.deepEqual(lines.map((s) => s.text), ['a', 'b', 'c', 'd', 'e'], 'the list given is left as it was');
  assert.deepEqual(bySeverity(), []);
  assert.match(read('components/control-live.mjs'), /signals: bySeverity\(\[\.\.\.own, \.\.\.panels\]\)/, 'the screen and Home both read the sorted list');
});

test('control: the line of parts names every tile in page order, each with the most pressing thing it raised', () => {
  const panels = [{ id: 'proof', title: 'Proof of done', icon: 'check', Page: () => null }, { id: 'cost', title: 'Conversations and cost' }];
  const parts = glanceModel([
    { from: 'spend', tone: 'warn', text: 'Near the limit' }, { from: 'now', tone: 'attention', text: '1 session waits' },
    { from: 'proof', tone: 'warn', text: '1 not verified' }, { from: 'proof', tone: 'error', text: '1 contradicted' }, { from: 'improve', tone: 'attention', text: 'elsewhere' },
  ], panels);
  assert.deepEqual(parts.map((p) => p.id), ['now', 'rights', 'models', 'spend', 'proof', 'cost']);
  assert.deepEqual(parts.map((p) => [p.tone, p.count]), [['attention', 1], [null, 0], [null, 0], ['warn', 1], ['error', 2], [null, 0]]);
  assert.equal(parts[4].why, '1 contradicted', 'the words are those of the most pressing line');
  assert.deepEqual(parts.map((p) => p.page), [false, false, false, false, true, false], 'only a panel with a page of its own is a page');
  assert.deepEqual(glanceModel().map((p) => p.id), OWN_PARTS.map((p) => p.id));
  // The four own parts are the four own tiles, same ids and same icons.
  const screen = read('screens/control.mjs');
  for (const part of OWN_PARTS) assert.match(screen, new RegExp(`id="${part.id}"[^>]*icon="${part.icon}"`), `tile ${part.id}`);
});

test('control: the line of parts is real navigation, readable without colour, and never widens a narrow window', () => {
  const panel = read('components/control-panel.mjs');
  const glance = panel.slice(panel.indexOf('export function Glance'));
  assert.match(glance, /<nav class="ctl-glance" aria-label="Parts of Control">/);
  assert.match(glance, /<button type="button"/, 'on Control a part is a button that goes to its tile');
  assert.match(glance, /aria-current=\$\{p\.id === current \? 'page' : undefined\}/, 'on a panel\'s page the open one is marked');
  assert.match(glance, /<\$\{Waymark\} tone=\$\{p\.tone\}/, 'the mark has a shape of its own, not only a colour');
  assert.match(glance, /class="sr-only">: \$\{p\.why\}/, 'and its words for a screen reader');
  const screen = read('screens/control.mjs');
  assert.match(screen, /<\$\{Glance\} parts=\$\{parts\} onJump=\$\{jump\} \/>/);
  assert.match(screen, /title\.focus\(\{ preventScroll: true \}\)/, 'after a jump the keyboard goes on from the tile');
  assert.match(screen, /parts\.filter\(\(p\) => p\.page\)/, 'a panel\'s page links only to pages that exist');
  assert.doesNotMatch(screen, /ctl-crumb/, 'the line of parts is the way back');
  const css = read('styles/screens/control.css');
  assert.match(css, /\.ctl-glance \{ position: sticky; top: var\(--topbar-h\)/);
  assert.match(css, /\.ctl-glance-part \{ position: relative;/, 'the hidden words stay inside their part, or they widen the page');
  assert.match(css, /@media \(max-width: 900px\), \(max-height: 620px\) \{ \.ctl-glance \{ position: static; \}/, 'a small window keeps its room for the page');
  assert.match(css, /@media \(max-width: 900px\) \{[^}]*\.ctl-glance ul \{ flex-wrap: nowrap; overflow-x: auto;/);
  assert.match(css, /\.ctl-tile \{ scroll-margin-top:/);
});

test('control: a panel tile says Open once, and its full name to a screen reader', () => {
  assert.match(read('screens/control.mjs'), /open="Open">/);
  assert.match(read('components/control-panel.mjs'), /aria-label=\$\{open && open !== 'Open' \? open : `Open \$\{title\}`\}/);
});
