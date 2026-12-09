import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { writeLatestAudit } from '../core/audit/audit.mjs';
import { acceptProposal, revertProposal } from '../core/proposals/apply.mjs';
import { createProposal } from '../core/proposals/intake.mjs';
import {
  LEGACY_PROPOSAL_SCHEMA, PROPOSAL_SCHEMA, listProposals, proposalBytesHash, proposalContentHash, readProposal, saveProposal,
} from '../core/proposals/store.mjs';
import { contentHash } from '../core/spec/hash.mjs';

// The golden file was recorded by running main (080ab2d, before kind modules) through intake,
// accept and revert for the three kinds: the proposal files at each step and every byte of the
// personal pack. These tests prove the kind modules produce the same bytes and still read /1.
const golden = JSON.parse(readFileSync(new URL('./fixtures/proposals-v1/main-080ab2d.json', import.meta.url), 'utf8'));

function tree(root) {
  const files = {};
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { files[`${relative(root, path).split(sep).join('/')}/`] = null; visit(path); } else files[relative(root, path).split(sep).join('/')] = readFileSync(path, 'utf8');
    }
  };
  visit(root);
  return files;
}

function homeWithPack() {
  const home = mkdtempSync(join(tmpdir(), 'cairn-golden-'));
  for (const [path, text] of Object.entries(golden.initialPack)) {
    if (text === null) mkdirSync(join(home, 'packs', path), { recursive: true });
    else writeFileSync(join(home, 'packs', path), text);
  }
  writeLatestAudit(home, golden.audit);
  return home;
}

const proposalFiles = (home) => Object.fromEntries(readdirSync(join(home, 'proposals')).map((name) => [name.replace(/\.json$/, ''), readFileSync(join(home, 'proposals', name), 'utf8')]));
const at = (day, index) => new Date(`2026-12-0${day}T09:0${index}:00.000Z`);

