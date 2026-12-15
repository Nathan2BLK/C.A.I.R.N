import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { BRIEF_SCHEMA, BRIEF_SECTIONS, BRIEF_STATUSES, brainChangeCounts, buildBrief, formatBrief, unreadReleaseNotes, usageAmount, usageLine } from '../core/brief.mjs';
import { createHub } from '../core/hub/server.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const NOW = new Date(2026, 11, 14, 9, 0, 0);
const TODAY = '2026-12-14';
const ENV = { CAIRN_DISTRIBUTION: '' };

const healthy = (vault) => ({
  node: { supported: true, version: '24.0.0' },
  drift: { count: 0, files: [], checked: 3 },
  installedBlocks: { intact: true },
  vault: { found: true, path: vault },
  sqlite: { fts5: true },
  tools: [{ id: 'claude-code', present: true, configured: true }],
});

function json(file, value) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-brief-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  const vault = join(root, 'brain');
  mkdirSync(home, { recursive: true });
  json(join(vault, '_brain', 'config.json'), { vault_id: 'b', owner: 'tester', schema_version: 2 });
  return { root, home, vault };
}

function note(vault, path, props) {
  const lines = Object.entries(props).map(([key, value]) => `${key}: ${value}`);
  json(join(vault, ...path.split('/')), `---\n${lines.join('\n')}\n---\n# ${path}\n`);
}

function contract(brief) {
  assert.equal(brief.schema, BRIEF_SCHEMA);
  assert.deepEqual(brief.sections.map(({ id }) => id), BRIEF_SECTIONS, 'every section, in order, never hidden');
  for (const item of brief.sections) {
    assert.ok(BRIEF_STATUSES.includes(item.status), `${item.id} status ${item.status}`);
    assert.ok(typeof item.text === 'string' && item.text.length > 0, `${item.id} text`);
    assert.match(item.command, /^cairn [a-z]/, `${item.id} command`);
    if (item.status === 'none') assert.match(item.text, /No data/, `${item.id}: missing data says so`);
  }
  assert.equal(brief.counts.ok + brief.counts.attention + brief.counts.none, BRIEF_SECTIONS.length);
}

test('contract: an empty Cairn home gives every section, each saying "No data" where nothing was saved', (t) => {
  const { home } = sandbox(t);
  const brief = buildBrief({ home, vault: null, now: NOW, doctor: null, doctorError: 'not run in this test', env: ENV });
  contract(brief);
  const status = Object.fromEntries(brief.sections.map(({ id, status: value }) => [id, value]));
  assert.deepEqual(status, {
    setup: 'none', brain: 'none', proposals: 'ok', audit: 'none', replay: 'none', baseline: 'none', usage: 'none', updates: 'none', maintenance: 'none',
  });
  assert.equal(brief.status, 'ok');
  assert.match(brief.sections[0].text, /doctor failed \(not run in this test\)/);
  assert.match(formatBrief(brief), /^Cairn brief for \d{4}-\d{2}-\d{2}: 0 to look at, 1 ok, 8 without data\./);
});

