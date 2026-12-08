import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { findVault, loadVaultConfig } from './brain/config.mjs';
import { brainOnPath, brainOnPathFindings, vaultContractFindings, vaultContractLegacyLines } from './brain/legacy.mjs';
import { checkDrift } from './install/drift.mjs';
import { markedBlocksIntact } from './install/blocks.mjs';
import { userHome, vscodeUserDirectory } from './install/paths.mjs';
import { cairnHome, readJson, sha256 } from './install/state.mjs';
import { mcpStatus } from './mcp/status.mjs';
import { installPackNames } from './packs.mjs';
import { assessNodeVersion } from './security/node-policy.mjs';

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

/**
 * The `cairn doctor --json` report: node, drift, sqlite, git, vault, backup, installed blocks, tools,
 * MCP access of the enabled agents, the `brain` on PATH, and `findings[]` (rule, severity, message,
 * optional fix) for everything that needs the user. `env` is a test seam.
 */
export function doctorReport({ home, vault: explicitVault, env = process.env } = {}) {
  const node = assessNodeVersion();
  const root = cairnHome(home);
  const vault = explicitVault ? (existsSync(explicitVault) ? explicitVault : null) : findVault();
  const config = readJson(join(root, 'config.json'), {});
  const manifest = readJson(join(root, 'rendered', 'install', 'manifest.json'), { files: [] });
  const blocks = [];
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
  const tools = toolChecks(root);
  // MCP access is checked where Cairn is installed: that is where its agents run.
  let mcp;
  try {
    mcp = mcpStatus({ root, packs: installPackNames({ home: root }), harnesses: tools.filter(({ configured }) => configured).map(({ id }) => id), env });
  } catch (error) {
    mcp = { servers: [], findings: [{ rule: 'mcp-declaration-invalid', severity: 'warn', message: `MCP access not checked: ${error.message}` }] };
  }
  const brain = brainOnPath({ env });
  const findings = [
    ...mcp.findings.map((finding) => ({ check: 'mcp', ...finding })),
    ...brainOnPathFindings(brain).map((finding) => ({ check: 'brain', ...finding })),
    ...vaultContractFindings(vaultContractLegacyLines(vault)).map((finding) => ({ check: 'vault', ...finding })),
  ];
  return {
    node,
    drift,
    sqlite: sqliteCheck(),
    git: gitCheck(),
    vault: { path: vault, found: Boolean(vault), schemaVersion: schema, v2: schema === 2 },
    backup: { configured: Boolean(config.backup?.remote) },
    installedBlocks: { manifest: Boolean(manifest.files), intact: blocks.every(({ intact }) => intact), files: blocks },
    tools,
    mcp: { servers: mcp.servers },
    brainOnPath: brain,
    findings,
  };
}
