// Hub 1.0, first-time user touches: the theme "System (now dark)", the not-found search, a failed job's log in the jobs dock, the 60-second tour and the
// shortcuts sheet's recent items. Server parts run a real hub on a throwaway home; UI parts call the real
// client modules with small browser stubs.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../core/hub/server.mjs';
import { DEFAULT_SETTINGS, validateSettings, writeSettings } from '../core/hub/settings.mjs';

globalThis.location ??= { search: '', hash: '' };
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.document ??= { documentElement: { dataset: {} }, querySelector: () => null, getElementById: () => null, addEventListener() {}, hidden: false };

const { themeOptions, fromApi, toApi, settings } = await import('../hub/ui/lib/settings.mjs');
const { searchTermFromPath, recentRows, pushRecent } = await import('../hub/ui/lib/model-palette.mjs');
const { dockRows, logTail } = await import('../hub/ui/lib/model-activity.mjs');
const { TOUR_STEPS, tourStep, shouldOfferTour, tour, startTour, moveTour, endTour } = await import('../hub/ui/lib/tour.mjs');

const ui = (path) => readFileSync(new URL(`../hub/ui/${path}`, import.meta.url), 'utf8');

/* ---------- a throwaway Cairn home and a hub on it ---------- */

function world({ config = '{"packs":["core"]}' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-hub-firstrun-'));
  const home = join(root, '.cairn');
  mkdirSync(join(home, 'usage'), { recursive: true });
  mkdirSync(join(home, 'hub'), { recursive: true });
  if (config !== null) writeFileSync(join(home, 'config.json'), config);
  return { root, home, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function request(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolvePromise({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

async function withHub(w, fn) {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CAIRN_BRAIN: process.env.CAIRN_BRAIN, CAIRN_HOME: process.env.CAIRN_HOME };
  process.env.HOME = w.root;
  process.env.USERPROFILE = w.root;
  delete process.env.CAIRN_BRAIN;
  delete process.env.CAIRN_HOME;
  const roots = { copilot: join(w.root, 'none-copilot'), kiro: join(w.root, 'none-kiro'), vscode: join(w.root, 'none-vscode') };
  const hub = createHub({ home: w.home, vault: null, roots });
  try {
    await hub.warm();
    const { port } = await hub.listen(0);
    const json = { 'content-type': 'application/json', 'x-cairn-token': hub.token };
    await fn({
      hub,
      get: (path) => request(port, { path }),
      post: (path, body, headers = json) => request(port, { method: 'POST', path, body, headers }),
      put: (path, body) => request(port, { method: 'PUT', path, body, headers: json }),
    });
  } finally {
    await hub.close?.();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/* ---------- b. Theme "System (now dark)" ---------- */

test('theme: System says what it resolves to, and the screens follow the OS live', () => {
  const dark = themeOptions(true).find((t) => t.value === 'system');
  const light = themeOptions(false).find((t) => t.value === 'system');
  assert.equal(dark.label, 'System (now dark)');
  assert.equal(light.label, 'System (now light)');
  assert.match(dark.title, /dark \(Slate\)/);
  assert.equal(themeOptions(true).find((t) => t.value === 'dark').label, 'Slate', 'the others keep their names');
  assert.match(ui('screens/settings.mjs'), /useMediaQuery\('\(prefers-color-scheme: dark\)'\)[\s\S]*themeOptions\(systemDark\)/);
  assert.match(ui('app.mjs'), /useMediaQuery\('\(prefers-color-scheme: dark\)'\)/, 'the top bar theme button follows too');
  assert.match(ui('lib/settings.mjs'), /systemDark\.addEventListener\('change'/, 'the page itself switches at once');
});

/* ---------- c. Not-found: search for the last segment ---------- */

test('not found: "Search for …" opens the palette with the last segment of the address', () => {
  assert.equal(searchTermFromPath('/notes/retry-policy'), 'retry policy');
  assert.equal(searchTermFromPath('/brain/Agent_contract.md?x=1'), 'Agent contract');
  assert.equal(searchTermFromPath('/x'), null, 'one letter is not worth a search');
  assert.equal(searchTermFromPath(''), null);
  assert.equal(searchTermFromPath('/100% uptime'), '100% uptime', 'a stray % stays as typed');
  assert.equal(searchTermFromPath(`/${'a'.repeat(300)}`).length, 60);
  const app = ui('app.mjs');
  assert.match(app, /label: `Search for ‘\$\{term\}’`, onClick: \(\) => ui\.set\(\{ palette: true, paletteQuery: term \}\)/);
  assert.match(app, /<\$\{NotFound\} route=\$\{route\} \/>/);
  assert.match(app, /query=\$\{u\.paletteQuery \|\| ''\}/);
  assert.match(ui('components/palette.mjs'), /useState\(\(\) => String\(initialQuery \|\| ''\)\.slice\(0, 200\)\)/);
});

/* ---------- d. Jobs dock: a failed job's last log lines ---------- */

test('jobs dock: a failed job carries its last log lines; a running or done one does not', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  const at = (min) => new Date(now.getTime() - min * 60000).toISOString();
  const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);
  const jobs = [
    { id: 'f', kind: 'baseline', status: 'failed', startedAt: at(3), finishedAt: at(2), error: { message: 'split is after today' }, log: ['', ...lines, '   '], logOmitted: 7 },
    { id: 'r', kind: 'collect', status: 'running', startedAt: at(1), log: ['Reading'] },
    { id: 'quiet', kind: 'audit', status: 'failed', startedAt: at(3), finishedAt: at(2), error: { message: 'x' }, log: [] },
  ];
  const rows = dockRows(jobs, { now });
  const failed = rows.find((r) => r.id === 'f');
  assert.equal(failed.log.lines.length, 50);
  assert.equal(failed.log.lines[49], 'line 60');
  assert.equal(failed.log.omitted, 7 + 10, 'what the API dropped plus what the dock drops');
  assert.equal(rows.find((r) => r.id === 'r').log, null);
  assert.equal(rows.find((r) => r.id === 'quiet').log, null, 'no log, no toggle');
  assert.equal(logTail({ log: ['x'.repeat(1000)] }).lines[0].length, 400);
  const dock = ui('components/activity.mjs');
  assert.match(dock, /aria-expanded=\$\{String\(open\.has\(r\.id\)\)\} aria-controls=\$\{`jd-log-\$\{r\.id\}`\}/);
  assert.match(dock, /Show the log/);
});

/* ---------- e. The 60-second tour ---------- */

test('tour: five steps on parts every screen has, offered once, stored in the hub settings', () => {
  assert.deepEqual(TOUR_STEPS.map((s) => s.id), ['rail', 'palette', 'chips', 'setup', 'settings']);
  const shell = ui('components/shell.mjs');
  assert.match(shell, /class="rail"/);
  assert.match(shell, /class="palette-trigger"/);
  assert.match(shell, /class="topbar-chips"/);
  assert.ok(TOUR_STEPS.find((s) => s.id === 'setup').target[0].includes('href="#/setup"'));
  assert.ok(TOUR_STEPS.every((s) => s.title && s.body && ['right', 'bottom'].includes(s.place)));
  assert.deepEqual(tourStep(0), { index: 0, step: TOUR_STEPS[0], label: 'Step 1 of 5', first: true, last: false });
  assert.equal(tourStep(9).label, 'Step 5 of 5');
  assert.equal(tourStep(4).last, true);

  assert.equal(shouldOfferTour({ tour: null, loaded: true }), true);
  assert.equal(shouldOfferTour({ tour: 'offered', loaded: true }), false);
  assert.equal(shouldOfferTour({ tour: 'done', loaded: true }), false);
  assert.equal(shouldOfferTour({ tour: null, loaded: false }), false, 'not before the settings are known');
  assert.equal(shouldOfferTour({ tour: null, loaded: true }, { invalidSettings: true }), false, 'never over unreadable settings (a save would replace them)');

  // hub-settings/1 key `tour`: null, offered or done; a file without it reads as null.
  const base = { ...DEFAULT_SETTINGS, layout: [] };
  assert.equal(validateSettings({ ...base, tour: 'done' }).tour, 'done');
  assert.equal(validateSettings({ ...base, tour: undefined }).tour, null);
  assert.throws(() => validateSettings({ ...base, tour: 'later' }), /tour must be null or one of offered, done/);
  assert.equal(fromApi({ tour: 'offered' }).tour, 'offered');
  assert.equal(fromApi({ tour: 'weird' }).tour, null);
  assert.equal(toApi({ ...fromApi({}), tour: 'done' }).tour, 'done');
});

test('tour: start, move, end; ending marks it done and gives the focus back', () => {
  let focused = 0;
  const opener = { isConnected: true, focus: () => { focused += 1; } };
  settings.set({ tour: null });
  startTour({ from: opener });
  assert.deepEqual(tour.get(), { open: true, step: 0 });
  moveTour(1); moveTour(1);
  assert.equal(tour.get().step, 2);
  moveTour(10);
  assert.equal(tour.get().step, 4, 'never past the last step');
  moveTour(-10);
  assert.equal(tour.get().step, 0);
  endTour();
  assert.equal(tour.get().open, false);
  assert.equal(settings.get().tour, 'done', 'never offered again');
  assert.equal(focused, 1, 'focus back where it was');
  endTour();
  assert.equal(focused, 1, 'a second end does nothing');
});

test('tour: mounted once, offered on Home only, started from Settings › Help, the palette and the shortcuts sheet', () => {
  const app = ui('app.mjs');
  assert.match(app, /<\$\{Boundary\} what="the tour" compact fallback=\$\{null\}><\$\{CoachMarks\} \/>/);
  const home = ui('screens/home.mjs');
  assert.equal((home.match(/<\$\{TourOffer\} \/>/g) || []).length, 2, 'the dashboard and the first-run Home');
  for (const screen of ['setup', 'usage', 'quality', 'improvements', 'brain', 'team', 'settings']) {
    assert.doesNotMatch(ui(`screens/${screen}.mjs`), /TourOffer/, `${screen} does not offer it`);
  }
  assert.match(ui('screens/settings.mjs'), /title="The 60-second tour"[\s\S]{0,400}startTour\(/);
  assert.match(ui('components/palette-commands.mjs'), /id: 'a:tour', label: 'Take the 60-second tour'/);
  const tourUi = ui('components/tour.mjs');
  assert.match(tourUi, /e\.key !== 'Escape' \|\| document\.querySelector\('dialog\[open\]'\)/, 'Escape ends it, after any dialog above it');
  assert.match(tourUi, /classList\.add\('is-coached'\)/);
  assert.doesNotMatch(tourUi, /style=/, 'no inline style (CSP)');
  const css = ui('styles/components.css');
  assert.match(css, /\.is-coached \{ anchor-name: --coach;/);
  assert.match(css, /@supports \(anchor-name: --coach\)/);
  assert.match(ui('styles/base.css'), /prefers-reduced-motion/, 'lift-in drops to nothing under reduced motion');
});

/* ---------- f. The shortcuts sheet: the tour and the palette's recent items ---------- */

test('shortcuts sheet: lists the tour and the palette recent items (labels kept from now on)', () => {
  let list = pushRecent([], { id: 'screen:usage', kind: 'command', label: 'Usage' });
  list = pushRecent(list, { id: 'note:own:a.md', kind: 'note', note: { title: 'Retry policy', path: 'a.md' } });
  list = [...list, { id: 'old-entry', kind: 'command' }];
  assert.deepEqual(recentRows(list), [
    { id: 'note:own:a.md', label: 'Retry policy', kind: 'note' },
    { id: 'screen:usage', label: 'Usage', kind: 'command' },
  ], 'newest first; an older entry without a label is left out');
  assert.equal(recentRows(Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, kind: 'command', label: `C${i}` }))).length, 5);
  assert.deepEqual(recentRows(null), []);
  assert.match(ui('components/palette.mjs'), /\{ id: item\.id, kind: 'command', label: item\.label \}/);
  const shell = ui('components/shell.mjs');
  assert.match(shell, /Take the 60-second tour/);
  assert.match(shell, /Recent in the palette/);
  assert.match(ui('app.mjs'), /onRecent=\$\{\(r\) => ui\.set\(\{ shortcuts: false, palette: true, paletteQuery: r\.label \}\)\}/);
});

test('PUT /api/settings stores the tour state and refuses anything else', async () => {
  const w = world();
  try {
    await withHub(w, async ({ put, get }) => {
      assert.equal((await get('/api/settings')).json.data.tour, null);
      assert.equal((await put('/api/settings', { tour: 'offered' })).status, 200);
      assert.equal((await get('/api/settings')).json.data.tour, 'offered');
      const bad = await put('/api/settings', { tour: true });
      assert.equal(bad.status, 400);
      assert.equal((await get('/api/settings')).json.data.tour, 'offered');
    });
    // A settings file written before the tour existed loads with tour: null and keeps the rest.
    writeFileSync(join(w.home, 'hub', 'settings.json'), JSON.stringify({ ...DEFAULT_SETTINGS, layout: [], tour: undefined, theme: 'light' }));
    assert.equal(writeSettings(w.home, { density: 'compact' }).tour, null);
  } finally { w.cleanup(); }
});
