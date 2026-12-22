// Model catalogues, tier sets and tier presets contributed by a pack (`contributes.models`, schema
// cairn.models/1): validation, merge, layering under the user's config, adapters, CLI and pack contract.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { kiroAdapter } from '../adapters/kiro/index.mjs';
import { main } from '../cli/bin/cairn.mjs';
import { MODELS_SCHEMA, mergePackModels, packPresetTiers, readModelsContribution, withPackModels } from '../core/config/pack-models.mjs';
import { allPresets, defaultModelsConfig, mergeModelsPatch, resolveModel } from '../core/config/models.mjs';
import { addPack } from '../core/pack-source/add.mjs';
import { scaffoldPack } from '../core/pack-source/scaffold.mjs';
import { validatePack } from '../core/pack-source/validate.mjs';
import { packContents, packSelection, readPackFolder, selectedPackModels, setPackEnabled, withPacksHome } from '../core/packs.mjs';
import { packContentsView } from '../hub/ui/lib/model-setup.mjs';
import { kindFor } from '../core/spec/kinds.mjs';

const temporary = (t, name) => {
  const dir = mkdtempSync(join(tmpdir(), `cairn-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const homeFor = (t) => {
  const root = temporary(t, 'pm-home');
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(root, '.copilot'), { recursive: true });
  return home;
};

const CONTRIBUTION = {
  schema: MODELS_SCHEMA,
  catalogs: { copilot: [{ id: 'fast-1', cost: '0.1x' }, 'mid-1', 'big-1'], kiro: ['k-mid', 'k-big'] },
  tierSets: {
    balanced: { title: 'Balanced', mappings: { copilot: { light: 'fast-1', standard: 'mid-1', deep: ['big-1', 'mid-1'] }, kiro: { standard: 'k-mid', deep: 'k-big' } } },
    thrifty: { title: 'Thrifty', mappings: { copilot: { light: 'fast-1', standard: 'fast-1', deep: 'mid-1' } } },
  },
  presets: { reviews: { title: 'Deep reviews', tiers: { qa: 'deep' } } },
};

// A pack repository that contributes `models.json` (scaffolded, then given the fixture contribution).
function modelsPack(t, id = 'river-models', contribution = CONTRIBUTION) {
  const dir = scaffoldPack({ id, dir: join(temporary(t, 'pm-pack'), id), kinds: ['models'] }).path;
  writeFileSync(join(dir, 'models.json'), `${JSON.stringify(contribution, null, 2)}\n`);
  return dir;
}

async function quiet(args) {
  const out = [];
  const err = [];
  const { log, error } = console;
  console.log = (text) => out.push(String(text));
  console.error = (text) => err.push(String(text));
  try { return { code: await main(args), out: out.join('\n'), err: err.join('\n') }; } finally { console.log = log; console.error = error; }
}

// ---------------------------------------------------------------- validation and merge

test('pack models: the kind is declared, rendered, and read from one JSON file', () => {
  const kind = kindFor('models');
  assert.equal(kind.schema, MODELS_SCHEMA);
  assert.equal(kind.rendered, true);
  assert.equal(kind.schemaOn, 'file');
});

test('pack models: a valid contribution reads back normalised, with no problem', () => {
  const { models, problems } = readModelsContribution({ ...CONTRIBUTION, 'x-source': 'internal page, 2026-12' });
  assert.deepEqual(problems, []);
  assert.deepEqual(models.catalogs.copilot, [{ id: 'fast-1', cost: '0.1x' }, 'mid-1', 'big-1']);
  assert.deepEqual(models.tierSets.balanced.mappings.copilot.deep, ['big-1', 'mid-1']);
  assert.deepEqual(models.presets.reviews, { title: 'Deep reviews', tiers: { qa: 'deep' } });
});

test('pack models: every malformed part is reported, the valid rest is kept', () => {
  const { models, problems } = readModelsContribution({
    schema: 'cairn.models/0',
    extra: true,
    catalogs: { copilot: ['ok-1'] },
    tierSets: { Bad_Name: { title: 'x', mappings: {} }, good: { title: 'Good', mappings: { copilot: { light: 'ok-1' } } }, broken: { title: 'Broken', mappings: { copilot: { huge: 'x' } } }, untitled: { mappings: {} } },
    presets: { odd: { title: 'Odd', tiers: { reviewer: 'enormous' } } },
  });
  const text = problems.join('\n');
  for (const pattern of [/"schema" must be "cairn\.models\/1"/, /unknown key "extra"/, /"Bad_Name" is not a kebab-case name/, /tierSets\.broken\.mappings/, /tierSets\.untitled\.title/, /presets\.odd\.tiers/]) assert.match(text, pattern);
  assert.deepEqual(Object.keys(models.tierSets).sort(), ['good', 'untitled']);
  assert.deepEqual(models.catalogs, { copilot: ['ok-1'] });
  assert.deepEqual(readModelsContribution([]).problems, ['must be a JSON object']);
  const many = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`p${i}`, { title: 'P', tiers: {} }]));
  assert.match(readModelsContribution({ schema: MODELS_SCHEMA, presets: many }).problems.join('\n'), /at most 8/);
});

test('pack models: contributions merge with qualified names, the first catalogue entry of an id wins', () => {
  const merged = mergePackModels([
    { pack: 'alpha', models: { catalogs: { copilot: [{ id: 'm1', cost: 'cheap' }] }, tierSets: { balanced: { title: 'A', mappings: {} } }, presets: { reviews: { title: 'R', tiers: { reviewer: 'deep' } } } } },
    { pack: 'beta', models: { catalogs: { copilot: ['m1', 'm2'] }, tierSets: { balanced: { title: 'B', mappings: {} } }, presets: {} } },
  ]);
  assert.deepEqual(merged.catalogs.copilot, [{ id: 'm1', cost: 'cheap' }, 'm2']);
  assert.deepEqual(Object.keys(merged.tierSets), ['alpha:balanced', 'beta:balanced']);
  assert.equal(merged.tierSets['beta:balanced'].pack, 'beta');
  assert.deepEqual(packPresetTiers(merged), { 'alpha:reviews': { reviewer: 'deep' } });
  assert.ok(allPresets(defaultModelsConfig(), packPresetTiers(merged))['alpha:reviews']);
});

test('pack models: the user wins over the chosen tier set per tool and tier, and over the catalogues per tool', () => {
  const packModels = mergePackModels([{ pack: 'river-models', models: readModelsContribution(CONTRIBUTION).models }]);
  const user = { ...defaultModelsConfig(), tierSet: 'river-models:balanced', modelMappings: { copilot: { standard: 'my-own' } }, available: { kiro: ['k-big'] } };
  const layered = withPackModels(user, packModels);
  assert.deepEqual(layered.modelMappings.copilot, { light: 'fast-1', standard: 'my-own', deep: ['big-1', 'mid-1'] });
  assert.deepEqual(layered.modelMappings.kiro, { standard: 'k-mid', deep: 'k-big' });
  assert.deepEqual(layered.available.kiro, ['k-big'], 'the user list replaces the pack catalogue');
  assert.deepEqual(layered.available.copilot.map((item) => (typeof item === 'string' ? item : item.id)), ['fast-1', 'mid-1', 'big-1']);
  assert.equal(layered.tierSetMissing, false);
  // Kiro: the tier set maps deep to k-big, which the user's offered list holds.
  assert.equal(resolveModel('kiro', 'reviewer', 'deep', layered).model, 'k-big');
  // Kiro standard maps to k-mid, which the user no longer offers: no model, the tool picks its default.
  assert.equal(resolveModel('kiro', 'planner', 'standard', layered).model, null);
  // A tier set whose pack is gone is ignored and said so.
  const orphan = withPackModels({ ...user, tierSet: 'gone:balanced' }, packModels);
  assert.equal(orphan.tierSetMissing, true);
  assert.deepEqual(orphan.modelMappings.copilot, { standard: 'my-own' });
});

test('pack models: the patch takes a known tier set or null, and a pack preset by its qualified name', () => {
  const current = defaultModelsConfig();
  const known = ['river-models:balanced'];
  assert.equal(mergeModelsPatch(current, { tierSet: 'river-models:balanced' }, { packTierSets: known }).tierSet, 'river-models:balanced');
  assert.equal(mergeModelsPatch({ ...current, tierSet: 'river-models:balanced' }, { tierSet: null }, { packTierSets: known }).tierSet, null);
  assert.throws(() => mergeModelsPatch(current, { tierSet: 'river-models:nope' }, { packTierSets: known }));
  assert.throws(() => mergeModelsPatch(current, { tierSet: 'not qualified' }, { packTierSets: known }));
  const next = mergeModelsPatch(current, { preset: 'river-models:reviews' }, { packPresets: { 'river-models:reviews': { reviewer: 'deep' } } });
  assert.equal(next.activePreset, 'river-models:reviews');
  assert.equal(next.tierOverrides.reviewer, 'deep');
  assert.throws(() => mergeModelsPatch(current, { preset: 'river-models:reviews' }));
});

// ---------------------------------------------------------------- pack contract, loading, adapters, CLI

test('pack models: pack new scaffolds a valid models.json; an invalid one fails the contract', (t) => {
  const dir = scaffoldPack({ id: 'river-models', dir: join(temporary(t, 'pm-new'), 'river-models'), kinds: ['models'] }).path;
  const manifest = JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8'));
  assert.equal(manifest.contributes.models, 'models.json');
  assert.equal(validatePack(dir, { strict: true }).ok, true);
  writeFileSync(join(dir, 'models.json'), JSON.stringify({ schema: MODELS_SCHEMA, tierSets: { x: { title: 'X', mappings: { copilot: { huge: 'm' } } } } }));
  const report = validatePack(dir);
  assert.equal(report.ok, false);
  assert.match(JSON.stringify(report.findings), /models\.json/);
});

test('pack models: an enabled external pack feeds the adapters, the CLI picks its tier set and preset', async (t) => {
  const home = homeFor(t);
  addPack({ home, source: modelsPack(t) });
  setPackEnabled({ home, name: 'river-models', enabled: true });
  const packs = new Set(packSelection({ home }).names);
  assert.ok(packs.has('river-models'));
  const packModels = withPacksHome(home, () => selectedPackModels(packs));
  assert.deepEqual(Object.keys(packModels.tierSets), ['river-models:balanced', 'river-models:thrifty']);

  // Nothing chosen yet: the pack's catalogue is offered, but no tier set applies.
  const listed = await quiet(['team', 'model', 'list', '--home', home]);
  assert.equal(listed.code, 0, listed.err);
  const list = JSON.parse(listed.out);
  assert.ok(list.presets['river-models:reviews']);
  assert.deepEqual(Object.keys(list.packTierSets), ['river-models:balanced', 'river-models:thrifty']);

  const refused = await quiet(['team', 'model', 'use-tiers', 'river-models:nope', '--home', home]);
  assert.notEqual(refused.code, 0);
  const chosen = await quiet(['team', 'model', 'use-tiers', 'river-models:balanced', '--home', home]);
  assert.equal(chosen.code, 0, chosen.err);
  const preset = await quiet(['team', 'model', 'preset', 'river-models:reviews', '--home', home]);
  assert.equal(preset.code, 0, preset.err);
  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).models;
  assert.equal(config.tierSet, 'river-models:balanced');
  assert.equal(config.activePreset, 'river-models:reviews');

  // Rendered: qa runs deep (preset) -> big-1 on Copilot, k-big on Kiro; the light committer takes fast-1.
  const rendered = (entries, pattern) => entries.find(({ path }) => pattern.test(path.replaceAll('\\', '/')));
  const copilot = await withPacksHome(home, () => copilotAdapter.render({ home, packs }));
  assert.match(String(rendered(copilot, /\.copilot\/agents\/qa\.agent\.md$/).content), /^model: "big-1"$/m);
  assert.match(String(rendered(copilot, /\.copilot\/agents\/committer\.agent\.md$/).content), /^model: "fast-1"$/m);
  const kiro = await withPacksHome(home, () => kiroAdapter.render({ home, packs }));
  assert.equal(JSON.parse(String(rendered(kiro, /\.kiro\/agents\/cairn-qa\.json$/).content)).model, 'k-big');

  const cleared = await quiet(['team', 'model', 'use-tiers', 'none', '--home', home]);
  assert.equal(cleared.code, 0, cleared.err);
  assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).models.tierSet, null);
});

// ---------------------------------------------------------------- hub

test('pack models: the hub lists pack tier sets and presets, and team-model applies a tier set', async (t) => {
  const { createHub } = await import('../core/hub/server.mjs');
  const { request: httpRequest } = await import('node:http');
  const home = homeFor(t);
  addPack({ home, source: modelsPack(t) });
  setPackEnabled({ home, name: 'river-models', enabled: true });
  const ui = temporary(t, 'pm-ui');
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head><title>UI</title></head><body></body></html>');
  const root = join(home, '..');
  const hub = createHub({ home, vault: null, roots: { copilot: join(root, 'no-copilot'), kiro: join(root, 'no-kiro'), vscode: join(root, 'no-vscode') }, uiDir: ui });
  await hub.warm();
  const { port } = await hub.listen(0);
  t.after(() => hub.close());
  const call = (method, path, body) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', 'x-cairn-token': hub.token } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); resolve({ status: res.statusCode, text, json: JSON.parse(text) }); });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });

  let agents = await call('GET', '/api/agents');
  assert.equal(agents.status, 200, agents.text);
  let { models } = agents.json.data;
  assert.deepEqual(models.packTierSets.map(({ id }) => id), ['river-models:balanced', 'river-models:thrifty']);
  assert.ok(models.packPresets.some(({ id }) => id === 'river-models:reviews'));
  assert.deepEqual(models.packSources, [{ pack: 'river-models', enabled: true, loads: true, ships: true, tierSets: 2, presets: 1 }], 'the Team screen can say which added pack ships model settings');
  assert.ok(models.presets['river-models:reviews']);
  assert.equal(models.tierSet, null);

  const refused = await call('POST', '/api/actions/team-model', { tierSet: 'river-models:nope' });
  assert.notEqual(refused.status, 200);
  const applied = await call('POST', '/api/actions/team-model', { tierSet: 'river-models:thrifty' });
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.json.data.result.tierSetChanged, true);

  agents = await call('GET', '/api/agents');
  ({ models } = agents.json.data);
  assert.equal(models.tierSet, 'river-models:thrifty');
  assert.equal(models.tierSetMissing, false);
  const developer = agents.json.data.agents.find(({ name }) => name === 'developer');
  assert.equal(developer.models.copilot, 'fast-1', 'thrifty maps standard to fast-1');
});

test('pack models: the pack preview lists the catalogue, tier sets and tier presets before activation', (t) => {
  const contents = packContents(readPackFolder(modelsPack(t), { id: 'river-models' }));
  assert.deepEqual(contents.problems, []);
  assert.deepEqual(contents.models.tools, [{ tool: 'copilot', count: 3 }, { tool: 'kiro', count: 2 }]);
  assert.deepEqual(contents.models.tierSets.map(({ name }) => name), ['balanced', 'thrifty']);
  const view = packContentsView(contents);
  const models = view.groups.find(({ id }) => id === 'models').items.map(({ name }) => name);
  assert.deepEqual(models, ['Model catalogue', 'Tier sets', 'Tier presets']);
  assert.match(view.summary, /2 tier sets/);
});
