import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  CHAINED_HOOK, GUARD_MARKER, guardStatus, hookScript, installGuard, runGuard, uninstallGuard,
} from '../core/brain/guard.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');
// A test may run from a git hook (pre-push), which exports GIT_DIR and friends: never let them leak.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
// Built at run time so the scanner of this repository does not see a token in the test source.
const TOKEN = `ghp_${'a1'.repeat(18)}`;
const NOTE = `---\nid: 0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b\ntype: concept\nsummary: A clean concept note with a summary long enough for the lint rule.\nowner: o\norigin: t\nvisibility: personal\nclassification: internal\nprivacy: green\n---\n# Clean\n`;

function git(cwd, ...args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...env, GIT_TERMINAL_PROMPT: '0' } });
}

function repo(sub = '.') {
  const top = mkdtempSync(join(tmpdir(), 'cairn-guard-'));
  git(top, 'init', '-q');
  git(top, 'config', 'user.email', 'test@example.invalid');
  git(top, 'config', 'user.name', 'Test');
  git(top, 'config', 'core.autocrlf', 'false');
  const vault = join(top, sub);
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ schema_version: 2, vault_id: 't', owner: 'o' }));
  return { top, vault, hooks: join(top, '.git', 'hooks') };
}

function commit(top, message) {
  return git(top, 'commit', '-q', '-m', message);
}

test('hook script: absolute node and CLI paths with forward slashes, Windows paths included; unsafe paths refused', () => {
  const script = hookScript({ node: 'C:\\Program Files\\nodejs\\node.exe', cli: 'C:\\Users\\me\\cairn\\cli\\bin\\cairn.mjs', vault: 'brain', strict: true });
  assert.ok(script.startsWith('#!/bin/sh\n'));
  assert.ok(script.includes(GUARD_MARKER));
  assert.ok(script.includes('cairn_node="C:/Program Files/nodejs/node.exe"'));
  assert.ok(script.includes('cairn_cli="C:/Users/me/cairn/cli/bin/cairn.mjs"'));
  assert.ok(script.includes('brain guard run --vault "brain" --strict'));
  assert.ok(!script.includes('\\'), 'no backslash: Git for Windows runs the hook with sh');
  assert.ok(!script.includes('\r'), 'LF line endings');
  assert.throws(() => hookScript({ node: '/opt/$HOME/node', cli: '/x/cairn.mjs' }), /quote, \$, backtick/);
});

