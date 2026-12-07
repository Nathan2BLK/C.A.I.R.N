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

function toolMap(agent) {
  const map = { read: 'read', search: 'search', edit: 'edit', run: 'execute', cairn: 'execute', dispatch: 'task', 'edit-brain': 'edit', 'edit-docs': 'edit', web: 'web', todo: 'todo' };
  const tools = agent.tools.map((tool) => map[tool]).filter(Boolean);
  // VS Code treats `tools` as an allowlist, so MCP tools need an explicit server entry.
  if (agent.tools.includes('cairn')) tools.push('cairn/*');
  return [...new Set(tools)];
}

function agentFile(agent) {
  const tools = toolMap(agent);
  return `---
name: ${agent.name}
description: ${JSON.stringify(agent.description)}
${tools.length ? `tools: [${tools.join(', ')}]\n` : ''}\
user-invocable: ${agent.name === 'coordinator'}
---

<!-- cairn:managed-file -->

# ${agent.name}

${agent.contract}
`;
}

export const copilotAdapter = Object.freeze({
  id: 'copilot',
  async render({ home, packs = new Set(['team', 'brain-skill']) }) {
    const root = resolve(home);
    const user = userHome(root);
    const rendered = join(root, 'rendered', 'copilot');
    const selectedAgents = [
      ...(packs.has('team') ? definitions : []),
      ...(packs.has('example-org') ? example-orgDefinitions : []),
    ];
    const generated = selectedAgents.map((agent) => ({
      relative: join('agents', `${agent.name}.agent.md`),
      target: join(user, '.copilot', 'agents', `${agent.name}.agent.md`),
      content: agentFile(agent),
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
    generated.push({
        relative: 'mcp-config.json',
        target: join(user, '.copilot', 'mcp-config.json'),
        content: JSON.stringify({ type: 'stdio', command: 'cairn', args: ['mcp', 'serve'] }),
        renderContent: `${JSON.stringify({
          mcpServers: {
            cairn: { type: 'stdio', command: 'cairn', args: ['mcp', 'serve'] },
          },
        }, null, 2)}\n`,
        operation: 'mcp',
        name: 'cairn',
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
    const entries = generated.flatMap((entry) => {
      const output = {
        path: entry.target,
        name: entry.name ?? `file:${entry.relative}`,
        content: entry.content,
        operation: entry.operation,
      };
      const render = {
        path: join(rendered, entry.relative),
        name: `render:${entry.relative}`,
        content: entry.renderContent ?? entry.content,
        operation: 'file',
      };
      return [render, output];
    });
    entries.push({
      path: join(rendered, 'manifest.json'),
      name: 'manifest',
      content: `${JSON.stringify(manifest, null, 2)}\n`,
      operation: 'file',
    });
    return entries;
  },
});
