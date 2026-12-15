// Guards for what made the hub lag (scripts/hub-stress.mjs measures it at scale): long work must stay
// off the server's thread, a read-only brain is indexed in the Cairn home and never in its own folder,
// and the faster paths answer exactly what the slow ones did.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { INSTALL_ADAPTERS } from '../adapters/index.mjs';
import { createHub, usesShippedAdapters } from '../core/hub/server.mjs';
import { upsertBrain } from '../core/brain/brains.mjs';
import { brainGitState, brainGitStateAsync, parseBranchHeader } from '../core/brain/sync.mjs';
import { brainsView, brainsViewAsync } from '../core/hub/brains.mjs';
import { externalIndexDir, searchBrain } from '../core/brain/retrieval.mjs';
import { readLedgerReport, rowTime } from '../core/usage/ledger.mjs';
import { overBudget } from '../scripts/hub-stress.mjs';

const note = (title, extra = '') => `---\ntype: concept\ntitle: ${title}\nsummary: ${title} about lantern routes.\nclassification: internal\nupdated: 2026-12-02\n---\n\n# ${title}\n\nLantern routes and more lantern words. ${extra}\n`;

function brainDir(root, id, titles) {
  mkdirSync(join(root, 'Knowledge'), { recursive: true });
  mkdirSync(join(root, '_brain'), { recursive: true });
  writeFileSync(join(root, '_brain', 'config.json'), JSON.stringify({ vault_id: id, owner: `${id}-owner`, schema_version: 2 }));
  for (const title of titles) writeFileSync(join(root, 'Knowledge', `${title}.md`), note(title));
}

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' },
});

test('the hub runs doctor, checks and the install view in a worker with the shipped adapters, whatever their number', () => {
  // A fixed 'copilot,vscode,kiro' stopped matching when the Claude Code adapter shipped: everything ran inline.
  assert.equal(usesShippedAdapters([...INSTALL_ADAPTERS]), true);
  assert.equal(usesShippedAdapters(INSTALL_ADAPTERS.slice(0, 3)), false);
  assert.equal(usesShippedAdapters([{ id: 'custom' }]), false);
});

test('git status --branch headers read like rev-parse and rev-list did', () => {
  assert.deepEqual(parseBranchHeader('main'), { branch: 'main', upstream: null, ahead: null, behind: null });
  assert.deepEqual(parseBranchHeader('main...origin/main'), { branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0 });
  assert.deepEqual(parseBranchHeader('main...origin/main [ahead 2, behind 3]'), { branch: 'main', upstream: 'origin/main', ahead: 2, behind: 3 });
  assert.deepEqual(parseBranchHeader('feat/x...up/feat/x [behind 1]'), { branch: 'feat/x', upstream: 'up/feat/x', ahead: 0, behind: 1 });
  assert.deepEqual(parseBranchHeader('main...origin/main [gone]'), { branch: 'main', upstream: null, ahead: null, behind: null });
  assert.deepEqual(parseBranchHeader('No commits yet on dev'), { branch: 'dev', upstream: null, ahead: null, behind: null });
  assert.deepEqual(parseBranchHeader('HEAD (no branch)'), { branch: null, upstream: null, ahead: null, behind: null });
});

test('brainGitStateAsync answers what brainGitState answers: upstream, ahead, behind, changes and commits', async (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-perf-git-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const remote = join(sandbox, 'remote.git');
  git(sandbox, 'init', '-q', '--bare', '-b', 'main', remote);
  const brain = join(sandbox, 'brain');
  brainDir(brain, 'b', ['One']);
  git(brain, 'init', '-q', '-b', 'main');
  git(brain, 'add', '-A');
  git(brain, 'commit', '-q', '-m', 'first');
  git(brain, 'remote', 'add', 'origin', remote);
  git(brain, 'push', '-q', '-u', 'origin', 'main');
  writeFileSync(join(brain, 'Knowledge', 'Two.md'), note('Two'));
  git(brain, 'add', '-A');
  git(brain, 'commit', '-q', '-m', 'second');
  writeFileSync(join(brain, 'Knowledge', 'Three.md'), note('Three'));
  const sync = brainGitState(brain);
  const async = await brainGitStateAsync(brain);
  assert.deepEqual(async, sync);
  assert.equal(sync.branch, 'main');
  assert.equal(sync.upstream, 'origin/main');
  assert.equal(sync.ahead, 1);
  assert.equal(sync.behind, 0);
  assert.equal(sync.changeCount, 1);
  assert.equal(sync.unpushed.length, 1);
  assert.equal(sync.lastCommit.subject, 'second');
  assert.equal(sync.upstreamCommit.subject, 'first');
  assert.equal(sync.remote, remote);
  assert.deepEqual(await brainGitStateAsync(join(sandbox, 'nope')), { isRepo: false, reason: 'folder not found' });
  // A folder inside another repository is not a brain repository of its own.
  const inner = join(brain, 'Knowledge');
  assert.equal((await brainGitStateAsync(inner)).isRepo, false);
});

