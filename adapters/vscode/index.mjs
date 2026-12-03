import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vscodeUserDirectory } from '../../core/install/paths.mjs';
import { sha256 } from '../../core/install/state.mjs';

const packRoot = fileURLToPath(new URL('../../packs/team/', import.meta.url));
const cliPath = fileURLToPath(new URL('../../cli/bin/cairn.mjs', import.meta.url));
const definitions = JSON.parse(readFileSync(join(packRoot, 'agents.json'), 'utf8')).agents;
const instructions = readFileSync(join(packRoot, 'instructions.md'), 'utf8').trimEnd();

function toolMap(agent) {
  const map = {
    read: 'read',
    search: 'search',
    edit: 'edit',
    run: 'execute',
    cairn: 'execute',
    dispatch: 'task',
    'edit-brain': 'edit',
    'edit-docs': 'edit',
  };
  return [...new Set(agent.tools.map((tool) => map[tool]).filter(Boolean))];
}

function agentFile(agent) {
  return `---
name: ${agent.name}
description: ${JSON.stringify(agent.description)}
tools: [${toolMap(agent).join(', ')}]
---

<!-- cairn:managed-file -->

# Cairn ${agent.name}

${agent.contract}
`;
}

function instructionFile() {
  return `---
applyTo: "**"
---

<!-- cairn:managed-file -->

${instructions}
`;
}

export const vscodeAdapter = Object.freeze({
  id: 'vscode',
  async render({ home }) {
    const root = resolve(home);
    const userDirectory = vscodeUserDirectory(root);
    const rendered = join(root, 'rendered', 'vscode');
    const generated = definitions.map((agent) => ({
      relative: join('prompts', `cairn-${agent.name}.agent.md`),
      target: join(userDirectory, 'prompts', `cairn-${agent.name}.agent.md`),
      content: agentFile(agent),
      operation: 'file',
    }));
    generated.push(
      {
        relative: join('prompts', 'cairn.instructions.md'),
        target: join(userDirectory, 'prompts', 'cairn.instructions.md'),
        content: instructionFile(),
        operation: 'file',
      },
      {
        relative: 'mcp.json',
        target: join(userDirectory, 'mcp.json'),
        content: JSON.stringify({ type: 'stdio', command: 'node', args: [cliPath, 'mcp', 'serve'] }),
        renderContent: `${JSON.stringify({
          servers: {
            cairn: { type: 'stdio', command: 'node', args: [cliPath, 'mcp', 'serve'] },
          },
        }, null, 2)}\n`,
        operation: 'mcp',
        collection: 'servers',
        name: 'cairn',
      },
    );
    const manifest = {
      schemaVersion: 1,
      adapter: 'vscode',
      files: generated.map(({ relative, target, content, renderContent, operation, name }) => ({
        rendered: relative.replaceAll('\\', '/'),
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
        ...(entry.collection ? { collection: entry.collection } : {}),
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
