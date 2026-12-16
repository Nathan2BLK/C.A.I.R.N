// Kiro conformance (`cairn check`, and the tests): what Cairn renders for Kiro must leave no doubt that
// the coordinator can start every Cairn role, those of added packs included, and that the files use
// the documented Kiro formats (kiro.dev/docs/custom-agents/configuration-reference, kiro.dev/docs/hooks).
// Pure function of the rendered entries: no Kiro install is needed.

const AGENT_FILE = /^file:agents\/(.+)\.json$/;
const COORDINATOR = 'cairn-coordinator';

import { parseNote } from '../brain/frontmatter.mjs';
import { parseJson } from '../fs/json.mjs';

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
// Effects an agent-level rule may use (kiro.dev/docs/permissions: deny > ask > allow > evaluate).
export const KIRO_EFFECTS = Object.freeze(['allow', 'ask', 'deny', 'evaluate']);
// Trigger ids Cairn has seen in the Kiro documentation (hooks, hook types, CLI V3 hooks migration).
// Another id is a warning, not an error: Kiro adds triggers faster than this list is checked.
export const KIRO_HOOK_TRIGGERS_KNOWN = Object.freeze([
  'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'PreCompact', 'PostCompact',
  'PermissionRequest', 'PostFileSave',
]);
// CLI 2.x camelCase triggers: V3 hook files do not use them (agentSpawn is only an alias in profiles).
export const KIRO_LEGACY_TRIGGERS = Object.freeze(['agentSpawn', 'userPromptSubmit', 'preToolUse', 'postToolUse', 'stop']);
export const KIRO_HOOK_FIELDS = Object.freeze(['name', 'description', 'trigger', 'matcher', 'action', 'timeout', 'enabled', 'confirm']);
export const KIRO_HOOK_ACTIONS = Object.freeze({ command: 'command', agent: 'prompt' });
// mcp.json server fields (kiro.dev/docs/mcp/configuration and the agent configuration reference).
export const KIRO_MCP_FIELDS = Object.freeze([
  'command', 'args', 'env', 'url', 'headers', 'type', 'disabled', 'autoApprove', 'disabledTools', 'timeout', 'timeoutMs',
  'requestTimeout', 'oauth', 'oauthScopes',
]);
export const KIRO_STEERING_INCLUSION = Object.freeze(['always', 'fileMatch', 'manual', 'auto']);
// Context limits the Kiro IDE warns about (kiro.dev/docs/steering; agent resources, IDE 1.4.86+).
export const KIRO_LIMITS = Object.freeze({
  alwaysSteeringChars: 40_000, fileResources: 32, skillName: 64, skillDescription: 1024,
});
// Selectors that let an agent start any sub-agent, whatever its `subagent/<name>` list says.
const OPEN_SELECTORS = ['*', '@builtin', 'subagent'];
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const strings = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');
const SKILL_FILE = /^file:skills\/([^/]+)\/SKILL\.md$/;
const STEERING_FILE = /^file:steering\/(.+\.md)$/;
const WORKFLOW_FILE = /^file:workflows\/(.+)\.workflow\.json$/;
// Kiro workflow recipes (kiro.dev/docs/workflows/authoring): node types and limits.
export const KIRO_WORKFLOW_NODES = Object.freeze(['step', 'sequence', 'repeat', 'parallel', 'watch']);
export const KIRO_WORKFLOW_LIMITS = Object.freeze({ steps: 50, depth: 8 });

/**
 * Findings for the Kiro entries of one render (adapter entries: `{ name, content }`). Rules:
 * kiro-coordinator-missing, kiro-dispatch-unknown (a `subagent/` target without an agent file),
 * kiro-dispatch-unreachable (a Cairn agent the coordinator cannot start), kiro-dispatch-open (a
 * selector that would start any agent), kiro-specialist-dispatch (a specialist allowed to start agents),
 * kiro-agent-field, kiro-agent-name, kiro-agent-resources, kiro-permission, kiro-hooks; and for the
 * other files Cairn writes: kiro-skill (SKILL.md front matter Kiro reads), kiro-steering (inclusion
 * front matter, size), kiro-mcp (server entry fields), kiro-setting (CLI settings), kiro-workflow.
 */
