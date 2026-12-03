import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/brain-exchange', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');

function run(vault, ...args) {
  return spawnSync(process.execPath, [cli, 'brain', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CAIRN_BRAIN: vault },
  });
}

function runWithEnv(vault, extraEnv, ...args) {
  return spawnSync(process.execPath, [cli, 'brain', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv, CAIRN_BRAIN: vault },
  });
}

function safeVault(sandbox) {
  const vault = join(sandbox, 'vault');
  cpSync(join(fixtures, 'vault'), vault, { recursive: true });
  rmSync(join(vault, 'Knowledge', 'Secret note.md'));
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({
    schema_version: 2,
    vault_id: 'personal-test',
    owner: 'test-owner',
  }));
  return vault;
}

function proposalPath(vault) {
  const directory = join(vault, '_brain', 'proposals');
  const [name] = readdirSync(directory);
  return join(directory, name);
}

test('share propose is non-mutating and apply requires explicit approval', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-bridge-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = safeVault(sandbox);
  const target = join(sandbox, 'pod');
  mkdirSync(target);
  assert.equal(run(vault, 'brains', 'add', 'pod', '--kind', 'pod', '--path', target,
    '--access', 'write').status, 0);

  const proposed = run(vault, 'share', 'propose', '--to', target, '--namespace', 'personal');
  assert.equal(proposed.status, 0, proposed.stderr);
  assert.deepEqual(readdirSync(target), []);
  const proposal = proposalPath(vault);
  const details = JSON.parse(readFileSync(proposal, 'utf8'));
  assert.equal(details.notes.length, 1);
  assert.equal(details.notes[0].diff.status, 'new');
  assert.match(details.notes[0].reason, /passes the share gate/);

  const refused = run(vault, 'share', 'apply', proposal);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /requires --approve/);
  assert.deepEqual(readdirSync(target), []);

  const applied = run(vault, 'share', 'apply', proposal, '--approve', 'all');
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /Written: 1/);
  assert.ok(readdirSync(join(target, 'personal'), { recursive: true }).some((path) => path.endsWith('.md')));
  const log = readFileSync(join(vault, '_brain', 'share-log.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(log.length, 2);
  assert.equal(log[0].who, 'test-owner');
  assert.equal(log[0].target, target);
  assert.match(log[0].hash, /^[a-f0-9]{64}$/);
  assert.deepEqual(log.map((entry) => entry.status), ['pending', 'done']);

  const again = run(vault, 'share', 'apply', proposal, '--approve', 'all');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /Unchanged: 1/);
  assert.equal(readdirSync(join(vault, '_brain', 'proposals')).length, 1);
});

test('share apply rechecks the gate and refuses changed approved notes', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-bridge-stale-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = safeVault(sandbox);
  const target = join(sandbox, 'pod');
  mkdirSync(target);
  assert.equal(run(vault, 'brains', 'add', 'pod', '--kind', 'pod', '--path', target,
    '--access', 'write').status, 0);
  assert.equal(run(vault, 'share', 'propose', '--to', target).status, 0);
  const proposal = proposalPath(vault);
  const internal = join(vault, 'Knowledge', 'Internal note.md');
  writeFileSync(internal, readFileSync(internal, 'utf8').replace('privacy: green', 'privacy: red'));

  const result = run(vault, 'share', 'apply', proposal, '--approve', 'all');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /changed after proposal/i);
  assert.deepEqual(readdirSync(target), []);
});

test('share apply refuses dirty git targets', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-bridge-git-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = safeVault(sandbox);
  const target = join(sandbox, 'pod');
  mkdirSync(target);
  assert.equal(run(vault, 'brains', 'add', 'pod', '--kind', 'pod', '--path', target,
    '--access', 'write').status, 0);
  assert.equal(run(vault, 'share', 'propose', '--to', target).status, 0);
  assert.equal(spawnSync('git', ['init', target], { encoding: 'utf8' }).status, 0);
  writeFileSync(join(target, 'local.md'), 'uncommitted');

  const result = run(vault, 'share', 'apply', proposalPath(vault), '--approve', 'all');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /tree is dirty/i);
  assert.equal(existsSync(join(target, 'cairn-personal-test')), false);
});

