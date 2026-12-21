import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatchableRoles, renderableAgent } from '../../core/agents/roster.mjs';
import { agentModel, effectiveTier, readModelsConfig } from '../../core/config/models.mjs';
import { withPackModels } from '../../core/config/pack-models.mjs';
import { agentPassthrough, FILE_TOOLS, mcpPassthrough, readPassthrough, settingsPassthrough } from '../../core/config/passthrough.mjs';
import { sha256 } from '../../core/install/state.mjs';
import { selectedModes, selectedPackAgents, selectedPackModels, withDefaultPacksHome } from '../../core/packs.mjs';
import { kiroWorkflow, readFlow } from '../../core/agents/flows.mjs';
import { kiroTools } from '../capabilities.mjs';
import { DEFAULT_PACKS, availableServers, managedMcpEntries, renderAndInstallEntries } from '../pack-data.mjs';
import { cairnCommandLine, cairnLauncher, hookShell, launchedEntry } from '../cairn-launcher.mjs';
import { renderedInstructions, renderedSkills, skillFile } from '../skills.mjs';

const packRoot = fileURLToPath(new URL('../../packs/core/', import.meta.url));
const instructions = readFileSync(join(packRoot, 'instructions.md'), 'utf8').trimEnd();

function userHome(cairnRoot) {
  return basename(cairnRoot) === '.cairn' ? dirname(cairnRoot) : cairnRoot;
}

// Every role is a Kiro custom agent (~/.kiro/agents/cairn-<role>.json) with its own prompt, tools
// and model, so the coordinator starts specialists as sub-agents (Kiro IDE 0.9+ and CLI; see
// kiro.dev/docs/custom-agents/subagents). Only the coordinator may start one, and only the roles of
// its roster; every other agent is denied the subagent capability outright (a deny wins in Kiro).
export const KIRO_AGENT_PREFIX = 'cairn-';
export const kiroAgentName = (name) => `${KIRO_AGENT_PREFIX}${name}`;

// The Kiro CLI offers `subagent` (and older builds `invoke_sub_agent`); Kiro Crew offers `spawn_run`, which
// starts in the background and delivers results as messages, and refuses an `agent` field inside a task
// (core/transcripts/kiro-handoffs.mjs). Without the tool names the coordinator took a missing `subagent`
// tool for "role not available" and did the role's work itself.
export const kiroCoordinatorNote = `## Kiro note

Each role is a Kiro agent named \`cairn-<role>\`. Hand off with this session's sub-agent tool (\`subagent\`, \`invoke_sub_agent\` or Kiro Crew's \`spawn_run\`, agents named in \`agent\` or \`agents\`) and a complete brief: the role does not see this conversation. Start independent slices together, in the background when offered; results arrive as messages, do not poll. Only with no sub-agent tool, say so and apply the role's contract yourself.`;

// Kiro custom agents load neither steering nor skills on their own (kiro.dev/docs/steering,
// kiro.dev/docs/skills: "Custom agents don't load skills by default"), so every Cairn agent lists them
// as resources: the Cairn rules, then every global and workspace skill, the way Kiro's default agent
// sees them (Cairn never hides the user's own skills from the tool).
export const KIRO_STEERING_RESOURCE = 'file://~/.kiro/steering/cairn.md';
export const KIRO_SKILL_RESOURCES = Object.freeze(['skill://~/.kiro/skills/*/SKILL.md', 'skill://.kiro/skills/*/SKILL.md']);

export const SPECIALIST_WELCOME = 'This is a Cairn specialist that cairn-coordinator starts as a sub-agent. For everyday work, pick cairn-coordinator instead.';

// `extra` are the user's passthrough options (core/config/passthrough.mjs), after Cairn's own fields.
function kiroAgentFile(agent, { model, tools, steering, extra = {} }) {
  const coordinator = agent.name === 'coordinator';
  return `${JSON.stringify({
    name: kiroAgentName(agent.name),
    description: agent.description,
    prompt: `<!-- cairn:managed-file -->\n\n${agent.contract}${coordinator ? `\n\n${kiroCoordinatorNote}` : ''}`,
    tools,
    includeMcpJson: true,
    resources: [...(steering ? [KIRO_STEERING_RESOURCE] : []), ...KIRO_SKILL_RESOURCES],
    permissions: { rules: [{ capability: 'subagent', effect: coordinator ? 'allow' : 'deny' }] },
    // Kiro has no flag to keep an agent out of the picker (checked 2026-12-11); a specialist picked
    // there by mistake says so at once and points back to the coordinator.
    ...(coordinator ? {} : { welcomeMessage: SPECIALIST_WELCOME }),
    ...(model ? { model } : {}),
    ...extra,
  }, null, 2)}\n`;
}

