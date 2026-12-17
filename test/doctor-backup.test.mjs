import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { doctorReport, redactRemoteUrl } from '../core/doctor.mjs';

// Built at runtime so the secret scan does not flag the fixture.
const LOGIN = ['user', 'pass'].join(':');
import { healthChecks } from '../hub/ui/lib/model-setup.mjs';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function tmpVault(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-vault-git-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function commit(vault, message) {
  git(vault, ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'add', '--all']);
  git(vault, ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', message, '--allow-empty']);
}

test('doctor: the brain-backup check reflects the vault\'s own git state, not only cairn backup.remote', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  // 1) Not a git repo at all: cairn's own backup.remote config is the only path, so the old message stands.
  const plain = tmpVault(t);
  writeFileSync(join(plain, 'note.md'), '# note\n');
  const plainReport = doctorReport({ home, vault: plain });
  assert.equal(plainReport.backup.vaultGit.isRepo, false);
  const plainCheck = healthChecks(plainReport).find((c) => c.id === 'backup');
  assert.equal(plainCheck.status, 'info');
  assert.equal(plainCheck.command, 'cairn backup init --remote <url>');

  // 2) A git repo with no remote: suggest adding a remote to that repo, not `cairn backup init`.
  const noRemote = tmpVault(t);
  writeFileSync(join(noRemote, 'note.md'), '# note\n');
  git(noRemote, ['init', '--quiet']);
  commit(noRemote, 'initial');
  const noRemoteReport = doctorReport({ home, vault: noRemote });
  assert.equal(noRemoteReport.backup.vaultGit.isRepo, true);
  assert.equal(noRemoteReport.backup.vaultGit.hasRemote, false);
  const noRemoteCheck = healthChecks(noRemoteReport).find((c) => c.id === 'backup');
  assert.equal(noRemoteCheck.status, 'info');
  assert.match(noRemoteCheck.detail, /no remote/);
  assert.match(noRemoteCheck.command, /remote add/);

  // 3) A git repo with a remote already: this is the real state Health should report as backed up.
  const withRemote = tmpVault(t);
  writeFileSync(join(withRemote, 'note.md'), '# note\n');
  git(withRemote, ['init', '--quiet']);
  commit(withRemote, 'initial');
  const bareRemote = mkdtempSync(join(tmpdir(), 'cairn-bare-'));
  t.after(() => rmSync(bareRemote, { recursive: true, force: true }));
  git(bareRemote, ['init', '--quiet', '--bare']);
  git(withRemote, ['remote', 'add', 'origin', bareRemote]);
  const withRemoteReport = doctorReport({ home, vault: withRemote });
  assert.equal(withRemoteReport.backup.vaultGit.isRepo, true);
  assert.equal(withRemoteReport.backup.vaultGit.hasRemote, true);
  assert.equal(withRemoteReport.backup.vaultGit.remote, bareRemote);
  const withRemoteCheck = healthChecks(withRemoteReport).find((c) => c.id === 'backup');
  assert.equal(withRemoteCheck.status, 'ok');
  assert.match(withRemoteCheck.detail, /already a git repo with a remote/);
  assert.equal(withRemoteCheck.fix, undefined, 'no fix prompt once it is already backed up and pushed');

  // 4) cairn's own backup.remote config still wins when set, regardless of the vault's own git state.
  writeFileSync(join(home, 'config.json'), JSON.stringify({ backup: { remote: 'https://example.invalid/brain.git' } }));
  const configuredReport = doctorReport({ home, vault: plain });
  assert.equal(configuredReport.backup.configured, true);
  assert.equal(healthChecks(configuredReport).find((c) => c.id === 'backup').status, 'ok');
});

test('redactRemoteUrl: strips userinfo (user:pass@ or user@) from URL remotes, leaves scp-like ssh alone', () => {
  assert.equal(redactRemoteUrl(`https://${LOGIN}@host/x`), 'https://host/x');
  assert.equal(redactRemoteUrl('https://token@github.com/owner/repo.git'), 'https://github.com/owner/repo.git');
  assert.equal(redactRemoteUrl(`ssh://${LOGIN}@host/x.git`), 'ssh://host/x.git');
  assert.equal(redactRemoteUrl('https://host/x'), 'https://host/x', 'nothing to strip, left unchanged');
  assert.equal(redactRemoteUrl('git@github.com:owner/repo.git'), 'git@github.com:owner/repo.git', 'scp-like ssh form is not a credential');
  assert.equal(redactRemoteUrl(null), null);
});

