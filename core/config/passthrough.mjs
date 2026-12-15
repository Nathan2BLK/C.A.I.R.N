import { findSecretCategory } from '../brain/secrets.mjs';
import { readUserConfig } from './user-config.mjs';

// Tool passthrough: native options of a tool that Cairn does not model, set per tool and per agent in
// the `passthrough` block of ~/.cairn/config.json, merged into what each adapter writes and kept on
// every re-render. Owner principle: Cairn never limits the tool. Cairn only refuses the keys it owns
// (the agent's identity, its dispatch allowlists, its managed marker): each refusal is reported by
// `cairn install --dry-run` (`passthrough.refused`, and a `passthrough-refused` warning), never dropped.
//
//   "passthrough": {
//     "claude-code": { "allow": ["model"], "agents": { "*": { "color": "blue" }, "qa": { "effort": "high" } } },
//     "kiro": { "agents": { "*": { "includePowers": true } }, "mcp": { "cairn": { "timeout": 120000 } } },
//     "copilot": { "agents": { ... } }, "vscode": { "agents": { ... } }
//   }
//
// `*` applies to every agent; a role's own entry wins over it. `allow` may only list "model": the
// model is Cairn's (tiers, `cairn team model`) unless the user explicitly hands it to passthrough.
// VS Code reads the agent files the Copilot adapter writes (~/.copilot/agents), so `vscode` keys are
// merged into those files after the `copilot` ones; a key both set to different values is refused.
// Kiro also takes `mcp`: native fields of a Cairn-managed MCP server entry in ~/.kiro/settings/mcp.json
// (disabled, autoApprove, disabledTools, timeout, env with ${VAR} references...), keyed by server name.
// Kiro CLI 2.x agent fields that CLI V3 and IDE 1.0 ignore (toolsSettings) or that make V3 skip the
// whole profile (allowedTools) are refused with the V3 field to use instead.

export const PASSTHROUGH_TOOLS = Object.freeze(['claude-code', 'copilot', 'kiro', 'vscode']);
export const ALL_AGENTS = '*';
const ALLOWABLE = Object.freeze(['model']);
const MARKER = 'cairn:managed-file';
const AGENT = /^[a-z][a-z0-9-]{0,63}$/;
// Keys are written as YAML frontmatter keys or JSON keys: a plain identifier keeps both safe.
const KEY = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const FORBIDDEN_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_VALUE_BYTES = 8192;

// The keys Cairn writes and owns, per tool, and why a passthrough may not set them.
const IDENTITY = 'Cairn names the agent; renaming it breaks dispatch and the roster';
const DESCRIPTION = 'Cairn writes the role description the coordinator routes on';
const TOOLS = 'Cairn renders the tool allowlist from the pack (MCP servers, dispatch); replacing it breaks dispatch';
const MODEL = 'Cairn sets the model from tiers (cairn team model); add "model" to allow to hand it over';
const LEGACY_KIRO = 'a Kiro CLI 2.x field that CLI V3 and IDE 1.0 ignore';
const COPILOT_OWNED = Object.freeze({
  name: IDENTITY, description: DESCRIPTION, tools: TOOLS, 'user-invocable': 'Cairn offers only the coordinator in the picker; specialists are dispatched', model: MODEL,
});
export const OWNED_KEYS = Object.freeze({
  'claude-code': Object.freeze({
    name: IDENTITY, description: DESCRIPTION, tools: TOOLS, disallowedTools: TOOLS, model: MODEL,
  }),
  copilot: COPILOT_OWNED,
  vscode: COPILOT_OWNED,
  kiro: Object.freeze({
    name: IDENTITY,
    description: DESCRIPTION,
    prompt: 'Cairn writes the role contract and its managed marker',
    tools: TOOLS,
    permissions: 'Cairn denies the subagent capability to every specialist; replacing the rules breaks dispatch',
    resources: 'Cairn loads its rules and every skill through resources; replacing them hides both',
    model: MODEL,
    toolsSettings: `${LEGACY_KIRO}; use permissions rules (they are Cairn's for subagent, so ask for a pack change) or ~/.kiro/settings/permissions.yaml`,
    allowedTools: `${LEGACY_KIRO}, and Kiro V3 skips a profile that relies on it; ~/.kiro/settings/permissions.yaml allows tools without prompts`,
    toolAliases: `${LEGACY_KIRO}`,
    keyboardShortcut: `${LEGACY_KIRO}; use /agent swap in the Kiro CLI`,
  }),
});

