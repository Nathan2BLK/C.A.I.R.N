// Optional modules of a pack (core/pack-modules.mjs): the format, what the resolve keeps, the choice, the refusals,
// the CLI, the hub action, and the promise that nothing changes while the switch is off or a pack has no modules.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { renderableAgent } from '../core/agents/roster.mjs';
import { activeProfile, modulePartProblems, moduleProblems, moduleStates, readModuleChoices, readModules, readProfiles, withModuleChoice } from '../core/pack-modules.mjs';
import { addPack, updatePack } from '../core/pack-source/add.mjs';
import { validatePack } from '../core/pack-source/validate.mjs';
import { packModuleChange, packModuleStates, packToggle, resolvePackSet, setPackAgentEnabled, setPackModules, usePacksRoot, withPacksHome, withPlannedChoices } from '../core/packs.mjs';
import { policyViolations } from '../core/policy/org.mjs';
import { createHub } from '../core/hub/server.mjs';
import { previewModel, resultToast } from '../hub/ui/lib/model.mjs';
import { modulesView, packContentsView } from '../hub/ui/lib/model-setup.mjs';
import { enabledRecipes } from '../core/recipes/registry.mjs';

const REAL_PACKS = fileURLToPath(new URL('../packs/', import.meta.url));
const CLI = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const temporary = (name) => mkdtempSync(join(tmpdir(), `cairn-${name}-`));
const write = (path, value) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`); };
const agent = (name, extra = {}) => ({ name, description: `Does ${name} work. Use when the task needs it.`, tier: 'standard', tools: ['read'], roster: `Handles ${name}. Use when needed.`, contract: `You are ${name}.\n\n## Workflow\n\n1. Work.\n`, ...extra });

const MODULES = {
  boats: { title: 'Boats', description: 'For people who look after boats.', agents: ['boat-keeper'], skills: ['tie-knots'], modes: ['BOAT_TASK'] },
  maps: { title: 'Maps', description: 'For people who draw maps.', default: false, agents: ['map-maker'], mcp: ['map-server'], recipes: ['count-rows'] },
};
const PROFILES = { sailor: { title: 'Sailor', modules: ['boats'] }, everything: { title: 'Everything', modules: ['boats', 'maps'] }, bare: { title: 'Only the base', modules: [] } };

