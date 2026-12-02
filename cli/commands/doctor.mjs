import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const minimumNodeMajor = 22;

function toolChecks() {
  const home = homedir();
  const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');

  return [
    { id: 'copilot', name: 'Copilot CLI', path: join(home, '.copilot') },
    { id: 'vscode', name: 'VS Code', path: join(appData, 'Code') },
    { id: 'kiro', name: 'Kiro', path: join(home, '.kiro') },
  ].map((tool) => ({ ...tool, detected: existsSync(tool.path) }));
}

export function runDoctor({ json = false } = {}) {
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
  const report = {
    node: {
      version: process.versions.node,
      minimum: minimumNodeMajor,
      supported: nodeMajor >= minimumNodeMajor,
    },
    tools: toolChecks(),
  };

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Node ${report.node.version} (${report.node.supported ? 'supported' : `requires >= ${minimumNodeMajor}`})`);
    console.table(report.tools.map(({ name, detected, path }) => ({
      Tool: name,
      Detected: detected ? 'yes' : 'no',
      Path: path,
    })));
  }

  return report.node.supported ? 0 : 1;
}
