// Kiro conformance: the coordinator can start every Cairn role on Kiro, the roles of added packs
// (contribution and org) and hidden roles included, and the files use the documented Kiro V3 formats.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { claudeCodeAdapter } from '../adapters/claude-code/index.mjs';
import { KIRO_SKILL_RESOURCES, KIRO_STEERING_RESOURCE, kiroAdapter } from '../adapters/kiro/index.mjs';
import { dispatchableRoles } from '../core/agents/roster.mjs';
import { kiroFindings } from '../core/check/check.mjs';
import { kiroConformance } from '../core/check/kiro.mjs';
import { addPack } from '../core/pack-source/add.mjs';
import { scaffoldPack } from '../core/pack-source/scaffold.mjs';
import { installPackNames, listPackDefinitions, selectedPackAgents, setPackEnabled, withPacksHome } from '../core/packs.mjs';

const temporary = (t, name) => {
  const dir = mkdtempSync(join(tmpdir(), `cairn-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const agentsOf = (entries) => Object.fromEntries(entries
  .filter(({ name }) => /^file:agents\/cairn-.+\.json$/.test(name ?? ''))
  .map(({ name, content }) => [name.slice('file:agents/'.length, -'.json'.length), JSON.parse(content)]));

/** A Cairn home with one added pack (`org`: the organisation layer) holding a listed and a hidden agent. */
function homeWithPack(t, { id = 'acme-tools', org = false } = {}) {
  const root = temporary(t, 'kiro-conf');
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  const dir = scaffoldPack({ id, dir: join(root, 'src', id), kinds: ['agents'] }).path;
  const manifestPath = join(dir, 'pack.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (org) manifest.layer = 'org';
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const agentsPath = join(dir, 'agents.json');
  const agents = JSON.parse(readFileSync(agentsPath, 'utf8'));
  agents.agents.push({ ...agents.agents[0], name: `${id}-quiet`, roster: false });
  writeFileSync(agentsPath, `${JSON.stringify(agents, null, 2)}\n`);
  addPack({ home, source: dir, org });
  setPackEnabled({ home, name: id, enabled: true });
  const packs = withPacksHome(home, () => installPackNames({ home }));
  return { home, packs: new Set(packs), id };
}

const blocking = (findings) => findings.filter(({ severity }) => severity !== 'info');

test('kiro conformance: every shipped pack combination renders with no finding', async (t) => {
  const all = listPackDefinitions().filter(({ origin }) => origin === 'repo').map(({ id }) => id);
  for (const packs of [['core'], ['core', 'dev', 'brain-skill'], all]) {
    const home = join(temporary(t, 'kiro-shipped'), '.cairn');
    const entries = await kiroAdapter.render({ home, packs: new Set(packs) });
    assert.deepEqual(blocking(kiroConformance(entries)), [], packs.join(','));
    const agents = agentsOf(entries);
    assert.equal(Object.keys(agents).length, selectedPackAgents(new Set(packs)).length, 'one agent file per role');
  }
});

for (const org of [false, true]) {
  test(`kiro conformance: the coordinator starts the agents of an added ${org ? 'org' : 'contribution'} pack, hidden ones included`, async (t) => {
    const { home, packs, id } = homeWithPack(t, { id: org ? 'acme-org' : 'acme-tools', org });
    const entries = await withPacksHome(home, () => kiroAdapter.render({ home, packs }));
    assert.deepEqual(blocking(kiroConformance(entries)), []);
    const agents = agentsOf(entries);
    const subagents = agents['cairn-coordinator'].tools.filter((tool) => tool.startsWith('subagent/'));
    assert.ok(subagents.includes(`subagent/cairn-${id}-specialist`), 'listed role');
    assert.ok(subagents.includes(`subagent/cairn-${id}-quiet`), 'hidden role stays dispatchable by name');
    assert.match(agents['cairn-coordinator'].prompt, new RegExp(`- ${id}-specialist:`), 'listed role is in the team list');
    assert.doesNotMatch(agents['cairn-coordinator'].prompt, new RegExp(`- ${id}-quiet`), 'hidden role is not in the team list');
    assert.deepEqual(agents[`cairn-${id}-quiet`].permissions, { rules: [{ capability: 'subagent', effect: 'deny' }] });
  });
}

test('kiro conformance: a render that forgets withPacksHome still reads the added packs of its home', async (t) => {
  const { home, packs, id } = homeWithPack(t);
  const agents = agentsOf(await kiroAdapter.render({ home, packs }));
  assert.ok(agents[`cairn-${id}-specialist`], 'agent file of the added pack');
  assert.ok(agents['cairn-coordinator'].tools.includes(`subagent/cairn-${id}-specialist`));
  const claude = await claudeCodeAdapter.render({ home, packs });
  assert.ok(claude.some(({ path }) => path.replaceAll('\\', '/').endsWith(`agents/${id}-specialist.md`)), 'Claude Code too');
});

test('cairn check: Kiro findings come from the install home, added packs included', async (t) => {
  const { home, packs } = homeWithPack(t);
  assert.deepEqual(blocking(await withPacksHome(home, () => kiroFindings({ home, packs: [...packs], adapters: [kiroAdapter] }))), []);
  assert.deepEqual(await kiroFindings({ home, packs: [...packs], adapters: [] }), [], 'no Kiro adapter, no Kiro check');
});

test('dispatchable roles: roster roles first, then hidden ones; Claude Code allows hidden ones too', async (t) => {
  const { home, packs, id } = homeWithPack(t);
  const roles = withPacksHome(home, () => dispatchableRoles({ packs, harness: 'kiro' }));
  assert.equal(roles.at(-1), `${id}-quiet`);
  assert.ok(roles.indexOf(`${id}-specialist`) < roles.indexOf(`${id}-quiet`));
  assert.ok(!roles.includes('coordinator'));
  const claude = await withPacksHome(home, () => claudeCodeAdapter.render({ home, packs }));
  const coordinator = claude.find(({ path }) => path.replaceAll('\\', '/').endsWith('agents/coordinator.md'));
  assert.match(coordinator.content, new RegExp(`cairn:${id}-quiet`));
});

test('kiro: every agent lists the Cairn steering and the global and workspace skills', async (t) => {
  const home = join(temporary(t, 'kiro-res'), '.cairn');
  const agents = agentsOf(await kiroAdapter.render({ home, packs: new Set(['core', 'dev']) }));
  for (const [name, agent] of Object.entries(agents)) {
    assert.deepEqual(agent.resources, [KIRO_STEERING_RESOURCE, ...KIRO_SKILL_RESOURCES], name);
  }
});

test('kiro: the hook file is a v1 document (session start, post-compact digest, brain lint after writes, session end), marked as managed', async (t) => {
  const home = join(temporary(t, 'kiro-hooks'), '.cairn');
  const entry = (await kiroAdapter.render({ home, packs: new Set(['core']) })).find(({ name }) => name === 'file:hooks/cairn.json');
  const document = JSON.parse(entry.content);
  assert.equal(document.version, 'v1');
  assert.deepEqual(Object.keys(document), ['version', 'hooks']);
  assert.deepEqual(document.hooks.map(({ trigger }) => trigger), ['SessionStart', 'PostCompact', 'PostToolUse', 'SessionEnd']);
  // Every hook starts Node and the CLI file by absolute path (adapters/cairn-launcher.mjs), never a bare cairn.
  assert.match(document.hooks[0].action.command, /cairn\.mjs"? hook session-start --harness kiro$/);
  assert.equal(document.hooks[1].action.command, document.hooks[0].action.command);
  assert.equal(document.hooks[2].matcher, 'write');
  assert.match(document.hooks[2].action.command, /cairn\.mjs"? hook post-edit --harness kiro$/);
  for (const hook of document.hooks) assert.doesNotMatch(hook.action.command, /^cairn /);
  for (const hook of document.hooks) assert.equal(hook.timeout, 10, `${hook.name} has a bounded timeout`);
  assert.match(entry.content, /cairn:managed-file/);
});

test('kiro conformance: catches every kind of drift', () => {
  const file = (agent) => ({ name: `file:agents/${agent.name}.json`, content: JSON.stringify(agent) });
  const base = { resources: ['skill://~/.kiro/skills/*/SKILL.md'] };
  const entries = [
    file({ ...base, name: 'cairn-coordinator', tools: ['*', 'subagent/cairn-ghost'], permissions: { rules: [{ capability: 'subagent', effect: 'allow' }] } }),
    file({ ...base, name: 'cairn-lonely', tools: ['read'], permissions: { rules: [{ capability: 'subagent', effect: 'deny' }] } }),
    file({ name: 'cairn-greedy', tools: ['subagent/cairn-lonely'], toolsSettings: {}, permissions: { rules: [{ capability: 'teleport', effect: 'maybe' }] } }),
    { name: 'file:hooks/cairn.json', content: JSON.stringify({ version: 1, extra: true, hooks: [{ name: 'x', trigger: 'agentSpawn', action: { type: 'command', command: 'x' } }] }) },
  ];
  const rules = kiroConformance(entries).map(({ rule }) => rule);
  for (const rule of ['kiro-dispatch-open', 'kiro-dispatch-unknown', 'kiro-dispatch-unreachable', 'kiro-specialist-dispatch',
    'kiro-agent-field', 'kiro-agent-resources', 'kiro-permission', 'kiro-hooks']) {
    assert.ok(rules.includes(rule), rule);
  }
  assert.equal(rules.filter((rule) => rule === 'kiro-hooks').length, 3, 'version, extra key, legacy trigger');
  assert.deepEqual(kiroConformance([file({ ...base, name: 'cairn-planner', tools: ['read'], permissions: { rules: [{ capability: 'subagent', effect: 'deny' }] } })]).map(({ rule }) => rule), ['kiro-coordinator-missing']);
  assert.deepEqual(kiroConformance([]), []);
});
