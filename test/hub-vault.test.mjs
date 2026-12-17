import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { createHub } from '../core/hub/server.mjs';
import { inspectVaultFolder, vaultPlan, writeVaultConfig } from '../core/hub/vault.mjs';

// <root>/.cairn is the Cairn home; the config already lists packs (as `cairn pack enable` writes it).
let root;
let home;
before(() => {
  root = mkdtempSync(join(tmpdir(), 'cairn-hub-vault-'));
  home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), `${JSON.stringify({ packs: ['core'], preferences: { theme: 'dark' } }, null, 2)}\n`);
});
after(() => rmSync(root, { recursive: true, force: true }));

function folder(name, files = {}) {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(path, file, '..'), { recursive: true });
    writeFileSync(join(path, file), text);
  }
  return path;
}

const refusal = (fn) => { try { fn(); } catch (error) { return { status: error.status, code: error.code, message: error.message }; } return null; };

test('config-vault validation: a Cairn vault, an Obsidian vault or an empty folder; everything else is refused in words', () => {
  const env = {};
  assert.equal(inspectVaultFolder(folder('cairn-vault', { '_brain/config.json': '{}' }), { home }).kind, 'cairn');
  assert.equal(inspectVaultFolder(folder('obsidian-vault', { '.obsidian/app.json': '{}' }), { home }).kind, 'obsidian');
  assert.equal(inspectVaultFolder(folder('empty'), { home }).kind, 'empty');
  assert.equal(inspectVaultFolder(`"${folder('quoted')}"`, { home }).kind, 'empty', 'quotes pasted from Explorer are accepted');

  const cases = [
    ['', 'invalid_arguments'],
    ['relative/brain', 'not_absolute'],
    [join(root, 'missing'), 'not_found'],
    [folder('docs', { 'readme.txt': 'x' }), 'not_a_vault'],
    [home, 'refused'],
    [join(home, 'inner'), null],
  ];
  mkdirSync(join(home, 'inner'), { recursive: true });
  cases[5][1] = 'refused';
  writeFileSync(join(root, 'a-file.md'), 'x');
  cases.push([join(root, 'a-file.md'), 'not_a_folder']);
  for (const [path, code] of cases) {
    const error = refusal(() => vaultPlan(path, { home, env }));
    assert.ok(error, `${path || '(empty)'} is refused`);
    assert.equal(error.status, 400, path);
    assert.equal(error.code, code, path);
    assert.doesNotMatch(error.message, /undefined|\[object/, 'the refusal is a sentence');
  }
  assert.equal(refusal(() => vaultPlan(42, { home, env })).code, 'invalid_arguments');
});

test('config-vault safe write: only vault changes, other keys and packs are kept, no temporary file is left', () => {
  const env = {};
  const target = folder('safe-write', { '_brain/config.json': '{}' });
  const plan = vaultPlan(target, { home, env });
  assert.equal(plan.before, null);
  assert.equal(plan.after, target);
  assert.equal(plan.configFile, join(home, 'config.json'));
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), { packs: ['core'], preferences: { theme: 'dark' } }, 'a plan writes nothing');

  const written = writeVaultConfig(plan.path, { home, env });
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), { packs: ['core'], preferences: { theme: 'dark' }, vault: target });
  assert.equal(written.before, null);
  assert.deepEqual(readdirSync(home).filter((name) => name.includes('.tmp-')), [], 'no temporary file left');
  assert.equal(vaultPlan(target, { home, env }).unchanged, true);
  assert.match(vaultPlan(target, { home, env: { CAIRN_BRAIN: 'X:/elsewhere' } }).notes.join('\n'), /CAIRN_BRAIN is set/, 'an env override is said, not hidden');

  writeFileSync(join(home, 'config.json'), '{ not json');
  const broken = refusal(() => vaultPlan(target, { home, env }));
  assert.equal(broken.code, 'config_unreadable');
  assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), '{ not json', 'an unreadable config is never overwritten');
  writeFileSync(join(home, 'config.json'), `${JSON.stringify({ packs: ['core'], preferences: { theme: 'dark' } }, null, 2)}\n`);
});

