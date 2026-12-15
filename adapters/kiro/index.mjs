import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatchableRoles, renderableAgent } from '../../core/agents/roster.mjs';
import { agentModel, effectiveTier, readModelsConfig } from '../../core/config/models.mjs';
import { withPackModels } from '../../core/config/pack-models.mjs';
import { agentPassthrough, FILE_TOOLS, readPassthrough } from '../../core/config/passthrough.mjs';
import { sha256 } from '../../core/install/state.mjs';
import { selectedPackAgents, selectedPackModels, withDefaultPacksHome } from '../../core/packs.mjs';
import { kiroTools } from '../capabilities.mjs';
import { DEFAULT_PACKS, availableServers, managedMcpEntries, renderAndInstallEntries } from '../pack-data.mjs';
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

const kiroCoordinatorNote = `## Kiro note

Each role of your team is a Kiro agent named \`cairn-<role>\` (the role name with a \`cairn-\` prefix). Start it as a sub-agent by that name and put everything it needs in the brief: it does not see this conversation. When a role is not available, apply its contract yourself for that step.`;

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
// kiro.dev/docs/cli/v3/hooks-migration). SessionStart stdout is added to the agent's context;
// SessionEnd output is never read. The managed marker sits in each hook's description.

function hooksFile() {
  const hook = (name, trigger, command) => ({
    name,
    description: 'cairn:managed-file (written by cairn install; edits are replaced)',
    trigger,
    action: { type: 'command', command },
    enabled: true,
  });
  return `${JSON.stringify({
    version: 'v1',
    hooks: [
      hook('cairn-session-start', 'SessionStart', 'cairn hook session-start --harness kiro'),
      hook('cairn-session-end', 'SessionEnd', 'cairn hook session-stop --harness kiro'),
    ],
  }, null, 2)}\n`;
}

export const kiroAdapter = Object.freeze({
  id: 'kiro',
  // External packs (`cairn pack add`) are read from this home unless the caller already chose one, so
  // a caller that forgets `withPacksHome` no longer drops the agents of added packs (and their dispatch).
  render(options) {
    return withDefaultPacksHome(resolve(options.home), () => renderKiro(options));
  },
});

async function renderKiro({ home, packs = new Set(DEFAULT_PACKS), models, passthrough }) {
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
  for (const entry of renderedSkills(root, packs).skills) generated.push({
      relative: join('skills', entry.name, 'SKILL.md'),
      target: join(user, '.kiro', 'skills', entry.name, 'SKILL.md'),
      content: skillFile(entry.content),
      operation: 'file',
    });
  generated.push(
    ...managedMcpEntries({
      packs, harness: 'kiro', relative: 'settings/mcp.json', target: join(user, '.kiro', 'settings', 'mcp.json'),
    }),
    {
      relative: 'hooks/cairn.json',
      target: join(user, '.kiro', 'hooks', 'cairn.json'),
      content: hooksFile(),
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
