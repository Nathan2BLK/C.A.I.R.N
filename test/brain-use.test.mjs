import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/brain-exchange', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');

function run(home, vault, ...args) {
  return spawnSync(process.execPath, [cli, 'brain', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env, CAIRN_HOME: home, CAIRN_BRAIN: vault,
    },
  });
}

function safeVault(sandbox, name = 'vault') {
  const vault = join(sandbox, name);
  cpSync(join(fixtures, 'vault'), vault, { recursive: true });
  rmSync(join(vault, 'Knowledge', 'Secret note.md'));
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({
    schema_version: 2, vault_id: `${name}-test`, owner: 'test-owner',
  }));
  return vault;
}

test('brain use sets the active brain; search/get/context default to it and --brain still overrides', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-brain-use-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  mkdirSync(home, { recursive: true });
  const vault = safeVault(sandbox, 'vault');
  const pod = safeVault(sandbox, 'pod');

  assert.equal(run(home, vault, 'brains', 'add', 'data-pod', '--kind', 'pod', '--path', pod,
    '--access', 'read').status, 0);

  const used = run(home, vault, 'use', 'data-pod');
  assert.equal(used.status, 0, used.stderr);
  assert.match(used.stdout, /Active brain set to data-pod/);
  assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).activeBrain, 'data-pod');

  // `list` reflects the active brain.
  const listed = run(home, vault, 'list');
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /data-pod \[pod, read\].*\[active\]/);

  // search/get/context default to the active brain without --brain.
  const searched = run(home, vault, 'search', 'internal', '--json');
  assert.equal(searched.status, 0, searched.stderr);
  const results = JSON.parse(searched.stdout);
  assert.ok(results.length > 0);
  assert.ok(results.every((result) => result.brain === 'data-pod'));

  const gotten = run(home, vault, 'get', 'Internal note', '--json');
  assert.equal(gotten.status, 0, gotten.stderr);
  assert.equal(JSON.parse(gotten.stdout).brain, 'data-pod');

  const context = run(home, vault, 'context', '--json');
  assert.equal(context.status, 0, context.stderr);

  // An explicit --brain overrides the default by targeting the own vault path directly.
  const overridden = run(home, vault, 'search', 'internal', '--brain', vault, '--json');
  assert.equal(overridden.status, 0, overridden.stderr);
  const overriddenResults = JSON.parse(overridden.stdout);
  assert.ok(overriddenResults.every((result) => result.brain === vault));

  // `brain use own` resets to the own vault.
  const reset = run(home, vault, 'use', 'own');
  assert.equal(reset.status, 0, reset.stderr);
  assert.match(reset.stdout, /reset to own vault/);
  assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).activeBrain, null);
  const searchedOwn = run(home, vault, 'search', 'internal', '--json');
  assert.equal(searchedOwn.status, 0, searchedOwn.stderr);
  assert.ok(JSON.parse(searchedOwn.stdout).every((result) => result.brain === undefined));
});

test('brain use refuses an unregistered id and a URL-backed brain', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-brain-use-bad-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  mkdirSync(home, { recursive: true });
  const vault = safeVault(sandbox);

  const missing = run(home, vault, 'use', 'does-not-exist');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /not registered/);

  assert.equal(run(home, vault, 'brains', 'add', 'remote', '--kind', 'provider',
    '--url', 'https://example.test/brain', '--access', 'read').status, 0);
  const urlBacked = run(home, vault, 'use', 'remote');
  assert.equal(urlBacked.status, 1);
  assert.match(urlBacked.stderr, /URL-backed/);
});