function call(port, method, path, body, token) {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

test('config-vault action: preview writes nothing, apply writes the config and the running hub reads the new brain', async () => {
  const ui = folder('ui', { 'index.html': '<!doctype html><html><head></head><body></body></html>' });
  const vault = folder('live-vault', {
    '_brain/config.json': JSON.stringify({ vault_id: 'live', owner: 'tester', schema_version: 2 }),
    'Knowledge/Harbor.md': '---\ntype: concept\ntitle: Harbor\nsummary: A note in the newly connected brain, found without a restart.\nupdated: 2026-12-01\n---\n\n# Harbor\n',
  });
  const roots = { copilot: join(root, 'no-copilot'), kiro: join(root, 'no-kiro'), vscode: join(root, 'no-vscode') };
  const hub = createHub({ home, vault: null, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl') });
  await hub.warm();
  const { port } = await hub.listen(0);
  try {
    const before = await call(port, 'GET', '/api/brain/context');
    assert.equal(before.status, 404);
    assert.equal(before.json.error.code, 'no_vault');
    const noBrains = await call(port, 'GET', '/api/brain/brains');
    assert.equal(noBrains.status, 200, 'no vault yet: the brains list is empty, not a 404 (no console error on first run)');
    assert.deepEqual(noBrains.json.data.brains, []);

    assert.equal((await call(port, 'POST', '/api/actions/config-vault', { path: vault, preview: true })).status, 403, 'the run token is required');
    const bad = await call(port, 'POST', '/api/actions/config-vault', { path: join(root, 'nope'), preview: true }, hub.token);
    assert.equal(bad.status, 400);
    assert.match(bad.json.error.message, /No folder at/);
    const extra = await call(port, 'POST', '/api/actions/config-vault', { path: vault, force: true }, hub.token);
    assert.equal(extra.status, 400, 'unknown arguments are refused');

    const preview = await call(port, 'POST', '/api/actions/config-vault', { path: vault, preview: true }, hub.token);
    assert.equal(preview.status, 200);
    assert.equal(preview.json.data.preview, true);
    assert.equal(preview.json.data.plan.kind, 'cairn');
    assert.equal(preview.json.data.plan.before, null);
    assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).vault, undefined, 'preview writes nothing');

    const applied = await call(port, 'POST', '/api/actions/config-vault', { path: vault }, hub.token);
    assert.equal(applied.status, 200);
    assert.equal(applied.json.data.result.live, true);
    assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).vault, vault);
    assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).packs, ['core'], 'packs kept');

    const context = await call(port, 'GET', '/api/brain/context');
    assert.equal(context.status, 200, 'no restart needed');
    assert.equal(context.json.data.notes, 1);
    const overview = await call(port, 'GET', '/api/overview');
    assert.equal(overview.json.data.brain.notes, 1);
    assert.equal(overview.json.data.health.installed, false, 'overview says whether Cairn is installed');
    assert.ok(Array.isArray(overview.json.data.health.issues) && !overview.json.data.health.issues.includes('vault'), 'the vault is no longer an issue');
  } finally {
    await hub.close();
  }
  assert.ok(existsSync(join(home, 'config.json')));
});

