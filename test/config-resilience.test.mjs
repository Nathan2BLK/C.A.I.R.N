// A broken, empty, BOM-prefixed or newer config.json never crashes Cairn, never disconnects the brain, and
// doctor names the problem (CLI audit findings 1, 3, 14, 15, 16, 17, 18, 19, 31, 32).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { findVault } from '../core/brain/config.mjs';
import { configWarnings, loadConfig, setConfigValue, updateConfig, validateConfig } from '../core/config.mjs';
import { readUserConfig } from '../core/config/user-config.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-config-resilience-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  return { root, home, config: join(home, 'config.json') };
}

function run(args, { root, home, cwd } = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: cwd ?? root,
    encoding: 'utf8',
    env: { ...process.env, HOME: root, USERPROFILE: root, CAIRN_HOME: home, CAIRN_BRAIN: '' },
  });
}

function brain(root, name = 'brain') {
  const vault = join(root, name);
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), '{"schema_version":2}\n');
  return vault;
}

const BAD_CONFIGS = [
  ['truncated', '{"vault":'],
  ['null', 'null'],
  ['array', '[]'],
  ['wrong vault type', '{"vault":42}'],
];

for (const [label, content] of BAD_CONFIGS) {
  test(`doctor survives a ${label} config.json: no stack trace, a config-invalid finding, exit 2`, (t) => {
    const box = sandbox(t);
    writeFileSync(box.config, content);
    for (const args of [['doctor'], ['doctor', '--json'], ['doctor', '--fix'], ['doctor', '--fix', '--json']]) {
      const result = run([...args, '--home', box.home], box);
      assert.doesNotMatch(result.stderr, /^\s+at /m, `${args.join(' ')}: no stack trace`);
      assert.ok([0, 1, 2].includes(result.status), `${args.join(' ')} exit ${result.status}`);
    }
    const json = run(['doctor', '--json', '--home', box.home], box);
    assert.equal(json.status, 2, 'an error finding exits 2');
    const report = JSON.parse(json.stdout);
    const invalid = report.findings.filter(({ rule }) => rule === 'config-invalid');
    assert.equal(invalid.length, 1, 'one config-invalid finding, not one per reader');
    assert.equal(invalid[0].severity, 'error');
    assert.match(invalid[0].fix, /Fix or delete/);
  });
}

test('an empty or BOM-prefixed config.json works everywhere (doctor, config, install dry run)', (t) => {
  const box = sandbox(t);
  for (const content of ['', '  \n', '\uFEFF{"vault":null}']) {
    writeFileSync(box.config, content);
    const doctor = run(['doctor', '--json', '--home', box.home], box);
    assert.doesNotMatch(doctor.stderr, /^\s+at /m);
    assert.equal(JSON.parse(doctor.stdout).findings.some(({ rule }) => rule === 'config-invalid'), false, JSON.stringify(content));
    const list = run(['config', 'list', '--home', box.home], box);
    assert.equal(list.status, 0, list.stderr);
    assert.equal(JSON.parse(list.stdout).vault, null);
    const install = run(['install', '--home', box.home], box);
    assert.equal(install.status, 0, install.stderr);
  }
  // An empty file is recovered by `config set`.
  writeFileSync(box.config, '');
  const vault = brain(box.root);
  assert.equal(run(['config', 'set', 'vault', vault, '--home', box.home], box).status, 0);
  assert.equal(JSON.parse(readFileSync(box.config, 'utf8')).vault, vault);
});

test('a corrupt config.json names the file in every reader', (t) => {
  const box = sandbox(t);
  writeFileSync(box.config, '{"vault":');
  for (const args of [['install'], ['config', 'list'], ['pack', 'enable', 'life'], ['backup', 'status']]) {
    const result = run([...args, '--home', box.home], box);
    assert.equal(result.status, 1, args.join(' '));
    assert.ok(result.stderr.includes(box.config), `${args.join(' ')} names the file: ${result.stderr}`);
    assert.doesNotMatch(result.stderr, /^\s+at /m);
  }
  assert.throws(() => readUserConfig({ home: box.home }), (error) => error.message.includes(box.config) && /Fix or delete/.test(error.message));
});