// A standalone hook file in ~/.kiro/hooks/ (global hooks, Kiro CLI V3 and IDE 1.0+): a versioned
// document `{ "version": "v1", "hooks": [...] }` with PascalCase triggers (kiro.dev/docs/hooks,
// kiro.dev/docs/hooks/types, kiro.dev/docs/cli/v3/hooks-migration). The managed marker sits in each
// hook's description. Every hook is a shell command (no credits) that prints nothing it should not:
// - SessionStart: the brain digest, added to the agent's context (exit 0 stdout).
// - PostCompact (IDE, CLI 3.1+): the same digest again, so the brain map survives a compaction.
// - PostToolUse on the write category: lints a brain note the agent just wrote and hands the errors
//   back (`{ decision: "block", reason }`); silent for any other file.
// - SessionEnd (CLI V3 only; the IDE ignores it): output never read.
export const KIRO_HOOK_TIMEOUT_SECONDS = 10;

// Kiro runs a hook's command line through a shell (%ComSpec% on Windows): every hook names Node and the
// Cairn CLI by absolute path (adapters/cairn-launcher.mjs), never a bare `cairn` that cmd.exe would look
// up in the workspace folder first. A path that shell cannot take safely leaves that hook out.
// `launcher` ({ node, cli }) and `platform` are for tests.
export const KIRO_HOOK_LINES = Object.freeze([
  ['cairn-session-start', 'SessionStart', 'cairn hook session-start --harness kiro'],
  ['cairn-post-compact', 'PostCompact', 'cairn hook session-start --harness kiro'],
  ['cairn-brain-lint', 'PostToolUse', 'cairn hook post-edit --harness kiro', { matcher: 'write' }],
  ['cairn-session-end', 'SessionEnd', 'cairn hook session-stop --harness kiro'],
]);

export function kiroHooks({ launcher, platform = process.platform } = {}) {
  const start = cairnLauncher(launcher);
  const hook = (name, trigger, command, extra = {}) => ({
    name,
    description: 'cairn:managed-file (written by cairn install; edits are replaced)',
    trigger,
    ...extra,
    action: { type: 'command', command },
    timeout: KIRO_HOOK_TIMEOUT_SECONDS,
    enabled: true,
  });
  return KIRO_HOOK_LINES.flatMap(([name, trigger, line, extra]) => {
    const command = cairnCommandLine(line, start, { shell: hookShell(platform) });
    return command ? [hook(name, trigger, command, extra)] : [];
  });
}

function hooksFile(options) {
  return `${JSON.stringify({ version: 'v1', hooks: kiroHooks(options) }, null, 2)}\n`;
}

// The Kiro workflow of every selected mode that carries a flow, or the problems that keep it out.
// The managed marker sits in the description (recipes take no comment and no unknown key).
export function kiroWorkflows(packs, roles) {
  return selectedModes(packs).filter(({ flow }) => flow !== undefined).map(({ name, route, flow, pack }) => {
    const { nodes, problems } = readFlow(flow, { roles });
    if (problems.length) return { mode: name, pack, problems, workflow: null };
    const description = `${flow.description ?? route} (cairn:managed-file, mode ${name})`;
    return { mode: name, pack, problems, workflow: kiroWorkflow(name, nodes, { agentName: kiroAgentName, description }) };
  });
}

function settingsEntries(settings, target) {
  const keys = Object.keys(settings);
  if (keys.length === 0) return [];
  const renderContent = `${JSON.stringify(settings, null, 2)}\n`;
  return keys.map((key) => ({
    relative: 'settings/cli.json', target, content: JSON.stringify(settings[key]), renderContent, operation: 'setting', name: key,
  }));
}

export const kiroAdapter = Object.freeze({
  id: 'kiro',
  // External packs (`cairn pack add`) are read from this home unless the caller already chose one, so
  // a caller that forgets `withPacksHome` no longer drops the agents of added packs (and their dispatch).
  render(options) {
    return withDefaultPacksHome(resolve(options.home), () => renderKiro(options));
  },
});

// Kiro (CLI and IDE) starts MCP servers without a shell. The entry names Node and the CLI file by
// absolute path on every platform (adapters/cairn-launcher.mjs). `platform` is kept for older callers.
export function kiroMcpLauncher({ platform: _platform, node, cli } = {}) {
  return cairnLauncher({ node, cli });
}

// Kiro Crew (the always-on gateway) keeps its data in KIROCREW_HOME, by default ~/.kiro/crew. It does
// not read ~/.kiro/skills: its user skills live in <crew home>/skills (kiro.dev/docs/crew/capabilities/skills,
// 2026-12-15). When Crew is installed, Cairn's skills are written there too. `crewHome` is for tests.
export function kiroCrewHome(user, env = process.env) {
  return env.KIROCREW_HOME ? resolve(env.KIROCREW_HOME) : join(user, '.kiro', 'crew');
}

