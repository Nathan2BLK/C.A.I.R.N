import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  EGRESS_SCHEMA, clearEgress, egressPath, gitNetworkCall, hostOf, noteEgress, noteGitEgress, readEgress, readEgressConfig,
  remoteHost, summarizeEgress, writeEgressConfig,
} from '../core/guarantees/egress.mjs';
import { EGRESS_MAP, JOBS_ONLINE, PROGRAM_MAP } from '../core/guarantees/registry.mjs';
import { MAINTENANCE_IDS } from '../core/hub/maintenance.mjs';
import { git } from '../core/security/git.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const ON = { CAIRN_EGRESS_JOURNAL: 'on' };
// An address with a login in it, built in pieces so that the secret scanner does not take this file for a leak.
const withLogin = (login, rest) => `https://${login}${'@'}${rest}`;

function temp(t, name = 'cairn-egress-') {
  const dir = mkdtempSync(join(tmpdir(), name));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sources(...folders) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'vendor') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.endsWith('.mjs')) out.push(path);
    }
  };
  for (const folder of folders) walk(join(root, folder));
  return out.map((path) => ({ path, name: relative(root, path).split(sep).join('/'), text: readFileSync(path, 'utf8') }));
}

test('egress: only the git verbs that reach another computer count, with the remote they name', () => {
  const cases = [
    [['fetch', 'origin'], { verb: 'fetch', remote: 'origin' }],
    [['fetch', '--quiet', '--prune', '--', 'upstream', 'main'], { verb: 'fetch', remote: 'upstream' }],
    [['-c', 'core.symlinks=false', '-C', '/repo', 'pull', '--ff-only'], { verb: 'pull', remote: null }],
    [['push', '-o', 'ci.skip', 'backup', 'HEAD'], { verb: 'push', remote: 'backup' }],
    [['clone', '--depth', '1', '--branch', 'v1', '--', 'https://example.com/a/b.git', '/tmp/x'], { verb: 'clone', remote: 'https://example.com/a/b.git' }],
    [['ls-remote', '--tags', 'https://example.com/a/b.git'], { verb: 'ls-remote', remote: 'https://example.com/a/b.git' }],
    [['status', '--porcelain'], null],
    [['remote', 'get-url', 'origin'], null],
    [['commit', '-m', 'fetch origin'], null],
    [['log', '--', 'push'], null],
    [['worktree', 'add', '--', '/x', 'HEAD'], null],
    [[], null],
    ['fetch origin', null],
  ];
  for (const [args, expected] of cases) assert.deepEqual(gitNetworkCall(args), expected, JSON.stringify(args));
});

test('egress: an address gives its host and nothing else (no login, no token, no path)', () => {
  const cases = {
    'https://github.com/owner/repo.git': 'github.com',
    [withLogin('user:ghp_secretsecretsecret', 'git.example.com/team/repo.git')]: 'git.example.com',
    'https://token@GIT.Example.com:8443/x.git': 'git.example.com:8443',
    'https://example.com:443/x.git': 'example.com',
    'ssh://git@example.com:2222/x/y.git': 'example.com:2222',
    'ssh://git@example.com:22/x/y.git': 'example.com',
    'git@github.com:owner/repo.git': 'github.com',
    'example.com:path/repo.git': 'example.com',
    'git://127.0.0.1:1/x': '127.0.0.1:1',
    'https://[2001:db8::1]:8080/x.git': '[2001:db8::1]:8080',
    '/home/someone/work/repo': 'local',
    '../sibling': 'local',
    '~/repo': 'local',
    'C:\\Users\\someone\\repo': 'local',
    'D:/work/repo': 'local',
    'file:///home/someone/repo': 'local',
    'file://localhost/home/someone/repo': 'local',
    '\\\\fileserver\\share\\repo': 'file-share',
    'file://fileserver/share/repo': 'file-share',
    'sibling-folder': 'local',
    '': 'unknown',
    'https://exa\u202emple.com/x': 'unknown',
    'https://bad host/x': 'unknown',
    [`https://${'a'.repeat(120)}.com/x`]: 'unknown',
  };
  for (const [address, host] of Object.entries(cases)) assert.equal(hostOf(address), host, address);
});

