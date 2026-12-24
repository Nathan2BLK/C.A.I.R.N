// The hub as a background app: supervisor (restart after update, crash backoff), sign-in start plans,
// maintenance jobs (config, scheduler, brains pull/index) and the hub API and actions that drive them.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { posix, dirname, join } from 'node:path';
import test from 'node:test';
import { runHub } from '../cli/commands/hub.mjs';
import { runService } from '../cli/commands/service.mjs';
import { composeTemplate } from '../core/brain/templates/compose.mjs';
import { materializeTemplate } from '../core/brain/templates/materialize.mjs';
import { upsertBrain } from '../core/brain/brains.mjs';
import { fastForward, indexBrains, pullBrains } from '../core/hub/maintenance-work.mjs';
import {
  MAINTENANCE_IDS, MaintenanceScheduler, maintenanceStatePath, readMaintenanceConfig, readMaintenanceState, writeMaintenanceJob,
} from '../core/hub/maintenance.mjs';
import { createHub } from '../core/hub/server.mjs';
import { MAINTENANCE_KINDS, workerRunner } from '../core/hub/jobs.mjs';
import { appBrowser } from '../core/service/app-window.mjs';
import { autostartEnabled, autostartPlan, autostartState, disableAutostart, enableAutostart, RUN_KEY, RUN_VALUE } from '../core/service/autostart.mjs';
import { waitForStop } from '../core/service/client.mjs';
import { readServiceState, serviceStatePath } from '../core/service/state.mjs';
import { backoffMs, RESTART_EXIT, runSupervisor } from '../core/service/supervisor.mjs';
import { launchKey } from '../core/hub/launch.mjs';

const sandbox = (t, prefix = 'cairn-service-') => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// ---- supervisor ----

function fakeSpawner(codes) {
  const calls = [];
  const spawnChild = (command, args, options) => {
    const child = new EventEmitter();
    child.pid = 1000 + calls.length;
    child.kill = () => setImmediate(() => child.emit('exit', null, 'SIGTERM'));
    calls.push({ command, args, options });
    const code = codes.shift();
    if (code !== undefined) setImmediate(() => child.emit('exit', code, null));
    return child;
  };
  return { spawnChild, calls };
}

test('supervisor: restarts the hub on exit 75 with the same token, stops on 0, clears its state', async (t) => {
  const home = join(sandbox(t), '.cairn');
  const { spawnChild, calls } = fakeSpawner([RESTART_EXIT, RESTART_EXIT, 0]);
  const lines = [];
  const code = await runSupervisor({ home, port: 4777, spawnChild, signals: new EventEmitter(), log: (line) => lines.push(line), sleep: async () => {} });
  assert.equal(code, 0);
  assert.equal(calls.length, 3, 'started three times');
  assert.ok(calls[0].args.includes('--supervised') && calls[0].args.includes('--no-open'));
  assert.deepEqual(calls[0].args.slice(calls[0].args.indexOf('--port'), calls[0].args.indexOf('--port') + 2), ['--port', '4777']);
  const tokens = new Set(calls.map((call) => call.options.env.CAIRN_HUB_TOKEN));
  assert.equal(tokens.size, 1, 'every child gets the same token');
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(existsSync(serviceStatePath(home)), false, 'state removed after a clean stop');
  assert.ok(lines.some((line) => /asked for a restart/.test(line)));
});

test('supervisor: waits longer after each crash and gives up after too many', async (t) => {
  const home = join(sandbox(t), '.cairn');
  const { spawnChild, calls } = fakeSpawner([1, 1, 1, 1, 1]);
  const waits = [];
  let clock = 0;
  const code = await runSupervisor({ home, spawnChild, signals: new EventEmitter(), log: () => {}, sleep: async (ms) => { waits.push(ms); clock += ms; }, now: () => clock, maxCrashes: 3 });
  assert.equal(code, 1);
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [1000, 2000]);
  assert.equal(readServiceState(home).status, 'failed');
  assert.equal(backoffMs(10), 30_000, 'capped at 30 s');
});

test('supervisor: a signal stops the child and the supervisor', async (t) => {
  const home = join(sandbox(t), '.cairn');
  const { spawnChild } = fakeSpawner([]);
  const signals = new EventEmitter();
  const running = runSupervisor({ home, spawnChild, signals, log: () => {}, sleep: async () => {} });
  await new Promise((done) => setImmediate(done));
  signals.emit('SIGTERM');
  assert.equal(await running, 0);
  assert.equal(signals.listenerCount('SIGTERM'), 0, 'listeners removed');
});

// ---- sign-in start ----

