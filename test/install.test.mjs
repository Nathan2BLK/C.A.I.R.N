import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { replaceMarkedBlock } from '../core/install/blocks.mjs';
import { backupAndApply, rollback, runInstall } from '../core/install/install.mjs';
import { applyUpdate, checkUpdate, compare, latestReleaseTag } from '../core/install/update.mjs';
import { vscodeConfigDirectory } from '../core/install/paths.mjs';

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

test('update: versions compare in semver order and a release candidate never hides its final release', () => {
  assert.ok(compare('1.0.0', '1.0.0-rc.1') > 0);
  assert.ok(compare('1.0.0-rc.2', '1.0.0-rc.10') < 0);
  assert.ok(compare('1.0.0-rc.1', '0.12.1') > 0);
  assert.equal(compare('1.0.0', '1.0.0'), 0);
  assert.ok(compare('1.10.0', '1.9.0') > 0);
  const tags = ['v0.12.1', 'v1.0.0-rc.1', 'v1.0.0', 'v1.0.0-rc.2', 'v1.1.0-beta.1', 'test-pr-12', 'nightly'];
  assert.equal(latestReleaseTag(tags, '0.12.1'), 'v1.0.0', 'a final release is never offered a pre-release');
  assert.equal(latestReleaseTag(['v0.12.1', 'v1.0.0-rc.1'], '0.12.1'), 'v0.12.1');
  assert.equal(latestReleaseTag(tags, '1.0.0-rc.1'), 'v1.1.0-beta.1', 'someone on a pre-release follows pre-releases');
  assert.equal(latestReleaseTag(['v1.0.0-rc.1', 'v1.0.0-rc.2'], '1.0.0-rc.1'), 'v1.0.0-rc.2');
  assert.equal(latestReleaseTag(['nightly'], '1.0.0'), null);
});