test('egress: a remote name is read from the repository config without starting git, worktrees included', (t) => {
  const dir = temp(t);
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, '.git', 'worktrees', 'copy'), { recursive: true });
  writeFileSync(join(repo, '.git', 'config'), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${withLogin('someone:tok', 'git.example.com/team/repo.git')}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[remote "disk"]\n\turl = /mnt/backup/repo.git\n[branch "main"]\n\tremote = origin\n`);
  assert.equal(remoteHost(repo, 'origin'), 'git.example.com');
  assert.equal(remoteHost(repo, null), 'git.example.com', 'no remote named: the usual one');
  assert.equal(remoteHost(repo, 'disk'), 'local');
  assert.equal(remoteHost(repo, 'nobody'), 'unknown');
  assert.equal(remoteHost(repo, 'https://other.example.org/x.git'), 'other.example.org', 'an address is read as it is');
  const copy = join(dir, 'copy');
  mkdirSync(copy);
  writeFileSync(join(copy, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'copy')}\n`);
  writeFileSync(join(repo, '.git', 'worktrees', 'copy', 'commondir'), '../..\n');
  assert.equal(remoteHost(copy, 'origin'), 'git.example.com');
  assert.equal(remoteHost(join(dir, 'missing'), 'origin'), 'unknown');
  assert.equal(remoteHost(null, 'origin'), 'unknown');
});

test('egress journal: one line per call with the host only, private file, off under tests unless asked', (t) => {
  const home = join(temp(t), '.cairn');
  assert.equal(noteEgress({ via: 'git', verb: 'fetch', host: 'github.com' }, { home }), null, 'a test that does not ask writes nothing');
  assert.equal(existsSync(egressPath(home)), false);
  const now = new Date('2026-12-23T20:00:00Z');
  const line = noteEgress({ via: 'git', verb: 'fetch', host: 'github.com', place: 'pack' }, { home, env: ON, now });
  assert.deepEqual(line, { schema: EGRESS_SCHEMA, t: '2026-12-23T20:00:00.000Z', via: 'git', verb: 'fetch', host: 'github.com', place: 'pack' });
  assert.equal(noteEgress({ via: 'git', verb: 'clone', host: 'local' }, { home, env: ON, now }), null, 'this computer is not "online"');
  assert.equal(noteEgress({ via: 'carrier-pigeon', verb: 'fetch', host: 'github.com' }, { home, env: ON, now }), null);
  assert.equal(noteEgress({ via: 'git', verb: 'fetch; rm -rf', host: 'github.com' }, { home, env: ON, now }), null);
  assert.equal(noteEgress({ via: 'https', verb: 'get', host: 'api.github.com\u0007<b>' }, { home, env: ON, now }).host, 'unknown', 'a host with a control character or markup is never repeated');
  if (process.platform !== 'win32') assert.equal(statSync(egressPath(home)).mode & 0o777, 0o600);
  const read = readEgress(home, { days: 30, now });
  assert.equal(read.entries.length, 2);
  assert.equal(read.first, '2026-12-23T20:00:00.000Z');
  assert.deepEqual(summarizeEgress(read.entries).map(({ host, count }) => [host, count]), [['github.com', 1], ['unknown', 1]]);
  assert.equal(readEgress(home, { days: 30, now: new Date('2027-03-01T00:00:00Z') }).entries.length, 0, 'older than the window');
});

test('egress journal: a line something else wrote is counted, never shown; off and clear are the person\'s own switches', (t) => {
  const home = join(temp(t), '.cairn');
  const now = new Date('2026-12-23T20:00:00Z');
  noteEgress({ via: 'gh', verb: 'api', host: 'github.com' }, { home, env: ON, now });
  writeFileSync(egressPath(home), `${readFileSync(egressPath(home), 'utf8')}not json\n{"schema":"cairn.egress/1","t":"2026-12-23T20:00:01Z","via":"git","verb":"fetch","host":"<script>alert(1)</script>${'x'.repeat(200)}"}\n`);
  const read = readEgress(home, { days: 30, now });
  assert.equal(read.entries.length, 1);
  assert.equal(read.unreadable, 2);
  assert.deepEqual(readEgressConfig(home), { enabled: true, since: null });
  assert.equal(writeEgressConfig(home, false, now).enabled, false);
  assert.equal(noteEgress({ via: 'gh', verb: 'api', host: 'github.com' }, { home, env: ON, now }), null, 'turned off: nothing is written');
  assert.equal(readEgress(home, { days: 30, now }).enabled, false);
  writeEgressConfig(home, true, now);
  assert.equal(clearEgress(home), true);
  assert.equal(readEgress(home, { days: 30, now }).entries.length, 0);
});