test('share apply refuses unregistered and read-only targets for writes', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-bridge-access-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = safeVault(sandbox);
  const target = join(sandbox, 'pod');
  mkdirSync(target);

  assert.equal(run(vault, 'share', 'propose', '--to', target).status, 0);
  let result = run(vault, 'share', 'apply', proposalPath(vault), '--approve', 'all');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not registered/i);

  assert.equal(run(vault, 'brains', 'add', 'pod', '--kind', 'pod', '--path', target,
    '--access', 'read').status, 0);
  result = run(vault, 'share', 'apply', proposalPath(vault), '--approve', 'all');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /does not grant write access/i);
  assert.deepEqual(readdirSync(target), []);
});

test('share apply refuses an unregistered brain id for writes', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-bridge-id-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = safeVault(sandbox);
  const proposal = join(vault, '_brain', 'proposal.json');
  mkdirSync(join(sandbox, 'target'));
  assert.equal(run(vault, 'share', 'propose', '--to', join(sandbox, 'target')).status, 0);
  const details = JSON.parse(readFileSync(proposalPath(vault), 'utf8'));
  details.target.reference = 'missing-pod';
  writeFileSync(proposal, `${JSON.stringify(details)}\n`);

  const result = run(vault, 'share', 'apply', proposal, '--approve', 'all');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not registered/i);
});

test('share apply refuses a namespace junction that escapes the target', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-bridge-junction-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = safeVault(sandbox);
  const target = join(sandbox, 'pod');
  const outside = join(sandbox, 'outside');
  mkdirSync(target);
  mkdirSync(outside);
  mkdirSync(join(target, '_brain'));
  writeFileSync(join(target, '_brain', 'config.json'), '{}');
  assert.equal(run(vault, 'brains', 'add', 'pod', '--kind', 'pod', '--path', target,
    '--access', 'write').status, 0);
  assert.equal(run(vault, 'share', 'propose', '--to', target, '--namespace', 'shared').status, 0);

  const link = join(target, 'Knowledge');
  try {
    symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    t.skip(`Cannot create junction or symlink: ${error.message}`);
    return;
  }

  const result = run(vault, 'share', 'apply', proposalPath(vault), '--approve', 'all');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /outside target root/i);
  assert.deepEqual(readdirSync(outside), []);
});

test('share apply fails closed when git cannot be run', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-bridge-no-git-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = safeVault(sandbox);
  const target = join(sandbox, 'pod');
  mkdirSync(target);
  assert.equal(run(vault, 'brains', 'add', 'pod', '--kind', 'pod', '--path', target,
    '--access', 'write').status, 0);
  assert.equal(run(vault, 'share', 'propose', '--to', target).status, 0);

  const result = runWithEnv(vault, { PATH: '', Path: '' }, 'share', 'apply',
    proposalPath(vault), '--approve', 'all');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Cannot determine whether target git tree is clean/i);
  assert.deepEqual(readdirSync(target), []);
});

test('brains registry preserves kind and cross-brain search reuses read-only retrieval', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-brains-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = safeVault(sandbox);
  const pod = join(sandbox, 'pod');
  cpSync(join(fixtures, 'vault'), pod, { recursive: true });
  rmSync(join(pod, 'Knowledge', 'Secret note.md'));

  const added = run(vault, 'brains', 'add', 'data-pod', '--kind', 'pod', '--path', pod, '--access', 'read');
  assert.equal(added.status, 0, added.stderr);
  const listed = run(vault, 'brains', 'list');
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /data-pod \[pod, read\].*\(local\)/);
  assert.doesNotMatch(listed.stdout, /\[team,/);

  const searched = run(vault, 'search', 'internal', '--brain', 'data-pod', '--json');
  assert.equal(searched.status, 0, searched.stderr);
  const results = JSON.parse(searched.stdout);
  assert.ok(results.some((result) => result.title === 'Internal note'));
  assert.ok(results.every((result) => result.brain === 'data-pod'));
  assert.equal(existsSync(join(pod, '_brain', 'cache')), false);

  assert.equal(run(vault, 'brains', 'remove', 'data-pod').status, 0);
  assert.doesNotMatch(run(vault, 'brains', 'list').stdout, /data-pod/);
});
