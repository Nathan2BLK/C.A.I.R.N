// Hub 1.0 audit fixes (findings 1-13, 15, 16 of the hub audit): each test pins one defect so it cannot return.
// Server parts run a real hub on a throwaway home; UI parts call the real client modules with small browser stubs.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../core/hub/server.mjs';
import { doctorReport } from '../core/doctor.mjs';
import { readJson } from '../core/install/state.mjs';
import { readUserConfig } from '../core/config/user-config.mjs';
import { toHubError } from '../core/hub/util.mjs';
import { validateSettings, writeSettings, DEFAULT_SETTINGS } from '../core/hub/settings.mjs';

// Browser globals the client modules read at module scope (lib/api.mjs, lib/settings.mjs, lib/hooks.mjs).
globalThis.location ??= { search: '', hash: '' };
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.document ??= { documentElement: { dataset: {} }, querySelector: () => null, addEventListener() {}, hidden: false };

const { overviewModel, healthChips, improvementsEmpty, proposalGone } = await import('../hub/ui/lib/model.mjs');
const { healthChecks, groupChanges } = await import('../hub/ui/lib/model-setup.mjs');
const { parseHash } = await import('../hub/ui/lib/router.mjs');
const { platformOf, examplePath } = await import('../hub/ui/lib/platform.mjs');
const { exampleFolder } = await import('../core/hub/example-path.mjs');
const { diagnosticsText, setDiagnosticsVersion, scrub } = await import('../hub/ui/lib/diagnostics.mjs');
const { maintenanceNotices } = await import('../hub/ui/lib/model-maintenance.mjs');
const { settings, loadSettings, settingsNotices, savedNotes } = await import('../hub/ui/lib/settings.mjs');
const { copyText } = await import('../hub/ui/components/controls.mjs');

const ui = (path) => readFileSync(new URL(`../hub/ui/${path}`, import.meta.url), 'utf8');

/* ---------- a throwaway Cairn home and a hub on it ---------- */

