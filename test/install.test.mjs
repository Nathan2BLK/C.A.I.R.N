import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { replaceMarkedBlock } from '../core/install/blocks.mjs';
import { rollback, runInstall } from '../core/install/install.mjs';
import { applyUpdate, checkUpdate } from '../core/install/update.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

function temporary(testName) {
  return mkdtempSync(join(tmpdir(), `cairn-${testName}-`));
}

function run(args, options = {}) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', ...options });
}

test('git update checks a fetched upstream and shows release changelog entries', (t) => {
  const root = temporary('update');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, 'origin.git');
  const source = join(root, 'source');
  const clone = join(root, 'clone');
  execFileSync('git', ['init', '--bare', remote]);
  execFileSync('git', ['clone', remote, source]);
  execFileSync('git', ['config', 'user.name', 'Cairn Test'], { cwd: source });
  execFileSync('git', ['config', 'user.email', 'cairn@example.invalid'], { cwd: source });
  const changelog = (version, note) => `# Changelog\n\n## [Unreleased]\n\n## [${version}] - 2026-12-04\n\n### Added\n- ${note}\n`;
  writeFileSync(join(source, 'package.json'), '{"version":"0.0.1"}\n');
  writeFileSync(join(source, 'CHANGELOG.md'), changelog('0.0.1', 'Current release'));
  execFileSync('git', ['add', '.'], { cwd: source });
  execFileSync('git', ['commit', '-m', 'initial'], { cwd: source });
  execFileSync('git', ['tag', 'v0.0.1'], { cwd: source });
  execFileSync('git', ['push', 'origin', 'HEAD:main', '--tags'], { cwd: source });
  execFileSync('git', ['--git-dir', remote, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
  execFileSync('git', ['clone', remote, clone]);
  writeFileSync(join(source, 'package.json'), '{"version":"99.0.0"}\n');
  writeFileSync(join(source, 'CHANGELOG.md'), changelog('99.0.0', 'New git update'));
  execFileSync('git', ['add', '.'], { cwd: source });
  execFileSync('git', ['commit', '-m', 'release'], { cwd: source });
  execFileSync('git', ['tag', 'v99.0.0'], { cwd: source });
  execFileSync('git', ['push', 'origin', 'HEAD:main', '--tags'], { cwd: source });

  const checked = checkUpdate({ repository: clone });
  assert.equal(checked.behind, 1);
  assert.equal(checked.ahead, 0);
  assert.equal(checked.available, '99.0.0');
  assert.match(checked.changelog[0].changes, /New git update/);
  assert.deepEqual(checked.incoming.map(({ subject }) => subject), ['release'], 'the commits a fast-forward would bring');
  assert.match(checked.upstreamCommit, /^[0-9a-f]{40}$/);
  assert.equal(JSON.parse(readFileSync(join(clone, 'package.json'), 'utf8')).version, '0.0.1');
});

test('git update apply fast-forwards and then installs with backup machinery', async (t) => {
  const root = temporary('update-apply');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, 'origin.git');
  const source = join(root, 'source');
  const clone = join(root, 'clone');
  execFileSync('git', ['init', '--bare', remote]);
  execFileSync('git', ['clone', remote, source]);
  execFileSync('git', ['config', 'user.name', 'Cairn Test'], { cwd: source });
  execFileSync('git', ['config', 'user.email', 'cairn@example.invalid'], { cwd: source });
  writeFileSync(join(source, 'file.txt'), 'old\n');
  execFileSync('git', ['add', '.'], { cwd: source });
  execFileSync('git', ['commit', '-m', 'initial'], { cwd: source });
  execFileSync('git', ['push', 'origin', 'HEAD:main'], { cwd: source });
  execFileSync('git', ['--git-dir', remote, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
  execFileSync('git', ['clone', remote, clone]);
  writeFileSync(join(source, 'file.txt'), 'new\n');
  execFileSync('git', ['commit', '-am', 'update'], { cwd: source });
  execFileSync('git', ['push', 'origin', 'HEAD:main'], { cwd: source });

  let installed = false;
  const result = await applyUpdate({
    repository: clone,
    install: async () => {
      installed = true;
      return { applied: true, backup: 'backup-id' };
    },
  });
  assert.equal(result.applied, true);
  assert.equal(installed, true);
  assert.match(readFileSync(join(clone, 'file.txt'), 'utf8'), /^new\r?\n$/);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: clone, encoding: 'utf8' }), '');
});