function writePack(root, id, { modules = MODULES, profiles = PROFILES, modes, agents } = {}) {
  const dir = join(root, id);
  write(join(dir, 'pack.json'), {
    schema: 'cairn.pack/2', name: id, title: 'River tools', description: 'Tools for a river.', version: '1.0.0', cairn: '>=0.1 <2', layer: 'contribution',
    contributes: { agents: 'agents.json', skills: 'skills/', modes: 'modes.json', mcp: 'mcp/', recipes: 'recipes/' },
    ...(modules ? { modules } : {}), ...(profiles ? { profiles } : {}),
  });
  write(join(dir, 'agents.json'), { schemaVersion: 1, agents: agents ?? [agent('river-guide'), agent('boat-keeper'), agent('map-maker', { tier: 'deep' })] });
  write(join(dir, 'modes.json'), { schema: 'cairn.modes/1', modes: modes ?? [
    { name: 'BOAT_TASK', route: 'boat-keeper alone.', flow: { steps: [{ role: 'boat-keeper', prompt: 'Look after the boat.' }] } },
    { name: 'RIVER_TASK', route: 'river-guide, then map-maker for a map.' },
  ] });
  for (const name of ['tie-knots', 'read-water']) write(join(dir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: How to ${name}. Use when asked.\n---\n\n# ${name}\n\nDo it.\n`);
  write(join(dir, 'mcp', 'map-server.json'), { name: 'map-server', purpose: 'Draws maps.', managed: true, transport: 'stdio', command: 'map-server', args: [], configure: 'Nothing to do.', harnesses: ['copilot'] });
  write(join(dir, 'recipes', 'count-rows.json'), { schema: 'cairn.recipe/1', name: 'count-rows', description: 'Counts rows. Use when asked how many.', input: { file: { type: 'file', extensions: ['.csv'], description: 'The export' } }, steps: [{ do: 'read', from: 'file', as: 'csv' }, { do: 'group', count: 'rows' }], output: { as: 'table' }, examples: [] });
  return dir;
}

function fixture({ on = true, packs = ['core', 'dev', 'river'], ...pack } = {}) {
  const root = temporary('modules-packs');
  for (const id of ['core', 'dev']) cpSync(join(REAL_PACKS, id), join(root, id), { recursive: true });
  const dir = writePack(root, 'river', pack);
  const home = temporary('modules-home');
  write(join(home, 'config.json'), { packs, ...(on ? { preferences: { earlyFeatures: 'pack-modules' } } : {}) });
  const restore = usePacksRoot(root);
  const saved = process.env.CAIRN_FEATURES;
  delete process.env.CAIRN_FEATURES;
  return { root, home, dir, config: () => JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')),
    resolve: () => resolvePackSet(packs, { home }),
    close() { restore(); if (saved !== undefined) process.env.CAIRN_FEATURES = saved; for (const path of [root, home]) rmSync(path, { recursive: true, force: true }); } };
}
const names = (list, pack = 'river') => list.filter((item) => item.pack === pack).map(({ name }) => name).sort();

test('pack modules: the format is checked in plain sentences', () => {
  assert.deepEqual(moduleProblems({}), []);
  assert.deepEqual(moduleProblems({ modules: MODULES, profiles: PROFILES }), []);
  const wrong = (modules, profiles) => moduleProblems({ modules, ...(profiles ? { profiles } : {}) }).join('\n');
  assert.match(moduleProblems({ profiles: PROFILES }).join(), /needs "modules"/);
  assert.match(wrong([]), /object of module ids/);
  assert.match(wrong({ Bad: { title: 'x', description: 'y', agents: ['a'] } }), /lower-case words/);
  assert.match(wrong({ default: { title: 'x', description: 'y', agents: ['a'] } }), /not "default"/);
  assert.match(wrong({ a: { title: 'x', description: 'y' } }), /names nothing/);
  assert.match(wrong({ a: { title: 'x', description: 'y', agents: ['a'], script: 'run' } }), /unknown field "script"/);
  assert.match(wrong({ a: { title: 'x\u202e', description: 'y', agents: ['a'] } }), /needs a "title"/);
  assert.match(wrong({ a: { title: 'x', description: 'y', agents: ['a'], default: 'no' } }), /true or false/);
  assert.match(wrong({ a: { title: 'x', description: 'y', agents: ['a', 'a'] } }), /twice/);
  assert.match(wrong({ a: { title: 'x', description: 'y', agents: ['s'] }, b: { title: 'x', description: 'y', agents: ['s'] } }), /in the modules "a" and "b"/);
  assert.match(wrong(MODULES, { p: { title: 'P', modules: ['ghost'] } }), /"ghost", which does not exist/);
  assert.match(wrong(MODULES, { p: { title: 'P', modules: ['constructor'] } }), /does not exist/);
  assert.match(wrong(Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`m${i}`, { title: 'x', description: 'y', agents: [`a${i}`] }]))), /At most 12/);
  assert.deepEqual(readModules({ modules: { a: {} } }), [], 'a broken declaration gives no module');
});

test('pack modules: a module names real parts and a mode keeps the agents of its steps', () => {
  const parts = { agents: [{ name: 'a', tools: ['mcp:s'] }, { name: 'b' }], skills: [], modes: [{ name: 'M', route: 'b first', flow: { steps: [{ role: 'a' }] } }], servers: [{ name: 's' }], recipes: [] };
  const made = (modules) => modulePartProblems(readModules({ modules: Object.fromEntries(Object.entries(modules).map(([id, m]) => [id, { title: id, description: id, ...m }])) }), parts);
  assert.match(made({ one: { skills: ['ghost'] } }).problems.join(), /names the skill "ghost", which the pack does not have/);
  assert.match(made({ one: { agents: ['a'] } }).problems.join(), /mode "M" \(the base of the pack\) has a step for the agent "a", which is in the module "one"/);
  assert.deepEqual(made({ one: { agents: ['a'], modes: ['M'] } }).problems, []);
  assert.match(made({ one: { agents: ['b'] } }).warnings.join(), /names the agent "b"/);
  assert.match(made({ one: { mcp: ['s'] } }).warnings.join(), /uses the MCP server "s"/);
});