test('brief: saved results become ok or attention, with honest numbers', (t) => {
  const { home, vault } = sandbox(t);
  note(vault, 'Knowledge/New.md', { type: 'decision', created: TODAY, updated: TODAY });
  note(vault, 'Knowledge/Edited.md', { type: 'gotcha', created: '2026-01-01', updated: '2026-12-13' });
  note(vault, 'Knowledge/Old.md', { type: 'concept', created: '2026-01-01', updated: '2026-01-01' });
  json(join(home, 'proposals', 'broken.json'), '{');
  json(join(home, 'audit', 'latest.json'), { generated: '2026-12-13T10:00:00.000Z', counts: { warn: 2, info: 1 }, notRun: [] });
  json(join(home, 'evals', 'results', 'replay-2026-12-13.json'), { generated: '2026-12-13T18:00:00.000Z', summary: { passRate: 1, pass: 4, fail: 0, noEvidence: 1 } });
  json(join(home, 'evals', 'results', 'baseline-2026-12-10.json'), { generated: '2026-12-10T10:00:00.000Z', gates: { g1: { verdict: 'not met' }, g2: { verdict: 'met', regressions: [] } } });
  const ledger = join(home, 'usage', 'ledger.jsonl');
  json(ledger, [
    { tool: 'claude-code', session_id: 's1', ts: '2026-12-13T08:00:00.000Z', model: 'm', unit: 'token', cost_native: 1000 },
    { tool: 'claude-code', session_id: 's2', ts: '2026-12-14T07:00:00.000Z', model: 'm', unit: 'token', cost_native: 500 },
    { tool: 'claude-code', session_id: 'old', ts: '2026-11-01T07:00:00.000Z', model: 'm', unit: 'token', cost_native: 9 },
  ].map((row) => JSON.stringify(row)).join('\n'));
  json(join(home, 'hub', 'maintenance.json'), { jobs: { 'brains-pull': { enabled: true, everyHours: 6 } } });
  json(join(home, 'hub', 'maintenance-state.json'), { jobs: {
    'brains-pull': { lastRun: '2026-12-14T06:00:00.000Z', lastStatus: 'failed', error: 'remote not reachable', finishedAt: '2026-12-14T06:00:05.000Z' },
    'update-check': { lastRun: '2026-12-13T06:00:00.000Z', lastStatus: 'done', finishedAt: '2026-12-13T06:00:09.000Z', update: { update: true, available: '0.12.0', behind: 3 } },
  } });
  const brief = buildBrief({ home, vault, now: NOW, doctor: healthy(vault), ledgerPath: ledger, env: ENV });
  contract(brief);
  const by = Object.fromEntries(brief.sections.map((item) => [item.id, item]));
  assert.equal(by.setup.status, 'ok');
  assert.equal(by.brain.status, 'ok');
  assert.deepEqual([by.brain.data.created, by.brain.data.updated], [1, 1]);
  assert.match(by.brain.text, /1 note created, 1 updated/);
  assert.equal(by.proposals.status, 'attention');
  assert.match(by.proposals.text, /1 proposal file unreadable/);
  assert.equal(by.audit.status, 'attention');
  assert.match(by.audit.text, /^2 warnings/);
  assert.equal(by.replay.status, 'ok');
  assert.match(by.replay.text, /^100\.0% \(4 pass, 0 fail, 1 without evidence\)/);
  assert.equal(by.baseline.status, 'attention');
  assert.match(by.baseline.text, /Cost per session: not met/);
  assert.equal(by.usage.data.sessions, 2, 'only the last 7 days');
  assert.match(by.usage.text, /2 sessions in the last 7 days: Claude Code 1500 tokens/);
  assert.equal(by.updates.status, 'attention');
  assert.match(by.updates.text, /Cairn update available: 0\.12\.0/);
  assert.equal(by.maintenance.status, 'attention');
  assert.match(by.maintenance.text, /Pull connected brains \(remote not reachable\)/);
  assert.equal(brief.status, 'attention');
});

test('brief: setup needs attention when doctor finds a problem or Cairn is in no tool', (t) => {
  const { home, vault } = sandbox(t);
  const drifted = { ...healthy(vault), drift: { count: 2, files: [], checked: 3 } };
  const setup = (doctor) => buildBrief({ home, vault, now: NOW, doctor, env: ENV }).sections[0];
  assert.equal(setup(drifted).status, 'attention');
  assert.match(setup(drifted).text, /2 installed files changed or missing/);
  const bare = { ...healthy(vault), tools: [{ id: 'kiro', present: true, configured: false }] };
  assert.match(setup(bare).text, /Cairn is not installed in the 1 AI tool found/);
});

test('brief: under the desktop app, updates come from the app and the brief says so', (t) => {
  const { home } = sandbox(t);
  const brief = buildBrief({ home, now: NOW, doctor: null, env: { CAIRN_DISTRIBUTION: 'desktop-app' } });
  const updates = brief.sections.find(({ id }) => id === 'updates');
  assert.equal(updates.status, 'none');
  assert.match(updates.text, /The Cairn app checks for Cairn updates itself/);
  assert.match(updates.text, /No data/);
});

const CHANGELOG = [
  '# Changelog', '', '## [Unreleased]', '', '### Added', '- next', '',
  '## [0.14.0] - 2026-12-10', '', '### Why update', 'x', '',
  '## [0.13.0] - 2026-11-10', '', '### Why update', 'x', '',
  '## [0.12.0] - 2026-10-10', '', '### Why update', 'x', '',
].join('\n');

