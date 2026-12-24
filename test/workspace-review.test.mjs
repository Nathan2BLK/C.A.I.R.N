// Reading a session's work file by file before it reaches the person's folder: what the review shows, that
// only the chosen files land, and that what lands is the version that was read. Real git, in temp folders.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCopy, getCopy } from '../core/workspace/copies.mjs';
import { diffLines, MAX_DIFF_LINES, MAX_LINE } from '../core/workspace/copy-diff.mjs';
import { WorkspaceManager } from '../core/workspace/manager.mjs';
import { runWorkspace } from '../cli/commands/workspace.mjs';
import { showHidden } from '../hub/ui/lib/visible-text.mjs';
import { choiceOf, decide, isStale, keepRest, leftOutMessage, nextOpen, readChoices, splitPath, tally } from '../hub/ui/lib/model-ws-review.mjs';

const ID = 'ws-aaaa-1111';
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-review-'));
  const cairnHome = join(root, 'home', '.cairn');
  const project = join(root, 'home', 'project');
  mkdirSync(join(project, 'src'), { recursive: true });
  sh(project, 'init', '-q', '-b', 'main');
  writeFileSync(join(project, 'notes.md'), 'one\ntwo\nthree\n');
  writeFileSync(join(project, 'src', 'app.js'), 'export const n = 1;\n');
  writeFileSync(join(project, 'old.txt'), 'old\n');
  sh(project, 'add', '-A');
  sh(project, 'commit', '-q', '-m', 'first');
  const m = new WorkspaceManager({ cairnHome, userHome: join(root, 'home'), resolve: () => ({ ok: false }) });
  t.after(() => { m.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const copies = join(cairnHome, 'workspace', 'copies');
  createCopy({ copiesDir: copies, id: ID, folder: project });
  const copy = getCopy(copies, ID).cwd;
  return { root, project, m, copies, copy, put: (name, text) => writeFileSync(join(copy, name), text), mine: (name) => readFileSync(join(project, name), 'utf8').replaceAll('\r\n', '\n') };
}

test('review: every waiting file with its size, then one file as lines', (t) => {
  const box = sandbox(t);
  box.put('notes.md', 'one\nTWO\nthree\nfour\n');
  box.put('package.json', '{ "scripts": { "postinstall": "x" } }\n');
  box.put('pic.bin', Buffer.from([0, 1, 2, 0, 255]));
  rmSync(join(box.copy, 'old.txt'));
  const list = box.m.copyReview(ID);
  assert.deepEqual(list.files.map((f) => [f.path, f.change, f.add, f.del]).sort(), [['notes.md', 'changed', 2, 1], ['old.txt', 'deleted', 0, 1], ['package.json', 'added', 1, 0], ['pic.bin', 'added', null, null]]);
  assert.equal(list.files[0].path, 'package.json', 'the one that can run commands comes first');
  assert.equal(list.files[0].care, 'steers');
  const one = box.m.copyReview(ID, { path: 'notes.md' });
  assert.equal(one.tree, list.tree);
  assert.equal(one.file.version, list.files.find((f) => f.path === 'notes.md').version);
  assert.deepEqual(one.file.lines.filter((l) => l.type !== 'ctx').map((l) => `${l.type} ${l.text}`), ['del two', 'add TWO', 'add four']);
  assert.equal(box.m.copyReview(ID, { path: 'pic.bin' }).file.binary, true);
  for (const path of ['src/app.js', '../project/notes.md', '*', ':(top)notes.md', '', '/etc/passwd']) assert.throws(() => box.m.copyReview(ID, { path }), (e) => e.code === 'not_on_copy', path);
  assert.throws(() => box.m.copyReview('ws-none-0000'), (e) => e.status === 404);
});

test('review: secrets are hidden, long changes are cut, and no program of the repository runs to show a change', (t) => {
  const box = sandbox(t);
  const key = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_');
  box.put('notes.md', `one\ntoken = "${key}"\n`);
  box.put('long.txt', Array.from({ length: MAX_DIFF_LINES + 50 }, (_, n) => `line ${n}`).join('\n'));
  const { file } = box.m.copyReview(ID, { path: 'notes.md' });
  assert.ok(file.masked > 0);
  assert.ok(!JSON.stringify(file).includes(key));
  const long = box.m.copyReview(ID, { path: 'long.txt' }).file;
  assert.ok(long.cut > 0 && long.lines.length <= MAX_DIFF_LINES);

  const mark = join(box.root, 'ran');
  box.put('.gitattributes', '*.md diff=evil\n');
  sh(box.project, 'config', 'diff.evil.textconv', `touch ${mark.replaceAll('\\', '/')} #`);
  try { box.m.copyReview(ID, { path: 'notes.md' }); } catch { /* refused outright is fine too */ }
  assert.equal(existsSync(mark), false);
});

test('review: a file marked as a program says so', { skip: process.platform === 'win32' }, (t) => {
  const box = sandbox(t);
  chmodSync(join(box.copy, 'src', 'app.js'), 0o755);
  const { file } = box.m.copyReview(ID, { path: 'src/app.js' });
  assert.deepEqual([file.program, file.lines.length], [true, 0]);
});

test('review: only the kept files land, the rest waits on the copy, and undo takes back just those', (t) => {
  const box = sandbox(t);
  box.put('notes.md', 'one\ntwo\nthree\nfour\n');
  box.put('src/app.js', 'export const n = 2;\n');
  const { tree } = box.m.copyReview(ID);
  const back = box.m.bringBack(ID, { paths: ['notes.md'], seen: tree });
  assert.equal(back.brought, 1);
  assert.equal(box.mine('notes.md'), 'one\ntwo\nthree\nfour\n');
  assert.equal(box.mine('src/app.js'), 'export const n = 1;\n');
  assert.deepEqual(box.m.copyReview(ID).files.map((f) => f.path), ['src/app.js'], 'what was left out still waits');
  assert.throws(() => box.m.removeCopy(ID), (e) => e.code === 'copy_has_work', 'and is never deleted without a word');
  // The next change of a file that landed is shown against what the person already has.
  box.put('notes.md', 'one\ntwo\nthree\nfour\nfive\n');
  assert.deepEqual(box.m.copyReview(ID, { path: 'notes.md' }).file.lines.filter((l) => l.type !== 'ctx').map((l) => l.text), ['five']);
  box.m.undoLanding(back.landing.id);
  assert.equal(box.mine('notes.md'), 'one\ntwo\nthree\n');
  assert.equal(box.m.copyReview(ID).files.length, 2);
});

test('review: nothing lands when the copy is no longer what was read, or a file needs a look', (t) => {
  const box = sandbox(t);
  box.put('notes.md', 'read\n');
  const { tree } = box.m.copyReview(ID);
  box.put('notes.md', 'written after\n');
  assert.throws(() => box.m.bringBack(ID, { paths: ['notes.md'], seen: tree }), (e) => e.code === 'copy_moved' && e.status === 409);
  assert.equal(box.mine('notes.md'), 'one\ntwo\nthree\n');
  box.put('package.json', '{}\n');
  const now = box.m.copyReview(ID).tree;
  assert.throws(() => box.m.bringBack(ID, { paths: ['notes.md', 'package.json'], seen: now }), (e) => e.code === 'copy_needs_look');
  assert.equal(box.m.bringBack(ID, { paths: ['notes.md'], seen: now }).brought, 1, 'the others need no second word');
  assert.throws(() => box.m.bringBack(ID, { paths: ['nope.txt'] }), (e) => e.code === 'not_on_copy');
});

test('review: --only in a terminal brings those files', async (t) => {
  const box = sandbox(t);
  box.put('notes.md', 'a\n'); box.put('src/app.js', 'b\n'); box.put('extra.txt', 'c\n');
  const out = [];
  assert.equal(await runWorkspace(['bring', ID, '--only', 'notes.md', '--only', 'extra.txt'], { manager: () => box.m, write: (text) => out.push(text), writeErr: (text) => out.push(text) }), 0, out.join(''));
  assert.deepEqual([box.mine('notes.md'), box.mine('extra.txt'), box.mine('src/app.js')], ['a\n', 'c\n', 'export const n = 1;\n']);
});

test('review: diffLines takes the path as a name, never as a pattern', (t) => {
  const box = sandbox(t);
  box.put('notes.md', 'x\n'); box.put('src/app.js', 'y\n');
  const meta = getCopy(box.copies, ID);
  assert.deepEqual(diffLines(meta, `${meta.base}^{tree}`, box.m.copyReview(ID).tree, '*').lines, []);
});

test('review: a choice holds for the version it was made on, and a file that acts must be opened to be kept', () => {
  const a = { path: 'a', version: '1' }; const b = { path: 'b', version: '1', care: 'steers' }; const c = { path: 'c', version: '1' };
  let choices = decide({}, a, 'keep');
  assert.equal(choiceOf(choices, a), 'keep');
  assert.deepEqual([choiceOf(choices, { ...a, version: '2' }), isStale(choices, { ...a, version: '2' })], [null, true]);
  assert.equal(choiceOf(decide(choices, a, 'keep'), a), null, 'the same button again takes the choice back');
  assert.equal(nextOpen(choices, [a, b, c], 'a'), 'b');
  assert.equal(nextOpen(choices, [a, b, c], 'c'), 'b');
  choices = decide(choices, c, 'leave');
  assert.equal(choiceOf(keepRest(choices, [a, b, c], {}), b), null);
  assert.equal(choiceOf(keepRest(choices, [a, b, c], { b: '0' }), b), null, 'an older version was opened');
  const all = keepRest(choices, [a, b, c], { b: '1' });
  assert.deepEqual([tally(all, [a, b, c]).kept.length, tally(all, [a, b, c]).left.length, tally(all, [a, b, c]).open], [2, 1, 0]);
  assert.equal(nextOpen(all, [a, b, c], 'a'), null);
  assert.match(leftOutMessage([c]), /this file:\n- c\n/);
  assert.match(leftOutMessage(Array.from({ length: 25 }, (_, n) => ({ path: `f${n}` }))), /and 5 more/);
  assert.deepEqual(splitPath('src/lib/a.ts'), { folder: 'src/lib/', name: 'a.ts' });
});

test('review: a long line says how much of it is missing', (t) => {
  const box = sandbox(t);
  box.put('notes.md', `one\nshort${' '.repeat(1200)}end of the line\nwide${' '.repeat(5000)}far\n`);
  const { file } = box.m.copyReview(ID, { path: 'notes.md' });
  const added = file.lines.filter((l) => l.type === 'add');
  assert.match(added[0].text, /end of the line$/, 'shown whole');
  assert.equal(added[0].more, undefined);
  assert.equal(added[1].text.length, MAX_LINE);
  assert.equal(added[1].more, 4 + 5000 + 3 - MAX_LINE);
  assert.equal(file.long, 1);
});

test('review: characters that show nothing or reorder the text are written as their code', (t) => {
  const box = sandbox(t);
  box.put('notes.md', 'one\na\u202eb\u2066c\u200bd\nsafe();\rmore();\nplain\u00a0é\t\u{1F469}\u200D\u{1F4BB} \u2764\uFE0F\n');
  const { file } = box.m.copyReview(ID, { path: 'notes.md' });
  assert.deepEqual(file.lines.filter((l) => l.type === 'add').map((l) => l.text), ['a\u2039U+202E\u203Ab\u2039U+2066\u203Ac\u2039U+200B\u203Ad', 'safe();\u2039U+000D\u203Amore();', 'plain\u00a0é\t\u{1F469}\u200D\u{1F4BB} \u2764\uFE0F']);
  assert.equal(file.hidden, 4);
  assert.equal(file.endings, false);
  assert.equal(showHidden('a\u200D\uFE0F\u{E0041}\u3164').count, 4);
  // A name that ends with a digit hides nothing either, and neither do the rarer characters drawn as nothing.
  assert.deepEqual(['user1\u200D', 'user1\uFE0F', '\u00A9\u200Dx', 'a\u180B', 'a\u{E0002}'].map((name) => showHidden(name).count), [1, 1, 1, 1, 1]);
  const pictures = '\u{1F469}\u200D\u{1F4BB} \u2764\uFE0F 1\uFE0F\u20E3 \u{1F469}\u200D\u2764\uFE0F\u200D\u{1F468}';
  assert.deepEqual(showHidden(pictures), { text: pictures, count: 0 });
  box.put('notes.md', 'one\r\ntwo\nthree\r\n');
  const mixed = box.m.copyReview(ID, { path: 'notes.md' }).file;
  assert.deepEqual([mixed.hidden, mixed.endings], [0, true]);
});

test('review: a choice that would take another file away is refused and names it', (t) => {
  const box = sandbox(t);
  rmSync(join(box.copy, 'old.txt'));
  mkdirSync(join(box.copy, 'old.txt'));
  box.put('old.txt/inner.txt', 'x\n');
  rmSync(join(box.copy, 'src'), { recursive: true });
  box.put('src', 'now a file\n');
  assert.throws(() => box.m.bringBack(ID, { paths: ['old.txt/inner.txt'] }), (e) => e.code === 'copy_goes_together' && e.status === 409 && /old\.txt/.test(e.message));
  assert.throws(() => box.m.bringBack(ID, { paths: ['src'] }), (e) => e.code === 'copy_goes_together' && /src\/app\.js/.test(e.message));
  assert.equal(box.mine('old.txt'), 'old\n');
  assert.equal(box.m.bringBack(ID, { paths: ['old.txt', 'old.txt/inner.txt'] }).brought, 2, 'chosen together they land');
  assert.equal(box.mine('old.txt/inner.txt'), 'x\n');
});

test('review: the choices made survive a look elsewhere, for the version they were made on', () => {
  const file = { path: 'a.js', version: 'v1' };
  const back = readChoices(JSON.stringify(decide({}, file, 'leave')));
  assert.equal(choiceOf(back, file), 'leave');
  assert.ok(isStale(back, { ...file, version: 'v2' }), 'not for what the agent wrote since');
  for (const bad of ['', 'nonsense', 'null', '[1]', '{"a.js":{"does":"run","version":"v1"}}', '{"a.js":null}']) assert.deepEqual(readChoices(bad), {}, bad);
});