test('doctor: a remote URL with embedded credentials is never shown, in the report or in the hub check', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const vault = tmpVault(t);
  writeFileSync(join(vault, 'note.md'), '# note\n');
  git(vault, ['init', '--quiet']);
  commit(vault, 'initial');
  git(vault, ['remote', 'add', 'origin', `https://${LOGIN}@example.invalid/brain.git`]);

  const report = doctorReport({ home, vault });
  assert.equal(report.backup.vaultGit.remote, 'https://example.invalid/brain.git');
  assert.doesNotMatch(report.backup.vaultGit.remote, /user|pass/);
  assert.doesNotMatch(JSON.stringify(report), /user:pass/, '--json never carries the credential either');

  const check = healthChecks(report).find((c) => c.id === 'backup');
  assert.equal(check.status, 'ok');
  assert.doesNotMatch(check.detail, /user:pass/);
  assert.match(check.detail, /example\.invalid\/brain\.git/);
});

test('doctor: vaultGitStatus reports unpushed (ahead) commits, remote-ahead (behind) commits and a dirty tree', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  // --- ahead: a local commit not yet pushed, clean tree otherwise.
  const bareA = mkdtempSync(join(tmpdir(), 'cairn-bare-'));
  t.after(() => rmSync(bareA, { recursive: true, force: true }));
  git(bareA, ['init', '--quiet', '--bare']);
  const aheadVault = tmpVault(t);
  writeFileSync(join(aheadVault, 'note.md'), '# note\n');
  git(aheadVault, ['init', '--quiet']);
  git(aheadVault, ['checkout', '--quiet', '-b', 'main']);
  commit(aheadVault, 'initial');
  git(aheadVault, ['remote', 'add', 'origin', bareA]);
  git(aheadVault, ['push', '--quiet', '-u', 'origin', 'main']);
  writeFileSync(join(aheadVault, 'note.md'), '# note\nmore\n');
  commit(aheadVault, 'local change');
  const aheadReport = doctorReport({ home, vault: aheadVault });
  assert.equal(aheadReport.backup.vaultGit.ahead, 1);
  assert.equal(aheadReport.backup.vaultGit.behind, 0);
  assert.equal(aheadReport.backup.vaultGit.dirty, false);
  const aheadCheck = healthChecks(aheadReport).find((c) => c.id === 'backup');
  assert.equal(aheadCheck.status, 'info');
  assert.match(aheadCheck.detail, /1 commit not pushed to origin/);
  assert.match(aheadCheck.command, /cairn brain sync --push/);

  // --- behind: a second clone pushes a commit the vault has not fetched/merged yet.
  const bareB = mkdtempSync(join(tmpdir(), 'cairn-bare-'));
  t.after(() => rmSync(bareB, { recursive: true, force: true }));
  git(bareB, ['init', '--quiet', '--bare']);
  const behindVault = tmpVault(t);
  writeFileSync(join(behindVault, 'note.md'), '# note\n');
  git(behindVault, ['init', '--quiet']);
  git(behindVault, ['checkout', '--quiet', '-b', 'main']);
  commit(behindVault, 'initial');
  git(behindVault, ['remote', 'add', 'origin', bareB]);
  git(behindVault, ['push', '--quiet', '-u', 'origin', 'main']);
  const clone = mkdtempSync(join(tmpdir(), 'cairn-clone-'));
  t.after(() => rmSync(clone, { recursive: true, force: true }));
  git(tmpdir(), ['clone', '--quiet', '--branch', 'main', bareB, clone]);
  writeFileSync(join(clone, 'other.md'), '# other\n');
  commit(clone, 'remote-side change');
  git(clone, ['push', '--quiet', 'origin', 'main']);
  git(behindVault, ['fetch', '--quiet', 'origin']); // a prior fetch is what makes the local refs current; vaultGitStatus itself never fetches
  const behindReport = doctorReport({ home, vault: behindVault });
  assert.equal(behindReport.backup.vaultGit.behind, 1);
  assert.equal(behindReport.backup.vaultGit.ahead, 0);
  assert.equal(behindReport.backup.vaultGit.dirty, false);
  const behindCheck = healthChecks(behindReport).find((c) => c.id === 'backup');
  assert.equal(behindCheck.status, 'info');
  assert.match(behindCheck.detail, /1 commit behind origin/);

  // --- dirty: an uncommitted change in the working tree, reported independently of ahead/behind.
  writeFileSync(join(behindVault, 'note.md'), '# note\nuncommitted\n');
  const dirtyReport = doctorReport({ home, vault: behindVault });
  assert.equal(dirtyReport.backup.vaultGit.dirty, true);
  assert.equal(dirtyReport.backup.vaultGit.behind, 1, 'dirty does not hide the existing behind count');
  const dirtyCheck = healthChecks(dirtyReport).find((c) => c.id === 'backup');
  assert.equal(dirtyCheck.status, 'info');
  assert.match(dirtyCheck.detail, /uncommitted changes/);
  assert.match(dirtyCheck.detail, /1 commit behind origin/, 'both problems are named together');
});

