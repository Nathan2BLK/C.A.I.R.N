import { join, resolve } from 'node:path';

// VS Code (classic chat and Agents window) reads agents, instructions, skills and
// MCP servers from ~/.copilot, which the Copilot adapter writes. Writing the old
// Code/User files as well only triggers "migrate" prompts, so this adapter renders
// a manifest only. Installs remove the Code/User/mcp.json entry older versions wrote.
export const vscodeAdapter = Object.freeze({
  id: 'vscode',
  async render({ home }) {
    const manifest = {
      schemaVersion: 1,
      adapter: 'vscode',
      files: [],
      note: 'Uses the Copilot adapter output in ~/.copilot',
    };
    return [{
      path: join(resolve(home), 'rendered', 'vscode', 'manifest.json'),
      name: 'manifest',
      content: `${JSON.stringify(manifest, null, 2)}\n`,
      operation: 'file',
    }];
  },
});