test('pack modules: the choice keeps everything else in the config and leaves nothing behind', () => {
  const config = { packs: ['core'], packChoices: { a: { agentsOff: ['x'] }, b: { later: 1 } } };
  const off = withModuleChoice(config, { pack: 'a', set: { m: false } });
  assert.deepEqual(off.packChoices, { a: { agentsOff: ['x'], modules: { m: false } }, b: { later: 1 } });
  assert.deepEqual(withModuleChoice(off, { pack: 'a', set: null }), config);
  assert.deepEqual(withModuleChoice(withModuleChoice({}, { pack: 'z', set: { m: true } }), { pack: 'z', set: null }), {});
  assert.equal(readModuleChoices({ packChoices: { a: { modules: ['m'] } } }).problems.length, 1);
  assert.equal(readModuleChoices({ packChoices: { a: { modules: { m: 'yes' } } } }).choices.size, 0);
  const modules = readModules({ modules: MODULES });
  const profiles = readProfiles({ modules: MODULES, profiles: PROFILES });
  assert.deepEqual(moduleStates(modules).map(({ id, on }) => [id, on]), [['boats', true], ['maps', false]]);
  assert.equal(activeProfile(profiles, moduleStates(modules)), 'sailor');
  assert.equal(activeProfile(profiles, moduleStates(modules, new Map([['boats', false], ['maps', true]]))), null);
});

test('pack modules: with the switch off, or in a pack without modules, nothing changes', () => {
  const off = fixture({ on: false });
  let whole;
  try {
    whole = off.resolve();
    assert.deepEqual(names(whole.agents), ['boat-keeper', 'map-maker', 'river-guide']);
    assert.deepEqual(names(whole.servers), ['map-server']);
    assert.deepEqual(whole.modulesOff, []);
    assert.equal(packModuleStates({ home: off.home }).size, 0);
    assert.throws(() => packModuleChange({ home: off.home, pack: 'river', module: 'maps', enabled: true }), (error) => error.code === 'feature-off');
  } finally { off.close(); }
  // A broken declaration does not stop a pack while the switch is off, as on a Cairn that does not know the field.
  const broken = fixture({ on: false, modules: { x: 1 }, profiles: null });
  try { assert.equal(names(broken.resolve().agents).length, 3); } finally { broken.close(); }
  const plain = fixture({ modules: null, profiles: null });
  try {
    const now = plain.resolve();
    for (const kind of ['agents', 'skills', 'modes', 'servers']) assert.deepEqual(names(now[kind]), names(whole[kind]), kind);
    assert.deepEqual(now.findings, whole.findings.filter(({ rule }) => rule !== 'manifest-field-unknown'));
    assert.throws(() => packModuleChange({ home: plain.home, pack: 'river', module: 'maps', enabled: true }), /no optional modules/);
  } finally { plain.close(); }
});

