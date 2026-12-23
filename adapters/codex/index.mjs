import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COORDINATOR, dispatchableRoles, renderableAgent } from '../../core/agents/roster.mjs';
import { agentModel, effectiveTier, readModelsConfig } from '../../core/config/models.mjs';
import { withPackModels } from '../../core/config/pack-models.mjs';
import { parseJson } from '../../core/fs/json.mjs';
import { sha256 } from '../../core/install/state.mjs';
import { selectedMcpServers, selectedPackAgents, selectedPackModels, withDefaultPacksHome } from '../../core/packs.mjs';
import { trustedAutoApprove } from '../../core/mcp/declarations.mjs';
import { ALL_TOOLS, assertCapabilities } from '../capabilities.mjs';
import { DEFAULT_PACKS, availableServers, managedMcpEntries, renderAndInstallEntries } from '../pack-data.mjs';
import { cairnLauncher, hookShell, launchedEntry, shellCommand } from '../cairn-launcher.mjs';
import { isUserOnlySkill, renderedInstructions, renderedSkills, skillFile } from '../skills.mjs';
import { serverTable, tomlKey, tomlString, tomlText } from './toml.mjs';

// Codex (CLI, app and IDE extension share ~/.codex). What Codex enforces is less than the other tools do: a
// custom agent file cannot narrow the tools, the sandbox or the MCP servers of its role, and nothing limits
// which agents the main thread starts. So those rules are written into each role's instructions, and
// `cairn portability` says they are asked of the model, not applied by the tool.
//
// Nothing is written in the user's ~/.codex/config.toml. Codex rewrites that file itself (a trusted folder, an
// added server) and puts new tables before the comment that closes the file, so inside a marked block at its
// end: the next install would then delete the user's own settings. The brain server and the session hook live in
// Cairn's profile file instead, which `codex --profile cairn` layers over the user's config.

export const HARNESS = 'codex';
const MARKER = '# cairn:managed-file (written by cairn install; edits are replaced)';
export const CODEX_AGENT_PREFIX = 'cairn-';
export const codexAgentName = (name) => `${CODEX_AGENT_PREFIX}${name}`;
export const CODEX_PROFILE = 'cairn';

const packRoot = fileURLToPath(new URL('../../packs/core/', import.meta.url));
const instructions = readFileSync(join(packRoot, 'instructions.md'), 'utf8').trimEnd();

const userHome = (cairnRoot) => (basename(cairnRoot) === '.cairn' ? dirname(cairnRoot) : cairnRoot);
export const codexHome = (user) => join(user, '.codex');

// Codex is told not to start sub-agents unless the user or the applicable instructions ask for it: the note
// is that request, and gives the exact agent names. Without a sub-agent tool the role is not lost silently.
export const codexCoordinatorNote = `## Codex note

Each role is the Codex agent \`${CODEX_AGENT_PREFIX}<role>\`. The user asks you to delegate: start it with \`spawn_agent\` (\`agent_type\`: \`${codexAgentName('planner')}\`) and a complete brief, then wait for its report. Start only the roles of the team above, never \`default\`, \`worker\` or \`explorer\`. Without a sub-agent tool, say so and apply the role's contract yourself.`;

// The neutral capabilities in plain words, for the sentence Codex cannot turn into a setting.
const MAY = Object.freeze({
  read: 'read files', search: 'search', edit: 'edit files', run: 'run commands', execute: 'run commands',
  'edit-brain': 'edit brain notes', 'edit-docs': 'edit documentation', web: 'search the web', todo: 'keep a task list', cairn: 'use the Cairn command and brain tools',
});

/** The limits of one role as an instruction: Codex has no per-agent tool list to put them in. */
export function codexRoleNote(agent, options) {
  const asked = assertCapabilities(agent, options);
  const lines = ['Never start another agent: only the coordinator does.'];
  if (asked.length > 0 && !asked.includes(ALL_TOOLS)) {
    const may = [...new Set(asked.filter((tool) => tool !== 'dispatch').map((tool) => MAY[tool] ?? `use the ${tool.replace(/^mcp:/, '')} MCP server`))];
    lines.unshift(`You may ${may.join(', ')}. Nothing else is yours to do, even when a tool for it is offered.`);
    if (!asked.some((tool) => ['edit', 'edit-brain', 'edit-docs', ALL_TOOLS].includes(tool))) lines.push('Do not create, change or delete any file.');
  }
  return `## Limits of this role\n\n${lines.join(' ')}`;
}

function agentFile(agent, { model, note }) {
  return [
    MARKER,
    `name = ${tomlString(codexAgentName(agent.name))}`,
    `description = ${tomlString(agent.description)}`,
    ...(model ? [`model = ${tomlString(model)}`] : []),
    `developer_instructions = ${tomlText(`# ${agent.name}\n\n${agent.contract}\n\n${note}\n`)}`,
    '',
  ].join('\n');
}

export const CODEX_HOOK_TIMEOUT_SECONDS = 10;
// SessionStart also fires after a compaction (source `compact`), so the brain digest survives one. Codex runs
// no hook the user has not trusted (`/hooks` in a session), whatever this file says.
export const CODEX_HOOKS = Object.freeze([
  ['SessionStart', ['hook', 'session-start', '--harness', HARNESS]],
  ['PostToolUse', ['hook', 'post-edit', '--harness', HARNESS], '^apply_patch$'],
]);

function hookLines({ launcher, platform }) {
  const start = cairnLauncher(launcher);
  return CODEX_HOOKS.flatMap(([event, words, matcher]) => {
    const command = shellCommand(start, words, { shell: hookShell(platform) });
    return command ? [`[[hooks.${event}]]`, ...(matcher ? [`matcher = ${tomlString(matcher)}`] : []), `[[hooks.${event}.hooks]]`, 'type = "command"', `command = ${tomlString(command)}`, `timeout = ${CODEX_HOOK_TIMEOUT_SECONDS}`, ''] : [];
  });
}

