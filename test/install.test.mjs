import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { replaceMarkedBlock } from '../core/install/blocks.mjs';
import { rollback, runInstall } from '../core/install/install.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

function temporary(testName) {
  return mkdtempSync(join(tmpdir(), `cairn-${testName}-`));
}

function run(args, options = {}) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', ...options });
}

test('install apply is idempotent and rollback restores exact bytes', async (t) => {
  const root = temporary('install');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const target = join(home, 'settings.md');
  mkdirSync(home, { recursive: true });
  const original = Buffer.from('before\r\n<!-- cairn:begin rules -->\r\nold\r\n<!-- cairn:end rules -->\r\nafter\r\n');
  writeFileSync(target, original);
  const adapter = {
    id: 'example',
    render: async () => [{ path: target, name: 'rules', content: 'managed\nsecond line' }],
  };

  const preview = await runInstall({ home, adapters: [adapter] });
  assert.equal(preview.dryRun, true);
  assert.deepEqual(readFileSync(target), original);
  const applied = await runInstall({ home, apply: true, adapters: [adapter] });
  assert.equal(applied.applied, true);
  assert.match(readFileSync(target, 'utf8'), /managed\nsecond line/);
  assert.equal((await runInstall({ home, apply: true, adapters: [adapter] })).changed.length, 0);

  rollback({ home, to: applied.backup });
  assert.deepEqual(readFileSync(target), original);
});

test('marked block updates preserve everything outside both marker styles', () => {
  const html = 'user-a\n<!-- cairn:begin one -->\nold\n<!-- cairn:end one -->\nuser-b\n';
  const changedHtml = replaceMarkedBlock(html, 'one', 'new');
  assert.equal(changedHtml, 'user-a\n<!-- cairn:begin one -->\nnew\n<!-- cairn:end one -->\nuser-b\n');
  const hash = 'user-a\n# cairn:begin one\nold\n# cairn:end one\nuser-b\n';
  assert.equal(replaceMarkedBlock(hash, 'one', 'new', 'hash'), 'user-a\n# cairn:begin one\nnew\n# cairn:end one\nuser-b\n');
});

test('backup refuses credential-bearing remotes and secret vault contents', (t) => {
  const root = temporary('backup-security');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const vault = join(root, 'vault');
  mkdirSync(vault);
  const refused = run(['backup', 'init', '--home', home, '--remote', 'https://token@example.invalid/private/brain.git']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /embedded credentials/);

  const bare = join(root, 'remote.git');
  execFileSync('git', ['init', '--bare', bare]);
  const initialized = run(['backup', 'init', '--home', home, '--remote', bare]);
  assert.equal(initialized.status, 0, initialized.stderr);
  writeFileSync(join(vault, 'secret.txt'), 'api_key = "a-very-secret-value"\n');
  const blocked = run(['backup', 'run', '--home', home, '--vault', vault]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /Secret detected/);
});

test('backup pushes only the copied vault and cairn config to a bare remote', (t) => {
  const root = temporary('backup');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const vault = join(root, 'vault');
  const bare = join(root, 'remote.git');
  mkdirSync(vault);
  writeFileSync(join(vault, 'note.md'), '# Safe note\n');
  execFileSync('git', ['init', '--bare', bare]);
  assert.equal(run(['backup', 'init', '--home', home, '--remote', bare]).status, 0);
  const backedUp = run(['backup', 'run', '--home', home, '--vault', vault]);
  assert.equal(backedUp.status, 0, backedUp.stderr);
  const files = execFileSync('git', ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'refs/heads/cairn-backup'], { encoding: 'utf8' })
    .trim().split(/\r?\n/).sort();
  assert.deepEqual(files, ['cairn/config.json', 'vault/note.md']);
});

test('doctor json reports install health and honors path overrides', (t) => {
  const root = temporary('doctor');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const vault = join(root, 'vault');
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), '{"schema_version":2}\n');
  const result = run(['doctor', '--json', '--home', home, '--vault', vault]);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.vault.v2, true);
  assert.equal(report.backup.configured, false);
  assert.equal(typeof report.sqlite.fts5, 'boolean');
  assert.equal(typeof report.git.available, 'boolean');
  assert.equal(typeof report.installedBlocks.intact, 'boolean');
  assert.equal(report.tools.find(({ id }) => id === 'vscode').path, join(home, 'AppData', 'Roaming', 'Code'));
});
