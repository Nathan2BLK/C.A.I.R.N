// A brain folder that sits inside a git repository (a brain that comes with a pack lives in the pack's
// repository): its backup state is that repository's, limited to the folder, and Cairn never commits,
// pushes, pulls or starts a repository for it. Every repository here is synthetic: a temp folder, with a
// local bare repository as its remote.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { upsertBrain } from '../core/brain/brains.mjs';
import {
  applyPull, applyPush, brainGitState, brainGitStateAsync, fetchBrain, pullPlan, pushAllowed, pushPlan, syncSummary,
} from '../core/brain/sync.mjs';
import { doctorReport } from '../core/doctor.mjs';
import { brainRemotePlan } from '../core/hub/brain-remote.mjs';
import { brainsView } from '../core/hub/brains.mjs';
import { brainsModel, syncModel } from '../hub/ui/lib/model-brain.mjs';
import { healthChecks } from '../hub/ui/lib/model-setup.mjs';

const ID = ['-c', 'user.email=tester@example.invalid', '-c', 'user.name=Tester'];
const git = (cwd, ...args) => execFileSync('git', [...ID, '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const note = (title) => `---\ntype: concept\ntitle: ${title}\nsummary: ${title}.\nclassification: internal\nupdated: 2026-12-02\n---\n\n# ${title}\n`;
const save = (repo, message) => { git(repo, 'add', '-A'); git(repo, 'commit', '--quiet', '-m', message); };

// <sandbox>/widgets (the repository) holds brain/ (the brain folder) and docs/ (not part of it); its remote is a bare repository.
function setup(t) {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-brain-nested-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const remote = join(sandbox, 'remote.git');
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', remote]);
  const repo = join(sandbox, 'widgets');
  mkdirSync(join(repo, 'brain', '_brain'), { recursive: true });
  mkdirSync(join(repo, 'docs'), { recursive: true });
  writeFileSync(join(repo, 'brain', '_brain', 'config.json'), JSON.stringify({ vault_id: 'nested', owner: 'tester', schema_version: 2 }));
  writeFileSync(join(repo, 'brain', 'one.md'), note('One'));
  writeFileSync(join(repo, 'docs', 'readme.md'), '# Docs\n');
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo]);
  git(repo, 'remote', 'add', 'origin', remote);
  save(repo, 'first');
  git(repo, 'push', '--quiet', '-u', 'origin', 'main');
  return { sandbox, remote, repo, brain: join(repo, 'brain') };
}

const head = (repo) => git(repo, 'rev-parse', 'HEAD');

test('a brain folder inside a repository is read through it: name, branch, remote, upstream, last commit', (t) => {
  const { brain } = setup(t);
  const state = brainGitState(brain);
  assert.equal(state.isRepo, false, 'not a repository of its own: nothing is pushed for it');
  assert.equal(state.reason, 'inside another git repository');
  assert.equal(state.enclosing.name, 'widgets');
  assert.equal(state.enclosing.branch, 'main');
  assert.equal(state.enclosing.upstream, 'origin/main');
  assert.equal(state.enclosing.hasRemote, true);
  assert.equal(state.enclosing.lastCommit.subject, 'first');
  assert.equal(state.enclosing.upstreamCommit.subject, 'first');
  assert.equal(state.enclosing.changeCount, 0);
  assert.equal(syncSummary(state), 'clean', 'saved: the folder is on the repository\'s remote');
  assert.equal(syncSummary({ isRepo: false }), 'not-repo', 'a plain folder is still not versioned');
  assert.equal(existsSync(join(brain, '.git')), false);
});

