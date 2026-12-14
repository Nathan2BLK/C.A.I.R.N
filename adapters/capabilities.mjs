import { MCP_CAPABILITY, requestedServers } from '../core/mcp/declarations.mjs';

// The neutral tool vocabulary agents use in `tools`, and how each harness renders it. Every
// capability must map; an unknown one throws, so `cairn check` reports render-failed instead of
// the adapter dropping it (a dropped capability silently narrows or widens what an agent can do).
//
// - `mcp:<server>` grants one declared MCP server (see core/mcp/declarations.mjs).
// - `cairn` is shell limited to the cairn CLI plus `mcp:cairn`.
// - `all` (alone) means unrestricted on purpose; an empty list is a lint warning, not a synonym.
export const ALL_TOOLS = 'all';

const COPILOT = Object.freeze({
  read: ['read'],
  search: ['search'],
  edit: ['edit'],
  run: ['execute'],
  execute: ['execute'],
  cairn: ['execute'],
  dispatch: ['task'],
  'edit-brain': ['edit'],
  'edit-docs': ['edit'],
  web: ['web'],
  todo: ['todo'],
});

export const CAPABILITIES = Object.freeze(Object.keys(COPILOT));

export const isMcpCapability = (tool) => MCP_CAPABILITY.test(String(tool));
export const isKnownCapability = (tool) => CAPABILITIES.includes(tool) || isMcpCapability(tool) || tool === ALL_TOOLS;

/**
 * Throws on the first capability no harness can render, and on an `mcp:<server>` (or `cairn`) whose
 * server no available pack declares: rendering it would grant a server nobody configured or checks.
 * `servers` is the Set of available server names (core declarations plus enabled packs).
 */
export function assertCapabilities(agent, { servers } = {}) {
  if (!(servers instanceof Set)) throw new Error('assertCapabilities needs the available MCP server names');
  const tools = Array.isArray(agent.tools) ? agent.tools : [];
  const unknown = tools.filter((tool) => !isKnownCapability(tool));
  if (unknown.length > 0) throw new Error(`Agent ${agent.name} requests unknown capabilit${unknown.length > 1 ? 'ies' : 'y'} ${unknown.map((tool) => `"${tool}"`).join(', ')}`);
  if (tools.includes(ALL_TOOLS) && tools.length > 1) throw new Error(`Agent ${agent.name} combines "all" with other capabilities`);
  const undeclared = requestedServers(tools).filter((server) => !servers.has(server));
  if (undeclared.length > 0) throw new Error(`Agent ${agent.name} requests MCP server${undeclared.length > 1 ? 's' : ''} ${undeclared.map((server) => `"${server}"`).join(', ')} that no available pack declares`);
  return tools;
}

/**
 * The Copilot/VS Code `tools:` allowlist, or null for no `tools:` line (every tool). Built-in tools
 * first in request order, then one `<server>/*` entry per MCP server.
 */
export function copilotTools(agent, options) {
  const asked = assertCapabilities(agent, options);
  if (asked.length === 0 || asked.includes(ALL_TOOLS)) return null;
  // Only the coordinator starts agents: a specialist's `dispatch` is left out (agent-dispatch-specialist).
  const tools = agent.name === 'coordinator' ? asked : asked.filter((tool) => tool !== 'dispatch');
  const builtIn = tools.filter((tool) => !isMcpCapability(tool)).flatMap((tool) => COPILOT[tool]);
  const servers = requestedServers(tools).map((server) => `${server}/*`);
  return [...new Set(builtIn), ...servers];
}

// Kiro custom agent `tools` selectors (kiro.dev/docs/custom-agents/configuration-reference, checked
// 2026-12-11): built-in categories `read`, `write`, `shell`, `web`, one MCP server as `@<server>`,
// one built-in tool as `@builtin/<tool>`, and `subagent/<agent>` for one dispatchable agent.
const KIRO = Object.freeze({
  read: ['read'],
  search: ['read'],
  edit: ['write'],
  run: ['shell'],
  execute: ['shell'],
  cairn: ['shell'],
  dispatch: [],
  'edit-brain': ['write'],
  'edit-docs': ['write'],
  web: ['web'],
  todo: ['@builtin/todo_list'],
});

/**
 * The Kiro `tools` list of one agent. `dispatch` becomes one `subagent/<name>` entry per role the
 * coordinator may start (`dispatchable`, already prefixed), so it can start those and nothing else;
 * every other agent gets no subagent entry, even when it asks for `dispatch`. An agent asking for every tool gets `*`.
 */
export function kiroTools(agent, { servers, dispatchable = [] }) {
  const tools = assertCapabilities(agent, { servers });
  // Only the coordinator starts agents. A specialist that asks for `dispatch` (often an agent of an
  // added pack) still renders, without it: `cairn lint` reports `agent-dispatch-specialist`.
  const coordinator = agent.name === 'coordinator';
  if (tools.length === 0 || tools.includes(ALL_TOOLS)) return ['*'];
  const builtIn = tools.filter((tool) => !isMcpCapability(tool)).flatMap((tool) => KIRO[tool]);
  const mcp = requestedServers(tools).map((server) => `@${server}`);
  const subagents = coordinator && tools.includes('dispatch') ? dispatchable.map((name) => `subagent/${name}`) : [];
  return [...new Set([...builtIn, ...mcp, ...subagents])];
}
