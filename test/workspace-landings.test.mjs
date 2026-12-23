// Workspace: what a separate copy brings into the person's folder can be taken out again, all or nothing, and
// an undo never makes work that exists nowhere else look safe to delete (core/workspace/landings.mjs).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { copyStatus, createCopy, getCopy, removeCopy } from '../core/workspace/copies.mjs';
import { bringBack, KEEP_LANDINGS, land, lastLandingOf, listLandings, putBackLanding, undoLanding } from '../core/workspace/landings.mjs';
import { createHub } from '../core/hub/server.mjs';
import { WorkspaceManager } from '../core/workspace/manager.mjs';
import { runWorkspace } from '../cli/commands/workspace.mjs';

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-landings-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const project = join(root, 'home', 'project');
  mkdirSync(join(project, 'src'), { recursive: true });
  sh(project, 'init', '-q', '-b', 'main');
  sh(project, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(project, 'notes.md'), 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\n');
  writeFileSync(join(project, 'src', 'app.js'), 'export const n = 1;\n');
  sh(project, 'add', '-A');
  sh(project, 'commit', '-q', '-m', 'first');
  const cairnHome = join(root, 'home', '.cairn');
  const dirs = { copiesDir: join(cairnHome, 'workspace', 'copies'), landingsDir: join(cairnHome, 'workspace', 'landings') };
  const copy = (id) => createCopy({ copiesDir: dirs.copiesDir, id, folder: project });
  const read = (...path) => readFileSync(join(project, ...path), 'utf8');
  return { root, project, cairnHome, dirs, copy, read, status: (id) => copyStatus(getCopy(dirs.copiesDir, id)) };
}