test('egress journal: it keeps a recent window, not an archive', (t) => {
  const home = join(temp(t), '.cairn');
  mkdirSync(join(home, 'state'), { recursive: true });
  const old = `${JSON.stringify({ schema: EGRESS_SCHEMA, t: '2026-12-01T00:00:00.000Z', via: 'git', verb: 'fetch', host: 'old.example.com', place: 'none' })}\n`;
  writeFileSync(egressPath(home), old.repeat(Math.ceil((600 * 1024) / old.length)));
  noteEgress({ via: 'git', verb: 'push', host: 'new.example.com' }, { home, env: ON });
  const size = statSync(egressPath(home)).size;
  assert.ok(size < 400 * 1024, `the file was cut to its newer half (${size} bytes)`);
  assert.equal(JSON.parse(readFileSync(egressPath(home), 'utf8').trimEnd().split('\n').at(-1)).host, 'new.example.com');
});

test('egress journal: a file far too large to be its own is not read; the list starts again and says so', (t) => {
  const home = join(temp(t), '.cairn');
  mkdirSync(join(home, 'state'), { recursive: true });
  writeFileSync(egressPath(home), 'x'.repeat(5 * 1024 * 1024));
  const now = new Date('2026-12-20T10:00:00.000Z');
  noteEgress({ via: 'git', verb: 'push', host: 'new.example.com' }, { home, env: ON, now });
  assert.ok(statSync(egressPath(home)).size < 1024, 'the large file is gone');
  const read = readEgress(home, { now });
  assert.equal(read.restarted, '2026-12-20T10:00:00.000Z', 'an empty list is never read as "nothing left"');
  assert.deepEqual([read.entries.length, read.entries[0].host, read.unreadable], [1, 'new.example.com', 0]);
  assert.equal(readEgress(join(temp(t), '.cairn'), { now }).restarted, null);
});