test('git update: the newest final tag is available, not the release candidate git sorts first', (t) => {
  const root = temporary('update-rc');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, 'origin.git');
  const source = join(root, 'source');
  const clone = join(root, 'clone');
  execFileSync('git', ['init', '--bare', remote]);
  execFileSync('git', ['clone', remote, source]);
  execFileSync('git', ['config', 'user.name', 'Cairn Test'], { cwd: source });
  execFileSync('git', ['config', 'user.email', 'cairn@example.invalid'], { cwd: source });
  writeFileSync(join(source, 'package.json'), '{"version":"0.0.1"}\n');
  writeFileSync(join(source, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n## [0.0.1] - 2026-12-04\n\n- First\n');
  execFileSync('git', ['add', '.'], { cwd: source });
  execFileSync('git', ['commit', '-m', 'initial'], { cwd: source });
  execFileSync('git', ['push', 'origin', 'HEAD:main'], { cwd: source });
  execFileSync('git', ['--git-dir', remote, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
  execFileSync('git', ['clone', remote, clone]);
  writeFileSync(join(source, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n## [98.0.0] - 2026-12-20\n\n- Final\n\n## [98.0.0-rc.1] - 2026-12-10 (pre-release)\n\n- Candidate\n\n## [0.0.1] - 2026-12-04\n\n- First\n');
  execFileSync('git', ['commit', '-am', 'release'], { cwd: source });
  for (const tag of ['v98.0.0-rc.1', 'v98.0.0', 'v99.0.0-rc.1']) execFileSync('git', ['tag', tag], { cwd: source });
  execFileSync('git', ['push', 'origin', 'HEAD:main', '--tags'], { cwd: source });
  // A final release does not take release candidates (on a candidate, newer candidates are offered).
  const saved = process.env.CAIRN_TEST_VERSION;
  process.env.CAIRN_TEST_VERSION = '0.0.1';
  t.after(() => { if (saved === undefined) delete process.env.CAIRN_TEST_VERSION; else process.env.CAIRN_TEST_VERSION = saved; });
  const checked = checkUpdate({ repository: clone });
  assert.equal(checked.latestTag, 'v98.0.0');
  assert.equal(checked.available, '98.0.0');
  assert.deepEqual(checked.changelog.map(({ version }) => version), ['98.0.0', '98.0.0-rc.1'], 'a pre-release heading is its own section');
  assert.match(checked.changelog[0].changes, /^- Final$/);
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

test('backup refuses credential-bearing remotes, and refuses to push when a file looks like a secret (listed with its line)', (t) => {
  const root = temporary('backup-security');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const vault = join(root, 'vault');
  mkdirSync(join(vault, '_brain', 'cache'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), '{"schema_version":2}\n');
  writeFileSync(join(vault, '_brain', 'cache', 'index.sqlite'), 'note bodies');
  writeFileSync(join(vault, 'note.md'), '# Safe note\n');
  const refused = run(['backup', 'init', '--home', home, '--remote', 'https://token@example.invalid/private/brain.git']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /embedded credentials/);

  const bare = join(root, 'remote.git');
  execFileSync('git', ['init', '--bare', bare]);
  const initialized = run(['backup', 'init', '--home', home, '--remote', bare]);
  assert.equal(initialized.status, 0, initialized.stderr);
  // Built at runtime so the repository's own secret scan does not flag this test.
  writeFileSync(join(vault, 'secret.txt'), ['safe line', `DB_PASS${'WORD'}=${'s3cr3t'}${'Value9x'}`, ''].join('\n'));
  const result = run(['backup', 'run', '--home', home, '--vault', vault]);
  assert.equal(result.status, 1, 'a secret stops the backup');
  assert.match(result.stderr, /Backup refused: 1 finding .*secret\.txt:2 \(credential assignment\).*Nothing was pushed/);
  assert.doesNotMatch(result.stdout + result.stderr, /s3cr3tValue9x/);
  assert.throws(() => execFileSync('git', ['--git-dir', bare, 'rev-parse', '--verify', 'refs/heads/cairn-backup'], { stdio: 'ignore' }), 'nothing was pushed');

  // A key or .env file stops it too, by its name.
  rmSync(join(vault, 'secret.txt'));
  writeFileSync(join(vault, '.env'), 'EMPTY=\n');
  const envFile = run(['backup', 'run', '--home', home, '--vault', vault]);
  assert.equal(envFile.status, 1);
  assert.match(envFile.stderr, /\.env \(key or \.env file\)/);
  rmSync(join(vault, '.env'));

  const backedUp = run(['backup', 'run', '--home', home, '--vault', vault]);
  assert.equal(backedUp.status, 0, backedUp.stderr);
  const files = execFileSync('git', ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'refs/heads/cairn-backup'], { encoding: 'utf8' }).trim().split(/\r?\n/).sort();
  assert.deepEqual(files, ['cairn/config.json', 'vault/_brain/config.json', 'vault/note.md'], 'the index cache is never backed up');
  // backup status does not count the cache as a change forever.
  const status = JSON.parse(run(['backup', 'status', '--home', home, '--vault', vault, '--json']).stdout);
  assert.equal(status.state, 'up-to-date');
});

test('backup run uses the configured brain and refuses a folder that is not a brain, the home folder or a root', (t) => {
  const root = temporary('backup-brain');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const vault = join(root, 'brain');
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), '{"schema_version":2}\n');
  writeFileSync(join(vault, 'note.md'), '# Note\n');
  const bare = join(root, 'remote.git');
  execFileSync('git', ['init', '--bare', bare]);
  const env = { ...process.env, CAIRN_BRAIN: '' };
  assert.equal(run(['backup', 'init', '--home', home, '--remote', bare], { env }).status, 0);
  assert.equal(run(['config', 'set', 'vault', vault, '--home', home], { env }).status, 0);
  const backedUp = run(['backup', 'run', '--home', home], { env });
  assert.equal(backedUp.status, 0, backedUp.stderr);
  assert.equal(JSON.parse(backedUp.stdout).vault, vault);
  const status = JSON.parse(run(['backup', 'status', '--home', home, '--json'], { env }).stdout);
  assert.equal(status.state, 'up-to-date');
  assert.equal(status.vault, vault);

  const plain = join(root, 'plain');
  mkdirSync(plain);
  writeFileSync(join(plain, 'x.txt'), 'x');
  for (const [folder, pattern] of [[plain, /not a brain/], [homedir(), /home folder or a drive root/], [parse(root).root, /home folder or a drive root/]]) {
    const refused = run(['backup', 'run', '--home', home, '--vault', folder], { env });
    assert.equal(refused.status, 1, folder);
    assert.match(refused.stderr, pattern);
  }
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
  const expected = { win32: join(home, 'AppData', 'Roaming', 'Code'), darwin: join(home, 'Library', 'Application Support', 'Code') }[process.platform]
    ?? join(home, '.config', 'Code');
  assert.equal(report.tools.find(({ id }) => id === 'vscode').path, expected);
});

test('VS Code settings folder shown per platform (finding 39)', () => {
  const root = join(tmpdir(), 'cairn-paths-sandbox', '.cairn');
  const user = join(tmpdir(), 'cairn-paths-sandbox');
  assert.equal(vscodeConfigDirectory(root, {}, 'win32'), join(user, 'AppData', 'Roaming', 'Code'));
  assert.equal(vscodeConfigDirectory(root, {}, 'darwin'), join(user, 'Library', 'Application Support', 'Code'));
  assert.equal(vscodeConfigDirectory(root, {}, 'linux'), join(user, '.config', 'Code'));
  // XDG_CONFIG_HOME is read only for the real profile, never for a sandbox home.
  assert.equal(vscodeConfigDirectory(root, { XDG_CONFIG_HOME: '/elsewhere' }, 'linux'), join(user, '.config', 'Code'));
  assert.equal(vscodeConfigDirectory(root, { CAIRN_HOME: root, XDG_CONFIG_HOME: '/xdg' }, 'linux'), join('/xdg', 'Code'));
});

function sandboxEnv(root) {
  return { ...process.env, HOME: root, USERPROFILE: root, CAIRN_HOME: '', CAIRN_BRAIN: '', APPDATA: '', XDG_CONFIG_HOME: '' };
}

test('a truncated install manifest does not lock the user out: install rebuilds it, then uninstall works (finding 2)', (t) => {
  const root = temporary('manifest-truncated');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  const env = sandboxEnv(root);
  assert.equal(run(['install', '--apply', '--home', home], { env }).status, 0);
  const manifest = join(home, 'rendered', 'install', 'manifest.json');
  writeFileSync(manifest, readFileSync(manifest).subarray(0, 50));
  for (const args of [['doctor', '--json'], ['verify', '--json']]) {
    const result = run([...args, '--home', home], { env });
    assert.doesNotMatch(result.stderr, /^\s+at /m, args.join(' '));
    JSON.parse(result.stdout);
  }
  const doctor = JSON.parse(run(['doctor', '--json', '--home', home], { env }).stdout);
  assert.ok(doctor.findings.some(({ rule }) => rule === 'install-manifest-invalid'));
  const installed = run(['install', '--apply', '--home', home], { env });
  assert.equal(installed.status, 0, installed.stderr);
  assert.ok(JSON.parse(installed.stdout).warnings.some(({ rule }) => rule === 'install-manifest-unreadable'));
  assert.ok(Array.isArray(JSON.parse(readFileSync(manifest, 'utf8')).files), 'the manifest is valid again');
  const removed = run(['uninstall', '--apply', '--home', home], { env });
  assert.equal(removed.status, 0, removed.stderr);
});

test('a JSONC MCP file in one tool does not stop the install of the others, and is left byte for byte (finding 4)', (t) => {
  const root = temporary('mcp-jsonc');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  const env = sandboxEnv(root);
  const kiro = join(root, '.kiro', 'settings', 'mcp.json');
  mkdirSync(join(root, '.kiro', 'settings'), { recursive: true });
  const jsonc = '{\n // my servers\n "mcpServers": {"mine": {"command":"x"},}\n}';
  writeFileSync(kiro, jsonc);
  for (const args of [['install'], ['install', '--apply']]) {
    const result = run([...args, '--home', home], { env });
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
    const output = JSON.parse(result.stdout);
    const skipped = output.skipped.find((item) => item.path === kiro);
    assert.equal(skipped?.action, 'invalid-json', args.join(' '));
    assert.match(skipped.reason, /not valid JSON/);
  }
  assert.equal(readFileSync(kiro, 'utf8'), jsonc, 'the user file is unchanged');
  assert.ok(JSON.parse(readFileSync(join(root, '.copilot', 'mcp-config.json'), 'utf8')).mcpServers, 'Copilot still gets its MCP entry');
  assert.ok(readFileSync(join(root, '.claude', 'skills', 'cairn', '.claude-plugin', 'plugin.json')), 'Claude Code is still installed');
  // A BOM in an MCP file is not an error.
  writeFileSync(kiro, '﻿{"mcpServers":{}}');
  const bom = run(['install', '--apply', '--home', home], { env });
  assert.equal(bom.status, 0, bom.stderr);
  assert.equal(JSON.parse(bom.stdout).skipped.some((item) => item.path === kiro), false);
});

test('install retries a rename that a locked file makes fail for a moment (Windows EPERM, finding 35)', (t) => {
  const root = temporary('rename-retry');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, 'file.txt');
  let failures = 0;
  const rename = (from, to) => {
    if (failures < 2) {
      failures += 1;
      throw Object.assign(new Error('locked'), { code: 'EPERM' });
    }
    return renameSync(from, to);
  };
  backupAndApply(root, [{ path: target, previousExists: false, previous: Buffer.alloc(0), next: Buffer.from('new\n') }], { rename });
  assert.equal(failures, 2);
  assert.equal(readFileSync(target, 'utf8'), 'new\n');
  // A rename that keeps failing says which file and how to undo, and leaves no temporary file.
  const stuck = join(root, 'stuck.txt');
  assert.throws(() => backupAndApply(root, [{ path: stuck, previousExists: false, previous: Buffer.alloc(0), next: Buffer.from('x') }], {
    rename: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); },
  }), /Cannot write .*stuck\.txt.*cairn rollback/);
  assert.equal(readdirSync(root).some((name) => name.includes('.cairn-')), false);
});

test('a Cairn home copied to another user: doctor names it, uninstall and the pack lock are left alone, rollback skips the other home, install takes over (CLI audit finding 40)', (t) => {
  const root = temporary('relocated');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const first = join(root, 'first');
  const second = join(root, 'second');
  mkdirSync(join(first, '.claude'), { recursive: true });
  assert.equal(run(['install', '--apply', '--home', join(first, '.cairn')], { env: sandboxEnv(first) }).status, 0);
  cpSync(first, second, { recursive: true });
  const home = join(second, '.cairn');
  const env = sandboxEnv(second);
  const lockBefore = readFileSync(join(home, 'packs.lock.json'));

  const doctor = JSON.parse(run(['doctor', '--json', '--home', home], { env }).stdout);
  const foreign = doctor.findings.find(({ rule }) => rule === 'install-manifest-foreign');
  assert.ok(foreign, 'doctor names the copied manifest');
  assert.ok(foreign.message.includes(first), foreign.message);
  assert.match(foreign.fix, /cairn install --apply/);

  const uninstall = run(['uninstall', '--apply', '--json', '--home', home], { env });
  assert.equal(uninstall.status, 0, uninstall.stderr);
  const report = JSON.parse(uninstall.stdout);
  assert.equal(report.foreign, true);
  assert.equal(report.removed.length, 0, 'nothing removed');
  assert.deepEqual(readFileSync(join(home, 'packs.lock.json')), lockBefore, 'the pack lock is left as it is');
  assert.ok(existsSync(join(first, '.claude', 'skills', 'cairn')), 'the first home keeps its files');

  const rollback = run(['rollback', '--home', home], { env });
  assert.equal(rollback.status, 0, rollback.stderr);
  assert.equal(JSON.parse(rollback.stdout).backup, null);
  assert.ok(JSON.parse(rollback.stdout).skipped.length > 0, 'the other home\'s backups are skipped, and named');

  assert.equal(run(['install', '--apply', '--home', home], { env }).status, 0);
  const after = JSON.parse(run(['doctor', '--json', '--home', home], { env }).stdout);
  assert.equal(after.findings.some(({ rule }) => rule === 'install-manifest-foreign'), false);
  const removed = JSON.parse(run(['uninstall', '--apply', '--json', '--home', home], { env }).stdout);
  assert.ok(removed.removed.length > 0, 'uninstall works once install ran for this home');
  assert.equal(existsSync(join(second, '.claude', 'skills', 'cairn')), false);
});
