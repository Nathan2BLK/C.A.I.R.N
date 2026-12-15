// The brains folder: one folder that holds every brain (core/hub/brains-folder.mjs, the brains-folder action,
// `cairn brain brains folder`), connected at once and again at each hub start.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../core/config.mjs';
import { loadBrains } from '../core/brain/brains.mjs';
import { applyBrainsFolder, brainsFolderPlan, brainsFolderStatus, forgetBrainsFolder, skipRemovedBrain, syncBrainsFolder } from '../core/hub/brains-folder.mjs';
import { createHub } from '../core/hub/server.mjs';
import { brainsFolderModel } from '../hub/ui/lib/model-brain.mjs';
import { previewModel, resultToast } from '../hub/ui/lib/model.mjs';

const CLI = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const env = {};

function brain(bank, name) {
  const path = join(bank, name);
  mkdirSync(join(path, '_brain'), { recursive: true });
  writeFileSync(join(path, '_brain', 'config.json'), JSON.stringify({ vault_id: name, owner: 'tester', schema_version: 2 }));
  return path;
}

function setup(t, names = ['brain', 'cairn-dev', 'finance']) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-brains-folder-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  const bank = join(root, 'Brain_Bank');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(bank, 'just-files'), { recursive: true });
  for (const name of names) brain(bank, name);
  return { root, home, bank, vault: join(bank, 'brain') };
}
const states = (plan) => Object.fromEntries(plan.found.map(({ name, state }) => [name, state]));
const ids = (vault) => loadBrains(vault).brains.map(({ id }) => id).sort();

test('brains folder: the plan writes nothing, applying connects every brain read-only and saves the folder', async (t) => {
  const { home, bank, vault } = setup(t);
  const plan = brainsFolderPlan({ path: `"${bank}"` }, { vault, home, env });
  assert.deepEqual(states(plan), { brain: 'main', 'cairn-dev': 'new', finance: 'new' });
  assert.deepEqual(plan.others, ['just-files'], 'a folder that is no brain is named, never connected');
  assert.equal(existsSync(join(home, 'config.json')), false);
  assert.deepEqual(ids(vault), []);

  const result = await applyBrainsFolder(plan, { home, env });
  assert.deepEqual(result.added, ['cairn-dev', 'finance']);
  assert.deepEqual(result.failed, []);
  assert.ok(loadBrains(vault).brains.every(({ access, kind }) => access === 'read' && kind === 'own'));
  assert.equal(loadConfig({ home }).brainsFolder.path, bank, 'the strict config loader accepts the key');
  assert.equal(brainsFolderPlan({ path: bank }, { vault, home, env }).unchanged, true, 'a second run has nothing to do');
});

test('brains folder: without a main brain one is suggested and may be chosen', async (t) => {
  const { home, bank } = setup(t);
  const plan = brainsFolderPlan({ path: bank }, { vault: null, home, env });
  assert.equal(plan.main, 'brain');
  assert.deepEqual(plan.mainOptions, ['brain', 'cairn-dev', 'finance']);
  assert.throws(() => brainsFolderPlan({ path: bank, main: 'nope' }, { vault: null, home, env }), /main must be one of/);
  const chosen = brainsFolderPlan({ path: bank, main: 'finance' }, { vault: null, home, env });
  await applyBrainsFolder(chosen, { home, env });
  assert.equal(loadConfig({ home }).vault, join(bank, 'finance'));
  assert.deepEqual(ids(join(bank, 'finance')), ['brain', 'cairn-dev']);
});

test('brains folder: at start new brains are connected, removed ones stay off, moved ones are found again', async (t) => {
  const { root, home, bank, vault } = setup(t);
  assert.equal(await syncBrainsFolder({ vault, home, env }), null, 'nothing happens before a folder is saved');
  await applyBrainsFolder(brainsFolderPlan({ path: bank }, { vault, home, env }), { home, env });

  brain(bank, 'life');
  assert.deepEqual(brainsFolderStatus({ vault, home, env }).waiting, ['life']);
  assert.deepEqual((await syncBrainsFolder({ vault, home, env })).added, ['life']);

  const { removeBrain } = await import('../core/brain/brains.mjs');
  removeBrain('finance', vault);
  assert.equal(skipRemovedBrain(join(bank, 'finance'), { home, env }), true);
  assert.equal(skipRemovedBrain(join(root, 'elsewhere'), { home, env }), false);
  assert.equal(await syncBrainsFolder({ vault, home, env }), null);
  assert.deepEqual(ids(vault), ['cairn-dev', 'life']);
  assert.deepEqual(brainsFolderStatus({ vault, home, env }).skipped, ['finance']);
  await applyBrainsFolder(brainsFolderPlan({ path: bank }, { vault, home, env }), { home, env });
  assert.deepEqual(ids(vault), ['cairn-dev', 'finance', 'life'], 'asking again by hand brings it back');

  const moved = join(root, 'New_Bank');
  renameSync(bank, moved);
  const gone = brainsFolderStatus({ vault: join(moved, 'brain'), home, env });
  assert.equal(gone.reachable, false);
  const plan = brainsFolderPlan({ path: moved }, { vault: join(moved, 'brain'), home, env });
  assert.deepEqual(states(plan), { brain: 'main', 'cairn-dev': 'moved', finance: 'moved', life: 'moved' });
  await applyBrainsFolder(plan, { home, env });
  assert.deepEqual(ids(join(moved, 'brain')), ['cairn-dev', 'finance', 'life'], 'no duplicate');
  forgetBrainsFolder({ home, env });
  assert.equal(brainsFolderStatus({ vault: join(moved, 'brain'), home, env }), null);
});

