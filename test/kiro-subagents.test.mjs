// Kiro custom agents (kiro.dev/docs/custom-agents): every role renders as its own agent JSON with its
// own tools and model; only the coordinator may start sub-agents, and only the roles of its roster.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { kiroAdapter } from '../adapters/kiro/index.mjs';
import { copilotTools, kiroTools } from '../adapters/capabilities.mjs';
import { selectedPackAgents } from '../core/packs.mjs';
import { validateModelsConfig } from '../core/config/models.mjs';

async function render(packs, models) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-kiro-subagents-'));
  try {
    const entries = await kiroAdapter.render({ home: join(root, '.cairn'), packs: new Set(packs), models: validateModelsConfig(models ?? {}) });
    const agents = Object.fromEntries(entries
      .filter(({ name }) => /^file:agents\/cairn-.+\.json$/.test(name ?? ''))
      .map(({ name, content }) => [name.slice('file:agents/cairn-'.length, -'.json'.length), JSON.parse(content)]));
    return { entries, agents };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('kiro: one agent JSON per selected role, no role steering files any more', async () => {
  const packs = ['core', 'dev', 'brain-skill'];
  const { entries, agents } = await render(packs);
  assert.deepEqual(Object.keys(agents).sort(), selectedPackAgents(new Set(packs)).map(({ name }) => name).sort());
  assert.ok(!entries.some(({ name }) => /^file:steering\/cairn-.+\.md$/.test(name ?? '')), 'only steering/cairn.md stays');
  assert.ok(entries.some(({ name }) => name === 'file:steering/cairn.md'));
  for (const [role, agent] of Object.entries(agents)) {
    assert.equal(agent.name, `cairn-${role}`);
    assert.match(agent.prompt, /^<!-- cairn:managed-file -->/, `${role} carries the managed marker`);
    assert.equal(agent.includeMcpJson, true);
  }
});

test('kiro: only the coordinator starts sub-agents, and only the roster roles; specialists are denied', async () => {
  const { agents } = await render(['core', 'dev', 'brain-skill']);
  const subagents = agents.coordinator.tools.filter((tool) => tool.startsWith('subagent/'));
  assert.deepEqual(subagents.sort(), ['brain-keeper', 'coach', 'committer', 'developer', 'docs-keeper', 'planner', 'qa', 'researcher'].map((name) => `subagent/cairn-${name}`));
  assert.ok(!agents.coordinator.tools.includes('*') && !agents.coordinator.tools.includes('@builtin'), 'no wildcard that would let it start any agent');
  assert.deepEqual(agents.coordinator.permissions, { rules: [{ capability: 'subagent', effect: 'allow' }] });
  assert.match(agents.coordinator.prompt, /Kiro agent named `cairn-<role>`/);
  // The hand-off tools of the Kiro CLI and of Kiro Crew are named, results are not polled, and doing the
  // role's work yourself is allowed only when no sub-agent tool exists (not when one tool name is missing).
  for (const tool of ['`subagent`', '`invoke_sub_agent`', '`spawn_run`']) assert.ok(agents.coordinator.prompt.includes(tool), tool);
  assert.match(agents.coordinator.prompt, /do not poll/);
  assert.match(agents.coordinator.prompt, /Only with no sub-agent tool, say so and apply the role's contract yourself\./);
  assert.doesNotMatch(agents.coordinator.prompt, /When a role is not available/);
  assert.match(agents.coordinator.prompt, /Dispatch gate: [^\n]*at most 5 read, search or run calls/);
  for (const [role, agent] of Object.entries(agents).filter(([role]) => role !== 'coordinator')) {
    assert.ok(!agent.tools.some((tool) => tool.startsWith('subagent')), `${role} cannot start agents`);
    assert.deepEqual(agent.permissions, { rules: [{ capability: 'subagent', effect: 'deny' }] }, role);
    assert.match(agent.welcomeMessage, /pick cairn-coordinator instead/, `${role} points back to the coordinator when picked by hand`);
  }
  assert.equal(agents.coordinator.welcomeMessage, undefined);
  assert.deepEqual(agents.planner.tools, ['read']);
  assert.deepEqual(agents.developer.tools, ['read', 'write', 'shell']);
  assert.deepEqual(agents['brain-keeper'].tools, ['read', 'write', 'shell', '@cairn']);
  assert.deepEqual(agents.researcher.tools, ['read', 'web']);
});

test('kiro: each role gets the model of its own tier, its own model, or none', async () => {
  const { agents } = await render(['core', 'dev'], {
    tierOverrides: { qa: 'deep' },
    modelMappings: { kiro: { light: 'small-x', deep: ['strong-x', 'medium-x'] } },
    available: { kiro: ['small-x', 'medium-x'] },
    agentModels: { committer: { kiro: 'own-x' } },
  });
  assert.equal(agents['docs-keeper'].model, 'small-x');
  assert.equal(agents.planner.model, 'medium-x', 'strong-x is not offered');
  assert.equal(agents.qa.model, 'medium-x', 'tier override reaches Kiro');
  assert.equal(agents.committer.model, 'own-x', 'own model beats the light tier');
  assert.equal(agents.developer.model, undefined, 'standard is not mapped: Kiro default');
});

test('a pack agent asking for dispatch still renders, without starting agents (Kiro and Copilot)', () => {
  const servers = new Set(['cairn']);
  const agent = { name: 'lead', tools: ['read', 'dispatch'] };
  assert.deepEqual(kiroTools(agent, { servers, dispatchable: ['cairn-reviewer'] }), ['read']);
  assert.deepEqual(kiroTools({ name: 'lead', tools: ['dispatch'] }, { servers, dispatchable: ['cairn-reviewer'] }), []);
  assert.ok(!copilotTools(agent, { servers }).includes('task'));
  assert.deepEqual(copilotTools({ name: 'lead', tools: ['dispatch'] }, { servers }), []);
  assert.ok(kiroTools({ name: 'coordinator', tools: ['read', 'dispatch'] }, { servers, dispatchable: ['cairn-reviewer'] }).includes('subagent/cairn-reviewer'));
  assert.ok(copilotTools({ name: 'coordinator', tools: ['read', 'dispatch'] }, { servers }).includes('task'));
});
