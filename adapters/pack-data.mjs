import { join } from 'node:path';
import { selectedMcpServers, selectedPackAgents } from '../core/packs.mjs';
import { requestedServers, serverEntry } from '../core/mcp/declarations.mjs';
import { launchedEntry } from './cairn-launcher.mjs';

// Shared adapter rendering of pack data (managed MCP servers). Nothing here is hard-coded per pack.

// What an adapter renders when no selection is given: the packs a fresh install enables.
export const DEFAULT_PACKS = Object.freeze(['core', 'dev', 'brain-skill']);

/** Names of the MCP servers available to the selected packs (core declarations plus enabled packs). */
export function availableServers(packs) {
  return new Set(selectedMcpServers(packs).map(({ name }) => name));
}

/**
 * Generated entries for the managed MCP servers a harness gets. A managed server is written when an
 * enabled agent requests it or when its own pack is enabled (brain-skill's skill needs `cairn` even
 * without agents). One `mcp` install entry per server (merged into the tool's config by name) and
 * one rendered file with all of them. `extra(name)` adds native fields to one server's entry;
 * `entry(value)` rewrites the declared entry first: by default a `cairn` command becomes the absolute
 * launcher (adapters/cairn-launcher.mjs), so no tool config ever gets a bare `cairn`.
 */
export function managedMcpEntries({ packs, harness, relative, target, extra = () => ({}), entry = (value) => launchedEntry(value) }) {
  const requested = new Set(selectedPackAgents(packs).flatMap(({ tools }) => requestedServers(tools)));
  const enabled = new Set(packs);
  const servers = selectedMcpServers(packs)
    .filter((server) => server.managed && server.harnesses.includes(harness)
      && (requested.has(server.name) || enabled.has(server.pack)));
  if (servers.length === 0) return [];
  // `extra(name)`: the user's native fields for that server (passthrough), after Cairn's own.
  const mcpServers = Object.fromEntries(servers.map((server) => [server.name, { ...entry(serverEntry(server, harness)), ...extra(server.name) }]));
  const renderContent = `${JSON.stringify({ mcpServers }, null, 2)}\n`;
  return servers.map((server) => ({
    relative,
    target,
    content: JSON.stringify(mcpServers[server.name]),
    renderContent,
    operation: 'mcp',
    name: server.name,
  }));
}

/** Pairs each generated entry with its rendered copy; a rendered file shared by several entries is written once. */
export function renderAndInstallEntries(generated, rendered) {
  const seen = new Set();
  return generated.flatMap((entry) => {
    const output = {
      path: entry.target,
      name: entry.name ?? `file:${entry.relative}`,
      content: entry.content,
      operation: entry.operation,
    };
    const key = entry.relative.replaceAll('\\', '/');
    if (seen.has(key)) return [output];
    seen.add(key);
    const render = {
      path: join(rendered, entry.relative),
      name: `render:${entry.relative}`,
      content: entry.renderContent ?? entry.content,
      operation: 'file',
    };
    return [render, output];
  });
}