test('pack modules: a module that is off leaves with all its parts and comes back', () => {
  const f = fixture();
  try {
    const first = f.resolve();
    assert.deepEqual(names(first.agents), ['boat-keeper', 'river-guide'], 'maps is off at first: its author says so');
    assert.deepEqual(names(first.servers), []);
    assert.deepEqual(names(enabledRecipes({ home: f.home })), []);
    assert.deepEqual(first.modulesOff, [{ pack: 'river', module: 'maps', agents: ['map-maker'] }]);

    const on = setPackModules({ home: f.home, pack: 'river', module: 'maps', enabled: true });
    assert.deepEqual([on.changed, on.modules, on.enabledPack], [['maps'], { boats: true, maps: true }, true]);
    assert.deepEqual(f.config().packChoices, { river: { modules: { maps: true } } });
    assert.deepEqual(names(f.resolve().servers), ['map-server']);
    assert.deepEqual(names(enabledRecipes({ home: f.home })), ['count-rows']);
    assert.equal(setPackModules({ home: f.home, pack: 'river', module: 'maps', enabled: true }).unchanged, true);

    setPackModules({ home: f.home, pack: 'river', profile: 'bare' });
    const bare = f.resolve();
    assert.deepEqual([names(bare.agents), names(bare.skills), names(bare.modes)], [['river-guide'], ['read-water'], ['RIVER_TASK']]);
    assert.equal(packModuleStates({ home: f.home }).get('river').profile, 'bare');

    setPackModules({ home: f.home, pack: 'river', profile: 'default' });
    assert.equal(f.config().packChoices, undefined, 'following the author again leaves no choice behind');
    assert.throws(() => packModuleChange({ home: f.home, pack: 'river', profile: 'ghost' }), /no profile ghost \(it has sailor, everything, bare and default\)/);
    assert.throws(() => packModuleChange({ home: f.home, pack: 'river', module: 'ghost', enabled: true }), (error) => error.code === 'module-unknown');
  } finally { f.close(); }
});

test('pack modules: the coordinator hears of a missing agent only where a mode still names it', () => {
  const f = fixture();
  try {
    const contract = () => {
      const { agents } = f.resolve();
      return withPacksHome(f.home, () => renderableAgent(agents.find(({ name }) => name === 'coordinator'), { packs: ['core', 'dev', 'river'], harness: 'copilot' }).contract);
    };
    assert.match(contract(), /Off, even where a mode names them: map-maker\./);
    setPackModules({ home: f.home, pack: 'river', module: 'boats', enabled: false });
    assert.match(contract(), /Off, even where a mode names them: map-maker\./, 'boat-keeper left with its only mode');
    assert.doesNotMatch(contract(), /boat-keeper/);
    setPackAgentEnabled({ home: f.home, pack: 'river', agent: 'river-guide', enabled: false, policies: [] });
    assert.deepEqual(f.config().packChoices.river, { modules: { boats: false }, agentsOff: ['river-guide'] }, 'both choices live side by side');
  } finally { f.close(); }
});

test('pack modules: refusals say why, and a refused change writes nothing', () => {
  const f = fixture();
  try {
    // A mode of another pack with a step for an agent of the module.
    const other = writePack(f.root, 'lake', { modules: null, profiles: null, agents: [agent('lake-guide')], modes: [{ name: 'LAKE_TASK', route: 'boat-keeper.', flow: { steps: [{ role: 'boat-keeper', prompt: 'Go.' }] } }] });
    for (const folder of ['skills', 'mcp', 'recipes']) rmSync(join(other, folder), { recursive: true, force: true });
    const manifest = JSON.parse(readFileSync(join(other, 'pack.json'), 'utf8'));
    manifest.contributes = { agents: 'agents.json', modes: 'modes.json' };
    write(join(other, 'pack.json'), manifest);
    write(join(f.home, 'config.json'), { ...f.config(), packs: ['core', 'dev', 'river', 'lake'] });
    const before = readFileSync(join(f.home, 'config.json'), 'utf8');
    assert.throws(() => setPackModules({ home: f.home, pack: 'river', module: 'boats', enabled: false }), (error) => error.code === 'agent-needed' && /mode LAKE_TASK of the lake pack/.test(error.message));
    assert.deepEqual(packModuleStates({ home: f.home }).get('river').modules[0].needed, ['LAKE_TASK']);
    // A module that would bring a name another pack of the same layer already has.
    write(join(other, 'agents.json'), { schemaVersion: 1, agents: [agent('map-maker')] });
    write(join(other, 'modes.json'), { schema: 'cairn.modes/1', modes: [{ name: 'LAKE_TASK', route: 'map-maker.' }] });
    assert.deepEqual(resolvePackSet(['core', 'dev', 'river', 'lake'], { home: f.home }).loaded.sort(), ['core', 'dev', 'lake', 'river'], 'no clash while the module is off');
    assert.throws(() => setPackModules({ home: f.home, pack: 'river', module: 'maps', enabled: true }), (error) => error.code === 'pack-refused' && /map-maker/.test(error.message));
    assert.equal(readFileSync(join(f.home, 'config.json'), 'utf8'), before);
  } finally { f.close(); }
});