test('config-vault with a template: a first brain is made from it, given a history and connected; brain-remote ties its backup', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const { applyVaultCreate, vaultCreatePlan } = await import('../core/hub/vault.mjs');
  const { applyBrainRemote, brainRemotePlan } = await import('../core/hub/brain-remote.mjs');
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-first-brain-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const cairnHome = join(sandbox, '.cairn');
  const userHome = join(sandbox, 'user');
  mkdirSync(cairnHome, { recursive: true });
  mkdirSync(userHome, { recursive: true });
  writeFileSync(join(cairnHome, 'config.json'), `${JSON.stringify({ packs: ['core'] }, null, 2)}\n`);
  const env = {};
  const refused = async (fn) => { try { await fn(); } catch (error) { return { status: error.status, code: error.code, message: error.message }; } return null; };

  assert.equal((await refused(() => vaultCreatePlan({ template: 'nope' }, { home: cairnHome, env, userHome }))).code, 'invalid_arguments');
  assert.match((await refused(() => vaultCreatePlan({ template: 'life', name: 'My Brain' }, { home: cairnHome, env, userHome }))).message, /lowercase letters/);
  assert.equal((await refused(() => vaultCreatePlan({ template: 'life', name: '../x' }, { home: cairnHome, env, userHome }))).code, 'invalid_arguments');
  assert.equal((await refused(() => vaultCreatePlan({ template: 'life', into: 'relative' }, { home: cairnHome, env, userHome }))).code, 'not_absolute');
  assert.equal((await refused(() => vaultCreatePlan({ template: 'life', into: cairnHome }, { home: cairnHome, env, userHome }))).code, 'refused');
  mkdirSync(join(userHome, 'Cairn', 'brains', 'taken'), { recursive: true });
  writeFileSync(join(userHome, 'Cairn', 'brains', 'taken', 'note.md'), 'x');
  assert.equal((await refused(() => vaultCreatePlan({ template: 'life', name: 'taken' }, { home: cairnHome, env, userHome }))).code, 'target_taken');

  const plan = await vaultCreatePlan({ template: 'life', owner: 'Ada' }, { home: cairnHome, env, userHome });
  assert.equal(plan.mode, 'create');
  assert.equal(plan.path, join(userHome, 'Cairn', 'brains', 'my-brain'));
  assert.equal(existsSync(plan.path), false, 'a preview writes nothing');
  assert.match(plan.command, /^cairn init --template life --vault .* --owner Ada --git$/);
  const { result } = await applyVaultCreate(plan, { home: cairnHome, env });
  assert.equal(result.created, true);
  assert.equal(result.repository, true);
  assert.equal(existsSync(join(plan.path, '_brain', 'config.json')), true);
  assert.equal(existsSync(join(plan.path, '.git')), true);
  assert.equal(JSON.parse(readFileSync(join(cairnHome, 'config.json'), 'utf8')).vault, plan.path);
  assert.deepEqual(JSON.parse(readFileSync(join(cairnHome, 'config.json'), 'utf8')).packs, ['core'], 'the other keys are kept');
  assert.equal((await refused(() => vaultCreatePlan({ template: 'life' }, { home: cairnHome, env, userHome }))).code, 'target_taken', 'never over a brain that exists');

  // The backup: only an empty repository that a stranger cannot read is accepted; nothing is pushed here.
  const brain = { id: 'own', path: plan.path, access: 'write' };
  const lsRemote = (out) => async () => out;
  const priv = () => ({ visibility: 'private' });
  assert.equal((await refused(() => brainRemotePlan(brain, 'not a repo', { git: lsRemote(''), visibility: priv }))).status, 400);
  assert.equal((await refused(() => brainRemotePlan(brain, ['https://me:', 'pw', '@github.com/ada/b'].join(''), { git: lsRemote(''), visibility: priv }))).code, 'repo_credentials');
  assert.equal((await refused(() => brainRemotePlan(brain, 'ada/my-brain', { git: lsRemote(`${'a'.repeat(40)}\trefs/heads/main\n`), visibility: priv }))).code, 'repo_not_empty');
  assert.equal((await refused(() => brainRemotePlan(brain, 'ada/my-brain', { git: lsRemote(''), visibility: () => ({ visibility: 'public' }) }))).code, 'repo_public');
  assert.equal((await refused(() => brainRemotePlan({ ...brain, access: 'read' }, 'ada/my-brain', { git: lsRemote(''), visibility: priv }))).code, 'refused');
  const noIdentity = () => { throw new Error('no value'); };
  const tie = await brainRemotePlan(brain, 'ada/my-brain', { git: lsRemote(''), visibility: priv, localGit: noIdentity });
  assert.equal(tie.repo.url, 'https://github.com/ada/my-brain.git');
  assert.equal(tie.init, false);
  assert.equal(tie.identity, false);
  assert.ok(tie.notes.some((note) => /empty and private/.test(note)));
  assert.ok(tie.notes.some((note) => /git config --global user\.name/.test(note)), 'a missing git identity is said before the first backup');
  assert.ok(tie.notes.some((note) => /never asks for, reads or stores a password or token/.test(note)));
  const tied = applyBrainRemote(tie);
  assert.equal(tied.changed, true);
  assert.equal(execFileSync('git', ['-C', plan.path, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim(), 'https://github.com/ada/my-brain.git');
  assert.equal(tied.state.hasRemote, true);
  const again = await brainRemotePlan(brain, 'https://github.com/Ada/my-brain', { git: lsRemote(''), visibility: priv });
  assert.equal(again.unchanged, true);
  assert.equal((await refused(() => brainRemotePlan(brain, 'ada/other', { git: lsRemote(''), visibility: priv }))).code, 'remote_exists');

  // A plain folder (no git yet) is given a history first.
  const plain = join(sandbox, 'plain');
  mkdirSync(join(plain, '_brain'), { recursive: true });
  writeFileSync(join(plain, '_brain', 'config.json'), '{}');
  const first = await brainRemotePlan({ id: 'own', path: plain, access: 'write' }, 'ada/plain', { git: lsRemote(''), visibility: priv });
  assert.equal(first.init, true);
  assert.match(first.command, /^git init /);
  assert.equal(applyBrainRemote(first).initialised, true);
  assert.equal(existsSync(join(plain, '.git')), true);
});