test('brains folder: refusals in words, and odd folder names get a valid id', (t) => {
  const { home, bank, vault, root } = setup(t, ['brain', 'Équipe data', 'own']);
  const refused = (path) => { try { brainsFolderPlan({ path }, { vault, home, env }); } catch (error) { return error; } return null; };
  assert.equal(refused('').code, 'invalid_arguments');
  assert.equal(refused('relative').code, 'not_absolute');
  assert.equal(refused(join(root, 'missing')).code, 'not_found');
  assert.equal(refused(vault).code, 'is_a_brain');
  assert.equal(refused(join(bank, 'just-files')).code, 'no_brain');
  assert.equal(refused(home).code, 'refused');
  const plan = brainsFolderPlan({ path: bank }, { vault, home, env });
  assert.deepEqual(plan.found.map(({ id }) => id).sort(), ['Equipe-data', 'own', 'own-brain']);
});

function call(port, method, path, body, token) {
  return new Promise((done, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => done({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')).data }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

test('brains-folder action: preview, connect without a restart, stay off after brain-remove, pick up at the next start', async (t) => {
  const { root, home, bank, vault } = setup(t);
  const ui = join(root, 'ui');
  mkdirSync(ui);
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const roots = { copilot: join(root, 'no-copilot'), kiro: join(root, 'no-kiro'), vscode: join(root, 'no-vscode') };
  const start = async (main) => {
    const hub = createHub({ home, vault: main, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl') });
    await hub.warm();
    const { port } = await hub.listen(0);
    return { hub, get: (path) => call(port, 'GET', path), post: (name, body) => call(port, 'POST', `/api/actions/${name}`, body, hub.token) };
  };
  let run = await start(null);
  try {
    const preview = await run.post('brains-folder', { path: bank, preview: true });
    assert.equal(preview.status, 200);
    assert.equal(existsSync(join(home, 'config.json')), false, 'the preview writes nothing');
    const shown = previewModel('brains-folder', preview.data);
    assert.match(shown.summary, /brain becomes your main brain\. Connects 2 brains: cairn-dev, finance\./);
    assert.equal(shown.changes.length, 2);
    const applied = await run.post('brains-folder', { path: bank });
    assert.equal(resultToast('brains-folder', applied.data).title, '3 brains connected');
    const list = await run.get('/api/brain/brains');
    assert.deepEqual(list.data.brains.map(({ id }) => id).sort(), ['cairn-dev', 'finance', 'own']);
    assert.equal(brainsFolderModel({ data: list.data }).text, '3 brains found. All connected.');
    assert.equal((await run.post('brain-remove', { id: 'finance' })).status, 200);
  } finally { await run.hub.close(); }

  brain(bank, 'life');
  run = await start(vault);
  try {
    const list = await run.get('/api/brain/brains');
    assert.deepEqual(list.data.brains.map(({ id }) => id).sort(), ['cairn-dev', 'life', 'own']);
    assert.match(brainsFolderModel({ data: list.data }).text, /Left off the list, as you asked: finance/);
    brain(bank, 'team');
    const more = await run.post('brains-folder', { path: bank, keepRemoved: true });
    assert.deepEqual(more.data.result.added, ['team'], 'connecting what is new leaves the removed one off');
    assert.equal((await run.post('brains-folder', { path: bank, keepRemoved: 'yes' })).status, 400);
  } finally { await run.hub.close(); }
});

test('cairn brain brains folder: previews, writes with --apply, shows the saved folder', (t) => {
  const { root, home, bank, vault } = setup(t);
  const cli = (...args) => {
    const run = spawnSync(process.execPath, [CLI, 'brain', 'brains', ...args], { encoding: 'utf8', cwd: root, env: { ...process.env, CAIRN_HOME: home, CAIRN_BRAIN: vault, HOME: root, USERPROFILE: root } });
    return { code: run.status, out: run.stdout, err: run.stderr };
  };
  assert.match(cli('folder').out, /No brains folder yet/);
  const preview = cli('folder', bank);
  assert.equal(preview.code, 0, preview.err);
  assert.match(preview.out, /Nothing written/);
  assert.deepEqual(ids(vault), []);
  assert.equal(cli('folder', bank, '--apply').code, 0);
  assert.deepEqual(ids(vault), ['cairn-dev', 'finance']);
  assert.equal(cli('remove', 'finance').code, 0);
  assert.match(cli('folder').out, /finance\s+left off the list/);
  assert.equal(cli('folder', join(root, 'missing')).code, 1);
  assert.equal(readFileSync(join(home, 'config.json'), 'utf8').includes('"skip"'), true);
});