test('pack modules: a policy judges the change before it is written', () => {
  const f = fixture();
  try {
    const policies = [{ pack: 'org', policy: { models: { maxTier: 'standard' } } }];
    const config = f.config();
    const next = packModuleChange({ home: f.home, pack: 'river', module: 'maps', enabled: true }).config;
    const tiers = (value) => policyViolations({ home: f.home, config: value, policies }).map(({ subject }) => subject);
    assert.ok(!tiers(config).includes('map-maker'));
    assert.ok(tiers(next).includes('map-maker'), 'the deep agent of the module counts');
    withPlannedChoices(next, () => assert.ok(names(f.resolve().agents).includes('map-maker')));
  } finally { f.close(); }
});

test('pack modules: a broken declaration skips the pack and refuses to turn it on', () => {
  const f = fixture({ modules: { maps: { ...MODULES.maps, agents: ['ghost'] } }, profiles: null });
  try {
    const resolved = f.resolve();
    assert.ok(!resolved.loaded.includes('river'));
    assert.deepEqual(resolved.skipped.find(({ pack }) => pack === 'river').rules, ['pack-modules']);
    write(join(f.home, 'config.json'), { ...f.config(), packs: ['core', 'dev'] });
    assert.throws(() => packToggle({ home: f.home, name: 'river', enabled: true }), /ghost/);
  } finally { f.close(); }
});

test('pack modules: validate, card and the protected names cover the whole pack, off modules too', () => {
  const f = fixture();
  try {
    const report = validatePack(f.dir);
    assert.deepEqual(report.findings.filter(({ severity }) => severity === 'error'), []);
    const rules = report.findings.map(({ rule }) => rule);
    assert.ok(rules.includes('module-old-cairn') && rules.includes('module-needs'));
    const { counts, modules, profiles } = report.pack.card.measured;
    assert.equal(counts.agents, 3);
    assert.deepEqual(modules.map(({ id, default: on, counts: held }) => [id, on, held.agents, held.mcp]), [['boats', true, 1, 0], ['maps', false, 1, 1]]);
    assert.ok(modules[1].loadedWords > 0 && modules[1].capabilities.some((fact) => /recipe "count-rows"/.test(fact)));
    assert.equal(profiles.length, 3);
    const broken = writePack(f.root, 'broken', { modules: { a: { title: 'A', description: 'A.', agents: ['boat-keeper'] } }, profiles: null });
    assert.ok(validatePack(broken).findings.some(({ rule, severity }) => rule === 'pack-modules' && severity === 'error'));
    // The coach's name cannot hide in a module that is off.
    const manifest = JSON.parse(readFileSync(join(f.dir, 'pack.json'), 'utf8'));
    manifest.modules.maps.agents.push('coach');
    write(join(f.dir, 'pack.json'), manifest);
    write(join(f.dir, 'agents.json'), { schemaVersion: 1, agents: [agent('river-guide'), agent('boat-keeper'), agent('map-maker'), agent('coach')] });
    assert.deepEqual(f.resolve().skipped.find(({ pack }) => pack === 'river').rules, ['coach-protected']);
  } finally { f.close(); }
});

