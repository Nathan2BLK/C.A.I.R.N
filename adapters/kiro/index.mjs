import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderableAgent } from '../../core/agents/roster.mjs';
import { effectiveModel, effectiveTier, readModelsConfig } from '../../core/config/models.mjs';
import { sha256 } from '../../core/install/state.mjs';
import { selectedPackAgents } from '../../core/packs.mjs';
import { assertCapabilities } from '../capabilities.mjs';
import { DEFAULT_PACKS, availableServers, managedMcpEntries, renderAndInstallEntries } from '../pack-data.mjs';
import { renderedInstructions, renderedSkills, skillFile } from '../skills.mjs';

const packRoot = fileURLToPath(new URL('../../packs/core/', import.meta.url));
const instructions = readFileSync(join(packRoot, 'instructions.md'), 'utf8').trimEnd();

function userHome(cairnRoot) {
  return basename(cairnRoot) === '.cairn' ? dirname(cairnRoot) : cairnRoot;
}

// Role contracts load on demand (manual inclusion); only steering/cairn.md is always included.
// Specialists are steering files the coordinator applies, so their MCP servers come from the
// coordinator (`tools: ['*']`, `includeMcpJson`); the capability line documents what they need.
function steeringFile(agent, servers) {
  return `---
inclusion: manual
---

<!-- cairn:managed-file -->

# Cairn ${agent.name}

${agent.contract}

Tier: ${agent.tier}

Tool capabilities: ${assertCapabilities(agent, { servers }).join(', ')}
`;
}

const kiroRoleNote = `## Kiro note

Role contracts are not loaded every turn: each lives in \`~/.kiro/steering/cairn-<role>.md\` (for example \`cairn-researcher.md\`). Before dispatching a role, read its file and put the contract in the brief; when no subagent is available, apply that role's contract yourself for that step.`;

function kiroAgentFile(agent, model) {
  return `${JSON.stringify({
    name: `cairn-${agent.name}`,
    description: agent.description,
    prompt: `<!-- cairn:managed-file -->\n\n${agent.contract}\n\n${kiroRoleNote}`,
    tools: ['*'],
    includeMcpJson: true,
    resources: ['file://~/.kiro/steering/cairn.md'],
    ...(model ? { model } : {}),
  }, null, 2)}\n`;
}

function hooksFile() {
  return `${JSON.stringify({
    version: 1,
    hooks: [
      {
        name: 'cairn-session-start',
        trigger: 'agentSpawn',
        action: { type: 'command', command: 'cairn hook session-start' },
        enabled: true,
      },
      {
        name: 'cairn-session-stop',
        trigger: 'Stop',
        action: { type: 'command', command: 'cairn hook session-stop' },
        enabled: true,
      },
    ],
    }, null, 2).replace(/\{\n/, '{\n  "cairn:managed-file": true,\n')}\n`;
}

export const kiroAdapter = Object.freeze({
  id: 'kiro',
  async render({ home, packs = new Set(DEFAULT_PACKS), models }) {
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
    const modelConfig = models ?? readModelsConfig({ home: root });
    const selectedAgents = selectedPackAgents(packs).map((agent) => renderableAgent(agent, { packs, harness: 'kiro' }));
    for (const agent of selectedAgents.filter(({ name }) => name === 'coordinator')) {
      generated.push({
        relative: `agents/cairn-${agent.name}.json`,
        target: join(user, '.kiro', 'agents', `cairn-${agent.name}.json`),
        content: kiroAgentFile(agent, effectiveModel('kiro', effectiveTier(agent.name, agent.tier, modelConfig), modelConfig)),
        operation: 'file',
      });
    }
    for (const agent of selectedAgents) {
      generated.push({
        relative: `steering/cairn-${agent.name}.md`,
        target: join(user, '.kiro', 'steering', `cairn-${agent.name}.md`),
        content: steeringFile(agent, servers),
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
  },
});
