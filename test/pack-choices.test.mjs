// One agent of a pack on or off (config packChoices): the pure helpers, the resolve, the refusals, the CLI and
// the hub action. A fixture packs folder holds core and a copy of creative without its modes, so its agents are
// free to turn off; the shipped dev pack shows the refusal (planner, developer and qa are steps of its flows) and
// the mention (committer and docs-keeper are only named by a mode).
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { agentNeeds, agentsOffLine, readAgentsOff, withAgentChoice } from '../core/pack-choices.mjs';
import { renderableAgent } from '../core/agents/roster.mjs';
import { PackError, packAgentStates, packAgentToggle, resolvePackSet, setPackAgentEnabled, usePacksRoot, withPlannedChoices } from '../core/packs.mjs';

const REAL_PACKS = fileURLToPath(new URL('../packs/', import.meta.url));
const CLI = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const temporary = (name) => mkdtempSync(join(tmpdir(), `cairn-${name}-`));

function fixture() {
  const root = temporary('choices-packs');
  for (const id of ['core', 'dev', 'creative']) cpSync(join(REAL_PACKS, id), join(root, id), { recursive: true });
  // creative without modes: nothing in the coordinator sends work to its agents.
  const manifest = JSON.parse(readFileSync(join(root, 'creative', 'pack.json'), 'utf8'));
  delete manifest.contributes.modes;
  writeFileSync(join(root, 'creative', 'pack.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  rmSync(join(root, 'creative', 'modes.json'));
  const home = temporary('choices-home');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['core', 'dev', 'creative'] }));
  const restore = usePacksRoot(root);
  return { root, home, restore, config: () => JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) };
}

test('pack choices: readAgentsOff ignores bad shapes with a problem, and withAgentChoice keeps other keys', () => {
  assert.deepEqual([...readAgentsOff({ packChoices: { a: { agentsOff: ['x', 'y'] } } }).off.get('a')], ['x', 'y']);
  assert.equal(readAgentsOff({ packChoices: [] }).problems.length, 1);
  assert.equal(readAgentsOff({ packChoices: { a: { agentsOff: 'x' } } }).problems.length, 1);
  assert.equal(readAgentsOff({ packChoices: { a: { agentsOff: ['Bad Name'] } } }).off.size, 0);
  // Other keys of the pack's choices (modules later) and other packs stay as written.
  const config = { packs: ['core'], packChoices: { a: { modules: ['m1'] }, b: { agentsOff: ['z'] } } };
  const off = withAgentChoice(config, { pack: 'a', agent: 'x', enabled: false });
  assert.deepEqual(off.packChoices, { a: { modules: ['m1'], agentsOff: ['x'] }, b: { agentsOff: ['z'] } });
  // Back on: the empty list goes, the rest of the entry stays; an empty entry goes too.
  assert.deepEqual(withAgentChoice(off, { pack: 'a', agent: 'x', enabled: true }).packChoices, { a: { modules: ['m1'] }, b: { agentsOff: ['z'] } });
  assert.deepEqual(withAgentChoice({ packChoices: { b: { agentsOff: ['z'] } } }, { pack: 'b', agent: 'z', enabled: true }), {});
});

test('pack choices: agentNeeds names a mode by route, rules or flow, as a whole word', () => {
  const modes = [
    { pack: 'p', name: 'IMPLEMENT', route: 'planner if needed, then developer; add qa.' },
    { pack: 'p', name: 'RULED', route: 'direct', rules: ['Ask docs-keeper first.'] },
    { pack: 'p', name: 'FLOW', route: 'direct', flow: { steps: [{ role: 'presenter' }] } },
  ];
  assert.deepEqual(agentNeeds('qa', { modes }).map((n) => [n.name, n.where]), [['IMPLEMENT', 'route']]);
  assert.deepEqual(agentNeeds('docs-keeper', { modes }).map((n) => n.where), ['rules']);
  assert.deepEqual(agentNeeds('presenter', { modes }).map((n) => n.where), ['flow']);
  assert.deepEqual(agentNeeds('docs', { modes }), [], 'a part of a hyphenated name is not the agent');
  assert.deepEqual(agentNeeds('develop', { modes }), [], 'a prefix is not the agent');
});