test('pack modules: the commands plan, write and say what is left to do', () => {
  const home = temporary('modules-cli');
  const packs = temporary('modules-src');
  try {
    const run = (features, ...args) => spawnSync(process.execPath, [CLI, 'pack', ...args, '--home', home], { encoding: 'utf8', env: { ...process.env, CAIRN_FEATURES: features, CAIRN_HOME: home } });
    const added = run('pack-modules', 'add', writePack(packs, 'river'));
    assert.equal(added.status, 0, added.stderr);
    assert.match(run('none', 'modules', 'river').stderr, /arrives in Cairn/);
    const listed = run('pack-modules', 'modules', 'river');
    assert.match(listed.stdout, /\[on\] {2}boats: Boats \(as the author proposes\)/);
    assert.match(listed.stdout, /\[off\] maps: Maps/);
    assert.match(listed.stdout, /\* sailor/);
    const plan = JSON.parse(run('pack-modules', 'module', 'river', 'maps', 'on', '--dry-run').stdout);
    assert.deepEqual([plan.dryRun, plan.changed, plan.enabledPack], [true, ['maps'], false]);
    const off = run('pack-modules', 'module', 'river', 'maps', 'on');
    assert.match(off.stderr, /Kept for when river is on/);
    run('pack-modules', 'enable', 'river');
    assert.match(run('pack-modules', 'profile', 'river', 'bare').stderr, /cairn install --apply/);
    assert.equal(JSON.parse(run('pack-modules', 'modules', 'river', '--json').stdout).profile, 'bare');
    assert.match(run('pack-modules', 'modules', 'core').stdout, /one piece/);
    assert.notEqual(run('pack-modules', 'module', 'river', 'maps').status, 0);
    assert.notEqual(run('pack-modules', 'modules', 'ghost').status, 0);
  } finally { for (const path of [home, packs]) rmSync(path, { recursive: true, force: true }); }
});

test('pack modules: the hub shows them, previews, applies and refuses like the commands', async () => {
  // An added pack next to Cairn's own: the install view is computed in another thread, where a test root does not count.
  const source = temporary('modules-hub-src');
  const f = { home: temporary('modules-hub'), config: () => JSON.parse(readFileSync(join(f.home, 'config.json'), 'utf8')) };
  const saved = process.env.CAIRN_FEATURES;
  delete process.env.CAIRN_FEATURES;
  addPack({ home: f.home, source: writePack(source, 'river') });
  write(join(f.home, 'config.json'), { packs: ['core', 'river'], preferences: { earlyFeatures: 'pack-modules' } });
  const none = join(f.home, 'none');
  const hub = createHub({ home: f.home, vault: null, adapters: [], roots: { copilot: none, kiro: none, vscode: none } });
  try {
    const { port } = await hub.listen(0);
    const call = async (method, path, body) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'X-Cairn-Token': hub.token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, json: await response.json() };
    };
    const river = async () => (await call('GET', '/api/install')).json.data.packs.available.find(({ name }) => name === 'river');
    assert.deepEqual((await river()).choice.modules.map(({ id, on }) => [id, on]), [['boats', true], ['maps', false]]);
    assert.ok(!(await call('GET', '/api/agents')).json.data.agents.some(({ name }) => name === 'map-maker'), 'Team does not list an agent that is not there');
    const path = '/api/actions/pack-modules';
    const preview = await call('POST', path, { pack: 'river', module: 'maps', enabled: true, preview: true });
    assert.equal(preview.status, 200);
    assert.deepEqual([preview.json.data.command, preview.json.data.plan.changed], ['cairn pack module river maps on', ['maps']]);
    assert.equal(preview.json.data.plan.config, undefined);
    assert.deepEqual(preview.json.data.plan.brings, { mcp: [{ name: 'map-server', managed: true, runs: 'map-server' }], recipes: ['count-rows'] });
    assert.equal(f.config().packChoices, undefined, 'a preview writes nothing');
    const applied = await call('POST', path, { pack: 'river', profile: 'everything' });
    assert.equal(applied.status, 200, JSON.stringify(applied.json));
    assert.equal((await river()).choice.profile, 'everything');
    for (const [body, status] of [[{ pack: 'river', module: 'ghost', enabled: true }, 404], [{ pack: 'river', module: 'maps' }, 400], [{ pack: 'river', module: 'maps', enabled: true, profile: 'bare' }, 400], [{ pack: 'river', module: 'maps', enabled: true, extra: 1 }, 400]]) {
      assert.equal((await call('POST', path, body)).status, status, JSON.stringify(body));
    }
    write(join(f.home, 'config.json'), { ...f.config(), preferences: {} });
    const off = await call('POST', path, { pack: 'river', profile: 'bare' });
    assert.deepEqual([off.status, off.json.error.code], [404, 'feature_off']);
  } finally {
    await hub.close();
    if (saved !== undefined) process.env.CAIRN_FEATURES = saved;
    for (const path of [f.home, source]) rmSync(path, { recursive: true, force: true });
  }
});

