import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { lockStaleReason, withFileLock, writeFileAtomic } from '../core/fs/atomic.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');
const N = 8;
const WORDS = ['amber', 'basalt', 'cobalt', 'dune', 'ember', 'fjord', 'glacier', 'harbor', 'island', 'jasper'];

function launch(args, env) {
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { cwd: root, env: { ...process.env, ...env } });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => done({ status, stderr }));
  });
}

async function all(runs) {
  const results = await Promise.all(runs);
  for (const result of results) assert.equal(result.status, 0, result.stderr);
}

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-concurrency-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeVault(dir, name = 'vault') {
  const vault = join(dir, name);
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ schema_version: 2, vault_id: `${name}-test`, owner: 'test-owner' }));
  return vault;
}

const leftovers = (dir) => readdirSync(dir).filter((name) => name.endsWith('.tmp') || name.endsWith('.lock') || name.endsWith('.stale'));

test('parallel config writers from the CLI and the hub path lose no update and never tear config.json', async (t) => {
  const home = join(sandbox(t), '.cairn');
  const hubWriter = (index) => `import { updateUserConfig } from ${JSON.stringify(new URL('../core/config/user-config.mjs', import.meta.url).href)};
updateUserConfig((config) => ({ ...config, preferences: { ...(config.preferences ?? {}), hub${index}: ${index} } }), { home: ${JSON.stringify(home)} });`;
  await all([
    ...Array.from({ length: N }, (_, index) => launch([cli, 'config', 'set', `preferences.cli${index}`, String(index), '--home', home])),
    ...Array.from({ length: N }, (_, index) => launch(['--input-type=module', '-e', hubWriter(index)])),
  ]);
  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  for (let index = 0; index < N; index += 1) {
    assert.equal(config.preferences[`cli${index}`], index, `cli${index} lost`);
    assert.equal(config.preferences[`hub${index}`], index, `hub${index} lost`);
  }
  assert.deepEqual(leftovers(home), []);
});

test('parallel brain adds keep every brain in the registry', async (t) => {
  const dir = sandbox(t);
  const home = join(dir, '.cairn');
  const vault = makeVault(dir);
  const pods = Array.from({ length: N }, (_, index) => makeVault(dir, `pod${index}`));
  await all(pods.map((pod, index) => launch([cli, 'brain', 'add', `pod-${index}`, '--kind', 'pod', '--path', pod, '--access', 'read'], { CAIRN_HOME: home, CAIRN_BRAIN: vault })));
  const registry = JSON.parse(readFileSync(join(vault, '_brain', 'brains.json'), 'utf8'));
  assert.deepEqual(registry.brains.map(({ id }) => id).sort(), pods.map((_, index) => `pod-${index}`).sort());
  assert.deepEqual(leftovers(join(vault, '_brain')), []);
});

test('parallel note creations keep every note, every log line and every journal entry', async (t) => {
  const dir = sandbox(t);
  const vault = makeVault(dir);
  const titles = WORDS.flatMap((word) => [`${word} gateway`, `${word} archive`]);
  await all(titles.map((title, index) => launch([cli, 'brain', 'new', '--type', 'concept', '--title', title,
    '--summary', `How the ${title} subsystem keeps record ${index} behind its own layer.`, '--source', `[[Source ${index}]]`, '--force'],
  { CAIRN_HOME: join(dir, '.cairn'), CAIRN_BRAIN: vault })));
  for (const title of titles) assert.ok(existsSync(join(vault, 'Knowledge', `${title}.md`)), `${title} missing`);
  const log = readFileSync(join(vault, 'log.md'), 'utf8');
  for (const title of titles) assert.match(log, new RegExp(`\\[\\[${title}\\]\\]`), `log line for ${title} lost`);
  const journal = readdirSync(join(vault, 'Journal'));
  assert.equal(journal.length, 1);
  const day = readFileSync(join(vault, 'Journal', journal[0]), 'utf8');
  for (const title of titles) assert.match(day, new RegExp(title), `journal entry for ${title} lost`);
  assert.equal(existsSync(join(vault, '_brain', 'cache', 'writes.lock')), false);
});

test('a lock left by a process that is gone is taken over; a live one makes the writer wait, then time out naming it', (t) => {
  const dir = sandbox(t);
  const target = join(dir, 'state.json');
  writeFileSync(`${target}.lock`, JSON.stringify({ pid: 2 ** 22 + 12345, token: 'old', at: '2026-01-01T00:00:00Z' }));
  utimesSync(`${target}.lock`, new Date(Date.now() - 600_000) / 1000, new Date(Date.now() - 600_000) / 1000);
  assert.match(lockStaleReason(`${target}.lock`), /older than/);
  assert.equal(withFileLock(target, () => { writeFileAtomic(target, '{"ok":true}\n'); return 'ran'; }), 'ran');
  assert.equal(existsSync(`${target}.lock`), false);
  assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { ok: true });

  writeFileSync(`${target}.lock`, JSON.stringify({ pid: process.ppid, host: 'elsewhere', token: 'live', at: 'now' }));
  assert.throws(() => withFileLock(target, () => 'never', { timeoutMs: 150 }), /Timed out after 150 ms waiting for .*state\.json\.lock.*held by process/);
  assert.equal(JSON.parse(readFileSync(`${target}.lock`, 'utf8')).token, 'live', 'a live lock is never removed');
});

test('withFileLock is re-entrant inside one process and writeFileAtomic leaves no temporary file', (t) => {
  const dir = sandbox(t);
  const target = join(dir, 'nested.json');
  const value = withFileLock(target, () => withFileLock(target, () => { writeFileAtomic(target, 'x'); return 42; }));
  assert.equal(value, 42);
  assert.deepEqual(readdirSync(dir), ['nested.json']);
});