test('pack choices: an agent turned off leaves the render, is listed in agentsOff and comes back on', () => {
  const f = fixture();
  try {
    const result = setPackAgentEnabled({ home: f.home, pack: 'creative', agent: 'designer', enabled: false, policies: [] });
    assert.equal(result.unchanged, false);
    assert.deepEqual(f.config().packChoices, { creative: { agentsOff: ['designer'] } });
    assert.deepEqual(f.config().packs, ['core', 'dev', 'creative'], 'the pack list is untouched');
    const resolved = resolvePackSet(['core', 'dev', 'creative'], { home: f.home });
    assert.ok(!resolved.agents.some((a) => a.name === 'designer'));
    assert.ok(resolved.agents.some((a) => a.name === 'presenter'));
    assert.deepEqual(resolved.agentsOff, [{ pack: 'creative', name: 'designer' }]);
    // The Packs screen sees it off, and dev's agents locked by their modes, core's by the base pack.
    const states = packAgentStates({ home: f.home, policies: [] });
    assert.equal(states.get('creative').get('designer').off, true);
    assert.equal(states.get('creative').get('presenter').lock, null);
    assert.deepEqual(states.get('dev').get('qa').lock, { kind: 'mode', names: ['IMPLEMENT', 'VALIDATE'] });
    assert.equal(states.get('core').get('coordinator').lock.kind, 'core');
    // A second off is a no-op; on again removes the entry.
    assert.equal(setPackAgentEnabled({ home: f.home, pack: 'creative', agent: 'designer', enabled: false, policies: [] }).unchanged, true);
    setPackAgentEnabled({ home: f.home, pack: 'creative', agent: 'designer', enabled: true, policies: [] });
    assert.equal(f.config().packChoices, undefined);
  } finally { f.restore(); }
});

test('pack choices: a preview resolves with the planned config, not the file', () => {
  const f = fixture();
  try {
    const plan = packAgentToggle({ home: f.home, pack: 'creative', agent: 'presenter', enabled: false, policies: [] });
    const planned = withPlannedChoices(plan.config, () => resolvePackSet(['core', 'creative'], { home: f.home }));
    assert.ok(!planned.agents.some((a) => a.name === 'presenter'));
    assert.ok(resolvePackSet(['core', 'creative'], { home: f.home }).agents.some((a) => a.name === 'presenter'), 'nothing was written');
  } finally { f.restore(); }
});

test('pack choices: refusals name the reason (core, policy, the modes that need the agent, unknown)', () => {
  const f = fixture();
  try {
    const refused = (args, code) => assert.throws(() => packAgentToggle({ home: f.home, policies: [], ...args }), (e) => e instanceof PackError && e.code === code);
    refused({ pack: 'core', agent: 'coordinator', enabled: false }, 'agent-core');
    refused({ pack: 'nope', agent: 'x', enabled: false }, 'pack-unknown');
    refused({ pack: 'creative', agent: 'nobody', enabled: false }, 'agent-unknown');
    assert.throws(() => packAgentToggle({ home: f.home, pack: 'dev', agent: 'qa', enabled: false, policies: [] }),
      (e) => e.code === 'agent-needed' && /IMPLEMENT/.test(e.message) && /VALIDATE/.test(e.message) && e.problems.length === 2);
    assert.throws(() => packAgentToggle({ home: f.home, pack: 'creative', agent: 'designer', enabled: false, policies: [{ pack: 'org', policy: { packs: { required: ['creative'] } } }] }),
      (e) => e.code === 'agent-policy' && /org/.test(e.message));
    // Turning on is never refused.
    assert.equal(packAgentToggle({ home: f.home, pack: 'dev', agent: 'qa', enabled: true, policies: [] }).unchanged, true);
  } finally { f.restore(); }
});

