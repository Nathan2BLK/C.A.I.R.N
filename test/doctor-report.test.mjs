import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRedactor, privateNames, SUPPORT_SCHEMA, supportBundle, writeSupportReport } from '../core/support/report.mjs';
import { reportSummary, shortLines } from '../core/support/summary.mjs';
import { brainAlias } from '../core/log/events.mjs';
import { scanText } from '../core/security/scan.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
// Built at runtime so the repository's own secret scan does not flag the fixture.
const TOKEN = ['ghp', '_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('');
const URL_LOGIN = ['https://deploy', ':', 'hunter2pass', '@git.example.com/team/brain.git'].join('');
const EMAIL = ['nathalie.dupont', '@', 'example.org'].join('');

// A fake profile: user home, Cairn home inside it, a vault with a registry and notes, a service log
// with a planted home path, token, email and URL login.
function profile() {
  const userHome = mkdtempSync(join(tmpdir(), 'cairn-report-home-'));
  const home = join(userHome, '.cairn');
  const vault = join(userHome, 'Documents', 'brain');
  const team = join(userHome, 'team-brain');
  mkdirSync(join(home, 'hub'), { recursive: true });
  mkdirSync(join(vault, '_brain'), { recursive: true });
  mkdirSync(join(team, 'notes'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ schema_version: 2 }));
  writeFileSync(join(vault, 'Secret Project Title.md'), '# Secret Project Title\nconfidential body text\n');
  writeFileSync(join(team, 'notes', 'a.md'), '# Team Plan Title\nteam body\n');
  writeFileSync(join(team, 'notes', 'b.md'), '# b\n');
  writeFileSync(join(vault, '_brain', 'brains.json'), JSON.stringify({ schemaVersion: 1, brains: [
    { id: 'team-x', kind: 'team', access: 'read', path: team },
    { id: 'remote-y', kind: 'provider', access: 'read', url: URL_LOGIN, location: 'remote' },
  ] }));
  writeFileSync(join(home, 'hub', 'service.log'), [
    '2026-12-14T10:00:00Z hub started',
    `2026-12-14T10:00:01Z reading ${join(userHome, 'Documents', 'brain')} for nathalie on nate-laptop`,
    `2026-12-14T10:00:02Z sync failed for ${EMAIL} with token ${TOKEN}`,
    `2026-12-14T10:00:03Z remote ${URL_LOGIN}`,
  ].join('\n'));
  return { userHome, home, vault };
}

const seams = {
  detectEngine: (id) => ({ id, known: true, found: false, version: null, via: null, reason: 'not-found' }),
  detectTools: () => ({}),
};

test('doctor --report: planted secret, email, home path, user and machine names never reach the bundle', () => {
  const { userHome, home, vault } = profile();
  const out = join(mkdtempSync(join(tmpdir(), 'cairn-report-out-')), 'bundle.json');
  const result = writeSupportReport({ home, vault, out, userHome, username: 'nathalie', machine: 'nate-laptop', ...seams });
  assert.equal(result.path, out);
  const text = readFileSync(out, 'utf8');
  for (const leak of [TOKEN, EMAIL, 'hunter2pass', userHome, userHome.split('\\').join('/'), 'nathalie', 'nate-laptop', 'Secret Project Title', 'Team Plan Title', 'confidential body', 'team-x', 'remote-y', 'Documents']) {
    assert.equal(text.includes(leak), false, `bundle leaks ${leak}`);
  }
  assert.deepEqual(scanText(text), [], 'the written bundle passes the secret scanner');
  const bundle = JSON.parse(text);
  assert.equal(bundle.schema, SUPPORT_SCHEMA);
  assert.equal(typeof bundle.versions.cairn, 'string');
  assert.equal(bundle.versions.node, process.version);
  assert.equal(typeof bundle.doctor.node.version, 'string');
  assert.ok(Array.isArray(bundle.packs));
  assert.equal(typeof bundle.install.installed, 'boolean');
  // Brain summary: ids, kinds and counts only.
  assert.deepEqual(bundle.brains.vault, { found: true, notes: 1, truncated: false });
  assert.deepEqual(bundle.brains.registry.byKind, { team: 1, provider: 1 });
  // Brain ids are the journal's salted aliases: the same brain reads the same in both.
  assert.deepEqual(bundle.brains.registry.brains.map(({ id, notes }) => [id, notes]), [[`<brain ${brainAlias(home, 'team-x')}>`, 2], [`<brain ${brainAlias(home, 'remote-y')}>`, null]]);
  assert.equal(JSON.stringify(bundle.brains).includes('path'), false, 'no brain paths in the summary');
  // Logs: kept, redacted, and what is missing is listed.
  const log = bundle.logs.service.lines.join('\n');
  assert.match(log, /reading <main-brain> for <user> on <machine>/);
  assert.match(log, /<email>/);
  assert.match(log, /\[redacted: GitHub token\]/);
  assert.match(log, /https:\/\/\[redacted\]@git\.example\.com/);
  assert.ok(bundle.omitted.some(({ part }) => part === 'logs.jobs'));
  assert.ok(result.redaction.counts.home > 0 && result.redaction.counts.emails > 0 && result.redaction.counts.secrets > 0);
  assert.ok(result.redaction.counts.username > 0 && result.redaction.counts.machine > 0);
  assert.ok(result.redaction.counts.names > 0);
});