test('changes, ahead and behind are limited to the brain folder', async (t) => {
  const { sandbox, remote, repo, brain } = setup(t);
  // A change outside the brain folder is not the brain's.
  writeFileSync(join(repo, 'docs', 'readme.md'), '# Docs changed\n');
  assert.equal(brainGitState(brain).enclosing.changeCount, 0);
  assert.equal(syncSummary(brainGitState(brain)), 'clean');
  // One inside is listed, named relative to the folder.
  writeFileSync(join(brain, 'two.md'), note('Two'));
  writeFileSync(join(brain, 'one.md'), note('One again'));
  let state = brainGitState(brain);
  assert.deepEqual(state.enclosing.changes.map((c) => `${c.op}:${c.path}`).sort(), ['add:two.md', 'modify:one.md']);
  assert.equal(syncSummary(state), 'changes');
  // A commit that touches only the rest of the repository is not the brain's to push; one that touches the folder is.
  git(repo, 'checkout', '--quiet', '--', 'brain');
  rmSync(join(brain, 'two.md'));
  save(repo, 'docs only');
  state = brainGitState(brain).enclosing;
  assert.equal(state.ahead, 0);
  assert.equal(state.repoAhead, 1, 'the whole repository has one commit to push');
  assert.equal(state.lastCommit.subject, 'first', 'the folder\'s own last commit');
  writeFileSync(join(brain, 'three.md'), note('Three'));
  save(repo, 'brain note');
  state = brainGitState(brain).enclosing;
  assert.equal(state.ahead, 1);
  assert.equal(state.repoAhead, 2);
  assert.deepEqual(state.unpushed.map((c) => c.subject), ['brain note']);
  assert.equal(syncSummary(brainGitState(brain)), 'ahead');
  assert.deepEqual(await brainGitStateAsync(brain), brainGitState(brain), 'the same answer without blocking');

  // Behind: another computer pushes a commit that touches the brain folder, one that does not touches nothing here.
  git(repo, 'push', '--quiet');
  const other = join(sandbox, 'other');
  execFileSync('git', ['clone', '--quiet', '--branch', 'main', remote, other], { stdio: 'ignore' });
  writeFileSync(join(other, 'docs', 'readme.md'), '# Docs elsewhere\n');
  save(other, 'elsewhere docs');
  git(other, 'push', '--quiet');
  git(repo, 'fetch', '--quiet');
  state = brainGitState(brain).enclosing;
  assert.equal(state.behind, 0);
  assert.equal(state.repoBehind, 1);
  writeFileSync(join(other, 'brain', 'four.md'), note('Four'));
  save(other, 'elsewhere brain');
  git(other, 'push', '--quiet');
  git(repo, 'fetch', '--quiet');
  state = brainGitState(brain).enclosing;
  assert.equal(state.behind, 1);
  assert.equal(state.repoBehind, 2);
  assert.equal(syncSummary(brainGitState(brain)), 'behind');
});

test('a repository without a remote, and a branch never pushed, say so', (t) => {
  const { sandbox } = setup(t);
  const lone = join(sandbox, 'lone');
  mkdirSync(join(lone, 'brain'), { recursive: true });
  writeFileSync(join(lone, 'brain', 'a.md'), note('A'));
  execFileSync('git', ['init', '--quiet', '-b', 'main', lone]);
  save(lone, 'x');
  assert.equal(syncSummary(brainGitState(join(lone, 'brain'))), 'no-remote');
  git(lone, 'remote', 'add', 'origin', join(sandbox, 'remote.git'));
  assert.equal(syncSummary(brainGitState(join(lone, 'brain'))), 'no-upstream');
});

test('nothing is committed, pushed, pulled, fetched or initialised for it; every refusal names the repository', (t) => {
  const { repo, brain } = setup(t);
  writeFileSync(join(brain, 'two.md'), note('Two'));
  const before = head(repo);
  const own = { id: 'own', own: true, path: brain };
  const plan = pushPlan(own);
  assert.match(plan.blocked, /part of the repository widgets/);
  assert.throws(() => applyPush(own), /Refused: this brain folder is part of the repository widgets/);
  assert.match(pullPlan(own).blocked, /part of the repository widgets/);
  assert.throws(() => applyPull(own), /Refused/);
  assert.throws(() => fetchBrain(own), /part of the repository widgets/);
  assert.equal(head(repo), before, 'no commit');
  assert.equal(git(repo, 'diff', '--cached', '--name-only'), '', 'nothing staged');
  assert.equal(existsSync(join(brain, '.git')), false, 'no repository started inside');
});

