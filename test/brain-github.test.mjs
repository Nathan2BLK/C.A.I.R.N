// Connecting a brain from its git repository (owner/name, a URL) instead of a folder: Setup step 3
// (config-vault with repo), Brains › Add (a clone you edit) and `cairn brain connect`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { brainContent, checkRepoAccess, cloneTarget, idFromRepo, looksLikeRepo, parseRepoInput } from '../core/brain/github-brain.mjs';
import { loadBrains } from '../core/brain/brains.mjs';
import { applyBrainAdd, brainAddPlan } from '../core/hub/brains.mjs';
import { readMaintenanceConfig } from '../core/hub/maintenance.mjs';
import { applyVaultRepo, vaultRepoPlan } from '../core/hub/vault.mjs';
import { looksLikeRepoText, vaultConnectRequest } from '../hub/ui/lib/model-brain.mjs';
import { previewModel, resultToast } from '../hub/ui/lib/model.mjs';

const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];

function world(t) {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-github-brain-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  const userHome = join(sandbox, 'user');
  mkdirSync(home, { recursive: true });
  mkdirSync(userHome, { recursive: true });
  writeFileSync(join(home, 'config.json'), `${JSON.stringify({ packs: ['core'] }, null, 2)}\n`);
  return { sandbox, home, userHome };
}

// A repository on disk; `seam` is git with the https address mapped to it, as a credential-free stand-in for GitHub.
function repository(sandbox, name, files) {
  const source = join(sandbox, 'remotes', name);
  mkdirSync(source, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(source, file, '..'), { recursive: true });
    writeFileSync(join(source, file), text);
  }
  execFileSync('git', ['init', '--quiet', '-b', 'main', source], { stdio: 'ignore' });
  execFileSync('git', ['-C', source, ...who, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', source, ...who, 'commit', '--quiet', '-m', 'one'], { stdio: 'ignore' });
  const url = `https://github.com/someone/${name}.git`;
  const local = pathToFileURL(source).href;
  const seam = (args, options = {}) => execFileSync('git', args.map((arg) => (arg === url ? local : arg)), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
  return { url, seam, source };
}

const NOTE = '---\ntype: concept\ntitle: Harbor\nsummary: A note kept in git.\nupdated: 2026-12-01\n---\n\n# Harbor\n';
const fail = async (promise) => { try { await promise; } catch (error) { return error; } return null; };

test('repository addresses: what a person copies is read, a folder path never is, credentials are refused', () => {
  const cases = {
    'nate/life-brain': ['https://github.com/nate/life-brain.git', 'life-brain', null],
    'github.com/Nate/Life_Brain': ['https://github.com/Nate/Life_Brain.git', 'life_brain', null],
    'https://github.com/nate/life-brain': ['https://github.com/nate/life-brain.git', 'life-brain', null],
    'https://github.com/nate/life-brain.git': ['https://github.com/nate/life-brain.git', 'life-brain', null],
    'https://github.com/nate/life-brain/tree/notes/2026': ['https://github.com/nate/life-brain.git', 'life-brain', 'notes/2026'],
    'https://github.com/nate/life-brain/blob/main/README.md': ['https://github.com/nate/life-brain.git', 'life-brain', null],
    'git@github.com:nate/life-brain.git': ['https://github.com/nate/life-brain.git', 'life-brain', null],
    'https://gitlab.com/team/sub/brain': ['https://gitlab.com/team/sub/brain', 'brain', null],
    '"nate/life-brain"': ['https://github.com/nate/life-brain.git', 'life-brain', null],
  };
  for (const [text, [url, id, ref]] of Object.entries(cases)) {
    assert.equal(looksLikeRepo(text), true, text);
    assert.equal(looksLikeRepoText(text), true, `the hub field switches for ${text}`);
    const parsed = parseRepoInput(text);
    assert.deepEqual([parsed.url, parsed.id, parsed.ref], [url, id, ref], text);
  }
  for (const path of ['C:\\Users\\nate\\Brain', '/home/nate/brain', '~/brain', './brain', 'brains\\life', 'D:/Vaults/Life']) {
    assert.equal(looksLikeRepo(path), false, path);
    assert.equal(looksLikeRepoText(path), false, path);
    assert.throws(() => parseRepoInput(path), /Refused/, path);
  }
  assert.throws(() => parseRepoInput(['https://nate', 'ghp_x@github.com/nate/b'].join(':')), /credentials/);
  assert.throws(() => parseRepoInput(['https://ghp', 'token@github.com/nate/b'].join('_')), /credentials/, 'a token alone as the user name too');
  assert.throws(() => parseRepoInput('http://github.com/nate/b'), /https/);
  assert.throws(() => parseRepoInput('file:///srv/brain'), /not read/);
  assert.throws(() => parseRepoInput('https://github.com/nate'), /owner\/name/);
  assert.equal(idFromRepo('My Brain!.git'), 'my-brain');
  assert.equal(vaultConnectRequest({ source: 'repo', repo: ['https://nate', 'x@github.com/a/b'].join(':') }).error.includes('token'), true, 'the hub says it before asking the server');
  assert.deepEqual(vaultConnectRequest({ source: 'repo', repo: 'a/b', ref: 'main', keepPulled: false }).params, { repo: 'a/b', ref: 'main', keepPulled: false });
});

test('main brain from git: access is checked first, then cloned outside the Cairn home, connected and kept pulled', async (t) => {
  const { sandbox, home, userHome } = world(t);
  const { url, seam } = repository(sandbox, 'life-brain', { '_brain/config.json': '{"vault_id":"life"}', 'Knowledge/Harbor.md': NOTE });
  const env = {};

  const plan = await vaultRepoPlan({ repo: 'someone/life-brain' }, { home, env, git: seam, userHome });
  assert.equal(plan.mode, 'clone');
  assert.equal(plan.repo.url, url);
  assert.equal(plan.path, join(userHome, 'Cairn', 'brains', 'life-brain'));
  assert.equal(plan.defaultBranch, 'main', 'git ls-remote said which branch');
  assert.equal(plan.keepPulled, true);
  assert.match(plan.command, /^cairn brain connect someone\/life-brain$/);
  assert.equal(existsSync(plan.path), false, 'a preview clones nothing');
  assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).vault, undefined, 'a preview writes nothing');
  assert.match(plan.notes.join('\n'), /never asks for, reads or stores a password or token/);

  const preview = previewModel('config-vault', { plan, command: plan.command });
  assert.match(preview.summary, /Clones someone\/life-brain \(main\)/);
  assert.equal(preview.changes.length, 3, 'the clone, the config line and the pull job');

  const { result } = await applyVaultRepo(plan, { home, env, git: seam });
  assert.equal(result.cloned, true);
  assert.equal(result.kind, 'cairn');
  assert.equal(result.branch, 'main');
  assert.ok(existsSync(join(plan.path, 'Knowledge', 'Harbor.md')));
  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  assert.equal(config.vault, plan.path);
  assert.deepEqual(config.packs, ['core'], 'every other key is kept');
  assert.equal(readMaintenanceConfig(home).jobs['brains-pull'].enabled, true, 'Pull connected brains is on');
  const upstream = execFileSync('git', ['-C', plan.path, 'rev-parse', '--abbrev-ref', '@{upstream}'], { encoding: 'utf8' }).trim();
  assert.equal(upstream, 'origin/main', 'a working copy with its upstream, so pull and push work as for any clone');
  assert.match(resultToast('config-vault', { result }).title, /cloned and connected/);
});

