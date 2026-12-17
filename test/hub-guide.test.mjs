// The guided setup (#/welcome): the steps and their state (lib/model-guide.mjs), when it opens by itself, the
// line that brings somebody back, the `guide` settings key on the server, and how the app wires it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DEFAULT_SETTINGS, validateSettings } from '../core/hub/settings.mjs';

globalThis.location ??= { search: '', hash: '' };
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.document ??= { documentElement: { dataset: {} }, querySelector: () => null, getElementById: () => null, addEventListener() {}, hidden: false };

const { GUIDE_STEPS, GUIDE_IDS, normalizeGuide, shouldOpenGuide, guideResume, guideModel, guideSummary, nextLabel } = await import('../hub/ui/lib/model-guide.mjs');
const { ONBOARDING_STEPS, onboardingFacts } = await import('../hub/ui/lib/model.mjs');
const { setupModel, mockAfterInstall } = await import('../hub/ui/lib/model-setup.mjs');
const { fromApi, toApi } = await import('../hub/ui/lib/settings.mjs');
const { ROUTES } = await import('../hub/ui/lib/router.mjs');

const ui = (path) => readFileSync(new URL(`../hub/ui/${path}`, import.meta.url), 'utf8');
const mock = (path) => JSON.parse(ui(`mock/${path}`));
const firstRun = () => onboardingFacts({ overview: mock('firstrun/overview.json').data, install: setupModel(mock('firstrun/install.json').data) });
const installed = () => onboardingFacts({ overview: mock('firstrun/overview.json').data, install: setupModel(mockAfterInstall(mock('firstrun/install.json')).data) });

test('guide: seven steps, one per screen, covering every step of the first-run checklist', () => {
  assert.deepEqual(GUIDE_IDS, ['welcome', 'tools', 'install', 'brain', 'session', 'measure', 'done']);
  assert.equal(new Set(GUIDE_STEPS.map((s) => s.nav)).size, GUIDE_STEPS.length, 'every step has its own name');
  // The checklist on Home and Setup and the guide are the same path: no checklist step is left out of the guide.
  const covered = { check: 'tools', install: 'install', brain: 'brain', open: 'session', collect: 'measure', replay: 'measure' };
  for (const s of ONBOARDING_STEPS) assert.ok(GUIDE_IDS.includes(covered[s.id]), `${s.id} has a guide step`);
  assert.ok(ROUTES.some((r) => r.name === 'welcome' && r.group === 'none'), 'a screen off the rail');
});

test('guide: a step is done from what Cairn sees, never from having been looked at', () => {
  const fresh = guideModel(firstRun(), {}, null, null);
  assert.equal(fresh.step.id, 'welcome');
  assert.equal(fresh.first, true);
  assert.deepEqual(fresh.steps.map((s) => s.status), ['todo', 'done', 'todo', 'todo', 'todo', 'todo', 'todo'], 'only the tools were found');
  assert.equal(fresh.total, 5, 'the two reading steps are not counted');
  assert.equal(fresh.doneCount, 1);

  // Standing on the install step does not tick it; installing does.
  const at = guideModel(firstRun(), {}, { state: 'started', step: 'install' }, 'install');
  assert.equal(at.step.status, 'todo');
  assert.equal(at.steps[0].status, 'done', 'the welcome was passed');
  assert.equal(nextLabel(at.step), 'Continue without it');
  const after = guideModel(installed(), {}, { state: 'started', step: 'install' }, 'install');
  assert.equal(after.step.status, 'done');
  assert.equal(nextLabel(after.step), 'Continue');

  // What only the person can say: the first session, and the two steps they chose to pass.
  const ticks = guideModel(installed(), { open: true, brainSkip: true, measureSkip: true }, { state: 'started', step: 'done' }, 'done');
  assert.deepEqual(ticks.steps.map((s) => s.status), ['done', 'done', 'done', 'skipped', 'done', 'skipped', 'todo']);
  assert.equal(ticks.doneCount, 5);
  assert.equal(ticks.last, true);
  assert.equal(nextLabel(ticks.step), 'Open Home');
  assert.equal(nextLabel(guideModel(firstRun(), {}, null, 'brain').step), 'Skip for now', 'an optional step says so');
  assert.equal(nextLabel(fresh.step), 'Start');
});

test('guide: the address wins over the saved step; an unknown step falls back', () => {
  assert.equal(guideModel(firstRun(), {}, { state: 'started', step: 'brain' }, null).step.id, 'brain', 'comes back where it was left');
  assert.equal(guideModel(firstRun(), {}, { state: 'started', step: 'brain' }, 'tools').step.id, 'tools');
  assert.equal(guideModel(firstRun(), {}, { state: 'started', step: 'brain' }, 'nope').step.id, 'brain');
  assert.equal(guideModel(firstRun(), {}, { state: 'nope', step: 'brain' }, null).step.id, 'welcome');
});

test('guide: with no AI tool the tools step waits, and nothing pretends otherwise', () => {
  // The check ran and found nothing to install into.
  const m = guideModel({ laptopOk: true, installed: false, toolsKnown: true, tools: [] }, {}, null, 'tools');
  assert.equal(m.noTool, true);
  assert.equal(m.step.status, 'todo');
  assert.equal(guideSummary(m).find((r) => r.id === 'tools').text, 'No AI tool found yet');
});