function world({ config = { packs: ['core'] }, raw = null, homeName = '.cairn' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-hub-fix-'));
  const home = join(root, homeName);
  mkdirSync(join(home, 'usage'), { recursive: true });
  writeFileSync(join(home, 'config.json'), raw ?? JSON.stringify(config));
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

// The doctor looks for AI tools under the user profile: point it at the throwaway root while the hub runs.
async function withHub(w, fn, extra = {}) {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CAIRN_BRAIN: process.env.CAIRN_BRAIN };
  process.env.HOME = w.root;
  process.env.USERPROFILE = w.root;
  delete process.env.CAIRN_BRAIN;
  const roots = { copilot: join(w.root, 'none-copilot'), kiro: join(w.root, 'none-kiro'), vscode: join(w.root, 'none-vscode') };
  const hub = createHub({ home: w.home, vault: null, roots, ...extra });
  try {
    await hub.warm();
    const { port } = await hub.listen(0);
    const json = { 'content-type': 'application/json', 'x-cairn-token': hub.token };
    await fn({
      hub,
      get: (path) => request(port, { path }),
      post: (path, body) => request(port, { method: 'POST', path, body, headers: json }),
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

/* ---------- Finding 1: a failed or null doctor never freezes the UI ---------- */

test('finding 1: overviewModel survives health.doctor null and the Setup chip reads "Not run"', () => {
  const overview = { version: '1.0.0', health: { doctor: null, drift: null, check: 'warn', installed: null, issues: null }, alerts: [], proposals: { pending: 0 } };
  let m;
  assert.doesNotThrow(() => { m = overviewModel(overview); });
  assert.equal(m.health.doctor, null);
  const { chips } = healthChips(m.health);
  const setup = chips.find((c) => c.id === 'setup' || /setup/i.test(c.label));
  assert.ok(setup, 'a Setup chip is drawn');
  assert.equal(setup.value, 'Not run');
  // An older server's { status, summary } object still reads.
  assert.equal(overviewModel({ health: { doctor: { status: 'ok', summary: 'fine' } }, proposals: { pending: 0 } }).health.doctor, 'ok');
});

test('finding 1: every screen, the top bar chips, the palette and the drawer draw inside an error boundary', () => {
  const app = ui('app.mjs');
  assert.match(app, /<\$\{Boundary\} resetKey=\$\{route\.raw\} fallback=[\s\S]{0,400}CrashState[\s\S]{0,300}\$\{Screen \?/, 'the screen outlet is wrapped, resets on navigation and shows CrashState in the page');
  assert.match(app, /<\$\{Boundary\} what="the status chips"[^>]*><\$\{Chips\}/, 'the chips are drawn by a child component inside a boundary');
  assert.match(app, /<\$\{Boundary\} what="the command palette"/);
  assert.match(app, /<\$\{Boundary\} what="these details"/);
  assert.doesNotMatch(app, /chips=\$\{statusChips\(/, 'the App render itself no longer computes the chips (an error there would freeze everything)');
  const boundary = ui('components/boundary.mjs');
  assert.match(boundary, /componentDidCatch/);
  assert.match(boundary, /CrashState/);
  const states = ui('components/states.mjs');
  assert.match(states, /export function CrashState/);
  assert.match(states, /The rest of Cairn still works/);
  assert.match(states, /Copy diagnostics/);
});

test('finding 1: the Boundary turns a throwing child into CrashState and Retry clears it', async () => {
  const { Boundary } = await import('../hub/ui/components/boundary.mjs');
  const b = new Boundary({ what: 'the Usage screen', refetch: false, children: 'child' });
  b.setState = (patch) => { b.state = { ...b.state, ...(typeof patch === 'function' ? patch(b.state) : patch) }; };
  assert.equal(b.render(b.props, b.state), 'child');
  const saved = console.error;
  console.error = () => {};
  try { b.componentDidCatch(new TypeError("Cannot read properties of null (reading 'status')")); } finally { console.error = saved; }
  const vnode = b.render(b.props, b.state);
  assert.equal(vnode.props.what, 'the Usage screen');
  assert.match(vnode.props.error.message, /reading 'status'/);
  vnode.props.onRetry();
  assert.equal(b.state.error, null);
  b.props = { ...b.props, resetKey: 'a' };
  console.error = () => {};
  try { b.componentDidCatch('a string'); } finally { console.error = saved; }
  assert.ok(b.state.error instanceof Error, 'a thrown non-Error is wrapped');
  b.componentDidUpdate({ resetKey: 'a' });
  assert.ok(b.state.error, 'the same key keeps the error');
  b.props = { ...b.props, resetKey: 'b' };
  b.componentDidUpdate({ resetKey: 'a' });
  assert.equal(b.state.error, null, 'a new route clears it');
});

test('finding 1 + 2: a corrupt config gives an error alert naming the file; install preview answers 409 config_unreadable', async () => {
  const w = world({ raw: '{ "vault": "/x", ' });
  try {
    await withHub(w, async ({ get, post }) => {
      const overview = await get('/api/overview');
      assert.equal(overview.status, 200);
      const { data } = overview.json;
      assert.equal(data.health.doctor, 'error');
      assert.ok(data.health.issues.includes('config'));
      const alert = data.alerts.find((a) => a.level === 'error' && /config\.json/.test(a.message));
      assert.ok(alert, `an error alert names config.json: ${JSON.stringify(data.alerts)}`);
      assert.match(alert.message, /Fix or delete/);
      const doctor = await post('/api/actions/doctor', {});
      assert.equal(doctor.status, 200, 'the setup check itself runs');
      assert.ok(doctor.json.data.result.findings.some((f) => f.rule === 'config-invalid' && /config\.json/.test(f.message)));
      const install = await post('/api/actions/install', { preview: true });
      assert.equal(install.status, 409);
      assert.equal(install.json.error.code, 'config_unreadable');
      assert.match(install.json.error.message, /^The Cairn config .*config\.json cannot be read \(.+\); fix or remove it/);
      assert.doesNotMatch(install.text, /"file"/, 'no unredacted extra field');
    });
  } finally { w.cleanup(); }
});

test('finding 1: a doctor that throws is an error alert with its reason, and Home still renders', async () => {
  const w = world();
  try {
    await withHub(w, async ({ hub, get }) => {
      hub.data.doctor.compute = async () => { throw new Error('disk on fire'); };
      hub.data.invalidate('doctor');
      const { json } = await get('/api/overview');
      assert.ok(json.data.alerts.some((a) => a.level === 'error' && a.message === 'The setup check failed: disk on fire' && a.action === 'doctor'));
      assert.doesNotThrow(() => overviewModel(json.data));
    });
  } finally { w.cleanup(); }
});

/* ---------- Finding 2: unreadable JSON names the file, doctor reports it instead of crashing ---------- */

test('finding 2: readJson and readUserConfig name the file; doctor turns it into an error finding', () => {
  const w = world({ raw: '{ "vault": ' });
  try {
    mkdirSync(join(w.home, 'rendered', 'install'), { recursive: true });
    writeFileSync(join(w.home, 'rendered', 'install', 'manifest.json'), '{"files": [');
    assert.throws(() => readJson(join(w.home, 'config.json')), (error) => error.code === 'unreadable_json' && /Cannot read .*config\.json: .+\. Fix or delete it/.test(error.message));
    assert.throws(() => readUserConfig({ home: w.home }), (error) => error.code === 'unreadable_json');
    const mapped = toHubError(Object.assign(new Error('x'), { code: 'unreadable_json', path: '/h/.cairn/config.json', reason: 'Unexpected end' }));
    assert.equal(mapped.status, 409);
    assert.equal(mapped.code, 'config_unreadable');
    let report;
    assert.doesNotThrow(() => { report = doctorReport({ home: w.home, detectTools: () => [], detectEngine: () => null }); });
    assert.equal(report.config.readable, false);
    const config = report.findings.find((f) => f.rule === 'config-invalid');
    assert.equal(config.severity, 'error');
    assert.match(config.message, /config\.json is not valid JSON/);
    assert.ok(config.fix);
    assert.ok(report.findings.some((f) => f.rule === 'install-manifest-invalid' && /manifest\.json/.test(f.message)), 'a half-written install manifest too');
    // The Setup model shows both first, as errors with their fix.
    const checks = healthChecks(report, { tools: [] });
    assert.equal(checks[0].id, 'config');
    assert.equal(checks[0].status, 'error');
    assert.ok(checks.some((c) => c.id === 'manifest' && c.status === 'error'));
  } finally { w.cleanup(); }
});

/* ---------- Finding 3: a configured brain that is out of reach is named, not "no brain yet" ---------- */

test('finding 3: a configured missing vault is reported as missing, with its path, in doctor, the overview and Setup', async () => {
  const w = world({ config: { vault: join(tmpdir(), 'cairn-gone-brain-does-not-exist') } });
  const saved = process.env.CAIRN_BRAIN;
  delete process.env.CAIRN_BRAIN;
  try {
    const report = doctorReport({ home: w.home, detectTools: () => [], detectEngine: () => null });
    assert.equal(report.vault.found, false);
    assert.equal(report.vault.missing, true);
    assert.match(report.vault.missingPath, /cairn-gone-brain-does-not-exist$/);
    assert.equal(report.vault.path, null, 'path stays null so nothing reads a folder that is not there');
    assert.ok(report.findings.some((f) => f.rule === 'vault-missing'));
    await withHub(w, async ({ get }) => {
      const { json } = await get('/api/overview');
      const alert = json.data.alerts.find((a) => /not reachable/.test(a.message));
      assert.ok(alert, JSON.stringify(json.data.alerts));
      assert.match(alert.message, /cairn-gone-brain-does-not-exist/);
      assert.equal(alert.route, 'setup');
      const m = overviewModel(json.data);
      const row = m.alerts.find((a) => /not reachable/.test(a.title));
      assert.deepEqual(row.action, { route: 'setup', id: 'brain', label: 'Open Setup' });
    });
  } finally {
    if (saved !== undefined) process.env.CAIRN_BRAIN = saved;
    w.cleanup();
  }
  const checks = healthChecks({ vault: { path: null, found: false, missing: true, missingPath: '/x/brain' } }, { tools: [] });
  const vault = checks.find((c) => c.id === 'vault');
  assert.match(vault.detail, /Brain folder not found at \/x\/brain/);
  assert.equal(vault.missing, true);
  assert.doesNotMatch(vault.detail, /No brain/);
});

/* ---------- Finding 4: an invalid settings.json is shown and kept before the first save ---------- */

test('finding 4: a PUT over an invalid settings.json keeps settings.json.broken-<date> and says so', async () => {
  const w = world();
  try {
    mkdirSync(join(w.home, 'hub'), { recursive: true });
    writeFileSync(join(w.home, 'hub', 'settings.json'), 'garbage{');
    await withHub(w, async ({ get, put }) => {
      const before = await get('/api/settings');
      assert.ok(before.json.notes.some((n) => /settings\.json are invalid/.test(n)));
      const saved = await put('/api/settings', { theme: 'light' });
      assert.equal(saved.status, 200);
      const copies = readdirSync(join(w.home, 'hub')).filter((name) => name.startsWith('settings.json.broken-'));
      assert.equal(copies.length, 1);
      assert.match(copies[0], /^settings\.json\.broken-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/);
      assert.equal(readFileSync(join(w.home, 'hub', copies[0]), 'utf8'), 'garbage{', 'the old content is kept byte for byte');
      assert.ok(saved.json.notes.some((n) => /kept as .*settings\.json\.broken-/.test(n)));
      const again = await put('/api/settings', { theme: 'dark' });
      assert.equal(again.json.notes.length, 0, 'a valid file is not copied again');
    });
  } finally { w.cleanup(); }
});

test('finding 4: the Settings store keeps the server notes, and the notice names the file', async () => {
  const env = { schema: 'cairn.hub/1', resource: 'settings', data: { ...DEFAULT_SETTINGS, layout: [] }, notes: ['hub settings at ~/.cairn/hub/settings.json are invalid (Unexpected token \'g\', "garbage{\n" is not valid JSON); defaults are used until they are saved again'] };
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => env });
  try {
    await loadSettings();
  } finally { globalThis.fetch = savedFetch; }
  assert.deepEqual(settings.get().notes, env.notes);
  const notices = settingsNotices(settings.get().notes);
  assert.equal(notices.invalid, true);
  assert.equal(notices.items[0].tone, 'warn');
  assert.match(notices.items[0].text, /~\/\.cairn\/hub\/settings\.json could not be read/);
  assert.match(notices.items[0].text, /settings\.json\.broken-/);
  savedNotes({ notes: ['the settings file that could not be read was kept as ~/.cairn/hub/settings.json.broken-x'] });
  const after = settingsNotices(settings.get().notes);
  assert.equal(after.invalid, false, 'after a save the file is valid again');
  assert.equal(after.items[0].tone, 'info');
  savedNotes({ notes: ['Saved in this browser (sample data mode).'] });
  assert.deepEqual(settings.get().notes, []);
  assert.match(ui('screens/settings.mjs'), /settingsNotices\(s\.notes\)/);
});

/* ---------- Finding 5: a malformed % in the address never blanks the app ---------- */

test('finding 5: parseHash tolerates a malformed % and keeps encoded query values', () => {
  let route;
  assert.doesNotThrow(() => { route = parseHash('#/%E0%A4%A'); });
  assert.equal(route.name, 'not-found');
  assert.equal(parseHash('#/brain?q=' + encodeURIComponent('R&D')).query.q, 'R&D');
  assert.equal(parseHash('#/brain?q=' + encodeURIComponent('100% sure?')).query.q, '100% sure?');
  assert.equal(parseHash('#/improvements/' + encodeURIComponent('a b')).params.id, 'a b');
  assert.equal(parseHash('#/improvements/100%').params.id, '100%', 'a lone % stays as typed');
  assert.equal(parseHash('#/brain?note=%E0%A4%A').name, 'brain', 'a malformed query value does not throw either');
  assert.equal(parseHash('').name, 'home');
});

/* ---------- Finding 6: not installed is the one thing that needs you ---------- */

test('finding 6: health.installed false raises an attention alert with the install action', async () => {
  const w = world();
  try {
    await withHub(w, async ({ get }) => {
      const { json } = await get('/api/overview');
      assert.equal(json.data.health.installed, false, 'a fresh home has nothing installed');
      const alert = json.data.alerts.find((a) => a.action === 'install' && a.level === 'attention');
      assert.ok(alert, JSON.stringify(json.data.alerts));
      const m = overviewModel(json.data);
      assert.ok(m.alerts.some((a) => a.level !== 'info' && a.action && a.action.action === 'install'));
    });
  } finally { w.cleanup(); }
});

/* ---------- Finding 7: an invalid maintenance.json is shown and kept ---------- */

test('finding 7: an invalid maintenance.json is named in the notes, shown as a warning, and kept before the next save', async () => {
  const w = world();
  try {
    mkdirSync(join(w.home, 'hub'), { recursive: true });
    writeFileSync(join(w.home, 'hub', 'maintenance.json'), '[1,2');
    await withHub(w, async ({ get, post }) => {
      const { json } = await get('/api/maintenance');
      const note = json.notes.find((n) => /maintenance\.json is not valid JSON/.test(n));
      assert.ok(note);
      const [notice] = maintenanceNotices(json.notes);
      assert.equal(notice.tone, 'warn');
      assert.match(notice.text, /maintenance\.json could not be read, so every job shows as off/);
      const id = json.data.jobs[0].id;
      const set = await post('/api/actions/maintenance-set', { job: id, enabled: false });
      assert.equal(set.status, 200, set.text);
      assert.ok(readdirSync(join(w.home, 'hub')).some((name) => name.startsWith('maintenance.json.broken-')));
    });
  } finally { w.cleanup(); }
  assert.match(ui('components/background.mjs'), /maintenanceNotices\(res\.env && res\.env\.notes\)/);
});

/* ---------- Finding 8: an unreadable audit is not "no audit yet" ---------- */

test('finding 8: an unreadable audit gives a warn alert and the Improvements empty state says so', async () => {
  const w = world();
  try {
    mkdirSync(join(w.home, 'audit'), { recursive: true });
    writeFileSync(join(w.home, 'audit', 'latest.json'), 'nope');
    await withHub(w, async ({ get }) => {
      const { json } = await get('/api/overview');
      assert.ok(!json.data.alerts.some((a) => a.message === 'No audit yet'));
      assert.ok(json.data.alerts.some((a) => a.level === 'warn' && /audit is unreadable/.test(a.message) && a.action === 'audit'));
      const audit = await get('/api/audit');
      assert.equal(audit.json.error.code, 'audit_unreadable');
      const empty = improvementsEmpty({ status: audit.status, code: audit.json.error.code });
      assert.equal(empty.unreadable, true);
      assert.match(empty.title, /unreadable/);
    });
  } finally { w.cleanup(); }
  assert.equal(improvementsEmpty(null).title, 'This fills after your first audit');
});

/* ---------- Finding 9: copying never throws and always says what happened ---------- */

test('finding 9: copyText reports a refused clipboard with a warn toast and never throws', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const toasts = [];
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: () => Promise.reject(new Error('Write permission denied.')) } } });
    assert.equal(await copyText('cairn doctor', { notify: (t) => toasts.push(t) }), false);
    assert.equal(toasts[0].tone, 'warn');
    assert.match(toasts[0].body, /cairn doctor/);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
    assert.equal(await copyText('x', { notify: (t) => toasts.push(t) }), false, 'no clipboard API at all');
    let written = null;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (text) => { written = text; } } } });
    assert.equal(await copyText('cairn hub', { notify: (t) => toasts.push(t) }), true);
    assert.equal(written, 'cairn hub');
    assert.equal(toasts.length, 2, 'a successful copy shows no toast (the button says Copied)');
  } finally {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved);
    else delete globalThis.navigator;
  }
  const controls = ui('components/controls.mjs');
  assert.match(controls, /export function CommandHint[\s\S]*useCopied\(\)[\s\S]*Copied/);
  assert.doesNotMatch(ui('screens/settings.mjs'), /navigator\.clipboard/, 'Settings copies through CopyButton');
});

