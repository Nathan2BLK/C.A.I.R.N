import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderableAgent } from '../../core/agents/roster.mjs';
import { agentModel, effectiveTier, readModelsConfig } from '../../core/config/models.mjs';
import { withPackModels } from '../../core/config/pack-models.mjs';
import { agentPassthrough, FILE_TOOLS, frontmatterLines, readPassthrough } from '../../core/config/passthrough.mjs';
import { sha256 } from '../../core/install/state.mjs';
import { selectedPackAgents, selectedPackModels, withDefaultPacksHome } from '../../core/packs.mjs';
import { copilotTools } from '../capabilities.mjs';
import { DEFAULT_PACKS, availableServers, managedMcpEntries, renderAndInstallEntries } from '../pack-data.mjs';
import { renderedInstructions, renderedSkills, skillFile } from '../skills.mjs';
import { cairnLauncher, launchedEntry, shellCommand } from '../cairn-launcher.mjs';

const packRoot = fileURLToPath(new URL('../../packs/core/', import.meta.url));
const instructions = readFileSync(join(packRoot, 'instructions.md'), 'utf8').trimEnd();

function userHome(cairnRoot) {
  return basename(cairnRoot) === '.cairn' ? dirname(cairnRoot) : cairnRoot;
}

// Only the coordinator is offered in the agent picker; specialists are dispatched by it.
export const isUserInvocable = (agent) => agent.name === 'coordinator';

// `extra` are the user's passthrough options (core/config/passthrough.mjs), after Cairn's own keys.
function agentFile(agent, servers, cairnModel, { model: userModel, ...extra } = {}) {
  // A passthrough `model` exists only when the user allowed it; it then replaces Cairn's (one key, not two).
  const model = userModel !== undefined ? userModel : cairnModel;
  // Copilot and VS Code treat `tools` as an allowlist: MCP servers need explicit `<server>/*` entries.
  const tools = copilotTools(agent, { servers });
  // A specialist Copilot starts does not get copilot-instructions.md by itself (seen on Copilot CLI 1.0.129): without
  // `include-custom-instructions` your rules stop at the coordinator, with nothing said. The session agent has them.
  return `---
name: ${agent.name}
description: ${JSON.stringify(agent.description)}
${tools ? `tools: [${tools.join(', ')}]\n` : ''}\
user-invocable: ${isUserInvocable(agent)}
${isUserInvocable(agent) || 'include-custom-instructions' in extra ? '' : 'include-custom-instructions: true\n'}\
${model ? `model: ${JSON.stringify(model)}\n` : ''}\
${frontmatterLines(extra).map((line) => `${line}\n`).join('')}\
---

<!-- cairn:managed-file -->

# ${agent.name}

${agent.contract}
`;
}

// Event, words after the Cairn launcher, and the tools it follows (a regular expression over the tool's name).
export const COPILOT_HOOKS = Object.freeze([
  ['sessionStart', ['hook', 'session-start', '--harness', 'copilot']],
  ['postToolUse', ['hook', 'post-edit', '--harness', 'copilot'], '^(create|edit|apply_patch)$'],
]);
export const COPILOT_HOOK_TIMEOUT_SECONDS = 10;

/**
 * ~/.copilot/hooks/cairn.json, a file of Cairn's own: the brain digest at the start of a session and
 * the check of a brain note after an edit, as Kiro and Claude Code already have. Each shell gets its own command line; one it cannot take safely is left out.
 */
export function copilotHooks({ launcher } = {}) {
  const start = cairnLauncher(launcher);
  const hooks = {};
  for (const [event, words, matcher] of COPILOT_HOOKS) {
    const lines = Object.fromEntries([['bash', 'posix'], ['powershell', 'powershell']]
      .map(([key, shell]) => [key, shellCommand(start, words, { shell })]).filter(([, line]) => line));
    if (Object.keys(lines).length) hooks[event] = [{ type: 'command', ...(matcher ? { matcher } : {}), ...lines, timeoutSec: COPILOT_HOOK_TIMEOUT_SECONDS, comment: 'cairn:managed-file' }];
  }
  return Object.keys(hooks).length ? { version: 1, hooks } : null;
}

export const copilotAdapter = Object.freeze({
  id: 'copilot',
  // External packs are read from this home unless the caller already chose one (see the Kiro adapter).
  render(options) {
    return withDefaultPacksHome(resolve(options.home), () => this.renderIn(options));
  },
  // `launcher` ({ node, cli }) is a test seam; the default is the Node and CLI running this install.
  async renderIn({ home, packs = new Set(DEFAULT_PACKS), models, passthrough, launcher }) {
    const root = resolve(home);
    const user = userHome(root);
    const rendered = join(root, 'rendered', 'copilot');
    const servers = availableServers(packs);
    const native = passthrough ?? readPassthrough({ home: root });
    // The user's tiers layered on the tier set and catalogues the enabled packs contribute.
    const modelConfig = withPackModels(models ?? readModelsConfig({ home: root }), selectedPackModels(packs));
    const generated = selectedPackAgents(packs).map((agent) => ({
      relative: join('agents', `${agent.name}.agent.md`),
      target: join(user, '.copilot', 'agents', `${agent.name}.agent.md`),
      content: agentFile(renderableAgent(agent, { packs, harness: 'copilot' }), servers,
        agentModel('copilot', agent.name, effectiveTier(agent.name, agent.tier, modelConfig), modelConfig),
        agentPassthrough(native, FILE_TOOLS.copilot, agent.name).set),
      operation: 'file',
    }));
    const instructionText = renderedInstructions(root, packs, instructions);
    if (instructionText) generated.push({
        relative: 'copilot-instructions.md',
        target: join(user, '.copilot', 'copilot-instructions.md'),
        content: instructionText,
        operation: 'block',
        name: 'cairn-instructions',
      });
    for (const entry of renderedSkills(root, packs).skills) generated.push({
        relative: join('skills', entry.name, 'SKILL.md'),
        target: join(user, '.copilot', 'skills', entry.name, 'SKILL.md'),
        content: skillFile(entry.content),
        operation: 'file',
      });
    // Copilot CLI and VS Code (which shares this file) start the server from the workspace folder: the
    // entry names Node and the Cairn CLI by absolute path, never a bare `cairn` looked up there first.
    const start = cairnLauncher(launcher);
    generated.push(...managedMcpEntries({
      packs, harness: 'copilot', relative: 'mcp-config.json', target: join(user, '.copilot', 'mcp-config.json'),
      entry: (value) => launchedEntry(value, start),
    }));
    const hooks = copilotHooks({ launcher });
    if (hooks) generated.push({
      relative: join('hooks', 'cairn.json'),
      target: join(user, '.copilot', 'hooks', 'cairn.json'),
      content: `${JSON.stringify(hooks, null, 2)}\n`,
      operation: 'file',
    });

    const manifest = {
      schemaVersion: 1,
      adapter: 'copilot',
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
  },
});
