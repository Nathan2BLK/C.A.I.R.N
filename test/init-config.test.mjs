import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { findVault } from '../core/brain/config.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');
// The Cairn home of a call that names none: a throwaway folder, never the repository or ~/.cairn.
const unsetHome = mkdtempSync(join(tmpdir(), 'cairn-test-home-'));
process.on('exit', () => rmSync(unsetHome, { recursive: true, force: true }));

function run(args, options = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: options.cwd ?? root,
    encoding: 'utf8',
    // Never '' for CAIRN_HOME: a blank one made the cwd (this repository) the home of the brain registry copies.
    env: { ...process.env, CAIRN_BRAIN: '', CAIRN_HOME: options.home ?? unsetHome, ...options.env },
  });
}

test('init creates a v2 vault from the template and refuses a non-empty target', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-init-'));
  try {
    const vault = join(sandbox, 'brain');
    const initialized = run(['init', '--vault', vault, '--owner', 'Ada']);
    assert.equal(initialized.status, 0, initialized.stderr);
    assert.match(initialized.stdout, /cairn install --dry-run/);
    assert.equal(JSON.parse(readFileSync(join(vault, '_brain', 'config.json'), 'utf8')).schema_version, 2);
    for (const folder of ['Inbox', 'Knowledge', 'Procedures', 'Systems', 'Teams', 'People',
      'Maps', 'Sources', 'Journal', 'Templates', 'Attachments']) {
      assert.equal(existsSync(join(vault, folder)), true, folder);
    }
    const lint = run(['brain', 'lint', '--json'], { env: { CAIRN_BRAIN: vault } });
    assert.equal(lint.status, 0, lint.stderr);
    assert.deepEqual(JSON.parse(lint.stdout).findings, []);
    const refused = run(['init', '--vault', vault]);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /non-empty/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('config path get set list validate keys and use --home', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-user-config-'));
  try {
    const home = join(sandbox, '.cairn');
    mkdirSync(home);
    writeFileSync(join(home, 'config.json'), JSON.stringify({
      vault: null,
      enabledPacks: [],
      preferences: {},
      backup: { remote: 'https://example.invalid/brain.git' },
    }));
    assert.equal(run(['config', 'path', '--home', home]).stdout.trim(), join(home, 'config.json'));
    assert.equal(run(['config', 'set', 'vault', 'C:\\vault', '--home', home]).status, 0);
    // enabledPacks is a dead key: refused with the command that works (finding 19).
    const dead = run(['config', 'set', 'enabledPacks', 'team,private', '--home', home]);
    assert.equal(dead.status, 1);
    assert.match(dead.stderr, /cairn pack enable/);
    assert.equal(run(['config', 'set', 'preferences.editor', 'obsidian', '--home', home]).status, 0);
    assert.equal(run(['config', 'get', 'vault', '--home', home]).stdout.trim(), 'C:\\vault');
    assert.deepEqual(JSON.parse(run(['config', 'list', '--home', home]).stdout), {
      vault: 'C:\\vault', enabledPacks: [], preferences: { editor: 'obsidian' },
      activeBrain: null, backup: { remote: 'https://example.invalid/brain.git' }, schema: 'cairn.config/1',
    });
    const invalid = run(['config', 'set', 'unknown', 'value', '--home', home]);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Unknown config key/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('findVault precedence is CAIRN_BRAIN then cwd then configured vault', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-find-vault-'));
  try {
    const [environment, local, configured] = ['environment', 'local', 'configured']
      .map((name) => join(sandbox, name));
    for (const vault of [environment, local, configured]) {
      mkdirSync(join(vault, '_brain'), { recursive: true });
      writeFileSync(join(vault, '_brain', 'config.json'), '{}');
    }
    const home = join(sandbox, '.cairn');
    mkdirSync(home);
    writeFileSync(join(home, 'config.json'), JSON.stringify({
      vault: configured, enabledPacks: [], preferences: {},
    }));
    const nested = join(local, 'nested');
    mkdirSync(nested);
    const env = { CAIRN_BRAIN: environment, CAIRN_HOME: home };
    assert.equal(findVault(nested, env), resolve(environment));
    assert.equal(findVault(nested, { ...env, CAIRN_BRAIN: '' }), resolve(local));
    assert.equal(findVault(join(sandbox, 'elsewhere'), { ...env, CAIRN_BRAIN: '' }), resolve(configured));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('init without --vault makes the brain where setup does, never in the working folder, and prints copyable next steps (finding 26)', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-init-default-'));
  try {
    const home = join(sandbox, 'user home');
    const cwd = join(sandbox, 'elsewhere');
    mkdirSync(cwd, { recursive: true });
    mkdirSync(join(home, 'Documents'), { recursive: true });
    const result = run(['init'], { cwd, env: { HOME: home, USERPROFILE: home } });
    assert.equal(result.status, 0, result.stderr);
    const brain = join(home, 'Documents', 'cairn-brain');
    assert.ok(existsSync(join(brain, '_brain', 'config.json')), 'Documents/cairn-brain, like setup');
    assert.equal(existsSync(join(cwd, 'brain')), false, 'nothing in the working folder');
    assert.doesNotMatch(result.stdout, /set CAIRN_BRAIN=/, 'no cmd.exe-only syntax');
    const quoted = process.platform === 'win32' ? `"${brain}"` : `'${brain}'`;
    assert.ok(result.stdout.includes(`cairn config set vault ${quoted}`), result.stdout);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('init --git without git makes the brain and warns instead of leaving a half-made one (finding 25)', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-init-nogit-'));
  try {
    const vault = join(sandbox, 'b');
    const empty = join(sandbox, 'empty-path');
    mkdirSync(empty);
    const result = run(['init', '--vault', vault, '--git'], { env: { PATH: empty, Path: empty } });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /git init skipped \(git not found\)/);
    assert.equal(existsSync(join(vault, '_brain', 'config.json')), true);
    const file = join(sandbox, 'a-file');
    writeFileSync(file, 'x');
    const refused = run(['init', '--vault', file]);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /it is a file, not a folder/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
