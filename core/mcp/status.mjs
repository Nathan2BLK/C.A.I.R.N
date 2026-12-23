import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { userHome, vscodeUserDirectory } from '../install/paths.mjs';
import { selectedMcpServers, selectedPackAgents } from '../packs.mjs';
import { requestedServers, serverEntry } from './declarations.mjs';
import { launchedEntry } from '../../adapters/cairn-launcher.mjs';
import { serverTable, tomlServers } from '../../adapters/codex/toml.mjs';
import { parseJson, readFileWithStat } from '../fs/json.mjs';

// Which MCP servers the enabled agents request, and whether each tool's MCP config has them.
// Only the server names (keys) of a config are read; values (URLs, headers, tokens) never are,
// and suggested snippets are built from the pack declaration, never from the user's config.

/** The MCP config files each tool reads, in lookup order. VS Code also reads the Copilot file. */
export function mcpConfigFiles(root, env = process.env) {
  const home = userHome(root);
  const copilot = { path: join(home, '.copilot', 'mcp-config.json'), collection: 'mcpServers' };
  return {
    copilot: [copilot],
    vscode: [copilot, { path: join(vscodeUserDirectory(root, env), 'mcp.json'), collection: 'servers' }],
    kiro: [{ path: join(home, '.kiro', 'settings', 'mcp.json'), collection: 'mcpServers' }],
    'claude-code': [
      { path: join(home, '.claude', 'skills', 'cairn', '.claude-plugin', 'plugin.json'), collection: 'mcpServers' },
      { path: join(home, '.claude.json'), collection: 'mcpServers' },
    ],
    // Cairn's profile first (codex --profile cairn), then the file every Codex session reads.
    codex: ['cairn.config.toml', 'config.toml'].map((file) => ({ path: join(home, '.codex', file), collection: 'mcp_servers', format: 'toml' })),
  };
}

/** Whether a tool is present on this machine (its home folder exists). */
export function toolPresent(root, harness, env = process.env) {
  const home = userHome(root);
  if (harness === 'copilot') return existsSync(join(home, '.copilot'));
  if (harness === 'kiro') return existsSync(join(home, '.kiro'));
  if (harness === 'claude-code') return existsSync(join(home, '.claude'));
  if (harness === 'codex') return existsSync(join(home, '.codex'));
  if (harness === 'vscode') return existsSync(dirname(vscodeUserDirectory(root, env)));
  return false;
}

// The server names in one config file; `null` when the file is missing, `{ error }` when unreadable
// or larger than MAX_CONFIG_BYTES (a tool's MCP config is a few KB; never parse an arbitrary file).
export const MAX_CONFIG_BYTES = 1024 * 1024;
function serverKeys({ path, collection, format }) {
  let text;
  try {
    ({ text } = readFileWithStat(path, { maxBytes: MAX_CONFIG_BYTES }));
  } catch (cause) {
    if (cause.code === 'ENOENT') return null;
    return { error: 'not readable' };
  }
  if (text === null) return { error: 'larger than 1 MB' };
  if (format === 'toml') return tomlServers(text);
  try {
    const value = parseJson(text);
    const servers = value?.[collection];
    return new Set(servers && typeof servers === 'object' && !Array.isArray(servers) ? Object.keys(servers) : []);
  } catch {
    return { error: 'not valid JSON' };
  }
}

/**
 * Status per requested server and harness: configured, missing, provided (the tool supplies it),
 * managed (this install writes it; only with `plannedManaged`), n/a (not declared for that tool),
 * unreadable (config is not JSON). Findings: missing and unreadable (warn), undeclared (warn).
 */
export function mcpStatus({ root, packs, harnesses, plannedManaged = false, env = process.env, catalog }) {
  const findings = [];
  let declarations;
  let agents;
  try {
    // `catalog` ({ servers, agents }) is a test seam; the default is the selected packs.
    declarations = new Map((catalog?.servers ?? selectedMcpServers(packs)).map((server) => [server.name, server]));
    agents = catalog?.agents ?? selectedPackAgents(packs);
  } catch (error) {
    findings.push({ rule: 'mcp-declaration-invalid', severity: 'warn', message: `MCP access not checked: ${error.message}` });
    return { servers: [], findings };
  }
  const requests = new Map();
  for (const agent of agents) {
    for (const server of requestedServers(agent.tools)) {
      if (!requests.has(server)) requests.set(server, []);
      requests.get(server).push(agent.name);
    }
  }
  const files = mcpConfigFiles(root, env);
  const keys = new Map();
  const keysOf = (file) => {
    if (!keys.has(file.path)) keys.set(file.path, serverKeys(file));
    return keys.get(file.path);
  };
  const servers = [];
  for (const [server, requestedBy] of [...requests].sort(([left], [right]) => left.localeCompare(right))) {
    const declaration = declarations.get(server);
    const status = {};
    if (!declaration) {
      findings.push({
        rule: 'mcp-undeclared', severity: 'warn', server, agents: requestedBy,
        message: `${requestedBy.join(', ')} request${requestedBy.length > 1 ? '' : 's'} mcp:${server}, which no enabled pack declares.`,
      });
      servers.push({ server, agents: requestedBy, declared: false, managed: false, status });
      continue;
    }
    for (const harness of harnesses) {
      if (!declaration.harnesses.includes(harness)) { status[harness] = 'n/a'; continue; }
      if (declaration.provided?.includes(harness)) { status[harness] = 'provided'; continue; }
      if (plannedManaged && declaration.managed) { status[harness] = 'managed'; continue; }
      const results = files[harness].map((file) => ({ file, keys: keysOf(file) }));
      if (results.some(({ keys: found }) => found instanceof Set && found.has(server))) { status[harness] = 'configured'; continue; }
      const unreadable = results.find(({ keys: found }) => found?.error);
      const primary = harness === 'codex' ? files[harness][1] : files[harness][0];
      if (unreadable) {
        status[harness] = 'unreadable';
        findings.push({
          rule: 'mcp-config-unreadable', severity: 'warn', harness, server, agents: requestedBy, file: unreadable.file.path,
          message: `${unreadable.file.path} is ${unreadable.keys.error}; cannot tell whether ${server} is configured for ${harness}.`,
        });
        continue;
      }
      status[harness] = 'missing';
      // VS Code reads the Copilot file first: one finding per server and file is enough.
      if (findings.some((item) => item.rule === 'mcp-missing' && item.server === server && item.file === primary.path)) continue;
      findings.push({
        rule: 'mcp-missing', severity: 'warn', harness, server, agents: requestedBy, file: primary.path,
        message: `${requestedBy.map((name) => `agent ${name}`).join(', ')} request${requestedBy.length > 1 ? '' : 's'} mcp:${server}, not configured in ${primary.path}.`,
        fix: declaration.managed ? 'Run `cairn install --apply`.' : declaration.configure,
        snippet: primary.format === 'toml'
          ? serverTable(server, launchedEntry(serverEntry(declaration, harness))).join('\n')
          : JSON.stringify({ [primary.collection]: { [server]: launchedEntry(serverEntry(declaration, harness === 'vscode' ? 'copilot' : harness)) } }),
      });
    }
    servers.push({ server, agents: requestedBy, declared: true, managed: declaration.managed, pack: declaration.pack, status });
  }
  return { servers, findings };
}
