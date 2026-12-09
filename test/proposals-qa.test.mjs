import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { main } from '../cli/bin/cairn.mjs';
import { writeLatestAudit } from '../core/audit/audit.mjs';
import { acceptProposal, revertProposal } from '../core/proposals/apply.mjs';
import { createProposal } from '../core/proposals/intake.mjs';
import { previewProposal } from '../core/proposals/preview.mjs';
import { readProposal, recordHash } from '../core/proposals/store.mjs';
import { registerTestKinds } from './fixtures/proposals-v1/test-kinds.mjs';

// QA findings on slice V1: forged records, secret leaks, same-file entries, trusted-from-disk fields.
const FINDING = 'unused-0123456789';
const TOKEN = `ghp_${'A1b2C3d4E5'.repeat(4)}`;
const REDACTED = '[redacted: looks like a secret]';
let unregister;
before(() => { unregister = registerTestKinds(); });
after(() => unregister());

async function capture(action) {
  const lines = [];
  const original = [console.log, console.error];
  console.log = (...parts) => lines.push(parts.join(' '));
  console.error = (...parts) => lines.push(parts.join(' '));
  try {
    return { code: await action(), output: lines.join('\n') };
  } finally {
    [console.log, console.error] = original;
  }
}

function world(config) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-qa-'));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  if (config !== undefined) writeFileSync(join(home, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  writeLatestAudit(home, { generated: '2026-12-01T10:00:00.000Z', days: 30, findings: [{ id: FINDING, check: 'unused', rule: 'r', severity: 'info', subject: 's', message: 'm', evidence: {} }] });
  const propose = (kind, input) => createProposal({ home, findingId: FINDING, kind, ...input }).proposal;
  const personal = (file) => join(home, 'packs', 'personal', file);
  const file = (id) => join(home, 'proposals', `${id}.json`);
  // Edit the stored record like an attacker (or a bug) would; `rehash` also recomputes the record hash.
  const forge = (id, edit, rehash = false) => {
    const stored = JSON.parse(readFileSync(file(id), 'utf8'));
    edit(stored);
    if (rehash) stored.recordHash = recordHash(stored);
    writeFileSync(file(id), JSON.stringify(stored));
  };
  return { root, home, propose, personal, forge, file, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('1 revert never writes forged bytes: bytes, hash, size, cap, secret and the record hash are all checked', () => {
  const w = world();
  try {
    mkdirSync(w.personal('notes'), { recursive: true });
    const make = (name = 'old.md') => {
      writeFileSync(w.personal(`notes/${name}`), 'genuine\n');
      const proposal = w.propose('test-remove', { files: [{ path: `notes/${name}`, content: `remove ${name}` }] });
      acceptProposal({ home: w.home, id: proposal.id });
      return proposal.id;
    };
    const evil = Buffer.from('evil\n').toString('base64');

    const a = make('a.md');
    w.forge(a, (p) => { p.written[0].bytes = evil; });
    assert.throws(() => revertProposal({ home: w.home, id: a }), /changed since accept/);
    assert.equal(existsSync(w.personal('notes/a.md')), false);

    // The record hash recomputed, the entry hash not: the bytes must still match entry.hash.
    w.forge(a, () => {}, true);
    assert.throws(() => revertProposal({ home: w.home, id: a }), /recorded bytes of notes\/a\.md do not match their hash/);
    // Size mismatch and the cap.
    w.forge(a, (p) => { p.written[0].bytes = Buffer.from('genuine\n').toString('base64'); p.written[0].size = 3; }, true);
    assert.throws(() => revertProposal({ home: w.home, id: a }), /recorded size/);

    // Forged to restore over instructions.md with a consistent hash: the unchanged record hash catches it.
    const b = make('b.md');
    w.forge(b, (p) => { p.written[0].file = 'instructions.md'; p.written[0].bytes = evil; p.written[0].size = 5; p.written[0].hash = recordHashOfBytes(evil); });
    assert.throws(() => revertProposal({ home: w.home, id: b }), /changed since accept/);
    assert.equal(existsSync(w.personal('instructions.md')), false);

    // Even with a recomputed record hash, a secret in the restored bytes is refused.
    const secret = Buffer.from(`token ${TOKEN}\n`);
    w.forge(b, (p) => { Object.assign(p.written[0], { file: 'notes/b.md', bytes: secret.toString('base64'), size: secret.length, hash: recordHashOfBytes(secret.toString('base64')) }); }, true);
    assert.throws(() => revertProposal({ home: w.home, id: b }), (error) => /looks like it contains a secret/.test(error.message) && !error.message.includes(TOKEN));
    assert.equal(existsSync(w.personal('notes/b.md')), false);

    // Apply refuses to record the bytes of a file that holds a secret.
    writeFileSync(w.personal('notes/s.md'), `token ${TOKEN}\n`);
    const s = w.propose('test-remove', { files: [{ path: 'notes/s.md', content: 'remove s' }] });
    assert.throws(() => acceptProposal({ home: w.home, id: s.id }), (error) => /secret/.test(error.message) && !error.message.includes(TOKEN));
    assert.equal(existsSync(w.personal('notes/s.md')), true);
  } finally { w.cleanup(); }
});
import { createHash } from 'node:crypto';
const recordHashOfBytes = (base64) => createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');

test('1b accepted records carry an integrity hash over written; any edit is refused by revert and shown by preview', () => {
  const w = world();
  try {
    const proposal = w.propose('test-json', { content: '{"a":1}' });
    const { proposal: accepted } = acceptProposal({ home: w.home, id: proposal.id });
    assert.match(accepted.recordHash, /^[0-9a-f]{64}$/);
    assert.equal(accepted.recordHash, recordHash(accepted));
    w.forge(proposal.id, (p) => { p.written[0].directories = ['packs']; });
    assert.throws(() => revertProposal({ home: w.home, id: proposal.id }), /record hash mismatch/);
    assert.match(previewProposal({ home: w.home, id: proposal.id }).blocked, /record hash mismatch/);
    assert.equal(existsSync(w.personal(`data.d/${proposal.id}.json`)), true);
  } finally { w.cleanup(); }
});

test('2 secrets in a config value never reach a descriptor, CLI --json, CLI show or the proposal views', async () => {
  const w = world({ test: { old: `token ${TOKEN}`, deep: { x: 1 } } });
  try {
    const proposal = w.propose('test-config', { files: [], config: [{ key: 'test.old', value: 'fresh' }, { key: 'test.deep', value: { y: 2 } }] });
    const preview = previewProposal({ home: w.home, id: proposal.id });
    assert.equal(preview.changes[0].previous, REDACTED);
    assert.deepEqual(preview.changes[1].previous, { x: 1 });
    assert.ok(!JSON.stringify(preview).includes(TOKEN));
    for (const args of [['show', proposal.id, '--json'], ['show', proposal.id], ['list', '--json'], ['list']]) {
      const result = await capture(() => main(['propose', ...args, '--home', w.home]));
      assert.equal(result.code, 0, result.output);
      assert.ok(!result.output.includes(TOKEN), args.join(' '));
    }
    // A forged accepted record that carries a secret is redacted on every output too.
    w.forge(proposal.id, (p) => { p.status = 'accepted'; p.written = [{ file: 'config.json', root: 'config', operation: 'set-key', key: 'test.old', existed: true, previous: `token ${TOKEN}`, value: 'fresh', hash: 'x', createdParents: [] }]; }, true);
    for (const args of [['show', proposal.id, '--json'], ['list', '--json']]) {
      const result = await capture(() => main(['propose', ...args, '--home', w.home]));
      assert.ok(!result.output.includes(TOKEN), args.join(' '));
    }
  } finally { w.cleanup(); }
});

test('3 two writes to the same file or key in one proposal are refused and rolled back; a forged record with two is refused', () => {
  const w = world({ flag: 0 });
  try {
    const double = w.propose('test-double', { files: [{ path: 'shared.md', content: 'one\n' }] });
    assert.throws(() => acceptProposal({ home: w.home, id: double.id }), /already written by this proposal/);
    assert.equal(existsSync(w.personal('shared.md')), false, 'the first block was rolled back');
    const keys = w.propose('test-double-key', { files: [], config: [{ key: 'flag', value: 5 }] });
    assert.throws(() => acceptProposal({ home: w.home, id: keys.id }), /already written by this proposal/);
    assert.deepEqual(JSON.parse(readFileSync(join(w.home, 'config.json'), 'utf8')), { flag: 0 });

    const one = w.propose('test-json', { content: '{"a":1}' });
    acceptProposal({ home: w.home, id: one.id });
    w.forge(one.id, (p) => { p.written.push({ ...p.written[0] }); }, true);
    assert.throws(() => revertProposal({ home: w.home, id: one.id }), /lists .* twice/);
    assert.equal(existsSync(w.personal(`data.d/${one.id}.json`)), true);
  } finally { w.cleanup(); }
});

test('4 a forged previous value is validated like any config value (JSON, size, secret, parents)', () => {
  const w = world({ flag: 'a' });
  try {
    const proposal = w.propose('test-config', { files: [], config: [{ key: 'flag', value: 'b' }] });
    acceptProposal({ home: w.home, id: proposal.id });
    w.forge(proposal.id, (p) => { p.written[0].previous = `token ${TOKEN}`; }, true);
    assert.throws(() => revertProposal({ home: w.home, id: proposal.id }), (error) => /secret/.test(error.message) && !error.message.includes(TOKEN));
    w.forge(proposal.id, (p) => { p.written[0].previous = 'x'.repeat(70000); }, true);
    assert.throws(() => revertProposal({ home: w.home, id: proposal.id }), /larger than 64 KiB/);
    w.forge(proposal.id, (p) => { p.written[0].previous = 'a'; p.written[0].createdParents = ['vault']; }, true);
    assert.throws(() => revertProposal({ home: w.home, id: proposal.id }), /createdParents/);
    assert.equal(JSON.parse(readFileSync(join(w.home, 'config.json'), 'utf8')).flag, 'b');
  } finally { w.cleanup(); }
});

test('5 protected and checks stored on disk are never trusted: readers recompute them', async () => {
  const w = world();
  try {
    const proposal = w.propose('test-multi', { files: [{ path: 'coordinator/a.md', content: 'x' }] });
    assert.equal(proposal.protected, true);
    w.forge(proposal.id, (p) => { p.protected = false; p.checks = [{ name: 'validate', status: 'pass' }]; });
    const list = await capture(() => main(['propose', 'list', '--json', '--home', w.home]));
    assert.equal(JSON.parse(list.output).proposals[0].protected, true);
    const show = await capture(() => main(['propose', 'show', proposal.id, '--json', '--home', w.home]));
    assert.equal(JSON.parse(show.output).protected, true);
    // And the other way: a stored `true` on a quiet proposal does not stick either.
    const quiet = w.propose('note', { content: 'quiet' });
    w.forge(quiet.id, (p) => { p.protected = true; p.checks = [{ name: 'validate', status: 'fail' }]; });
    const again = JSON.parse((await capture(() => main(['propose', 'show', quiet.id, '--json', '--home', w.home]))).output);
    assert.equal(again.protected, false);
    assert.ok(again.checks.every(({ status }) => status === 'pass'));
  } finally { w.cleanup(); }
});

test('7 friendly Refused errors: reserved names, control characters, NUL keys, a folder at config.json', () => {
  const w = world();
  try {
    for (const path of ['notes/CON.md', 'aux', 'a/nul.txt', 'a/COM1.x', 'a/trailing.', 'a/trailing ', 'a/b\u0001c', 'a/q?.md', 'a/"x".md']) {
      assert.throws(() => w.propose('test-multi', { files: [{ path, content: 'x' }] }), /^Error: Refused: file/, JSON.stringify(path));
    }
    for (const key of ['te\0st', 'test.\u0001', 'flag\n', 5, null]) {
      assert.throws(() => w.propose('test-config', { files: [], config: [{ key, value: 1 }] }), /^Error: Refused: config key/, JSON.stringify(key));
    }
    mkdirSync(join(w.home, 'config.json'));
    const proposal = w.propose('test-config', { files: [], config: [{ key: 'flag', value: 1 }] });
    assert.throws(() => acceptProposal({ home: w.home, id: proposal.id }), /^Error: Refused: config\.json is not a file/);
  } finally { w.cleanup(); }
});

test('8 a failed save after accept keeps the original error even when the rollback fails too', () => {
  const w = world();
  try {
    const proposal = w.propose('test-sabotage', { files: [{ path: 's/a.md', content: 'x' }] });
    let error;
    try { acceptProposal({ home: w.home, id: proposal.id }); } catch (caught) { error = caught; }
    assert.ok(error, 'accept failed');
    assert.match(error.message, /Refused: .* is a link/, 'the original error leads');
    assert.match(error.message, /the rollback failed: .*was edited since accept/);
  } finally { w.cleanup(); }
});

test('9 the descriptor freezes copies: the live proposal and its values stay mutable', () => {
  const w = world({ test: { deep: { x: 1 } } });
  try {
    const proposal = w.propose('test-config', { files: [], config: [{ key: 'test.deep', value: { y: [1] } }] });
    const live = readProposal(w.home, proposal.id);
    const descriptor = previewProposal({ home: w.home, proposal: live });
    assert.ok(Object.isFrozen(descriptor.changes[0].value));
    assert.equal(Object.isFrozen(live.config[0].value), false);
    assert.equal(Object.isFrozen(live.config[0].value.y), false);
    assert.equal(Object.isFrozen(live), false);
    live.config[0].value.y.push(2);
    assert.deepEqual(descriptor.changes[0].value, { y: [1] }, 'the descriptor is a copy');
  } finally { w.cleanup(); }
});

test('10 revert removes only directories that are listed, created for that file, empty and in the pack', () => {
  const w = world();
  try {
    const note = w.propose('note', { content: 'a note' });
    acceptProposal({ home: w.home, id: note.id });
    mkdirSync(w.personal('keep-empty'), { recursive: true });
    mkdirSync(join(w.home, 'proposals', 'empty-sibling'), { recursive: true });
    for (const directories of [['packs/personal/keep-empty'], ['proposals/empty-sibling'], ['.'], ['packs/personal/notes/../keep-empty']]) {
      w.forge(note.id, (p) => { p.written[0].directories = directories; }, true);
      assert.throws(() => revertProposal({ home: w.home, id: note.id }), /Refused: .*director/, JSON.stringify(directories));
      assert.equal(existsSync(w.personal('keep-empty')), true);
      assert.equal(existsSync(w.personal(`notes/${note.id}.md`)), true, 'nothing was removed');
    }
  } finally { w.cleanup(); }
});

test('12 a proposal whose preview throws is blocked, and accept refuses it too', () => {
  const w = world();
  try {
    const proposal = w.propose('test-nopreview', { files: [{ path: 'p/a.md', content: 'x' }] });
    assert.match(previewProposal({ home: w.home, id: proposal.id }).blocked, /cannot describe itself/);
    assert.throws(() => acceptProposal({ home: w.home, id: proposal.id }), /Refused: .*cannot describe itself/);
    assert.equal(existsSync(w.personal('p')), false);
    assert.equal(readProposal(w.home, proposal.id).status, 'proposed');
  } finally { w.cleanup(); }
});
