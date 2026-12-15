import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  assert.equal(typeof report.node.minimum, 'string');
  assert.equal(typeof report.node.supported, 'boolean');
  assert.match(report.node.status, /^(ok|warn)$/);
  assert.equal(Array.isArray(report.tools), true);
  assert.deepEqual(report.tools.map(({ id }) => id), ['copilot', 'vscode', 'kiro', 'claude-code']);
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

test('version comes from package.json', () => {
  const packageJson = JSON.parse(execFileSync(process.execPath, [
    '-e',
    'process.stdout.write(JSON.stringify(require("./package.json").version))',
  ], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    encoding: 'utf8',
  }));
  const result = run('--version');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), packageJson);
});

// A release repository with a fake documentation build: docs:build writes dist/built.txt with the version.
function releaseFixture(t, { buildTool = true, notes = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  cpSync(fileURLToPath(new URL('../scripts/release.mjs', import.meta.url)), join(root, 'scripts', 'release.mjs'));
  cpSync(fileURLToPath(new URL('../scripts/release-notes.mjs', import.meta.url)), join(root, 'scripts', 'release-notes.mjs'));
  mkdirSync(join(root, 'core', 'release'), { recursive: true });
  cpSync(fileURLToPath(new URL('../core/release/notes.mjs', import.meta.url)), join(root, 'core', 'release', 'notes.mjs'));
  writeFileSync(join(root, 'scripts', 'fake-docs-build.mjs'), "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';\nmkdirSync('docs-site/dist', { recursive: true });\nwriteFileSync('docs-site/dist/built.txt', JSON.parse(readFileSync('package.json', 'utf8')).version);\n");
  writeFileSync(join(root, 'package.json'), `${JSON.stringify({
    name: 'cairn-release-test',
    version: '1.2.3',
    scripts: { test: 'node -e ""', lint: 'node -e ""', stress: 'node -e ""', 'docs:build': 'node scripts/fake-docs-build.mjs', 'docs:check:release': 'node -e ""' },
  }, null, 2)}\n`);
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
  if (buildTool) {
    mkdirSync(join(root, 'docs-site', 'node_modules', 'astro', 'bin'), { recursive: true });
    writeFileSync(join(root, 'docs-site', 'node_modules', 'astro', 'bin', 'astro.mjs'), '');
  }
  writeFileSync(join(root, 'CHANGELOG.md'),
    `# Changelog\n\n## [Unreleased]\n\n### Added\n- Release workflow\n${notes ? '\n### Why update\n- Faster releases\n\n### Compatibility\n- Nothing to migrate\n' : ''}\n## [1.2.3] - 2026-12-01\n\n- Previous\n`);
  execFileSync('git', ['init', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Cairn Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'cairn@example.invalid'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'initial'], { cwd: root });
  return root;
}

test('release bumps, moves Unreleased, rebuilds the docs site, commits and tags without pushing', (t) => {
  const root = releaseFixture(t);
  execFileSync(process.execPath, [join(root, 'scripts', 'release.mjs'), 'patch'], {
    cwd: root,
    stdio: 'pipe',
  });
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, '1.2.4');
  assert.match(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'),
    /## \[Unreleased\]\n\n## \[1\.2\.4\] - \d{4}-\d{2}-\d{2}\n\n### Added\n- Release workflow/);
  assert.equal(execFileSync('git', ['log', '-1', '--pretty=%s'], { cwd: root, encoding: 'utf8' }).trim(),
    'chore: release v1.2.4');
  assert.equal(execFileSync('git', ['tag', '--points-at', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    'v1.2.4');
  assert.equal(execFileSync('git', ['show', 'HEAD:docs-site/dist/built.txt'], { cwd: root, encoding: 'utf8' }), '1.2.4', 'the release commit ships the site built for the new version');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim(), '');
});

test('release refuses a version without Why update and Compatibility notes, before any change', (t) => {
  const root = releaseFixture(t, { notes: false });
  const result = spawnSync(process.execPath, [join(root, 'scripts', 'release.mjs'), 'patch'], { cwd: root, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /needs "### Why update" and "### Compatibility"/);
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, '1.2.3');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim(), '');
});

test('release stops before any change when the documentation build tool is missing', (t) => {
  const root = releaseFixture(t, { buildTool: false });
  const result = spawnSync(process.execPath, [join(root, 'scripts', 'release.mjs'), 'patch'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /npm ci --prefix docs-site/);
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, '1.2.3');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim(), '');
});

// The public pack index lists exactly the packs this repository ships, each marked shipped, with the
// pack's own Cairn range, title and description; and it meets its schema.
test('lint: docs/pack-index.json lists every shipped pack and only those', async () => {
  const { packIndexProblems, shippedPackIds } = await import('../core/pack-source/pack-index.mjs');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const index = JSON.parse(readFileSync(join(root, 'docs', 'pack-index.json'), 'utf8'));
  assert.deepEqual(packIndexProblems(index), []);
  const shipped = [...shippedPackIds(join(root, 'packs'))].sort();
  const listed = index.packs.map(({ id }) => id).sort();
  assert.deepEqual(listed, shipped, 'every pack in packs/ is in the index, and every indexed shipped pack is in packs/');
  for (const entry of index.packs) {
    assert.equal(entry.shipped, true, `${entry.id} is marked shipped (no external pack is listed here)`);
    const manifest = JSON.parse(readFileSync(join(root, 'packs', entry.id, 'pack.json'), 'utf8'));
    assert.equal(entry.cairn, manifest.cairn, `${entry.id}: the index carries the pack's Cairn range`);
    if (manifest.title) assert.equal(entry.title, manifest.title, `${entry.id}: title as in pack.json`);
    if (manifest.description) assert.equal(entry.description, manifest.description, `${entry.id}: description as in pack.json`);
    assert.equal(entry.path, `packs/${entry.id}`);
  }
});

test('lint: JavaScript modules parse', () => {
  const patterns = ['brain-adapters/**/*.mjs', 'cli/**/*.mjs', 'core/**/*.mjs', 'scripts/**/*.mjs', 'test/**/*.mjs'];
  for (const file of patterns.flatMap((pattern) =>
    globSync(pattern, { cwd: fileURLToPath(new URL('..', import.meta.url)) })
  ).sort()) {
    execFileSync(process.execPath, [
      '--check',
      fileURLToPath(new URL(`../${file}`, import.meta.url)),
    ]);
  }
});

test('a closed output pipe (cairn … | head -1) stops the CLI quietly; other stream errors still throw', async () => {
  const { EventEmitter } = await import('node:events');
  const { quietOnBrokenPipe } = await import('../cli/bin/cairn.mjs');
  const stream = new EventEmitter();
  const exits = [];
  quietOnBrokenPipe(stream, (code) => exits.push(code));
  stream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
  assert.equal(exits.length, 1);
  assert.throws(() => stream.emit('error', Object.assign(new Error('disk full'), { code: 'ENOSPC' })), /disk full/);
});
