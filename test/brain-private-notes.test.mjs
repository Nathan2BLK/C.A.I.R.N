// Private (privacy-red) notes and a brain's backup: they may go to a private repository, they stay on this
// computer when the remote is public or cannot be checked (the rest is still pushed), and they never leave in
// clear when the brain says 'block'. The remote's visibility is checked anonymously, never with a token.
// Every remote here is a local bare repository; the public/private answer comes from a seam.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  applyPush, brainGitState, detectEncryption, isRedNote, keepOutOfGit, publicReadUrl, pushPlan, remoteVisibility, syncSummary,
} from '../core/brain/sync.mjs';
import { emptyGitConfig } from '../core/security/git.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const note = (privacy) => `---\nid: x\ntype: concept\nprivacy: ${privacy}\n---\n# Note\n`;
const PUBLIC = () => ({ visibility: 'public', checked: 'https://example.invalid/me/brain' });
const PRIVATE = () => ({ visibility: 'private', checked: 'https://example.invalid/me/brain' });
const OFFLINE = () => ({ visibility: 'unknown', reason: 'Could not resolve host: example.invalid' });

function setup(t) {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-private-notes-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const remote = join(sandbox, 'remote.git');
  execFileSync('git', ['init', '--quiet', '--bare', remote]);
  const brain = join(sandbox, 'brain');
  execFileSync('git', ['clone', '--quiet', remote, brain], { stdio: 'ignore' });
  git(brain, 'config', 'user.email', 'tester@example.invalid');
  git(brain, 'config', 'user.name', 'Tester');
  git(brain, 'checkout', '--quiet', '-b', 'main');
  return { sandbox, remote, brain, own: { id: 'own', own: true, path: brain } };
}

const onRemote = (remote) => {
  try { return git(remote, 'ls-tree', '-r', '--name-only', 'main').split('\n').filter(Boolean).sort(); } catch { return []; }
};

test('a private repository takes private notes, and the plan says it checked', (t) => {
  const { remote, own, brain } = setup(t);
  writeFileSync(join(brain, 'a.md'), note('green'));
  writeFileSync(join(brain, 'journal.md'), note('red'));
  const plan = pushPlan(own, { visibility: PRIVATE });
  assert.equal(plan.blocked, null);
  assert.equal(plan.privateNotes.count, 1);
  assert.equal(plan.privateNotes.remote.visibility, 'private');
  assert.ok(plan.notes.some((n) => /private repository/.test(n)));
  applyPush(own, { visibility: PRIVATE });
  assert.deepEqual(onRemote(remote), ['a.md', 'journal.md']);
});

test('a public repository: the push is refused, then "keep them on this computer" pushes the rest only', (t) => {
  const { remote, own, brain } = setup(t);
  writeFileSync(join(brain, 'a.md'), note('green'));
  writeFileSync(join(brain, 'journal one.md'), note('red'));
  writeFileSync(join(brain, 'health.md'), note('Red'));
  const plan = pushPlan(own, { visibility: PUBLIC });
  assert.match(plan.blocked, /anyone can read this repository/);
  assert.equal(plan.privateNotes.canKeepLocal, true);
  assert.equal(plan.privateNotes.count, 2);

  const kept = pushPlan(own, { visibility: PUBLIC, keepPrivateLocal: true });
  assert.equal(kept.blocked, null);
  assert.deepEqual(kept.files.map((f) => f.path), ['a.md']);
  assert.deepEqual(kept.privateNotes.keptLocal.sort(), ['health.md', 'journal one.md']);
  const result = applyPush(own, { visibility: PUBLIC, keepPrivateLocal: true });
  assert.deepEqual(result.keptLocal.sort(), ['health.md', 'journal one.md']);
  assert.deepEqual(onRemote(remote), ['a.md']);
  // The private notes are still on disk, and git stops listing them: the brain reads clean.
  assert.ok(existsSync(join(brain, 'journal one.md')));
  assert.equal(syncSummary(brainGitState(brain)), 'clean');
  const exclude = readFileSync(join(brain, '.git', 'info', 'exclude'), 'utf8');
  assert.match(exclude, /^\/journal one\.md$/m);
});

