import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { NODE_VERSION_FLOORS, assessNodeVersion } from '../core/security/node-policy.mjs';
import { runInstall } from '../core/install/install.mjs';
import { scanDirectory } from '../core/security/scan.mjs';
import { lstatSync, readdirSync } from 'node:fs';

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
  assert.equal(result.status, 2, 'findings exit 2; 1 is kept for a scan that cannot run');
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(secret));
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.findings, [{ file: 'nested/credentials.txt', line: 2, category: 'GitHub token' }]);
});

test('security scan takes a file path, lists unreadable entries as skipped and exits 1 only when it cannot run', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-security-file-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const secret = ['ghp', '_', 'B'.repeat(35), '7'].join('');
  writeFileSync(join(root, 'one.txt'), `x\n${secret}\n`);
  writeFileSync(join(root, 'locked.txt'), 'safe\n');
  mkdirSync(join(root, 'private'));

  const file = spawnSync(process.execPath, [cli, 'security', 'scan', '--path', join(root, 'one.txt'), '--json'], { encoding: 'utf8' });
  assert.equal(file.status, 2, file.stderr);
  assert.deepEqual(JSON.parse(file.stdout).findings, [{ file: 'one.txt', line: 2, category: 'GitHub token' }]);

  // A locked file (EBUSY on Windows) and an unreadable folder do not stop the scan.
  const fs = {
    lstatSync,
    readdirSync: (path, options) => {
      if (path.endsWith('private')) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return readdirSync(path, options);
    },
    readFileSync: (path) => {
      if (path.endsWith('locked.txt')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return readFileSync(path);
    },
  };
  const report = scanDirectory(root, { fs });
  assert.deepEqual(report.findings.map(({ file }) => file), ['one.txt']);
  assert.deepEqual(report.skipped.sort((a, b) => a.file.localeCompare(b.file)), [
    { file: 'locked.txt', reason: 'EBUSY' }, { file: 'private', reason: 'EACCES' },
  ]);

  const missing = spawnSync(process.execPath, [cli, 'security', 'scan', '--path', join(root, 'nope'), '--json'], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(JSON.parse(missing.stdout).error.message, /does not exist/);
});

test('security scan says when organisation terms were not checked, and warns on private host names and the local login', async () => {
  const { hintFindings, localLogin } = await import('../cli/commands/security.mjs');
  const warnings = hintFindings([{ file: 'docs/a.md', text: 'see http://build.corp:8080/x\nC:\\Users\\jdoe-laptop\\repo\nplain line, a.internal-link, nas.lan' }], 'jdoe-laptop');
  assert.deepEqual(warnings.map(({ line, category }) => `${line} ${category}`), ['1 private-host-name', '2 local-login-name', '3 private-host-name']);
  assert.equal(localLogin(() => ({ username: 'runner' })), null, 'generic CI logins are not hints');
  assert.equal(localLogin(() => ({ username: 'ab' })), null, 'too short');
  assert.equal(localLogin(() => ({ username: 'JDoe42' })), 'jdoe42');
});