test('pack choices: base helpers and agents a mode only names can be turned off; the coordinator and the coach stay', () => {
  const f = fixture();
  try {
    const states = packAgentStates({ home: f.home, policies: [] });
    const free = (pack) => [...states.get(pack)].filter(([, s]) => !s.lock).map(([name]) => name).sort();
    assert.deepEqual(free('core'), ['brain-keeper', 'researcher']);
    assert.deepEqual(free('dev'), ['committer', 'docs-keeper']);
    assert.deepEqual(states.get('dev').get('committer').named, ['RELEASE']);
    const plan = setPackAgentEnabled({ home: f.home, pack: 'dev', agent: 'committer', enabled: false, policies: [] });
    assert.deepEqual(plan.named, ['RELEASE'], 'the preview can say which mode mentions it');
    setPackAgentEnabled({ home: f.home, pack: 'core', agent: 'researcher', enabled: false, policies: [] });
    assert.throws(() => packAgentToggle({ home: f.home, pack: 'core', agent: 'coach', enabled: false, policies: [] }), (e) => e.code === 'agent-core');

    // No mode is lost, the agents leave the roster, and the coordinator is told what to do where one is named.
    withPlannedChoices(f.config(), () => {
      const packs = ['core', 'dev'];
      const resolved = resolvePackSet(packs);
      assert.ok(resolved.modes.some((m) => m.name === 'RELEASE'));
      const { contract } = renderableAgent(resolved.agents.find((a) => a.name === 'coordinator'), { packs, harness: 'copilot' });
      assert.match(contract, /^Off, even where a mode names them: researcher, committer\./m);
      assert.doesNotMatch(contract, /^- (committer|researcher):/m);
      assert.match(contract, /^- brain-keeper:/m);
    });
  } finally { f.restore(); }
});

test('pack choices: turning an agent off barely changes the size of the coordinator', () => {
  const f = fixture();
  try {
    const packs = ['core', 'dev', 'creative'];
    const words = (packChoices) => withPlannedChoices({ packs, packChoices }, () => {
      const coordinator = resolvePackSet(packs).agents.find((a) => a.name === 'coordinator');
      return renderableAgent(coordinator, { packs, harness: 'kiro' }).contract.split(/\s+/).length;
    });
    const all = words({});
    for (const [pack, agent] of [['core', 'brain-keeper'], ['core', 'researcher'], ['dev', 'committer'], ['dev', 'docs-keeper']]) {
      const added = words({ [pack]: { agentsOff: [agent] } }) - all;
      assert.ok(added <= 10, `${agent} off adds ${added} words to a contract with a word limit`);
    }
  } finally { f.restore(); }
});

test('pack choices: with every agent on, the coordinator contract has no line about it', () => {
  assert.equal(agentsOffLine([]), '');
  const f = fixture();
  try {
    const packs = ['core', 'dev'];
    withPlannedChoices({ packs }, () => {
      const coordinator = resolvePackSet(packs).agents.find((a) => a.name === 'coordinator');
      assert.doesNotMatch(renderableAgent(coordinator, { packs, harness: 'kiro' }).contract, /even where a mode names them/);
    });
  } finally { f.restore(); }
});

test('pack choices: cairn pack agent refuses with the reason and exits 1 on the shipped dev pack', () => {
  const home = temporary('choices-cli');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['core', 'dev'] }));
  const run = (...args) => spawnSync(process.execPath, [CLI, 'pack', 'agent', ...args, '--home', home], { encoding: 'utf8', env: { ...process.env, CAIRN_HOME: home } });
  const refused = run('dev', 'qa', 'off');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /mode IMPLEMENT/);
  const dry = run('dev', 'qa', 'on', '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(JSON.parse(dry.stdout).schema, 'cairn.pack-agent/1');
  assert.equal(run('dev', 'qa').status, 1, 'on or off is required');
});