test('guide: it opens by itself once, on a real first run only', () => {
  const s = { loaded: true, guide: null };
  const notInstalled = { health: { installed: false } };
  assert.equal(shouldOpenGuide(s, notInstalled), true);
  assert.equal(shouldOpenGuide(s, { health: { installed: true } }), false, 'never for somebody who already installed Cairn');
  assert.equal(shouldOpenGuide(s, { health: {} }), false, 'nor while the install state is unknown');
  assert.equal(shouldOpenGuide(s, null), false);
  assert.equal(shouldOpenGuide({ loaded: false, guide: null }, notInstalled), false, 'not before the settings are read');
  assert.equal(shouldOpenGuide(s, notInstalled, { invalidSettings: true }), false, 'not over a settings file that could not be read');
  assert.equal(shouldOpenGuide(s, notInstalled, { route: 'setup' }), false, 'a link to another screen is respected');
  for (const state of ['started', 'later', 'done']) assert.equal(shouldOpenGuide({ loaded: true, guide: { state, step: 'tools' } }, notInstalled), false, `${state}: once only`);
});

test('guide: the line that brings somebody back shows only while it is under way, on another screen', () => {
  const started = { guide: { state: 'started', step: 'session' } };
  assert.deepEqual(guideResume(started, 'workspace'), { step: 'session', label: 'Guided setup: step 5 of 7, first session' });
  assert.equal(guideResume(started, 'welcome'), null);
  assert.equal(guideResume({ guide: { state: 'later', step: 'session' } }, 'home'), null);
  assert.equal(guideResume({ guide: { state: 'done', step: 'done' } }, 'home'), null);
  assert.equal(guideResume({ guide: null }, 'home'), null);
});

test('guide: the summary says what is set, what was left, and where each part lives', () => {
  const rows = guideSummary(guideModel(installed(), { brainSkip: true }, { state: 'started', step: 'done' }, 'done'));
  assert.deepEqual(rows.map((r) => [r.id, r.kind]), [['tools', 'ok'], ['install', 'ok'], ['brain', 'pending'], ['session', 'needs'], ['measure', 'needs']]);
  assert.match(rows[1].text, /^The team is installed in /);
  assert.equal(rows[2].text, 'No brain for now: the agents work without one');
  for (const r of rows) assert.ok(ROUTES.some((x) => x.name === r.to[0]), `${r.id} points at a real screen`);
});

test('guide: the settings key keeps known values only, on the server and in the hub', () => {
  assert.equal(DEFAULT_SETTINGS.guide, null);
  const base = { ...structuredClone(DEFAULT_SETTINGS) };
  assert.deepEqual(validateSettings({ ...base, guide: { state: 'started', step: 'brain' } }).guide, { state: 'started', step: 'brain' });
  assert.equal(validateSettings({ ...base, guide: null }).guide, null);
  const { guide: _, ...older } = base;
  assert.equal(validateSettings(older).guide, null, 'a settings file from before the guide still reads');
  assert.throws(() => validateSettings({ ...base, guide: { state: 'started', step: 'nope' } }), /guide\.step/);
  assert.throws(() => validateSettings({ ...base, guide: { state: 'x', step: 'brain' } }), /guide\.state/);
  assert.throws(() => validateSettings({ ...base, guide: { state: 'done', step: 'done', extra: 1 } }), /unknown key/);
  assert.throws(() => validateSettings({ ...base, guide: 'done' }), /guide must be an object/);

  assert.equal(normalizeGuide({ state: 'later', step: 'nope' }).step, 'welcome');
  assert.equal(normalizeGuide('done'), null);
  assert.deepEqual(toApi(fromApi({ ...base, guide: { state: 'later', step: 'session' } })).guide, { state: 'later', step: 'session' }, 'a save keeps it');
  assert.equal(toApi(fromApi(base)).guide, null);
});

test('guide: the app opens it, steps back around it, and it stays reachable afterwards', () => {
  const app = ui('app.mjs');
  assert.match(app, /welcome: \(route\) => html`<\$\{WelcomeScreen\} route=\$\{route\} \/>`/);
  assert.match(app, /const opening = shouldOpenGuide\(s, overview\.data, \{ invalidSettings: settingsNotices\(s\.notes\)\.invalid, route: route\.name \}\)/);
  assert.match(app, /if \(opening\) navigate\('welcome'\)/);
  assert.match(app, /const Screen = opening \? \(\) => null : SCREENS\[route\.name\]/, 'no flash of Home before the guide');
  assert.match(app, /guideResume\(s, route\.name\)/);
  assert.match(app, /is-guided/);
  const screen = ui('screens/welcome.mjs');
  assert.match(screen, /<\$\{SetupPreviewDialog\}/, 'the install is previewed first, like everywhere else');
  assert.doesNotMatch(screen, /postAction\('(install|tool-ignore|config-vault)'/, 'no change is applied without its preview');
  assert.match(screen, /Finish later/);
  for (const id of GUIDE_IDS) assert.match(screen, new RegExp(`\\b${id}: [A-Z]`), `${id} has its pane`);
  assert.match(ui('screens/settings.mjs'), /href=\$\{href\('welcome', 'welcome'\)\}>Open the guided setup/);
  assert.match(ui('components/palette-commands.mjs'), /id: 'a:guide', label: 'Open the guided setup'/);
  assert.match(ui('screens/home.mjs'), /href=\$\{href\('welcome'\)\}/);
  assert.match(ui('index.html'), /styles\/screens\/welcome\.css/);
});
