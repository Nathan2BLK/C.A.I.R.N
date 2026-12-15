import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { backupStatus, restoreBackup } from '../core/install/backup.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function commitAll(cwd, message) {
  git(cwd, ['add', '--all']);
  git(cwd, ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '--quiet', '-m', message]);
}

// Files and their bytes under a folder, without its .git.
function snapshot(root) {
  const result = {};
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else result[relative(root, path).split(sep).join('/')] = readFileSync(path, 'utf8');
    }
  };
  visit(root);
  return result;
}

// A Cairn home (fake), a brain made by `cairn init` and kept in git, and a local bare repository as the backup remote.
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-backup-restore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  const brain = join(root, 'brain');
  const remote = join(root, 'backup.git');
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: '' } });
  assert.equal(run('init', '--vault', brain, '--owner', 'Test').status, 0);
  git(brain, ['init', '--quiet']);
  commitAll(brain, 'brain: first notes');
  git(root, ['init', '--quiet', '--bare', remote]);
  return { root, home, brain, remote, run };
}

test('backup status: not configured, then no backup yet, then up to date after a run', (t) => {
  const { home, brain, remote, run } = setup(t);
  const unconfigured = backupStatus({ home, vault: brain, env: {} });
  assert.equal(unconfigured.state, 'not-configured');
  assert.equal(unconfigured.fix, 'cairn backup init --remote <url>');

  assert.equal(run('backup', 'init', '--remote', remote, '--home', home).status, 0);
  const never = JSON.parse(run('backup', 'status', '--home', home, '--vault', brain, '--json').stdout);
  assert.equal(never.state, 'never');
  assert.equal(never.lastBackup, null);

  const backup = run('backup', 'run', '--home', home, '--vault', brain);
  assert.equal(backup.status, 0, backup.stderr);
  const status = run('backup', 'status', '--home', home, '--vault', brain, '--json');
  assert.equal(status.status, 0, status.stderr);
  const report = JSON.parse(status.stdout);
  assert.equal(report.state, 'up-to-date');
  assert.equal(report.remote, remote);
  assert.equal(report.lastBackup.commit, JSON.parse(backup.stdout).commit);
  assert.ok(!Number.isNaN(Date.parse(report.lastBackup.at)), 'the time of the last backup');
  assert.equal(report.lastBackup.vaultHead, git(brain, ['rev-parse', 'HEAD']), 'the backup records the brain commit it copied');
  assert.deepEqual(report.notBackedUp, { files: { added: [], modified: [], deleted: [] }, count: 0, commits: 0 });
  assert.match(run('backup', 'status', '--home', home, '--vault', brain).stdout, /^Backup remote: .*\nLast backup: \S+ \(commit [0-9a-f]{12}\)\nUp to date:/);
});

test('backup status lists the files and commits the backup does not have yet; without a brain it says so', (t) => {
  const { home, brain, remote, run } = setup(t);
  run('backup', 'init', '--remote', remote, '--home', home);
  assert.equal(run('backup', 'run', '--home', home, '--vault', brain).status, 0);
  writeFileSync(join(brain, 'Home.md'), `${readFileSync(join(brain, 'Home.md'), 'utf8')}\nA new line.\n`);
  writeFileSync(join(brain, 'Inbox', 'new idea.md'), '# New idea\n');
  unlinkSync(join(brain, 'AGENTS.md'));
  commitAll(brain, 'brain: more notes');
  writeFileSync(join(brain, 'Inbox', 'draft.md'), '# Not committed yet\n');

  const report = backupStatus({ home, vault: brain, env: {} });
  assert.equal(report.state, 'changes');
  assert.deepEqual(report.notBackedUp.files, { added: ['Inbox/draft.md', 'Inbox/new idea.md'], modified: ['Home.md'], deleted: ['AGENTS.md'] });
  assert.equal(report.notBackedUp.count, 4);
  assert.equal(report.notBackedUp.commits, 1);
  assert.equal(report.fix, `cairn backup run --vault "${brain}"`, 'the fix names the brain that was given');
  const text = run('backup', 'status', '--home', home, '--vault', brain).stdout;
  assert.match(text, /Not backed up yet in .*: 4 file\(s\), 1 commit\(s\)\./);
  assert.match(text, / {2}deleted \(1\):\n {4}AGENTS\.md/);

  const unknown = backupStatus({ home, env: {} });
  assert.equal(unknown.state, 'unknown-local');
  assert.match(unknown.note, /no brain given/);
});

test('backup status reports an unreachable remote and exits 1', (t) => {
  const { root, home, run } = setup(t);
  run('backup', 'init', '--remote', join(root, 'missing.git'), '--home', home);
  const status = run('backup', 'status', '--home', home, '--json');
  assert.equal(status.status, 1);
  const report = JSON.parse(status.stdout);
  assert.equal(report.state, 'unreachable');
  assert.match(report.error, /cannot be read/);
});

