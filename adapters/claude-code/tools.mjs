import { readFileSync } from 'node:fs';
import { isMcpCapability, ALL_TOOLS, assertCapabilities } from '../capabilities.mjs';
import { requestedServers } from '../../core/mcp/declarations.mjs';
import { parseJson } from '../../core/fs/json.mjs';

// Everything this adapter assumes about Claude Code lives in capabilities.json, with the date it
// was last checked against the official documentation. When Claude Code renames a tool, a hook
// event or a frontmatter field, that file is the single place to edit; the conformance test
// (test/claude-code-adapter.test.mjs) fails when the generator emits anything it does not list.
export const CLAUDE_CODE = Object.freeze(
  parseJson(readFileSync(new URL('./capabilities.json', import.meta.url), 'utf8')),
);

export const PLUGIN_NAME = CLAUDE_CODE.plugin.name;
export const COORDINATOR = 'coordinator';
export const DISPATCH = 'dispatch';
export const DISPATCH_TOOL = CLAUDE_CODE.agents.dispatch.tool;

/** The name Claude Code gives a plugin agent: `<plugin>:<agent>`. */
export const scopedAgent = (name) => `${PLUGIN_NAME}:${name}`;

/** The wildcard entry granting every tool of one MCP server; `bundled` servers ship in the plugin. */
export function mcpToolPattern(server, { bundled }) {
  return bundled ? `mcp__plugin_${PLUGIN_NAME}_${server}__*` : `mcp__${server}__*`;
}

/** Days since the capability list was last verified against the Claude Code documentation. */
export function capabilityAge(now = new Date()) {
  const verified = Date.parse(`${CLAUDE_CODE.verified}T00:00:00Z`);
  const days = Math.floor((now.getTime() - verified) / 86_400_000);
  return { verified: CLAUDE_CODE.verified, days, stale: days > CLAUDE_CODE.reviewAfterDays };
}

/**
 * The `tools` and `disallowedTools` values of one agent file.
 *
 * - Only the coordinator may hold the `dispatch` capability; it becomes `Agent(<allowed types>)`,
 *   so the main-thread coordinator can start the listed roles and nothing else.
 * - Every other agent gets no `Agent` entry and therefore cannot start an agent. An agent that asks
 *   for every tool (`all`, or an empty list) inherits the whole pool, so `Agent` is denied instead.
 * - `Skill` is always granted: an allowlist would otherwise hide the skills the same packs ship.
 *
 * `servers` is the Set of declared MCP server names, `managed` those Cairn writes itself, `bundled`
 * those the plugin ships, `dispatchable` the scoped agent names the coordinator may start.
 */
export function claudeCodeTools(agent, { servers, managed = new Set(), bundled = new Set(), dispatchable = [] }) {
  const isCoordinator = agent.name === COORDINATOR;
  // A specialist asking for `dispatch` renders without it (`cairn lint`: agent-dispatch-specialist).
  const asked = assertCapabilities(agent, { servers });
  const requested = asked.filter((tool) => isCoordinator || tool !== DISPATCH);
  if (asked.length === 0 || asked.includes(ALL_TOOLS)) {
    return { tools: null, disallowedTools: isCoordinator ? null : [DISPATCH_TOOL] };
  }
  const builtIn = requested
    .filter((tool) => tool !== DISPATCH && !isMcpCapability(tool))
    .flatMap((tool) => {
      const mapped = CLAUDE_CODE.tools[tool];
      if (!mapped) throw new Error(`Agent ${agent.name}: capability "${tool}" has no Claude Code mapping`);
      return mapped;
    });
  const mcp = requestedServers(requested)
    // A managed server the plugin does not ship for this harness has no tools to grant here.
    .filter((server) => bundled.has(server) || !managed.has(server))
    .map((server) => mcpToolPattern(server, { bundled: bundled.has(server) }));
  const dispatch = requested.includes(DISPATCH) && dispatchable.length > 0
    ? [`${DISPATCH_TOOL}(${dispatchable.join(', ')})`]
    : [];
  return {
    tools: [...new Set([...dispatch, ...builtIn, ...CLAUDE_CODE.alwaysGranted, ...mcp])],
    disallowedTools: null,
  };
}

/**
 * The `model` value of a tier: the user's mapping for this tool when set (free text: an alias, a
 * full model id or `inherit`), else the shipped alias for the tier. Aliases follow Claude Code's
 * own catalogue, so a new model generation needs no Cairn change.
 */
export function claudeCodeModel(tier, userModel) {
  if (userModel) return userModel;
  return tier ? CLAUDE_CODE.modelTiers[tier] ?? null : null;
}
