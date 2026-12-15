// A brain whose kind Cairn does not define (a pack wrote "sibling" in brains.json) can still be shown,
// routed and edited; Cairn itself never writes such a kind for a new brain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrain, upsertBrain } from '../core/brain/brains.mjs';

test('brains: a registered brain of another kind is readable and keeps its kind when edited', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-other-kind-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = join(sandbox, 'own');
  const other = join(sandbox, 'pack-brain');
  mkdirSync(join(vault, '_brain'), { recursive: true });
  mkdirSync(other, { recursive: true });
  const registry = join(vault, '_brain', 'brains.json');
  writeFileSync(registry, JSON.stringify({ schemaVersion: 1, brains: [{ id: 'pack-brain', kind: 'sibling', access: 'read', path: other }] }));
  assert.equal(findBrain('pack-brain', vault).kind, 'sibling');
  upsertBrain({ id: 'pack-brain', kind: 'sibling', access: 'write', path: other }, vault);
  assert.equal(JSON.parse(readFileSync(registry, 'utf8')).brains[0].access, 'write');
  assert.throws(() => upsertBrain({ id: 'new-one', kind: 'sibling', access: 'read', path: other }, vault), /--kind must be own, team, pod, or provider/);
  writeFileSync(registry, JSON.stringify({ schemaVersion: 1, brains: [{ id: 'bad', kind: 'Not A Kind!', access: 'read', path: other }] }));
  assert.throws(() => findBrain('bad', vault), /has kind "Not A Kind!" in brains.json/);
});