async function renderKiro({ home, packs = new Set(DEFAULT_PACKS), models, passthrough, launcher, crewHome }) {
  const root = resolve(home);
  const user = userHome(root);
  const rendered = join(root, 'rendered', 'kiro');
  const instructionText = renderedInstructions(root, packs, instructions);
  const generated = instructionText ? [{
    relative: 'steering/cairn.md',
    target: join(user, '.kiro', 'steering', 'cairn.md'),
    content: `---\ninclusion: always\n---\n\n<!-- cairn:managed-file -->\n\n${instructionText}\n`,
    operation: 'file',
  }] : [];
  const servers = availableServers(packs);
  const native = passthrough ?? readPassthrough({ home: root });
  const mcpLauncher = kiroMcpLauncher(launcher);
  // The user's tiers layered on the tier set and catalogues the enabled packs contribute.
  const modelConfig = withPackModels(models ?? readModelsConfig({ home: root }), selectedPackModels(packs));
  const selectedAgents = selectedPackAgents(packs).map((agent) => renderableAgent(agent, { packs, harness: 'kiro' }));
  const dispatchable = dispatchableRoles({ packs, harness: 'kiro' }).map(kiroAgentName);
  for (const agent of selectedAgents) {
    const tier = effectiveTier(agent.name, agent.tier, modelConfig);
    generated.push({
      relative: `agents/${kiroAgentName(agent.name)}.json`,
      target: join(user, '.kiro', 'agents', `${kiroAgentName(agent.name)}.json`),
      content: kiroAgentFile(agent, {
        model: agentModel('kiro', agent.name, tier, modelConfig),
        tools: kiroTools(agent, { servers, dispatchable }),
        steering: generated.some(({ relative }) => relative === 'steering/cairn.md'),
        extra: agentPassthrough(native, FILE_TOOLS.kiro, agent.name).set,
      }),
      operation: 'file',
    });
  }
  const crew = crewHome ?? kiroCrewHome(user);
  const withCrew = existsSync(crew);
  for (const entry of renderedSkills(root, packs).skills) {
    generated.push({
      relative: join('skills', entry.name, 'SKILL.md'),
      target: join(user, '.kiro', 'skills', entry.name, 'SKILL.md'),
      content: skillFile(entry.content),
      operation: 'file',
    });
    if (withCrew) generated.push({
      relative: join('crew', 'skills', entry.name, 'SKILL.md'),
      target: join(crew, 'skills', entry.name, 'SKILL.md'),
      content: skillFile(entry.content),
      operation: 'file',
    });
  }
  // Mode flows become Kiro workflow recipes (`/workflow run cairn-<mode> --task "..."`), each step
  // run by the role's own cairn-<role> agent. A flow naming a role this install does not render, or
  // failing validation, is left out (`cairn check` reports it as kiro-workflow).
  for (const { workflow } of kiroWorkflows(packs, selectedAgents.map(({ name }) => name))) {
    if (!workflow) continue;
    generated.push({
      relative: `workflows/${workflow.name}.workflow.json`,
      target: join(user, '.kiro', 'workflows', `${workflow.name}.workflow.json`),
      content: `${JSON.stringify(workflow, null, 2)}\n`,
      operation: 'file',
    });
  }
  generated.push(
    ...managedMcpEntries({
      packs,
      harness: 'kiro',
      relative: 'settings/mcp.json',
      target: join(user, '.kiro', 'settings', 'mcp.json'),
      extra: (server) => mcpPassthrough(native, 'kiro', server).set,
      entry: (value) => launchedEntry(value, mcpLauncher),
    }),
    // Kiro CLI settings the user hands to Cairn (passthrough kiro.settings), one merged key each.
    ...settingsEntries(settingsPassthrough(native, 'kiro').set, join(user, '.kiro', 'settings', 'cli.json')),
    {
      relative: 'hooks/cairn.json',
      target: join(user, '.kiro', 'hooks', 'cairn.json'),
      content: hooksFile({ launcher, platform: launcher?.platform }),
      operation: 'file',
    },
  );
  const manifest = {
    schemaVersion: 1,
    adapter: 'kiro',
    files: generated.map(({ relative: path, target, content, renderContent, operation, name }) => ({
      rendered: path.replaceAll('\\', '/'),
      target,
      hash: sha256(Buffer.from(renderContent ?? content)),
      operation,
      ...(name ? { name } : {}),
    })),
  };
  const entries = renderAndInstallEntries(generated, rendered);
  entries.push({
    path: join(rendered, 'manifest.json'),
    name: 'manifest',
    content: `${JSON.stringify(manifest, null, 2)}\n`,
    operation: 'file',
  });
  return entries;
}
