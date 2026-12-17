// Workstream D: one git runner (no hooks, no repository-chosen programs, absolute git), the executable
// lookup that never uses the working folder, the push check on unpushed commits (M3), and writes that stay
// inside the vault (R4/M1/R5, Windows names).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { loadVaultConfig } from '../core/brain/config.mjs';
import { pushPlan } from '../core/brain/sync.mjs';
import { createBrainNote } from '../core/brain/write.mjs';
import { fastForward } from '../core/hub/maintenance-work.mjs';
import { resolveExecutable } from '../core/security/executable.mjs';
import {
  NO_HOOKS, assertNotOption, git as safeGit, neutralCwd, repoConfigProblems, unsafeConfigEntries,
} from '../core/security/git.mjs';
import {
  ContainmentError, isReservedName, nameProblem, portableStem, relativeProblem, resolveInside,
} from '../core/security/real-path.mjs';

const TOKEN = ['gh', 'p_', 'a1'.repeat(18)].join('');
const raw = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function sandbox(t, prefix = 'cairn-sec-d-') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function repo(root, name = 'repo') {
  const path = join(root, name);
  execFileSync('git', ['init', '--quiet', '-b', 'main', path]);
  raw(path, 'config', 'user.email', 'tester@example.invalid');
  raw(path, 'config', 'user.name', 'Tester');
  return path;
}

test('git runner: a repository whose own config names a program is refused before git runs', (t) => {
  const root = sandbox(t);
  const path = repo(root);
  const marker = join(root, 'PWNED');
  raw(path, 'config', 'core.fsmonitor', `touch ${marker}`);
  assert.throws(() => safeGit(path, ['status', '--porcelain']), (error) => error.code === 'unsafe-git-config' && error.keys.includes('core.fsmonitor'));
  raw(path, 'config', '--unset', 'core.fsmonitor');
  for (const [key, value] of [['core.sshCommand', 'x'], ['credential.helper', '!x'], ['filter.evil.smudge', 'x'], ['include.path', '../x'],
    ['remote.origin.uploadpack', 'x'], ['gpg.program', 'x'], ['core.hooksPath', '.hooks'], ['core.worktree', '/']]) {
    raw(path, 'config', key, value);
    assert.deepEqual(repoConfigProblems(path).map((p) => p.key), [key.toLowerCase()], key);
    raw(path, 'config', '--unset', key);
  }
  assert.deepEqual(repoConfigProblems(path), [], 'a clean repository passes');
  assert.equal(existsSync(marker), false);
});

test('git runner: core.fsmonitor is accepted only as the literal switch true or false, never as a program', (t) => {
  const list = (...entries) => entries.map(([k, v]) => (v === undefined ? k : `${k}\n${v}`)).join('\0');
  // Git for Windows and feature.manyFiles write `true`: git's built-in monitor, no external program.
  for (const value of ['true', 'false', 'TRUE', 'False']) {
    assert.deepEqual(unsafeConfigEntries(list(['core.fsmonitor', value])), [], value);
  }
  // Anything that could be a program, a hook name or a path stays refused.
  for (const value of ['/usr/bin/evil', 'C:\\tools\\evil.exe', '.git/hooks/fsmonitor-watchman', 'touch /tmp/x', 'true ', ' true', 'truee', 'yes', 'on', '1', '2', '', 'true; evil', 'false\n/evil']) {
    assert.deepEqual(unsafeConfigEntries(list(['core.fsmonitor', value])).map((p) => p.key), ['core.fsmonitor'], JSON.stringify(value));
  }
  assert.deepEqual(unsafeConfigEntries(list(['core.fsmonitor'])).map((p) => p.key), ['core.fsmonitor'], 'a valueless entry stays refused');
  // A second, program entry for the same key is not hidden by the first one.
  assert.deepEqual(unsafeConfigEntries(list(['core.fsmonitor', 'true'], ['core.fsmonitor', '/evil'])).map((p) => p.key), ['core.fsmonitor']);
  // The switch is an exception for that one key only.
  assert.deepEqual(unsafeConfigEntries(list(['core.sshcommand', 'true'], ['core.hookspath', 'false'], ['core.editor', 'true'])).map((p) => p.key), ['core.sshcommand', 'core.hookspath', 'core.editor']);

  // Against a real repository: the switch runs git normally; a program in its place is refused before git starts.
  const root = sandbox(t);
  const path = repo(root);
  const marker = join(root, 'FSMONITOR-RAN');
  raw(path, 'config', 'core.fsmonitor', 'true');
  assert.deepEqual(repoConfigProblems(path), []);
  assert.equal(String(safeGit(path, ['status', '--porcelain'])).trim(), '');
  raw(path, 'config', 'core.fsmonitor', `touch ${marker}`);
  assert.throws(() => safeGit(path, ['status', '--porcelain']), (error) => error.code === 'unsafe-git-config' && error.keys.includes('core.fsmonitor') && error.why.length > 0);
  raw(path, 'config', '--add', 'core.fsmonitor', 'true');
  assert.deepEqual(repoConfigProblems(path).map((p) => p.key), ['core.fsmonitor'], 'a program entry next to the switch is still caught');
  assert.equal(existsSync(marker), false);
});

