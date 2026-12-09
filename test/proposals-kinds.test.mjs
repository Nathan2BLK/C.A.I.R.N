import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { writeLatestAudit } from '../core/audit/audit.mjs';
import { acceptProposal, rejectProposal, revertProposal } from '../core/proposals/apply.mjs';
import { createProposal } from '../core/proposals/intake.mjs';
import { assertKindModule, getKind, kindNames, registerKind, unregisterKind } from '../core/proposals/kinds/index.mjs';
import { previewProposal } from '../core/proposals/preview.mjs';
import { listProposals, readProposal, recordHash, saveProposal } from '../core/proposals/store.mjs';
import {
  ALL, configKind, jsonKind, multiKind, registerTestKinds,
} from './fixtures/proposals-v1/test-kinds.mjs';

// A tiny internal test kind per root proves the registry, the config write root and every
// refusal path end to end, without adding a real kind.
const link = (target, path) => symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
const TOKEN = `ghp_${'A1b2C3d4E5'.repeat(4)}`;
const FINDING = 'unused-0123456789';
let unregister;
before(() => { unregister = registerTestKinds(); });
after(() => unregister());

function world(config) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-kinds-'));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  if (config !== undefined) writeFileSync(join(home, 'config.json'), typeof config === 'string' ? config : `${JSON.stringify(config, null, 2)}\n`);
  writeLatestAudit(home, { generated: '2026-12-01T10:00:00.000Z', days: 30, findings: [{ id: FINDING, check: 'unused', rule: 'unused-skill', severity: 'info', subject: 's', message: 'm', evidence: {} }] });
  const propose = (kind, input) => createProposal({ home, findingId: FINDING, kind, ...input }).proposal;
  const configPath = join(home, 'config.json');
  const readConfig = () => JSON.parse(readFileSync(configPath, 'utf8'));
  const personal = (file) => join(home, 'packs', 'personal', file);
  return { root, home, propose, configPath, readConfig, personal, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('registry: built-in kinds and the test kinds are registered; modules are checked on registration', () => {
  assert.deepEqual(kindNames().slice(0, 3), ['instruction-add', 'skill-add', 'note']);
  for (const mod of ALL) assert.equal(getKind(mod.kind), mod);
  assert.throws(() => getKind('nope'), /Refused: unknown kind "nope" \(expected instruction-add, skill-add, note, /);
  assert.throws(() => registerKind(jsonKind), /already registered/);
  assert.throws(() => unregisterKind('note'), /built in/);
  const base = { kind: 'ok-kind', title: 'x', writeRoot: 'personal', validate() {}, preview() {}, apply() {}, revert() {} };
  assert.doesNotThrow(() => assertKindModule(base));
  assert.throws(() => assertKindModule({ ...base, kind: 'Bad Name' }), /Invalid kind name/);
  assert.throws(() => assertKindModule({ ...base, writeRoot: 'vault' }), /needs writeRoot personal or config/);
  assert.throws(() => assertKindModule({ ...base, apply: undefined }), /needs a apply function/);
  assert.throws(() => assertKindModule({ ...base, configKeys: ['flag'] }), /cannot declare configKeys/);
  assert.throws(() => assertKindModule({ ...base, writeRoot: 'config' }), /must declare configKeys/);
  for (const pattern of ['*', '', 'a..b', 'a.__proto__', 'a b', 'a.*.']) {
    assert.throws(() => assertKindModule({ ...base, writeRoot: 'config', configKeys: [pattern] }), /Invalid config key pattern/, pattern);
  }
});

test('personal JSON kind: one file per proposal, accept, revert, only the proposal file goes', () => {
  const w = world();
  try {
    const one = w.propose('test-json', { content: '{"name":"one"}' });
    const two = w.propose('test-json', { content: '{"name":"two"}' });
    assert.deepEqual(one.files.map(({ path }) => path), [`data.d/${one.id}.json`]);
    acceptProposal({ home: w.home, id: one.id });
    acceptProposal({ home: w.home, id: two.id });
    assert.deepEqual(readdirSync(w.personal('data.d')).sort(), [`${one.id}.json`, `${two.id}.json`].sort());
    assert.equal(readFileSync(w.personal(`data.d/${one.id}.json`), 'utf8'), '{"name":"one"}\n');
    revertProposal({ home: w.home, id: one.id });
    assert.deepEqual(readdirSync(w.personal('data.d')), [`${two.id}.json`]);
    writeFileSync(w.personal(`data.d/${two.id}.json`), '{"name":"edited"}');
    assert.throws(() => revertProposal({ home: w.home, id: two.id }), /edited since accept/);
    assert.equal(readProposal(w.home, two.id).status, 'accepted');
    assert.throws(() => w.propose('test-json', { content: 'not json' }), /not valid JSON/);
    assert.throws(() => w.propose('test-json', { content: '{"name":"two"}' }), /already accepted/);
  } finally { w.cleanup(); }
});

test('config root: accept records the previous value, revert restores it, parents accept created go away', () => {
  const w = world({ vault: 'keep-me', packs: ['team'], test: { existing: { a: 1 } } });
  try {
    const before = readFileSync(w.configPath, 'utf8');
    const proposal = w.propose('test-config', { files: [], config: [{ key: 'flag', value: true }, { key: 'test.existing', value: { a: 2 } }, { key: 'test.fresh', value: ['x'] }] });
    assert.equal(proposal.files.length, 0);
    assert.deepEqual(readFileSync(w.configPath, 'utf8'), before, 'intake writes nothing');
    const { proposal: accepted, root } = acceptProposal({ home: w.home, id: proposal.id });
    assert.equal(root, w.configPath);
    assert.deepEqual(w.readConfig(), { vault: 'keep-me', packs: ['team'], test: { existing: { a: 2 }, fresh: ['x'] }, flag: true });
    assert.deepEqual(accepted.written.map(({ key, operation, existed, previous, root: where }) => ({ key, operation, existed, previous, where })), [
      { key: 'flag', operation: 'set-key', existed: false, previous: null, where: 'config' },
      { key: 'test.existing', operation: 'set-key', existed: true, previous: { a: 1 }, where: 'config' },
      { key: 'test.fresh', operation: 'set-key', existed: false, previous: null, where: 'config' },
    ]);
    const { proposal: reverted } = revertProposal({ home: w.home, id: proposal.id });
    assert.deepEqual(w.readConfig(), { vault: 'keep-me', packs: ['team'], test: { existing: { a: 1 } } });
    assert.deepEqual(reverted.restored.map(({ key, result }) => `${key}:${result}`), ['test.fresh:removed', 'test.existing:restored', 'flag:removed']);
    assert.deepEqual(reverted.history.map(({ status }) => status), ['proposed', 'accepted', 'reverted']);
  } finally { w.cleanup(); }
});

test('config root: parent objects accept created are removed; a missing config.json is created and kept valid', () => {
  const w = world();
  try {
    const proposal = w.propose('test-config', { files: [], config: [{ key: 'test.deep', value: 1 }] });
    acceptProposal({ home: w.home, id: proposal.id });
    assert.deepEqual(w.readConfig(), { test: { deep: 1 } });
    revertProposal({ home: w.home, id: proposal.id });
    assert.deepEqual(w.readConfig(), {}, 'the empty object accept created is removed');
  } finally { w.cleanup(); }
});

test('config root: revert is refused, and nothing changes, when a key changed or vanished since accept', () => {
  const w = world({ packs: ['team'] });
  try {
    const proposal = w.propose('test-config', { files: [], config: [{ key: 'flag', value: true }, { key: 'test.a', value: 'one' }] });
    acceptProposal({ home: w.home, id: proposal.id });
    writeFileSync(w.configPath, JSON.stringify({ ...w.readConfig(), flag: false }));
    const edited = readFileSync(w.configPath, 'utf8');
    assert.throws(() => revertProposal({ home: w.home, id: proposal.id }), /config key "flag" changed since accept/);
    assert.equal(readFileSync(w.configPath, 'utf8'), edited, 'the other key was not touched either');
    assert.equal(readProposal(w.home, proposal.id).status, 'accepted');
    const config = w.readConfig();
    config.flag = true;
    delete config.test;
    writeFileSync(w.configPath, JSON.stringify(config));
    // test.a was created by accept and is gone: nothing to undo there; flag is back to what accept wrote.
    const { proposal: reverted } = revertProposal({ home: w.home, id: proposal.id });
    assert.deepEqual(reverted.restored.map(({ key, result }) => `${key}:${result}`), ['test.a:already-absent', 'flag:removed']);

    const previous = w.propose('test-config', { files: [], config: [{ key: 'flag', value: 'again' }] });
    writeFileSync(w.configPath, JSON.stringify({ flag: 'old' }));
    acceptProposal({ home: w.home, id: previous.id });
    writeFileSync(w.configPath, '{}');
    assert.throws(() => revertProposal({ home: w.home, id: previous.id }), /was removed since accept/);
  } finally { w.cleanup(); }
});

test('config root: unset records the removed value and revert puts it back', () => {
  const w = world({ flag: { keep: [1, 2] } });
  try {
    const proposal = w.propose('test-config', { files: [], config: [{ key: 'flag', value: null }] });
    assert.deepEqual(proposal.config, [{ key: 'flag', value: null }]);
    // value null is an unset for this test kind
    acceptProposal({ home: w.home, id: proposal.id });
    assert.deepEqual(w.readConfig(), {});
    writeFileSync(w.configPath, JSON.stringify({ flag: 'back' }));
    assert.throws(() => revertProposal({ home: w.home, id: proposal.id }), /was set again since accept/);
    writeFileSync(w.configPath, '{}');
    revertProposal({ home: w.home, id: proposal.id });
    assert.deepEqual(w.readConfig(), { flag: { keep: [1, 2] } });
  } finally { w.cleanup(); }
});

test('config allowlist: other keys, odd key paths and prototype keys are refused at intake, accept and by the kind itself', () => {
  const w = world({ vault: 'mine' });
  try {
    for (const key of ['vault', 'packs', 'test', 'test.a.b', 'flag.x', '__proto__', 'test.__proto__', 'test.constructor', 'test..a', 'test.a b', '']) {
      assert.throws(() => w.propose('test-config', { files: [], config: [{ key, value: 1 }] }), /Refused: config key/, `intake ${JSON.stringify(key)}`);
    }
    assert.throws(() => w.propose('test-config', { files: [], config: [{ key: 'test.a', value: 1 }, { key: 'test.a', value: 2 }] }), /overlap/);
    assert.throws(() => w.propose('test-config', { files: [], config: [{ key: 'flag', value: 1 }, { key: 'flag', value: 1 }] }), /overlap/);
    assert.throws(() => w.propose('test-config', { files: [{ path: 'x.md', content: 'x' }], config: [{ key: 'flag', value: 1 }] }), /cannot carry files/);
    assert.throws(() => w.propose('test-config', { files: [], config: [] }), /changes at least one key/);
    assert.throws(() => w.propose('test-config', { files: [], config: [{ key: 'test.a', value: { a: { b: { c: { d: { e: { f: { g: { h: { i: 1 } } } } } } } } } }] }), /nested deeper/);
    assert.throws(() => w.propose('test-config', { files: [], config: [{ key: 'test.a', value: 'x'.repeat(70000) }] }), /larger than 64 KiB/);

    // A proposal file edited by hand to an allowlisted-looking key list is checked again at accept (and by hash).
    const ok = w.propose('test-config', { files: [], config: [{ key: 'flag', value: true }] });
    const stored = JSON.parse(readFileSync(join(w.home, 'proposals', `${ok.id}.json`), 'utf8'));
    writeFileSync(join(w.home, 'proposals', `${ok.id}.json`), JSON.stringify({ ...stored, config: [{ key: 'vault', value: 'x' }] }));
    assert.throws(() => acceptProposal({ home: w.home, id: ok.id }), /content changed since intake/);

    // A kind that tries a key outside its allowlist, or the wrong root, is refused by the context.
    const escape = w.propose('test-escape', { files: [], config: [{ key: 'flag', value: 1 }] });
    assert.throws(() => acceptProposal({ home: w.home, id: escape.id }), /config key "vault" is not in the allowlist of kind test-escape/);
    const wrong = w.propose('test-wrong-root', { files: [{ path: 'wrong.md', content: 'x' }] });
    assert.throws(() => acceptProposal({ home: w.home, id: wrong.id }), /writes to the personal root, not the config root/);
    assert.deepEqual(JSON.parse(readFileSync(w.configPath, 'utf8')), { vault: 'mine' });
    // A personal kind cannot carry config changes, a config kind cannot write files.
    assert.throws(() => w.propose('test-multi', { files: [{ path: 'a.md', content: 'x' }], config: [{ key: 'flag', value: 1 }] }), /writes to the personal root and cannot change config key/);
  } finally { w.cleanup(); }
});

test('config root: a forged accepted record cannot make revert touch a key outside the allowlist, or a kind that is gone', () => {
  const w = world({ flag: 1 });
  try {
    const proposal = w.propose('test-config', { files: [], config: [{ key: 'flag', value: 2 }] });
    const { proposal: accepted } = acceptProposal({ home: w.home, id: proposal.id });
    const forged = { ...accepted, written: [{ ...accepted.written[0], key: 'vault', existed: false, hash: accepted.written[0].hash }] };
    saveProposal(w.home, { ...forged, recordHash: recordHash(forged) });
    assert.throws(() => revertProposal({ home: w.home, id: proposal.id }), /config key "vault" is not in the allowlist/);
    saveProposal(w.home, accepted);
    unregisterKind('test-config');
    try {
      assert.throws(() => revertProposal({ home: w.home, id: proposal.id }), /is not installed, so the config key "flag" cannot be checked/);
    } finally { registerKind(configKind); }
    assert.deepEqual(revertProposal({ home: w.home, id: proposal.id }).proposal.restored.map(({ result }) => result), ['restored']);
    assert.deepEqual(w.readConfig(), { flag: 1 });
  } finally { w.cleanup(); }
});

test('secret scan: file content, config values, the previous config value and the reason are refused without echoing', () => {
  const w = world({ test: { old: `token ${TOKEN}` } });
  try {
    for (const attempt of [
      () => w.propose('test-json', { content: `{"k":"${TOKEN}"}` }),
      () => w.propose('test-multi', { files: [{ path: 'a.md', content: 'fine' }, { path: 'b.md', content: `x ${TOKEN}` }] }),
      () => w.propose('test-config', { files: [], config: [{ key: 'test.new', value: { token: TOKEN } }] }),
    ]) {
      assert.throws(attempt, (error) => /looks like it contains a secret/.test(error.message) && !error.message.includes(TOKEN));
    }
    assert.throws(() => w.propose('test-multi', { files: [{ path: 'b.md', content: `x ${TOKEN}` }, { path: 'a.md', content: 'fine' }] }), /content of b\.md looks like it contains a secret/);
    // The existing value of a key holds a secret: Cairn will not copy it into a proposal record.
    const proposal = w.propose('test-config', { files: [], config: [{ key: 'test.old', value: 'fresh' }] });
    assert.throws(() => acceptProposal({ home: w.home, id: proposal.id }), (error) => /the current value of config key test\.old looks like it contains a secret/.test(error.message) && !error.message.includes(TOKEN));
    assert.equal(readConfigText(w), `${JSON.stringify({ test: { old: `token ${TOKEN}` } }, null, 2)}\n`);
    assert.equal(readProposal(w.home, proposal.id).status, 'proposed');
    assert.throws(() => rejectProposal({ home: w.home, id: proposal.id, reason: `see ${TOKEN}` }), /secret/);
    assert.equal(listProposals(w.home).proposals.length, 1);
  } finally { w.cleanup(); }
});
const readConfigText = (w) => readFileSync(w.configPath, 'utf8');

test('links: config.json, the personal pack and the proposals folder are never written through', () => {
  const w = world();
  try {
    const outside = join(w.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'config.json'), '{"flag":0}');
    const proposal = w.propose('test-config', { files: [], config: [{ key: 'flag', value: true }] });
    link(outside, join(w.home, 'cfg'));
    // config.json as a link to a file elsewhere (a directory junction stands in on Windows).
    rmSync(join(w.home, 'cfg'), { recursive: true });
    if (process.platform === 'win32') {
      // A file symlink needs privileges on Windows; a junction at config.json is a link too.
      mkdirSync(join(outside, 'cfgdir'));
      link(join(outside, 'cfgdir'), join(w.home, 'config.json'));
    } else {
      symlinkSync(join(outside, 'config.json'), join(w.home, 'config.json'));
    }
    assert.throws(() => acceptProposal({ home: w.home, id: proposal.id }), /Refused: .* is a link/);
    assert.equal(readFileSync(join(outside, 'config.json'), 'utf8'), '{"flag":0}');
    assert.equal(readProposal(w.home, proposal.id).status, 'proposed');

    const data = w.propose('test-json', { content: '{"a":1}' });
    mkdirSync(join(w.home, 'packs', 'personal'), { recursive: true });
    link(outside, join(w.personal('data.d')));
    assert.throws(() => acceptProposal({ home: w.home, id: data.id }), /Refused: .* is a link/);
    assert.equal(existsSync(join(outside, `${data.id}.json`)), false);
  } finally { w.cleanup(); }
});

test('multi-file accept is all or nothing: a failure on the second file rolls the first one back', () => {
  const w = world();
  try {
    const proposal = w.propose('test-multi', { files: [{ path: 'one/a.md', content: 'A\n' }, { path: 'two/b.md', content: 'B\n' }] });
    mkdirSync(w.personal('two'), { recursive: true });
    writeFileSync(w.personal('two/b.md'), 'already here');
    assert.throws(() => acceptProposal({ home: w.home, id: proposal.id }), /two\/b\.md already exists/);
    assert.equal(existsSync(w.personal('one')), false, 'the first file and its folder were removed again');
    assert.equal(readFileSync(w.personal('two/b.md'), 'utf8'), 'already here');
    assert.equal(readProposal(w.home, proposal.id).status, 'proposed');
    rmSync(w.personal('two/b.md'));
    acceptProposal({ home: w.home, id: proposal.id });
    assert.deepEqual([readFileSync(w.personal('one/a.md'), 'utf8'), readFileSync(w.personal('two/b.md'), 'utf8')], ['A\n', 'B\n']);
    writeFileSync(w.personal('one/a.md'), 'edited');
    assert.throws(() => revertProposal({ home: w.home, id: proposal.id }), /one\/a\.md was edited since accept/);
    assert.equal(existsSync(w.personal('two/b.md')), true, 'revert refused before touching any file');
    writeFileSync(w.personal('one/a.md'), 'A\n');
    revertProposal({ home: w.home, id: proposal.id });
    assert.equal(existsSync(w.personal('one')) || existsSync(w.personal('two/b.md')), false);
  } finally { w.cleanup(); }
});

test('a kind that reports writes it did not make through its context is refused and rolled back', () => {
  const w = world();
  try {
    const proposal = w.propose('test-forge', { files: [{ path: 'f/a.md', content: 'A\n' }] });
    assert.throws(() => acceptProposal({ home: w.home, id: proposal.id }), /reported writes that do not match/);
    assert.equal(existsSync(w.personal('f')), false);
    assert.equal(readProposal(w.home, proposal.id).status, 'proposed');
  } finally { w.cleanup(); }
});

test('file paths: absolute, parent, colon, backslash and duplicate paths are refused at intake', () => {
  const w = world();
  try {
    for (const path of ['/abs.md', '../up.md', 'a/../b.md', 'C:/x.md', 'a\\b.md', 'a//b.md', './a.md', '', 'config:flag']) {
      assert.throws(() => w.propose('test-multi', { files: [{ path, content: 'x' }] }), /Refused: file/, JSON.stringify(path));
    }
    assert.throws(() => w.propose('test-multi', { files: [{ path: 'a.md', content: 'x' }, { path: 'a.md', content: 'y' }] }), /same file twice/);
    assert.throws(() => w.propose('test-multi', { files: [{ path: 'a.md', content: ' \n' }] }), /the draft is empty/);
    assert.throws(() => w.propose('test-multi', { files: [{ path: 'a.md', content: 'x' }, { path: 'b.md', content: '\n' }] }), /b\.md is empty/);
    assert.throws(() => w.propose('test-multi', { files: [{ path: 'a.md', content: '<!-- proposal:x -->' }] }), /proposal marker/);
    assert.throws(() => w.propose('test-multi', { files: [{ path: 'a.md', content: 'x\0y' }] }), /NUL byte/);
    assert.throws(() => w.propose('test-multi', {}), /needs content or files/);
    assert.throws(() => w.propose('test-multi', { content: 'x' }), /cannot be drafted from one file/);
    assert.throws(() => w.propose('test-multi', { files: [] }), /no files and no config/);
    // Escapes through the context itself (a kind that skips path checks) stay inside the personal pack.
    const forged = w.propose('test-multi', { files: [{ path: 'safe.md', content: 'x' }] });
    const stored = JSON.parse(readFileSync(join(w.home, 'proposals', `${forged.id}.json`), 'utf8'));
    writeFileSync(join(w.home, 'proposals', `${forged.id}.json`), JSON.stringify({ ...stored, files: [{ path: '../../escape.md', content: 'x' }] }));
    assert.equal(listProposals(w.home).unreadable.length, 1, 'a stored path outside the pack makes the file unreadable');
  } finally { w.cleanup(); }
});

test('remove-file records the removed bytes; revert restores them exactly and refuses when something else is there', () => {
  const w = world();
  try {
    mkdirSync(w.personal('notes'), { recursive: true });
    const bytes = Buffer.from([0x68, 0x69, 0xff, 0xfe, 0x00, 0x0d, 0x0a, 0x80]);
    writeFileSync(w.personal('notes/old.md'), bytes);
    const proposal = w.propose('test-remove', { files: [{ path: 'notes/old.md', content: 'remove this note' }] });
    const { proposal: accepted } = acceptProposal({ home: w.home, id: proposal.id });
    assert.equal(existsSync(w.personal('notes/old.md')), false);
    assert.equal(accepted.written[0].bytes, bytes.toString('base64'));
    assert.equal(accepted.written[0].size, bytes.length);
    writeFileSync(w.personal('notes/old.md'), 'someone else');
    assert.throws(() => revertProposal({ home: w.home, id: proposal.id }), /exists again with other content/);
    rmSync(w.personal('notes/old.md'));
    revertProposal({ home: w.home, id: proposal.id });
    assert.deepEqual(readFileSync(w.personal('notes/old.md')), bytes);
    assert.deepEqual(readProposal(w.home, proposal.id).restored, [{ file: 'notes/old.md', result: 'restored' }]);

    // Missing target, a folder, and a file too large to record are refused at accept.
    const missing = w.propose('test-remove', { files: [{ path: 'notes/none.md', content: 'remove' }] });
    assert.throws(() => acceptProposal({ home: w.home, id: missing.id }), /notes\/none\.md does not exist/);
    mkdirSync(w.personal('notes/dir'));
    const folder = w.propose('test-remove', { files: [{ path: 'notes/dir', content: 'remove' }] });
    assert.throws(() => acceptProposal({ home: w.home, id: folder.id }), /not a regular file/);
    writeFileSync(w.personal('notes/big.md'), Buffer.alloc(300 * 1024, 97));
    const big = w.propose('test-remove', { files: [{ path: 'notes/big.md', content: 'remove' }] });
    assert.throws(() => acceptProposal({ home: w.home, id: big.id }), /larger than 256 KiB/);
    assert.equal(existsSync(w.personal('notes/big.md')), true);
  } finally { w.cleanup(); }
});

test('revert still works for a personal kind whose module is gone (the record says what to undo)', () => {
  const w = world();
  try {
    const proposal = w.propose('test-json', { content: '{"a":1}' });
    acceptProposal({ home: w.home, id: proposal.id });
    unregisterKind('test-json');
    try {
      assert.throws(() => acceptProposal({ home: w.home, id: proposal.id }), /only a proposed proposal can be accepted/);
      revertProposal({ home: w.home, id: proposal.id });
    } finally { registerKind(jsonKind); }
    assert.equal(existsSync(w.personal(`data.d/${proposal.id}.json`)), false);
    const gone = w.propose('test-json', { content: '{"a":2}' });
    unregisterKind('test-json');
    try {
      assert.throws(() => acceptProposal({ home: w.home, id: gone.id }), /Refused: unknown kind "test-json"/);
    } finally { registerKind(jsonKind); }
  } finally { w.cleanup(); }
});

test('status history records every decision with its time and reason', () => {
  const w = world();
  try {
    const a = w.propose('test-json', { content: '{"a":1}', now: new Date('2026-12-05T10:00:00.000Z') });
    rejectProposal({ home: w.home, id: a.id, reason: 'not now', now: new Date('2026-12-05T11:00:00.000Z') });
    assert.deepEqual(readProposal(w.home, a.id).history, [
      { status: 'proposed', at: '2026-12-05T10:00:00.000Z', reason: null },
      { status: 'rejected', at: '2026-12-05T11:00:00.000Z', reason: 'not now' },
    ]);
    assert.throws(() => revertProposal({ home: w.home, id: a.id }), /only a accepted proposal can be reverted/);
  } finally { w.cleanup(); }
});

test('preview reflects blocked proposals and protected flags computed by the registry', () => {
  const w = world();
  try {
    const loud = w.propose('test-json', { content: '{"loud":true}' });
    assert.equal(loud.protected, true);
    assert.deepEqual(previewProposal({ home: w.home, proposal: loud }).protectedReasons, ['raises the always-loaded budget']);
    const quiet = w.propose('test-json', { content: '{"quiet":true}' });
    assert.equal(quiet.protected, false);
    const coordinator = w.propose('test-multi', { files: [{ path: 'coordinator/x.md', content: 'x' }] });
    assert.equal(readProposal(w.home, coordinator.id).protected, true);
    // Blocked: the same content now collides with an existing file.
    mkdirSync(w.personal('coordinator'), { recursive: true });
    writeFileSync(w.personal('coordinator/x.md'), 'taken');
    const preview = previewProposal({ home: w.home, id: coordinator.id });
    assert.equal(preview.blocked, null, 'multi kind has no collision check of its own');
    const hashBroken = readProposal(w.home, quiet.id);
    const blocked = previewProposal({ home: w.home, proposal: { ...hashBroken, files: [{ path: hashBroken.files[0].path, content: '{"quiet":false}\n' }] } });
    assert.match(blocked.blocked, /content changed since intake/);
    assert.equal(blocked.checks.find(({ name }) => name === 'content-hash').status, 'fail');
    // The two roots never mix in one descriptor.
    const config = previewProposal({ home: w.home, proposal: w.propose('test-config', { files: [], config: [{ key: 'flag', value: 1 }] }) });
    assert.deepEqual(config.touches, { files: [], keys: ['flag'] });
    assert.equal(config.writeRoot, 'config');
  } finally { w.cleanup(); }
});
