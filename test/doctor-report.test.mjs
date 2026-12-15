import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRedactor, SUPPORT_SCHEMA, writeSupportReport } from '../core/support/report.mjs';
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
  for (const leak of [TOKEN, EMAIL, 'hunter2pass', userHome, userHome.split('\\').join('/'), 'nathalie', 'nate-laptop', 'Secret Project Title', 'Team Plan Title', 'confidential body']) {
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
  assert.deepEqual(bundle.brains.registry.brains.map(({ id, notes }) => [id, notes]), [['team-x', 2], ['remote-y', null]]);
  assert.equal(JSON.stringify(bundle.brains).includes('path'), false, 'no brain paths in the summary');
  // Logs: kept, redacted, and what is missing is listed.
  const log = bundle.logs.service.lines.join('\n');
  assert.match(log, /reading ~[\\/]Documents[\\/]brain for <user> on <machine>/);
  assert.match(log, /<email>/);
  assert.match(log, /\[redacted: GitHub token\]/);
  assert.match(log, /https:\/\/\[redacted\]@git\.example\.com/);
  assert.ok(bundle.omitted.some(({ part }) => part === 'logs.jobs'));
  assert.ok(result.redaction.counts.home > 0 && result.redaction.counts.emails > 0 && result.redaction.counts.secrets > 0);
  assert.ok(result.redaction.counts.username > 0 && result.redaction.counts.machine > 0);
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