test('landing: undo takes exactly the brought changes out, keeps the person\'s own, and the work counts as not brought back again', (t) => {
  const box = sandbox(t);
  const { path } = box.copy('ws-aaaa-1111');
  writeFileSync(join(path, 'notes.md'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\n');
  mkdirSync(join(path, 'docs'));
  writeFileSync(join(path, 'docs', 'guide.md'), 'guide\n');
  writeFileSync(join(path, 'logo.bin'), Buffer.from([0, 1, 2, 255, 0]));
  rmSync(join(path, 'src', 'app.js'));
  const back = bringBack({ ...box.dirs, id: 'ws-aaaa-1111' });
  assert.equal(back.brought, 4);
  assert.equal(back.landing.canUndo, true);
  assert.equal(box.status('ws-aaaa-1111').unrecovered, 0);

  // The person goes on elsewhere in the same file: that stays.
  writeFileSync(join(box.project, 'notes.md'), box.read('notes.md').replace('nine', 'nine, by me'));
  const undone = undoLanding({ ...box.dirs, id: back.landing.id });
  assert.equal(undone.state, 'undone');
  assert.equal(box.read('notes.md'), 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine, by me\n');
  assert.equal(box.read('src', 'app.js'), 'export const n = 1;\n', 'a deleted file is back');
  assert.equal(existsSync(join(box.project, 'docs')), false);
  assert.equal(existsSync(join(box.project, 'logo.bin')), false);
  assert.equal(box.status('ws-aaaa-1111').unrecovered, 4);
  assert.throws(() => removeCopy({ copiesDir: box.dirs.copiesDir, id: 'ws-aaaa-1111' }), (e) => e.code === 'copy_has_work');
  assert.throws(() => undoLanding({ ...box.dirs, id: back.landing.id }), (e) => e.code === 'landing_state');

  assert.equal(putBackLanding({ ...box.dirs, id: back.landing.id }).state, 'landed');
  assert.equal(box.read('notes.md'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine, by me\n');
  assert.deepEqual([...readFileSync(join(box.project, 'logo.bin'))], [0, 1, 2, 255, 0]);
  assert.equal(box.status('ws-aaaa-1111').unrecovered, 0);
});

test('copy: a change of the same size, made in the second the copy was created, still counts as work', (t) => {
  const box = sandbox(t);
  for (const id of ['ws-aaaa-0001', 'ws-aaaa-0002', 'ws-aaaa-0003', 'ws-aaaa-0004']) {
    const { path } = box.copy(id);
    writeFileSync(join(path, 'src', 'app.js'), 'export const n = 2;\n');
    assert.deepEqual(box.status(id).files.map((f) => f.path), ['src/app.js'], id);
  }
});

test('landing: when the same lines changed since, undo touches nothing', (t) => {
  const box = sandbox(t);
  const { path } = box.copy('ws-aaaa-1111');
  writeFileSync(join(path, 'notes.md'), 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\n');
  writeFileSync(join(path, 'new.md'), 'new\n');
  const { landing } = bringBack({ ...box.dirs, id: 'ws-aaaa-1111' });
  writeFileSync(join(box.project, 'new.md'), 'new\nand mine\n');
  assert.throws(() => undoLanding({ ...box.dirs, id: landing.id }), (e) => e.code === 'undo_conflict' && /Nothing was changed/.test(e.message));
  assert.match(box.read('notes.md'), /^ONE/, 'the file that would fit was not undone alone');
  assert.equal(box.read('new.md'), 'new\nand mine\n');
  assert.equal(box.status('ws-aaaa-1111').unrecovered, 0, 'still brought back');
});

test('landing: several landings from one copy are undone from the last one', (t) => {
  const box = sandbox(t);
  const { path } = box.copy('ws-aaaa-1111');
  writeFileSync(join(path, 'a.md'), 'a\n');
  const first = bringBack({ ...box.dirs, id: 'ws-aaaa-1111' }).landing;
  writeFileSync(join(path, 'b.md'), 'b\n');
  const second = bringBack({ ...box.dirs, id: 'ws-aaaa-1111', now: () => new Date(Date.now() + 5000) }).landing;
  assert.equal(lastLandingOf(box.dirs.landingsDir, 'ws-aaaa-1111').id, second.id);
  assert.throws(() => undoLanding({ ...box.dirs, id: first.id }), (e) => e.code === 'landing_not_last');
  undoLanding({ ...box.dirs, id: second.id });
  assert.equal(box.status('ws-aaaa-1111').unrecovered, 1);
  undoLanding({ ...box.dirs, id: first.id });
  assert.equal(box.status('ws-aaaa-1111').unrecovered, 2);
  assert.equal(sh(box.project, 'status', '--porcelain'), '');
  assert.throws(() => putBackLanding({ ...box.dirs, id: second.id }), (e) => e.code === 'landing_not_last');
});

test('landing: an undone change whose copy is gone can be put back, and is never pruned', (t) => {
  const box = sandbox(t);
  const { path } = box.copy('ws-aaaa-1111');
  writeFileSync(join(path, 'idea.md'), 'only here\n');
  const { landing } = bringBack({ ...box.dirs, id: 'ws-aaaa-1111' });
  assert.equal(removeCopy({ copiesDir: box.dirs.copiesDir, id: 'ws-aaaa-1111' }).removed, true);
  undoLanding({ ...box.dirs, id: landing.id });
  assert.equal(existsSync(join(box.project, 'idea.md')), false);

  const other = box.copy('ws-bbbb-2222');
  for (let i = 0; i <= KEEP_LANDINGS; i += 1) {
    writeFileSync(join(other.path, 'count.md'), `${i}\n`);
    bringBack({ ...box.dirs, id: 'ws-bbbb-2222', now: () => new Date(Date.now() + (i + 1) * 1000) });
  }
  const kept = listLandings(box.dirs.landingsDir);
  assert.ok(kept.length <= KEEP_LANDINGS + 1, `${kept.length} kept`);
  assert.ok(kept.some((record) => record.id === landing.id));
  assert.equal(readdirSync(box.dirs.landingsDir).filter((name) => name.endsWith('.patch')).length, kept.length, 'no patch without its description');
  putBackLanding({ ...box.dirs, id: landing.id });
  assert.equal(box.read('idea.md'), 'only here\n');
});

test('landing: chosen files only, from several copies at once; the rest still counts as not brought back', (t) => {
  const box = sandbox(t);
  const one = box.copy('ws-aaaa-1111');
  const two = box.copy('ws-bbbb-2222');
  writeFileSync(join(one.path, 'notes.md'), 'from one\n');
  writeFileSync(join(one.path, 'one.md'), '1\n');
  writeFileSync(join(two.path, 'notes.md'), 'from two\n');
  writeFileSync(join(two.path, 'two.md'), '2\n');
  const go = (parts, extra = {}) => land({ ...box.dirs, parts, ...extra });
  assert.throws(() => go([{ id: one.id, paths: ['notes.md'] }, { id: two.id, paths: ['notes.md'] }]), (e) => e.code === 'file_twice');
  for (const path of ['../outside', '/etc/passwd', 'src/app.js', '']) assert.throws(() => go([{ id: one.id, paths: [path] }]), (e) => e.code === 'not_on_copy', path);
  assert.equal(sh(box.project, 'status', '--porcelain'), '', 'nothing landed');

  const { brought, landing } = go([{ id: one.id, paths: ['one.md'] }, { id: two.id, paths: ['notes.md'] }]);
  assert.equal(brought, 2);
  assert.equal(box.read('notes.md'), 'from two\n');
  assert.equal(box.read('one.md'), '1\n');
  assert.equal(existsSync(join(box.project, 'two.md')), false);
  assert.deepEqual(box.status(one.id).files.map((f) => f.path), ['notes.md']);
  assert.deepEqual(box.status(two.id).files.map((f) => f.path), ['two.md']);
  assert.throws(() => removeCopy({ copiesDir: box.dirs.copiesDir, id: two.id }), (e) => e.code === 'copy_has_work');
  undoLanding({ ...box.dirs, id: landing.id });
  assert.equal(sh(box.project, 'status', '--porcelain'), '');
  assert.equal(box.status(one.id).unrecovered, 2);
  assert.equal(box.status(two.id).unrecovered, 2);
});

test('landing: one file that does not fit keeps every file of every copy out', (t) => {
  const box = sandbox(t);
  const one = box.copy('ws-aaaa-1111');
  const two = box.copy('ws-bbbb-2222');
  writeFileSync(join(one.path, 'one.md'), '1\n');
  writeFileSync(join(two.path, 'notes.md'), 'from two\n');
  writeFileSync(join(box.project, 'notes.md'), 'mine\n');
  assert.throws(() => land({ ...box.dirs, parts: [{ id: one.id }, { id: two.id }] }), (e) => e.code === 'copy_conflict');
  assert.equal(existsSync(join(box.project, 'one.md')), false);
  assert.equal(box.status(one.id).unrecovered, 1);
  assert.deepEqual(listLandings(box.dirs.landingsDir), []);
});

test('landing: only the chosen files are looked at first, and steering ones need the yes', (t) => {
  const box = sandbox(t);
  const one = box.copy('ws-aaaa-1111');
  writeFileSync(join(one.path, 'package.json'), '{}\n');
  writeFileSync(join(one.path, 'one.md'), '1\n');
  assert.equal(land({ ...box.dirs, parts: [{ id: one.id, paths: ['one.md'] }] }).brought, 1);
  assert.throws(() => land({ ...box.dirs, parts: [{ id: one.id, paths: ['package.json'] }] }), (e) => e.code === 'copy_needs_look' && e.care.includes('package.json'));
  assert.equal(land({ ...box.dirs, parts: [{ id: one.id, paths: ['package.json'] }], confirm: true }).brought, 1);
});

test('landing: a kept change that was modified, or is too large, is never applied', (t) => {
  const box = sandbox(t);
  const { path } = box.copy('ws-aaaa-1111');
  writeFileSync(join(path, 'a.md'), 'a\n');
  const { landing } = bringBack({ ...box.dirs, id: 'ws-aaaa-1111' });
  const file = join(box.dirs.landingsDir, `${landing.id}.patch`);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o077, 0, 'readable by the person only');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n`);
  assert.throws(() => undoLanding({ ...box.dirs, id: landing.id }), (e) => e.code === 'landing_lost');
  assert.equal(box.read('a.md'), 'a\n');
  for (const id of ['../x', 'ld-none-0000', 'ws-aaaa-1111']) assert.throws(() => undoLanding({ ...box.dirs, id }), (e) => e.code === 'unknown_landing');

  writeFileSync(join(path, 'b.md'), 'b\n');
  const big = land({ ...box.dirs, parts: [{ id: 'ws-aaaa-1111' }], maxUndoBytes: 10 });
  assert.equal(big.brought, 1);
  assert.equal(big.landing, null);
  assert.match(big.undoWhy, /too large/, 'said, not silent');
});

test('cairn workspace undo: takes the last bring out again, and puts it back the second time', async (t) => {
  const box = sandbox(t);
  const { path } = box.copy('ws-aaaa-1111');
  writeFileSync(join(path, 'idea.md'), 'idea\n');
  const m = new WorkspaceManager({ cairnHome: box.cairnHome, userHome: join(box.root, 'home') });
  let out = '';
  const run = (...args) => { out = ''; return runWorkspace(args, { manager: () => m, write: (text) => { out += text; }, writeErr: (text) => { out += text; } }); };
  assert.equal(await run('undo', 'ws-aaaa-1111'), 1);
  assert.equal(await run('bring', 'ws-aaaa-1111'), 0);
  assert.match(out, /cairn workspace undo ws-aaaa-1111/);
  assert.equal(m.copy('ws-aaaa-1111').landing.canUndo, true);
  assert.equal(await run('undo', 'ws-aaaa-1111'), 0);
  assert.equal(existsSync(join(box.project, 'idea.md')), false);
  assert.equal(await run('undo', 'ws-aaaa-1111'), 0);
  assert.match(out, /Put 1 changed file back/);
  assert.equal(box.read('idea.md'), 'idea\n');
});

test('hub: undo and put back need the token, a POST and an id Cairn made', async (t) => {
  const box = sandbox(t);
  const { path } = box.copy('ws-aaaa-1111');
  writeFileSync(join(path, 'idea.md'), 'idea\n');
  const m = new WorkspaceManager({ cairnHome: box.cairnHome, userHome: join(box.root, 'home') });
  const { landing } = m.bringBack('ws-aaaa-1111');
  const none = (name) => join(box.root, `no-${name}`);
  const hub = createHub({ home: box.cairnHome, vault: null, roots: { copilot: none('copilot'), kiro: none('kiro'), vscode: none('vscode') }, uiDir: resolve(fileURLToPath(new URL('.', import.meta.url)), '..', 'hub', 'ui'),
    ledgerPath: join(box.cairnHome, 'usage', 'ledger.jsonl'), workspace: { manager: m, toolsSeam: async () => [] } });
  const { port } = await hub.listen(0);
  try {
    const call = async (route, { token = hub.token, method = 'POST' } = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/workspace/landings/${route}`, { method, headers: { 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) }, ...(method === 'POST' ? { body: '{}' } : {}) });
      return { status: res.status, json: await res.json() };
    };
    assert.equal((await call(`${landing.id}/undo`, { token: null })).status, 403);
    assert.equal(existsSync(join(box.project, 'idea.md')), true, 'nothing moved without the token');
    assert.equal((await call(`${landing.id}/undo`, { method: 'GET' })).status, 405);
    assert.equal((await call('ld-unknown-1/undo')).status, 404);
    assert.equal((await call('..%2f..%2fcopies%2fws-aaaa-1111/undo')).status, 404);
    const undone = await call(`${landing.id}/undo`);
    assert.equal(undone.status, 200);
    assert.equal(undone.json.data.landing.canPutBack, true);
    assert.equal(existsSync(join(box.project, 'idea.md')), false);
    assert.equal((await call(`${landing.id}/undo`)).status, 409);
    assert.equal((await call(`${landing.id}/redo`)).json.data.landing.state, 'landed');
    assert.equal(box.read('idea.md'), 'idea\n');
  } finally { await m.close(); await hub.close(); }
});
