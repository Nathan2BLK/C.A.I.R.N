import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

function run(...args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

test('doctor --json returns a stable report shape', () => {
  const result = run('doctor', '--json');

  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(typeof report.node.version, 'string');
  assert.equal(report.node.minimum, 22);
  assert.equal(typeof report.node.supported, 'boolean');
  assert.equal(Array.isArray(report.tools), true);
  assert.deepEqual(report.tools.map(({ id }) => id), ['copilot', 'vscode', 'kiro']);
  for (const tool of report.tools) {
    assert.equal(typeof tool.name, 'string');
    assert.equal(typeof tool.path, 'string');
    assert.equal(typeof tool.detected, 'boolean');
    assert.equal(typeof tool.configured, 'boolean');
    assert.equal(typeof tool.status, 'string');
  }
});

test('brain bin alias routes to brain commands', () => {
  const alias = fileURLToPath(new URL('../cli/bin/brain.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [alias, 'info', '--json'], {
    cwd: fileURLToPath(new URL('../test/fixtures/vault-v2', import.meta.url)),
    encoding: 'utf8',
    env: { ...process.env, CAIRN_BRAIN: '' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).schemaVersion, 1);
});

test('unknown commands exit non-zero', () => {
  const result = run('not-a-command');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown command: not-a-command/);
});

test('lint: JavaScript modules parse', () => {
  const patterns = ['brain-adapters/**/*.mjs', 'cli/**/*.mjs', 'core/**/*.mjs', 'test/**/*.mjs'];
  for (const file of patterns.flatMap((pattern) =>
    globSync(pattern, { cwd: fileURLToPath(new URL('..', import.meta.url)) })
  ).sort()) {
    execFileSync(process.execPath, [
      '--check',
      fileURLToPath(new URL(`../${file}`, import.meta.url)),
    ]);
  }
});