test('doctor --report: packs that do not ship with Cairn, their agents and MCP servers, and brain folders become aliases', () => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-report-names-'));
  const artifacts = (agents, servers = []) => ({ agents: agents.map((name) => ({ name })), skills: [], servers: servers.map((name) => ({ name })), modes: [] });
  const records = new Map([
    ['core', { id: 'core', origin: 'repo', artifacts: artifacts(['coordinator']) }],
    ['acme-tools', { id: 'acme-tools', origin: 'external', artifacts: artifacts(['acme-ops', 'coordinator', 'work'], ['acme.example/gateway']) }],
    ['personal', { id: 'personal', origin: 'external', artifacts: artifacts(['my-coach']) }],
  ]);
  const vault = 'C:\\Users\\Jo\\Repos\\Bank Vault\\brain';
  const names = privateNames(home, { vault, brains: [{ id: 'acme-brain', path: 'C:\\Users\\Jo\\Repos\\acme-brain' }, { id: 'work' }], packs: { records } });
  const texts = names.map(({ text }) => text);
  for (const kept of ['coordinator', 'work', 'personal']) assert.equal(texts.includes(kept), false, `${kept} is shipped or a plain word and keeps its name`);
  for (const hidden of ['acme-tools', 'acme-ops', 'acme.example/gateway', 'my-coach', 'acme-brain']) assert.ok(texts.includes(hidden), `${hidden} is aliased`);
  const { redact, counts } = createRedactor({ userHome: 'C:\\Users\\Jo', username: 'jo', platform: 'win32', names });
  const out = redact({
    pack: 'acme-tools', file: 'c:\\users\\jo\\.copilot\\agents\\acme-ops.agent.md', server: 'acme.example/gateway',
    vault: 'c:/users/jo/repos/bank vault/brain', brain: 'acme-brain at C:\\Users\\Jo\\Repos\\acme-brain\\notes', route: '/api/agents/work', agent: 'coordinator',
  });
  assert.equal(JSON.stringify(out).toLowerCase().includes('acme'), false, JSON.stringify(out));
  assert.equal(JSON.stringify(out).includes('Bank'), false);
  assert.equal(out.vault, '<main-brain>');
  assert.match(out.brain, /^<brain b[0-9a-f]{6}> at <brain b[0-9a-f]{6} folder>\\notes$/);
  assert.match(out.file, /^~\\\.copilot\\agents\\<agent a[0-9a-f]{6}>\.agent\.md$/);
  assert.match(out.pack, /^<pack p[0-9a-f]{6}>$/);
  assert.equal(out.route, '/api/agents/work');
  assert.equal(out.agent, 'coordinator');
  assert.ok(counts.names >= 6);
});

test('doctor --report: the redactor handles Windows paths in any case and common account names only as path segments', () => {
  const { redact, counts } = createRedactor({ userHome: 'C:\\Users\\Jo', username: 'user', machine: 'localhost', platform: 'win32' });
  assert.equal(redact('c:\\users\\jo\\.cairn and C:/Users/Jo/x'), '~\\.cairn and ~/x');
  const other = createRedactor({ userHome: '/home/user', username: 'user', platform: 'linux' });
  assert.equal(other.redact('/srv/user/data with the user layer'), '/srv/<user>/data with the user layer');
  assert.deepEqual(other.redact({ ['/home/user/key']: ['/home/user'] }), { '~/key': ['~'] });
  assert.equal(counts.home, 2);
});

