// Workspace: the same request on several tools or models, each on its own copy; compare, check, keep one or
// pieces of several (core/workspace/compare.mjs, check-run.mjs, hub/ui/lib/model-ws-compare.mjs).
// The CLIs are the scripted fake of test/fixtures/workspace; git and the checks are real, in temp folders.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHub } from '../core/hub/server.mjs';
import { checkLaunch, outputTail, parseCommand, runCheck } from '../core/workspace/check-run.mjs';
import { comparisonsOf } from '../core/workspace/compare.mjs';
import { WorkspaceManager } from '../core/workspace/manager.mjs';
import { allOf, compareSentence, decisionWords, doubleUse, fileRows, guessKind, isMixed, pastChoices, picksOf, runCost, runName, runState, signTest, workingTime } from '../hub/ui/lib/model-ws-compare.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const FAKE = join(HERE, 'fixtures', 'workspace', 'fake-acp.mjs');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const NODE = process.execPath.includes(' ') ? `"${process.execPath}"` : process.execPath;

/** Each tool is the same scripted agent under its own name; `flags` adds options per tool ("--noauth"). */
function sandbox(t, { flags = {}, repo = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-compare-'));
  const userHome = join(root, 'home');
  const project = join(userHome, 'project');
  mkdirSync(project, { recursive: true });
  if (repo) {
    sh(project, 'init', '-q', '-b', 'main');
    sh(project, 'config', 'core.autocrlf', 'false');
    writeFileSync(join(project, 'notes.md'), 'one\ntwo\nthree\n');
    writeFileSync(join(project, 'check.mjs'), "import { existsSync } from 'node:fs';\nif (!existsSync('shared.md')) { console.log('shared.md is missing'); process.exit(1); }\nconsole.log('all good');\n");
    sh(project, 'add', '-A');
    sh(project, 'commit', '-q', '-m', 'first');
  }
  const state = { flags };
  const resolveFake = (name) => {
    const as = name.replace(/-.*$/, '');
    return { ok: true, file: process.execPath, prefix: [FAKE, '--cairn-fake', `--as=${as}`, ...(state.flags[as] ?? [])], path: FAKE, via: 'exe' };
  };
  const m = new WorkspaceManager({ cairnHome: join(userHome, '.cairn'), userHome, resolve: resolveFake });
  const all = comparisonsOf(m);
  t.after(async () => { await m.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  return { root, userHome, project, m, all, state, read: (...p) => readFileSync(join(project, ...p), 'utf8'), clean: () => sh(project, 'status', '--porcelain') };
}

const RUNS = [{ tool: 'copilot' }, { tool: 'kiro' }];
const WRITE = 'Fix the notes\nwrite: {"notes.md":"by $ME\\n","shared.md":"same\\n"}\nonly-kiro: write: {"kiro.md":"kiro alone\\n"}';

async function settled(box, id, check = (v) => !v.working, label = 'comparison settled') {
  for (let i = 0; i < 400; i += 1) { const view = box.all.view(id, { fresh: true }); if (check(view)) return view; await sleep(25); }
  throw new Error(`Timed out: ${label}`);
}
const started = async (box, extra = {}) => settled(box, box.all.start({ runs: RUNS, cwd: box.project, text: WRITE, level: 'edits', ...extra }).id);
const by = (view, tool) => view.runs.find((run) => run.tool === tool);

// ---------- pure ----------

test('compare model: working time leaves out the time spent waiting for the person', () => {
  const at = (s) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
  const events = [{ type: 'session.started', at: at(0) }, { type: 'turn.started', at: at(10) }, { type: 'permission.request', id: '1', at: at(20) }, { type: 'permission.request', id: '2', at: at(25) },
    { type: 'permission.resolved', id: '1', at: at(30) }, { type: 'permission.resolved', id: '2', at: at(50) }, { type: 'turn.ended', at: at(60) }];
  assert.deepEqual(workingTime(events), { ms: 20_000, waited: 30_000 });
  assert.deepEqual(workingTime(events.slice(0, 4), Date.parse(at(40))), { ms: 10_000, waited: 20_000 }, 'still waiting');
  assert.equal(workingTime([{ type: 'session.started', at: at(0) }]), null);
});

test('compare model: a cost is shown as the tool reports it, or not at all', () => {
  assert.equal(runCost({ usage: { costUsd: null }, counted: {} }), null);
  assert.match(runCost({ usage: { costUsd: 0.02 }, counted: { outputTokens: 1200 } }), /0[.,]02.*tokens/);
  assert.equal(runName({ tool: 'claude-code', modelName: 'Opus' }), 'Claude Code, Opus');
});

test('compare model: files side by side, identical versions known, picks follow the choice', () => {
  const rows = fileRows([
    { key: 'a', files: [{ path: 'x', change: 'changed', oid: '1', pending: true }, { path: 's', change: 'added', oid: '9', pending: true }] },
    { key: 'b', files: [{ path: 'x', change: 'changed', oid: '2', pending: true, care: 'steers' }, { path: 's', change: 'added', oid: '9', pending: true }, { path: 'y', change: 'deleted', oid: '0', pending: false }] },
  ]);
  assert.deepEqual(rows.map((r) => r.path), ['s', 'x', 'y']);
  assert.equal(rows[0].alike, true);
  assert.equal(rows[1].alike, false);
  assert.equal(rows[1].care, 'steers');
  assert.deepEqual(picksOf(rows, { x: 'b', s: 'a', y: 'b' }), [{ run: 'a', paths: ['s'] }, { run: 'b', paths: ['x'] }], 'what is in the folder already is not picked again');
  assert.equal(isMixed(picksOf(rows, { x: 'b', s: 'a' })), true);
  assert.deepEqual(picksOf(rows, allOf(rows, 'b')), [{ run: 'b', paths: ['s', 'x'] }]);
});

test('compare model: past choices never conclude from a few trials', () => {
  const one = (kept, extra = {}) => ({ kind: 'fix', runs: [{ key: 'a', tool: 'claude-code' }, { key: 'b', tool: 'kiro' }], decision: { whole: kept, picks: [], ...extra } });
  assert.deepEqual(pastChoices([{ ...one('a'), decision: null }]), []);
  const two = pastChoices([one('a'), one('a')]);
  assert.equal(two[0].a.kept, 2);
  assert.equal(two[0].clear, false);
  assert.equal(two[0].says, 'Too early to say.');
  assert.equal(pastChoices(Array.from({ length: 5 }, () => one('a')))[0].clear, false, 'five in a row happen by chance once in sixteen');
  const six = pastChoices(Array.from({ length: 6 }, () => one('b')))[0];
  assert.equal(six.clear, true);
  assert.match(six.says, /You usually keep Kiro CLI for this kind of task/);
  assert.equal(pastChoices([...Array.from({ length: 6 }, () => one('a')), one('b'), one('b')])[0].clear, false, '6 to 2 is not clear');
  const mixed = pastChoices([one(null), one('a', { undone: true }), { ...one('a'), kind: 'tests' }]);
  assert.deepEqual(mixed.map((p) => [p.kind, p.total, p.neither]).sort(), [['fix', 1, 1], ['tests', 1, 0]], 'an undone choice is not counted; kinds stay apart');
  assert.equal(signTest(0, 0), 1);
  assert.ok(Math.abs(signTest(6, 0) - 0.03125) < 1e-9);
  assert.equal(signTest(3, 3), 1);
});

test('compare model: the words', () => {
  assert.equal(guessKind('Fix the login bug'), 'fix');
  assert.equal(guessKind('Ajoute des tests unitaires'), 'tests');
  assert.equal(guessKind('Add an export button'), 'build');
  assert.equal(guessKind('xyz'), 'other');
  assert.match(compareSentence({ names: ['A', 'B'], folder: 'shop' }), /A and B each do the whole task on a separate copy of shop; your own files stay as they are/);
  assert.match(doubleUse(2), /runs twice.*twice as much/);
  assert.equal(runState({ status: 'ready', signedOut: true }).word, 'Not signed in');
  assert.equal(runState({ status: 'needs-you' }).settled, false);
  assert.equal(runState({ status: 'ready' }).word, 'Finished');
  assert.equal(runState({ status: 'stopped', cut: true }).word, 'Stopped by you');
  assert.equal(runState({ status: 'stopped', cut: false }).word, 'Finished', 'ending a session once its work is done is not a stop');
  assert.match(decisionWords({ runs: [{ key: 'a', tool: 'kiro' }], decision: { whole: 'a', picks: [{ run: 'a', count: 2 }], undone: true } }), /kept the result of Kiro CLI, then undid it/);
});

test('check command: words are split without a shell, and what needs one is refused in plain words', () => {
  assert.deepEqual(parseCommand('npm ci && npm test -- --grep "two words"'), [['npm', 'ci'], ['npm', 'test', '--', '--grep', 'two words']]);
  assert.deepEqual(parseCommand("node -e ''"), [['node', '-e', '']]);
  for (const line of ['npm test | tee out', 'npm test; rm x', 'echo $HOME', 'a > b', 'a `b`', 'a & b', 'a || b', 'A=1 npm test']) assert.throws(() => parseCommand(line), (e) => e.code === 'needs_shell', line);
  for (const line of ['', '  ', 'a &&', '&& a', '"a', 'a\nb', 'x'.repeat(501), Array(7).fill('a').join('&&')]) assert.throws(() => parseCommand(line), (e) => e.code === 'invalid_command', JSON.stringify(line.slice(0, 20)));
  const root = mkdtempSync(join(tmpdir(), 'cairn-check-'));
  try {
    assert.equal(checkLaunch('../elsewhere.sh', { cwd: root }).ok, false);
    assert.match(checkLaunch('no-such-program-here', { cwd: root }).why, /was not found/);
    const npmDir = join(root, 'nodejs');
    mkdirSync(join(npmDir, 'node_modules', 'npm', 'bin'), { recursive: true });
    writeFileSync(join(npmDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), '');
    const launch = checkLaunch('npm', { cwd: root, platform: 'win32', resolveSeam: () => ({ ok: false, reason: 'shim-unreadable', path: join(npmDir, 'npm.cmd') }) });
    assert.equal(launch.ok, true);
    assert.match(launch.prefix[0], /npm-cli\.js$/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('check command: runs without Cairn\'s token, says how it ended, stops when it lasts too long', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-check-'));
  try {
    writeFileSync(join(root, 'env.mjs'), "console.log(`token=${process.env.CAIRN_HUB_TOKEN ?? 'none'} ci=${process.env.CI}`);\n");
    writeFileSync(join(root, 'wait.mjs'), 'setInterval(() => {}, 1000);\n');
    writeFileSync(join(root, 'bad.mjs'), 'process.exit(3);\n');
    const run = (line, extra = {}) => runCheck(parseCommand(line), { cwd: root, env: { ...process.env, CAIRN_HUB_TOKEN: 'x' }, ...extra }).done;
    const ok = await run(`${NODE} env.mjs`);
    assert.equal(ok.status, 'passed');
    assert.equal(ok.output, 'token=none ci=1');
    const bad = await run(`${NODE} bad.mjs && ${NODE} env.mjs`);
    assert.deepEqual([bad.status, bad.code, bad.step, bad.output], ['failed', 3, 1, ''], 'the second command does not run');
    assert.equal((await run('no-such-program-here')).status, 'error');
    assert.equal((await run(`${NODE} wait.mjs`, { timeoutMs: 300 })).status, 'timeout');
    const long = runCheck(parseCommand(`${NODE} wait.mjs`), { cwd: root });
    setTimeout(long.stop, 100);
    assert.equal((await long.done).status, 'stopped');
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
  assert.equal(outputTail('\u001b[31mred\u001b[0m\n'), 'red');
  assert.doesNotMatch(outputTail(`token ghp_${'a'.repeat(36)}`), /ghp_a/);
  assert.match(outputTail('line\n'.repeat(5000)), /only the end is kept/);
});

// ---------- the engine ----------

test('comparison: each tool works on its own copy from the same commit, the folder is untouched', async (t) => {
  const box = sandbox(t);
  const view = await started(box);
  assert.equal(view.kind, 'fix');
  assert.equal(view.runs.length, 2);
  assert.equal(new Set(view.runs.map((r) => r.copyPath)).size, 2);
  assert.equal(box.clean(), '', 'the person\'s folder did not change');
  const metas = view.runs.map((r) => JSON.parse(readFileSync(join(box.userHome, '.cairn', 'workspace', 'copies', `${r.copy}.json`), 'utf8')));
  assert.equal(metas[0].base, metas[1].base);
  assert.deepEqual(by(view, 'copilot').files.map((f) => `${f.change} ${f.path} +${f.add} -${f.del}`), ['changed notes.md +1 -3', 'added shared.md +1 -0']);
  assert.deepEqual(by(view, 'kiro').files.map((f) => f.path), ['kiro.md', 'notes.md', 'shared.md']);
  assert.deepEqual(view.files.map((f) => [f.path, f.alike]), [['kiro.md', false], ['notes.md', false], ['shared.md', true]]);
  assert.ok(view.runs.every((r) => Number.isFinite(r.ms) && r.answer === 'Hello from ACP'));
  assert.match(runCost(by(view, 'kiro')), /0[.,]02/);
  const file = box.all.file(view.id, 'notes.md');
  assert.deepEqual(Object.values(file.versions).map((v) => v.lines.filter((l) => l.type === 'add').map((l) => l.text)), [['by copilot'], ['by kiro']]);
  assert.throws(() => box.all.file(view.id, '../../etc/passwd'), (e) => e.code === 'not_on_copy');
  assert.equal(box.all.list().comparisons[0].id, view.id);
  assert.deepEqual(box.all.list().past, [], 'nothing chosen yet');
});

test('comparison: keep all of one result, undo it, then keep the other', async (t) => {
  const box = sandbox(t);
  const view = await started(box);
  const [a, b] = view.runs;
  const kept = box.all.keep(view.id, { picks: [{ run: a.key }] });
  assert.equal(kept.brought, 2);
  assert.equal(kept.decision.whole, a.key);
  assert.equal(kept.decision.landing.canUndo, true);
  assert.equal(box.read('notes.md'), 'by copilot\n');
  assert.equal(existsSync(join(b.copyPath, 'kiro.md')), true, 'the other copy is left alone');
  assert.throws(() => box.all.keep(view.id, { picks: [{ run: b.key }] }), (e) => e.code === 'already_kept');
  assert.throws(() => box.all.retry(view.id, b.key), (e) => e.code === 'already_kept');
  assert.equal(box.all.list().past[0].says, 'Too early to say.');

  box.m.undoLanding(kept.decision.landing.id);
  assert.equal(box.clean(), '');
  assert.equal(box.all.view(view.id).decision.undone, true);
  assert.deepEqual(box.all.list().past, [], 'an undone choice says nothing');
  assert.equal(box.all.keep(view.id, { picks: [{ run: b.key }] }).decision.whole, b.key);
  assert.equal(box.read('kiro.md'), 'kiro alone\n');
});

test('comparison: pieces of several results land in one go, and are undone in one go', async (t) => {
  const box = sandbox(t);
  const view = await started(box);
  const [a, b] = [by(view, 'copilot'), by(view, 'kiro')];
  for (const picks of [[], [{ run: 'z' }], [{ run: a.key, paths: [] }], [{ run: a.key, paths: ['notes.md'] }, { run: a.key, paths: ['shared.md'] }], [{ run: a.key, paths: ['kiro.md'] }], [{ run: a.key, paths: ['../x'] }],
    [{ run: a.key, paths: ['shared.md'] }, { run: b.key, paths: ['shared.md'] }]]) assert.throws(() => box.all.keep(view.id, { picks }), (e) => [400, 409].includes(e.status), JSON.stringify(picks));
  assert.equal(box.clean(), '');
  const kept = box.all.keep(view.id, { picks: [{ run: a.key, paths: ['notes.md'] }, { run: b.key, paths: ['kiro.md'] }] });
  assert.equal(kept.decision.whole, null);
  assert.deepEqual(kept.decision.picks, [{ run: a.key, count: 1 }, { run: b.key, count: 1 }]);
  assert.equal(box.read('notes.md'), 'by copilot\n');
  assert.equal(box.read('kiro.md'), 'kiro alone\n');
  assert.equal(existsSync(join(box.project, 'shared.md')), false);
  box.m.undoLanding(kept.decision.landing.id);
  assert.equal(box.clean(), '');
});

test('comparison: files that steer a tool need the person\'s yes', async (t) => {
  const box = sandbox(t);
  const view = await started(box, { text: 'Set up\nwrite: {"package.json":"{}\\n"}' });
  assert.equal(view.files[0].care, 'steers');
  assert.throws(() => box.all.keep(view.id, { picks: [{ run: 'a' }] }), (e) => e.code === 'copy_needs_look');
  assert.equal(box.clean(), '');
  assert.equal(box.all.keep(view.id, { picks: [{ run: 'a' }], confirm: true }).brought, 1);
});

test('comparison: a tool that is signed out does not stop the other, and gets the task again on its own copy', async (t) => {
  const box = sandbox(t, { flags: { kiro: ['--noauth'] } });
  const view = await started(box);
  const kiro = by(view, 'kiro');
  assert.equal(runState(kiro).word, 'Not signed in');
  assert.equal(runState(by(view, 'copilot')).word, 'Finished');
  assert.equal(kiro.files.length, 0);
  box.state.flags = {};
  box.all.retry(view.id, kiro.key);
  const again = await settled(box, view.id, (v) => by(v, 'kiro').files.length > 0 && !v.working, 'retried');
  assert.equal(by(again, 'kiro').copy, kiro.copy, 'the same copy');
  assert.equal(by(again, 'kiro').tries, 2);
  assert.equal(by(again, 'copilot').session, by(view, 'copilot').session, 'the other one did not run again');
});

test('comparison: a tool that waits for the person is not counted as slow, and cannot be kept half-way', async (t) => {
  const box = sandbox(t);
  const { id } = box.all.start({ runs: RUNS, cwd: box.project, level: 'ask', text: 'only-kiro: write: {"k.md":"k\\n"}\npermission' });
  const waiting = await settled(box, id, (v) => v.runs.every((r) => r.status === 'needs-you'), 'both ask');
  assert.equal(waiting.working, true);
  assert.throws(() => box.all.keep(id, { picks: [{ run: 'b' }] }), (e) => e.code === 'still_working');
  assert.throws(() => box.all.check(id, { command: `${NODE} check.mjs`, seen: true }), (e) => e.code === 'still_working');
  await sleep(400);
  const later = box.all.view(id);
  assert.ok(later.runs.every((r) => r.waitedMs >= 300 && r.ms < r.waitedMs + 300), JSON.stringify(later.runs.map((r) => [r.ms, r.waitedMs])));
  box.all.stop(id);
  const stopped = await settled(box, id, (v) => !v.live, 'stopped');
  assert.deepEqual(by(stopped, 'kiro').files.map((f) => f.path), ['k.md'], 'what it did stays on its copy');
});

test('comparison: the person\'s check runs on each copy, one after the other, and only with their yes', async (t) => {
  const box = sandbox(t);
  const view = await started(box, { text: 'Fix\nonly-kiro: write: {"shared.md":"x\\n"}\nwrite: {"a.md":"a\\n"}' });
  assert.throws(() => box.all.check(view.id, { command: `${NODE} check.mjs` }), (e) => e.code === 'check_needs_yes');
  assert.throws(() => box.all.check(view.id, { command: 'npm test | cat', seen: true }), (e) => e.code === 'needs_shell');
  const running = box.all.check(view.id, { command: `${NODE} check.mjs`, seen: true });
  assert.equal(running.check.running, true);
  assert.throws(() => box.all.check(view.id, { command: `${NODE} check.mjs`, seen: true }), (e) => e.code === 'check_running');
  assert.throws(() => box.all.keep(view.id, { picks: [{ run: 'a' }] }), (e) => e.code === 'check_running');
  const done = await settled(box, view.id, (v) => v.check && !v.check.running, 'checked');
  assert.equal(by(done, 'copilot').check.status, 'failed');
  assert.match(by(done, 'copilot').check.output, /shared\.md is missing/);
  assert.equal(by(done, 'kiro').check.status, 'passed');
  assert.equal(box.clean(), '', 'nothing ran in the person\'s folder');

  // A check that writes into the project says so.
  box.all.check(view.id, { command: `${NODE} -e "require('fs').writeFileSync('snap.txt','s')"`.replace(/[()]/g, (c) => c), seen: true });
  const touched = await settled(box, view.id, (v) => v.check && !v.check.running && by(v, 'kiro').check?.touchedCount, 'checked again');
  assert.deepEqual(by(touched, 'kiro').check.touched, ['snap.txt']);
});

test('comparison: copies with work are only deleted with the person\'s word, all or nothing', async (t) => {
  const box = sandbox(t);
  const view = await started(box);
  assert.throws(() => box.all.removeCopies(view.id), (e) => e.code === 'running');
  box.all.stop(view.id);
  await settled(box, view.id, (v) => !v.live, 'stopped');
  box.all.keep(view.id, { picks: [{ run: 'a' }] });
  assert.throws(() => box.all.removeCopies(view.id), (e) => e.code === 'copy_has_work' && /Kiro CLI: 3 changed files not in your folder/.test(e.message) && !/Copilot/.test(e.message));
  assert.ok(view.runs.every((r) => existsSync(r.copyPath)), 'nothing was deleted');
  assert.throws(() => box.all.forget(view.id), (e) => e.code === 'copies_left');
  const after = box.all.removeCopies(view.id, { discard: true });
  assert.ok(view.runs.every((r) => !existsSync(r.copyPath)));
  assert.equal(after.runs[1].facts.files, 3, 'the figures stay');
  assert.equal(box.read('notes.md'), 'by copilot\n', 'what was kept stays');
  assert.equal(box.all.list().comparisons[0].decision.whole, 'a');
  box.all.forget(view.id);
  assert.deepEqual(box.all.list().comparisons, []);
});

test('comparison: what cannot start starts nothing', async (t) => {
  const box = sandbox(t);
  const refused = (body, code) => assert.throws(() => box.all.start({ runs: RUNS, cwd: box.project, text: 'x', ...body }), (e) => e.code === code, code);
  refused({ runs: [{ tool: 'kiro' }] }, 'invalid_runs');
  refused({ runs: Array(5).fill({ tool: 'kiro' }) }, 'invalid_runs');
  refused({ runs: [{ tool: 'kiro' }, { tool: 'kiro' }] }, 'same_twice');
  refused({ level: 'full' }, 'invalid_level');
  refused({ text: ' ' }, 'invalid_text');
  refused({ runs: [{ tool: 'kiro' }, { tool: 'nope' }] }, 'unknown_tool');
  refused({ cwd: null }, 'copy_needs_folder');
  const bare = join(box.userHome, 'plain');
  mkdirSync(bare);
  refused({ cwd: bare }, 'copy_needs_git');
  assert.deepEqual(box.m.list(), []);
  assert.equal(existsSync(join(box.userHome, '.cairn', 'workspace', 'copies')) ? readdirSync(join(box.userHome, '.cairn', 'workspace', 'copies')).length : 0, 0);
});

test('comparison: two models of one tool, and tools that only plan', async (t) => {
  const box = sandbox(t, { flags: { copilot: ['--options'] } });
  const models = await started(box, { runs: [{ tool: 'copilot', options: { model: 'small-1' }, model: 'small-1', modelName: 'Small 1' }, { tool: 'copilot', options: { model: 'big-2' }, model: 'big-2', modelName: 'Big 2' }], text: 'options?' });
  assert.deepEqual(models.runs.map((r) => [runName(r), /model=(\S+)/.exec(r.answer)?.[1]]), [['Copilot CLI, Small 1', 'small-1'], ['Copilot CLI, Big 2', 'big-2']]);

  const plans = await started(box, { level: 'plan', text: 'How would you do it?' });
  assert.equal(plans.copies, false);
  assert.ok(plans.runs.every((r) => r.copy === null && r.answer));
  assert.throws(() => box.all.keep(plans.id, { picks: [{ run: 'a' }] }), (e) => e.code === 'no_copy');
  assert.equal(box.all.decide(plans.id, { prefer: 'b' }).decision.whole, 'b');
  assert.equal(box.all.decide(plans.id, { kind: 'answer' }).kind, 'answer');
  assert.throws(() => box.all.decide(models.id, { prefer: 'a' }), (e) => e.code === 'keep_instead');
  assert.equal(box.all.decide(models.id, { none: true }).decision.none, true);
});

test('comparison: the rules of the person hold for every tool of it, and a copy cannot reach its neighbour unasked', async (t) => {
  const box = sandbox(t);
  mkdirSync(join(box.userHome, '.cairn', 'hub'), { recursive: true });
  const { writeSettings } = await import('../core/hub/settings.mjs');
  writeSettings(box.m.cairnHome, { autonomy: { all: { send: 'never' }, agents: {} } });
  const calls = [{ title: 'send', kind: 'execute', rawInput: { command: 'git push origin main' } }, { title: 'look', kind: 'execute', rawInput: { command: 'cat ../ws-other/notes.md' } }];
  const { id } = box.all.start({ runs: RUNS, cwd: box.project, level: 'auto', text: `calls: ${JSON.stringify(calls)}` });
  const view = await settled(box, id, (v) => v.runs.every((r) => r.asks > 0 || !r.working), 'asked');
  for (const run of view.runs) {
    const asked = box.m.get(run.session).state.items.filter((item) => item.kind === 'permission');
    assert.equal(asked[0].outcome, 'denied', `${run.tool}: "never" holds`);
    assert.equal(asked[1].outcome, null, `${run.tool}: the other copy is not read without asking`);
  }
  box.all.stop(id);
});

test('hub: every comparison route needs the token; the check needs a POST with the command and the yes', async (t) => {
  const box = sandbox(t);
  const none = (name) => join(box.root, `no-${name}`);
  const hub = createHub({ home: box.m.cairnHome, vault: null, roots: { copilot: none('copilot'), kiro: none('kiro'), vscode: none('vscode') }, uiDir: resolve(HERE, '..', 'hub', 'ui'), ledgerPath: join(box.m.cairnHome, 'usage', 'ledger.jsonl'), workspace: { manager: box.m, toolsSeam: async () => [] } });
  const { port } = await hub.listen(0);
  const call = async (method, path, body, token = hub.token) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/workspace/comparisons${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, json: await res.json() };
  };
  try {
    const task = { runs: RUNS, cwd: box.project, level: 'edits', text: WRITE };
    assert.equal((await call('GET', '', null, null)).status, 403);
    assert.equal((await call('POST', '', task, null)).status, 403);
    const preview = await call('POST', '', { ...task, preview: true });
    assert.equal(preview.json.data.copies, true);
    assert.equal(preview.json.data.runs.length, 2);
    assert.deepEqual(box.m.list(), [], 'a preview starts nothing');
    const made = await call('POST', '', task);
    assert.equal(made.status, 201);
    const { id } = made.json.data.comparison;
    await settled(box, id);
    for (const verb of ['check', 'keep', 'decide', 'retry', 'stop', 'copies', 'forget']) {
      assert.equal((await call('POST', `/${id}/${verb}`, { command: 'x', seen: true }, null)).status, 403, verb);
      assert.equal((await call('GET', `/${id}/${verb}`)).status, 405, verb);
    }
    assert.equal((await call('GET', `/${id}/file?path=notes.md`)).status, 200);
    assert.equal((await call('GET', `/${id}/file?path=${encodeURIComponent('../../x')}`)).status, 404);
    assert.equal((await call('GET', '/cmp-none-0000')).status, 404);
    assert.equal((await call('GET', '/..%2f..%2fsettings')).status, 404);
    assert.equal((await call('POST', `/${id}/check`, { command: `${NODE} check.mjs` })).json.error.code, 'check_needs_yes');
    assert.equal((await call('POST', `/${id}/copies`, { action: 'x' })).status, 400);
    const kept = await call('POST', `/${id}/keep`, { picks: [{ run: 'b' }] });
    assert.equal(kept.json.data.comparison.brought, 3);
    assert.equal((await call('GET', '')).json.data.comparisons.length, 1);
  } finally { await hub.close(); }
});