test('doctor: a vault git repo that Cairn\'s git safety refuses is reported as refused, with the fix, never as "not a repo"', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const vault = tmpVault(t);
  writeFileSync(join(vault, 'note.md'), '# note\n');
  git(vault, ['init', '--quiet']);
  commit(vault, 'initial');
  const marker = join(vault, '..', `cairn-fsmonitor-ran-${process.pid}`);
  t.after(() => rmSync(marker, { force: true }));
  git(vault, ['config', '--local', 'core.fsmonitor', `touch ${marker}`]);

  const report = doctorReport({ home, vault });
  const status = report.backup.vaultGit;
  assert.equal(status.isRepo, true, 'it is a repository');
  assert.deepEqual(status.refused.keys, ['core.fsmonitor']);
  assert.equal(status.refused.code, 'unsafe-git-config');
  assert.deepEqual(status.refused.commands, [`git -C "${vault}" config --local --unset core.fsmonitor`]);
  assert.equal(existsSync(marker), false, 'the program named in the setting never ran');

  const finding = report.findings.find(({ rule }) => rule === 'vault-git-refused');
  assert.equal(finding.severity, 'warn');
  assert.equal(finding.check, 'backup');
  assert.match(finding.message, /git repository, but Cairn does not run git in it/);
  assert.match(finding.message, /core\.fsmonitor/);
  assert.ok(finding.fix.includes(`git -C "${vault}" config --local --unset core.fsmonitor`), finding.fix);

  const check = healthChecks(report).find((c) => c.id === 'backup');
  assert.equal(check.status, 'warn', 'Health says so instead of "no remote" or "no history"');
  assert.match(check.detail, /Cairn does not run git in it/);
  assert.equal(check.command, status.refused.commands[0]);

  // Following the fix makes the repository readable again; the refusal and its finding are gone.
  git(vault, ['config', '--local', '--unset', 'core.fsmonitor']);
  const fixed = doctorReport({ home, vault });
  assert.equal(fixed.backup.vaultGit.isRepo, true);
  assert.equal(fixed.backup.vaultGit.refused, undefined);
  assert.equal(fixed.backup.vaultGit.hasRemote, false);
  assert.equal(fixed.findings.some(({ rule }) => rule === 'vault-git-refused'), false);

  // A folder that is not a repository is still just "not a repo": no refusal, no finding.
  const plain = tmpVault(t);
  const plainReport = doctorReport({ home, vault: plain });
  assert.deepEqual(plainReport.backup.vaultGit, { isRepo: false });
  assert.equal(plainReport.findings.some(({ rule }) => rule === 'vault-git-refused'), false);
});

test('doctor: a vault with core.fsmonitor = true (Git for Windows, feature.manyFiles) is a normal repository', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const vault = tmpVault(t);
  writeFileSync(join(vault, 'note.md'), '# note\n');
  git(vault, ['init', '--quiet']);
  commit(vault, 'initial');
  const bare = mkdtempSync(join(tmpdir(), 'cairn-bare-'));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  git(bare, ['init', '--quiet', '--bare']);
  git(vault, ['remote', 'add', 'origin', bare]);
  git(vault, ['config', '--local', 'core.fsmonitor', 'true']);

  const report = doctorReport({ home, vault });
  assert.equal(report.backup.vaultGit.isRepo, true);
  assert.equal(report.backup.vaultGit.refused, undefined);
  assert.equal(report.backup.vaultGit.hasRemote, true, 'the remote is read, as for any repository');
  assert.equal(report.findings.some(({ rule }) => rule === 'vault-git-refused'), false);
  assert.equal(healthChecks(report).find((c) => c.id === 'backup').status, 'ok');
});
