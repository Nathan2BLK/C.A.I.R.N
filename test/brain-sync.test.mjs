// Brain backup from Cairn: the git state of a brain (local only), a push checked for secrets, key
// files and privacy-red notes before anything is committed, a pull that never overwrites local
// changes, and the hub's brain-sync action with its preview. Every remote is a local bare repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  applyPull, applyPush, brainGitState, checkOutgoing, parseStatus, pullPlan, pushAllowed, pushPlan, redactUrl, syncSummary,
} from '../core/brain/sync.mjs';
import { createHub } from '../core/hub/server.mjs';
import { composeTemplate } from '../core/brain/templates/compose.mjs';
import { materializeTemplate } from '../core/brain/templates/materialize.mjs';
import { brainsModel, syncModel } from '../hub/ui/lib/model-brain.mjs';
import { previewModel, resultToast } from '../hub/ui/lib/model.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const TOKEN = `ghp_${'a1'.repeat(18)}`;

function setup(t) {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-brain-sync-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const remote = join(sandbox, 'remote.git');
  execFileSync('git', ['init', '--quiet', '--bare', remote]);
  const brain = join(sandbox, 'brain');
  execFileSync('git', ['clone', '--quiet', remote, brain], { stdio: 'ignore' });
  git(brain, 'config', 'user.email', 'tester@example.invalid');
  git(brain, 'config', 'user.name', 'Tester');
  git(brain, 'checkout', '--quiet', '-b', 'main');
  return { sandbox, remote, brain };
}

const note = (privacy) => `---\nid: x\ntype: concept\nprivacy: ${privacy}\n---\n# Note\n`;

test('parseStatus reads new, changed, deleted, renamed and conflicting files', () => {
  const raw = ['?? new.md', ' M changed.md', ' D gone.md', 'R  b.md', 'a.md', 'UU both.md', ''].join('\0');
  assert.deepEqual(parseStatus(raw), [
    { path: 'new.md', op: 'add' }, { path: 'changed.md', op: 'modify' }, { path: 'gone.md', op: 'delete' },
    { path: 'b.md', op: 'rename', from: 'a.md' }, { path: 'both.md', op: 'conflict' },
  ]);
});

test('redactUrl drops a login from an https remote and keeps an ssh one', () => {
  const withLogin = ['https://user', 'pw@example.invalid/brain.git'].join(':');
  assert.equal(redactUrl(withLogin), 'https://example.invalid/brain.git');
  assert.equal(redactUrl('git@example.invalid:me/brain.git'), 'git@example.invalid:me/brain.git');
});

test('state, first push, then clean, then a pull that brings a commit from another clone', (t) => {
  const { sandbox, remote, brain } = setup(t);
  assert.equal(brainGitState(join(sandbox, 'nope')).isRepo, false);
  writeFileSync(join(brain, 'a.md'), note('green'));
  let state = brainGitState(brain);
  assert.equal(state.isRepo, true);
  assert.equal(state.branch, 'main');
  assert.equal(state.upstream, null);
  assert.equal(state.changeCount, 1);
  assert.equal(syncSummary(state), 'changes');

  const plan = pushPlan({ id: 'own', own: true, path: brain }, { message: 'first notes' });
  assert.equal(plan.blocked, null);
  assert.equal(plan.setUpstream, true);
  assert.deepEqual(plan.files.map((f) => f.path), ['a.md']);
  const pushed = applyPush({ id: 'own', own: true, path: brain }, { message: 'first notes' });
  assert.equal(pushed.commits, 1);
  assert.equal(git(remote, 'log', '-1', '--format=%s', 'main'), 'first notes');
  state = brainGitState(brain);
  assert.equal(syncSummary(state), 'clean');
  assert.equal(state.upstreamCommit.subject, 'first notes');
  assert.match(pushPlan({ id: 'own', own: true, path: brain }).blocked, /nothing to push/);

  const other = join(sandbox, 'other');
  execFileSync('git', ['clone', '--quiet', '--branch', 'main', remote, other], { stdio: 'ignore' });
  git(other, 'config', 'user.email', 'tester@example.invalid');
  git(other, 'config', 'user.name', 'Tester');
  writeFileSync(join(other, 'b.md'), note('green'));
  git(other, 'add', '-A');
  git(other, 'commit', '--quiet', '-m', 'from the other computer');
  git(other, 'push', '--quiet');

  git(brain, 'fetch', '--quiet');
  state = brainGitState(brain);
  assert.equal(state.behind, 1);
  assert.ok(state.fetchedAt);
  assert.match(pushPlan({ id: 'own', own: true, path: brain }).blocked, /nothing to push; the remote has 1 commit this brain does not have: pull/);

  writeFileSync(join(brain, 'local.md'), note('green'));
  assert.match(pullPlan({ id: 'own', own: true, path: brain }).blocked, /not saved yet/);
  rmSync(join(brain, 'local.md'));
  assert.equal(applyPull({ id: 'own', own: true, path: brain }).pulled, 1);
  assert.equal(syncSummary(brainGitState(brain)), 'clean');
});

