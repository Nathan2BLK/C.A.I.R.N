import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { packAgents, selectedPackAgents } from '../core/packs.mjs';
import { packSkills } from '../adapters/skills.mjs';
import { EXAMPLE_ORG, useExamplePacks } from './support/example-packs.mjs';

// The mocks show the neutral fixture organisation pack, so read packs from the example root.
useExamplePacks();

// Every hub UI mock fixture must name only agents and skills that a real shipped pack still
// contributes, so the sample data cannot silently drift from a pack refactor.
const repository = fileURLToPath(new URL('../', import.meta.url));
const mockRoot = join(repository, 'hub', 'ui', 'mock');

function readMock(path) {
  return JSON.parse(readFileSync(join(mockRoot, path), 'utf8'));
}

// Shipped skills of one pack, by name (a plain Set, not caring which install path wins).
function skillNames(pack) {
  return new Set(packSkills(pack).map(({ name }) => name));
}

test('hub mock agents.json: every agent and skill it lists is a real shipped one for its pack', () => {
  const { data } = readMock('agents.json');
  const agents = selectedPackAgents(data.packs);
  for (const agent of data.agents) {
    const real = agents.find((candidate) => candidate.name === agent.name);
    assert.ok(real, `agents.json names agent "${agent.name}" (pack ${agent.pack}), which no selected pack (${data.packs.join(', ')}) ships`);
    assert.equal(real.pack, agent.pack, `agent "${agent.name}" is shipped by pack "${real.pack}", not "${agent.pack}" as the mock claims`);
  }
  for (const skill of data.skills) {
    assert.ok(skillNames(skill.pack).has(skill.name), `agents.json names skill "${skill.name}" (pack ${skill.pack}), which that pack does not ship`);
  }
});

const AGENT_PATH = /\/agents\/([a-z0-9-]+)\.agent\.md$/;
const STEERING_PATH = /\/steering\/cairn-([a-z0-9-]+)\.md$/;
const SKILL_PATH = /\/skills\/([a-z0-9-]+)\/SKILL\.md$/;

function namesIn(paths) {
  const agents = new Set();
  const skills = new Set();
  for (const path of paths) {
    const agentMatch = AGENT_PATH.exec(path) ?? STEERING_PATH.exec(path);
    if (agentMatch) agents.add(agentMatch[1]);
    const skillMatch = SKILL_PATH.exec(path);
    if (skillMatch) skills.add(skillMatch[1]);
  }
  return { agents, skills };
}

test('hub mock pack-enable.json: every path it would create names a real shipped agent or skill', () => {
  const { data } = readMock(join('actions', 'pack-enable.json'));
  const { plan } = data.preview;
  const planPaths = plan.install.changed.map(({ path }) => path);
  const resultPaths = data.result.install.changed;
  const shipped = selectedPackAgents(plan.packs);
  const shippedSkills = new Set(plan.packs.flatMap((pack) => [...skillNames(pack)]));
  for (const paths of [planPaths, resultPaths]) {
    const { agents, skills } = namesIn(paths);
    for (const name of agents) assert.ok(shipped.some((candidate) => candidate.name === name), `pack-enable.json names agent "${name}", which no pack in ${plan.packs.join(', ')} ships`);
    for (const name of skills) assert.ok(shippedSkills.has(name), `pack-enable.json names skill "${name}", which no pack in ${plan.packs.join(', ')} ships`);
  }
});

test('hub mock: agent-coach, presentation and other removed organisation names are gone', () => {
  const removed = ['agent-coach', 'developer-isolated', 'inference', 'knowledge-curator', 'project-scout', 'repo-hygiene', 'presentation', 'jira-triage', 'confluence-page'];
  const agentsText = readFileSync(join(mockRoot, 'agents.json'), 'utf8');
  const packEnableText = readFileSync(join(mockRoot, 'actions', 'pack-enable.json'), 'utf8');
  for (const name of removed) {
    assert.doesNotMatch(agentsText, new RegExp(`"${name}"`), `agents.json still names removed "${name}"`);
    assert.doesNotMatch(packEnableText, new RegExp(`${name}`), `pack-enable.json still names removed "${name}"`);
  }
  // The real shipped names are checked above.
  assert.ok(packAgents(EXAMPLE_ORG).every((agent) => agent.name !== 'agent-coach'));
});