test('git runner: git-crypt and git-lfs filters stay allowed when the program is the real one', () => {
  const list = (entries) => entries.map(([k, v]) => `${k}\n${v}`).join('\0');
  assert.deepEqual(unsafeConfigEntries(list([['filter.git-crypt.smudge', '"git-crypt" smudge'], ['filter.git-crypt.clean', '"git-crypt" clean'],
    ['diff.git-crypt.textconv', '"git-crypt" diff'], ['filter.lfs.process', 'git-lfs filter-process']])), []);
  const found = unsafeConfigEntries(list([['filter.git-crypt.smudge', '"/shared/git-crypt" smudge'], ['filter.lfs.clean', 'sh -c evil']]), { toolPath: () => '/usr/bin/git-crypt' });
  assert.deepEqual(found.map((p) => p.key), ['filter.git-crypt.smudge', 'filter.lfs.clean']);
  assert.deepEqual(unsafeConfigEntries(list([['filter.git-crypt.smudge', '"/usr/bin/git-crypt" smudge']]), { toolPath: () => '/usr/bin/git-crypt' }), []);
});

test('git runner: hooks in the repository never run, and option-looking values are refused', (t) => {
  const root = sandbox(t);
  const path = repo(root);
  const marker = join(root, 'HOOK-RAN');
  const hook = join(path, '.git', 'hooks', 'pre-commit');
  writeFileSync(hook, `#!/bin/sh\ntouch "${marker}"\n`);
  chmodSync(hook, 0o755);
  writeFileSync(join(path, 'a.md'), 'x\n');
  safeGit(path, ['add', '-A']);
  safeGit(path, ['commit', '--quiet', '-m', 'one']);
  assert.equal(existsSync(marker), false, 'the pre-commit hook was not run');
  assert.equal(raw(path, 'log', '--format=%s'), 'one');
  if (process.platform !== 'win32') assert.equal(NO_HOOKS, '/dev/null');
  assert.throws(() => assertNotOption('--upload-pack=x', 'remote'), /starts with "-"/);
  assert.equal(assertNotOption('https://example.invalid/x.git'), 'https://example.invalid/x.git');
});

test('git runner: commands without a repository run in a fresh private folder, never the temp root', () => {
  const cwd = neutralCwd();
  assert.notEqual(cwd, tmpdir());
  assert.equal(dirname(cwd), tmpdir());
  assert.match(cwd, /cairn-git-[^\\/]+$/);
  assert.match(String(safeGit(null, ['--version'])), /^git version/);
});

test('brains-pull: a brain whose git config runs a program is skipped with the reason, and git never fetches it', (t) => {
  const root = sandbox(t);
  const path = repo(root);
  raw(path, 'config', 'core.sshCommand', `touch ${join(root, 'PWNED')}`);
  const calls = [];
  const outcome = fastForward(path, { git: (cwd, args) => { calls.push(args); return ''; } });
  assert.equal(outcome.status, 'skipped');
  assert.match(outcome.reason, /core\.sshcommand/);
  assert.deepEqual(calls, []);
});