test('main brain from git: an existing clone of the same repository is reused, anything else in the way is refused', async (t) => {
  const { sandbox, home, userHome } = world(t);
  const target = join(userHome, 'Cairn', 'brains', 'life-brain');
  mkdirSync(target, { recursive: true });
  execFileSync('git', ['init', '--quiet', target], { stdio: 'ignore' });
  execFileSync('git', ['-C', target, 'remote', 'add', 'origin', 'https://github.com/someone/life-brain'], { stdio: 'ignore' });
  writeFileSync(join(target, 'Harbor.md'), NOTE);
  const repo = parseRepoInput('someone/life-brain');
  assert.equal((await cloneTarget(repo, { home: userHome })).reuse, true);
  const offline = (args, options = {}) => {
    if (args.includes('ls-remote') || args.includes('clone')) throw new Error('no network call for a clone already there');
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
  };
  const plan = await vaultRepoPlan({ repo: 'someone/life-brain' }, { home, env: {}, userHome, git: offline });
  assert.equal(plan.reuse, true);
  assert.equal(plan.writes.some((w) => w.includes('git clone')), false);
  const { result, notes } = await applyVaultRepo(plan, { home, env: {} });
  assert.equal(result.cloned, false);
  assert.equal(result.kind, 'markdown');
  assert.match(notes.join('\n'), /Not updated now|up to date/);

  const other = parseRepoInput('someone/other');
  mkdirSync(join(userHome, 'Cairn', 'brains', 'other', 'x'), { recursive: true });
  await assert.rejects(cloneTarget(other, { home: userHome }), /not a clone of someone\/other/);
  const inside = await fail(vaultRepoPlan({ repo: 'someone/life-brain', into: home }, { home, env: {}, userHome, git: () => '' }));
  assert.equal(inside.code, 'refused');
  assert.match(inside.message, /inside the Cairn home/);
  void sandbox;
});