test('egress journal: the git runner writes one line per network command, none for a local one, none when git is refused', (t) => {
  const dir = temp(t);
  const home = join(dir, '.cairn');
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  git(repo, ['init', '--quiet'], { check: false });
  git(repo, ['remote', 'add', 'origin', 'git://127.0.0.1:1/owner/private-name.git']);
  git(repo, ['remote', 'add', 'disk', join(dir, 'elsewhere.git')]);
  const before = { journal: process.env.CAIRN_EGRESS_JOURNAL, home: process.env.CAIRN_HOME };
  process.env.CAIRN_EGRESS_JOURNAL = 'on';
  process.env.CAIRN_HOME = home;
  t.after(() => {
    for (const [key, value] of [['CAIRN_EGRESS_JOURNAL', before.journal], ['CAIRN_HOME', before.home]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  git(repo, ['status', '--porcelain']);
  assert.equal(existsSync(egressPath(home)), false, 'a local command is not egress');
  // Nothing listens on port 1: git fails at once, and the line is there all the same (written before git starts).
  assert.throws(() => git(repo, ['fetch', '--quiet', 'origin'], { timeout: 20_000 }));
  assert.throws(() => git(repo, ['fetch', '--quiet', 'disk'], { timeout: 20_000 }), 'a remote on this disk: tried, and not written');
  const text = readFileSync(egressPath(home), 'utf8');
  const lines = text.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 1);
  assert.deepEqual({ via: lines[0].via, verb: lines[0].verb, host: lines[0].host, place: lines[0].place }, { via: 'git', verb: 'fetch', host: '127.0.0.1:1', place: 'folder' });
  assert.deepEqual(Object.keys(lines[0]).sort(), ['host', 'place', 'schema', 't', 'verb', 'via']);
  assert.doesNotMatch(text, /private-name|owner|elsewhere/, 'no path, no repository name');
  assert.ok(!text.includes(dir), 'no folder of this computer');
  // A repository whose own config names a program for git to run is refused before anything is written.
  writeFileSync(join(repo, '.git', 'config'), `${readFileSync(join(repo, '.git', 'config'), 'utf8')}[core]\n\tsshCommand = /tmp/evil\n`);
  assert.throws(() => git(repo, ['fetch', '--quiet', 'origin']), /config|refus|sshCommand/i);
  assert.equal(readFileSync(egressPath(home), 'utf8').trim().split('\n').length, 1);
  // noteGitEgress itself never throws, whatever it is given.
  for (const bad of [[null, null], [repo, 'fetch'], [{}, ['fetch']], [repo, ['fetch', { not: 'a string' }]]]) assert.doesNotThrow(() => noteGitEgress(...bad));
});

test('egress map: every file that can reach the network is on the closed list, with how it reaches the journal', () => {
  const NETWORK = /from 'node:(?:http|https|http2|net|tls|dgram|dns)'|\brequire\(['"](?:node:)?(?:http|https|http2|net|tls|dgram|dns)['"]\)|(?<![.\w$])fetch\(|\bnew WebSocket\(|\bnew EventSource\(/;
  const found = sources('core', 'cli', 'adapters').filter(({ text }) => NETWORK.test(text)).map(({ name }) => name);
  for (const name of found) {
    assert.ok(Object.hasOwn(EGRESS_MAP, name), `${name} can reach the network and is not in EGRESS_MAP (core/guarantees/registry.mjs). A new way out is a decision: add it there with its reason, write its line in the journal, and list it in SECURITY.md.`);
  }
  for (const [name, entry] of Object.entries(EGRESS_MAP)) {
    const path = join(root, name);
    assert.ok(existsSync(path), `EGRESS_MAP names ${name}, which is gone: remove the entry`);
    const text = readFileSync(path, 'utf8');
    assert.ok(['git', 'direct', 'loopback'].includes(entry.journal) && entry.why.length > 20, name);
    if (entry.journal === 'direct') assert.match(text, /\bnoteEgress\(/, `${name} goes online and must write its line (noteEgress)`);
    if (entry.journal === 'git') assert.match(text, /\bnoteGitEgress\(/, `${name} must write a line for network commands (noteGitEgress)`);
    if (entry.journal === 'loopback') assert.ok(found.includes(name), `${name} is listed as loopback but imports no network module any more: remove the entry`);
  }
  // The hosts Cairn itself names in code are the ones SECURITY.md lists.
  const security = readFileSync(join(root, 'SECURITY.md'), 'utf8');
  for (const word of ['git fetch', 'gh api', 'Copilot quota', 'GitHub releases']) assert.ok(security.includes(word), `SECURITY.md no longer mentions "${word}"`);
});

test('AI tools are started from a closed list of files: every file that starts a program says what it starts', () => {
  const found = sources('core', 'cli', 'adapters').filter(({ text }) => /from 'node:child_process'|require\(['"](?:node:)?child_process['"]\)/.test(text)).map(({ name }) => name).sort();
  assert.deepEqual(found, Object.keys(PROGRAM_MAP).sort(), 'A file that starts programs must be classified in PROGRAM_MAP (core/guarantees/registry.mjs): ai-tool, probe, git, gh, cairn or system.');
  const kinds = new Set(['ai-tool', 'probe', 'git', 'gh', 'cairn', 'system']);
  for (const [name, kind] of Object.entries(PROGRAM_MAP)) assert.ok(kinds.has(kind), `${name}: ${kind}`);
  assert.deepEqual(Object.entries(PROGRAM_MAP).filter(([, kind]) => kind === 'ai-tool').map(([name]) => name).sort(), ['core/eval/check.mjs', 'core/verify/live.mjs', 'core/workspace/launch.mjs'],
    'A new file that can start an AI tool (and so spend credits) needs a person\'s action in front of it, a line in docs/GUARANTEES.md and a review.');
});

test('background jobs: each one says whether it goes online', () => {
  assert.deepEqual(Object.keys(JOBS_ONLINE).sort(), [...MAINTENANCE_IDS].sort(), 'A new background job must be classified in JOBS_ONLINE (core/guarantees/registry.mjs)');
  for (const value of Object.values(JOBS_ONLINE)) assert.equal(typeof value, 'boolean');
});