test('guard: a staged secret blocks the commit, a clean note passes, the index is read and not the disk', () => {
  const { top, vault } = repo();
  try {
    const installed = installGuard(vault);
    assert.equal(installed.installed, true);
    assert.equal(installed.strict, false);
    assert.equal(installed.launcher.found, true);

    writeFileSync(join(vault, 'Clean.md'), NOTE);
    git(top, 'add', '-A');
    const clean = commit(top, 'clean');
    assert.equal(clean.status, 0, clean.stderr);

    writeFileSync(join(vault, 'Leak.md'), `${NOTE}\ntoken = ${TOKEN}\n`);
    git(top, 'add', 'Leak.md');
    const leak = commit(top, 'leak');
    assert.notEqual(leak.status, 0);
    assert.match(leak.stderr, /secret  Leak\.md:13 looks like a GitHub token/);
    assert.match(leak.stderr, /Commit blocked by cairn brain guard/);
    assert.ok(!leak.stderr.includes(TOKEN), 'the secret itself is never printed');
    assert.equal(git(top, 'log', '--oneline').stdout.trim().split('\n').length, 1);

    // Fixed on disk but not staged: the staged copy still holds the secret.
    writeFileSync(join(vault, 'Leak.md'), NOTE.replace('Clean', 'Leak'));
    assert.equal(runGuard(vault).blocked, true);
    git(top, 'add', 'Leak.md');
    assert.equal(runGuard(vault).blocked, false);
    assert.equal(commit(top, 'fixed').status, 0);

    writeFileSync(join(vault, '.env'), 'NAME=value\n');
    git(top, 'add', '.env');
    const risky = runGuard(vault);
    assert.equal(risky.secrets[0].rule, 'risky-file');
    assert.equal(risky.blocked, true);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('guard: lint findings warn, and block only when installed with --strict', () => {
  const { top, vault } = repo('brain');
  try {
    installGuard(vault);
    writeFileSync(join(top, 'README.md'), '# Outside the vault\n');
    writeFileSync(join(vault, 'Draft.md'), '---\ntype: concept\n---\n# Draft\n');
    git(top, 'add', '-A');
    const report = runGuard(vault);
    assert.deepEqual([...new Set(report.lint.map(({ file }) => file))], ['brain/Draft.md'], 'only staged notes of the vault are linted');
    const warned = commit(top, 'draft');
    assert.equal(warned.status, 0, warned.stderr);
    assert.match(warned.stderr, /lint finding\(s\) on staged notes \(warning only/);

    const strict = installGuard(vault, { strict: true });
    assert.equal(strict.strict, true);
    assert.ok(readFileSync(join(top, '.git', 'hooks', 'pre-commit'), 'utf8').includes('--vault "brain" --strict'));
    writeFileSync(join(vault, 'Draft 2.md'), '---\ntype: concept\n---\n# Draft 2\n');
    git(top, 'add', '-A');
    const blocked = commit(top, 'draft 2');
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /Commit blocked by cairn brain guard \(strict\)/);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('guard: a foreign hook is kept and run first, --no-chain refuses, uninstall restores it byte for byte', () => {
  const { top, vault, hooks } = repo();
  try {
    const foreign = '#!/bin/sh\necho foreign hook ran >&2\nexit 0\n';
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, 'pre-commit'), foreign);
    chmodSync(join(hooks, 'pre-commit'), 0o755);

    assert.throws(() => installGuard(vault, { chain: false }), /not Cairn's is already installed[\s\S]*Nothing changed/);
    assert.equal(readFileSync(join(hooks, 'pre-commit'), 'utf8'), foreign);

    const installed = installGuard(vault);
    assert.equal(installed.chained, true);
    assert.match(installed.actions[0], /kept your existing hook as pre-commit\.before-cairn/);
    assert.equal(readFileSync(join(hooks, CHAINED_HOOK), 'utf8'), foreign);
    assert.equal(installGuard(vault).chained, true, 'installing again refreshes, never chains itself');

    writeFileSync(join(vault, 'Clean.md'), NOTE);
    git(top, 'add', '-A');
    const ran = commit(top, 'clean');
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(ran.stderr, /foreign hook ran/);

    // A failing foreign hook still stops the commit.
    writeFileSync(join(hooks, CHAINED_HOOK), '#!/bin/sh\necho foreign says no >&2\nexit 3\n');
    writeFileSync(join(vault, 'Other.md'), NOTE.replace('Clean', 'Other'));
    git(top, 'add', '-A');
    const refused = commit(top, 'other');
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /foreign says no/);
    writeFileSync(join(hooks, CHAINED_HOOK), foreign);

    const removed = uninstallGuard(vault);
    assert.equal(removed.installed, false);
    assert.equal(readFileSync(join(hooks, 'pre-commit'), 'utf8'), foreign);
    assert.equal(existsSync(join(hooks, CHAINED_HOOK)), false);
    assert.throws(() => uninstallGuard(vault), /not Cairn's: left as it is/);
    assert.equal(guardStatus(vault).foreignHook, true);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('CLI: brain guard install, status, run and uninstall with --vault and --json', () => {
  const { top, vault, hooks } = repo();
  const notRepo = mkdtempSync(join(tmpdir(), 'cairn-guard-none-'));
  const run = (...args) => spawnSync(process.execPath, [cli, 'brain', 'guard', ...args], {
    cwd: root, encoding: 'utf8', env: { ...env, CAIRN_HOME: join(top, 'home') },
  });
  try {
    assert.match(run('status', '--vault', vault).stdout, /Guard: not installed/);
    const installed = run('install', '--vault', vault, '--strict');
    assert.equal(installed.status, 0, installed.stderr);
    assert.match(installed.stdout, /Installed \.git\/hooks\/pre-commit \(strict/);
    const status = JSON.parse(run('status', '--vault', vault, '--json').stdout);
    assert.deepEqual([status.installed, status.strict, status.chained, status.hook], [true, true, false, '.git/hooks/pre-commit']);

    writeFileSync(join(vault, 'Leak.md'), `token = ${TOKEN}\n`);
    git(top, 'add', '-A');
    const blocked = run('run', '--vault', vault, '--json');
    assert.equal(blocked.status, 1);
    assert.equal(JSON.parse(blocked.stdout).secrets.length, 1);

    assert.equal(run('uninstall', '--vault', vault).status, 0);
    assert.equal(existsSync(join(hooks, 'pre-commit')), false);
    assert.match(run('install', '--vault', notRepo).stderr, /not in a git repository/);
    assert.equal(run('install', '--vault', vault, '--bogus').status, 1);
    assert.equal(run('explode', '--vault', vault).status, 1);
  } finally {
    rmSync(top, { recursive: true, force: true });
    rmSync(notRepo, { recursive: true, force: true });
  }
});
