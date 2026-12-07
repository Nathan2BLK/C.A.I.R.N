import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { findVault, loadVaultConfig } from '../../core/brain/config.mjs';
import { checkDrift } from '../../core/install/drift.mjs';
import { markedBlocksIntact } from '../../core/install/blocks.mjs';
import { userHome, vscodeUserDirectory } from '../../core/install/paths.mjs';
import { cairnHome, readJson, sha256 } from '../../core/install/state.mjs';
import { assessNodeVersion } from '../../core/security/node-policy.mjs';

function toolChecks(root) {
  const home = userHome(root);
  const vscodeUser = vscodeUserDirectory(root);
  return [
    {
      id: 'copilot',
      name: 'Copilot CLI',
      path: join(home, '.copilot'),
      artifacts: [join(home, '.copilot', 'agents', 'coordinator.agent.md'), join(home, '.copilot', 'mcp-config.json')],
    },
    {
      id: 'vscode',
      name: 'VS Code',
      path: dirname(vscodeUser),
      artifacts: [join(home, '.copilot', 'agents', 'coordinator.agent.md'), join(home, '.copilot', 'mcp-config.json')],
    },
    {
      id: 'kiro',
      name: 'Kiro',
      path: join(home, '.kiro'),
      artifacts: [join(home, '.kiro', 'steering', 'cairn.md'), join(home, '.kiro', 'settings', 'mcp.json')],
    },
  ].map(({ artifacts, ...tool }) => {
    const configured = artifacts.every((path) => existsSync(path));
    return { ...tool, detected: existsSync(tool.path), configured, status: configured ? 'installed' : 'not installed' };
  });
}

function sqliteCheck() {
  try {
    const require = createRequire(import.meta.url);
    const { DatabaseSync } = require('node:sqlite');
    const database = new DatabaseSync(':memory:');
    database.exec('CREATE VIRTUAL TABLE probe USING fts5(body)');
    database.close();
    return { available: true, fts5: true };
  } catch (error) {
    return { available: false, fts5: false, error: error.message };
  }
}

function gitCheck() {
  try {
    return { available: true, version: execFileSync('git', ['--version'], { encoding: 'utf8' }).trim() };
  } catch {
    return { available: false };
  }
}

export function runDoctor({ json = false, home, vault: explicitVault } = {}) {
  const node = assessNodeVersion();
  const root = cairnHome(home);
  const vault = explicitVault ? (existsSync(explicitVault) ? explicitVault : null) : findVault();
  const config = readJson(join(root, 'config.json'), {});
  const manifest = readJson(join(root, 'rendered', 'install', 'manifest.json'), { files: [] });
  let blocks = [];
  for (const entry of manifest.files ?? []) {
    try {
      const bytes = readFileSync(entry.path);
      blocks.push({
        path: entry.path,
        name: entry.name,
        intact: entry.operation && entry.operation !== 'block'
          ? sha256(bytes) === entry.hash
          : markedBlocksIntact(bytes.toString('utf8'), [entry]),
      });
    } catch {
      blocks.push({ path: entry.path, name: entry.name, intact: false });
    }
  }
  let schema = null;
  if (vault) {
    try {
      schema = loadVaultConfig(vault).schema_version;
    } catch {
      schema = null;
    }
  }
  let drift;
  try {
    const { files, drifted } = checkDrift({ home: root });
    drift = { count: drifted.length, files: drifted.map(({ path, status }) => ({ path, status })), checked: files.length };
  } catch {
    drift = { count: 0, files: [], checked: 0 };
  }
  const report = {
    node,
    drift,
    sqlite: sqliteCheck(),
    git: gitCheck(),
    vault: { path: vault, found: Boolean(vault), schemaVersion: schema, v2: schema === 2 },
    backup: { configured: Boolean(config.backup?.remote) },
    installedBlocks: { manifest: Boolean(manifest.files), intact: blocks.every(({ intact }) => intact), files: blocks },
    tools: toolChecks(root),
  };

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Node ${report.node.version} (${report.node.status}${report.node.minimum ? `; requires >= ${report.node.minimum}` : ''})`);
    console.table(report.tools.map(({ name, detected, status, path }) => ({
      Tool: name,
      Detected: detected ? 'yes' : 'no',
      Adapter: status,
      Path: path,
    })));
    console.table({
      SQLite: `${report.sqlite.available ? 'yes' : 'no'} / FTS5 ${report.sqlite.fts5 ? 'yes' : 'no'}`,
      Git: report.git.available ? 'yes' : 'no',
      Vault: report.vault.found ? report.vault.path : 'not found',
      'Vault v2': report.vault.v2 ? 'yes' : 'no',
      Backup: report.backup.configured ? 'configured' : 'not configured',
      'Installed blocks': report.installedBlocks.intact ? 'intact' : 'changed',
      Drift: drift.count === 0 ? 'none'
        : `${drift.count} (${drift.files.slice(0, 3).map(({ path, status }) => `${path} [${status}]`).join(', ')}${drift.count > 3 ? ', ...' : ''})`,
    });
  }

  return 0;
}