test('autostart plans: Windows Run key under conhost --headless, macOS LaunchAgent, Linux systemd user unit', () => {
  const win = autostartPlan({ home: 'C:\\Users\\n\\.cairn', platform: 'win32', node: 'C:\\Program Files\\nodejs\\node.exe', cli: 'E:\\Code\\cairn\\cli\\bin\\cairn.mjs', env: { SystemRoot: 'C:\\Windows', APPDATA: 'C:\\Users\\n\\AppData\\Roaming' }, userHome: 'C:\\Users\\n' });
  assert.equal(win.kind, 'registry-run');
  assert.equal(win.key, RUN_KEY);
  assert.equal(win.command, '"C:\\Windows\\System32\\conhost.exe" --headless "C:\\Program Files\\nodejs\\node.exe" "E:\\Code\\cairn\\cli\\bin\\cairn.mjs" service run --home "C:\\Users\\n\\.cairn"');
  assert.match(win.shortcut.path, /Start Menu[\\/]Programs[\\/]Cairn\.lnk$/);
  assert.match(win.shortcut.arguments, /^--headless ".*node\.exe" ".*cairn\.mjs" service open --home ".*\.cairn"$/);
  assert.throws(() => autostartPlan({ home: 'C:\\a"b', platform: 'win32', node: 'node.exe', cli: 'c.mjs', env: {} }), /double quote/);

  const mac = autostartPlan({ home: '/Users/n/.cairn', platform: 'darwin', node: '/usr/local/bin/node', cli: '/opt/cairn/cli/bin/cairn.mjs', userHome: '/Users/n' });
  assert.equal(mac.file, '/Users/n/Library/LaunchAgents/dev.cairn.hub.plist');
  assert.match(mac.content, /<string>service<\/string>\s*<string>run<\/string>/);
  assert.match(mac.content, /<key>RunAtLoad<\/key><true\/>/);

  const linux = autostartPlan({ home: '/home/n/.cairn', platform: 'linux', node: '/usr/bin/node', cli: '/opt/cairn/cli/bin/cairn.mjs', env: {}, userHome: '/home/n' });
  assert.equal(linux.file, '/home/n/.config/systemd/user/cairn-hub.service');
  assert.match(linux.content, /ExecStart="\/usr\/bin\/node" "\/opt\/cairn\/cli\/bin\/cairn\.mjs" "service" "run" "--home" "\/home\/n\/\.cairn"/);
  assert.match(linux.content, /Nice=10/);
});

