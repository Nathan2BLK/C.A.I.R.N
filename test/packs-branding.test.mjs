import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  packBranding, readBranding, selectedBranding,
} from '../core/packs.mjs';

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-branding-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('readBranding: brand.json without sources.md leaves sources null', (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'brand.json'), JSON.stringify({ name: 'Acme' }));
  const branding = readBranding(dir);
  assert.deepEqual(branding.brand, { name: 'Acme' });
  assert.equal(branding.sources, null);
  assert.equal(branding.path, dir);
});

test('readBranding: brand.json with sources.md returns both', (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'brand.json'), JSON.stringify({ name: 'Acme' }));
  writeFileSync(join(dir, 'sources.md'), '# Sources\n');
  const branding = readBranding(dir);
  assert.deepEqual(branding.brand, { name: 'Acme' });
  assert.equal(branding.sources, '# Sources\n');
});

test('readBranding: no brand.json (missing folder or missing file) is null', (t) => {
  const dir = scratch(t);
  assert.equal(readBranding(dir), null);
  assert.equal(readBranding(join(dir, 'does-not-exist')), null);
});

test('packBranding: a pack with no contributes.branding (team) is null', () => {
  assert.equal(packBranding('team'), null);
  assert.equal(packBranding('brain-skill'), null);
});

test('packBranding: example-org resolves its branding folder with pack, brand and sources', () => {
  const branding = packBranding('example-org');
  assert.ok(branding);
  assert.equal(branding.pack, 'example-org');
  assert.equal(branding.brand.name, 'Example Org');
  assert.ok(branding.brand.colors);
  assert.ok(branding.sources && branding.sources.includes('brand.example.com'));
});

test('selectedBranding: no pack contributing branding selected (example-org disabled) is null', () => {
  assert.equal(selectedBranding(['team']), null);
  assert.equal(selectedBranding(['team', 'brain-skill']), null);
  assert.equal(selectedBranding([]), null);
});

test('selectedBranding: a later-ordered enabled pack (example-org) contributes and is resolved', () => {
  const branding = selectedBranding(['team', 'example-org']);
  assert.ok(branding);
  assert.equal(branding.pack, 'example-org');
  assert.equal(branding.brand.name, 'Example Org');
});

test('selectedBranding: resolution honors shippedPackOrder, not the input array order', () => {
  const inOrder = selectedBranding(['team', 'example-org']);
  const reversed = selectedBranding(['example-org', 'team']);
  assert.deepEqual(inOrder, reversed);
  // example-org alone (team not selected) still resolves: shippedPackOrder does not require team.
  assert.ok(selectedBranding(['example-org']));
});