export function kiroConformance(entries) {
  const findings = [];
  const add = (rule, file, message, severity = 'error') => findings.push({ check: 'kiro', rule, severity, file, message });
  const agents = new Map();
  for (const { name, content } of entries ?? []) {
    const match = AGENT_FILE.exec(name ?? '');
    if (!match) continue;
    try {
      agents.set(match[1], parseJson(content));
    } catch (error) {
      add('kiro-agent-field', `agents/${match[1]}.json`, `Not valid JSON: ${error.message}`);
    }
  }
  // Agent rules only when Cairn renders agents for Kiro; the other files are checked either way.
  if (agents.size > 0) {
    for (const [file, agent] of agents) {
      const path = `agents/${file}.json`;
      if (agent.name !== file) add('kiro-agent-name', path, `Agent name "${agent.name}" differs from its file name; Kiro starts sub-agents by name.`);
      if (!/^[a-z0-9][a-z0-9-]*$/.test(String(agent.name))) add('kiro-agent-name', path, `Agent name "${agent.name}" is not lowercase kebab-case.`);
      for (const key of Object.keys(agent)) {
        if (KIRO_LEGACY_FIELDS.includes(key)) add('kiro-agent-field', path, `"${key}" is a Kiro CLI 2.x field that CLI V3 and IDE 1.0 ignore or refuse.`);
        else if (!KIRO_AGENT_FIELDS.includes(key)) add('kiro-agent-field', path, `"${key}" is not a documented Kiro agent field.`);
      }
      for (const key of ['name', 'description', 'prompt', 'model', 'welcomeMessage']) {
        if (agent[key] !== undefined && typeof agent[key] !== 'string') add('kiro-agent-field', path, `"${key}" must be a string.`);
      }
      for (const key of ['includeMcpJson', 'includePowers']) {
        if (agent[key] !== undefined && typeof agent[key] !== 'boolean') add('kiro-agent-field', path, `"${key}" must be true or false.`);
      }
      for (const key of ['tools', 'excludedTools']) {
        if (agent[key] !== undefined && !strings(agent[key])) add('kiro-agent-field', path, `"${key}" must be a list of tool selectors.`);
      }
      if (agent.mcpServers !== undefined && !isObject(agent.mcpServers)) add('kiro-agent-field', path, '"mcpServers" must be an object keyed by server name.');
      if (agent.hooks !== undefined && !Array.isArray(agent.hooks)) add('kiro-agent-field', path, '"hooks" must be a V3 list of hooks (the CLI 2.x object form needs /upgrade-agent).');
      const resources = Array.isArray(agent.resources) ? agent.resources : [];
      if (agent.resources !== undefined && !Array.isArray(agent.resources)) add('kiro-agent-resources', path, '"resources" must be a list.');
      for (const item of resources) {
        if (typeof item === 'string') {
          if (!/^(file|skill):\/\//.test(item)) add('kiro-agent-resources', path, `Resource "${item}" is neither file:// nor skill://.`);
        } else if (!isObject(item) || item.type !== 'knowledgeBase' || typeof item.source !== 'string' || typeof item.name !== 'string') {
          add('kiro-agent-resources', path, 'An object resource must be a knowledgeBase with a source and a name.');
        }
      }
      if (!resources.some((item) => typeof item === 'string' && item.startsWith('skill://'))) {
        add('kiro-agent-resources', path, 'No skill:// resource: Kiro custom agents load no skills unless they list them.');
      }
      const fileResources = resources.filter((item) => typeof item === 'string' && item.startsWith('file://')).length;
      if (fileResources > KIRO_LIMITS.fileResources) {
        add('kiro-agent-resources', path, `${fileResources} file:// resources: the Kiro IDE loads at most ${KIRO_LIMITS.fileResources}.`, 'warn');
      }
      if (agent.permissions !== undefined && (!isObject(agent.permissions) || !Array.isArray(agent.permissions.rules ?? []))) {
        add('kiro-permission', path, '"permissions" must be { "rules": [...] }.');
      }
      for (const rule of Array.isArray(agent.permissions?.rules) ? agent.permissions.rules : []) {
        if (!isObject(rule)) { add('kiro-permission', path, 'A permission rule must be an object.'); continue; }
        if (!KIRO_CAPABILITIES.includes(rule.capability)) add('kiro-permission', path, `Unknown permission capability "${rule.capability}".`);
        if (!KIRO_EFFECTS.includes(rule.effect)) add('kiro-permission', path, `Unknown permission effect "${rule.effect}".`);
        for (const key of ['match', 'exclude']) {
          if (rule[key] !== undefined && !strings(rule[key])) add('kiro-permission', path, `"${key}" must be a list of patterns.`);
        }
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
  }
  const hooks = (entries ?? []).find(({ name }) => name === 'file:hooks/cairn.json');
  if (hooks) {
    let document = null;
    try { document = parseJson(hooks.content); } catch (error) { add('kiro-hooks', 'hooks/cairn.json', `Not valid JSON: ${error.message}`); }
    if (document) {
      if (document.version !== 'v1') add('kiro-hooks', 'hooks/cairn.json', `Hook file version must be "v1" (found ${JSON.stringify(document.version)}).`);
      for (const key of Object.keys(document)) if (!['version', 'hooks'].includes(key)) add('kiro-hooks', 'hooks/cairn.json', `"${key}" is not a hook file field.`);
      if (!Array.isArray(document.hooks)) add('kiro-hooks', 'hooks/cairn.json', '"hooks" must be a list.');
      const names = new Set();
      for (const hook of Array.isArray(document.hooks) ? document.hooks : []) {
        if (!isObject(hook)) { add('kiro-hooks', 'hooks/cairn.json', 'Each hook must be an object.'); continue; }
        const label = `Hook ${hook.name ?? '(no name)'}`;
        if (KIRO_LEGACY_TRIGGERS.includes(hook.trigger)) add('kiro-hooks', 'hooks/cairn.json', `${label}: trigger "${hook.trigger}" is a CLI 2.x trigger, not a Kiro V3 one.`);
        else if (typeof hook.trigger !== 'string' || !/^[A-Z][A-Za-z]+$/.test(hook.trigger)) add('kiro-hooks', 'hooks/cairn.json', `${label}: trigger ${JSON.stringify(hook.trigger)} is not a PascalCase V3 trigger.`);
        else if (!KIRO_HOOK_TRIGGERS_KNOWN.includes(hook.trigger)) add('kiro-hooks', 'hooks/cairn.json', `${label}: trigger "${hook.trigger}" is not one Cairn has verified in the Kiro documentation.`, 'warn');
        if (typeof hook.name !== 'string' || !hook.name || !isObject(hook.action) || !hook.action.type) add('kiro-hooks', 'hooks/cairn.json', 'Each hook needs a name and an action.');
        else if (names.has(hook.name)) add('kiro-hooks', 'hooks/cairn.json', `${label}: two hooks share this name.`);
        if (typeof hook.name === 'string') names.add(hook.name);
        for (const key of Object.keys(hook)) if (!KIRO_HOOK_FIELDS.includes(key)) add('kiro-hooks', 'hooks/cairn.json', `${label}: "${key}" is not a hook field.`);
        if (isObject(hook.action) && hook.action.type) {
          const field = KIRO_HOOK_ACTIONS[hook.action.type];
          if (!field) add('kiro-hooks', 'hooks/cairn.json', `${label}: action type "${hook.action.type}" is neither command nor agent.`);
          else if (typeof hook.action[field] !== 'string' || !hook.action[field].trim()) add('kiro-hooks', 'hooks/cairn.json', `${label}: a ${hook.action.type} action needs "${field}".`);
        }
        if (hook.timeout !== undefined && (typeof hook.timeout !== 'number' || !Number.isFinite(hook.timeout) || hook.timeout < 0)) {
          add('kiro-hooks', 'hooks/cairn.json', `${label}: timeout must be a number of seconds, 0 or more.`);
        }
        if (hook.enabled !== undefined && typeof hook.enabled !== 'boolean') add('kiro-hooks', 'hooks/cairn.json', `${label}: enabled must be true or false.`);
        if (hook.matcher !== undefined && typeof hook.matcher !== 'string') add('kiro-hooks', 'hooks/cairn.json', `${label}: matcher must be a string.`);
        if (hook.confirm !== undefined && hook.trigger !== 'Stop') add('kiro-hooks', 'hooks/cairn.json', `${label}: confirm only applies to Stop hooks.`, 'warn');
      }
    }
  }
  findings.push(...skillFindings(entries ?? []), ...steeringFindings(entries ?? []), ...mcpFindings(entries ?? []), ...settingFindings(entries ?? [], agents), ...workflowFindings(entries ?? [], agents));
  return findings;
}

const finding = (rule, file, message, severity = 'error') => ({ check: 'kiro', rule, severity, file, message });

// Kiro reads SKILL.md front matter itself: name (the folder name, kebab-case, <= 64) and description
// (<= 1,024 characters) are required (kiro.dev/docs/skills).
function skillFindings(entries) {
  const out = [];
  for (const { name, content } of entries) {
    const match = SKILL_FILE.exec(name ?? '');
    if (!match) continue;
    const file = `skills/${match[1]}/SKILL.md`;
    const { props, hasFm } = parseNote(content ?? '');
    if (!hasFm) { out.push(finding('kiro-skill', file, 'No front matter: Kiro needs name and description to offer the skill.')); continue; }
    const skill = String(props.name ?? '');
    if (!skill) out.push(finding('kiro-skill', file, 'No name in the front matter.'));
    else if (skill !== match[1]) out.push(finding('kiro-skill', file, `Name "${skill}" differs from its folder "${match[1]}"; Kiro requires them to match.`));
    else if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(skill) || skill.length > KIRO_LIMITS.skillName) {
      out.push(finding('kiro-skill', file, `Name "${skill}" must be lowercase letters, digits and hyphens, at most ${KIRO_LIMITS.skillName} characters.`));
    }
    const description = String(props.description ?? '');
    if (!description.trim()) out.push(finding('kiro-skill', file, 'No description: Kiro matches requests against it.'));
    else if (description.length > KIRO_LIMITS.skillDescription) out.push(finding('kiro-skill', file, `Description is ${description.length} characters; Kiro allows ${KIRO_LIMITS.skillDescription}.`));
  }
  return out;
}

// Steering front matter must be the file's first content; inclusion modes and their companions
// (kiro.dev/docs/steering). An always-included file over 40,000 characters makes the IDE warn.
function steeringFindings(entries) {
  const out = [];
  for (const { name, content } of entries) {
    const match = STEERING_FILE.exec(name ?? '');
    if (!match) continue;
    const file = `steering/${match[1]}`;
    const text = String(content ?? '');
    const { props, hasFm } = parseNote(text);
    if (!hasFm) {
      if (text.trimStart().startsWith('---')) out.push(finding('kiro-steering', file, 'Front matter must be the very first content of the file, with no blank line before it.'));
      continue;
    }
    const inclusion = props.inclusion ?? 'always';
    if (!KIRO_STEERING_INCLUSION.includes(inclusion)) out.push(finding('kiro-steering', file, `inclusion "${inclusion}" is not one of ${KIRO_STEERING_INCLUSION.join(', ')}.`));
    if (inclusion === 'fileMatch' && !props.fileMatchPattern) out.push(finding('kiro-steering', file, 'inclusion fileMatch needs fileMatchPattern.'));
    if (inclusion === 'auto' && (!props.name || !props.description)) out.push(finding('kiro-steering', file, 'inclusion auto needs name and description.'));
    if (inclusion === 'always' && text.length > KIRO_LIMITS.alwaysSteeringChars) {
      out.push(finding('kiro-steering', file, `${text.length} characters always loaded; the Kiro IDE warns above ${KIRO_LIMITS.alwaysSteeringChars}.`, 'warn'));
    }
  }
  return out;
}

// A managed MCP server entry: a command or a url (not both), documented fields only, and an
// autoApprove that never approves every tool of a server that can write.
function mcpFindings(entries) {
  const out = [];
  for (const { name, content, operation } of entries) {
    if (operation !== 'mcp') continue;
    const file = `settings/mcp.json#${name}`;
    let entry;
    try { entry = parseJson(content); } catch (error) { out.push(finding('kiro-mcp', file, `Not valid JSON: ${error.message}`)); continue; }
    if (!isObject(entry)) { out.push(finding('kiro-mcp', file, 'A server entry must be an object.')); continue; }
    const local = typeof entry.command === 'string' && entry.command.trim();
    const remote = typeof entry.url === 'string' && entry.url.trim();
    if (!local === !remote) out.push(finding('kiro-mcp', file, 'A server needs either a command (local) or a url (remote), not both.'));
    for (const key of Object.keys(entry)) if (!KIRO_MCP_FIELDS.includes(key)) out.push(finding('kiro-mcp', file, `"${key}" is not a documented Kiro MCP server field.`, 'warn'));
    for (const key of ['args', 'autoApprove', 'disabledTools', 'oauthScopes']) {
      if (entry[key] !== undefined && !strings(entry[key])) out.push(finding('kiro-mcp', file, `"${key}" must be a list of strings.`));
    }
    for (const key of ['env', 'headers', 'oauth']) if (entry[key] !== undefined && !isObject(entry[key])) out.push(finding('kiro-mcp', file, `"${key}" must be an object.`));
    if (entry.disabled !== undefined && typeof entry.disabled !== 'boolean') out.push(finding('kiro-mcp', file, '"disabled" must be true or false.'));
    if (entry.timeout !== undefined && (typeof entry.timeout !== 'number' || entry.timeout <= 0)) out.push(finding('kiro-mcp', file, '"timeout" must be a positive number of milliseconds.'));
    if (Array.isArray(entry.autoApprove) && entry.autoApprove.includes('*')) {
      out.push(finding('kiro-mcp', file, 'autoApprove "*" runs every tool of this server, writes included, without asking.', 'warn'));
    }
    if (entry.disabled === true) out.push(finding('kiro-mcp', file, 'The server is disabled: Kiro agents get none of its tools.', 'warn'));
  }
  return out;
}

// Kiro CLI settings Cairn writes into ~/.kiro/settings/cli.json.
function settingFindings(entries, agents) {
  const out = [];
  for (const { name, content, operation } of entries) {
    if (operation !== 'setting') continue;
    const file = `settings/cli.json#${name}`;
    let value;
    try { value = parseJson(content); } catch (error) { out.push(finding('kiro-setting', file, `Not valid JSON: ${error.message}`)); continue; }
    if (['chat.agentEngine', 'acp.agentEngine'].includes(name) && value !== 'v3') {
      out.push(finding('kiro-setting', file, `${name} ${JSON.stringify(value)}: Cairn's agents and hooks are V3 files that other engines skip or ignore.`));
    }
    if (name === 'chat.defaultAgent' && typeof value !== 'string') out.push(finding('kiro-setting', file, 'chat.defaultAgent must be an agent name.'));
    else if (name === 'chat.defaultAgent' && value.startsWith('cairn-') && !agents.has(value)) {
      out.push(finding('kiro-setting', file, `chat.defaultAgent "${value}" names no agent Cairn renders; Kiro falls back to its default agent.`, 'warn'));
    }
  }
  return out;
}

// A workflow recipe Cairn writes: its name is its file name, every node has a unique id, a step names
// an agent Cairn renders (a cairn-* agent missing here fails the run), every bare template variable
// is a declared input, and the recipe stays within Kiro's 50 steps and 8 levels.
function workflowFindings(entries, agents) {
  const out = [];
  for (const { name, content } of entries) {
    const match = WORKFLOW_FILE.exec(name ?? '');
    if (!match) continue;
    const file = `workflows/${match[1]}.workflow.json`;
    let recipe;
    try { recipe = parseJson(content); } catch (error) { out.push(finding('kiro-workflow', file, `Not valid JSON: ${error.message}`)); continue; }
    if (!isObject(recipe)) { out.push(finding('kiro-workflow', file, 'A recipe must be an object.')); continue; }
    if (recipe.name !== match[1]) out.push(finding('kiro-workflow', file, `Recipe name ${JSON.stringify(recipe.name)} differs from its file name.`));
    const inputs = isObject(recipe.inputs) ? Object.keys(recipe.inputs) : [];
    if (recipe.inputs !== undefined && !isObject(recipe.inputs)) out.push(finding('kiro-workflow', file, '"inputs" must be an object.'));
    const ids = new Set();
    let steps = 0;
    const visit = (nodes, depth) => {
      if (!Array.isArray(nodes) || nodes.length === 0) { out.push(finding('kiro-workflow', file, 'A node list must be a non-empty array.')); return; }
      if (depth > KIRO_WORKFLOW_LIMITS.depth) { out.push(finding('kiro-workflow', file, `Nested deeper than ${KIRO_WORKFLOW_LIMITS.depth}.`)); return; }
      for (const node of nodes) {
        if (!isObject(node) || !KIRO_WORKFLOW_NODES.includes(node.type)) { out.push(finding('kiro-workflow', file, `Node type ${JSON.stringify(node?.type)} is not one of ${KIRO_WORKFLOW_NODES.join(', ')}.`)); continue; }
        if (typeof node.id !== 'string' || !node.id) out.push(finding('kiro-workflow', file, 'Every node needs an id.'));
        else if (ids.has(node.id)) out.push(finding('kiro-workflow', file, `Node id "${node.id}" is used twice.`));
        else ids.add(node.id);
        if (node.type === 'step') {
          steps += 1;
          if (typeof node.agent !== 'string' || typeof node.prompt !== 'string') out.push(finding('kiro-workflow', file, `Step ${node.id}: needs an agent and a prompt.`));
          else if (node.agent.startsWith('cairn-') && !agents.has(node.agent)) out.push(finding('kiro-workflow', file, `Step ${node.id}: agent ${node.agent} is not rendered; the run would fail at this step.`));
          for (const [, variable] of String(node.prompt ?? '').matchAll(/\{\{\s*([^{}.\s]+)\s*\}\}/g)) {
            if (!inputs.includes(variable)) out.push(finding('kiro-workflow', file, `Step ${node.id}: {{${variable}}} is not a declared input.`));
          }
        }
        if (node.type === 'repeat') {
          if (!Number.isInteger(node.maxIterations) || node.maxIterations < 1) out.push(finding('kiro-workflow', file, `Repeat ${node.id}: maxIterations must be a whole number of 1 or more.`));
          if (!['abort', 'continue', 'pause'].includes(node.onMaxIterations)) out.push(finding('kiro-workflow', file, `Repeat ${node.id}: onMaxIterations must be abort, continue or pause.`));
          if (node.stopCondition !== undefined && node.stopWhen !== undefined) out.push(finding('kiro-workflow', file, `Repeat ${node.id}: set stopCondition or stopWhen, not both.`));
        }
        if (['sequence', 'repeat'].includes(node.type)) visit(node.steps, depth + 1);
        if (node.type === 'parallel') for (const branch of Array.isArray(node.branches) ? node.branches : []) visit(Array.isArray(branch) ? branch : [branch], depth + 1);
      }
    };
    visit(recipe.steps, 1);
    if (steps > KIRO_WORKFLOW_LIMITS.steps) out.push(finding('kiro-workflow', file, `${steps} steps; Kiro runs at most ${KIRO_WORKFLOW_LIMITS.steps}.`));
  }
  return out;
}