test('backup restore rebuilds the brain in an empty folder, checks it, and never writes into a non-empty one', (t) => {
  const { root, home, brain, remote, run } = setup(t);
  run('backup', 'init', '--remote', remote, '--home', home);
  assert.equal(run('backup', 'run', '--home', home, '--vault', brain).status, 0);
  const backedUp = snapshot(brain);
  // The brain's own .gitignore applies to its backup: the per-machine Obsidian layout is not in it.
  assert.ok(Object.hasOwn(backedUp, '.obsidian/workspace.json'));
  delete backedUp['.obsidian/workspace.json'];

  const occupied = join(root, 'occupied');
  mkdirSync(occupied);
  writeFileSync(join(occupied, 'keep.md'), 'mine\n');
  const refused = run('backup', 'restore', '--to', occupied, '--home', home);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /not an empty folder\. Nothing was written\./);
  assert.deepEqual(readdirSync(occupied), ['keep.md']);
  assert.equal(run('backup', 'restore', '--home', home).status, 1, '--to is required');

  const target = join(root, 'restored');
  const restored = run('backup', 'restore', '--to', target, '--home', home, '--json');
  assert.equal(restored.status, 0, restored.stderr);
  const report = JSON.parse(restored.stdout);
  assert.equal(report.restored, target);
  assert.equal(report.lint.ok, true);
  assert.equal(report.files, Object.keys(backedUp).length);
  assert.deepEqual(snapshot(target), backedUp, 'the brain as it was backed up');
  assert.equal(existsSync(join(target, '.git')), false);
  assert.match(report.notRestored[0], /cairn\/config\.json/);

  // Another computer: no Cairn config, the remote named with --from, an empty folder that already exists.
  const elsewhere = join(root, 'elsewhere');
  mkdirSync(elsewhere);
  const other = restoreBackup({ home: join(root, 'other-home'), from: remote, to: elsewhere, env: {} });
  assert.deepEqual(snapshot(elsewhere), backedUp);
  assert.equal(other.backup.commit, report.backup.commit);
  assert.throws(() => restoreBackup({ home: join(root, 'other-home'), to: join(root, 'x'), env: {} }), /No backup remote/);
});

test('backup restore exits 2 when the restored brain has lint findings, and refuses a remote without a backup', (t) => {
  const { root, home, brain, remote, run } = setup(t);
  run('backup', 'init', '--remote', remote, '--home', home);
  const none = run('backup', 'restore', '--to', join(root, 'none'), '--home', home);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no cairn-backup branch/);
  assert.equal(existsSync(join(root, 'none')), false);
  writeFileSync(join(brain, 'Knowledge', 'broken.md'), '---\ntype: no-such-type\n---\n\n# Broken\n');
  assert.equal(run('backup', 'run', '--home', home, '--vault', brain).status, 0);
  const restored = run('backup', 'restore', '--to', join(root, 'restored'), '--home', home);
  assert.equal(restored.status, 2);
  assert.match(restored.stdout, /Brain lint: \d+ finding\(s\):\n {2}Knowledge\/broken\.md: MISSING_REQUIRED/);
  assert.ok(existsSync(join(root, 'restored', 'Knowledge', 'broken.md')), 'restored anyway: the findings are reported, not hidden');
});

test('backup init: a local remote with spaces or a file:// URL works; a token in the URL is refused before it is stored (CLI audit finding 37)', (t) => {
  const { root, home, brain, run } = setup(t);
  const spaced = join(root, 'My Drive', 'brain backup.git');
  mkdirSync(join(root, 'My Drive'), { recursive: true });
  git(root, ['init', '--quiet', '--bare', spaced]);
  const init = run('backup', 'init', '--remote', spaced, '--home', home);
  assert.equal(init.status, 0, init.stderr);
  const backedUp = run('backup', 'run', '--home', home, '--vault', brain);
  assert.equal(backedUp.status, 0, backedUp.stderr);
  assert.equal(JSON.parse(run('backup', 'status', '--home', home, '--vault', brain, '--json').stdout).state, 'up-to-date');
  if (process.platform !== 'win32') assert.equal(run('backup', 'init', '--remote', `file://${spaced}`, '--home', home).status, 0, 'file:// is a local remote');

  // Built at run time: no literal credential in the repository.
  const token = ['gh', 'p_', 'A1b2C3d4'.repeat(5)].join('');
  for (const remote of [`https://github.com/me/brain.git?token=${token}`, 'https://github.com/me/brain.git?access_token=abcdef', 'https://github.com/me/brain.git#x']) {
    const refused = run('backup', 'init', '--remote', remote, '--home', home);
    assert.equal(refused.status, 1, remote);
    assert.match(refused.stderr, /must not (contain embedded credentials|have a query string)/);
    assert.doesNotMatch(readFileSync(join(home, 'config.json'), 'utf8'), /token=|access_token|#x/, 'never stored');
  }
});