// MCP entry fields Cairn owns in a managed server: how the server starts is the pack declaration's.
const MCP_OWNED = Object.freeze({
  command: 'Cairn starts its managed server from the pack declaration',
  args: 'Cairn starts its managed server from the pack declaration',
  url: 'Cairn starts its managed server from the pack declaration',
  type: 'Cairn starts its managed server from the pack declaration',
});
export const MCP_PASSTHROUGH_TOOLS = Object.freeze(['kiro']);
// Kiro CLI settings (~/.kiro/settings/cli.json, flat dotted keys: kiro.dev/docs/reference/settings) a
// passthrough may set, e.g. "chat.defaultAgent": "cairn-coordinator". Cairn writes V3 agent and hook
// files, so an engine other than v3 is refused: V2 reads none of Cairn's permissions and skips its agents.
export const SETTINGS_PASSTHROUGH_TOOLS = Object.freeze(['kiro']);
const SETTING = /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+){0,4}$/;
const SETTING_RULES = Object.freeze({
  'chat.agentEngine': (value) => (value === 'v3' ? null : 'Cairn writes Kiro V3 agents and hooks; another engine ignores their permissions and hooks'),
  'acp.agentEngine': (value) => (value === 'v3' ? null : 'Cairn writes Kiro V3 agents and hooks; another engine ignores their permissions and hooks'),
});
const SERVER = /^[A-Za-z0-9._/-]{1,64}$/;

const isPlainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const invalid = (message) => { throw new Error(`passthrough: ${message}`); };

function checkValue(value, label) {
  let text;
  try { text = JSON.stringify(value); } catch { text = undefined; }
  if (text === undefined) invalid(`${label} must be a JSON value`);
  if (Buffer.byteLength(text) > MAX_VALUE_BYTES) invalid(`${label} is over ${MAX_VALUE_BYTES} bytes`);
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (isPlainObject(node)) {
      for (const [key, child] of Object.entries(node)) {
        if (FORBIDDEN_NAMES.has(key)) invalid(`${label} uses the reserved key "${key}"`);
        walk(child);
      }
    } else if (typeof node === 'number' && !Number.isFinite(node)) invalid(`${label} must be a JSON value`);
  };
  walk(value);
}

