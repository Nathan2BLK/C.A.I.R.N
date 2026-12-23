// "This computer": what open sessions weigh, putting one to sleep and waking it, the limits the person chose.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { memory, parsePs, parseWindows, processes, weigh } from '../core/workspace/machine.mjs';
import { WorkspaceManager } from '../core/workspace/manager.mjs';
import { groupSessions, machineModel } from '../hub/ui/lib/model-workspace.mjs';
import { normalizeWorkspacePrefs } from '../hub/ui/lib/workspace-prefs.mjs';
import { reduceEvents } from '../hub/ui/lib/workspace-events.mjs';

const FIXTURES = resolve(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'workspace');
const fakeResolve = (name) => { const script = join(FIXTURES, name === 'claude' ? 'fake-claude.mjs' : 'fake-acp.mjs'); return { ok: true, file: process.execPath, prefix: [script, '--cairn-fake'], path: script, via: 'exe' }; };
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });
async function until(read, check, label) {
  const end = Date.now() + 8000;
  for (;;) {
    const value = await read();
    if (check(value)) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(value).slice(0, 400)}`);
    await pause(25);
  }
}
function setup(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-machine-'));
  const userHome = join(root, 'home');
  const cairnHome = join(userHome, '.cairn');
  const project = join(userHome, 'project');
  mkdirSync(join(cairnHome, 'hub'), { recursive: true });
  mkdirSync(project, { recursive: true });
  const m = new WorkspaceManager({ cairnHome, userHome, resolve: fakeResolve, ...options });
  t.after(async () => { await m.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const prefs = (workspace) => writeFileSync(join(cairnHome, 'hub', 'settings.json'), JSON.stringify({ workspace }));
  const status = (id, wanted) => until(() => m.get(id), (g) => g.summary.status === wanted, wanted);
  return { m, project, cairnHome, prefs, status };
}

test('machine: each system gives the same rows, and a tree adds what a tool started', async () => {
  assert.deepEqual(parsePs('    1     0  1200\n  20     1   300\nnoise\n'), [{ pid: 1, parent: 0, bytes: 1228800 }, { pid: 20, parent: 1, bytes: 307200 }]);
  assert.deepEqual(parseWindows('"ProcessId","ParentProcessId","WorkingSetSize"\r\n"44","4","2048"\r\n'), [{ pid: 44, parent: 4, bytes: 2048 }]);
  const files = { '/proc/7/status': 'Name:\tx\nPPid:\t1\nVmRSS:\t   10 kB\n', '/proc/8/status': 'Name:\tkthread\nPPid:\t2\n' };
  const rows = await processes({ platform: 'linux', proc: { list: () => ['7', '8', '9', 'self'], read: (p) => { if (!files[p]) throw new Error('gone'); return files[p]; } } });
  assert.deepEqual(rows, [{ pid: 7, parent: 1, bytes: 10240 }, { pid: 8, parent: 2, bytes: 0 }]);
  const failing = (_file, _args, _options, done) => done(new Error('blocked'));
  assert.deepEqual(await processes({ platform: 'win32', exec: failing, find: () => 'C:\\ps.exe' }), [], 'a system that does not say gives nothing, not an error');
  // The system's own tool is started by its full path; without one, nothing is started.
  const started = [];
  const exec = (file, _args, _options, done) => { started.push(file); done(null, '1 0 10\n'); };
  assert.equal((await processes({ platform: 'darwin', exec, find: (name) => `/bin/${name}` })).length, 1);
  await processes({ platform: 'win32', exec, find: (name) => `C:\\Windows\\${name}.exe` });
  assert.deepEqual(await processes({ platform: 'win32', exec, find: () => null }), []);
  assert.deepEqual(started, ['/bin/ps', 'C:\\Windows\\powershell.exe']);

  const tree = [{ pid: 10, parent: 1, bytes: 5 }, { pid: 11, parent: 10, bytes: 7 }, { pid: 12, parent: 11, bytes: 1 }, { pid: 30, parent: 1, bytes: 90 }];
  assert.deepEqual([...weigh(tree, [10, 99])], [[10, { bytes: 13, programs: 3 }]]);
  // Windows reuses process numbers: two rows can name each other as parent.
  assert.deepEqual(weigh([{ pid: 1, parent: 2, bytes: 1 }, { pid: 2, parent: 1, bytes: 1 }], [1]).get(1), { bytes: 2, programs: 2 });
  assert.equal(memory({ platform: 'linux', read: () => 'MemFree: 1 kB\nMemAvailable:   2048 kB\n' }).free, 2048 * 1024);
});

test('machine: the settings keep to the offered values', () => {
  assert.deepEqual([normalizeWorkspacePrefs({}).sleepAfter, normalizeWorkspacePrefs({}).openLimit], [0, 8]);
  assert.deepEqual([normalizeWorkspacePrefs({ sleepAfter: 1, openLimit: 500 }).sleepAfter, normalizeWorkspacePrefs({ openLimit: 500 }).openLimit], [0, 8]);
  assert.equal(normalizeWorkspacePrefs({ openLimit: 4 }).openLimit, 4);
});

test('machine: a session that waits sleeps, keeps its conversation and wakes with the next message', async (t) => {
  const { m, project, status } = setup(t);
  const { id } = m.start({ tool: 'claude-code', cwd: project, text: 'hello' });
  await status(id, 'ready');
  const before = await m.machine();
  const row = before.sessions.find((s) => s.id === id);
  assert.equal(row.canSleep, true);
  if (process.platform === 'linux') assert.ok(row.bytes > 1e6 && row.programs >= 1, 'the real process is measured');
  assert.equal(before.limit, 8);

  m.sleep(id);
  assert.throws(() => m.sleep(id), (e) => e.code === 'cannot_sleep');
  const asleep = await status(id, 'asleep');
  assert.equal(asleep.summary.live, false);
  assert.equal(asleep.state.endReason, 'stopped', 'an older Cairn reads a stopped session');
  assert.equal((await m.machine()).sessions.length, 0);
  assert.equal(groupSessions([asleep.summary])[0].label, 'Asleep');

  const items = asleep.state.items.length;
  const woken = await m.prompt(id, 'and again');
  assert.equal(woken.woken, true);
  const back = await status(id, 'ready');
  assert.equal(back.summary.live, true);
  assert.ok(back.state.items.length > items);
  assert.ok(back.state.items.some((i) => i.kind === 'user' && i.text === 'and again'));
});

test('machine: a message sent while a session falls asleep is not lost, two neither', async (t) => {
  const { m, project, status } = setup(t);
  const { id } = m.start({ tool: 'claude-code', cwd: project, text: 'hello' });
  await status(id, 'ready');
  m.sleep(id);
  await Promise.all([m.prompt(id, 'first'), m.prompt(id, 'second')]);
  const said = (g) => g.state.items.filter((i) => i.kind === 'user').map((i) => i.text);
  const end = await until(() => m.get(id), (g) => g.summary.status === 'ready' && said(g).length === 3, 'both messages');
  assert.deepEqual(said(end).slice(1).sort(), ['first', 'second']);
});

test('machine: a session that asks does not sleep', async (t) => {
  const { m, project, status } = setup(t);
  const busy = m.start({ tool: 'claude-code', cwd: project, text: 'please ask permission' });
  await status(busy.id, 'needs-you');
  assert.throws(() => m.sleep(busy.id), (e) => e.status === 409 && e.code === 'cannot_sleep');
  assert.equal((await m.machine()).sessions[0].canSleep, false);
});

test('machine: sleeps by itself only once the person chose a delay, and only after it', async (t) => {
  let shift = 0;
  const { m, project, prefs, status } = setup(t, { sleepTickMs: 20, now: () => new Date(Date.now() + shift) });
  const { id } = m.start({ tool: 'claude-code', cwd: project, text: 'hello' });
  await status(id, 'ready');
  shift = 3 * 3600_000;
  await pause(120);
  assert.equal(m.get(id).summary.status, 'ready', 'never by default');
  shift = 0;
  prefs({ sleepAfter: 15 });
  await pause(120);
  assert.equal(m.get(id).summary.status, 'ready', 'not before the delay');
  shift = 16 * 60_000;
  await status(id, 'asleep');
});

test('machine: the number of open sessions follows the setting', async (t) => {
  const { m, project, prefs, status } = setup(t);
  prefs({ openLimit: 4 });
  const ids = [1, 2, 3, 4].map(() => m.start({ tool: 'claude-code', cwd: project, text: 'hello' }).id);
  assert.throws(() => m.start({ tool: 'claude-code', cwd: project }), (e) => e.status === 429 && /put one to sleep/.test(e.message));
  await status(ids[0], 'ready');
  m.sleep(ids[0]);
  await status(ids[0], 'asleep');
  const next = m.start({ tool: 'claude-code', cwd: project });
  assert.ok(next.id);
  assert.throws(() => m.continue(ids[0], { text: 'x' }), (e) => e.status === 429);
});

test('machine: a stopped session is not asleep, and starting again clears it', () => {
  const at = '2026-12-23T00:00:00.000Z';
  const meta = { id: 'ws-x', tool: 'kiro', cwd: '/p', startedAt: at };
  const end = (extra) => [{ seq: 1, type: 'session.started', at }, { seq: 2, type: 'session.ended', at, reason: 'stopped', ...extra }];
  assert.equal(reduceEvents(end({}), meta).status, 'stopped');
  assert.equal(reduceEvents(end({ asleep: true }), meta).status, 'asleep');
  assert.notEqual(reduceEvents([...end({ asleep: true }), { seq: 3, type: 'session.started', at }], meta).status, 'asleep');
});

test('machine: the panel lists the heaviest first and says when memory is short', () => {
  const GB = 1024 ** 3;
  const s = (id, bytes, over = {}) => ({ id, tool: 'kiro', title: id, status: 'ready', updatedAt: '2026-12-23T08:00:00.000Z', bytes, programs: 1, canSleep: true, ...over });
  const model = machineModel({ memory: { total: 16 * GB, free: GB, cairn: GB / 8 }, limit: 8, sessions: [s('a', GB / 4), s('b', GB), s('c', null, { status: 'working', canSleep: false })] }, new Date('2026-12-23T09:30:00.000Z'));
  assert.deepEqual(model.rows.map((r) => [r.memory, r.state]), [['1.0 GB', 'Your turn for 1 h'], ['256 MB', 'Your turn for 1 h'], [null, 'Working']]);
  assert.equal(model.tight, true);
  assert.equal(model.sleepable.length, 2);
  assert.ok(Math.abs(model.bar.mine + model.bar.other - 93.75) < 0.01);
});