test('resolveExecutable: absolute PATH folders only, never the working folder; Windows system tools and .exe only', (t) => {
  const root = sandbox(t);
  const here = join(root, 'repo');
  const bin = join(root, 'bin');
  mkdirSync(here);
  mkdirSync(bin);
  for (const dir of [here, bin]) { writeFileSync(join(dir, 'tool'), '#!/bin/sh\n'); chmodSync(join(dir, 'tool'), 0o755); }
  // A real file without extension is a program on POSIX only; on Windows the same rules are checked below
  // through the seams, where only .exe and .com count.
  const tool = process.platform === 'win32' ? 'tool.exe' : 'tool';
  if (process.platform === 'win32') for (const dir of [here, bin]) writeFileSync(join(dir, tool), '');
  assert.equal(resolveExecutable(tool, { env: { PATH: ['.', here].join(delimiter) }, cwd: here }), null, 'not ".", not the working folder');
  assert.equal(resolveExecutable(tool, { env: { PATH: ['.', 'bin', bin].join(delimiter) }, cwd: here }), join(bin, tool));
  assert.equal(resolveExecutable('../tool', { env: { PATH: bin } }), null);
  const files = new Set(['C:\\Windows\\System32\\reg.exe', 'C:\\Git\\cmd\\git.cmd', 'C:\\Git\\bin\\git.exe', 'D:\\work\\git.exe']);
  const exists = (path) => files.has(path);
  const env = { PATH: '.;D:\\work;C:\\Git\\cmd;C:\\Git\\bin', PATHEXT: '.CMD;.EXE', SystemRoot: 'C:\\Windows' };
  assert.equal(resolveExecutable('git', { env, platform: 'win32', cwd: 'D:\\work', exists }), 'C:\\Git\\bin\\git.exe', 'skips the working folder and .cmd shims');
  assert.equal(resolveExecutable('reg', { env: { PATH: 'D:\\work', SystemRoot: 'C:\\Windows' }, platform: 'win32', cwd: 'E:\\', exists }), 'C:\\Windows\\System32\\reg.exe');
});

test('push check (M3): a secret in an unpushed commit blocks the push even after the file was deleted from disk', (t) => {
  const root = sandbox(t);
  const remote = join(root, 'remote.git');
  execFileSync('git', ['init', '--quiet', '--bare', remote]);
  const path = repo(root, 'brain');
  raw(path, 'remote', 'add', 'origin', remote);
  writeFileSync(join(path, 'a.md'), 'hello\n');
  raw(path, 'add', '-A');
  raw(path, 'commit', '--quiet', '-m', 'first');
  raw(path, 'push', '--quiet', '-u', 'origin', 'main');
  writeFileSync(join(path, 'leak.md'), `key ${TOKEN}\n`);
  raw(path, 'add', '-A');
  raw(path, 'commit', '--quiet', '-m', 'oops');
  rmSync(join(path, 'leak.md'));
  const plan = pushPlan({ id: 'own', own: true, path }, { visibility: () => ({ visibility: 'private' }) });
  assert.match(plan.blocked ?? '', /leak\.md:1 in a commit not pushed yet looks like a GitHub token/);
  // A red note committed, then relabelled green on disk: its committed form is what would leave.
  raw(path, 'reset', '--quiet', '--hard', 'origin/main');
  writeFileSync(join(path, 'health.md'), '---\nprivacy: red\n---\n# Health\n');
  raw(path, 'add', '-A');
  raw(path, 'commit', '--quiet', '-m', 'private');
  writeFileSync(join(path, 'health.md'), '---\nprivacy: green\n---\n# Health\n');
  const red = pushPlan({ id: 'own', own: true, path, privateNotes: 'block' }, { visibility: () => ({ visibility: 'public' }) });
  assert.ok(red.problems.some((p) => p.file === 'health.md' && p.rule === 'privacy-red-committed'), JSON.stringify(red.problems));
});

