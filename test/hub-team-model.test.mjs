// Team model tiers and per-tool model mapping: GET /api/agents exposes the resolved tier/model,
// POST /api/actions/team-model previews (no write) and applies (writes config.json, re-renders).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { createHub } from '../core/hub/server.mjs';

function world() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-team-model-'));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['core', 'dev'] }));
  const ui = join(root, 'ui');
  mkdirSync(ui);
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head><title>UI</title></head><body></body></html>');
  return { root, home, ui, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function request(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolvePromise({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

async function startHub(w) {
  const hub = createHub({ home: w.home, vault: null, roots: { copilot: join(w.root, 'no-copilot'), kiro: join(w.root, 'no-kiro'), vscode: join(w.root, 'no-vscode') }, uiDir: w.ui });
  await hub.warm();
  const { port } = await hub.listen(0);
  const post = (path, body, headers = {}) => request(port, { method: 'POST', path, body, headers: { 'content-type': 'application/json', 'x-cairn-token': hub.token, ...headers } });
  return { hub, port, get: (path, headers) => request(port, { path, headers }), post };
}

let w;
let s;
before(async () => { w = world(); s = await startHub(w); });
after(async () => { await s?.hub.close(); w?.cleanup(); });

test('GET /api/agents reports the models block: no overrides until the user sets one', async () => {
  const agents = await s.get('/api/agents');
  assert.equal(agents.status, 200, agents.text);
  const { models } = agents.json.data;
  assert.deepEqual(models.tierOverrides, {});
  assert.deepEqual(models.modelMappings, {});
  assert.equal(models.activePreset, null);
  assert.ok(models.presets.economy, 'built-in presets are listed');
  const developer = agents.json.data.agents.find(({ name }) => name === 'developer');
  assert.equal(developer.effectiveTier, developer.tier, 'no override: effective tier is the pack default');
  assert.equal(developer.models.copilot, null, 'no mapping: inherit the tool default');
});

test('team-model preview changes nothing on disk; apply writes config and re-renders the model key', async () => {
  const configFile = join(w.home, 'config.json');
  const before1 = readFileSync(configFile, 'utf8');

  const preview = await s.post('/api/actions/team-model', { tierOverrides: { developer: 'deep' }, preview: true });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.data.plan.tierChanges, 1);
  assert.equal(readFileSync(configFile, 'utf8'), before1, 'preview does not write config.json');
  assert.equal(existsSync(join(w.root, 'home', 'rendered', 'copilot')), false, 'preview renders nothing to disk');

  const applied = await s.post('/api/actions/team-model', {
    tierOverrides: { developer: 'deep' },
    modelMappings: { copilot: { deep: 'gpt-5-example' } },
  });
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.json.data.result.tierChanges, 1);
  assert.equal(applied.json.data.result.mappingChanges, 1);

  const onDisk = JSON.parse(readFileSync(configFile, 'utf8'));
  assert.equal(onDisk.models.tierOverrides.developer, 'deep');
  assert.equal(onDisk.packs[0], 'core', 'writing models keeps the other config keys');

  const devFile = readFileSync(join(w.home, 'rendered', 'copilot', 'agents', 'developer.agent.md'), 'utf8');
  assert.match(devFile, /^model: "gpt-5-example"$/m);
  const qaFile = readFileSync(join(w.home, 'rendered', 'copilot', 'agents', 'qa.agent.md'), 'utf8');
  assert.doesNotMatch(qaFile, /^model:/m, 'a tier without a mapping omits the model key entirely');

  const agents = await s.get('/api/agents');
  const developer = agents.json.data.agents.find(({ name }) => name === 'developer');
  assert.equal(developer.effectiveTier, 'deep');
  assert.equal(developer.models.copilot, 'gpt-5-example');
});

test('team-model applies a built-in preset and a later manual tier edit clears activePreset', async () => {
  const economy = await s.post('/api/actions/team-model', { preset: 'economy' });
  assert.equal(economy.status, 200, economy.text);
  let agents = await s.get('/api/agents');
  assert.equal(agents.json.data.models.activePreset, 'economy');
  assert.equal(agents.json.data.agents.find(({ name }) => name === 'developer').effectiveTier, 'light');

  await s.post('/api/actions/team-model', { tierOverrides: { developer: 'standard' } });
  agents = await s.get('/api/agents');
  assert.equal(agents.json.data.models.activePreset, null, 'a manual edit after a preset clears activePreset');
});

test('team-model: preset and manual tierOverrides/modelMappings in the same request are all applied, not silently dropped', async () => {
  const applied = await s.post('/api/actions/team-model', {
    preset: 'economy',
    tierOverrides: { developer: 'standard' },
    modelMappings: { copilot: { light: 'fast-x' } },
  });
  assert.equal(applied.status, 200, applied.text);
  const agents = await s.get('/api/agents');
  assert.equal(agents.json.data.models.activePreset, null, 'a layered manual edit clears activePreset');
  assert.equal(agents.json.data.models.tierOverrides.developer, 'standard');
  assert.equal(agents.json.data.models.tierOverrides.qa, 'light', 'the rest of the preset survived');
  assert.equal(agents.json.data.models.modelMappings.copilot.light, 'fast-x', 'modelMappings is not dropped when preset is also present');
});

test('team-model: savePreset saves the current tiers under a name; deletePreset removes it; a built-in cannot be deleted', async () => {
  const saved = await s.post('/api/actions/team-model', { savePreset: { name: 'my-mix' } });
  assert.equal(saved.status, 200, saved.text);
  let agents = await s.get('/api/agents');
  assert.ok(agents.json.data.models.presets['my-mix']);

  const deleted = await s.post('/api/actions/team-model', { deletePreset: 'my-mix' });
  assert.equal(deleted.status, 200, deleted.text);
  agents = await s.get('/api/agents');
  assert.ok(!('my-mix' in agents.json.data.models.presets));

  const refused = await s.post('/api/actions/team-model', { deletePreset: 'economy' });
  assert.equal(refused.status, 400);
});

test('team-model refuses a bad tier, a bad preset name and an empty patch', async () => {
  assert.equal((await s.post('/api/actions/team-model', { tierOverrides: { developer: 'fast' } })).status, 400);
  assert.equal((await s.post('/api/actions/team-model', { preset: 'nonsense' })).status, 400);
  assert.equal((await s.post('/api/actions/team-model', {})).status, 400);
});

test('team-model: a tier lists fallbacks, the offered list picks among them, and an agent model beats its tier in one tool', async () => {
  const applied = await s.post('/api/actions/team-model', {
    tierOverrides: { planner: 'deep', qa: 'standard' },
    modelMappings: { kiro: { deep: ['strong-x', 'medium-x'], standard: 'medium-x' } },
    available: { kiro: [{ id: 'medium-x', cost: '1.3x' }, 'small-x'] },
    agentModels: { qa: { kiro: 'small-x' } },
  });
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.json.data.result.availableChanges, 1);
  assert.equal(applied.json.data.result.agentModelChanges, 1);
  const agentJson = (name) => JSON.parse(readFileSync(join(w.home, 'rendered', 'kiro', 'agents', `cairn-${name}.json`), 'utf8'));
  assert.equal(agentJson('planner').model, 'medium-x', 'strong-x is not offered, so the deep tier falls back');
  assert.equal(agentJson('qa').model, 'small-x', 'own model, not the tier');
  assert.equal(agentJson('developer').model, 'medium-x');

  const agents = await s.get('/api/agents');
  const planner = agents.json.data.agents.find(({ name }) => name === 'planner');
  assert.deepEqual(planner.modelSources.kiro, { source: 'tier', skipped: ['strong-x'] });
  assert.deepEqual(agents.json.data.models.available.kiro, [{ id: 'medium-x', cost: '1.3x' }, 'small-x']);

  const cleared = await s.post('/api/actions/team-model', { agentModels: { qa: null }, available: { kiro: null } });
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(agentJson('qa').model, 'medium-x', 'back to its tier');
  assert.equal(agentJson('planner').model, 'strong-x', 'no offered list: the first choice is used as is');
});

test('team-model refuses a badly shaped agentModels or available', async () => {
  assert.equal((await s.post('/api/actions/team-model', { agentModels: ['x'] })).status, 400);
  assert.equal((await s.post('/api/actions/team-model', { available: { kiro: 'x' } })).status, 400);
  assert.equal((await s.post('/api/actions/team-model', { modelMappings: { kiro: { deep: ['a', 'b', 'c', 'd', 'e', 'f'] } } })).status, 400, 'at most five models per tier');
});
