import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../../core/install/state.mjs';
import { renderedInstructions, renderedSkills, skillFile } from '../skills.mjs';

const packRoot = fileURLToPath(new URL('../../packs/team/', import.meta.url));
const example-orgRoot = fileURLToPath(new URL('../../packs/example-org/', import.meta.url));
const definitions = JSON.parse(readFileSync(join(packRoot, 'agents.json'), 'utf8')).agents;
const example-orgDefinitions = JSON.parse(readFileSync(join(example-orgRoot, 'agents.json'), 'utf8')).agents;
const instructions = readFileSync(join(packRoot, 'instructions.md'), 'utf8').trimEnd();

function userHome(cairnRoot) {
  return basename(cairnRoot) === '.cairn' ? dirname(cairnRoot) : cairnRoot;
}

// Role contracts load on demand (manual inclusion); only steering/cairn.md is always included.
function steeringFile(agent) {
  return `---
inclusion: manual
---

<!-- cairn:managed-file -->

# Cairn ${agent.name}

${agent.contract}

Tier: ${agent.tier}

Tool capabilities: ${agent.tools.join(', ')}
`;
}

const kiroRoleNote = `## Kiro note

Role contracts are not loaded every turn: each lives in \`~/.kiro/steering/cairn-<role>.md\` (for example \`cairn-planner.md\`). Before dispatching a role, read its file and put the contract in the brief; when no subagent is available, apply that role's contract yourself for that step.`;

function kiroAgentFile(agent) {
  return `${JSON.stringify({
    name: `cairn-${agent.name}`,
    description: agent.description,
    prompt: `<!-- cairn:managed-file -->\n\n${agent.contract}\n\n${kiroRoleNote}`,
    tools: ['*'],
    includeMcpJson: true,
    resources: ['file://~/.kiro/steering/cairn.md'],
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
  async render({ home, packs = new Set(['team', 'brain-skill']) }) {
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
    const selectedAgents = [
      ...(packs.has('team') ? definitions : []),
      ...(packs.has('example-org') ? example-orgDefinitions : []),
    ];
    for (const agent of selectedAgents.filter(({ name }) => name === 'coordinator')) {
      generated.push({
        relative: `agents/cairn-${agent.name}.json`,
        target: join(user, '.kiro', 'agents', `cairn-${agent.name}.json`),
        content: kiroAgentFile(agent),
        operation: 'file',
      });
    }
    for (const agent of selectedAgents) {
      generated.push({
        relative: `steering/cairn-${agent.name}.md`,
        target: join(user, '.kiro', 'steering', `cairn-${agent.name}.md`),
        content: steeringFile(agent),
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
      {
        relative: 'settings/mcp.json',
        target: join(user, '.kiro', 'settings', 'mcp.json'),
        content: JSON.stringify({ command: 'cairn', args: ['mcp', 'serve'] }),
        renderContent: `${JSON.stringify({
          mcpServers: {
            cairn: { command: 'cairn', args: ['mcp', 'serve'] },
          },
        }, null, 2)}\n`,
        operation: 'mcp',
        name: 'cairn',
      },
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
    const entries = generated.flatMap((entry) => [
      {
        path: join(rendered, entry.relative),
        name: `render:${entry.relative}`,
        content: entry.renderContent ?? entry.content,
        operation: 'file',
      },
      {
        path: entry.target,
        name: entry.name ?? `file:${entry.relative}`,
        content: entry.content,
        operation: entry.operation,
      },
    ]);
    entries.push({
      path: join(rendered, 'manifest.json'),
      name: 'manifest',
      content: `${JSON.stringify(manifest, null, 2)}\n`,
      operation: 'file',
    });
    return entries;
  },
});
