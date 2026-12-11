// Kiro conformance (`cairn check`, and the tests): what Cairn renders for Kiro must leave no doubt that
// the coordinator can start every Cairn role, those of added packs included, and that the files use
// the documented Kiro formats (kiro.dev/docs/custom-agents/configuration-reference, kiro.dev/docs/hooks).
// Pure function of the rendered entries: no Kiro install is needed.

const AGENT_FILE = /^file:agents\/(.+)\.json$/;
const COORDINATOR = 'cairn-coordinator';

// Fields of a Kiro V3 agent profile (CLI V3 / IDE 1.0); the CLI 2.x legacy ones are refused because
// V3 ignores them (toolsSettings) or skips the profile (allowedTools without permissions).
export const KIRO_AGENT_FIELDS = Object.freeze([
  'name', 'description', 'prompt', 'mcpServers', 'includeMcpJson', 'includePowers', 'tools', 'excludedTools',
  'resources', 'hooks', 'model', 'welcomeMessage', 'permissions',
]);
export const KIRO_LEGACY_FIELDS = Object.freeze(['toolsSettings', 'allowedTools', 'toolAliases', 'keyboardShortcut']);
export const KIRO_CAPABILITIES = Object.freeze([
  'fs_read', 'fs_write', 'shell', 'web_fetch', 'web_search', 'mcp', 'subagent', 'skill', 'power', 'context',
  'diagnostics', 'sandbox_network', 'all', 'builtin', 'filesystem',
]);
export const KIRO_HOOK_TRIGGERS_KNOWN = Object.freeze([
  'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'PreCompact', 'PostCompact', 'PermissionRequest',
]);
// Selectors that let an agent start any sub-agent, whatever its `subagent/<name>` list says.
const OPEN_SELECTORS = ['*', '@builtin', 'subagent'];

/**
 * Findings for the Kiro entries of one render (adapter entries: `{ name, content }`). Rules:
 * kiro-coordinator-missing, kiro-dispatch-unknown (a `subagent/` target without an agent file),
 * kiro-dispatch-unreachable (a Cairn agent the coordinator cannot start), kiro-dispatch-open (a
 * selector that would start any agent), kiro-specialist-dispatch (a specialist allowed to start agents),
 * kiro-agent-field, kiro-agent-name, kiro-agent-resources, kiro-permission, kiro-hooks.
 */
export function kiroConformance(entries) {
  const findings = [];
  const add = (rule, file, message, severity = 'error') => findings.push({ check: 'kiro', rule, severity, file, message });
  const agents = new Map();
  for (const { name, content } of entries ?? []) {
    const match = AGENT_FILE.exec(name ?? '');
    if (!match) continue;
    try {
      agents.set(match[1], JSON.parse(content));
    } catch (error) {
      add('kiro-agent-field', `agents/${match[1]}.json`, `Not valid JSON: ${error.message}`);
    }
  }
  if (agents.size === 0) return findings;
  for (const [file, agent] of agents) {
    const path = `agents/${file}.json`;
    if (agent.name !== file) add('kiro-agent-name', path, `Agent name "${agent.name}" differs from its file name; Kiro starts sub-agents by name.`);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(String(agent.name))) add('kiro-agent-name', path, `Agent name "${agent.name}" is not lowercase kebab-case.`);
    for (const key of Object.keys(agent)) {
      if (KIRO_LEGACY_FIELDS.includes(key)) add('kiro-agent-field', path, `"${key}" is a Kiro CLI 2.x field that CLI V3 and IDE 1.0 ignore or refuse.`);
      else if (!KIRO_AGENT_FIELDS.includes(key)) add('kiro-agent-field', path, `"${key}" is not a documented Kiro agent field.`);
    }
    const resources = Array.isArray(agent.resources) ? agent.resources : [];
    if (!resources.some((item) => typeof item === 'string' && item.startsWith('skill://'))) {
      add('kiro-agent-resources', path, 'No skill:// resource: Kiro custom agents load no skills unless they list them.');
    }
    for (const rule of agent.permissions?.rules ?? []) {
      if (!KIRO_CAPABILITIES.includes(rule.capability)) add('kiro-permission', path, `Unknown permission capability "${rule.capability}".`);
      if (!['allow', 'ask', 'deny'].includes(rule.effect)) add('kiro-permission', path, `Unknown permission effect "${rule.effect}".`);
    }
  }
  const coordinator = agents.get(COORDINATOR);
  if (!coordinator) {
    add('kiro-coordinator-missing', `agents/${COORDINATOR}.json`, 'Cairn agents are rendered for Kiro but not the coordinator.');
  } else {
    const tools = Array.isArray(coordinator.tools) ? coordinator.tools : [];
    const targets = tools.filter((tool) => typeof tool === 'string' && tool.startsWith('subagent/')).map((tool) => tool.slice('subagent/'.length));
    for (const tool of tools.filter((item) => OPEN_SELECTORS.includes(item))) {
      add('kiro-dispatch-open', `agents/${COORDINATOR}.json`, `Tool selector "${tool}" lets the coordinator start any agent, not only its team.`);
    }
    for (const target of targets) {
      if (!agents.has(target)) add('kiro-dispatch-unknown', `agents/${COORDINATOR}.json`, `subagent/${target} names no rendered agent; Kiro fails a request naming an unknown agent.`);
    }
    for (const name of agents.keys()) {
      if (name !== COORDINATOR && !targets.includes(name)) {
        add('kiro-dispatch-unreachable', `agents/${name}.json`, `The coordinator cannot start ${name}: it is missing from the coordinator's subagent/ tools.`);
      }
    }
    const subagentRules = (coordinator.permissions?.rules ?? []).filter(({ capability }) => capability === 'subagent');
    if (subagentRules.some(({ effect }) => effect === 'deny')) add('kiro-permission', `agents/${COORDINATOR}.json`, 'The coordinator is denied the subagent capability.');
  }
  for (const [name, agent] of agents) {
    if (name === COORDINATOR) continue;
    const tools = Array.isArray(agent.tools) ? agent.tools : [];
    const rules = agent.permissions?.rules ?? [];
    const denied = rules.some(({ capability, effect }) => capability === 'subagent' && effect === 'deny');
    if (tools.some((tool) => typeof tool === 'string' && tool.startsWith('subagent')) || !denied) {
      add('kiro-specialist-dispatch', `agents/${name}.json`, `${name} may start sub-agents; only the coordinator dispatches.`);
    }
  }
  const hooks = (entries ?? []).find(({ name }) => name === 'file:hooks/cairn.json');
  if (hooks) {
    let document = null;
    try { document = JSON.parse(hooks.content); } catch (error) { add('kiro-hooks', 'hooks/cairn.json', `Not valid JSON: ${error.message}`); }
    if (document) {
      if (document.version !== 'v1') add('kiro-hooks', 'hooks/cairn.json', `Hook file version must be "v1" (found ${JSON.stringify(document.version)}).`);
      for (const key of Object.keys(document)) if (!['version', 'hooks'].includes(key)) add('kiro-hooks', 'hooks/cairn.json', `"${key}" is not a hook file field.`);
      for (const hook of Array.isArray(document.hooks) ? document.hooks : []) {
        if (!KIRO_HOOK_TRIGGERS_KNOWN.includes(hook.trigger)) add('kiro-hooks', 'hooks/cairn.json', `Hook ${hook.name}: trigger "${hook.trigger}" is not a Kiro V3 trigger.`);
        if (!hook.name || !hook.action?.type) add('kiro-hooks', 'hooks/cairn.json', 'Each hook needs a name and an action.');
      }
    }
  }
  return findings;
}
