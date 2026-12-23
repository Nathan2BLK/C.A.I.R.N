import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { HubData } from '../core/hub/data.mjs';
import { healthChips, overviewModel, previewModel, proposalTitle, resultToast } from '../hub/ui/lib/model.mjs';
import { plainNote, scenarioTitle } from '../hub/ui/lib/format.mjs';
import { GLOSSARY } from '../hub/ui/lib/glossary.mjs';
import { SCENARIO_CATALOG } from '../hub/ui/lib/scenarios.mjs';

const ui = fileURLToPath(new URL('../hub/ui/', import.meta.url));
const mock = (path) => JSON.parse(readFileSync(join(ui, 'mock', path), 'utf8'));
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
const sources = files(ui).filter((p) => p.endsWith('.mjs') && !p.includes(`${'vendor'}`));
const rel = (p) => relative(ui, p).replaceAll('\\', '/');

test('status chips tell the truth: not installed, not run, never an endless "Running", actionable words', () => {
  const notInstalled = healthChips({ installed: false, doctor: 'warn', drift: 0, check: null, issues: ['vault'] });
  assert.equal(notInstalled.chips[0].value, 'Not installed');
  assert.equal(notInstalled.summary.value, 'Not installed', 'the narrow-window chip says it too');
  assert.equal(notInstalled.chips.find((c) => c.id === 'checks').value, 'Not installed', 'K1: no agent files to call Clean before anything is installed');
  const fresh = healthChips({ installed: true, doctor: null, drift: null, check: null });
  assert.deepEqual(fresh.chips.map((c) => c.value), ['Not run', 'Not run', 'Not run']);
  const warn = healthChips({ installed: true, doctor: 'warn', drift: 2, check: 'warn', issues: ['drift', 'search'] });
  assert.deepEqual(warn.chips.map((c) => c.value), ['2 to check', '2 changed', 'Warnings'] /* K2: one verb in the wide and narrow top bar */);
  assert.equal(warn.summary.value, '3 to check');
  assert.equal(healthChips({ installed: true, doctor: 'warn', drift: 0, check: 'ok', issues: ['vault'] }).chips[0].value, 'Connect brain');
  assert.equal(healthChips({ installed: true, doctor: 'ok', drift: 0, check: 'ok', issues: [] }).summary.value, 'All good');
  for (const h of [{}, { installed: true }, { installed: false }, { doctor: 'warn' }, { check: 'error' }]) {
    const all = [...healthChips(h).chips, healthChips(h).summary];
    assert.ok(all.every((c) => !/running|^check$/i.test(c.value) && c.href && c.title), JSON.stringify(h));
  }
});

test('one name per behaviour check: the server sends the catalog title with each proposal; never words made from an id', () => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-hub-names-'));
  try {
    const data = new HubData({ home, vault: null, roots: {}, adapters: [], budgetAdapters: [] });
    const replay = { kind: 'instruction-add', evidence: { check: 'replay', subject: '03-pause-stops-work', evidence: { scenario: '03-pause-stops-work' } } };
    assert.deepEqual(data.withScenarioTitle(replay).scenario, { id: '03-pause-stops-work', title: 'Stop means stop' });
    assert.equal(data.withScenarioTitle({ evidence: { check: 'replay', subject: '99-custom-rule' } }).scenario.title, null, 'unknown and no result file: null, not a guess');
    assert.equal(data.withScenarioTitle({ evidence: { check: 'cost' } }).scenario, undefined, 'other findings are left alone');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  assert.equal(scenarioTitle('99-custom-rule'), '99-custom-rule', 'an unknown check keeps its id');
  assert.equal(scenarioTitle('99-custom-rule', 'Custom rule'), 'Custom rule');
  const list = mock('proposals.json').data.proposals.filter((p) => p.evidence.check === 'replay');
  assert.ok(list.length > 0);
  for (const p of list) {
    assert.equal(p.scenario.title, SCENARIO_CATALOG[p.scenario.id].title, 'the sample carries the server title');
    assert.ok(proposalTitle(p).includes(p.scenario.title), 'palette, Home and Improvements use it');
  }
});