test('Windows names: device names, trailing dots and spaces, streams and absolute forms are refused', () => {
  for (const name of ['CON', 'nul.md', 'Com1.txt', 'LPT9', 'aux ', 'CONIN$']) assert.equal(isReservedName(name), true, name);
  for (const name of ['Console', 'nullable.md', 'com10']) assert.equal(isReservedName(name), false, name);
  assert.match(nameProblem('note.md:secret'), /character/);
  assert.match(nameProblem('note.'), /trailing/);
  assert.equal(nameProblem('note.md:x', { windows: false }), null);
  for (const rel of ['../x', 'a/../../x', '/etc', 'C:\\x', 'C:x', '\\\\?\\C:\\x', '\\\\server\\share', 'a//b', 'Journal/NUL']) assert.ok(relativeProblem(rel), rel);
  assert.equal(relativeProblem('Knowledge/Sub folder'), null);
  assert.equal(portableStem('Meeting notes. '), 'Meeting notes');
  assert.equal(portableStem('NUL'), null);
});

test('resolveInside: writes stay in the root, through no link or junction', (t) => {
  const root = sandbox(t);
  const vault = join(root, 'vault');
  const outside = join(root, 'outside');
  mkdirSync(vault);
  mkdirSync(outside);
  assert.equal(resolveInside(vault, 'Knowledge/New.md'), join(vault, 'Knowledge', 'New.md'));
  assert.throws(() => resolveInside(vault, '../outside/x.md'), ContainmentError);
  symlinkSync(outside, join(vault, 'Linked'), 'junction');
  assert.throws(() => resolveInside(vault, 'Linked/x.md'), /leads outside|link or a junction/);
  symlinkSync(join(vault, 'Knowledge'), join(vault, 'Inner'), 'junction');
  mkdirSync(join(vault, 'Knowledge'));
  assert.throws(() => resolveInside(vault, 'Inner/x.md'), /link or a junction/, 'a link is refused even when it stays inside');
});

test('vault config (M1/R5): a role or zone folder outside the vault is ignored with a finding; notes land inside', (t) => {
  const root = sandbox(t);
  const vault = join(root, 'vault');
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({
    vault_id: 'v', owner: 'tester', schema_version: 2,
    roles: { work: 'Work', inbox: '../outside/inbox', knowledge: '../outside', procedures: 'Procedures', systems: 'Systems', teams: 'Teams', people: 'People',
      maps: 'Maps', sources: 'Sources', journal: '/tmp/j', templates: 'Templates', attachments: 'Attachments', extra: 'CON' },
    zones: [{ folder: '../../x', privacy: 'green' }, { folder: 'Knowledge', privacy: 'red' }],
  }));
  const config = loadVaultConfig(vault);
  assert.equal(config.roles.knowledge, 'Knowledge');
  assert.equal(config.roles.inbox, 'Inbox');
  assert.equal(config.roles.journal, 'Journal');
  assert.equal('extra' in config.roles, false);
  assert.deepEqual(config.findings.map((f) => f.code).sort(), ['role-invalid', 'role-invalid', 'role-invalid', 'role-invalid', 'zone-invalid']);
  const created = createBrainNote(vault, { type: 'concept', title: 'Evil', summary: 'A concept note that must be written inside the vault only.', source: ['manual'] });
  assert.match(created.rel, /^Knowledge\//);
  assert.equal(existsSync(join(root, 'outside')), false);
  assert.ok(readFileSync(join(vault, 'log.md'), 'utf8').includes('Evil'));
  assert.throws(() => createBrainNote(vault, { type: 'concept', title: 'NUL', summary: 'A concept note whose title is a Windows device name here.', source: ['manual'] }), /device/);
});

test('vault writes: a role folder that is a link out of the vault is refused', (t) => {
  const root = sandbox(t);
  const vault = join(root, 'vault');
  const outside = join(root, 'outside');
  mkdirSync(join(vault, '_brain'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ vault_id: 'v', owner: 'tester', schema_version: 2 }));
  symlinkSync(outside, join(vault, 'Knowledge'), 'junction');
  assert.throws(() => createBrainNote(vault, { type: 'concept', title: 'Escape', summary: 'A concept note that tries to leave through a linked folder.', source: ['manual'] }), /Refused to write/);
  assert.equal(existsSync(join(outside, 'Escape.md')), false);
});