/* ---------- Finding 10: wording and paths follow the OS ---------- */

test('example folders follow the OS, in the brain forms and in the hub\'s answers', () => {
  assert.equal(examplePath('linux', 'Brains'), '/home/you/Brains');
  assert.equal(examplePath('windows', 'Documents/life-brain'), 'C:\\Users\\you\\Documents\\life-brain');
  assert.equal(exampleFolder('Brains', 'linux'), '/home/you/Brains');
  assert.equal(exampleFolder('Brains', 'darwin'), '/Users/you/Brains');
  assert.equal(exampleFolder('Documents/life-brain', 'win32'), 'C:\\Users\\you\\Documents\\life-brain');
  for (const file of ['brains-home', 'brains-folder', 'brain-add-dialog']) {
    assert.doesNotMatch(ui(`components/${file}.mjs`), /C:\\|In Explorer/, file);
  }
});

test('finding 10: on Linux and macOS no Windows path or wording appears in Setup or Settings', () => {
  assert.equal(platformOf({ platform: 'Linux x86_64' }), 'linux');
  assert.equal(platformOf({ platform: 'MacIntel' }), 'mac');
  assert.equal(platformOf({ platform: 'Win32' }), 'windows');
  assert.equal(platformOf({ userAgentData: { platform: 'Windows' } }), 'windows');
  const doctor = { vault: { found: false }, git: { available: false }, sqlite: { fts5: true }, node: { supported: true } };
  for (const platform of ['linux', 'mac']) {
    const text = JSON.stringify(healthChecks(doctor, { tools: [], platform }));
    assert.doesNotMatch(text, /C:\\\\|Windows/, platform);
    assert.match(text, new RegExp(examplePath(platform).replaceAll('/', '\\/')));
  }
  assert.match(JSON.stringify(healthChecks(doctor, { tools: [], platform: 'windows' })), /Git for Windows/);
  const settingsScreen = ui('screens/settings.mjs');
  assert.doesNotMatch(settingsScreen, /follows Windows/);
  assert.match(settingsScreen, /osName\(PLATFORM\)/);
  assert.doesNotMatch(ui('components/vault-connect.mjs'), /placeholder="C:/);
});

/* ---------- Finding 11: previews show where this hub really writes ---------- */

test('finding 11: job previews list paths under this hub home, and install groups name the real folder', async () => {
  // A hub run with --home (the demo, a sandbox): its files are not under ~/.cairn, and the preview says so.
  const w = world({ homeName: 'demo-home' });
  try {
    await withHub(w, async ({ post }) => {
      const collect = await post('/api/actions/collect', { preview: true });
      assert.equal(collect.status, 200);
      assert.match(collect.json.data.writes[0], /^~[\\/]demo-home[\\/]usage[\\/]ledger\.jsonl \(new rows\)$/);
      assert.ok(collect.json.data.writes.every((path) => !path.startsWith('~/.cairn')), collect.json.data.writes.join(', '));
      const support = await post('/api/actions/support-report', { preview: true });
      assert.match(support.json.data.writes[0], /^~[\\/]demo-home[\\/]support[\\/]/);
    });
  } finally { w.cleanup(); }
  const [group] = groupChanges([{ path: '/tmp/demo/home/.copilot/agents/x.md', action: 'create' }]);
  assert.equal(group.home, '/tmp/demo/home/.copilot');
  assert.equal(groupChanges(['~/.kiro/steering/a.md'])[0].home, '~/.kiro');
});

/* ---------- Finding 12: inherited keys are unknown settings keys ---------- */

test('finding 12: PUT /api/settings refuses toString, constructor and __proto__', async () => {
  assert.throws(() => validateSettings({ ...DEFAULT_SETTINGS, layout: [], toString: 1 }), /unknown settings key: toString/);
  const w = world();
  try {
    assert.throws(() => writeSettings(w.home, JSON.parse('{"__proto__":{"theme":"light"}}')), /unknown settings key: __proto__/);
    await withHub(w, async ({ put }) => {
      for (const body of ['{"toString":1}', '{"constructor":{}}', '{"theme":"light","valueOf":[]}', '{"__proto__":{}}', '{"hasOwnProperty":1}']) {
        const res = await put('/api/settings', body);
        assert.equal(res.status, 400, body);
        assert.equal(res.json.error.code, 'invalid_settings', body);
      }
      assert.equal(existsSync(join(w.home, 'hub', 'settings.json')), false, 'nothing was saved');
    });
  } finally { w.cleanup(); }
});

/* ---------- Finding 13 and 15: a bad or unknown proposal id ---------- */

test('finding 13: GET /api/proposals/<malformed %> answers 400 bad_path; finding 15: an unknown id is "gone", not Retry', async () => {
  const w = world();
  try {
    await withHub(w, async ({ get }) => {
      const bad = await get('/api/proposals/%E0%A4%A');
      assert.equal(bad.status, 400);
      assert.equal(bad.json.error.code, 'bad_path');
      assert.equal(bad.json.schema, 'cairn.hub/1');
      const missing = await get('/api/proposals/does-not-exist');
      assert.equal(missing.status, 404);
      assert.equal(proposalGone({ status: missing.status, code: missing.json.error.code }), true);
    });
  } finally { w.cleanup(); }
  assert.equal(proposalGone({ status: 500 }), false);
  assert.equal(proposalGone({ status: 0 }), false);
  assert.match(ui('screens/improvements.mjs'), /proposalGone\(res\.error\)[\s\S]*This improvement no longer exists[\s\S]*Show all improvements/);
});

/* ---------- Finding 16: a future baseline split is refused at the preview ---------- */

test('finding 16: the baseline preview refuses a split after today (UTC) and accepts today', async () => {
  const w = world();
  try {
    await withHub(w, async ({ post }) => {
      const future = await post('/api/actions/baseline', { split: '2099-01-01', preview: true });
      assert.equal(future.status, 400);
      assert.equal(future.json.error.code, 'invalid_arguments');
      assert.match(future.json.error.message, /after today/);
      const today = new Date().toISOString().slice(0, 10);
      const ok = await post('/api/actions/baseline', { split: today, preview: true });
      assert.equal(ok.status, 200, ok.text);
    });
  } finally { w.cleanup(); }
});

/* ---------- Nice to have: Copy diagnostics carries no personal paths or content ---------- */

test('copy diagnostics: version, OS, screen and request, with paths and quoted text folded away', () => {
  setDiagnosticsVersion('1.0.0');
  const error = Object.assign(new Error('Note not found: "Salary review" in /home/alex/brain and C:\\Users\\alex\\x'), { status: 404, code: 'not_found', resource: '/api/brain/note?path=Private%2Fsalary.md' });
  const text = diagnosticsText({ error, where: '#/brain?q=salary', nav: { platform: 'Linux x86_64' }, at: new Date('2026-12-15T10:00:00Z') });
  assert.match(text, /Version: 1\.0\.0/);
  assert.match(text, /OS: Linux/);
  assert.match(text, /Screen: #\/brain$/m);
  assert.match(text, /Request: \/api\/brain\/note$/m);
  assert.match(text, /Status: 404/);
  assert.match(text, /Code: not_found/);
  assert.doesNotMatch(text, /alex|salary|Salary/i);
  const crash = new TypeError("Cannot read properties of null (reading 'status')");
  crash.stack = `TypeError: x\n    at overviewModel (http://127.0.0.1:4801/lib/model.mjs:240:30)\n    at App (http://127.0.0.1:4801/app.mjs:120:5)`;
  const crashText = diagnosticsText({ error: crash, kind: 'crash', where: '#/usage', nav: { platform: 'MacIntel' } });
  assert.match(crashText, /At: lib\/model\.mjs:240, app\.mjs:120/);
  assert.match(crashText, /OS: macOS/);
  assert.equal(scrub('/Users/sam/Documents/brain'), '~/Documents/brain');
});
