// `cairn team graph`: the team as the tools render it. The coordinator, the roles it may dispatch to
// (roster roles, roles hidden from the roster but dispatchable by name, and the harness agents each
// tool allows), each role's effective tier, the model each tool resolves for it, and the pack that
// brought it. Read-only: the same functions the adapters render from, nothing is written.
import { claudeCodeModel } from '../../adapters/claude-code/tools.mjs';
import { MODEL_TOOLS, effectiveTier, readModelsConfig, resolveModel } from '../config/models.mjs';
import { withPackModels } from '../config/pack-models.mjs';
import { idMaker } from '../diagram/render.mjs';
import { installPackNames, resolvePackSet, selectedPackAgents, selectedPackModels } from '../packs.mjs';
import { ROSTER_HARNESSES } from './builtins.mjs';
import { COORDINATOR, dispatchableRoles, rosterNames } from './roster.mjs';

export const TEAM_GRAPH_SCHEMA = 'cairn.team-graph/1';

/**
 * @param {{home?: string, packs?: string[]}} options `packs` defaults to the install selection of `home`.
 * @returns {{schema, coordinator: object|null, roles: object[], harnessAgents: object[], edges: object[],
 *   packs: {loaded: string[], skipped: Array<{pack, rules}>}, tools: string[]}}
 */
export function teamGraph({ home, packs } = {}) {
  const names = packs ?? installPackNames({ home });
  const resolved = resolvePackSet(names, { home });
  const agents = selectedPackAgents(names);
  const userModels = readModelsConfig({ home });
  const rendered = withPackModels(userModels, selectedPackModels(names));
  const describe = (agent) => {
    const tier = effectiveTier(agent.name, agent.tier, userModels);
    const models = {};
    const sources = {};
    for (const tool of MODEL_TOOLS) {
      const result = resolveModel(tool, agent.name, tier, rendered);
      // Claude Code has no per-agent "tool default": without a mapping the adapter renders the tier's alias.
      models[tool] = tool === 'claude-code' && !result.model ? claudeCodeModel(tier, null) : result.model;
      sources[tool] = result.model ? result.source : tool === 'claude-code' && models[tool] ? 'alias' : 'tool-default';
    }
    return { name: agent.name, pack: agent.pack, tier: tier ?? null, defaultTier: agent.tier ?? null, models, sources, listed: agent.roster !== false };
  };
  const coordinatorAgent = agents.find(({ name }) => name === COORDINATOR) ?? null;
  // Roles are the same on every tool; only the harness agents differ, so they carry their tools.
  const roleNames = dispatchableRoles({ packs: names, harness: ROSTER_HARNESSES[0] });
  const roles = roleNames.map((name) => describe(agents.find((agent) => agent.name === name)));
  const harness = new Map();
  for (const tool of ROSTER_HARNESSES) {
    for (const name of rosterNames({ packs: names, harness: tool }).builtins) {
      if (!harness.has(name)) harness.set(name, { name, tools: [] });
      harness.get(name).tools.push(tool);
    }
  }
  const harnessAgents = [...harness.values()];
  const edges = coordinatorAgent
    ? [...roles.map(({ name }) => ({ from: COORDINATOR, to: name, kind: 'dispatch' })),
      ...harnessAgents.map(({ name, tools }) => ({ from: COORDINATOR, to: name, kind: 'harness', tools }))]
    : [];
  return {
    schema: TEAM_GRAPH_SCHEMA,
    coordinator: coordinatorAgent ? describe(coordinatorAgent) : null,
    roles,
    harnessAgents,
    edges,
    packs: { loaded: resolved.loaded, skipped: resolved.skipped.map(({ pack, rules }) => ({ pack, rules })) },
    tools: [...MODEL_TOOLS],
  };
}

const TOOL_SHORT = { copilot: 'Copilot', kiro: 'Kiro', 'claude-code': 'Claude' };
const modelLine = (role) => Object.entries(role.models).map(([tool, model]) => `${TOOL_SHORT[tool] ?? tool}: ${model ?? 'default'}`).join(', ');

/** The team graph as the diagram model of core/diagram/render.mjs: one group per pack. */
export function teamDiagram(graph) {
  const nodeId = idMaker('node');
  const groupId = idMaker('group');
  const members = [graph.coordinator, ...graph.roles].filter(Boolean);
  const packs = [...new Set(members.map(({ pack }) => pack))];
  const groups = packs.map((pack) => ({ id: groupId(pack), label: `pack ${pack}` }));
  const nodes = members.map((role) => ({
    id: nodeId(role.name),
    label: `${role.name}${role.listed ? '' : ' (by name only)'}`,
    lines: [`tier: ${role.tier ?? 'none'}`, modelLine(role)],
    group: groupId(role.pack),
    shape: role.name === COORDINATOR ? 'coordinator' : 'box',
  }));
  if (graph.harnessAgents.length > 0) groups.push({ id: groupId('harness agents'), label: 'harness agents (per tool)' });
  for (const agent of graph.harnessAgents) {
    nodes.push({ id: nodeId(`harness:${agent.name}`), label: agent.name, lines: [agent.tools.join(', ')], group: groupId('harness agents'), shape: 'note' });
  }
  const edges = graph.edges.map((edge) => ({
    from: nodeId(edge.from),
    to: nodeId(edge.kind === 'harness' ? `harness:${edge.to}` : edge.to),
    ...(edge.kind === 'harness' ? { style: 'dashed' } : {}),
  }));
  return { title: 'Cairn team', direction: 'LR', groups, nodes, edges };
}