test('an unknown key (a newer Cairn) is kept and ignored: the brain stays connected and doctor warns', (t) => {
  const box = sandbox(t);
  const vault = brain(box.root, 'my brain é');
  writeFileSync(box.config, JSON.stringify({ vault, futureFeature: 1, ignoredTools: ['cursor', 'kiro'] }));
  assert.equal(findVault(join(box.root, 'elsewhere'), { CAIRN_HOME: box.home }), resolve(vault));
  const get = run(['config', 'get', 'vault', '--home', box.home], box);
  assert.equal(get.status, 0, get.stderr);
  assert.equal(get.stdout.trim(), vault);
  assert.equal(run(['config', 'set', 'preferences.x', '1', '--home', box.home], box).status, 0);
  const stored = JSON.parse(readFileSync(box.config, 'utf8'));
  assert.equal(stored.futureFeature, 1, 'config set keeps the unknown key');
  assert.deepEqual(stored.ignoredTools, ['cursor', 'kiro'], 'and the unknown tool id');
  assert.equal(stored.preferences.x, 1);
  const info = run(['brain', 'info', '--json'], { ...box, cwd: box.root });
  assert.equal(info.status, 0, info.stderr);
  const report = JSON.parse(run(['doctor', '--json', '--home', box.home], box).stdout);
  const warnings = report.findings.filter(({ rule }) => rule === 'config-unknown-key');
  assert.deepEqual(warnings.map(({ severity }) => severity), ['warn', 'warn']);
  assert.ok(warnings.some(({ message }) => /futureFeature/.test(message)));
  assert.ok(warnings.some(({ message }) => /cursor/.test(message)));
  // A key the user types is still refused.
  const typed = run(['config', 'set', 'futureFeature', '2', '--home', box.home], box);
  assert.equal(typed.status, 1);
  assert.match(typed.stderr, /Unknown config key/);
});

test('updateConfig and validateConfig carry unknown keys; configWarnings lists them', (t) => {
  const box = sandbox(t);
  writeFileSync(box.config, JSON.stringify({ vault: null, laterKey: { a: 1 } }));
  assert.equal(validateConfig({ laterKey: true }), true);
  updateConfig((config) => setConfigValue(config, 'activeBrain', 'work'), { home: box.home });
  assert.deepEqual(loadConfig({ home: box.home }).laterKey, { a: 1 });
  assert.deepEqual(configWarnings({ laterKey: 1, ignoredTools: ['kiro'] }).map(({ key }) => key), ['laterKey']);
});

test('the brain stays found when another config key has a wrong value', (t) => {
  const box = sandbox(t);
  const vault = brain(box.root);
  writeFileSync(box.config, JSON.stringify({ vault, packs: 'dev' }));
  assert.equal(findVault(join(box.root, 'elsewhere'), { CAIRN_HOME: box.home }), resolve(vault));
});

test('config get and set: dotted preferences round-trip, unset prints nothing, vault is stored absolute', (t) => {
  const box = sandbox(t);
  assert.equal(run(['config', 'set', 'preferences.a.b', '1', '--home', box.home], box).status, 0);
  assert.equal(run(['config', 'get', 'preferences.a.b', '--home', box.home], box).stdout, '1\n');
  const unset = run(['config', 'get', 'vault', '--home', box.home], box);
  assert.equal(unset.status, 0);
  assert.equal(unset.stdout, '', 'an unset key prints nothing, not "null"');
  const cwd = join(box.root, 'work');
  mkdirSync(cwd);
  const relative = run(['config', 'set', 'vault', './relbrain', '--home', box.home], { ...box, cwd });
  assert.equal(relative.status, 0, relative.stderr);
  assert.match(relative.stderr, /does not exist yet/, 'a missing folder is accepted with a warning');
  assert.equal(JSON.parse(readFileSync(box.config, 'utf8')).vault, join(cwd, 'relbrain'));
  assert.equal(setConfigValue(loadConfig({ home: box.home }), 'vault', '~/brain').vault, join(homedir(), 'brain'));
  assert.equal(setConfigValue(loadConfig({ home: box.home }), 'vault', 'C:\\vault').vault, 'C:\\vault');
});

test('config set enabledPacks is refused with the command that works', () => {
  assert.throws(() => setConfigValue(loadConfig({ home: '/nonexistent-cairn-home' }), 'enabledPacks', 'dev'), /cairn pack enable/);
  // Still accepted on read (older files).
  assert.equal(validateConfig({ enabledPacks: ['dev'] }), true);
});

test('doctor --vault with a missing folder is a vault-missing finding', (t) => {
  const box = sandbox(t);
  const result = run(['doctor', '--json', '--home', box.home, '--vault', join(box.root, 'nope')], box);
  const report = JSON.parse(result.stdout);
  const missing = report.findings.find(({ rule }) => rule === 'vault-missing');
  assert.equal(missing?.severity, 'warn');
  assert.match(missing.message, /is not reachable/);
});

test('doctor exits 0 on a clean home and 2 on an unreadable pack lock', (t) => {
  const box = sandbox(t);
  const clean = run(['doctor', '--json', '--home', box.home], box);
  const findings = JSON.parse(clean.stdout).findings;
  assert.equal(clean.status, findings.some(({ severity }) => severity === 'error') ? 2 : 0);
  writeFileSync(join(box.home, 'packs.lock.json'), '{"x');
  const locked = run(['doctor', '--home', box.home], box);
  assert.match(locked.stdout, /lock-invalid/);
  assert.equal(locked.status, 2);
});