test('plain language: no "(s)" plurals in hub sources, server notes are rewritten, the glossary covers the jargon', () => {
  const offenders = [];
  const literal = /(['"`])(?:\\.|(?!\1)[^\\])*\1/g;
  for (const file of sources) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      const t = line.trim();
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
      // Only text the person can read: string and template literals (calls such as apply(s) are code).
      if ((line.match(literal) || []).some((str) => /[a-z]\((s|es)\)/.test(str.replace(/\$\{[^}]*\}/g, '')) && !/\\\(/.test(str))) offenders.push(`${rel(file)}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
  assert.equal(plainNote('1 restricted note(s) (privacy: red) hidden'), '1 restricted note (privacy: red) hidden');
  assert.equal(plainNote('3 installed file(s) changed or missing'), '3 installed files changed or missing');
  assert.equal(plainNote('12 dispatch(es)'), '12 dispatches');
  for (const id of ['aiu', 'credits', 'checks', 'replay', 'g1', 'g2', 'ledger', 'lint', 'drift', 'raw', 'apply', 'dispatch', 'tier']) {
    assert.ok(GLOSSARY[id] && GLOSSARY[id].term && GLOSSARY[id].text.length > 20, `glossary ${id}`);
  }
  const home = readFileSync(join(ui, 'screens', 'home.mjs'), 'utf8');
  assert.doesNotMatch(home, /Lint clean/, 'no "Lint clean" next to warnings');
});

test('the quality tile says why: pass rate and how many checks got worse', () => {
  const m = overviewModel(mock('overview.json').data);
  assert.equal(m.g2.status, 'not met');
  assert.equal(m.g2.reason, '2 checks got worse');
  assert.deepEqual(m.g2.regressions.map((r) => r.title), ['Analysing without changing anything', 'Vague requests start with a look around']);
  assert.equal(overviewModel({ quality: { replay: { passRate: 0.9, fail: 1 }, gates: { g2: { status: 'not met' } } } }).g2.reason, '1 check failing');
});

test('accept dialog says the next step and offers the apply; the brain connection previews one config line', () => {
  const accept = previewModel('proposal-accept', { plan: { id: 'x', files: [{ file: 'instructions.md', operation: 'append-block' }], followUp: 'run the install action' } }, {});
  // Two clearly different actions (critique I2): Accept (pack only) and Accept and install (pack + tools).
  assert.equal(accept.followUp.note, 'Accept writes the change to your personal pack. Accept and install also updates your AI tools, after a preview.');
  assert.equal(accept.followUp.action, 'install');
  assert.match(accept.followUp.label, /install in my tools/i);
  assert.equal(previewModel('proposal-reject', { plan: { id: 'x', files: [] } }, {}).followUp, null);
  const vault = previewModel('config-vault', { plan: { path: 'C:/Brain', kind: 'obsidian', configFile: '~/.cairn/config.json', before: null, after: 'C:/Brain', notes: ['2 file(s)'] }, command: 'cairn config set vault "C:/Brain"' });
  assert.equal(vault.changes.length, 1);
  assert.deepEqual(vault.changes[0].lines, [{ type: 'add', text: '"vault": "C:/Brain"' }]);
  assert.match(vault.summary, /Obsidian vault/);
  assert.deepEqual(vault.notes, ['2 files']);
});

test('shared page anatomy: every screen uses PageHeader, no figure carries role="img", dates go through format.mjs', () => {
  for (const file of files(join(ui, 'screens'))) {
    const text = readFileSync(file, 'utf8');
    assert.match(text, /<\$\{PageHeader\}/, `${rel(file)} uses PageHeader`);
    assert.doesNotMatch(text, /<header class="page-head">/, `${rel(file)} has no hand-made header`);
  }
  for (const file of sources) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /<figure[^>]*role="img"/, rel(file));
    if (!file.endsWith('format.mjs')) assert.doesNotMatch(text, /'en-GB'|toLocale(Date|Time)?String\(/, `${rel(file)} formats dates through lib/format.mjs`);
  }
  for (const name of ['usage.json', 'quality.json', 'audit.json']) assert.doesNotThrow(() => mock(`firstrun/${name}`), `first-run sample has ${name} (no 404)`);
  assert.equal(mock('brain-context.json').data.notes, mock('overview.json').data.brain.notes, 'one note count everywhere');
  assert.equal(mock('brain-health.json').data.notes.visible, mock('overview.json').data.brain.notes, 'brain health shows the same count');
});

test('screens where <main> scrolls: their pinned panels sit under the top bar without adding its height', () => {
  const app = readFileSync(join(ui, 'app.mjs'), 'utf8');
  const listed = app.match(/const PANE_SCREENS = new Set\(\[([^\]]*)\]\)/);
  assert.ok(listed, 'app.mjs lists the screens where <main> scrolls');
  const panes = [...listed[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(panes.includes('settings') && panes.includes('whats-new'));
  const base = readFileSync(join(ui, 'styles/base.css'), 'utf8');
  assert.match(base, /\.app\.is-pane \{[^}]*overflow: hidden/);
  assert.match(base, /\.app\.is-pane > main \{[^}]*overflow-y: auto/);
  for (const screen of panes) {
    const css = readFileSync(join(ui, 'styles/screens', `${screen}.css`), 'utf8');
    for (const [rule] of css.matchAll(/[^{}]+\{[^}]*(?:position: sticky|scroll-margin-top)[^}]*\}/g)) {
      assert.doesNotMatch(rule, /(?:\btop|scroll-margin-top): calc\(var\(--topbar-h\)/, `${screen}.css: the top bar is outside the scrolling area`);
    }
  }
  // A grid column only as tall as its panel leaves a pinned panel nowhere to stay: it scrolled away with the page.
  assert.match(readFileSync(join(ui, 'styles/screens/settings.css'), 'utf8'), /\.settings-side \{ align-self: stretch; \}/);
});

test('a low or narrow window keeps the last rail entry, the Workspace header and a requested draft in view', () => {
  const css = (p) => readFileSync(join(ui, p), 'utf8');
  const shell = css('styles/components.css');
  assert.match(shell, /@media \(max-height: 960px\) \{\s*\.rail \{/, 'the rail tightens before its last entries leave the window');
  assert.match(shell, /@media \(max-width: 720px\) \{[^}]*\}\s*\.topbar-end \{ gap: 2px; min-width: 0; \}\s*\.topbar-end \.icon-btn, \.topbar-end \.live-buttons \{ flex: none; \}\s*\.topbar-chips, \.topbar \.clock, \.palette-trigger-keys \{ display: none; \}/,
    'in a narrow or zoomed window the top bar drops the clock and the key caps, never a button');
  assert.match(shell, /@media \(max-height: 740px\) \{ \.rail-label \{ display: none; \} \}/);
  assert.match(css('styles/screens/workspace.css'), /\.ws-pagehead \{[^}]*flex-direction: row;/, 'one header line: the height of the shell counts on it');
  // Improve: "Review" opens a draft under the findings, so it is brought up, also when it was already the open one.
  assert.match(css('components/improve-found.mjs'), /onClick=\$\{onReview\}><span>Review/);
  assert.match(css('screens/improvements.mjs'), /onReview=\$\{showDetail\}/);
  // The preview card is placed again once its last line is known: it ran off the bottom of the window on Team.
  assert.match(css('components/thing-layer.mjs'), /\[el, info\.key, lit\]/);
});

test('ui: a finished usage collection says what was read, not a file path', () => {
  const said = (n) => resultToast('collect', { result: { sessionsSummarized: n }, log: ['Session summary: 3 sessions written to /home/me/.cairn/hub/sessions.json.'] }).title;
  assert.equal(said(1), 'Usage collected: 1 recent session read');
  assert.match(said(0), /No recent session/);
});
