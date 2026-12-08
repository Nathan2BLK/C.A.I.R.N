import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readUserConfig, writeUserConfig } from './config/user-config.mjs';
import { cairnHome } from './install/state.mjs';
import { CORE_MCP_PACKS, loadPackDeclarations } from './mcp/declarations.mjs';
import { PERSONAL_PACK, hasPersonalPack } from './personal/pack.mjs';

const packsRoot = fileURLToPath(new URL('../packs/', import.meta.url));

export function listPackDefinitions() {
  return readdirSync(packsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => {
      try {
        const manifest = JSON.parse(readFileSync(join(packsRoot, name, 'pack.json'), 'utf8'));
        if (manifest.name !== name) throw new Error(`Pack directory ${name} declares ${manifest.name}`);
        return manifest;
      } catch (error) {
        throw new Error(`Cannot read pack ${name}: ${error.message}`);
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function enabledPackNames({ home, definitions = listPackDefinitions() } = {}) {
  const configured = readUserConfig({ home }).packs;
  if (configured === undefined) {
    return definitions.filter(({ defaultEnabled }) => defaultEnabled !== false).map(({ name }) => name);
  }
  if (!Array.isArray(configured) || configured.some((name) => typeof name !== 'string')) {
    throw new Error('User config packs must be an array of pack names');
  }
  return [...new Set(configured)];
}

export function packStatus({ home } = {}) {
  const definitions = listPackDefinitions();
  const enabled = new Set(enabledPackNames({ home, definitions }));
  return definitions.map((pack) => ({ ...pack, enabled: enabled.has(pack.name) }));
}

// What adapters render: the enabled packs plus the personal pack when ~/.cairn/packs/personal has content.
export function installPackNames({ home } = {}) {
  const names = enabledPackNames({ home });
  return hasPersonalPack(cairnHome(home)) ? [...names, PERSONAL_PACK] : names;
}

/**
 * The config change `cairn pack enable|disable` makes, without writing it: the next `packs`
 * list (definition order) and the install selection it implies (plus personal when present).
 */
export function packToggle({ home, name, enabled }) {
  const definitions = listPackDefinitions();
  if (!definitions.some((entry) => entry.name === name)) throw new Error(`Unknown pack: ${name}`);
  const config = readUserConfig({ home });
  const current = new Set(config.packs ?? definitions
    .filter((entry) => entry.defaultEnabled !== false)
    .map((entry) => entry.name));
  if (enabled) current.add(name);
  else current.delete(name);
  const packs = definitions.map((entry) => entry.name).filter((entry) => current.has(entry));
  return {
    config: { ...config, packs },
    install: hasPersonalPack(cairnHome(home)) ? [...packs, PERSONAL_PACK] : packs,
  };
}

export function setPackEnabled({ home, name, enabled }) {
  const { config } = packToggle({ home, name, enabled });
  writeUserConfig(config, { home });
  return { name, enabled };
}

// The agents a shipped pack defines (empty when it defines none).
export function packAgents(name) {
  const path = join(packsRoot, name, 'agents.json');
  if (!existsSync(path)) return [];
  return JSON.parse(readFileSync(path, 'utf8')).agents ?? [];
}

// The base pack renders first; other shipped packs follow by name. Names that are not shipped
// packs (the personal pack, unknown names) contribute no agents or MCP declarations.
export const BASE_PACK = 'team';
export function shippedPackOrder(packs) {
  const shipped = new Set(listPackDefinitions().map(({ name }) => name));
  const selected = [...new Set(packs)].filter((name) => shipped.has(name));
  return [
    ...selected.filter((name) => name === BASE_PACK),
    ...selected.filter((name) => name !== BASE_PACK).sort((left, right) => left.localeCompare(right)),
  ];
}

/**
 * The agents of the selected shipped packs, in pack order, each with its `pack`. Two packs defining
 * the same agent name would render to one target, so that throws instead of dropping one.
 */
export function selectedPackAgents(packs) {
  const seen = new Map();
  const agents = [];
  for (const pack of shippedPackOrder(packs)) {
    for (const agent of packAgents(pack)) {
      if (seen.has(agent.name)) throw new Error(`Agent "${agent.name}" is defined in packs ${seen.get(agent.name)} and ${pack}`);
      seen.set(agent.name, pack);
      agents.push({ ...agent, pack });
    }
  }
  return agents;
}

/**
 * The MCP servers a shipped pack declares (`contributes.mcp`), each with its `pack`. An invalid
 * declaration throws (adapters report it as render-failed; `cairn lint` names the problem).
 */
export function packMcpServers(name) {
  return loadPackDeclarations(join(packsRoot, name), name);
}

/** The MCP servers available to the selected packs (core declarations plus enabled packs); a name declared twice throws. */
export function selectedMcpServers(packs) {
  const servers = new Map();
  for (const pack of shippedPackOrder([...CORE_MCP_PACKS, ...packs])) {
    for (const server of packMcpServers(pack)) {
      if (servers.has(server.name)) throw new Error(`MCP server "${server.name}" is declared in packs ${servers.get(server.name).pack} and ${pack}`);
      servers.set(server.name, server);
    }
  }
  return [...servers.values()];
}