test('cross-brain reads (default active brain, or an explicit --brain) apply the same classification ceiling as MCP; the own vault does not', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-brain-use-ceiling-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  mkdirSync(home, { recursive: true });
  const vault = safeVault(sandbox, 'vault');
  const pod = safeVault(sandbox, 'pod');
  assert.equal(run(home, vault, 'brains', 'add', 'data-pod', '--kind', 'pod', '--path', pod,
    '--access', 'read').status, 0);

  // Own vault: every classification is visible, including restricted and unlabeled.
  const own = run(home, vault, 'search', 'note', '--json');
  assert.equal(own.status, 0, own.stderr);
  const ownTitles = JSON.parse(own.stdout).map((result) => result.title);
  assert.ok(ownTitles.includes('Restricted note'), JSON.stringify(ownTitles));
  assert.ok(ownTitles.includes('Unlabeled note'), JSON.stringify(ownTitles));

  // Explicit --brain: only public/internal classifications with non-red privacy cross the boundary
  // ("Public note" is deliberately privacy: red in the fixture and stays excluded too).
  const explicit = run(home, vault, 'search', 'note', '--brain', 'data-pod', '--json');
  assert.equal(explicit.status, 0, explicit.stderr);
  const explicitTitles = JSON.parse(explicit.stdout).map((result) => result.title);
  assert.ok(explicitTitles.includes('Internal note'), JSON.stringify(explicitTitles));
  assert.ok(!explicitTitles.includes('Public note'), JSON.stringify(explicitTitles));
  assert.ok(!explicitTitles.includes('Restricted note'), JSON.stringify(explicitTitles));
  assert.ok(!explicitTitles.includes('Unlabeled note'), JSON.stringify(explicitTitles));

  // The stored active brain default applies the same ceiling, not just an explicit --brain.
  assert.equal(run(home, vault, 'use', 'data-pod').status, 0);
  const active = run(home, vault, 'search', 'note', '--json');
  assert.equal(active.status, 0, active.stderr);
  const activeTitles = JSON.parse(active.stdout).map((result) => result.title);
  assert.deepEqual([...activeTitles].sort(), [...explicitTitles].sort());

  // get mirrors the same ceiling: a restricted cross-brain note reads as not found.
  const blocked = run(home, vault, 'get', 'Restricted note', '--json');
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /not found/i);
  const allowed = run(home, vault, 'get', 'Internal note', '--json');
  assert.equal(allowed.status, 0, allowed.stderr);
});

test('a stale active brain (removed from the registry) is refused with a clear message, not silently the own vault', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-brain-use-stale-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  mkdirSync(home, { recursive: true });
  const vault = safeVault(sandbox, 'vault');
  const pod = safeVault(sandbox, 'pod');
  assert.equal(run(home, vault, 'brains', 'add', 'data-pod', '--kind', 'pod', '--path', pod,
    '--access', 'read').status, 0);
  assert.equal(run(home, vault, 'use', 'data-pod').status, 0);

  assert.equal(run(home, vault, 'brains', 'remove', 'data-pod').status, 0);
  const searched = run(home, vault, 'search', 'note', '--json');
  assert.equal(searched.status, 1);
  assert.match(searched.stderr, /Active brain 'data-pod' is no longer registered/);
  assert.match(searched.stderr, /cairn brain use own/);

  // Re-register at a path that no longer exists: a distinct, equally clear refusal.
  assert.equal(run(home, vault, 'brains', 'add', 'data-pod', '--kind', 'pod', '--path',
    join(sandbox, 'does-not-exist'), '--access', 'read').status, 0);
  const unreachable = run(home, vault, 'context', '--json');
  assert.equal(unreachable.status, 1);
  assert.match(unreachable.stderr, /Active brain 'data-pod' is not reachable/);

  // Recovers cleanly once reset.
  assert.equal(run(home, vault, 'use', 'own').status, 0);
  assert.equal(run(home, vault, 'search', 'note', '--json').status, 0);
});

test('brain add and list are aliases of brains add and brains list', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-brain-alias-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  mkdirSync(home, { recursive: true });
  const vault = safeVault(sandbox);
  const pod = safeVault(sandbox, 'pod');

  const added = run(home, vault, 'add', 'data-pod', '--kind', 'pod', '--path', pod, '--access', 'read');
  assert.equal(added.status, 0, added.stderr);
  assert.match(added.stdout, /Registered data-pod/);

  const listed = run(home, vault, 'list');
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /data-pod \[pod, read\]/);
});
