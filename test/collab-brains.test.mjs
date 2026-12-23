// Several people, one brain: each has a real clone of one bare repository and writes with Cairn, and every
// push goes through `applyPush`. What must hold in every scenario: every note anyone wrote is there for
// everyone at the end, the brain passes its lint, no file holds a git conflict marker, and a refusal changes
// nothing.
import assert from 'node:assert/strict';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { parseNote } from '../core/brain/frontmatter.mjs';
import { hasConflict } from '../core/brain/merge-note.mjs';
import { applyPull, applyPush } from '../core/brain/sync.mjs';
import { appendBrainNote, setBrainNote } from '../core/brain/write.mjs';
import { git, GOTCHA, push, read, settled, team, write } from './support/collab.mjs';

test('C1 the same day, different notes: both saved without a question, one journal, one log', (t) => {
  const { ana, bo } = team(t);
  write(ana, 'Ana finds a trap', 'A trap that Ana found this morning in the deployment of the shop.');
  write(bo, 'Bo meets a bug', 'Something Bo met in the evening while reading the invoices again.');
  push(ana);
  const result = push(bo);
  assert.deepEqual(result.merge.conflicts, []);
  assert.deepEqual(result.merge.merged.sort(), ['Journal/2026-12-23.md', 'log.md']);
  settled(ana, bo);
  for (const file of ['log.md', 'Journal/2026-12-23.md']) {
    for (const title of ['Ana finds a trap', 'Bo meets a bug']) assert.equal(read(ana, file).split(title).length, 2, `${title} once in ${file}`);
  }
  assert.equal(read(ana, 'Journal/2026-12-23.md').match(/^id: /gm).length, 1);
});

test('C2, C3 one note: two sections merge; the same passage keeps both versions and says who wrote what', (t) => {
  const { ana, bo } = team(t);
  const change = (brain, from, to) => writeFileSync(join(brain.path, GOTCHA), read(brain, GOTCHA).replace(from, to));
  change(ana, '## Cause\n', '## Cause\n\nThe cache is full.\n');
  push(ana);
  change(bo, '## Fix\n', '## Fix\n\nEmpty the cache.\n');
  assert.deepEqual(push(bo).merge.conflicts, []);
  settled(ana, bo);
  assert.match(read(ana, GOTCHA), /The cache is full\.[\s\S]*Empty the cache\./);

  change(ana, 'Empty the cache.', 'Restart the server.');
  push(ana);
  change(bo, 'Empty the cache.', 'Call the hosting company.');
  const { merge } = push(bo);
  assert.deepEqual(merge.conflicts, [{ path: GOTCHA, count: 1 }]);
  settled(ana, bo);
  const text = read(ana, GOTCHA);
  assert.ok(hasConflict(text));
  assert.match(text, /## Fix\n\nRestart the server\.\n/);
  assert.match(text, /### Fix: version of Bo, \d{4}-\d{2}-\d{2}\n\n> Call the hosting company\.\n/);
  // The version before the merge is one step away.
  assert.match(git(bo.path, 'show', `${merge.before}:${GOTCHA}`), /Call the hosting company\.$/m);
  assert.match(git(bo.path, 'log', '-1', '--format=%B'), /To settle[\s\S]*Shared gotcha/);
});

test('C4 deleted or moved by one, edited by the other: the edit is never lost', (t) => {
  const { ana, bo } = team(t);
  write(ana, 'Second trap', 'Another trap, to be moved to a better name by one of the two.');
  push(ana);
  applyPull(bo);
  rmSync(join(ana.path, GOTCHA));
  renameSync(join(ana.path, 'Knowledge/Second trap.md'), join(ana.path, 'Knowledge/A better name.md'));
  push(ana);
  appendBrainNote(bo.path, 'Shared gotcha', { section: 'Fix', text: 'Written by Bo meanwhile.' });
  appendBrainNote(bo.path, 'Second trap', { section: 'Fix', text: 'Also written by Bo.' });
  assert.deepEqual(push(bo).merge.kept, [GOTCHA]);
  settled(ana, bo);
  assert.match(read(ana, GOTCHA), /Written by Bo meanwhile/);
  assert.match(read(ana, 'Knowledge/A better name.md'), /Also written by Bo/);
  assert.equal(existsSync(join(ana.path, 'Knowledge/Second trap.md')), false);
  // The other way round, and a note deleted by one that the other left alone stays deleted.
  rmSync(join(bo.path, 'Knowledge/A better name.md'));
  push(bo);
  write(ana, 'Unrelated', 'A note about something else, so that both sides have a commit.');
  push(ana);
  settled(ana, bo);
  assert.equal(existsSync(join(ana.path, 'Knowledge/A better name.md')), false);
});

test('C5 a note retired by one and edited by the other stays retired', (t) => {
  const { ana, bo } = team(t);
  setBrainNote(ana.path, 'Shared gotcha', ['status=superseded']);
  push(ana);
  appendBrainNote(bo.path, 'Shared gotcha', { section: 'Fix', text: 'One more way out.' });
  push(bo);
  settled(ana, bo);
  assert.equal(parseNote(read(ana, GOTCHA)).props.status, 'superseded');
  assert.match(read(ana, GOTCHA), /One more way out/);
});

test('C6 the same new note made twice: both kept, each with its own id', (t) => {
  const { ana, bo } = team(t);
  write(ana, 'Payment fails', 'Payment fails at midnight when the certificate is renewed.');
  write(bo, 'Payment fails', 'Payments were refused last night, no idea why it happened.');
  push(ana);
  const { merge } = push(bo);
  assert.deepEqual(merge.copies, [{ path: 'Knowledge/Payment fails.md', copy: 'Knowledge/Payment fails (Bo).md' }]);
  settled(ana, bo);
  const ids = ['Knowledge/Payment fails.md', 'Knowledge/Payment fails (Bo).md'].map((file) => parseNote(read(ana, file)).props.id);
  assert.notEqual(ids[0], ids[1]);
  assert.match(read(ana, 'Knowledge/Payment fails (Bo).md'), /no idea why/);
});

test('C7 a note made private by one and edited by the other is private, and is checked before it leaves', (t) => {
  const { ana, bo } = team(t);
  appendBrainNote(ana.path, 'Shared gotcha', { section: 'Fix', text: 'A line from Ana.' });
  push(ana);
  setBrainNote(bo.path, 'Shared gotcha', ['privacy=red', 'classification=restricted']);
  // Anyone can read this remote: the note, private since Bo said so, is not sent.
  const open = () => ({ visibility: 'public' });
  assert.throws(() => applyPush(bo, { visibility: open }), /privacy-red/);
  push(bo);
  settled(ana, bo);
  const { props } = parseNote(read(ana, GOTCHA));
  assert.deepEqual([props.privacy, props.classification], ['red', 'restricted']);
});