test('golden: /1 proposal files recorded by main accept and revert to identical bytes, and stay /1 on disk', () => {
  const home = homeWithPack();
  try {
    mkdirSync(join(home, 'proposals'), { recursive: true });
    for (const [id, text] of Object.entries(golden.proposed)) writeFileSync(join(home, 'proposals', `${id}.json`), text);

    // Old files are read and normalised in memory.
    const read = readProposal(home, golden.ids[0]);
    assert.equal(read.schema, LEGACY_PROPOSAL_SCHEMA);
    assert.deepEqual(read.files, [{ path: 'instructions.md', content: read.content }]);
    assert.deepEqual(read.history.map(({ status }) => status), ['proposed']);
    assert.equal(listProposals(home).proposals.length, 3);
    assert.deepEqual(listProposals(home).unreadable, []);

    golden.ids.forEach((id, index) => acceptProposal({ home, id, now: at(2, index) }));
    assert.deepEqual(tree(join(home, 'packs')), golden.afterAccept, 'personal pack bytes after accept equal main');
    assert.deepEqual(proposalFiles(home), golden.accepted, 'the /1 files are saved back in their own shape, identical to main');

    [...golden.ids].reverse().forEach((id, index) => revertProposal({ home, id, now: at(3, index) }));
    assert.deepEqual(tree(join(home, 'packs')), golden.afterRevert, 'personal pack bytes after revert equal main');
    assert.deepEqual(proposalFiles(home), golden.reverted);
    assert.deepEqual(readProposal(home, golden.ids[1]).history.map(({ status }) => status), ['proposed', 'accepted', 'reverted']);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('golden: new /2 proposals with the same content write the same bytes as main (ids aside)', () => {
  const home = homeWithPack();
  try {
    const kinds = golden.kinds;
    const contents = [golden.inputs.RULE, golden.inputs.SKILL, golden.inputs.NOTE];
    const proposals = kinds.map((kind, index) => createProposal({ home, findingId: golden.audit.findings[0].id, kind, content: contents[index], now: new Date(Date.UTC(2026, 11, 1, 11, index * 5)) }).proposal);
    for (const proposal of proposals) {
      assert.equal(proposal.schema, PROPOSAL_SCHEMA);
      assert.match(proposal.contentHash, /^[0-9a-f]{64}$/);
      assert.equal(proposal.contentHash, proposalContentHash(proposal.files, proposal.config));
      assert.equal(proposal.bytesHash, proposalBytesHash(proposal.files, proposal.config));
      assert.deepEqual(proposal.history.map(({ status }) => status), ['proposed']);
    }
    // The stored /2 file holds files[], not the derived content.
    const stored = JSON.parse(readFileSync(join(home, 'proposals', `${proposals[0].id}.json`), 'utf8'));
    assert.equal('content' in stored, false);
    assert.deepEqual(stored.files.map(({ path }) => path), ['instructions.md']);

    const swap = (value) => proposals.reduce((text, proposal, index) => text.split(proposal.id).join(`<${index}>`), value);
    const goldenSwap = (value) => golden.ids.reduce((text, id, index) => text.split(id).join(`<${index}>`), value);
    const normal = (files, fn) => Object.fromEntries(Object.entries(files).map(([path, text]) => [fn(path), text === null ? null : fn(text)]));

    proposals.forEach(({ id }, index) => acceptProposal({ home, id, now: at(2, index) }));
    assert.deepEqual(normal(tree(join(home, 'packs')), swap), normal(golden.afterAccept, goldenSwap));
    // Accepted /2 records name what was written, as /1 did.
    const accepted = readProposal(home, proposals[1].id);
    assert.deepEqual(accepted.written, [{ file: 'skills/flaky-triage/SKILL.md', operation: 'create-file', directories: ['packs/personal/skills', 'packs/personal/skills/flaky-triage'], hash: accepted.written[0].hash }]);
    [...proposals].reverse().forEach(({ id }, index) => revertProposal({ home, id, now: at(3, index) }));
    assert.deepEqual(tree(join(home, 'packs')), golden.afterRevert);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('canonical contentHash: sorted path, normalised content, spec hash reused; exact bytes guarded separately', () => {
  const files = [{ path: 'b.md', content: 'two\n' }, { path: 'a.md', content: 'one\n' }];
  assert.equal(proposalContentHash(files, []), contentHash(files));
  assert.equal(proposalContentHash(files, []), proposalContentHash([...files].reverse(), []));
  assert.equal(proposalContentHash(files, []), proposalContentHash([{ path: 'a.md', content: '\uFEFFone  \r\n' }, { path: 'b.md', content: 'two' }], []));
  assert.notEqual(proposalContentHash(files, []), proposalContentHash([{ path: 'a.md', content: 'one\n' }, { path: 'c.md', content: 'two\n' }], []));
  // Config changes are virtual files `config:<key>` with canonical JSON (sorted keys).
  const config = [{ key: 'test.a', value: { y: 1, x: [1, 2] } }];
  assert.equal(proposalContentHash([], config), contentHash([{ path: 'config:test.a', content: '{"x":[1,2],"y":1}' }]));
  assert.equal(proposalContentHash([], config), proposalContentHash([], [{ key: 'test.a', value: { x: [1, 2], y: 1 } }]));
  assert.notEqual(proposalBytesHash([{ path: 'a.md', content: 'one\n' }], []), proposalBytesHash([{ path: 'a.md', content: 'one \n' }], []));
});

test('a trailing-space edit that the canonical hash ignores is still caught by the exact-bytes hash', () => {
  const home = homeWithPack();
  try {
    const { proposal } = createProposal({ home, findingId: golden.audit.findings[0].id, kind: 'instruction-add', content: '- rule one\n- rule two\n' });
    const tampered = { ...proposal, files: [{ path: 'instructions.md', content: '- rule one  \n- rule two\n' }] };
    assert.equal(proposalContentHash(tampered.files, []), proposal.contentHash, 'the canonical hash does not see it');
    saveProposal(home, tampered);
    assert.throws(() => acceptProposal({ home, id: proposal.id }), /content changed since intake \(hash mismatch \(bytes\)\)/);
    assert.equal(readdirSync(join(home, 'packs', 'personal')).includes('instructions.md'), true);
    assert.equal(readFileSync(join(home, 'packs', 'personal', 'instructions.md'), 'utf8'), golden.inputs.OWN, 'nothing was written');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('unknown schemas, mismatched ids and bad file paths are listed as unreadable, never read', () => {
  const home = homeWithPack();
  try {
    const { proposal } = createProposal({ home, findingId: golden.audit.findings[0].id, kind: 'note', content: 'a note' });
    const stored = JSON.parse(readFileSync(join(home, 'proposals', `${proposal.id}.json`), 'utf8'));
    const write = (name, value) => writeFileSync(join(home, 'proposals', name), JSON.stringify(value));
    write('20261201110000-00000001.json', { ...stored, schema: 'cairn.proposal/3', id: '20261201110000-00000001' });
    write('20261201110000-00000002.json', { ...stored, id: '20261201110000-00000003' });
    write('20261201110000-00000004.json', { ...stored, id: '20261201110000-00000004', files: [{ path: '../escape.md', content: 'x' }] });
    write('20261201110000-00000005.json', { ...stored, id: '20261201110000-00000005', files: [{ path: 'a.md', content: 'x' }, { path: 'a.md', content: 'y' }] });
    const { proposals, unreadable } = listProposals(home);
    assert.deepEqual(proposals.map(({ id }) => id), [proposal.id]);
    assert.deepEqual(unreadable, ['20261201110000-00000001.json', '20261201110000-00000002.json', '20261201110000-00000004.json', '20261201110000-00000005.json']);
    assert.throws(() => readProposal(home, '20261201110000-00000001'), /Unsupported proposal schema: cairn.proposal\/3/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
