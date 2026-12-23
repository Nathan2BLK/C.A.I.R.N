// Shared brains: one journal per day and per person, and the background job that saves, merges and pushes.
// Real git repositories, one clone per person (test/support/collab.mjs).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { upsertBrain } from '../core/brain/brains.mjs';
import { collaborationOf, setCollaboration, shareBrain, sharedHere, sharedRefusal, shareHere } from '../core/brain/collaboration.mjs';
import { loadVaultConfig } from '../core/brain/config.mjs';
import { applyPull, applyPush } from '../core/brain/sync.mjs';
import { appendBrainNote, journalAuthor, setBrainNote } from '../core/brain/write.mjs';
import { applyBrainSettings, brainSettingsPlan } from '../core/hub/brains.mjs';
import { MAINTENANCE_JOBS, readMaintenanceConfig } from '../core/hub/maintenance.mjs';
import { shareBrains } from '../core/hub/maintenance-work.mjs';
import { settingsChanges, settingsForm } from '../hub/ui/lib/model-brain.mjs';
import { git, GOTCHA, push, read, settled, team, write } from './support/collab.mjs';

const CLI = join(import.meta.dirname, '..', 'cli', 'bin', 'cairn.mjs');
const journals = (brain) => readdirSync(join(brain.path, 'Journal')).filter((name) => name.startsWith('2026-12-23')).sort();
const homeOf = (brain) => `${brain.path}-home`;
// The job as it runs on this person's computer.
const share = (brain, options = {}) => shareBrain(brain, { home: homeOf(brain), ...options });
const put = (brain, file, text) => { mkdirSync(dirname(join(brain.path, file)), { recursive: true }); writeFileSync(join(brain.path, file), text); };
const sent = (remote, file) => git(remote, 'ls-tree', '-r', '--name-only', '-z', 'main').split('\0').includes(file);
const RED = '---\ntype: gotcha\nsummary: A private note with made up data that stays with its author.\nprivacy: red\nclassification: restricted\n---\n\n# Mine\n';
const isolated = { visibility: () => ({ visibility: 'private' }) };

function sharedTeam(t, names) {
  const all = team(t, names);
  setCollaboration(all.ana.path, 'shared');
  push(all.ana);
  for (const name of names ?? ['ana', 'bo']) if (name !== 'ana') applyPull(all[name]);
  for (const name of names ?? ['ana', 'bo']) shareHere(homeOf(all[name]), all[name].path, true);
  return all;
}

test('a brain that does not say anything stays as before: one journal per day, nothing by itself', (t) => {
  const { ana } = team(t);
  assert.equal(collaborationOf(ana.path), 'solo');
  assert.equal(journalAuthor(ana.path), null);
  write(ana, 'Solo note', 'A note in a brain that never heard of the shared mode.');
  assert.deepEqual(journals(ana), ['2026-12-23.md']);
  assert.doesNotMatch(read(ana, 'Journal/2026-12-23.md'), /^author:/m);
  const head = git(ana.path, 'rev-parse', 'HEAD');
  const result = shareBrains({ vault: ana.path, home: homeOf(ana), brains: [{ ...ana, own: true, state: { reachable: true } }] });
  assert.deepEqual(result.brains, []);
  assert.equal(git(ana.path, 'rev-parse', 'HEAD'), head);
  assert.equal(MAINTENANCE_JOBS['brains-share'].everyHours, 1);
});