/** Throws on a passthrough block that is not the documented shape; returns true otherwise. */
export function validatePassthrough(value) {
  if (!isPlainObject(value)) invalid('must be an object keyed by tool');
  for (const [tool, block] of Object.entries(value)) {
    if (!PASSTHROUGH_TOOLS.includes(tool)) invalid(`unknown tool "${tool}" (expected ${PASSTHROUGH_TOOLS.join(', ')})`);
    if (!isPlainObject(block)) invalid(`${tool} must be an object`);
    for (const key of Object.keys(block)) {
      const keys = MCP_PASSTHROUGH_TOOLS.includes(tool) ? ['agents', 'allow', 'mcp', 'settings'] : ['agents', 'allow'];
      if (!keys.includes(key)) invalid(`${tool}: unknown key "${key}" (expected ${keys.join(', ')})`);
    }
    if (block.settings !== undefined) {
      if (!SETTINGS_PASSTHROUGH_TOOLS.includes(tool) || !isPlainObject(block.settings)) invalid(`${tool}.settings must be an object keyed by setting name`);
      for (const [key, option] of Object.entries(block.settings)) {
        if (key.length > 128 || !SETTING.test(key) || key.split('.').some((part) => FORBIDDEN_NAMES.has(part))) invalid(`${tool}.settings: "${key}" is not a setting name`);
        checkValue(option, `${tool}.settings.${key}`);
      }
    }
    if (block.mcp !== undefined) {
      if (!isPlainObject(block.mcp)) invalid(`${tool}.mcp must be an object keyed by MCP server name`);
      for (const [server, fields] of Object.entries(block.mcp)) {
        if (!SERVER.test(server) || FORBIDDEN_NAMES.has(server)) invalid(`${tool}.mcp: "${server}" is not a server name`);
        if (!isPlainObject(fields)) invalid(`${tool}.mcp.${server} must be an object of MCP entry fields`);
        for (const [key, option] of Object.entries(fields)) {
          if (!KEY.test(key) || FORBIDDEN_NAMES.has(key)) invalid(`${tool}.mcp.${server}: "${key}" is not a valid field name`);
          checkValue(option, `${tool}.mcp.${server}.${key}`);
        }
      }
    }
    if (block.allow !== undefined && (!Array.isArray(block.allow) || block.allow.some((key) => !ALLOWABLE.includes(key)))) {
      invalid(`${tool}.allow must be a list of ${ALLOWABLE.join(', ')}`);
    }
    if (block.agents === undefined) continue;
    if (!isPlainObject(block.agents)) invalid(`${tool}.agents must be an object keyed by role or *`);
    for (const [agent, options] of Object.entries(block.agents)) {
      if (agent !== ALL_AGENTS && !AGENT.test(agent)) invalid(`${tool}.agents: "${agent}" is not a role name or *`);
      if (!isPlainObject(options)) invalid(`${tool}.agents.${agent} must be an object of native options`);
      for (const [key, option] of Object.entries(options)) {
        if (!KEY.test(key) || FORBIDDEN_NAMES.has(key)) invalid(`${tool}.agents.${agent}: "${key}" is not a valid option name`);
        checkValue(option, `${tool}.agents.${agent}.${key}`);
      }
    }
  }
  return true;
}

/** The `passthrough` block of the user config, validated; `{}` when unset. */
export function readPassthrough({ home, env } = {}) {
  const value = readUserConfig({ home, env }).passthrough;
  if (value === undefined || value === null) return {};
  validatePassthrough(value);
  return value;
}

const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)));

// The options of one agent for one tool, each with the entry it came from (`*` or the role).
function layer(config, tool, agent) {
  const agents = config?.[tool]?.agents ?? {};
  const out = {};
  for (const source of [ALL_AGENTS, agent]) {
    for (const [key, value] of Object.entries(agents[source] ?? {})) out[key] = { value, source };
  }
  return out;
}

function refusal(tool, key, value, allow) {
  if (JSON.stringify(value).includes(MARKER)) return `the value carries the Cairn marker (${MARKER})`;
  if (key === 'model' && allow.includes('model')) return null;
  return OWNED_KEYS[tool]?.[key] ?? null;
}

/**
 * What a passthrough block adds to one agent file of a tool: `set` (sorted, so renders stay
 * byte-identical) and `refused` ([{tool, agent, key, reason}], `agent` being the entry that set it:
 * the role or `*`). `tools` lists the passthrough tools merged
 * into that file, in order (Copilot files carry `copilot` then `vscode`).
 */
export function agentPassthrough(config, tools, agent) {
  const set = {};
  const origin = {};
  const refused = [];
  for (const tool of tools) {
    const allow = config?.[tool]?.allow ?? [];
    for (const [key, { value, source }] of Object.entries(layer(config, tool, agent))) {
      const reason = refusal(tool, key, value, allow);
      if (reason) { refused.push({ tool, agent: source, key, reason }); continue; }
      if (key in set && JSON.stringify(set[key]) !== JSON.stringify(value)) {
        refused.push({ tool, agent: source, key, reason: `conflicts with the ${origin[key]} passthrough value for the same file` });
        continue;
      }
      set[key] = value;
      origin[key] = tool;
    }
  }
  return { set: sorted(set), refused };
}

/**
 * What a passthrough block adds to one managed MCP server entry of a tool (only Kiro takes them):
 * `set` (sorted) and `refused` ([{tool, server, key, reason}]). How the server starts stays Cairn's,
 * and a value that looks like a credential is refused: write `${VAR}` and let the tool expand it.
 */
