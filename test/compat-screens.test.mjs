// The two screens on top of `cairn compat` and `cairn brain adaptation`: the app's update window (desktop/ui) and a
// brain's "How it is read" tab in the hub.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadBrains, upsertBrain } from '../core/brain/brains.mjs';
import { createHub } from '../core/hub/server.mjs';
import { previewModel, resultToast } from '../hub/ui/lib/model.mjs';
import { adaptationChanges, adaptationModel } from '../hub/ui/lib/model-brain.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const vaultFixture = join(root, 'test', 'fixtures', 'eval-vault-multilingual');

function call(port, method, path, body, token) {
  return new Promise((done, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => done({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

async function world(t, features = 'brain-adaptation') {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-reading-'));
  const home = join(dir, '.cairn');
  const vault = join(dir, 'own');
  const wiki = join(dir, 'wiki');
  mkdirSync(home);
  mkdirSync(wiki);
  cpSync(vaultFixture, vault, { recursive: true });
  for (let n = 1; n <= 10; n += 1) writeFileSync(join(wiki, `n${n}.md`), `---\ntitre: Note ${n}\nkind: guide\nstatut: actif\nvisibility: team\n---\n\nTexte ${n}.\n`);
  const before = { CAIRN_HOME: process.env.CAIRN_HOME, CAIRN_FEATURES: process.env.CAIRN_FEATURES };
  process.env.CAIRN_HOME = home;
  process.env.CAIRN_FEATURES = features;
  upsertBrain({ id: 'wiki', kind: 'team', access: 'read', path: wiki, format: 'foreign' }, vault);
  const none = join(dir, 'none');
  const hub = createHub({ home, vault, roots: { copilot: none, kiro: none, vscode: none }, ledgerPath: join(home, 'ledger.jsonl') });
  const { port } = await hub.listen(0);
  t.after(async () => {
    await hub.close();
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    wiki, entry: () => loadBrains(vault).brains.find(({ id }) => id === 'wiki'),
    get: (path) => call(port, 'GET', path), post: (body) => call(port, 'POST', '/api/actions/brain-adaptation', body, hub.token),
  };
}

test('How it is read: the hub measures the brain, previews another field, keeps it, and gives the choice back', async (t) => {
  const { wiki, entry, get, post } = await world(t);
  const read = async () => adaptationModel((await get('/api/brain/adaptation?brain=wiki')).json);
  const first = await read();
  const role = (model, name) => model.roles.find((r) => r.role === name);
  assert.equal(first.inUse, false, 'registered before the feature: found, not kept yet');
  assert.equal(role(first, 'title').auto, 'Let Cairn choose: titre');
  assert.equal(role(first, 'type').percent, 100);
  assert.ok(role(first, 'type').options.some(({ value }) => value === 'statut'));
  assert.ok(!role(first, 'type').options.some(({ value }) => value === 'visibility'), 'a field that may be a privacy label is never offered');
  assert.deepEqual(adaptationChanges(first, { title: '' }), {});

  const map = adaptationChanges(first, { type: 'statut' });
  assert.deepEqual(map, { type: 'statut' });
  const preview = await post({ id: 'wiki', map, preview: true });
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.equal(entry().adaptation, undefined, 'a preview writes nothing');
  const shown = previewModel('brain-adaptation', preview.json.data);
  assert.ok(shown.changes[0].lines.some(({ type, text }) => type === 'add' && text === 'Type: statut'));
  assert.match(shown.command, /^cairn brain adaptation wiki --map type=statut --write$/);

  const done = await post({ id: 'wiki', map });
  assert.match(resultToast('brain-adaptation', done.json.data).title, /now reads the fields you chose/);
  assert.equal(entry().adaptation.fields.type, 'statut');
  assert.deepEqual(entry().adaptation.owner, ['type']);
  assert.equal(existsSync(join(wiki, '_brain')), false, 'nothing is written into the brain');
  const second = await read();
  assert.equal(second.inUse, true);
  assert.equal(role(second, 'type').value, 'statut');

  assert.equal((await post({ id: 'wiki', map: adaptationChanges(second, { type: '' }) })).status, 200);
  assert.equal(entry().adaptation.fields.type, 'kind', 'back to what Cairn measures');
});

test('How it is read: refused for a privacy label, an unknown role or brain, a Cairn brain, and while switched off', async (t) => {
  const { get, post } = await world(t);
  for (const map of [{ type: 'privacy' }, { owner: 'titre' }, { type: 'a b' }, ['type']]) assert.equal((await post({ id: 'wiki', map, preview: true })).status, 400, JSON.stringify(map));
  assert.equal((await post({ id: 'ghost', preview: true })).status, 404);
  assert.equal((await get('/api/brain/adaptation?brain=ghost')).status, 404);
  assert.equal((await get('/api/brain/adaptation?brain=own')).status, 409);
  process.env.CAIRN_FEATURES = 'none';
  assert.equal((await get('/api/brain/adaptation?brain=wiki')).json.error.code, 'feature_off');
  assert.equal((await post({ id: 'wiki', preview: true })).json.error.code, 'feature_off');
});

test('the update window asks about packs and brains without an argument, and never holds the update back', () => {
  const rust = readFileSync(join(root, 'desktop', 'src-tauri', 'src', 'updates.rs'), 'utf8');
  // The version comes from the app, never from the page.
  assert.match(rust, /pub async fn get_compat\(app: AppHandle\)/);
  assert.match(rust, /\["compat", "--for", &version, "--json"\]/);
  const page = readFileSync(join(root, 'desktop', 'ui', 'update.js'), 'utf8');
  assert.match(page, /bridge\.invoke\('get_compat'\)/);
  const part = page.slice(page.indexOf('function normalizeCompat'), page.indexOf('// ---------- logo'));
  assert.doesNotMatch(part, /\.disabled|lockButtons|install/i, 'the report informs, it does not touch the buttons');
});
