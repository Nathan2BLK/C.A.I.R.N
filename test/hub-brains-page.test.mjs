// The Brains screen and one brain's page: brain-settings (card into the brain, rules into the registry,
// previewed first), GET /api/brain/route (which brain answers a question), and their view models.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHub } from '../core/hub/server.mjs';
import { loadBrains } from '../core/brain/brains.mjs';
import { composeTemplate } from '../core/brain/templates/compose.mjs';
import { materializeTemplate } from '../core/brain/templates/materialize.mjs';
import { brainsModel, routeModel, settingsChanges, settingsForm, tileModel } from '../hub/ui/lib/model-brain.mjs';
import { previewModel, resultToast } from '../hub/ui/lib/model.mjs';
import { parseHash } from '../hub/ui/lib/router.mjs';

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
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-hub-brains-page-'));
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
  return { sandbox, vault, port, post: (name, body) => call(port, 'POST', `/api/actions/${name}`, body, hub.token) };
}

test('brain settings: a life brain gets its card and rules, previewed first; routing then opens it for its words', async (t) => {
  const { sandbox, vault, port, post } = await startHub(t);
  const added = await post('brain-add', { id: 'life', template: 'life', path: join(sandbox, 'life') });
  assert.equal(added.status, 200, JSON.stringify(added.json));

  const preview = await post('brain-settings', {
    id: 'life', preview: true, scope: 'My car, my health and the house.', vocabulary: 'car, voiture, insurance, assurance', policy: 'confirm',
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  const plan = preview.json.data.plan;
  assert.equal(plan.cardTarget, 'brain');
  assert.deepEqual(plan.diff.map((d) => d.field).sort(), ['policy', 'scope', 'vocabulary']);
  const pm = previewModel('brain-settings', preview.json.data);
  assert.match(pm.summary, /Changes 3 settings of life/);
  assert.ok(pm.changes[0].lines.some((l) => l.type === 'add' && /Opening policy: confirm/.test(l.text)));
  assert.equal(JSON.parse(readFileSync(join(sandbox, 'life', '_brain', 'card.json'), 'utf8')).scope === 'My car, my health and the house.', false, 'nothing written by a preview');

  const done = await post('brain-settings', { id: 'life', scope: 'My car, my health and the house.', vocabulary: 'car, voiture, insurance, assurance', policy: 'confirm' });
  assert.equal(done.status, 200);
  assert.match(resultToast('brain-settings', done.json.data).title, /life: settings saved/);
  const card = JSON.parse(readFileSync(join(sandbox, 'life', '_brain', 'card.json'), 'utf8'));
  assert.equal(card.scope, 'My car, my health and the house.');
  assert.deepEqual(card.vocabulary, ['car', 'voiture', 'insurance', 'assurance']);
  assert.ok(card.zones && card.zones.length, 'the template zones are kept');
  assert.equal(loadBrains(vault).brains.find((b) => b.id === 'life').policy, 'confirm');

  const route = await call(port, 'GET', `/api/brain/route?q=${encodeURIComponent('voiture assurance')}`);
  assert.equal(route.status, 200);
  const rm = routeModel(route.json);
  const life = rm.rows.find((r) => r.id === 'life');
  assert.equal(life.verdict, 'Asks you first', 'policy confirm: proposed, not opened');
  assert.ok(!rm.rows.some((r) => /\(s\)/.test(r.why)));

  const list = await call(port, 'GET', '/api/brain/brains');
  const b = brainsModel(list.json).brains.find((x) => x.id === 'life');
  assert.equal(b.card.scope, 'My car, my health and the house.');
  assert.equal(tileModel(b).opens, 'Proposed, opened on confirm');
  const form = settingsForm(b);
  assert.equal(form.values.vocabulary, 'car, voiture, insurance, assurance');
  assert.deepEqual(settingsChanges(form, { ...form.values, vocabulary: 'car, voiture, insurance, assurance' }), {});
  assert.deepEqual(settingsChanges(form, { ...form.values, topics: 'Car, Health', policy: 'auto' }), { topics: ['Car', 'Health'], policy: 'auto' });

  // Refusals: the main vault has no policy; an unknown value; a foreign-style write; nothing to change.
  assert.equal((await post('brain-settings', { id: 'own', policy: 'explicit', preview: true })).status, 400);
  assert.equal((await post('brain-settings', { id: 'life', policy: 'sometimes', preview: true })).status, 400);
  assert.equal((await post('brain-settings', { id: 'life', preview: true })).status, 400);
  assert.equal((await post('brain-settings', { id: 'ghost', scope: 'x', preview: true })).status, 404);
  const own = await post('brain-settings', { id: 'own', scope: 'Everything at work.', preview: true });
  assert.equal(own.status, 200);
  assert.equal(own.json.data.plan.cardTarget, 'brain');
});

test('router: #/brain is every brain, #/brain/<id>?tab= one brain\'s page', () => {
  const home = parseHash('#/brain');
  assert.equal(home.name, 'brain');
  assert.equal(home.params.id, null);
  const page = parseHash('#/brain/life?tab=backup');
  assert.equal(page.params.id, 'life');
  assert.equal(page.query.tab, 'backup');
});