test('a mode this Cairn does not know reads as solo, and says so', (t) => {
  const { ana } = team(t);
  const file = join(ana.path, '_brain', 'config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), collaboration: 'review' }));
  const config = loadVaultConfig(ana.path);
  assert.equal(config.collaboration, 'solo');
  assert.ok(config.findings.some((finding) => finding.code === 'collaboration-invalid'));
  assert.throws(() => setCollaboration(ana.path, 'review'), /must be one of solo, shared/);
});

test('setting it keeps every other key, once', (t) => {
  const { ana } = team(t);
  const before = JSON.parse(read(ana, '_brain/config.json'));
  assert.equal(setCollaboration(ana.path, 'shared'), true);
  assert.equal(setCollaboration(ana.path, 'shared'), false);
  assert.deepEqual(JSON.parse(read(ana, '_brain/config.json')), { ...before, collaboration: 'shared' });
  setCollaboration(ana.path, 'solo');
  assert.equal(collaborationOf(ana.path), 'solo');
});

test('shared: a journal per person and per day, sent and merged without anyone asking', (t) => {
  const { ana, bo } = sharedTeam(t);
  assert.equal(collaborationOf(bo.path), 'shared', 'the setting travels with the brain');
  write(ana, 'From Ana', 'A note by Ana written on the same day as the one by Bo.');
  write(bo, 'From Bo', 'A note by Bo written on the same day as the one by Ana.');
  assert.deepEqual(journals(ana), ['2026-12-23 Ana.md']);
  assert.equal(share(ana).status, 'shared');
  const second = share(bo);
  assert.equal(second.status, 'shared');
  assert.deepEqual(second.conflicts, []);
  assert.equal(share(ana).status, 'shared', 'Ana had nothing to save: she receives');
  assert.equal(share(ana).status, 'unchanged');
  settled(ana, bo);
  assert.deepEqual(journals(ana), ['2026-12-23 Ana.md', '2026-12-23 Bo.md']);
  assert.match(read(ana, 'Journal/2026-12-23 Bo.md'), /^author: Bo$/m);
  assert.match(git(ana.path, 'log', '--format=%an: %s'), /^Bo: Notes saved by Cairn \(shared brain\)$/m);
});

test('the name in the file is safe whatever git says, and empty names fall back', (t) => {
  const { ana } = sharedTeam(t);
  for (const name of ['Ana / Team: "A"', '../../out', 'Ana\u202Egnp.', '...', 'x'.repeat(200), 'Zoé Müller']) {
    git(ana.path, 'config', 'user.name', name);
    const author = journalAuthor(ana.path);
    assert.ok(author && author.length <= 60, name);
    assert.doesNotMatch(author, /[\\/:*?"<>|\p{Cc}\p{Cf}]|^\.|[. ]$/u, name);
  }
  assert.equal(journalAuthor(ana.path), 'Zoé Müller');
});

test('the same passage changed twice: both versions are kept and the person is told', (t) => {
  const { ana, bo } = sharedTeam(t);
  setBrainNote(ana.path, 'Shared gotcha', ['summary=The first gotcha of the team, as Ana now understands it.']);
  setBrainNote(bo.path, 'Shared gotcha', ['summary=The first gotcha of the team, as Bo now understands it.']);
  share(ana);
  const result = shareBrains({ vault: bo.path, home: homeOf(bo), brains: [{ ...bo, state: { reachable: true } }] });
  assert.equal(result.shared, 1);
  assert.match(result.attention, /Shared gotcha\.md/);
  settled(ana, bo);
  assert.match(read(ana, GOTCHA), /as Ana now[\s\S]*as Bo now|as Bo now[\s\S]*as Ana now/);
});

test('the checks of a push still stop it: a secret never leaves, and the person is told', (t) => {
  const { ana, remote } = sharedTeam(t);
  const before = git(remote, 'rev-parse', 'main');
  writeFileSync(join(ana.path, 'Knowledge', 'server.env'), `TOKEN=${'ghp_'}${'a1B2'.repeat(9)}\n`);
  const result = share(ana);
  assert.equal(result.status, 'needs-you');
  assert.match(result.reason, /Refused/);
  assert.equal(git(remote, 'rev-parse', 'main'), before);
});

test('private notes that stay here do not make the job fail, and never leave', (t) => {
  const { ana, remote } = sharedTeam(t);
  write(ana, 'Private one', 'A private note that must stay on the computer of Ana.', { privacy: 'red' });
  const local = { ...ana, privateNotes: 'local' };
  const first = share(local, isolated);
  assert.notEqual(first.status, 'needs-you', first.reason);
  assert.doesNotMatch(git(remote, 'ls-tree', '-r', '--name-only', 'main'), /Private one/);
  assert.ok(existsSync(join(ana.path, 'Knowledge', 'Private one.md')));
  assert.equal(share(local, isolated).status, 'unchanged');
});

test('offline, then back: the notes are saved here and leave at the next run', (t) => {
  const { ana, bo, remote } = sharedTeam(t);
  write(ana, 'Offline', 'A note written while the remote of the team cannot be reached.');
  renameSync(remote, `${remote}.away`);
  const away = share(ana);
  assert.notEqual(away.status, 'shared');
  assert.ok(existsSync(join(ana.path, 'Knowledge/Offline.md')));
  renameSync(`${remote}.away`, remote);
  assert.equal(share(ana).status, 'shared');
  share(bo);
  settled(ana, bo);
  assert.ok(existsSync(join(bo.path, 'Knowledge/Offline.md')));
});

test('no network yet is not a reason to disturb anyone; a refused sign-in is', (t) => {
  const { ana } = sharedTeam(t);
  write(ana, 'Waiting', 'A note that waits for the network to come back to leave.');
  const failing = (message) => share(ana, { push: () => { throw Object.assign(new Error(message), { code: 'push_failed' }); } });
  assert.equal(failing('Committed locally, but the push failed: ssh: Could not resolve hostname example.invalid. Sign in to the remote once').status, 'skipped');
  assert.equal(failing('Nothing was pushed: the requested URL returned error: 403. Sign in to the remote once').status, 'needs-you');
});

test('never pushed, no remote, read-only or a clone Cairn manages: left alone, with the reason', (t) => {
  const { ana, remote } = sharedTeam(t);
  assert.match(sharedRefusal({ ...ana, access: 'read' }), /read-only/);
  assert.equal(share({ ...ana, managed: true }).status, 'skipped');
  assert.equal(share({ ...ana, format: 'foreign' }).status, 'skipped');
  git(ana.path, 'checkout', '--quiet', '-b', 'never-pushed');
  write(ana, 'New branch', 'A note on a branch that nobody ever pushed before now.');
  assert.match(share(ana).reason, /never pushed/);
  assert.doesNotMatch(git(remote, 'branch'), /never-pushed/);
  git(ana.path, 'remote', 'remove', 'origin');
  assert.equal(share(ana).status, 'skipped');
});

test('the history of the others is never rewritten: a remote that was replaced is refused, not forced', (t) => {
  const { ana, sandbox, remote } = sharedTeam(t);
  write(ana, 'Mine', 'A note by Ana while someone replaces the whole history of the remote.');
  const other = join(sandbox, 'other');
  execFileSync('git', ['init', '--quiet', '-b', 'main', other]);
  git(other, 'config', 'user.name', 'Other');
  git(other, 'config', 'user.email', 'other@example.invalid');
  writeFileSync(join(other, 'README.md'), 'Another history\n');
  git(other, 'add', '-A');
  git(other, 'commit', '--quiet', '-m', 'another history');
  git(other, 'push', '--quiet', '--force', remote, 'main');
  const replaced = git(remote, 'rev-parse', 'main');
  assert.equal(share(ana).status, 'needs-you');
  assert.equal(git(remote, 'rev-parse', 'main'), replaced);
  assert.ok(existsSync(join(ana.path, 'Knowledge/Mine.md')));
});

test('three people, five rounds, every job run in turn: everyone ends with every note', (t) => {
  const all = sharedTeam(t, ['ana', 'bo', 'cleo']);
  const people = [all.ana, all.bo, all.cleo];
  const animals = ['otter', 'falcon', 'badger', 'heron', 'lynx'];
  for (const [round, word] of animals.entries()) {
    for (const [index, brain] of people.entries()) {
      write(brain, `${word} ${index}`, `Round ${round}: ${`${word} `.repeat(5)}as seen by person ${index}.`, { force: true });
      appendBrainNote(brain.path, 'Shared gotcha', { section: 'Fix', text: `- ${word} by ${index}` });
    }
    for (const brain of people) assert.equal(share(brain).status, 'shared');
  }
  settled(...people);
  assert.equal(journals(all.ana).length, 3);
  for (const word of animals) for (const index of [0, 1, 2]) {
    assert.ok(existsSync(join(all.ana.path, `Knowledge/${word} ${index}.md`)));
    assert.ok(read(all.ana, GOTCHA).includes(`- ${word} by ${index}`));
  }
});

test('the hub: Settings turns it on for the brain, and the job on for this computer only', (t) => {
  const { ana, bo } = team(t);
  const home = mkdtempSync(join(tmpdir(), 'cairn-shared-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  upsertBrain({ id: 'the-team', kind: 'team', access: 'write', path: bo.path, location: 'git' }, ana.path);
  assert.equal(readMaintenanceConfig(home).jobs['brains-share'].enabled, false, 'off until someone chooses it');
  write(bo, 'Waiting', 'A note that is not saved yet when the brain becomes shared.');
  const plan = brainSettingsPlan({ id: 'the-team', collaboration: 'shared' }, { vault: ana.path, home });
  assert.deepEqual(plan.diff, [{ field: 'collaboration', before: 'solo', after: 'shared' }, { field: 'sharesHere', before: false, after: true }]);
  assert.ok(plan.notes.some((note) => note.includes('Knowledge/Waiting.md')), 'the preview names what the first run sends');
  assert.ok(plan.writes.some((file) => file.includes('maintenance.json')));
  assert.equal(collaborationOf(bo.path), 'solo', 'a preview writes nothing');
  applyBrainSettings(plan, { vault: ana.path, home });
  assert.equal(collaborationOf(bo.path), 'shared');
  assert.equal(readMaintenanceConfig(home).jobs['brains-share'].enabled, true);
  assert.equal(sharedHere(home, bo.path), true);
  assert.equal(brainSettingsPlan({ id: 'the-team', collaboration: 'shared' }, { vault: ana.path, home }).unchanged, true);
  applyBrainSettings(brainSettingsPlan({ id: 'the-team', sharesHere: false }, { vault: ana.path, home }), { vault: ana.path, home });
  assert.equal(sharedHere(home, bo.path), false);
  assert.equal(collaborationOf(bo.path), 'shared', 'the others go on');
  assert.throws(() => brainSettingsPlan({ id: 'the-team', collaboration: 'review' }, { vault: ana.path }));
  upsertBrain({ id: 'the-team', kind: 'team', access: 'read', path: bo.path, location: 'git' }, ana.path);
  assert.throws(() => brainSettingsPlan({ id: 'the-team', collaboration: 'solo' }, { vault: ana.path }), /read-only/);
});

test('the Settings form sends the change alone, and only when it changed', () => {
  const b = { id: 'x', policy: 'auto', privacyCeiling: 'orange', encryption: 'none', access: 'write', kind: 'team', canShare: true, collaboration: 'solo', editable: { card: true, registry: true } };
  const form = settingsForm(b);
  assert.deepEqual(settingsChanges(form, form.values), {});
  assert.deepEqual(settingsChanges(form, { ...form.values, collaboration: 'shared', sharesHere: true }), { collaboration: 'shared', sharesHere: true });
  const received = settingsForm({ ...b, collaboration: 'shared', sharesHere: false });
  assert.deepEqual(settingsChanges(received, { ...received.values, sharesHere: true }), { sharesHere: true });
});

test('cairn brain sync --mode shared', (t) => {
  const { ana, sandbox } = team(t);
  const home = join(sandbox, 'home');
  mkdirSync(home);
  const run = (...args) => execFileSync(process.execPath, [CLI, 'brain', 'sync', ...args], { cwd: ana.path, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CAIRN_HOME: home, CAIRN_VAULT: ana.path } });
  assert.match(run('--mode', 'shared'), /now shared/);
  assert.equal(collaborationOf(ana.path), 'shared');
  assert.equal(readMaintenanceConfig(home).jobs['brains-share'].enabled, true);
  assert.equal(sharedHere(home, ana.path), true);
  assert.match(run('--mode', 'solo'), /now solo/);
  assert.equal(sharedHere(home, ana.path), false);
  assert.throws(() => run('--mode', 'review'), /must be solo or shared/);
  assert.throws(() => run('--mode', 'shared', '--push'), /use it alone/);
});

// Everyone who writes in the brain can change any file in it: none of them may widen what leaves this computer.

test('a brain becomes shared through a pull: it is not sent by itself, even with the job on for another one', (t) => {
  const { ana, bo, remote } = team(t);
  shareHere(homeOf(ana), join(dirname(ana.path), 'another-brain'), true);
  setCollaboration(bo.path, 'shared');
  push(bo);
  applyPull(ana);
  assert.equal(collaborationOf(ana.path), 'shared');
  put(ana, 'Knowledge/Draft.md', '# Draft\n\nNot ready.\n');
  const result = shareBrains({ vault: ana.path, home: homeOf(ana), brains: [{ ...ana, state: { reachable: true } }] });
  assert.equal(result.shared, 0);
  assert.equal(result.attention, null);
  assert.equal(sent(remote, 'Knowledge/Draft.md'), false);
  assert.equal(shareBrain(ana).status, 'skipped', 'no home, no choice');
  writeFileSync(join(homeOf(ana), 'hub', 'shared-brains.json'), '{ broken');
  assert.equal(share(ana).status, 'skipped', 'a list that cannot be read sends nothing');
});

test('someone removes a line of .gitignore: the files it kept here do not leave, now or later', (t) => {
  const { ana, bo, remote } = sharedTeam(t);
  put(ana, '.gitignore', `${read(ana, '.gitignore')}\nPerso/\n*.draft\n`);
  put(ana, 'Perso/bank.md', '# Bank\n\nNo label here.\n');
  assert.equal(share(ana).status, 'shared');
  assert.equal(sent(remote, 'Perso/bank.md'), false);
  share(bo);
  put(bo, '.gitignore', read(bo, '.gitignore').replace('\nPerso/\n*.draft\n', '\n'));
  share(bo);
  applyPull(ana);
  write(ana, 'Normal', 'A normal note of Ana, that leaves like every other one.');
  put(ana, 'Perso/later.md', '# Later\n\nWritten after the change.\n');
  put(ana, 'Knowledge/idea.draft', 'not yet\n');
  for (const round of [1, 2]) {
    const result = share(ana);
    assert.equal(result.status, 'needs-you', `round ${round}`);
    assert.deepEqual([...result.heldBack].sort(), ['Knowledge/idea.draft', 'Perso/bank.md', 'Perso/later.md']);
    assert.match(result.reason, /Perso\/bank\.md/);
  }
  assert.ok(sent(remote, 'Knowledge/Normal.md'), 'the rest is shared');
  for (const file of ['Perso/bank.md', 'Perso/later.md', 'Knowledge/idea.draft']) assert.equal(sent(remote, file), false, file);
  // The others' work still comes in while the files wait.
  write(bo, 'From Bo', 'A note by Bo while files of Ana wait for her decision.');
  share(bo);
  share(ana);
  assert.ok(existsSync(join(ana.path, 'Knowledge/From Bo.md')));
  // Off and on again: she accepts the new rules.
  shareHere(homeOf(ana), ana.path, true);
  assert.equal(share(ana).status, 'shared');
  assert.ok(sent(remote, 'Perso/bank.md'));
});

test('rules the person changes are the accepted ones, also when the push fails', (t) => {
  const { ana, remote } = sharedTeam(t);
  put(ana, '.gitignore', `${read(ana, '.gitignore')}\nPerso/\n`);
  put(ana, 'Perso/list.md', '# List\n');
  share(ana);
  put(ana, '.gitignore', read(ana, '.gitignore').replace('\nPerso/\n', '\n'));
  renameSync(remote, `${remote}.away`);
  share(ana);
  renameSync(`${remote}.away`, remote);
  assert.equal(share(ana).status, 'shared');
  assert.ok(sent(remote, 'Perso/list.md'));
});

test('a brain that says it is encrypted does not make a private note leave', (t) => {
  const { ana, bo, remote } = sharedTeam(t);
  put(bo, '_brain/card.json', JSON.stringify({ ...JSON.parse(read(bo, '_brain/card.json')), encryption: 'age', privateNotes: 'auto' }, null, 2));
  put(bo, '.gitattributes', '*.md filter=git-crypt diff=git-crypt\n');
  share(bo);
  share(ana);
  put(ana, 'Knowledge/Mine.md', RED);
  put(ana, 'Knowledge/Mine.sops.md', RED);
  for (const visibility of ['public', 'private']) {
    for (const encryption of ['age', 'git-crypt', 'sops']) {
      const result = share({ ...ana, encryption, card: { encryption, privateNotes: 'auto' } }, { visibility: () => ({ visibility }) });
      assert.notEqual(result.status, 'shared');
      assert.match(result.reason, /private notes changed/);
    }
  }
  write(bo, 'For Ana', 'A note by Bo that reaches Ana while her private notes stay.');
  share(bo);
  share(ana);
  assert.ok(existsSync(join(ana.path, 'Knowledge/For Ana.md')));
  assert.equal(sent(remote, 'Knowledge/Mine.md') || sent(remote, 'Knowledge/Mine.sops.md'), false);
  assert.match(git(ana.path, 'status', '--porcelain'), /Mine\.md/, 'still listed: a push she starts can send it');
});

test('a file ignored here is not replaced by one of the same name that comes in', (t) => {
  const { ana, bo } = sharedTeam(t);
  put(ana, '.gitignore', `${read(ana, '.gitignore')}\nPerso/\n`);
  share(ana);
  share(bo);
  put(ana, 'Perso/bank.md', 'the one of Ana\n');
  put(bo, 'Perso/bank.md', 'the one of Bo\n');
  git(bo.path, 'add', '-f', 'Perso/bank.md');
  git(bo.path, 'commit', '--quiet', '-m', 'forced');
  applyPush(bo);
  const refused = share(ana);
  assert.equal(refused.status, 'needs-you', 'fast-forward');
  assert.match(refused.reason, /Perso\/bank\.md/);
  assert.equal(read(ana, 'Perso/bank.md'), 'the one of Ana\n');
  write(ana, 'Another', 'A note by Ana, so that this time both sides have commits.');
  assert.equal(share(ana).status, 'needs-you', 'merge');
  assert.equal(read(ana, 'Perso/bank.md'), 'the one of Ana\n');
});