test('brief: unread release notes are counted since the version marked seen, never on a first install', (t) => {
  const { root, home } = sandbox(t);
  const changelogPath = join(root, 'CHANGELOG.md');
  writeFileSync(changelogPath, CHANGELOG);
  const release = { version: '0.14.0', changelogPath };
  const updates = () => buildBrief({ home, now: NOW, doctor: null, env: ENV, release }).sections.find(({ id }) => id === 'updates');
  const seenFile = join(home, 'state', 'changelog.json');

  const first = updates();
  assert.equal(first.data.releaseNotes, null, 'no state file: first install, nothing said');
  assert.doesNotMatch(first.text, /cairn changelog/);
  assert.equal(existsSync(seenFile), false, 'the brief never writes the seen state');

  json(seenFile, { schemaVersion: 1, lastSeen: '0.12.0', markedAt: '2026-10-11T00:00:00.000Z' });
  const behind = updates();
  assert.deepEqual(behind.data.releaseNotes, { current: '0.14.0', lastSeen: '0.12.0', unread: 2 });
  assert.match(behind.text, /Since 0\.12\.0: 2 versions with release notes you have not read \(cairn changelog\)\./);
  assert.equal(behind.status, 'none', 'unread notes alone do not change the status');
  assert.equal(behind.command, 'cairn update --check', 'existing keys unchanged');

  json(seenFile, { schemaVersion: 1, lastSeen: '0.14.0' });
  assert.equal(updates().data.releaseNotes, null, 'up to date: nothing said');
  assert.equal(unreadReleaseNotes(home, { version: '0.13.0', changelogPath }), null, 'seen newer than running: nothing said');
  json(seenFile, '{');
  assert.equal(unreadReleaseNotes(home, release), null, 'unreadable state: nothing said');
});

test('brainChangeCounts: counts typed notes from their own dates only', (t) => {
  const { vault } = sandbox(t);
  note(vault, 'A.md', { type: 'decision', created: TODAY });
  note(vault, 'B.md', { summary: 'untyped', created: TODAY });
  json(join(vault, 'log.md'), '- log');
  assert.deepEqual(brainChangeCounts(vault, TODAY), { created: 1, updated: 0, byType: { decision: 1 }, unreadable: 0 });
});

test('cairn brief: text and --json; bad options refused', (t) => {
  const { home, vault } = sandbox(t);
  const env = { ...process.env, CAIRN_HOME: home, CAIRN_BRAIN: vault, CAIRN_USAGE_LEDGER: join(home, 'none.jsonl') };
  const out = spawnSync(process.execPath, [cli, 'brief', '--home', home, '--vault', vault, '--json'], { encoding: 'utf8', env });
  assert.equal(out.status, 0, out.stderr);
  contract(JSON.parse(out.stdout));
  const text = spawnSync(process.execPath, [cli, 'brief', '--home', home], { encoding: 'utf8', env });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^Cairn brief for /);
  assert.match(text.stdout, /more: cairn propose list/);
  assert.equal(spawnSync(process.execPath, [cli, 'brief', '--nope'], { encoding: 'utf8', env }).status, 1);
  assert.equal(spawnSync(process.execPath, [cli, 'brief', '--home'], { encoding: 'utf8', env }).status, 1);
});

test('hub GET /api/brief: the brief in the cairn.hub/1 envelope', async (t) => {
  const { root, home, vault } = sandbox(t);
  const ui = join(root, 'ui');
  json(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const roots = { copilot: join(root, 'no-copilot'), kiro: join(root, 'no-kiro'), vscode: join(root, 'no-vscode') };
  const hub = createHub({ home, vault, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl') });
  const { port } = await hub.listen(0);
  t.after(() => hub.close());
  const response = await new Promise((resolvePromise, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'GET', path: '/api/brief', headers: { host: `127.0.0.1:${port}` } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(response.status, 200, JSON.stringify(response.json));
  assert.equal(response.json.schema, 'cairn.hub/1');
  assert.equal(response.json.resource, 'brief');
  assert.ok(Array.isArray(response.json.notes));
  contract(response.json.data);
});

test('brief usage line: tool names and readable amounts in native units', () => {
  assert.equal(usageLine('claude-code', { token: { total: 1840000 } }), 'Claude Code 1.84M tokens');
  assert.equal(usageLine('copilot', { AIU: { total: 203 } }), 'GitHub Copilot 203 AIU');
  assert.equal(usageLine('kiro', { credit: { total: 1.6 } }), 'Kiro 1.6 credits');
  assert.equal(usageAmount(1, 'credit'), '1 credit');
  assert.equal(usageLine('copilot', { nano_aiu: { total: 37400e9 } }), 'GitHub Copilot 37.4k AIU', 'nano-AIU is shown as AIU, never as a raw unit');
  assert.equal(usageAmount(12500, 'token'), '12.5k tokens');
  assert.equal(usageLine('other', { token: { total: 5 }, credit: { total: 2 } }), 'other 5 tokens + 2 credits', 'units are listed, never summed');
});
