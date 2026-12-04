import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { cairnAdapter } from '../brain-adapters/cairn/index.mjs';
import { okfAdapter } from '../brain-adapters/okf/index.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/brain-exchange', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');

function run(vault, ...args) {
  return spawnSync(process.execPath, [cli, 'brain', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CAIRN_BRAIN: vault },
  });
}

function files(directory) {
  const result = [];
  function walk(current) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) result.push(path);
    }
  }
  walk(directory);
  return result;
}

test('export share gate blocks restricted, unlabeled, raw-layer, and secret notes', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-export-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const destination = join(sandbox, 'bundle');
  const fixtureVault = join(sandbox, 'fixture-vault');
  cpSync(join(fixtures, 'vault'), fixtureVault, { recursive: true });
  const secretNote = join(fixtureVault, 'Knowledge', 'Secret note.md');
  writeFileSync(secretNote, readFileSync(secretNote, 'utf8').replace(
    'receives an artificial secret',
    `receives ${`github_pat_${'a'.repeat(22)}9`}`,
  ));

  const refused = run(fixtureVault, 'export', '--format', 'okf', '--to', destination);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /secret-like content/i);
  assert.match(refused.stdout, /restricted: 1/);
  assert.match(refused.stdout, /unlabeled: 1/);
  assert.match(refused.stdout, /raw-layer: 1/);
  assert.match(refused.stdout, /secret: 1/);
  assert.equal(existsSync(destination), false);

  const safeVault = join(sandbox, 'vault');
  cpSync(join(fixtures, 'vault'), safeVault, { recursive: true });
  rmSync(join(safeVault, 'Knowledge', 'Secret note.md'));
  const exported = run(safeVault, 'export', '--format', 'okf', '--to', destination);
  assert.equal(exported.status, 0, exported.stderr);
  assert.match(exported.stdout, /Included: 1/);
  const bundle = okfAdapter.read(destination);
  assert.equal(bundle.length, 1);
  assert.ok(bundle.every((note) => ['public', 'internal'].includes(note.props.classification)));
});

test('export excludes internal notes marked privacy red', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-export-private-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = join(sandbox, 'vault');
  const destination = join(sandbox, 'bundle');
  cpSync(join(fixtures, 'vault'), vault, { recursive: true });
  rmSync(join(vault, 'Knowledge', 'Secret note.md'));
  const internal = join(vault, 'Knowledge', 'Internal note.md');
  writeFileSync(internal, readFileSync(internal, 'utf8').replace('privacy: green', 'privacy: red'));

  const result = run(vault, 'export', '--format', 'okf', '--to', destination);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /privacy: 2/);
  assert.equal(okfAdapter.read(destination).length, 0);
});

test('OKF mapping round-trips mapped fields and Cairn extensions', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-okf-map-'));
  try {
    const [publicNote] = cairnAdapter.read(join(fixtures, 'vault')).filter((note) => note.title === 'Public note');
    okfAdapter.write([publicNote], sandbox);
    const [roundTrip] = okfAdapter.read(sandbox);
    assert.equal(roundTrip.props.summary, publicNote.props.summary);
    assert.deepEqual(roundTrip.props.sources, publicNote.props.sources);
    assert.equal(roundTrip.props.confidence, 'high');
    assert.equal(roundTrip.props.classification, 'public');
    assert.equal(roundTrip.props.verified, '2026-12-01T00:00:00Z');
    assert.equal(roundTrip.props.status, 'active');

    const exportedText = files(sandbox).map((file) => readFileSync(file, 'utf8')).find((text) => /title: Public note/.test(text));
    assert.match(exportedText, /description: A public fixture note/);
    assert.match(exportedText, /sources:\n  - id: source-1\n    resource: https:\/\/example\.test\/public/);
    assert.match(exportedText, /verified:\n  - by: human:fixture-owner\n    at: 2026-12-01T00:00:00Z/);

    const stale = { ...publicNote, props: { ...publicNote.props, status: 'stale' } };
    okfAdapter.write([stale], join(sandbox, 'stale'));
    const [staleRoundTrip] = okfAdapter.read(join(sandbox, 'stale'));
    assert.equal(staleRoundTrip.props.status, 'stale');
    assert.equal(staleRoundTrip.props.stale_after, '2026-12-01');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('OKF import is dry-run by default and never overwrites', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-import-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const dryRun = run(sandbox, 'import', '--format', 'okf', '--from', join(fixtures, 'okf'));
  assert.equal(dryRun.status, 0, dryRun.stderr);
  assert.match(dryRun.stdout, /Dry run/);
  assert.deepEqual(files(sandbox), []);

  const imported = run(sandbox, 'import', '--format', 'okf', '--from', join(fixtures, 'okf'), '--apply');
  assert.equal(imported.status, 0, imported.stderr);
  const importedFiles = files(sandbox);
  assert.equal(importedFiles.length, 1);
  const before = readFileSync(importedFiles[0], 'utf8');
  assert.match(before, /^classification: restricted$/m);

  const again = run(sandbox, 'import', '--format', 'okf', '--from', join(fixtures, 'okf'), '--apply');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /Skipped: 1/);
  assert.equal(files(sandbox).length, 1);
  assert.equal(readFileSync(importedFiles[0], 'utf8'), before);
});

test('catalog contains only shareable note metadata', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-catalog-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = join(sandbox, 'vault');
  cpSync(join(fixtures, 'vault'), vault, { recursive: true });
  rmSync(join(vault, 'Knowledge', 'Secret note.md'));
  const output = join(sandbox, 'llms.txt');

  const result = run(vault, 'catalog', '--out', output);
  assert.equal(result.status, 0, result.stderr);
  const catalog = readFileSync(output, 'utf8');
  assert.match(catalog, /\[Internal note\]\(Knowledge\/Internal%20note\.md\).*type: decision/);
  assert.doesNotMatch(catalog, /Public note|Restricted note|Unlabeled note|Raw note|Secret note/);
});