test('git update apply with a target brings exactly the checked commit, and a failed fetch says so', async (t) => {
  const root = temporary('update-target');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, 'origin.git');
  const source = join(root, 'source');
  const clone = join(root, 'clone');
  execFileSync('git', ['init', '--bare', remote]);
  execFileSync('git', ['clone', remote, source]);
  execFileSync('git', ['config', 'user.name', 'Cairn Test'], { cwd: source });
  execFileSync('git', ['config', 'user.email', 'cairn@example.invalid'], { cwd: source });
  writeFileSync(join(source, 'file.txt'), 'one\n');
  execFileSync('git', ['add', '.'], { cwd: source });
  execFileSync('git', ['commit', '-m', 'one'], { cwd: source });
  execFileSync('git', ['push', 'origin', 'HEAD:main'], { cwd: source });
  execFileSync('git', ['--git-dir', remote, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
  execFileSync('git', ['clone', remote, clone]);
  const commit = (text) => {
    writeFileSync(join(source, 'file.txt'), `${text}\n`);
    execFileSync('git', ['commit', '-am', text], { cwd: source });
    execFileSync('git', ['push', 'origin', 'HEAD:main'], { cwd: source });
  };
  commit('two');
  const checked = checkUpdate({ repository: clone });
  commit('three');
  // The upstream ref as last fetched still names "two": the hub's apply does not fetch again.
  await assert.rejects(applyUpdate({ repository: clone, fetch: false, target: 'f'.repeat(40) }), /upstream moved since the preview/);
  await assert.rejects(applyUpdate({ repository: clone, fetch: false, target: 'nope' }), /full commit id/);
  const applied = await applyUpdate({ repository: clone, fetch: false, target: checked.upstreamCommit });
  assert.equal(applied.applied, true);
  assert.match(readFileSync(join(clone, 'file.txt'), 'utf8'), /^two\r?\n$/, 'not the commit pushed after the check');

  execFileSync('git', ['remote', 'set-url', 'origin', join(root, 'missing.git')], { cwd: clone });
  assert.throws(() => checkUpdate({ repository: clone }), (error) => error.code === 'fetch-failed' && /Could not fetch the Cairn upstream \(origin\)/.test(error.message));
});

test('git update reports the available version of a dirty clone but refuses to apply it', async (t) => {
  const root = temporary('update-dirty');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, 'origin.git');
  const source = join(root, 'source');
  const clone = join(root, 'clone');
  execFileSync('git', ['init', '--bare', remote]);
  execFileSync('git', ['clone', remote, source]);
  execFileSync('git', ['config', 'user.name', 'Cairn Test'], { cwd: source });
  execFileSync('git', ['config', 'user.email', 'cairn@example.invalid'], { cwd: source });
  writeFileSync(join(source, 'package.json'), '{"version":"0.0.1"}\n');
  execFileSync('git', ['add', '.'], { cwd: source });
  execFileSync('git', ['commit', '-m', 'initial'], { cwd: source });
  execFileSync('git', ['tag', 'v0.0.1'], { cwd: source });
  execFileSync('git', ['push', 'origin', 'HEAD:main', '--tags'], { cwd: source });
  execFileSync('git', ['--git-dir', remote, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
  execFileSync('git', ['clone', remote, clone]);
  writeFileSync(join(clone, 'dirty.txt'), 'dirty\n');
  const checked = checkUpdate({ repository: clone });
  assert.equal(checked.clean, false);
  assert.equal(checked.latestTag, 'v0.0.1');
  await assert.rejects(applyUpdate({ repository: clone, fetch: false }), /uncommitted changes/);
});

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