test('a push is refused, and nothing committed, when a file holds a secret, is a key file, or is a red note in clear', (t) => {
  const { remote, brain } = setup(t);
  writeFileSync(join(brain, 'ok.md'), note('green'));
  writeFileSync(join(brain, 'leak.md'), `# Setup\ntoken ${TOKEN}\n`);
  writeFileSync(join(brain, '.env'), 'NOTHING=1\n');
  writeFileSync(join(brain, 'health.md'), note('red'));
  const own = { id: 'own', own: true, path: brain };
  // Anyone could read this remote: the red note may not leave in clear.
  const visibility = () => ({ visibility: 'public' });
  const plan = pushPlan(own, { visibility });
  assert.ok(plan.blocked);
  assert.deepEqual(plan.problems.map((p) => `${p.file}:${p.rule}`).sort(), ['.env:risky-file', 'health.md:privacy-red', 'leak.md:secret']);
  assert.ok(!plan.problems.some((p) => p.message.includes(TOKEN)), 'the secret itself is never repeated');
  assert.throws(() => applyPush(own, { visibility }), /Refused/);
  assert.equal(brainGitState(brain).lastCommit, null, 'nothing was committed');
  assert.throws(() => git(remote, 'rev-parse', 'main'));

  // An encrypted brain may push red notes; secrets are still refused.
  rmSync(join(brain, '.env'));
  rmSync(join(brain, 'leak.md'));
  // A sops label cannot be checked and travels with the brain: it counts once the person says so, for this push.
  for (const label of ['sops', 'age', 'other']) {
    const asked = pushPlan({ ...own, encryption: label }, { visibility });
    assert.match(asked.blocked, /which Cairn cannot check/, label);
    assert.equal(asked.privateNotes.canTrustEncryption, true);
    assert.equal(pushPlan({ ...own, card: { encryption: label } }, { visibility }).blocked === null, false);
    assert.equal(pushPlan({ ...own, encryption: label }, { visibility, trustEncryption: true }).blocked, null);
  }
  assert.ok(pushPlan(own, { visibility, trustEncryption: true }).blocked, 'no label, nothing to confirm');
  // A git-crypt label is checked: the note must be covered by .gitattributes, and the filter set up on this computer.
  assert.match(pushPlan({ ...own, encryption: 'git-crypt' }, { visibility }).blocked, /privacy-red/);
  writeFileSync(join(brain, '.gitattributes'), '*.md filter=git-crypt diff=git-crypt\n');
  const line = pushPlan({ ...own, encryption: 'git-crypt' }, { visibility, trustEncryption: true });
  assert.match(line.blocked, /git-crypt does not encrypt it on this computer/);
  assert.equal(line.privateNotes.canTrustEncryption, false);
  git(brain, 'config', 'filter.git-crypt.clean', '"git-crypt" clean');
  assert.equal(pushPlan({ ...own, encryption: 'git-crypt' }, { visibility }).blocked, null);
  git(brain, 'config', '--unset', 'filter.git-crypt.clean');
  rmSync(join(brain, '.gitattributes'));
  assert.deepEqual(checkOutgoing(brain, ['health.md'], { encrypted: true }), []);
});

test('a secret in a commit not pushed yet is caught too, even once the file changed back on disk is fixed later', (t) => {
  const { brain } = setup(t);
  writeFileSync(join(brain, 'a.md'), note('green'));
  applyPush({ id: 'own', own: true, path: brain });
  writeFileSync(join(brain, 'b.md'), `key ${TOKEN}\n`);
  git(brain, 'add', '-A');
  git(brain, 'commit', '--quiet', '-m', 'oops');
  const plan = pushPlan({ id: 'own', own: true, path: brain });
  assert.equal(plan.files.length, 0);
  assert.equal(plan.commits.length, 1);
  assert.match(plan.blocked, /b\.md:1 looks like a GitHub token/);
});

test('pushAllowed: read-only clones, foreign brains and read-only team brains are never pushed', () => {
  assert.equal(pushAllowed({ id: 'own', own: true, path: '/x' }).ok, true);
  assert.equal(pushAllowed({ id: 'life', kind: 'own', access: 'read', path: '/x' }).ok, true);
  assert.equal(pushAllowed({ id: 't', kind: 'team', access: 'read', path: '/x' }).ok, false);
  assert.equal(pushAllowed({ id: 't', kind: 'team', access: 'write', path: '/x' }).ok, true);
  assert.equal(pushAllowed({ id: 'c', kind: 'team', managed: true, path: '/x' }).ok, false);
  assert.equal(pushAllowed({ id: 'f', kind: 'own', format: 'foreign', path: '/x' }).ok, false);
});