test('autostart from the desktop app: sign-in starts the app in the tray (CAIRN_APP_EXE), with no extra shortcut', () => {
  const win = autostartPlan({ home: 'C:\\h', platform: 'win32', node: 'C:\\node.exe', cli: 'C:\\c.mjs', env: { SystemRoot: 'C:\\Windows', CAIRN_APP_EXE: 'C:\\Users\\n\\AppData\\Local\\Cairn\\Cairn.exe' } });
  assert.equal(win.command, '"C:\\Users\\n\\AppData\\Local\\Cairn\\Cairn.exe" --background');
  assert.equal(win.shortcut, null);
  assert.throws(() => autostartPlan({ home: 'C:\\h', platform: 'win32', node: 'n', cli: 'c', env: { CAIRN_APP_EXE: 'C:\\a"b.exe' } }), /double quote/);
  const linux = autostartPlan({ home: '/h', platform: 'linux', node: '/n', cli: '/c', env: { CAIRN_APP_EXE: '/opt/cairn/cairn-desktop' }, userHome: '/home/n' });
  assert.equal(linux.kind, 'xdg-autostart', 'the desktop app starts at sign-in through an XDG autostart entry, not a systemd unit');
  assert.equal(linux.file, '/home/n/.config/autostart/dev.cairn.hub.desktop');
  assert.match(linux.content, /^Exec="\/opt\/cairn\/cairn-desktop" --background$/m);
  assert.match(linux.content, /^TryExec=\/opt\/cairn\/cairn-desktop$/m, 'nothing starts at sign-in once the app is removed');
  assert.match(linux.content, /^X-GNOME-Autostart-enabled=true$/m);
  const odd = autostartPlan({ home: '/h', platform: 'linux', node: '/n', cli: '/c', env: { CAIRN_APP_EXE: '/opt/My "App"/$x/100%/Cairn.AppImage' }, userHome: '/home/n' });
  assert.match(odd.content, /^Exec="\/opt\/My \\"App\\"\/\\\$x\/100%%\/Cairn.AppImage" --background$/m);
  const root = mkdtempSync(join(tmpdir(), 'cairn-xdg-'));
  try {
    // The default home as a Linux plan writes it, also when this runs on Windows.
    const plan = autostartPlan({ home: posix.join(root, '.cairn'), platform: 'linux', node: '/n', cli: '/c', env: { CAIRN_APP_EXE: '/opt/cairn/Cairn', XDG_CONFIG_HOME: join(root, 'cfg') }, userHome: root });
    const calls = [];
    enableAutostart(plan, { exec: (...call) => { calls.push(call); return ''; } });
    assert.ok(existsSync(plan.file));
    assert.deepEqual(calls, [], 'no systemctl for an XDG entry');
    assert.equal(autostartEnabled(plan), true);
    disableAutostart(plan, { exec: () => '' });
    assert.equal(existsSync(plan.file), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('autostart enable/disable: Windows writes and deletes one registry value; Linux writes the unit and enables it', (t) => {
  const calls = [];
  const exec = (command, args) => { calls.push([command, ...args]); return ''; };
  const win = autostartPlan({ home: 'C:\\h', platform: 'win32', node: 'C:\\node.exe', cli: 'C:\\c.mjs', env: { SystemRoot: 'C:\\Windows' } });
  enableAutostart(win, { exec, shortcut: false });
  // Each change first reads who the entry belongs to (reg query), then writes.
  assert.deepEqual(calls.filter(([, verb]) => verb !== 'query')[0].slice(0, 6), ['reg', 'add', RUN_KEY, '/v', RUN_VALUE, '/t']);
  disableAutostart({ ...win, shortcut: null }, { exec });
  assert.deepEqual(calls.filter(([, verb]) => verb !== 'query')[1], ['reg', 'delete', RUN_KEY, '/v', RUN_VALUE, '/f']);

  const dir = sandbox(t);
  const linux = autostartPlan({ home: join(dir, '.cairn'), platform: 'linux', node: '/usr/bin/node', cli: '/c.mjs', env: { XDG_CONFIG_HOME: join(dir, 'config') } });
  calls.length = 0;
  enableAutostart(linux, { exec });
  assert.ok(existsSync(linux.file));
  assert.deepEqual(calls.map((call) => call.join(' ')), ['systemctl --user daemon-reload', 'systemctl --user enable cairn-hub.service']);
  disableAutostart(linux, { exec });
  assert.equal(existsSync(linux.file), false);
});

test('autostart on Linux without user systemd: enable fails, takes the unit back, and status stays off (CLI audit finding 24)', (t) => {
  const dir = sandbox(t);
  const linux = autostartPlan({ home: join(dir, '.cairn'), platform: 'linux', node: '/usr/bin/node', cli: '/c.mjs', env: { XDG_CONFIG_HOME: join(dir, 'config') }, userHome: dir });
  const failing = (command, args) => {
    if (args.includes('enable')) throw new Error('Failed to connect to bus: No medium found');
    return '';
  };
  assert.throws(() => enableAutostart(linux, { exec: failing }), /systemctl --user enable failed \(Failed to connect to bus.*start at sign-in stays off/);
  assert.equal(existsSync(linux.file), false, 'no unit file is left behind');
  assert.equal(autostartEnabled(linux), false, 'status says off');
  // A unit that was there before (enabled by hand) is put back as it was.
  const mine = autostartPlan({ home: join(dir, '.cairn'), platform: 'linux', node: '/usr/bin/node', cli: '/c.mjs', env: { XDG_CONFIG_HOME: join(dir, 'config-mine') }, userHome: dir });
  mkdirSync(dirname(mine.file), { recursive: true });
  writeFileSync(mine.file, '# mine\n');
  assert.throws(() => enableAutostart(mine, { exec: failing, force: true }));
  assert.equal(readFileSync(mine.file, 'utf8'), '# mine\n');
});

test('autostart is one entry per user: another Cairn home sees it off and cannot re-point or remove it without --force (finding 6)', (t) => {
  const dir = sandbox(t);
  const exec = () => '';
  const env = { XDG_CONFIG_HOME: join(dir, 'config') };
  const real = autostartPlan({ home: join(dir, '.cairn'), platform: 'linux', node: '/usr/bin/node', cli: '/c.mjs', env, userHome: dir });
  const other = autostartPlan({ home: join(dir, 'sandbox', '.cairn'), platform: 'linux', node: '/usr/bin/node', cli: '/c.mjs', env, userHome: dir });
  enableAutostart(real, { exec });
  assert.equal(autostartEnabled(real), true);
  assert.equal(autostartEnabled(other), false, 'status for another home does not say on');
  assert.deepEqual(autostartState(other), { on: false, exists: true, home: join(dir, '.cairn'), other: true });
  assert.throws(() => disableAutostart(other, { exec }), /belongs to the Cairn home/);
  assert.throws(() => enableAutostart(other, { exec }), /belongs to the Cairn home/);
  assert.ok(existsSync(real.file), 'the real entry is kept');
  // The unit quotes the path the systemd way (backslashes doubled on Windows runners): read it back instead.
  assert.equal(autostartState(real).home, join(dir, '.cairn'), 'the real entry still points at the real home');
  enableAutostart(other, { exec, force: true });
  assert.equal(autostartEnabled(other), true, '--force points it at the other home');
  // Windows: the registry value is read the same way.
  const win = autostartPlan({ home: 'C:\\Users\\n\\.cairn', platform: 'win32', node: 'C:\\node.exe', cli: 'C:\\c.mjs', env: { SystemRoot: 'C:\\Windows' }, userHome: 'C:\\Users\\n' });
  const query = () => `\r\n${RUN_KEY}\r\n    ${RUN_VALUE}    REG_SZ    ${win.command}\r\n`;
  assert.equal(autostartEnabled(win, { exec: query }), true);
  assert.equal(autostartEnabled({ ...win, home: 'C:\\sandbox' }, { exec: query }), false);
});

test('cairn service: a failed state left by a dead supervisor does not make start report a failure (finding 5); --port reaches the launcher (finding 23)', async (t) => {
  const home = join(sandbox(t), '.cairn');
  mkdirSync(join(home, 'hub'), { recursive: true });
  writeFileSync(join(home, 'hub', 'service.json'), JSON.stringify({ schema: 'cairn.hub-service/1', status: 'failed', supervisorPid: null, port: 4999 }));
  const launched = [];
  let polls = 0;
  const { probeService, waitForService } = await import('../core/service/client.mjs');
  const healthy = () => ({ state: { url: 'http://127.0.0.1:5555/', port: 5555, status: 'running' }, health: { version: '1.0.0' } });
  const seams = {
    log: () => {},
    probe: async () => (launched.length && polls > 0 ? healthy() : probeService(home)),
    wait: (target) => waitForService(target, { intervalMs: 1, probe: async () => { polls += 1; return launched.length && polls > 1 ? healthy() : probeService(home); } }),
    launch: (options) => { launched.push(options); },
  };
  assert.equal(await runService(['start', '--home', home, '--port', '5555'], seams), 0);
  assert.deepEqual(launched, [{ home, port: 5555 }]);
  assert.equal(existsSync(join(home, 'hub', 'service.json')), false, 'the stale failed state was cleared before the launch');
  const { launchDetached } = await import('../core/service/client.mjs');
  const spawned = launchDetached({ home, port: 5555, platform: 'linux', node: '/n', cli: '/c.mjs', spawnProcess: (command, argv) => ({ command, argv }) });
  assert.deepEqual(spawned.args, ['/c.mjs', 'service', 'run', '--home', home, '--port', '5555']);
  assert.match(autostartPlan({ home, port: 5555, platform: 'linux', node: '/n', cli: '/c', env: {}, userHome: '/u' }).content, /"--port" "5555"/);
});

test('app window: Edge or Chrome in --app mode when installed, else none', () => {
  const env = { 'ProgramFiles(x86)': 'C:\\PF86', ProgramFiles: 'C:\\PF' };
  const edge = join('C:\\PF86', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
  assert.equal(appBrowser({ platform: 'win32', env, exists: (path) => path === edge }), edge);
  assert.equal(appBrowser({ platform: 'win32', env, exists: () => false }), null);
});

// ---- maintenance config and scheduler ----

test('maintenance config: everything off by default; a job is turned on with an allowed interval only', (t) => {
  const home = join(sandbox(t), '.cairn');
  const { jobs } = readMaintenanceConfig(home);
  assert.deepEqual(Object.keys(jobs), MAINTENANCE_IDS);
  assert.ok(Object.values(jobs).every((job) => job.enabled === false));
  writeMaintenanceJob(home, 'brains-pull', { enabled: true, everyHours: 3 });
  assert.deepEqual(readMaintenanceConfig(home).jobs['brains-pull'], { enabled: true, everyHours: 3 });
  assert.throws(() => writeMaintenanceJob(home, 'brains-pull', { everyHours: 0.1 }), /everyHours/);
  assert.throws(() => writeMaintenanceJob(home, 'rm-rf', { enabled: true }), /Unknown maintenance job/);
});

function fakeJobs() {
  const started = [];
  return {
    started,
    running: false,
    start(kind, args) { const job = { id: `job-${started.length}`, kind, args, status: 'running' }; started.push(job); return job; },
    list() { return this.running ? [{ status: 'running' }] : []; },
  };
}

test('maintenance scheduler: runs the most overdue enabled job, never while another job runs, records the outcome', (t) => {
  const home = join(sandbox(t), '.cairn');
  let clock = new Date('2026-12-11T10:00:00Z');
  const jobs = fakeJobs();
  const applied = [];
  const scheduler = new MaintenanceScheduler({ home, jobs, now: () => clock, onUpdateApplied: (result) => applied.push(result) });
  assert.equal(scheduler.tick(), null, 'nothing enabled, nothing runs');
  writeMaintenanceJob(home, 'brains-pull', { enabled: true, everyHours: 1 });
  writeMaintenanceJob(home, 'update-apply', { enabled: true, everyHours: 24 });
  jobs.running = true;
  assert.equal(scheduler.tick(), null, 'waits while a hub job runs');
  jobs.running = false;
  const first = scheduler.tick();
  assert.ok(['brains-pull', 'update-apply'].includes(first.args.maintenance));
  scheduler.finished({ ...first, status: 'done', finishedAt: clock.toISOString(), result: { updated: 1, unchanged: 0, skipped: [], applied: true, available: '0.11.0' } });
  const second = scheduler.tick();
  assert.notEqual(second.args.maintenance, first.args.maintenance, 'the other job runs next');
  scheduler.finished({ ...second, status: 'done', finishedAt: clock.toISOString(), result: { updated: 1, unchanged: 0, skipped: [], applied: true, available: '0.11.0' } });
  assert.equal(scheduler.tick(), null, 'both ran recently');
  assert.equal(applied.length, 1, 'only update-apply triggers the restart hook');
  clock = new Date(clock.getTime() + 61 * 60_000);
  assert.equal(scheduler.tick().args.maintenance, 'brains-pull', 'due again after its hour');
  const state = readMaintenanceState(home).jobs;
  assert.equal(state['update-apply'].summary, 'updated to 0.11.0');
  const view = scheduler.view();
  assert.equal(view.jobs.find((job) => job.id === 'brains-pull').lastStatus, 'running');
  assert.equal(new MaintenanceScheduler({ home, jobs: fakeJobs(), now: () => clock }).view().jobs.find((job) => job.id === 'brains-pull').lastStatus, 'interrupted', 'a new hub sees the unfinished run as interrupted');
});

// ---- brains pull and index ----

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function gitRepos(t) {
  const dir = sandbox(t, 'cairn-ff-');
  const upstream = join(dir, 'upstream.git');
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', upstream]);
  const writer = join(dir, 'writer');
  execFileSync('git', ['clone', '-q', upstream, writer], { stdio: 'ignore' });
  for (const repo of [writer]) { git(repo, 'config', 'user.email', 't@example.invalid'); git(repo, 'config', 'user.name', 't'); }
  writeFileSync(join(writer, 'a.md'), 'one\n');
  git(writer, 'add', '.'); git(writer, 'commit', '-qm', 'one'); git(writer, 'push', '-q', 'origin', 'main');
  const local = join(dir, 'local');
  execFileSync('git', ['clone', '-q', upstream, local], { stdio: 'ignore' });
  git(local, 'config', 'user.email', 't@example.invalid'); git(local, 'config', 'user.name', 't');
  const push = (text) => { writeFileSync(join(writer, 'a.md'), text); git(writer, 'commit', '-qam', text.trim()); git(writer, 'push', '-q', 'origin', 'main'); };
  return { dir, local, push };
}

test('fastForward: updates a clean clone, skips local changes, divergence, and folders that are not git', (t) => {
  const { dir, local, push } = gitRepos(t);
  assert.equal(fastForward(local).status, 'unchanged');
  push('two\n');
  const updated = fastForward(local);
  assert.equal(updated.status, 'updated');
  assert.equal(readFileSync(join(local, 'a.md'), 'utf8'), 'two\n');
  push('three\n');
  writeFileSync(join(local, 'mine.md'), 'draft\n');
  assert.match(fastForward(local).reason, /local changes/);
  git(local, 'add', '.'); git(local, 'commit', '-qm', 'mine');
  assert.match(fastForward(local).reason, /diverged/);
  mkdirSync(join(dir, 'plain'));
  assert.match(fastForward(join(dir, 'plain')).reason, /not a git repository/);
});

test('pullBrains and indexBrains: walk the main vault and registered brains; read-only brains are not indexed', async (t) => {
  const dir = sandbox(t);
  const vault = join(dir, 'main');
  materializeTemplate(composeTemplate('base'), vault, { owner: 'tester' });
  const other = join(dir, 'other');
  mkdirSync(other);
  upsertBrain({ id: 'other', kind: 'own', access: 'read', path: other }, vault);
  const pulled = pullBrains({ vault, git: () => { throw new Error('no git here'); } });
  assert.deepEqual(pulled.brains.map((brain) => brain.id), ['main', 'other']);
  assert.equal(pulled.skipped.length, 2);
  const built = [];
  const indexed = await indexBrains({ vault, build: async (path) => { built.push(path); return { notes: 3, added: 3, updated: 0, removed: 0 }; } });
  assert.deepEqual(built, [vault]);
  assert.deepEqual(indexed.skipped, [{ id: 'other', reason: 'read-only brain' }]);
  assert.equal(indexed.changed, 3);
});

// ---- hub API and actions ----

function call(port, method, path, body, token) {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path,
      headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

async function startHub(t, options = {}) {
  const dir = sandbox(t, 'cairn-hub-service-');
  const home = join(dir, '.cairn');
  mkdirSync(home, { recursive: true });
  const ui = join(dir, 'ui');
  mkdirSync(ui);
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const roots = { copilot: join(dir, 'no-copilot'), kiro: join(dir, 'no-kiro'), vscode: join(dir, 'no-vscode') };
  const autostart = { on: false, status() { return { kind: 'test', enabled: this.on }; }, enable() { this.on = true; return ['test']; }, disable() { this.on = false; return ['test']; } };
  const hub = createHub({ home, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl'), autostart, ...options });
  await hub.warm();
  const { port } = await hub.listen(0);
  t.after(() => hub.close());
  return { home, hub, port, autostart, get: (path) => call(port, 'GET', path), post: (name, body) => call(port, 'POST', `/api/actions/${name}`, body, hub.token) };
}

test('hub: /api/health and /api/maintenance describe the running hub and its jobs', async (t) => {
  const { get, hub } = await startHub(t);
  const health = await get('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.data.bootId, hub.life.bootId);
  assert.equal(health.json.data.supervised, false);
  const view = await get('/api/maintenance');
  assert.equal(view.status, 200);
  assert.deepEqual(view.json.data.jobs.map((job) => job.id), MAINTENANCE_IDS);
  assert.deepEqual(view.json.data.service.autostart, { available: true, kind: 'test', enabled: false });
});

test('hub actions: maintenance-set, maintenance-run (a worker job), service-autostart, hub-stop and hub-restart', async (t) => {
  const exits = [];
  const { post, get, home, autostart } = await startHub(t, {
    runners: { 'brains-pull': async () => ({ updated: 2, unchanged: 1, skipped: [] }) },
    lifecycle: { supervised: false, requestExit: (code) => exits.push(code) },
  });
  assert.equal((await post('maintenance-set', { job: 'brains-pull', enabled: true, everyHours: 3 })).status, 200);
  assert.deepEqual(readMaintenanceConfig(home).jobs['brains-pull'], { enabled: true, everyHours: 3 });
  assert.equal((await post('maintenance-set', { job: 'nope', enabled: true })).status, 400);
  assert.equal((await post('maintenance-set', { job: 'brains-pull', everyHours: 2 })).status, 400);

  const started = await post('maintenance-run', { job: 'brains-pull' });
  assert.equal(started.status, 202);
  let job;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    job = (await get(`/api/jobs/${started.json.data.jobId}`)).json.data;
    if (job.status !== 'running') break;
    await new Promise((done) => setTimeout(done, 20));
  }
  assert.equal(job.status, 'done');
  const view = (await get('/api/maintenance')).json.data.jobs.find((entry) => entry.id === 'brains-pull');
  assert.equal(view.lastStatus, 'done');
  assert.equal(view.summary, '2 updated, 1 up to date, 0 skipped');

  assert.equal((await post('service-autostart', { enabled: true, preview: true })).json.data.preview, true);
  assert.equal(autostart.on, false, 'a preview changes nothing');
  assert.equal((await post('service-autostart', { enabled: true })).status, 200);
  assert.equal(autostart.on, true);

  const restart = await post('hub-restart', {});
  assert.equal(restart.status, 409, 'a hub started by hand is not restarted from the page');
  assert.equal((await post('hub-stop', {})).status, 200);
  await new Promise((done) => setTimeout(done, 400));
  assert.deepEqual(exits, [0]);
});

test('hub-restart under the service asks the supervisor for a restart (exit 75)', async (t) => {
  const exits = [];
  const { post } = await startHub(t, { lifecycle: { supervised: true, requestExit: (code) => exits.push(code) } });
  assert.equal((await post('hub-restart', {})).status, 200);
  await new Promise((done) => setTimeout(done, 400));
  assert.deepEqual(exits, [RESTART_EXIT]);
});

test('cairn hub opens the background hub when it already runs, instead of starting a second one', async (t) => {
  const home = join(sandbox(t), '.cairn');
  const opened = [];
  const lines = [];
  const code = await runHub(['--home', home], {
    probe: async () => ({ state: { url: 'http://127.0.0.1:4777/' }, health: { version: '9.9.9' } }),
    open: (url) => opened.push(url), log: (line) => lines.push(line), appInstalled: () => false,
  });
  assert.equal(code, 0);
  assert.deepEqual(opened, ['http://127.0.0.1:4777/']);
  assert.match(lines[0], /already runs in the background/);
});

test('cairn hub: where the desktop app is installed it points to the app; --browser opens the launch address', async (t) => {
  const home = join(sandbox(t), '.cairn');
  const probe = async () => ({ state: { url: 'http://127.0.0.1:4777/', token: 'run-token' }, health: { version: '9.9.9' } });
  const opened = [];
  const lines = [];
  assert.equal(await runHub(['--home', home], { probe, open: (url) => opened.push(url), log: (line) => lines.push(line), appInstalled: () => true }), 0);
  assert.deepEqual(opened, []);
  assert.match(lines[0], /open the Cairn app.*cairn hub --browser/);
  assert.equal(await runHub(['--home', home, '--browser'], { probe, open: (url) => opened.push(url), log: () => {}, appInstalled: () => true }), 0);
  assert.equal(opened.length, 1);
  const url = new URL(opened[0]);
  assert.equal(url.origin, 'http://127.0.0.1:4777');
  assert.equal(url.searchParams.get('launch'), launchKey('run-token'));
  assert.equal(opened[0].includes('run-token'), false, 'the address carries the derived key, never the token');
});

test('cairn service: status, start through the launcher, open as an app window, install and uninstall', async (t) => {
  const home = join(sandbox(t), '.cairn');
  const lines = [];
  let up = false;
  const seams = {
    log: (line) => lines.push(line),
    probe: async () => (up ? { state: { url: 'http://127.0.0.1:4777/', status: 'running' }, health: { version: '1.0.0', installedVersion: '1.0.0', startedAt: 'now', bootId: 'a' } } : null),
    wait: async () => (up ? { state: { url: 'http://127.0.0.1:4777/' }, health: { version: '1.0.0' } } : null),
    launch: () => { up = true; },
    stop: async () => { up = false; return true; },
    openWindow: () => ({ app: true }),
    plan: () => ({ kind: 'test' }),
    enable: () => ['sign-in entry'],
    disable: () => ['sign-in entry'],
    enabled: () => false,
  };
  assert.equal(await runService(['status', '--home', home], seams), 0);
  assert.match(lines.at(-2), /Not running/);
  assert.equal(await runService(['open', '--home', home], seams), 0);
  assert.equal(up, true, 'open started it');
  assert.match(lines.at(-1), /as an app window/);
  assert.equal(await runService(['install', '--home', home], seams), 0);
  assert.ok(lines.includes('Sign-in start: sign-in entry'));
  assert.equal(await runService(['uninstall', '--home', home], seams), 0);
  assert.equal(up, false, 'uninstall stops it');
  assert.equal(await runService(['autostart', 'on', '--home', home], seams), 0);
  assert.match(lines.at(-1), /Start at sign-in is on/);
  assert.equal(await runService(['autostart', 'maybe', '--home', home], seams), 1);
  assert.equal(await runService(['nope', '--home', home], seams), 1);
});

// ---- page side ----

test('page: reloads on a new boot id, waits while the hub is away; job lines say what happened and what is next', async () => {
  const { healthDecision } = await import('../hub/ui/lib/hub-watch.mjs');
  assert.equal(healthDecision(null, { bootId: 'a' }), 'keep');
  assert.equal(healthDecision('a', { bootId: 'a' }), 'keep');
  assert.equal(healthDecision('a', { bootId: 'b' }), 'reload');
  assert.equal(healthDecision('a', null), 'away');
  const { jobStatusLine } = await import('../hub/ui/lib/model-maintenance.mjs');
  const now = new Date('2026-12-11T12:00:00Z');
  assert.equal(jobStatusLine({ enabled: false }, now), 'Never run');
  assert.match(jobStatusLine({ enabled: true, lastRun: '2026-12-11T10:00:00Z', lastStatus: 'done', summary: '1 updated', nextRun: '2026-12-11T16:00:00Z' }, now), /^Last run .*: 1 updated; next /); // X8: no middle dots
  assert.match(jobStatusLine({ lastRun: '2026-12-11T10:00:00Z', lastStatus: 'done', summary: '1 brain(s), 4 note(s) changed' }, now), /1 brain, 4 notes changed/); // X10
  assert.match(jobStatusLine({ enabled: true, lastRun: '2026-12-11T10:00:00Z', lastStatus: 'failed', error: 'offline' }, now), /failed: offline/);
  assert.equal(jobStatusLine({ enabled: true, lastStatus: 'running', lastRun: '2026-12-11T11:59:00Z' }, now), 'Running now');
});

test('hub watch: a restarted Cairn reloads the page only once this window may open it', async () => {
  const { startHubWatch, watchSoon } = await import('../hub/ui/lib/hub-watch.mjs');
  const had = globalThis.document;
  globalThis.document = { hidden: false };
  let boot = 'a'; let access = false; let locked = 0; let stop;
  const fetchImpl = async (path) => (path === '/'
    ? { ok: true, text: async () => (access ? '<meta name="cairn-token" content="k">' : '<h1>Open Cairn from its app</h1>') }
    : { ok: true, json: async () => ({ data: { bootId: boot } }) });
  const settle = () => new Promise((done) => setTimeout(done, 40));
  try {
    let reloads = 0;
    stop = startHubWatch({ fetchImpl, reload: () => { reloads += 1; }, onLocked: () => { locked += 1; }, retry: 5 });
    watchSoon(0); await settle();
    boot = 'b';
    watchSoon(0); await settle();
    assert.equal(reloads, 0, 'the page keeps its screen while it has no access');
    assert.equal(locked, 1, 'said once');
    access = true;
    await settle();
    assert.equal(reloads, 1);
  } finally { stop?.(); globalThis.document = had; }
});

test('desktop app: Cairn is updated with the app, so git updates and their jobs stand aside', async (t) => {
  const { appManaged, checkUpdate, applyUpdate } = await import('../core/install/update.mjs');
  const { maintenanceManaged } = await import('../core/hub/maintenance.mjs');
  const env = { CAIRN_DISTRIBUTION: 'desktop-app' };
  assert.equal(appManaged(env), true);
  assert.equal(appManaged({}), false);
  const check = checkUpdate({ env, repository: '/nonexistent' });
  assert.equal(check.managed, 'desktop-app');
  assert.equal(check.update, false);
  assert.match(check.message, /installs it only when you choose/);
  await assert.rejects(applyUpdate({ env, repository: '/nonexistent' }), /Refused: The Cairn app updates Cairn/);
  assert.equal(maintenanceManaged('update-apply', env), true);
  assert.equal(maintenanceManaged('update-check', env), true);
  assert.equal(maintenanceManaged('brains-pull', env), false);
  assert.equal(maintenanceManaged('update-apply', {}), false);

  const home = join(sandbox(t), '.cairn');
  writeMaintenanceJob(home, 'update-apply', { enabled: true });
  const previous = process.env.CAIRN_DISTRIBUTION;
  process.env.CAIRN_DISTRIBUTION = 'desktop-app';
  t.after(() => { if (previous === undefined) delete process.env.CAIRN_DISTRIBUTION; else process.env.CAIRN_DISTRIBUTION = previous; });
  const scheduler = new MaintenanceScheduler({ home, jobs: fakeJobs(), now: () => new Date('2026-12-11T10:00:00Z') });
  assert.equal(scheduler.due(), null, 'an enabled git update job never runs under the app');
  const row = scheduler.view().jobs.find((job) => job.id === 'update-apply');
  assert.equal(row.managedBy, 'app');
  assert.equal(row.enabled, false);
});

test('maintenance: pack update jobs are off by default, run in a worker, and record a summary', (t) => {
  const home = join(sandbox(t), '.cairn');
  assert.ok(MAINTENANCE_IDS.includes('packs-update') && MAINTENANCE_IDS.includes('packs-apply'));
  assert.ok(MAINTENANCE_KINDS.includes('packs-update') && MAINTENANCE_KINDS.includes('packs-apply'));
  assert.deepEqual(readMaintenanceConfig(home).jobs['packs-apply'], { enabled: false, everyHours: 24 });
  const clock = new Date('2026-12-11T10:00:00Z');
  const jobs = fakeJobs();
  const scheduler = new MaintenanceScheduler({ home, jobs, now: () => clock });
  const check = scheduler.run('packs-update');
  assert.equal(check.kind, 'packs-update');
  scheduler.finished({ ...check, status: 'done', finishedAt: clock.toISOString(), result: { available: 2, failed: 0 } });
  const apply = scheduler.run('packs-apply');
  scheduler.finished({ ...apply, status: 'done', finishedAt: clock.toISOString(), result: { updated: [{ id: 'a' }], failed: [], held: ['b'], reinstalled: true } });
  const state = readMaintenanceState(home).jobs;
  assert.equal(state['packs-update'].summary, '2 updates available');
  assert.equal(state['packs-apply'].summary, '1 pack updated, 1 update needs your review');
});

test('maintenance worker: packs-update and packs-apply run in a worker; with no pack from git, nothing is asked or changed', async (t) => {
  const home = join(sandbox(t), '.cairn');
  mkdirSync(home, { recursive: true });
  const lines = [];
  const checked = await workerRunner({ kind: 'packs-update', args: {}, context: { home }, log: (line) => lines.push(line) });
  assert.deepEqual([checked.available, checked.failed], [0, 0]);
  assert.match(lines.join('\n'), /Every pack is up to date/);
  const applied = await workerRunner({ kind: 'packs-apply', args: {}, context: { home }, log: (line) => lines.push(line) });
  assert.deepEqual(applied, { updated: [], failed: [], held: [], review: [], reinstalled: false });
});

test('cairn service status --json says whether a supervisor is alive (the desktop app waits for it instead of starting a second one)', async (t) => {
  const home = join(sandbox(t), '.cairn');
  const lines = [];
  const base = { log: (line) => lines.push(line), plan: () => ({ kind: 'test' }), enabled: () => false };
  await runService(['status', '--json', '--home', home], { ...base, probe: async () => ({ state: { status: 'starting', supervisorPid: process.pid }, health: null }) });
  let status = JSON.parse(lines.at(-1));
  assert.equal(status.running, false);
  assert.equal(status.supervisor, true);
  await runService(['status', '--json', '--home', home], { ...base, probe: async () => null });
  status = JSON.parse(lines.at(-1));
  assert.equal(status.supervisor, false);
  assert.match(status.log, /service\.log$/);
});

test('a supervisor counts as running only with a recent heartbeat: Windows reuses process ids', async () => {
  const { supervisorAlive, HEARTBEAT_STALE_MS } = await import('../core/service/state.mjs');
  const now = Date.parse('2026-12-15T20:00:00Z');
  const pid = process.pid;
  assert.equal(supervisorAlive(null, now), false);
  assert.equal(supervisorAlive({ supervisorPid: pid }, now), true, 'supervisors before 0.12.2 write no heartbeat');
  assert.equal(supervisorAlive({ supervisorPid: pid, heartbeatAt: new Date(now - 5_000).toISOString() }, now), true);
  assert.equal(supervisorAlive({ supervisorPid: pid, heartbeatAt: new Date(now - HEARTBEAT_STALE_MS - 1).toISOString() }, now), false, 'a stale heartbeat means the id now names another process');
  assert.equal(supervisorAlive({ supervisorPid: pid, heartbeatAt: 'garbage' }, now), false);
});

test('maintenance: a last run that is not a date or is in the future makes the job due, and the view does not throw (finding 10)', (t) => {
  for (const lastRun of ['garbage', '2099-01-01T00:00:00Z']) {
    const home = join(sandbox(t), '.cairn');
    writeMaintenanceJob(home, 'brains-pull', { enabled: true });
    mkdirSync(join(home, 'hub'), { recursive: true });
    writeFileSync(maintenanceStatePath(home), JSON.stringify({ schema: 'cairn.hub-maintenance-state/1', jobs: { 'brains-pull': { lastRun, lastStatus: 'done' } } }));
    const scheduler = new MaintenanceScheduler({ home, jobs: fakeJobs(), now: () => new Date('2026-12-11T10:00:00Z') });
    assert.equal(scheduler.due(), 'brains-pull', lastRun);
    const row = scheduler.view().jobs.find((job) => job.id === 'brains-pull');
    assert.equal(row.lastRun, null, `${lastRun} is shown as never run`);
    assert.match(row.nextRun, /^2026-12-11T/);
  }
});

test('service stop answers once Cairn is gone, so a start right after it finds nothing and starts', async () => {
  let up = true;
  const polls = [];
  const seams = {
    probe: async () => ({ state: { url: 'http://127.0.0.1:4777/', supervisorPid: 41 }, health: { version: '1.0.0' } }),
    stop: async () => true,
    gone: (home, pid) => waitForStop(home, pid, {
      intervalMs: 0,
      read: () => { polls.push(pid); if (polls.length === 3) up = false; return { supervisorPid: 41 }; },
      alive: () => up,
    }),
  };
  const said = [];
  assert.equal(await runService(['stop', '--home', '/nowhere'], { ...seams, log: (line) => said.push(line) }), 0);
  assert.equal(up, false, 'it did not answer while the hub was still leaving');
  assert.deepEqual(polls, [41, 41, 41]);
  assert.match(said.at(-1), /is stopped/);
  assert.equal(await waitForStop('/nowhere', 41, { timeoutMs: 5, intervalMs: 1, read: () => ({ supervisorPid: 41 }), alive: () => true }), false, 'one that never leaves is told');
  assert.equal(await waitForStop('/nowhere', 41, { read: () => ({ supervisorPid: 42 }), alive: () => true }), true, 'another Cairn started since');
});