test('pack modules: the pack page says what each brings and greys what is off', () => {
  const choice = { modules: [
    { id: 'maps', title: 'Maps', description: 'For maps.', on: false, chosen: false, parts: { agents: ['m'], skills: ['s'], modes: [], mcp: [], recipes: [] }, counts: { agents: 1, skills: 1, modes: 0, mcp: 0, recipes: 0 }, words: 9, needed: [] },
    { id: 'boats', title: 'Boats', description: 'For boats.', on: true, chosen: true, parts: { agents: [], skills: [], modes: [], mcp: [], recipes: ['r'] }, counts: { recipes: 1 }, words: 0, needed: ['LAKE'] },
  ], profiles: [{ id: 'p', title: 'P', modules: ['boats'] }], profile: 'p' };
  const contents = packContentsView({ agents: [{ name: 'm' }, { name: 'n' }], skills: [{ name: 's' }] }, choice);
  assert.deepEqual(contents.agents.map(({ out }) => out), ['Maps', undefined]);
  assert.deepEqual([contents.counts.agents, contents.counts.agentsOn, contents.counts.skills], [2, 1, 0]);
  const view = modulesView(choice);
  assert.deepEqual([view.on, view.chosen, view.modules[0].brings, view.profiles[0].on], [1, true, '1 agent, 1 skill', true]);
  assert.match(view.modules[1].needed, /mode LAKE/);
  assert.equal(modulesView(undefined), null);
  const plan = { pack: 'river', module: 'maps', enabled: true, modules: { boats: true, maps: true }, changed: ['maps'], unchanged: false, enabledPack: true, brings: { mcp: [{ name: 'map-server', managed: true, runs: 'map-server --all' }], recipes: ['count-rows'] }, install: { changed: [{ path: 'a\\b.md', action: 'create' }] } };
  const shown = previewModel('pack-modules', { command: 'cairn pack module river maps on', plan });
  assert.match(shown.summary, /turns on maps, then applies the install: 1 file/);
  assert.equal(shown.changes[1].path, 'a/b.md');
  assert.match(shown.notes[0], /MCP server map-server, which runs: map-server --all\. Cairn writes it into your tools/);
  assert.match(shown.notes[1], /recipe count-rows/);
  assert.match(resultToast('pack-modules', { result: plan }).title, /2 of 2 modules on/);
});

test('pack modules: an update that brings a server in a new module asks first, even when the module is off', () => {
  const home = temporary('modules-update');
  const source = temporary('modules-update-src');
  try {
    const dir = writePack(source, 'river', { modules: { boats: MODULES.boats }, profiles: null });
    const manifest = () => JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8'));
    const { mcp, ...without } = manifest().contributes;
    write(join(dir, 'pack.json'), { ...manifest(), contributes: without });
    rmSync(join(dir, 'mcp'), { recursive: true });
    addPack({ home, source: dir });
    for (const on of [true, false]) {
      write(join(dir, 'mcp', 'lake-server.json'), { name: 'lake-server', purpose: 'Lakes.', managed: true, transport: 'stdio', command: 'lake-server', args: [], configure: 'Nothing to do.', harnesses: ['copilot'] });
      write(join(dir, 'pack.json'), { ...manifest(), version: '1.1.0', contributes: { ...without, mcp }, modules: { boats: MODULES.boats, lakes: { title: 'Lakes', description: 'For lakes.', default: on, mcp: ['lake-server'] } } });
      assert.throws(() => updatePack({ home, id: 'river', source: dir }), (error) => error.code === 'pack-capabilities-grew' && error.capabilities.added.some((fact) => fact.includes('lake-server')), `default ${on}`);
    }
  } finally { for (const path of [home, source]) rmSync(path, { recursive: true, force: true }); }
});