test('syncModel says what is not saved and which buttons apply', () => {
  const now = new Date('2026-12-14T12:00:00Z');
  const m = syncModel({
    isRepo: true, summary: 'changes', remote: 'https://example.invalid/brain.git', remoteName: 'origin', branch: 'main', upstream: 'origin/main',
    ahead: 1, behind: 0, changeCount: 2, changes: [{ path: 'a.md', op: 'add' }, { path: 'b.md', op: 'modify' }], unpushed: [{ id: 'abc', subject: 'x' }],
    upstreamCommit: { date: '2026-12-14T10:00:00Z', subject: 'last' }, fetchedAt: null, canPush: true, canPull: true,
  }, now);
  assert.equal(m.label, 'Changes not saved');
  assert.equal(m.text, '2 files not saved, 1 commit to push.');
  assert.equal(m.lastSaved.when, '2 h ago');
  assert.equal(m.checked, 'never');
  assert.equal(m.canPush, true);
  assert.equal(m.canPull, false, 'no pull while there is nothing to pull');
  assert.equal(syncModel(null), null);
  assert.equal(syncModel({ isRepo: false, summary: 'not-repo' }).label, 'Not versioned');
});

function call(port, method, path, body, token) {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({
      host: '127.0.0.1', port, method, path,
      headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

test('hub: the brains list carries each brain\'s backup state; brain-sync previews, refuses a secret, then pushes', async (t) => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-hub-brain-sync-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  mkdirSync(home, { recursive: true });
  const remote = join(sandbox, 'remote.git');
  execFileSync('git', ['init', '--quiet', '--bare', remote]);
  const vault = join(sandbox, 'main');
  materializeTemplate(composeTemplate('base'), vault, { owner: 'tester' });
  git(vault, 'init', '--quiet', '-b', 'main');
  git(vault, 'config', 'user.email', 'tester@example.invalid');
  git(vault, 'config', 'user.name', 'Tester');
  git(vault, 'remote', 'add', 'origin', remote);
  const ui = join(sandbox, 'ui');
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const roots = { copilot: join(sandbox, 'no-copilot'), kiro: join(sandbox, 'no-kiro'), vscode: join(sandbox, 'no-vscode') };
  const hub = createHub({ home, vault, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl') });
  await hub.warm();
  const { port } = await hub.listen(0);
  t.after(() => hub.close());
  const post = (name, body) => call(port, 'POST', `/api/actions/${name}`, body, hub.token);

  const list = await call(port, 'GET', '/api/brain/brains');
  const own = list.json.data.brains.find((b) => b.own);
  assert.equal(own.git.isRepo, true);
  assert.equal(own.git.summary, 'changes');
  assert.ok(own.git.changeCount > 0);
  assert.equal(own.git.canPush, true);
  const card = brainsModel(list.json).brains.find((b) => b.own);
  assert.equal(card.sync.label, 'Changes not saved');
  assert.equal(card.sync.canPush, true);

  writeFileSync(join(vault, 'leak.md'), `token ${TOKEN}\n`);
  const refused = await post('brain-sync', { id: 'own', op: 'push', preview: true });
  assert.equal(refused.status, 200);
  assert.match(refused.json.data.plan.blocked, /leak\.md:1 looks like a GitHub token/);
  const shown = previewModel('brain-sync', refused.json.data);
  assert.ok(shown.blocked);
  // The dialog lists each file that stops the push and says how to clear it, next to its buttons.
  assert.ok(shown.blockedList.some((line) => /leak\.md:1/.test(line)));
  assert.match(shown.blockedFix, /remove it from the note/);
  assert.match(shown.summary, /^Your main vault cannot be saved now/);
  assert.equal((await post('brain-sync', { id: 'own', op: 'push' })).status, 409);
  rmSync(join(vault, 'leak.md'));

  const preview = await post('brain-sync', { id: 'own', op: 'push', preview: true, reason: 'Start the brain' });
  assert.equal(preview.json.data.plan.blocked, null);
  const pm = previewModel('brain-sync', preview.json.data);
  assert.match(pm.summary, /in one commit \(“Start the brain”\)/);
  assert.ok(pm.changes.length > 0);

  const done = await post('brain-sync', { id: 'own', op: 'push', reason: 'Start the brain' });
  assert.equal(done.status, 200);
  assert.equal(git(remote, 'log', '-1', '--format=%s', 'main'), 'Start the brain');
  assert.match(resultToast('brain-sync', done.json.data).title, /Main vault saved to origin\/main/);

  const fetched = await post('brain-sync', { id: 'own', op: 'fetch' });
  assert.equal(fetched.status, 200);
  const after = await call(port, 'GET', '/api/brain/brains');
  assert.equal(after.json.data.brains.find((b) => b.own).git.summary, 'clean');

  assert.equal((await post('brain-sync', { id: 'own', op: 'delete', preview: true })).status, 400);
  assert.equal((await post('brain-sync', { id: 'ghost', op: 'push', preview: true })).status, 404);
});
