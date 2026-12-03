import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { findVault, loadVaultConfig } from '../../core/brain/config.mjs';
import { markedBlocksIntact } from '../../core/install/blocks.mjs';
import { cairnHome, readJson, sha256 } from '../../core/install/state.mjs';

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
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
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
  const report = {
    node: {
      version: process.versions.node,
      minimum: minimumNodeMajor,
      supported: nodeMajor >= minimumNodeMajor,
    },
    sqlite: sqliteCheck(),
    git: gitCheck(),
    vault: { path: vault, found: Boolean(vault), schemaVersion: schema, v2: schema === 2 },
    backup: { configured: Boolean(config.backup?.remote) },
    installedBlocks: { manifest: Boolean(manifest.files), intact: blocks.every(({ intact }) => intact), files: blocks },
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
    console.table({
      SQLite: `${report.sqlite.available ? 'yes' : 'no'} / FTS5 ${report.sqlite.fts5 ? 'yes' : 'no'}`,
      Git: report.git.available ? 'yes' : 'no',
      Vault: report.vault.found ? report.vault.path : 'not found',
      'Vault v2': report.vault.v2 ? 'yes' : 'no',
      Backup: report.backup.configured ? 'configured' : 'not configured',
      'Installed blocks': report.installedBlocks.intact ? 'intact' : 'changed',
    });
  }

  return report.node.supported ? 0 : 1;
}