test('a pack brain stays refused whatever git says, and says why', (t) => {
  const { brain } = setup(t);
  const entry = { id: 'pack-widgets', kind: 'pack', pack: 'widgets', managed: true, access: 'read', path: brain };
  assert.equal(pushAllowed(entry).ok, false);
  assert.match(pushAllowed(entry).reason, /comes with the pack widgets: it is saved with that pack's own repository/);
  assert.match(pushPlan(entry).blocked, /comes with the pack widgets/);
});

test('the remote of a brain inside a repository is never set from the brain: no git init inside', async (t) => {
  const { brain } = setup(t);
  await assert.rejects(
    brainRemotePlan({ id: 'own', path: brain, access: 'write' }, 'someone/notes', { checkAccess: false }),
    (error) => error.status === 409 && /sits inside the repository widgets, which already versions it/.test(error.message) && /Its backup is that repository's remote/.test(error.message),
  );
  assert.equal(existsSync(join(brain, '.git')), false);
});

test('the brains list gives a pack brain inside a repository its repository state and no button to save', (t) => {
  const { sandbox, repo, brain } = setup(t);
  const vault = join(sandbox, 'vault');
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ vault_id: 'main', owner: 'tester', schema_version: 2 }));
  upsertBrain({ id: 'pack-widgets', kind: 'pack', pack: 'widgets', access: 'read', managed: true, path: brain, location: 'local' }, vault);
  const row = brainsView(vault, null).find((b) => b.id === 'pack-widgets');
  assert.equal(row.git.isRepo, false);
  assert.equal(row.git.summary, 'clean');
  assert.equal(row.git.canPush, false);
  assert.equal(row.git.canPull, false);
  assert.match(row.git.pushRefusal, /comes with the pack widgets/);
  const model = brainsModel({ data: { brains: [row] } }).brains[0].sync;
  assert.equal(model.label, 'Saved');
  assert.notEqual(model.label, 'Not versioned');
  assert.equal(model.versioned, true);
  assert.equal(model.repository.name, 'widgets');
  assert.match(model.repository.text, /^Versioned by the repository widgets, not a repository of its own\. This brain comes with the pack widgets/);
  assert.equal(model.branch, 'main');
  assert.equal(model.remote.length > 0, true);
  assert.equal(model.canPush, false);
  assert.equal(model.canPull, false);
  assert.equal(model.canCheck, false);
  assert.equal(model.text, 'Everything in this folder is on the repository’s remote.');
  // A change inside the folder is counted, one outside is not.
  writeFileSync(join(repo, 'docs', 'readme.md'), '# changed\n');
  writeFileSync(join(brain, 'two.md'), note('Two'));
  const changed = syncModel(brainsView(vault, null).find((b) => b.id === 'pack-widgets').git);
  assert.equal(changed.text, '1 file not saved.');
  assert.deepEqual(changed.changes.map((c) => c.path), ['two.md']);
  assert.equal(changed.canPush, false);
});

test('a folder of its own repository and a plain folder are read as before', (t) => {
  const { sandbox } = setup(t);
  const own = join(sandbox, 'own-repo');
  mkdirSync(own);
  writeFileSync(join(own, 'a.md'), note('A'));
  execFileSync('git', ['init', '--quiet', '-b', 'main', own]);
  save(own, 'x');
  const state = brainGitState(own);
  assert.equal(state.isRepo, true);
  assert.equal(state.enclosing, undefined);
  assert.equal(syncModel({ isRepo: false, summary: 'not-repo' }).versioned, false);
  assert.equal(syncModel({ isRepo: false, summary: 'not-repo' }).repository, null);
});

test('doctor and setup: the vault backup check names the repository and looks at the vault folder only', (t) => {
  const { sandbox, repo, brain } = setup(t);
  const home = join(sandbox, 'home');
  mkdirSync(home);
  let report = doctorReport({ home, vault: brain });
  assert.equal(report.backup.vaultGit.isRepo, true);
  assert.equal(report.backup.vaultGit.enclosing.name, 'widgets');
  assert.equal(report.backup.vaultGit.dirty, false);
  let check = healthChecks(report).find((c) => c.id === 'backup');
  assert.equal(check.status, 'ok');
  assert.match(check.detail, /versioned by the repository widgets, which has a remote/);
  assert.doesNotMatch(check.detail, /already a git repo/);
  // A change elsewhere in the repository is not this vault's.
  writeFileSync(join(repo, 'docs', 'readme.md'), '# changed\n');
  report = doctorReport({ home, vault: brain });
  assert.equal(report.backup.vaultGit.dirty, false);
  writeFileSync(join(brain, 'two.md'), note('Two'));
  report = doctorReport({ home, vault: brain });
  assert.equal(report.backup.vaultGit.dirty, true);
  check = healthChecks(report).find((c) => c.id === 'backup');
  assert.equal(check.status, 'info');
  assert.match(check.fix, /Commit and push that repository/);
  assert.match(check.command, /^git -C ".*widgets" push$/);
  // A vault that is a repository itself is reported as before.
  assert.equal(doctorReport({ home, vault: repo }).backup.vaultGit.enclosing, undefined);
});
