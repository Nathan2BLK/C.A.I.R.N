import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { writeLatestAudit } from '../core/audit/audit.mjs';
import { acceptProposal } from '../core/proposals/apply.mjs';
import {
  CHANGE_KEYS, CHANGE_OPERATIONS, CHECK_KEYS, DESCRIPTOR_KEYS, EFFECT_KEYS, PREVIEW_SCHEMA, TOUCH_KEYS, assertPreviewDescriptor,
} from '../core/proposals/descriptor.mjs';
import { createProposal } from '../core/proposals/intake.mjs';
import { previewProposal } from '../core/proposals/preview.mjs';
import { registerTestKinds } from './fixtures/proposals-v1/test-kinds.mjs';

// Hub screens (V4a) and future kinds (V2, O4) depend on this shape. Changing it needs a new
// PREVIEW_SCHEMA version and a deliberate edit of this file.
const FINDING = 'unused-0123456789';
const NOW = new Date('2026-12-05T10:00:00.000Z');
let unregister;
before(() => { unregister = registerTestKinds(); });
after(() => unregister());

function world() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-contract-'));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), '{"flag":false}\n');
  writeLatestAudit(home, { generated: '2026-12-01T10:00:00.000Z', days: 30, findings: [{ id: FINDING, check: 'unused', rule: 'r', severity: 'info', subject: 's', message: 'm', evidence: {} }] });
  const propose = (kind, input) => createProposal({ home, findingId: FINDING, kind, now: NOW, ...input }).proposal;
  return { home, propose, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('the contract constants are frozen', () => {
  assert.equal(PREVIEW_SCHEMA, 'cairn.proposal-preview/1');
  assert.deepEqual([...DESCRIPTOR_KEYS], ['schema', 'id', 'kind', 'status', 'title', 'summary', 'writeRoot', 'effects', 'changes', 'touches', 'checks', 'blocked', 'protected', 'protectedReasons', 'undo', 'followUp']);
  assert.deepEqual([...EFFECT_KEYS], ['layer', 'writeRoot', 'alwaysLoadedDelta']);
  assert.deepEqual([...CHANGE_KEYS], ['root', 'operation', 'target', 'summary', 'bytes', 'lines', 'previous', 'value']);
  assert.deepEqual([...TOUCH_KEYS], ['files', 'keys']);
  assert.deepEqual([...CHECK_KEYS], ['name', 'status', 'detail']);
  assert.deepEqual([...CHANGE_OPERATIONS], ['create-file', 'append-block', 'remove-file', 'set-key', 'unset-key']);
  for (const list of [DESCRIPTOR_KEYS, EFFECT_KEYS, CHANGE_KEYS, TOUCH_KEYS, CHECK_KEYS, CHANGE_OPERATIONS]) assert.ok(Object.isFrozen(list));
});

test('descriptor of an instruction-add proposal is exactly this (golden shape)', () => {
  const w = world();
  try {
    const proposal = w.propose('instruction-add', { content: '- Say which consumers you checked.\n' });
    assert.deepEqual(previewProposal({ home: w.home, id: proposal.id }), {
      schema: 'cairn.proposal-preview/1',
      id: proposal.id,
      kind: 'instruction-add',
      status: 'proposed',
      title: 'Personal rule',
      summary: 'Add a rule to your personal instructions',
      writeRoot: 'personal',
      effects: { layer: 'personal', writeRoot: 'personal', alwaysLoadedDelta: null },
      changes: [{
        root: 'personal', operation: 'append-block', target: 'instructions.md', summary: 'Append this text as a marked block at the end of instructions.md', bytes: 35, lines: 1, previous: null, value: null,
      }],
      touches: { files: ['instructions.md'], keys: [] },
      checks: [
        { name: 'schema', status: 'pass', detail: 'cairn.proposal/2' },
        { name: 'content-hash', status: 'pass', detail: null },
        { name: 'validate', status: 'pass', detail: null },
      ],
      blocked: null,
      protected: false,
      protectedReasons: [],
      undo: 'Revert removes exactly that block and leaves every other byte of instructions.md as it was; it refuses if the block was edited since.',
      followUp: 'Run `cairn install --apply` to render the personal pack.',
    });
  } finally { w.cleanup(); }
});

test('every kind, on both roots, returns the exact frozen shape, before and after accept', () => {
  const w = world();
  try {
    const proposals = [
      w.propose('instruction-add', { content: '- a rule\n' }),
      w.propose('skill-add', { content: '---\nname: contract-skill\ndescription: "Use when proving the contract."\n---\n\n# Skill\n' }),
      w.propose('note', { content: 'a note' }),
      w.propose('test-json', { content: '{"a":1}' }),
      w.propose('test-multi', { files: [{ path: 'm/a.md', content: 'A' }, { path: 'm/b.md', content: 'B' }] }),
      w.propose('test-config', { files: [], config: [{ key: 'flag', value: true }, { key: 'test.x', value: 1 }] }),
    ];
    for (const proposal of proposals) {
      for (const when of ['proposed', 'accepted']) {
        const descriptor = previewProposal({ home: w.home, id: proposal.id });
        assert.equal(descriptor.status, when);
        assert.deepEqual(Object.keys(descriptor), [...DESCRIPTOR_KEYS], proposal.kind);
        assert.deepEqual(Object.keys(descriptor.effects), [...EFFECT_KEYS]);
        assert.deepEqual(Object.keys(descriptor.touches), [...TOUCH_KEYS]);
        for (const change of descriptor.changes) assert.deepEqual(Object.keys(change), [...CHANGE_KEYS]);
        for (const check of descriptor.checks) assert.deepEqual(Object.keys(check), [...CHECK_KEYS]);
        assert.ok(descriptor.undo.length > 0 && descriptor.summary.length > 0);
        assert.equal(descriptor.blocked, null, `${proposal.kind} ${when}: ${descriptor.blocked}`);
        assert.doesNotThrow(() => assertPreviewDescriptor(JSON.parse(JSON.stringify(descriptor))), 'survives JSON (the hub sends it)');
        if (when === 'proposed') acceptProposal({ home: w.home, id: proposal.id });
      }
    }
    const config = previewProposal({ home: w.home, id: proposals[5].id });
    assert.deepEqual(config.changes.map(({ root, operation, target, previous, value }) => ({ root, operation, target, previous, value })), [
      { root: 'config', operation: 'set-key', target: 'flag', previous: true, value: true },
      { root: 'config', operation: 'set-key', target: 'test.x', previous: 1, value: 1 },
    ], 'after accept the descriptor reads the current values');
    assert.deepEqual(config.effects, { layer: 'config', writeRoot: 'config', alwaysLoadedDelta: null });
  } finally { w.cleanup(); }
});

test('the descriptor is deeply frozen and protected is computed, never authored', () => {
  const w = world();
  try {
    const proposal = w.propose('test-json', { content: '{"loud":true}' });
    const descriptor = previewProposal({ home: w.home, id: proposal.id });
    assert.ok(Object.isFrozen(descriptor) && Object.isFrozen(descriptor.changes) && Object.isFrozen(descriptor.changes[0]) && Object.isFrozen(descriptor.effects.alwaysLoadedDelta) && Object.isFrozen(descriptor.touches.files) && Object.isFrozen(descriptor.checks[0]));
    assert.throws(() => { descriptor.protected = false; }, TypeError);
    assert.throws(() => { descriptor.changes.push({}); }, TypeError);
    assert.equal(descriptor.protected, true);
    assert.deepEqual(descriptor.protectedReasons, ['raises the always-loaded budget']);
    assert.deepEqual(descriptor.effects.alwaysLoadedDelta, { copilot: 5 });
    // A kind cannot author the flag: an input `protected: false` is ignored by intake.
    const authored = w.propose('test-multi', { files: [{ path: 'coordinator/a.md', content: 'x' }], protected: false });
    assert.equal(authored.protected, true);
    assert.equal(previewProposal({ home: w.home, id: authored.id }).protected, true);
    assert.equal(previewProposal({ home: w.home, id: w.propose('note', { content: 'quiet note' }).id }).protected, false);
  } finally { w.cleanup(); }
});

test('assertPreviewDescriptor rejects every deviation from the contract', () => {
  const w = world();
  try {
    const good = previewProposal({ home: w.home, id: w.propose('test-config', { files: [], config: [{ key: 'flag', value: true }] }).id });
    const clone = () => JSON.parse(JSON.stringify(good));
    assert.doesNotThrow(() => assertPreviewDescriptor(clone()));
    const cases = {
      'extra key': (d) => { d.extra = 1; },
      'missing key': (d) => { delete d.undo; },
      'schema': (d) => { d.schema = 'cairn.proposal-preview/2'; },
      'writeRoot': (d) => { d.writeRoot = 'vault'; },
      'effects mismatch': (d) => { d.effects.layer = 'personal'; },
      'change root': (d) => { d.changes[0].root = 'personal'; },
      'change operation': (d) => { d.changes[0].operation = 'overwrite'; },
      'change extra key': (d) => { d.changes[0].extra = 1; },
      'touches mismatch': (d) => { d.touches.keys = []; },
      'check status': (d) => { d.checks[0].status = 'maybe'; },
      'failed check without blocked': (d) => { d.checks[0].status = 'fail'; },
      'protected not computed': (d) => { d.protected = true; },
      'protected type': (d) => { d.protected = 'yes'; },
      'empty undo': (d) => { d.undo = ''; },
      'delta type': (d) => { d.effects.alwaysLoadedDelta = { copilot: 'many' }; },
      'followUp type': (d) => { d.followUp = 3; },
      'bytes type': (d) => { d.changes[0].bytes = 1.5; },
    };
    for (const [name, mutate] of Object.entries(cases)) {
      const bad = clone();
      mutate(bad);
      assert.throws(() => assertPreviewDescriptor(bad), /Invalid preview descriptor/, name);
    }
  } finally { w.cleanup(); }
});
