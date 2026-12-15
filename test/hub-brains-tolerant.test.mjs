// The Brains screen lists every brain even when one card is partial (Nate's personal PC, 2026-12-15:
// "Could not load your brains: Cannot read properties of undefined (reading 'length')").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brainsView } from '../core/hub/brains.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('brains list: a registered brain whose card has no vocabulary, topics or zones is still listed', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-brains-partial-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = join(sandbox, 'own');
  cpSync(join(root, 'test', 'fixtures', 'eval-vault'), vault, { recursive: true });
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'brains.json'), JSON.stringify({
    schemaVersion: 1,
    brains: [{ id: 'moved', kind: 'personal', access: 'write', location: 'local', path: join(sandbox, 'gone'), card: { scope: 'A brain moved elsewhere' } }],
  }));
  const view = brainsView(vault, null);
  const moved = view.find(({ id }) => id === 'moved');
  assert.ok(moved, 'the brain is listed');
  assert.equal(moved.reachable, false);
  if (moved.card) {
    assert.equal(moved.card.vocabulary, 0);
    assert.deepEqual(moved.card.topics, []);
    assert.deepEqual(moved.card.zones, []);
  }
});