test("the brain's own rule 'local' keeps private notes here without asking, and a later note joins them", (t) => {
  const { remote, brain } = setup(t);
  const own = { id: 'own', own: true, path: brain, privateNotes: 'local' };
  writeFileSync(join(brain, 'a.md'), note('green'));
  writeFileSync(join(brain, 'j1.md'), note('red'));
  let calls = 0;
  const visibility = () => { calls += 1; return PRIVATE(); };
  applyPush(own, { visibility });
  assert.equal(calls, 0, 'no network check is needed when private notes stay here');
  writeFileSync(join(brain, 'j2.md'), note('red'));
  writeFileSync(join(brain, 'b.md'), note('orange'));
  applyPush(own, { visibility });
  assert.deepEqual(onRemote(remote), ['a.md', 'b.md']);
  const exclude = readFileSync(join(brain, '.git', 'info', 'exclude'), 'utf8');
  assert.equal((exclude.match(/# cairn: private notes/g) ?? []).length, 1, 'one block, rewritten');
  assert.match(exclude, /\/j1\.md/);
  assert.match(exclude, /\/j2\.md/);
});

test('only private notes changed and they stay here: nothing to push, said plainly', (t) => {
  const { own, brain } = setup(t);
  writeFileSync(join(brain, 'a.md'), note('green'));
  applyPush(own, { visibility: PUBLIC });
  writeFileSync(join(brain, 'j.md'), note('red'));
  const plan = pushPlan(own, { visibility: PUBLIC, keepPrivateLocal: true });
  assert.match(plan.blocked, /only private notes changed/);
});

test('a private note already in a commit not pushed yet cannot be left out: refused, no "keep here" offer', (t) => {
  const { own, brain } = setup(t);
  writeFileSync(join(brain, 'a.md'), note('green'));
  applyPush(own, { visibility: PUBLIC });
  writeFileSync(join(brain, 'j.md'), note('red'));
  git(brain, 'add', '-A');
  git(brain, 'commit', '--quiet', '-m', 'by hand');
  const plan = pushPlan(own, { visibility: PUBLIC, keepPrivateLocal: true });
  assert.ok(plan.blocked);
  assert.equal(plan.problems[0].rule, 'privacy-red-committed');
  assert.equal(plan.privateNotes.canKeepLocal, false);
});

test('when the remote cannot be checked (offline), private notes are not sent, and the reason is given', (t) => {
  const { own, brain } = setup(t);
  writeFileSync(join(brain, 'j.md'), note('red'));
  const plan = pushPlan(own, { visibility: OFFLINE });
  assert.match(plan.blocked, /could not check that the repository is private/);
  assert.equal(plan.privateNotes.canKeepLocal, true);
});

test("rule 'block' refuses private notes in clear even to a private repository; an encrypted file passes", (t) => {
  const { own, brain } = setup(t);
  const strict = { ...own, privateNotes: 'block' };
  writeFileSync(join(brain, 'j.md'), note('red'));
  assert.match(pushPlan(strict, { visibility: PRIVATE }).blocked, /privacy-red/);
  writeFileSync(join(brain, '.gitattributes'), 'j.md filter=git-crypt diff=git-crypt\n');
  assert.equal(detectEncryption(brain), 'git-crypt');
  assert.match(pushPlan(strict, { visibility: PRIVATE }).blocked, /privacy-red/, 'the line alone encrypts nothing');
  git(brain, 'config', 'filter.git-crypt.clean', '"git-crypt" clean');
  const plan = pushPlan(strict, { visibility: PRIVATE });
  assert.equal(plan.blocked, null);
  assert.equal(plan.privateNotes.encrypted, 1);
  assert.equal(plan.privateNotes.encryption.detected, 'git-crypt');
});

test('a push without any private note never checks the remote (no network)', (t) => {
  const { own, brain } = setup(t);
  writeFileSync(join(brain, 'a.md'), note('green'));
  let calls = 0;
  const plan = pushPlan(own, { visibility: () => { calls += 1; return PUBLIC(); } });
  assert.equal(plan.blocked, null);
  assert.equal(calls, 0);
  assert.equal(plan.privateNotes.remote, null);
});

test('isRedNote reads the label in any case or quoting, and never fails on a broken note', () => {
  assert.equal(isRedNote(note('red')), true);
  assert.equal(isRedNote(note('RED')), true);
  assert.equal(isRedNote(note('"red"')), true);
  assert.equal(isRedNote(note('orange')), false);
  assert.equal(isRedNote('---\nprivacy: [unclosed\n'), false);
  assert.equal(isRedNote('no front matter'), false);
});

test('publicReadUrl turns ssh and scp addresses into the https one a stranger would read', () => {
  assert.equal(publicReadUrl('git@github.com:me/brain.git'), 'https://github.com/me/brain.git');
  assert.equal(publicReadUrl('ssh://git@gitlab.com:22/me/brain.git'), 'https://gitlab.com/me/brain.git');
  assert.equal(publicReadUrl(['https://user', 'secret@example.invalid/me/b.git'].join(':')), 'https://example.invalid/me/b.git');
  assert.equal(publicReadUrl('/srv/brains/b.git'), null);
});

test('remoteVisibility: a folder is local, an anonymous read decides public or private, a network error is unknown', () => {
  assert.equal(remoteVisibility('/srv/brains/b.git').visibility, 'local');
  assert.equal(remoteVisibility('C:\\Brains\\b.git').visibility, 'local');
  assert.equal(remoteVisibility('file:///srv/b.git').visibility, 'local');
  const seen = [];
  const ok = (cwd, args, options) => { seen.push({ args, options }); return 'abc\trefs/heads/main\n'; };
  assert.equal(remoteVisibility('git@github.com:me/brain.git', { git: ok }).visibility, 'public');
  // Anonymous: credential helpers emptied, prompts off.
  assert.deepEqual(seen[0].args.slice(0, 4), ['-c', 'credential.helper=', '-c', 'core.askPass=']);
  assert.equal(seen[0].options.env.GIT_TERMINAL_PROMPT, '0');
  const fail = (message) => () => { throw Object.assign(new Error('git failed'), { stderr: message }); };
  assert.equal(remoteVisibility('https://github.com/me/brain.git', { git: fail("fatal: could not read Username for 'https://github.com': terminal prompts disabled") }).visibility, 'private');
  assert.equal(remoteVisibility('https://example.invalid/me/b.git', { git: fail('remote: Repository not found.\nfatal: repository not found') }).visibility, 'private');
  const offline = remoteVisibility('https://example.invalid/me/b.git', { git: fail('fatal: unable to access: Could not resolve host: example.invalid') });
  assert.equal(offline.visibility, 'unknown');
  assert.match(offline.reason, /resolve host/);
  assert.equal(remoteVisibility('weird-address').visibility, 'unknown');
});

test('remoteVisibility: the anonymous check never gives git the Windows null device as its global config', () => {
  const ok = () => 'abc\trefs/heads/main\n';
  for (const platform of ['win32', 'linux']) {
    let env = null;
    let argv = [];
    remoteVisibility('https://github.com/me/brain.git', { platform, git: (cwd, args, options) => { env = options.env; argv = args; return ok(); } });
    assert.equal(argv.includes('http.extraHeader='), platform === 'win32');
    const file = env.GIT_CONFIG_GLOBAL;
    if (platform === 'win32') {
      // \\.\nul and /dev/null both fail or mean something else on Windows: it must be a real, empty file.
      assert.ok(!/nul$|^\/dev\/null$/i.test(file), `no null device on Windows: ${file}`);
      assert.ok(existsSync(file) && statSync(file).isFile() && statSync(file).size === 0, 'an existing empty file');
    } else {
      assert.equal(file, '/dev/null');
    }
    // POSIX ignores the system file; Windows keeps Git for Windows' own (its TLS backend), minus any header.
    assert.equal(env.GIT_CONFIG_NOSYSTEM, platform === 'win32' ? undefined : '1');
  }
});

test('emptyGitConfig: real git reads the file as "no settings", on every platform', () => {
  const file = emptyGitConfig({ platform: 'win32' });
  const out = execFileSync('git', ['config', '--global', '--list'], {
    encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: file, GIT_CONFIG_NOSYSTEM: '1' },
  });
  assert.equal(out.trim(), '');
});

test('remoteVisibility: a failing check stays unknown (fail closed) and names the git command that failed', () => {
  const broken = () => { throw Object.assign(new Error('git failed'), { stderr: "fatal: unable to access '\\\\.\\nul': Invalid argument" }); };
  const seen = remoteVisibility('https://github.com/me/brain.git', { git: broken });
  assert.equal(seen.visibility, 'unknown');
  assert.match(seen.reason, /^git ls-remote failed: fatal: unable to access/);
});

test('keepOutOfGit keeps lines the person wrote and escapes special file names', (t) => {
  const { brain } = setup(t);
  const file = join(brain, '.git', 'info', 'exclude');
  writeFileSync(file, '# mine\n*.tmp\n');
  keepOutOfGit(brain, ['a#b.md', '[x].md']);
  keepOutOfGit(brain, ['a#b.md']);
  const text = readFileSync(file, 'utf8');
  assert.match(text, /^\*\.tmp$/m);
  assert.match(text, /^\/a\\#b\.md$/m);
  assert.match(text, /^\/\\\[x\\\]\.md$/m);
  assert.equal((text.match(/a\\#b/g) ?? []).length, 1);
  writeFileSync(join(brain, 'a#b.md'), 'x');
  writeFileSync(join(brain, '[x].md'), 'x');
  assert.equal(brainGitState(brain).changeCount, 0, 'git ignores them');
});
