import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { NODE_VERSION_FLOORS, assessNodeVersion } from '../core/security/node-policy.mjs';
import { runInstall } from '../core/install/install.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

test('Node policy enforces patched supported release floors', () => {
  assert.equal(assessNodeVersion('22.23.3').supported, false);
  assert.equal(assessNodeVersion('22.23.4').supported, true);
  assert.equal(assessNodeVersion('24.22.0').supported, false);
  assert.equal(assessNodeVersion('24.22.1').supported, true);
  assert.equal(assessNodeVersion('26.12.1').supported, true);
  assert.equal(assessNodeVersion('25.9.0').supported, false);
  assert.equal(assessNodeVersion('20.19.9').supported, false);
});

test('package engines declare the same patched floors as the Node policy', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const lines = Object.entries(NODE_VERSION_FLOORS).sort(([a], [b]) => Number(a) - Number(b));
  const expected = lines.map(([, floor], index) => (index === lines.length - 1 ? `>=${floor}` : `^${floor}`)).join(' || ');
  assert.equal(pkg.engines.node, expected);
});

test('install warns on previews and refuses apply below the patched Node floor', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-node-policy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const preview = await runInstall({ home: root, nodeVersion: '22.23.3', adapters: [] });
  assert.equal(preview.node.status, 'warn');
  await assert.rejects(
    runInstall({ home: root, nodeVersion: '22.23.3', apply: true, adapters: [] }),
    /below the patched security floor/,
  );
});

test('security scan finds secrets without echoing their values and skips ignored directories', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-security-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'nested'), { recursive: true });
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  mkdirSync(join(root, '_brain', 'cache'), { recursive: true });
  const secret = `ghp_${'A'.repeat(35)}9`;
  writeFileSync(join(root, 'nested', 'credentials.txt'), `safe\n${secret}\n`);
  writeFileSync(join(root, 'node_modules', 'ignored.txt'), secret);
  writeFileSync(join(root, '_brain', 'cache', 'ignored.txt'), secret);

  const result = spawnSync(process.execPath, [cli, 'security', 'scan', '--path', root, '--json'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(secret));
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.findings, [{ file: 'nested/credentials.txt', line: 2, category: 'GitHub token' }]);
});