function serverLines({ name, entry, autoApprove }) {
  const lines = serverTable(name, entry);
  // Codex passes no variable of the session to a server unless it is named: these choose the brain.
  if (name === 'cairn') lines.push('env_vars = ["CAIRN_BRAIN", "CAIRN_HOME"]');
  // Brain reads never ask; every write still does.
  return [...lines, '', ...autoApprove.flatMap((tool) => [`[mcp_servers.${tomlKey(name)}.tools.${tomlKey(tool)}]`, 'approval_mode = "approve"', ''])];
}

// The session `codex --profile cairn` starts is led by the coordinator. An ordinary `codex` session keeps its own
// instructions; it still has the rules, the skills and the roles, which it can start by name.
function profileFile(agent, { model, servers, launcher, platform }) {
  return [
    MARKER,
    '# Start a session led by the Cairn coordinator with: codex --profile cairn',
    ...(model ? [`model = ${tomlString(model)}`] : []),
    ...(agent ? [`developer_instructions = ${tomlText(`# ${agent.name}\n\n${agent.contract}\n\n${codexCoordinatorNote}\n`)}`] : []),
    '',
    ...servers.flatMap(serverLines),
    ...hookLines({ launcher, platform }),
  ].join('\n');
}

/** Whether Codex gets the team: its own folder exists (Codex creates it on first start). */
export const codexPresent = (user) => existsSync(codexHome(user));

export const codexAdapter = Object.freeze({
  id: HARNESS,
  // External packs are read from this home unless the caller already chose one (see the Kiro adapter).
  render(options) {
    return withDefaultPacksHome(resolve(options.home), () => this.renderIn(options));
  },
  // `launcher` ({ node, cli, platform }) and `present` are test seams.
  async renderIn({ home, packs = new Set(DEFAULT_PACKS), models, launcher, present }) {
    const root = resolve(home);
    const user = userHome(root);
    // Nothing is written for a tool that is not there: no ~/.codex appears on a computer without Codex.
    if (!(present ?? codexPresent(user))) return [];
    const codex = codexHome(user);
    const rendered = join(root, 'rendered', HARNESS);
    const servers = availableServers(packs);
    const modelConfig = withPackModels(models ?? readModelsConfig({ home: root }), selectedPackModels(packs));
    const agents = selectedPackAgents(packs);
    const dispatchable = new Set(dispatchableRoles({ packs, harness: HARNESS, agents }));
    const modelOf = (agent) => agentModel(HARNESS, agent.name, effectiveTier(agent.name, agent.tier, modelConfig), modelConfig);
    const generated = [];
    for (const agent of agents) {
      if (dispatchable.has(agent.name)) {
        generated.push({
          relative: join('agents', `${codexAgentName(agent.name)}.toml`),
          target: join(codex, 'agents', `${codexAgentName(agent.name)}.toml`),
          content: agentFile(agent, { model: modelOf(agent), note: codexRoleNote(agent, { servers }) }),
          operation: 'file',
        });
      }
    }
    const instructionText = renderedInstructions(root, packs, instructions);
    if (instructionText) generated.push({
      relative: 'AGENTS.md', target: join(codex, 'AGENTS.md'), content: instructionText, operation: 'block', name: 'cairn-instructions',
    });
    // The open Agent Skills folder: Codex documents it, and Copilot CLI, Gemini CLI, OpenCode and others read it too.
    for (const entry of renderedSkills(root, packs).skills) {
      const file = (path, content) => generated.push({
        relative: join('skills', entry.name, ...path), target: join(user, '.agents', 'skills', entry.name, ...path), content, operation: 'file',
      });
      file(['SKILL.md'], skillFile(entry.content));
      // Codex ignores `disable-model-invocation`: it has its own file to keep a skill for the person ($name).
      if (isUserOnlySkill(entry.content)) file(['agents', 'openai.yaml'], `${MARKER}\npolicy:\n  allow_implicit_invocation: false\n`);
    }
    const profile = join(codex, `${CODEX_PROFILE}.config.toml`);
    const start = cairnLauncher(launcher);
    const declared = new Map(selectedMcpServers(packs).map((server) => [server.name, server]));
    const lead = agents.find((agent) => agent.name === COORDINATOR);
    generated.push({
      relative: `${CODEX_PROFILE}.config.toml`,
      target: profile,
      content: profileFile(lead ? renderableAgent(lead, { packs, harness: HARNESS }) : null, {
        model: lead ? modelOf(lead) : null,
        servers: managedMcpEntries({ packs, harness: HARNESS, relative: 'mcp', target: profile, entry: (value) => launchedEntry(value, start) })
          .map(({ name, content }) => ({ name, entry: parseJson(content), autoApprove: trustedAutoApprove(declared.get(name)) })),
        launcher,
        platform: launcher?.platform,
      }),
      operation: 'file',
    });
    const manifest = {
      schemaVersion: 1,
      adapter: HARNESS,
      files: generated.map(({ relative: path, target, content, operation, name }) => ({
        rendered: path.replaceAll('\\', '/'), target, hash: sha256(Buffer.from(content)), operation, ...(name ? { name } : {}),
      })),
    };
    const entries = renderAndInstallEntries(generated, rendered);
    entries.push({ path: join(rendered, 'manifest.json'), name: 'manifest', content: `${JSON.stringify(manifest, null, 2)}\n`, operation: 'file' });
    return entries;
  },
});
