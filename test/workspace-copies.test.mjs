// Workspace: a session on a separate copy of the folder (a git worktree kept by Cairn), bringing its work
// back, and the rule that work which was not brought back is never deleted without the person's word.
// The CLIs are the scripted fakes of test/fixtures/workspace; git is the real one, in temp folders.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { copyStatus, getCopy, inspectSource, workPlaces } from '../core/workspace/copies.mjs';
import { WorkspaceError, WorkspaceManager } from '../core/workspace/manager.mjs';
import { runWorkspace } from '../cli/commands/workspace.mjs';
import { draftSentence, folderLabel, groupSessionsBy, placeWord } from '../hub/ui/lib/model-workspace.mjs';

const FIXTURES = resolve(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'workspace');
const fake = (script) => ({ ok: true, file: process.execPath, prefix: [join(FIXTURES, script), '--cairn-fake'], path: join(FIXTURES, script), via: 'exe' });
const fakeResolve = (name) => fake(name === 'claude' ? 'fake-claude.mjs' : 'fake-acp.mjs');
const real = (path) => realpathSync.native(path);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(read, check, { timeout = 8000, label = 'condition' } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = read();
    if (check(value)) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${label}`);
    await sleep(25);
  }
}

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function sandbox(t, { repo = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-copies-'));
  const before = [];
  t.after(async () => {
    for (const step of before.reverse()) await step();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const userHome = join(root, 'home');
  const cairnHome = join(userHome, '.cairn');
  const project = join(userHome, 'project');
  mkdirSync(cairnHome, { recursive: true });
  mkdirSync(join(project, 'src'), { recursive: true });
  if (repo) {
    sh(project, 'init', '-q', '-b', 'main');
    writeFileSync(join(project, 'notes.md'), 'one\ntwo\nthree\n');
    writeFileSync(join(project, 'src', 'app.js'), 'export const n = 1;\n');
    writeFileSync(join(project, '.gitignore'), 'node_modules/\n.env\n');
    sh(project, 'add', '-A');
    sh(project, 'commit', '-q', '-m', 'first');
  }
  const m = new WorkspaceManager({ cairnHome, userHome, resolve: fakeResolve });
  before.push(() => m.close());
  return { root, userHome, cairnHome, project, m, copies: join(cairnHome, 'workspace', 'copies') };
}

async function startOnCopy(box, extra = {}) {
  const session = box.m.start({ tool: 'kiro', cwd: box.project, place: 'copy', text: 'hello', ...extra });
  await until(() => box.m.get(session.id), (g) => g.summary.status === 'ready', { label: 'turn on the copy' });
  return session;
}

async function stopped(box, id) {
  box.m.stop(id);
  await until(() => box.m.get(id), (g) => !g.summary.live, { label: 'session stopped' });
}

test('workspace places: the closed room is listed, never available, and says why on each system', () => {
  for (const platform of ['win32', 'linux', 'darwin']) {
    const places = workPlaces({ platform });
    assert.deepEqual(places.map((p) => p.id), ['folder', 'copy', 'room']);
    const room = places.find((p) => p.id === 'room');
    assert.equal(room.available, false);
    assert.match(room.hint, /Not available yet/);
    assert.match(room.hint, /cannot really close/);
    // A copy must never read as a protection it is not.
    assert.match(places.find((p) => p.id === 'copy').hint, /not a locked room/);
  }
  assert.match(workPlaces({ platform: 'win32' }).find((p) => p.id === 'room').hint, /Windows/);
});

test('workspace copy: the server refuses the closed room and any unknown place, whatever the screen sent', (t) => {
  const box = sandbox(t);
  assert.throws(() => box.m.plan({ tool: 'kiro', cwd: box.project, place: 'room' }), (e) => e instanceof WorkspaceError && e.code === 'place_unavailable' && e.status === 409);
  assert.throws(() => box.m.start({ tool: 'kiro', cwd: box.project, place: 'room', text: 'x' }), (e) => e.code === 'place_unavailable');
  assert.throws(() => box.m.plan({ tool: 'kiro', cwd: box.project, place: 'vault' }), (e) => e.code === 'invalid_place');
  assert.throws(() => box.m.plan({ tool: 'kiro', place: 'copy' }), (e) => e.code === 'copy_needs_folder');
  assert.equal(existsSync(box.copies), false, 'nothing was made');
});

test('workspace copy: a folder without git, or without a commit, is refused in plain words and nothing starts', (t) => {
  const box = sandbox(t, { repo: false });
  assert.throws(() => box.m.plan({ tool: 'kiro', cwd: box.project, place: 'copy' }), (e) => e.code === 'copy_needs_git' && /git/.test(e.message));
  sh(box.project, 'init', '-q', '-b', 'main');
  assert.equal(inspectSource(box.project).code, 'copy_needs_commit');
  assert.throws(() => box.m.start({ tool: 'kiro', cwd: box.project, place: 'copy', text: 'x' }), (e) => e.code === 'copy_needs_commit');
  assert.equal(box.m.list().length, 0);
});

test('workspace copy: the preview says what a copy is and is not, and counts what is left behind', (t) => {
  const box = sandbox(t);
  writeFileSync(join(box.project, 'notes.md'), 'one\ntwo\nthree\nfour\n');
  writeFileSync(join(box.project, 'draft.md'), 'new\n');
  const plan = box.m.plan({ tool: 'kiro', cwd: box.project, place: 'copy' });
  assert.equal(plan.place, 'copy');
  assert.equal(real(plan.source), real(box.project));
  assert.ok(plan.warnings.some((w) => /not a locked room/.test(w)), 'never promises isolation');
  assert.ok(plan.warnings.some((w) => /2 files you changed since are not in it/.test(w)));
  assert.ok(plan.warnings.some((w) => /git ignores/.test(w)));
  assert.equal(existsSync(box.copies), false, 'a preview makes no copy');
  assert.equal(box.m.plan({ tool: 'kiro', cwd: box.project }).place, 'folder');
});

test('workspace copy: the session works on a worktree, the folder is untouched, and the work comes back whole', async (t) => {
  const box = sandbox(t);
  const session = await startOnCopy(box);
  const got = box.m.get(session.id);
  const copyDir = join(box.copies, session.id);
  assert.equal(got.summary.place, 'copy');
  assert.equal(real(got.summary.source), real(box.project));
  assert.equal(real(got.state.cwd), real(copyDir), 'the tool runs in the copy');
  assert.ok(existsSync(join(copyDir, 'notes.md')));
  assert.match(sh(box.project, 'branch', '--list', 'cairn/*'), new RegExp(`cairn/${session.id}`));
  assert.equal(folderLabel(got.summary), 'project', 'the session is named after the person\'s folder, not the copy');
  assert.equal(groupSessionsBy([got.summary], 'folder')[0].label, 'project');

  // The agent's work: an edit, a new file in a new folder, a deletion, and one commit of its own.
  writeFileSync(join(copyDir, 'notes.md'), 'one\ntwo\nthree\nfrom the copy\n');
  sh(copyDir, 'commit', '-q', '-am', 'agent commit');
  mkdirSync(join(copyDir, 'docs'));
  writeFileSync(join(copyDir, 'docs', 'guide.md'), 'guide\n');
  rmSync(join(copyDir, 'src', 'app.js'));
  writeFileSync(join(copyDir, '.env'), 'SECRET=1\n');
  const indexBefore = sh(copyDir, 'status', '--porcelain');

  let status = box.m.copy(session.id);
  assert.equal(status.unrecovered, 3);
  assert.deepEqual(status.files.map((f) => `${f.change} ${f.path}`).sort(), ['added docs/guide.md', 'changed notes.md', 'deleted src/app.js']);
  assert.equal(sh(copyDir, 'status', '--porcelain'), indexBefore, 'looking at the copy does not stage or change anything in it');
  assert.equal(readFileSync(join(box.project, 'notes.md'), 'utf8'), 'one\ntwo\nthree\n', 'the folder is untouched so far');
  assert.equal(sh(box.project, 'status', '--porcelain'), '');

  const back = box.m.bringBack(session.id);
  assert.equal(back.brought, 3);
  assert.equal(readFileSync(join(box.project, 'notes.md'), 'utf8'), 'one\ntwo\nthree\nfrom the copy\n');
  assert.equal(readFileSync(join(box.project, 'docs', 'guide.md'), 'utf8'), 'guide\n');
  assert.equal(existsSync(join(box.project, 'src', 'app.js')), false);
  assert.equal(existsSync(join(box.project, '.env')), false, 'ignored files never travel');
  assert.equal(sh(box.project, 'log', '--oneline').trim().split('\n').length, 1, 'no commit is made in the person\'s folder');
  assert.equal(back.copy.unrecovered, 0);
  assert.equal(box.m.bringBack(session.id).brought, 0, 'a second click brings nothing twice');

  // More work after a first bring-back: only the new part comes over.
  writeFileSync(join(copyDir, 'docs', 'guide.md'), 'guide\nmore\n');
  status = box.m.copy(session.id);
  assert.equal(status.unrecovered, 1);
  assert.equal(box.m.bringBack(session.id).brought, 1);
  assert.equal(readFileSync(join(box.project, 'docs', 'guide.md'), 'utf8'), 'guide\nmore\n');

  // Nothing left to lose: the session and its copy go together, branch included.
  await stopped(box, session.id);
  assert.deepEqual(box.m.forget(session.id), { id: session.id, forgotten: true });
  assert.equal(existsSync(copyDir), false);
  assert.equal(getCopy(box.copies, session.id), null);
  assert.equal(sh(box.project, 'branch', '--list', 'cairn/*').trim(), '');
  assert.equal(sh(box.project, 'for-each-ref', 'refs/cairn/').trim(), '');
  assert.equal(readFileSync(join(box.project, 'docs', 'guide.md'), 'utf8'), 'guide\nmore\n', 'the work brought back stays');
});

test('workspace copy: work that was not brought back is never deleted without the person saying so', async (t) => {
  const box = sandbox(t);
  const session = await startOnCopy(box);
  const copyDir = join(box.copies, session.id);
  writeFileSync(join(copyDir, 'idea.md'), 'only on the copy\n');
  await stopped(box, session.id);

  assert.throws(() => box.m.forget(session.id), (e) => e.code === 'copy_has_work' && e.status === 409 && /1 file/.test(e.message));
  assert.ok(box.m.list().some((row) => row.id === session.id), 'the refused delete kept the history too');
  assert.throws(() => box.m.removeCopy(session.id), (e) => e.code === 'copy_has_work');
  assert.deepEqual(box.m.tidyCopies().removed, [], 'tidying never takes a copy with work');
  assert.equal(readFileSync(join(copyDir, 'idea.md'), 'utf8'), 'only on the copy\n');

  // A copy Cairn cannot read counts as "may hold work": still refused.
  const meta = getCopy(box.copies, session.id);
  assert.equal(copyStatus({ ...meta, base: '0'.repeat(40) }).known, false);

  // The person confirms: now it goes.
  const removed = box.m.removeCopy(session.id, { discard: true });
  assert.equal(removed.removed, true);
  assert.equal(removed.discarded, true);
  assert.equal(existsSync(copyDir), false);
  assert.throws(() => box.m.continue(session.id, { text: 'again' }), (e) => e.code === 'copy_gone' || e.code === 'cannot_continue');
  assert.deepEqual(box.m.forget(session.id), { id: session.id, forgotten: true });
});

test('workspace copy: when the folder changed in the same place, nothing is applied and the work stays on the copy', async (t) => {
  const box = sandbox(t);
  const session = await startOnCopy(box);
  const copyDir = join(box.copies, session.id);
  writeFileSync(join(copyDir, 'notes.md'), 'one\nTWO from the copy\nthree\n');
  writeFileSync(join(copyDir, 'extra.md'), 'extra\n');
  writeFileSync(join(box.project, 'notes.md'), 'one\ntwo edited by me\nthree\n');
  assert.throws(() => box.m.bringBack(session.id), (e) => e.code === 'copy_conflict' && /Nothing was changed in your folder/.test(e.message) && e.message.includes(session.id));
  assert.equal(readFileSync(join(box.project, 'notes.md'), 'utf8'), 'one\ntwo edited by me\nthree\n');
  assert.equal(existsSync(join(box.project, 'extra.md')), false, 'all or nothing: the file that would fit did not come alone');
  assert.equal(box.m.copy(session.id).unrecovered, 2);
});

test('workspace copy: a session reopens on its copy, and a linked session can share it', async (t) => {
  const box = sandbox(t);
  const first = await startOnCopy(box);
  const copyDir = join(box.copies, first.id);
  const second = await startOnCopy(box, { tool: 'kiro', copy: first.id });
  assert.equal(real(box.m.get(second.id).state.cwd), real(copyDir), 'the second session works on the same copy');
  assert.deepEqual(getCopy(box.copies, first.id).sessions.sort(), [first.id, second.id].sort());
  assert.throws(() => box.m.start({ tool: 'kiro', cwd: box.project, place: 'copy', copy: 'ws-nope-1234', text: 'x' }), (e) => e.code === 'copy_gone');
  assert.throws(() => box.m.removeCopy(first.id), (e) => e.code === 'running');
  await stopped(box, first.id);
  await stopped(box, second.id);
  box.m.forget(first.id);
  assert.ok(existsSync(copyDir), 'the copy stays while the other session is kept');
  assert.equal(box.m.copy(second.id).exists, true);
  box.m.forget(second.id);
  assert.equal(existsSync(copyDir), false);
});

test('workspace copy: a copy in a subfolder of a repository works in the same subfolder', async (t) => {
  const box = sandbox(t);
  const session = box.m.start({ tool: 'kiro', cwd: join(box.project, 'src'), place: 'copy', text: 'hello' });
  await until(() => box.m.get(session.id), (g) => g.summary.status === 'ready', { label: 'turn' });
  assert.equal(real(box.m.get(session.id).state.cwd), real(join(box.copies, session.id, 'src')));
  writeFileSync(join(box.copies, session.id, 'src', 'app.js'), 'export const n = 2;\n');
  assert.equal(box.m.bringBack(session.id).brought, 1);
  assert.equal(readFileSync(join(box.project, 'src', 'app.js'), 'utf8'), 'export const n = 2;\n');
});

test('cairn workspace copies: lists what each copy holds, --tidy leaves work alone, bring applies it', async (t) => {
  const box = sandbox(t);
  const session = await startOnCopy(box);
  writeFileSync(join(box.copies, session.id, 'idea.md'), 'idea\n');
  await stopped(box, session.id);
  let out = '';
  const run = (args) => { out = ''; return runWorkspace(args, { manager: () => box.m, write: (text) => { out += text; }, writeErr: (text) => { out += text; } }); };
  assert.equal(await run(['copies', '--tidy']), 0);
  assert.match(out, /Nothing to remove/);
  assert.match(out, /1 changed file not brought back/);
  assert.equal(await run(['bring', session.id]), 0);
  assert.match(out, /Brought 1 changed file back/);
  assert.equal(readFileSync(join(box.project, 'idea.md'), 'utf8'), 'idea\n');
  assert.equal(await run(['bring', 'ws-unknown-0000']), 1);
});

test('workspace draft: the sentence and the labels say where the session works', () => {
  const tools = [{ id: 'kiro', name: 'Kiro CLI' }];
  assert.match(draftSentence({ tools, folder: '/home/me/trail-notes', place: 'copy' }), /on a separate copy of trail-notes/);
  assert.match(draftSentence({ tools, folder: '/home/me/trail-notes' }), /in trail-notes/);
  assert.equal(placeWord({ place: 'copy' }), 'On a separate copy');
  assert.equal(placeWord({ place: null }), null);
});

test('workspace copy: a session that ends, a hub that crashes or a history that ages out never takes the copy\'s work', async (t) => {
  const box = sandbox(t);
  const session = await startOnCopy(box);
  const copyDir = join(box.copies, session.id);
  writeFileSync(join(copyDir, 'idea.md'), 'only on the copy\n');

  // The session ends: the copy and its work stay.
  await stopped(box, session.id);
  assert.equal(readFileSync(join(copyDir, 'idea.md'), 'utf8'), 'only on the copy\n');
  assert.equal(box.m.copy(session.id).unrecovered, 1);

  // The hub is cut mid-session (a crash): the index still shows it running. The next start closes the session as
  // lost and leaves the copy alone; the work can still be seen, brought back, and the session reopened there.
  const indexPath = join(box.cairnHome, 'workspace', 'sessions', 'index.json');
  const index = JSON.parse(readFileSync(indexPath, 'utf8'));
  index.sessions[0].status = 'working';
  writeFileSync(indexPath, JSON.stringify(index));
  const after = new WorkspaceManager({ cairnHome: box.cairnHome, userHome: box.userHome, resolve: fakeResolve });
  t.after(() => after.close());
  const row = after.list().find((r) => r.id === session.id);
  assert.equal(row.status, 'ended');
  assert.equal(row.place, 'copy');
  assert.equal(readFileSync(join(copyDir, 'idea.md'), 'utf8'), 'only on the copy\n');
  assert.equal(after.copy(session.id).unrecovered, 1);
  assert.deepEqual(after.tidyCopies().removed, []);
  assert.throws(() => after.forget(session.id), (e) => e.code === 'copy_has_work');

  // Its history ages out of the list (or the index is lost): the copy is still on disk, still listed, and
  // tidying still refuses to take it.
  writeFileSync(indexPath, JSON.stringify({ schema: 'cairn.workspace/1', sessions: [] }));
  const later = new WorkspaceManager({ cairnHome: box.cairnHome, userHome: box.userHome, resolve: fakeResolve });
  t.after(() => later.close());
  assert.equal(later.list().length, 0);
  const copies = later.copies();
  assert.equal(copies.length, 1);
  assert.equal(copies[0].unrecovered, 1);
  assert.deepEqual(later.tidyCopies().removed, []);
  assert.equal(readFileSync(join(copyDir, 'idea.md'), 'utf8'), 'only on the copy\n');
  // And it can still come back, by the copy's id, then be tidied away once nothing would be lost.
  assert.equal(later.bringBack(session.id).brought, 1);
  assert.equal(readFileSync(join(box.project, 'idea.md'), 'utf8'), 'only on the copy\n');
  assert.deepEqual(later.tidyCopies().removed, [session.id]);
  assert.equal(existsSync(copyDir), false);
});

test('workspace copy: a conversation carried on in another tool stays on the same copy', async (t) => {
  const box = sandbox(t);
  const first = await startOnCopy(box);
  const copyDir = join(box.copies, first.id);
  writeFileSync(join(copyDir, 'idea.md'), 'from the first tool\n');
  assert.equal(box.m.switchTool(first.id, { tool: 'claude-code', preview: true }).preview, true);
  const next = box.m.switchTool(first.id, { tool: 'claude-code', text: 'go on' });
  const got = await until(() => box.m.get(next.id), (g) => g.summary.status === 'ready' || g.summary.status === 'needs-you', { label: 'the other tool answers' });
  assert.equal(real(got.state.cwd), real(copyDir), 'the other tool works on the copy, not in the folder');
  assert.equal(got.summary.place, 'copy');
  assert.equal(real(got.summary.source), real(box.project));
  assert.equal(existsSync(join(box.project, 'idea.md')), false);
  assert.deepEqual(getCopy(box.copies, first.id).sessions.sort(), [first.id, next.id].sort());
  assert.throws(() => box.m.removeCopy(first.id, { discard: true }), (e) => e.code === 'running', 'not while a linked session runs');
  assert.equal(box.m.copy(next.id).unrecovered, 1, 'the work of the first tool is still there');
});
