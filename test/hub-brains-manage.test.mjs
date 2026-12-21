// Hub "Your brains": the list with cards (GET /api/brain/brains, /api/brain/templates), brain-add
// (register a folder, or create one from a brain template) and brain-remove, each previewed first.
import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../core/hub/server.mjs';
import { loadBrains } from '../core/brain/brains.mjs';
import { composeTemplate } from '../core/brain/templates/compose.mjs';
import { materializeTemplate } from '../core/brain/templates/materialize.mjs';
import { brainAddPreview, brainsModel, brainTemplatesModel } from '../hub/ui/lib/model-brain.mjs';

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

async function startHub(t) {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-hub-brains-manage-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  mkdirSync(home, { recursive: true });
  const vault = join(sandbox, 'main');
  materializeTemplate(composeTemplate('base'), vault, { owner: 'tester' });
  const ui = join(sandbox, 'ui');
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const roots = { copilot: join(sandbox, 'no-copilot'), kiro: join(sandbox, 'no-kiro'), vscode: join(sandbox, 'no-vscode') };
  const hub = createHub({ home, vault, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl') });
  await hub.warm();
  const { port } = await hub.listen(0);
  t.after(() => hub.close());
  return { sandbox, home, vault, hub, port, post: (name, body) => call(port, 'POST', `/api/actions/${name}`, body, hub.token) };
}

test('hub brains: templates are listed, a life brain is created from its template, shown with its zones, read, then removed', async (t) => {
  const { sandbox, vault, port, post } = await startHub(t);

  const templates = await call(port, 'GET', '/api/brain/templates');
  assert.equal(templates.status, 200);
  const life = templates.json.data.templates.find((tpl) => tpl.id === 'life');
  assert.ok(life && life.usable, 'the life template is offered');
  assert.ok(life.zones.some((zone) => zone.folder === 'Health' && zone.privacy === 'orange'), 'zones carry their default privacy');

  const before = await call(port, 'GET', '/api/brain/brains');
  assert.deepEqual(before.json.data.brains.map((b) => b.id), ['own']);
  assert.equal(before.json.data.brains[0].card.template.id, 'base', 'the main vault shows its own card');

  const target = join(sandbox, 'life-brain');
  const ask = { id: 'life', path: target, template: 'life', policy: 'confirm', git: true, repo: 'https://github.com/example/life-brain.git' };
  const preview = await post('brain-add', { ...ask, preview: true });
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.equal(preview.json.data.plan.mode, 'create');
  assert.equal(preview.json.data.plan.entry.location, 'git');
  assert.match(preview.json.data.command, /cairn init --template life/);
  assert.ok(preview.json.data.plan.next.some((cmd) => /push -u origin/.test(cmd)), 'the push stays a step for the person');
  assert.equal(existsSync(target), false, 'a preview writes nothing');
  assert.deepEqual(loadBrains(vault).brains, []);

  const added = await post('brain-add', ask);
  assert.equal(added.status, 200, JSON.stringify(added.json));
  assert.equal(added.json.data.result.created, true);
  assert.ok(existsSync(join(target, '_brain', 'card.json')), 'the brain was created from the template');
  const entry = loadBrains(vault).brains.find((b) => b.id === 'life');
  assert.equal(entry.kind, 'own');
  assert.equal(entry.policy, 'confirm');
  assert.equal(entry.card.template.id, 'life', 'the registry keeps a copy of its card');

  const listed = await call(port, 'GET', '/api/brain/brains');
  const shown = listed.json.data.brains.find((b) => b.id === 'life');
  assert.equal(shown.state, 'ok');
  assert.equal(shown.repo, 'https://github.com/example/life-brain.git');
  assert.ok(shown.card.zones.length >= 9);
  assert.ok(typeof shown.files === 'number' && shown.files > 0);
  assert.equal(typeof shown.card.zones.find((zone) => zone.folder === 'Health').files, 'number', 'each zone counts its files');

  // A brain of your own is read like your main vault: a restricted note is not filtered out by the cross-brain ceiling.
  writeFileSync(join(target, 'Health', 'Vaccines.md'), '---\ntype: reference\ntitle: Vaccines\nsummary: Vaccination record.\nclassification: restricted\nprivacy: orange\nupdated: 2099-12-31\n---\n\n# Vaccines\n');
  assert.equal((await post('brain-use', { id: 'life' })).status, 200);
  const context = await call(port, 'GET', '/api/brain/context');
  assert.equal(context.status, 200, JSON.stringify(context.json));
  assert.equal(context.json.data.activeBrain.id, 'life');
  assert.ok(context.json.data.recent.some((note) => note.title === 'Vaccines'), 'the owner reads their own restricted notes');

  const removePreview = await post('brain-remove', { id: 'life', preview: true });
  assert.equal(removePreview.status, 200);
  assert.equal(removePreview.json.data.plan.active, true);
  assert.equal(loadBrains(vault).brains.length, 1, 'a preview removes nothing');
  const removed = await post('brain-remove', { id: 'life' });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.data.result.activeReset, true);
  assert.deepEqual(loadBrains(vault).brains, []);
  assert.ok(existsSync(join(target, 'Health', 'Vaccines.md')), 'the folder and its notes stay');
  const after = await call(port, 'GET', '/api/brain/brains');
  assert.equal(after.json.data.active.id, null, 'the screen reads the main vault again');
});

test('hub brains: an existing brain folder is registered read-only by default with its card copied', async (t) => {
  const { sandbox, vault, post } = await startHub(t);
  const team = join(sandbox, 'team-docs');
  materializeTemplate(composeTemplate('work'), team, { owner: 'team' });
  const result = await post('brain-add', { id: 'team-docs', path: team, kind: 'team' });
  assert.equal(result.status, 200, JSON.stringify(result.json));
  const entry = loadBrains(vault).brains[0];
  assert.equal(entry.access, 'read');
  assert.equal(entry.kind, 'team');
  assert.ok(entry.card, 'its card is kept in the registry');
});

test('hub brains: refusals come back as plain 4xx before anything is written', async (t) => {
  const { sandbox, vault, post } = await startHub(t);
  const empty = join(sandbox, 'empty');
  mkdirSync(empty);
  const full = join(sandbox, 'full');
  mkdirSync(full);
  writeFileSync(join(full, 'notes.txt'), 'x');
  const cases = [
    [{ id: 'own', path: empty, template: 'life' }, 400, /own/],
    [{ id: '../x', path: empty, template: 'life' }, 400, /id is required/],
    [{ id: 'nested', path: join(vault, 'Inbox', 'sub'), template: 'life' }, 400, /main vault/],
    [{ id: 'rel', path: 'relative/dir', template: 'life' }, 400, /full path/],
    [{ id: 'full', path: full, template: 'life' }, 400, /not empty/],
    [{ id: 'empty', path: empty }, 400, /empty/],
    [{ id: 'notbrain', path: full }, 400, /does not look like a brain/],
    [{ id: 'tpl', path: empty, template: 'nope' }, 400, /Unknown brain template/],
    // Built in two parts so no address with credentials sits in the source (the security scan forbids one).
    [{ id: 'pw', path: empty, template: 'life', git: true, repo: ['https://user', 'secret@example.test/x.git'].join(':') }, 400, /password/],
    [{ id: 'gitreg', path: empty, git: true }, 400, /git applies only/],
  ];
  for (const [body, status, message] of cases) {
    const res = await post('brain-add', { ...body, preview: true });
    assert.equal(res.status, status, `${JSON.stringify(body)} -> ${JSON.stringify(res.json)}`);
    assert.match(res.json.error.message, message);
  }
  assert.equal((await post('brain-add', { id: 'x', path: empty, unknown: 1 })).status, 400);
  assert.equal((await post('brain-remove', { id: 'own', preview: true })).status, 400);
  assert.equal((await post('brain-remove', { id: 'ghost', preview: true })).status, 404);
  assert.equal(existsSync(join(vault, '_brain', 'brains.json')), false, 'nothing was registered');

  assert.equal((await post('brain-add', { id: 'life', path: empty, template: 'life' })).status, 200);
  const again = await post('brain-add', { id: 'life', path: join(sandbox, 'other'), template: 'life', preview: true });
  assert.equal(again.status, 409);
  const sameFolder = await post('brain-add', { id: 'life2', path: empty, preview: true });
  assert.equal(sameFolder.status, 409);
  assert.match(JSON.parse(readFileSync(join(vault, '_brain', 'brains.json'), 'utf8')).brains[0].path, /empty$/);
});

test('hub brains UI models: the sample list, templates and add preview read as the screen draws them', () => {
  const mock = (name) => JSON.parse(readFileSync(new URL(`../hub/ui/mock/${name}`, import.meta.url), 'utf8'));
  const m = brainsModel(mock('brain-brains.json'));
  assert.equal(m.brains[0].own, true, 'the main vault comes first');
  assert.equal(m.brains[0].canRemove, false);
  const life = m.brains.find((b) => b.id === 'life');
  assert.ok(life.canRead && life.canRemove);
  assert.ok(life.zones.some((z) => z.title === 'Health' && z.files === 8 && z.privacyTone === 'neutral' /* B1: privacy is never a status colour */));
  assert.ok(life.facts.some((f) => f.label === 'Repository'));
  const pod = m.brains.find((b) => b.id === 'data-pod');
  assert.equal(pod.canRead, false, 'a brain that is not on this computer cannot be read');
  assert.match(pod.problem.fix, /clone/);
  assert.equal(m.others, 5);
  const packBrain = m.brains.find((b) => b.id === 'pack-release-kit');
  assert.equal(packBrain.sync.label, 'Changes not saved', 'a pack brain inside a repository is versioned by it');
  assert.equal(packBrain.sync.versioned, true);
  assert.equal(packBrain.sync.repository.name, 'release-kit');
  assert.match(packBrain.sync.repository.text, /^Versioned by the repository release-kit, not a repository of its own\. This brain comes with the pack release-kit/);
  assert.equal(packBrain.sync.text, '1 file not saved, 1 commit to push.');
  assert.equal(packBrain.sync.canPush, false);
  const wiki = m.brains.find((b) => b.id === 'pod-wiki');
  assert.ok(wiki.badges.some((badge) => badge.text === 'Not Cairn-native'), 'a foreign brain is flagged');
  assert.ok(wiki.facts.some((f) => f.label === 'Pinned at' && /^3f9a2c71d04b \(main\)$/.test(f.value)));
  assert.ok(wiki.facts.some((f) => f.label === 'Format' && /limited support/.test(f.value)));
  assert.ok(!life.badges.some((badge) => badge.text === 'Not Cairn-native'));

  const templates = brainTemplatesModel(mock('brain-templates.json'));
  assert.deepEqual(templates.map((tpl) => tpl.id), ['base', 'life', 'product', 'work']);

  const add = mock('actions/brain-add.json');
  const p = brainAddPreview({ ...add.data.preview }, ['a note']);
  assert.match(p.summary, /new brain “finance”/);
  assert.equal(p.next.length, 3);
  assert.deepEqual(p.warnings, ['a note']);
  assert.ok(p.facts.some((f) => /git repository/.test(f.text)));
});
