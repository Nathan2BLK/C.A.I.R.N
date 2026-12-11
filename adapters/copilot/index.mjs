import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderableAgent } from '../../core/agents/roster.mjs';
import { agentModel, effectiveTier, readModelsConfig } from '../../core/config/models.mjs';
import { withPackModels } from '../../core/config/pack-models.mjs';
import { sha256 } from '../../core/install/state.mjs';
import { selectedPackAgents, selectedPackModels, withDefaultPacksHome } from '../../core/packs.mjs';
import { copilotTools } from '../capabilities.mjs';
import { DEFAULT_PACKS, availableServers, managedMcpEntries, renderAndInstallEntries } from '../pack-data.mjs';
import { renderedInstructions, renderedSkills, skillFile } from '../skills.mjs';

const packRoot = fileURLToPath(new URL('../../packs/core/', import.meta.url));
const instructions = readFileSync(join(packRoot, 'instructions.md'), 'utf8').trimEnd();

function userHome(cairnRoot) {
  return basename(cairnRoot) === '.cairn' ? dirname(cairnRoot) : cairnRoot;
}

// Only the coordinator is offered in the agent picker; specialists are dispatched by it.
export const isUserInvocable = (agent) => agent.name === 'coordinator';

function agentFile(agent, servers, model) {
  // Copilot and VS Code treat `tools` as an allowlist: MCP servers need explicit `<server>/*` entries.
  const tools = copilotTools(agent, { servers });
  return `---
name: ${agent.name}
description: ${JSON.stringify(agent.description)}
${tools ? `tools: [${tools.join(', ')}]\n` : ''}\
user-invocable: ${isUserInvocable(agent)}
${model ? `model: ${JSON.stringify(model)}\n` : ''}\
---

<!-- cairn:managed-file -->

# ${agent.name}

${agent.contract}
`;
}

export const copilotAdapter = Object.freeze({
  id: 'copilot',
  // External packs are read from this home unless the caller already chose one (see the Kiro adapter).
  render(options) {
    return withDefaultPacksHome(resolve(options.home), () => this.renderIn(options));
  },
  async renderIn({ home, packs = new Set(DEFAULT_PACKS), models }) {
    const root = resolve(home);
    const user = userHome(root);
    const rendered = join(root, 'rendered', 'copilot');
    const servers = availableServers(packs);
    // The user's tiers layered on the tier set and catalogues the enabled packs contribute.
    const modelConfig = withPackModels(models ?? readModelsConfig({ home: root }), selectedPackModels(packs));
    const generated = selectedPackAgents(packs).map((agent) => ({
      relative: join('agents', `${agent.name}.agent.md`),
      target: join(user, '.copilot', 'agents', `${agent.name}.agent.md`),
      content: agentFile(renderableAgent(agent, { packs, harness: 'copilot' }), servers,
        agentModel('copilot', agent.name, effectiveTier(agent.name, agent.tier, modelConfig), modelConfig)),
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
    generated.push(...managedMcpEntries({
      packs, harness: 'copilot', relative: 'mcp-config.json', target: join(user, '.copilot', 'mcp-config.json'),
    }));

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