export function mcpPassthrough(config, tool, server) {
  const set = {};
  const refused = [];
  for (const [key, value] of Object.entries(config?.[tool]?.mcp?.[server] ?? {})) {
    const text = JSON.stringify(value);
    const secret = findSecretCategory(text);
    const reason = text.includes(MARKER) ? `the value carries the Cairn marker (${MARKER})`
      : MCP_OWNED[key] ?? (secret ? `the value looks like a ${secret}; write a \${VARIABLE} reference that ${tool} expands instead` : null);
    if (reason) refused.push({ tool, server, key, reason });
    else set[key] = value;
  }
  return { set: sorted(set), refused };
}

/**
 * The tool settings a passthrough block writes (only Kiro takes them): `set` (sorted) and `refused`
 * ([{tool, key, reason}]).
 */
export function settingsPassthrough(config, tool) {
  const set = {};
  const refused = [];
  for (const [key, value] of Object.entries(config?.[tool]?.settings ?? {})) {
    const text = JSON.stringify(value);
    const secret = findSecretCategory(text);
    const reason = text.includes(MARKER) ? `the value carries the Cairn marker (${MARKER})`
      : SETTING_RULES[key]?.(value) ?? (secret ? `the value looks like a ${secret}; settings are written in clear` : null);
    if (reason) refused.push({ tool, key, reason });
    else set[key] = value;
  }
  return { set: sorted(set), refused };
}

/** Frontmatter lines for Markdown agent files: JSON values are valid YAML flow values. */
export function frontmatterLines(set) {
  return Object.entries(set).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
}

// Which passthrough tools land in each adapter's agent files: VS Code uses the Copilot files.
export const FILE_TOOLS = Object.freeze({ 'claude-code': ['claude-code'], copilot: ['copilot', 'vscode'], kiro: ['kiro'] });

/**
 * The passthrough report of an install: for every rendered agent of every tool, the keys applied and
 * refused; and the roles the block names that no enabled pack renders (`unknownAgents`, never silent).
 * `agents` is the list of rendered role names; `servers`, when given, the managed MCP servers the
 * tool gets (a `mcp` entry naming another is listed in `unknownAgents` with its `server`).
 */
export function passthroughReport(config, agents, { servers = null } = {}) {
  const applied = [];
  const refused = [];
  const unknownAgents = [];
  const known = new Set(agents);
  for (const [file, tools] of Object.entries(FILE_TOOLS)) {
    for (const agent of agents) {
      const result = agentPassthrough(config, tools, agent);
      if (Object.keys(result.set).length > 0) applied.push({ file, agent, keys: Object.keys(result.set) });
      for (const entry of result.refused) {
        // A refused `*` entry is listed once, not once per agent.
        if (!refused.some((seen) => seen.tool === entry.tool && seen.agent === entry.agent && seen.key === entry.key)) refused.push(entry);
      }
    }
  }
  for (const tool of PASSTHROUGH_TOOLS) {
    for (const agent of Object.keys(config?.[tool]?.agents ?? {})) {
      if (agent !== ALL_AGENTS && !known.has(agent)) unknownAgents.push({ tool, agent });
    }
  }
  const mcp = [];
  for (const tool of MCP_PASSTHROUGH_TOOLS) {
    for (const server of Object.keys(config?.[tool]?.mcp ?? {})) {
      if (servers && !servers.includes(server)) unknownAgents.push({ tool, agent: `mcp.${server}`, server });
      const result = mcpPassthrough(config, tool, server);
      if (Object.keys(result.set).length > 0) mcp.push({ tool, server, keys: Object.keys(result.set) });
      refused.push(...result.refused.map(({ server: name, ...entry }) => ({ ...entry, agent: `mcp.${name}` })));
    }
  }
  const settings = [];
  for (const tool of SETTINGS_PASSTHROUGH_TOOLS) {
    const result = settingsPassthrough(config, tool);
    if (Object.keys(result.set).length > 0) settings.push({ tool, keys: Object.keys(result.set) });
    refused.push(...result.refused.map((entry) => ({ ...entry, agent: 'settings' })));
  }
  return { applied, refused, unknownAgents, mcp, settings };
}