test('the brains list read without blocking holds the same rows as the synchronous one', async (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-perf-list-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = join(sandbox, 'vault');
  brainDir(vault, 'v', ['Own']);
  for (let i = 0; i < 8; i++) {
    const path = join(sandbox, `b${i}`);
    brainDir(path, `b${i}`, [`Note ${i}`, `Other ${i}`]);
    if (i % 2) { git(path, 'init', '-q', '-b', 'main'); git(path, 'add', '-A'); git(path, 'commit', '-q', '-m', 'x'); }
    upsertBrain({ id: `b${i}`, kind: 'pod', access: 'read', path }, vault);
  }
  upsertBrain({ id: 'gone', kind: 'pod', access: 'read', path: join(sandbox, 'missing') }, vault);
  upsertBrain({ id: 'remote', kind: 'provider', access: 'read', url: 'https://example.test/brain' }, vault);
  const strip = (rows) => rows.map(({ git: g, ...row }) => ({ ...row, git: g ? { ...g, fetchedAt: null } : null }));
  assert.deepEqual(strip(await brainsViewAsync(vault, null, { concurrency: 3 })), strip(brainsView(vault, null)));
});

test('a read-only brain is searched through an index kept in the Cairn home, never written into the brain', async (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-perf-index-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const pod = join(sandbox, 'pod');
  brainDir(pod, 'pod', ['Lantern one', 'Lantern two', 'Unrelated']);
  writeFileSync(join(pod, 'Knowledge', 'Unrelated.md'), note('Unrelated', 'nothing here').replace(/lantern|Lantern/g, 'kettle'));
  const indexHome = join(sandbox, '.cairn', 'cache', 'brain-index');
  const direct = await searchBrain(pod, 'lantern', { readOnly: true });
  const indexed = await searchBrain(pod, 'lantern', { readOnly: true, indexHome });
  assert.deepEqual(indexed.map(({ path }) => path), direct.map(({ path }) => path));
  assert.ok(existsSync(externalIndexDir(indexHome, pod)), 'index built in the Cairn home');
  assert.deepEqual(readdirSync(join(pod, '_brain')), ['config.json'], 'nothing written in the brain');
  const fts = await searchBrain(pod, 'lantern', { readOnly: true, indexHome, strategy: 'fts' });
  assert.deepEqual(fts.map(({ path }) => path).sort(), direct.map(({ path }) => path).sort());
});

test('search/all indexes read-only brains in the Cairn home; removing the brain removes its index', async (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-perf-hub-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  mkdirSync(home, { recursive: true });
  const vault = join(sandbox, 'vault');
  brainDir(vault, 'v', ['Own lantern']);
  const pod = join(sandbox, 'pod');
  brainDir(pod, 'pod', ['Pod lantern']);
  const sealed = join(sandbox, 'sealed');
  brainDir(sealed, 'sealed', ['Sealed lantern']);
  upsertBrain({ id: 'data-pod', kind: 'pod', access: 'read', path: pod }, vault);
  upsertBrain({ id: 'sealed', kind: 'pod', access: 'read', path: sealed, location: 'encrypted-git', encryption: 'age' }, vault);
  const ui = join(sandbox, 'ui');
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const hub = createHub({ home, vault, roots: { copilot: join(sandbox, 'x1'), kiro: join(sandbox, 'x2'), vscode: join(sandbox, 'x3') }, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl') });
  await hub.warm();
  t.after(() => hub.close());
  const found = await hub.data.brainSearchAll({ q: 'lantern', limit: 20 });
  assert.deepEqual(found.data.results.map(({ brain }) => brain).sort(), ['data-pod', null, 'sealed'].sort());
  const indexHome = join(home, 'cache', 'brain-index');
  assert.ok(existsSync(externalIndexDir(indexHome, pod)));
  assert.equal(existsSync(externalIndexDir(indexHome, sealed)), false, 'an encrypted brain is never copied into an index');
  assert.equal(existsSync(join(pod, '_brain', 'cache')), false);
  const { port } = await hub.listen(0);
  const removed = await post(port, 'brain-remove', { id: 'data-pod' }, hub.token);
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  assert.equal(existsSync(externalIndexDir(indexHome, pod)), false, 'the index went with the registration');
});

function post(port, name, body, token) {
  return new Promise((done, reject) => {
    const req = httpRequest({
      host: '127.0.0.1', port, method: 'POST', path: `/api/actions/${name}`,
      headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', 'x-cairn-token': token },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => done({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

test('ledger rows keep their parsed time out of the file', (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-perf-ledger-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const file = join(sandbox, 'ledger.jsonl');
  writeFileSync(file, `${JSON.stringify({ tool: 'claude-code', session_id: 's', ts: '2026-12-06T10:00:00Z', model: 'm', unit: 'tokens', cost_native: 1 })}\n`);
  const { rows } = readLedgerReport(file);
  assert.equal(rowTime(rows[0]), Date.parse('2026-12-06T10:00:00Z'));
  assert.deepEqual(Object.keys(rows[0]), ['tool', 'session_id', 'ts', 'model', 'unit', 'cost_native']);
  assert.equal(JSON.stringify(rows[0]).includes('Symbol'), false);
});

test('the stress budgets report what is over', () => {
  const report = { endpoints: [{ path: '/api/x', status: 200, firstMs: 10, warmMs: 900, stallMs: 10, healthMs: 10 }] };
  assert.deepEqual(overBudget(report), ['/api/x warm 900 ms > 400']);
  assert.deepEqual(overBudget({ endpoints: [{ path: '/api/y', status: 500, firstMs: 1, warmMs: 1, stallMs: 1, healthMs: 1 }] }), ['/api/y answered 500']);
});