test('doctor --report: the CLI writes the file, says where and reminds to read it; --out needs --report', () => {
  const { userHome, home, vault } = profile();
  const out = join(mkdtempSync(join(tmpdir(), 'cairn-report-cli-')), 'support.json');
  const env = { ...process.env, HOME: userHome, USERPROFILE: userHome, CAIRN_HOME: home };
  const run = spawnSync(process.execPath, [cli, 'doctor', '--report', '--out', out, '--home', home, '--vault', vault], { env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Support report written to /);
  assert.match(run.stdout, /Read it before you share it/);
  const text = readFileSync(out, 'utf8');
  for (const leak of [TOKEN, EMAIL, 'hunter2pass', userHome]) assert.equal(text.includes(leak), false, `bundle leaks ${leak}`);
  const json = spawnSync(process.execPath, [cli, 'doctor', '--report', '--json', '--out', out, '--home', home, '--vault', vault], { env, encoding: 'utf8' });
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.path, out);
  assert.deepEqual(parsed.scan, { findings: 0 });
  const bad = spawnSync(process.execPath, [cli, 'doctor', '--out', out], { env, encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /--out goes with --report/);
});

test('doctor --report: the file opens with a few plain lines a helper reads first', () => {
  const { userHome, home, vault } = profile();
  const now = new Date();
  const { bundle } = supportBundle({ home, vault, now, userHome, username: 'nathalie', machine: 'nate-laptop', ...seams });
  assert.deepEqual(Object.keys(bundle).slice(0, 3), ['schema', 'generated', 'summary']);
  assert.ok(bundle.summary.every((line) => typeof line === 'string' && line.length <= 300));
  assert.match(bundle.summary[0], /^Cairn \S+ on \S+ .*Node v\d+/);
  const text = bundle.summary.join('\n');
  assert.match(text, /health check \(cairn doctor\)/i);
  assert.doesNotMatch(text, /nathalie|nate-laptop/);
});

test('doctor --report: a long summary line is cut after redaction, so half a secret never stays', () => {
  const { userHome } = profile();
  const { redact } = createRedactor({ userHome, username: 'nathalie' });
  const line = `${'x '.repeat(140)}${TOKEN}`;
  assert.equal(shortLines(redact([line])).join('').includes(TOKEN.slice(0, 12)), false);
  assert.ok(shortLines(redact([line]))[0].length <= 300);
});

test('report summary: the worst problems first, never all of them, and what is missing is said', () => {
  const finding = (id, over = {}) => ({ id, level: 'error', title: 'The hub answered with an error', subject: { route: '/api/x' }, error: 'EPERM', count: 3, last: '2026-12-22T10:00:00.000Z', ...over });
  const versions = { cairn: '1.2.0', node: 'v24.1.0', os: { platform: 'win32', release: '10.0.1', arch: 'x64' } };
  const lines = reportSummary({
    versions, findings: ['1', '2', '3', '4', '5', '6', '7'].map((n) => finding(`LOG-0${n}`)),
    doctor: { findings: [{ severity: 'warn', rule: 'b', message: 'Something is old.' }, { severity: 'error', rule: 'a', message: 'A file is gone.' }, { severity: 'info', rule: 'c', message: 'Nothing.' }] },
    journal: {}, omitted: [{ part: 'logs.service', reason: 'no log file' }],
  });
  const text = lines.join('\n');
  assert.equal(lines[0], 'Cairn 1.2.0 on win32 10.0.1 (x64), Node v24.1.0.');
  assert.match(text, /LOG-01, 3 times, last 2026-12-22: The hub answered with an error \(\/api\/x\): EPERM/);
  assert.doesNotMatch(text, /LOG-06/);
  assert.match(text, /2 more/);
  assert.ok(text.indexOf('A file is gone.') < text.indexOf('Something is old.'), 'errors before warnings');
  assert.doesNotMatch(text, /Nothing\./);
  assert.match(text, /Not in this report: logs\.service/);
  const quiet = reportSummary({ versions, findings: [], doctor: { findings: [] }, journal: {}, omitted: [] }).join('\n');
  assert.match(quiet, /No problem recorded in the last 7 days/);
  assert.match(quiet, /found nothing to fix/);
  const blind = reportSummary({ versions, findings: [], doctor: null, journal: null, omitted: [{ part: 'doctor', reason: 'x' }] }).join('\n');
  assert.match(blind, /could not be read/);
  assert.match(blind, /could not run/);
  const off = reportSummary({ versions, findings: [], doctor: { findings: [] }, journal: { status: { enabled: false } }, omitted: [] }).join('\n');
  assert.match(off, /journal is turned off/);
  assert.doesNotMatch(off, /No problem/);
});