test('main brain from git: a missing sign-in, a wrong branch and a repository without notes are said in words', async (t) => {
  const { sandbox, home, userHome } = world(t);
  const denied = (args) => {
    const error = new Error('git failed');
    error.stderr = "remote: Repository not found.\nfatal: Authentication failed for 'https://github.com/someone/private-brain.git/'";
    if (args.includes('ls-remote')) throw error;
    return '';
  };
  const auth = await fail(vaultRepoPlan({ repo: 'someone/private-brain' }, { home, env: {}, git: denied, userHome }));
  assert.equal(auth.status, 502);
  assert.equal(auth.code, 'repo_auth');
  assert.match(auth.message, /credential manager/);
  assert.match(auth.message, /never asks for or stores a password/);
  assert.doesNotMatch(auth.message, /ghp_|token=/);

  const { seam } = repository(sandbox, 'code-only', { 'main.txt': 'not notes' });
  const missingRef = await fail(checkRepoAccess({ url: 'https://github.com/someone/code-only.git', ref: 'nope', git: seam }));
  assert.equal(missingRef.code, 'ref-missing');

  const plan = await vaultRepoPlan({ repo: 'someone/code-only' }, { home, env: {}, git: seam, userHome });
  const notBrain = await fail(applyVaultRepo(plan, { home, env: {}, git: seam }));
  assert.equal(notBrain.code, 'not_a_vault');
  assert.equal(existsSync(plan.path), false, 'the clone is removed again');
  assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).vault, undefined, 'nothing is connected');
  assert.equal(brainContent(join(sandbox, 'remotes', 'code-only')), null, 'no Markdown, no _brain, no .obsidian');
});

test('Brains › Add from git: a clone you edit (own, write, pushed only on demand) or a read-only pinned copy', async (t) => {
  const { sandbox, home, userHome } = world(t);
  const vault = join(sandbox, 'vault');
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), '{"vault_id":"main"}');
  const { url, seam } = repository(sandbox, 'finance', { '_brain/config.json': '{"vault_id":"finance"}', 'Budget.md': NOTE });

  const plan = brainAddPlan({ source: 'git', url: 'someone/finance', access: 'write' }, { vault, home, userHome });
  assert.equal(plan.id, 'finance', 'the id defaults to the repository name');
  assert.equal(plan.mode, 'clone-edit');
  assert.equal(plan.path, join(userHome, 'Cairn', 'brains', 'finance'));
  assert.equal(plan.entry.kind, 'own');
  assert.equal(plan.entry.access, 'write');
  assert.equal(plan.entry.managed, undefined, 'not one of Cairn\'s read-only clones');
  assert.equal(plan.entry.repo, url);
  assert.match(plan.command, /--access write/);

  const { result } = await applyBrainAdd(plan, { vault, home, git: seam });
  assert.equal(result.editable, true);
  const brain = loadBrains(vault).brains.find((b) => b.id === 'finance');
  assert.equal(brain.access, 'write');
  assert.equal(brain.location, 'git');
  assert.ok(existsSync(join(brain.path, 'Budget.md')));

  assert.throws(() => brainAddPlan({ source: 'git', url: 'someone/finance', access: 'write' }, { vault, home, userHome }), /already/);
  assert.throws(() => brainAddPlan({ source: 'git', url: 'someone/x', access: 'write', into: home }, { vault, home, userHome }), /Cairn home/);
  const readOnly = brainAddPlan({ source: 'git', url: 'someone/team-wiki' }, { vault, home, userHome });
  assert.equal(readOnly.mode, 'clone');
  assert.equal(readOnly.entry.managed, true);
  assert.equal(readOnly.entry.access, 'read');
  assert.throws(() => brainAddPlan({ source: 'git', url: 'someone/team-wiki', into: userHome }, { vault, home, userHome }), /into applies/);
});

test('hub action config-vault with a repository: preview checks access, apply clones and the hub reads the brain at once', async (t) => {
  const { createHub } = await import('../core/hub/server.mjs');
  const { request } = await import('node:http');
  const { sandbox, home, userHome } = world(t);
  const { seam } = repository(sandbox, 'life-brain', { '_brain/config.json': '{"vault_id":"life","owner":"t","schema_version":2}', 'Knowledge/Harbor.md': NOTE });
  const ui = join(sandbox, 'ui');
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const roots = { copilot: join(sandbox, 'no-copilot'), kiro: join(sandbox, 'no-kiro'), vscode: join(sandbox, 'no-vscode') };
  const hub = createHub({ home, vault: null, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl'), brainRepos: { git: seam, userHome } });
  await hub.warm();
  const { port } = await hub.listen(0);
  const call = (method, path, body) => new Promise((resolvePromise, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', 'x-cairn-token': hub.token } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
  try {
    const both = await call('POST', '/api/actions/config-vault', { path: '/x', repo: 'a/b', preview: true });
    assert.equal(both.status, 400);
    const folderOnly = await call('POST', '/api/actions/config-vault', { path: join(sandbox, 'user'), ref: 'main', preview: true });
    assert.equal(folderOnly.status, 400, 'ref applies to a repository only');
    // The folder field may hold owner/name: the hub takes it as a repository.
    const preview = await call('POST', '/api/actions/config-vault', { path: 'someone/life-brain', preview: true });
    assert.equal(preview.status, 200, JSON.stringify(preview.json));
    assert.equal(preview.json.data.plan.mode, 'clone');
    assert.equal(preview.json.data.command, 'cairn brain connect someone/life-brain');
    const applied = await call('POST', '/api/actions/config-vault', { repo: 'someone/life-brain' });
    assert.equal(applied.status, 200, JSON.stringify(applied.json));
    assert.equal(applied.json.data.result.cloned, true);
    const context = await call('GET', '/api/brain/context');
    assert.equal(context.status, 200, 'no restart needed');
    assert.equal(context.json.data.notes, 1);
  } finally {
    await hub.close();
  }
});
