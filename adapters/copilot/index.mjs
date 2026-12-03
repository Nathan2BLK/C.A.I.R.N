import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../../core/install/state.mjs';

const packRoot = fileURLToPath(new URL('../../packs/team/', import.meta.url));
const brainSkillRoot = fileURLToPath(new URL('../../packs/brain-skill/', import.meta.url));
const definitions = JSON.parse(readFileSync(join(packRoot, 'agents.json'), 'utf8')).agents;
const instructions = readFileSync(join(packRoot, 'instructions.md'), 'utf8').trimEnd();
const skill = readFileSync(join(brainSkillRoot, 'SKILL.md'), 'utf8');

function userHome(cairnRoot) {
  return basename(cairnRoot) === '.cairn' ? dirname(cairnRoot) : cairnRoot;
}

function toolMap(agent) {
  const map = { read: 'read', search: 'search', edit: 'edit', run: 'execute', cairn: 'execute', dispatch: 'task', 'edit-brain': 'edit', 'edit-docs': 'edit' };
  return [...new Set(agent.tools.map((tool) => map[tool]).filter(Boolean))];
}

function agentFile(agent) {
  return `---
name: ${agent.name}
description: ${JSON.stringify(agent.description)}
tools: [${toolMap(agent).join(', ')}]
user-invocable: ${agent.name === 'coordinator'}
---

<!-- cairn:managed-file -->

# ${agent.name}

${agent.contract}
`;
}

export const copilotAdapter = Object.freeze({
  id: 'copilot',
  async render({ home }) {
    const root = resolve(home);
    const user = userHome(root);
    const rendered = join(root, 'rendered', 'copilot');
    const generated = definitions.map((agent) => ({
      relative: join('agents', `${agent.name}.agent.md`),
      target: join(user, '.copilot', 'agents', `${agent.name}.agent.md`),
      content: agentFile(agent),
      operation: 'file',
    }));
    generated.push(
      {
        relative: 'copilot-instructions.md',
        target: join(user, '.copilot', 'copilot-instructions.md'),
        content: instructions,
        operation: 'block',
        name: 'cairn-instructions',
      },
      {
        relative: join('skills', 'cairn', 'SKILL.md'),
        target: join(user, '.copilot', 'skills', 'cairn', 'SKILL.md'),
        content: `${skill.replace('\n---\n', '\n---\n\n<!-- cairn:managed-file -->\n', 1)}`,
        operation: 'file',
      },
      {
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
      },
    );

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
