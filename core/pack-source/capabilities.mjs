// What a pack can make a tool do, in one place (R4): shown by `cairn pack add | update` and the hub, and
// compared between two versions so an update that grows it waits for the user.
//
// - mcp: managed MCP servers (Cairn writes their command into the user's tools), with the full command or URL.
// - autoApprove: tools a server asks a tool to run without a prompt (`readOnlyTools`). Kiro honours them only
//   for Cairn's own brain read tools (core/mcp/declarations.mjs trustedAutoApprove); listed so the user sees it.
// - skills: skills whose front matter pre-approves tools (`allowed-tools`), declares `hooks`, or whose body
//   uses Claude Code's !`command` syntax (a shell command run when the skill loads).
// - agents: agents and the tools they ask for.
// - recipes: fixed steps Cairn carries out when asked, and the kinds of file each may read.
// Each capability is also one plain sentence (`facts`): the diff between two versions is the set difference.
import { readFileSync } from 'node:fs';
import { readPackFolder } from '../packs.mjs';
import { readsFiles } from '../recipes/model.mjs';

const FRONT_MATTER = /^﻿?---\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/;
// Claude Code runs !`command` in a skill (or command) body when it is loaded, before the model reads it.
const SHELL_SYNTAX = /!`[^`\n]+`/;

// The top-level keys of a YAML front matter block, with their text (an inline value, or the indented list under it).
function frontMatterKeys(text) {
  const block = FRONT_MATTER.exec(String(text ?? ''))?.[1];
  if (!block) return new Map();
  const keys = new Map();
  let current = null;
  for (const line of block.split(/\r?\n/)) {
    const top = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (top) { current = top[1].toLowerCase(); keys.set(current, top[2].trim()); continue; }
    const item = /^\s+-?\s*(.+)$/.exec(line);
    if (current && item) keys.set(current, [keys.get(current), item[1].trim()].filter(Boolean).join(', '));
  }
  return keys;
}

const short = (text, max = 160) => { const value = String(text ?? '').replace(/\s+/g, ' ').trim(); return value.length > max ? `${value.slice(0, max - 1)}…` : value; };

/** One skill file's capabilities, or null when it has none. */
export function skillCapabilities(name, text) {
  const keys = frontMatterKeys(text);
  const body = String(text ?? '').replace(FRONT_MATTER, '');
  const allowed = keys.get('allowed-tools');
  const found = {
    name,
    ...(allowed ? { allowedTools: short(allowed) } : {}),
    ...(keys.has('hooks') ? { hooks: true } : {}),
    ...(SHELL_SYNTAX.test(body) ? { shell: short(SHELL_SYNTAX.exec(body)[0], 80) } : {}),
  };
  return Object.keys(found).length > 1 ? found : null;
}

/** The capabilities of a pack's artifacts (core/packs.mjs readArtifacts). */
export function capabilitiesOf(artifacts = {}) {
  const servers = artifacts.servers ?? [];
  const mcp = servers.filter((server) => server.managed).map((server) => ({
    name: server.name,
    ...(server.url ? { url: server.url } : { command: [server.command, ...(server.args ?? [])].filter((part) => part !== undefined && part !== null).join(' ') }),
  }));
  const autoApprove = servers.filter((server) => server.readOnlyTools?.length)
    .map((server) => ({ server: server.name, tools: [...server.readOnlyTools] }));
  const skills = (artifacts.skills ?? []).flatMap(({ name, file }) => {
    let text = '';
    try { text = readFileSync(file, 'utf8'); } catch { return []; }
    const found = skillCapabilities(name, text);
    return found ? [found] : [];
  });
  const agents = (artifacts.agents ?? []).filter((agent) => Array.isArray(agent.tools) && agent.tools.length)
    .map((agent) => ({ name: agent.name, tools: agent.tools.map(String) }));
  const recipes = (artifacts.recipes ?? []).map((recipe) => ({
    name: recipe.name,
    reads: readsFiles(recipe) ? [...new Set(Object.values(recipe.input).flatMap((input) => (input.type === 'file' ? input.extensions : [])))].sort() : [],
  }));
  const capabilities = { mcp, autoApprove, skills, agents, recipes };
  return { ...capabilities, facts: capabilityFacts(capabilities) };
}

/** The capabilities of the pack in folder `dir` (nothing from it runs), or null when it cannot be read. */
export function packCapabilities(dir) {
  try {
    const record = readPackFolder(dir);
    return record.artifacts ? capabilitiesOf(record.artifacts) : null;
  } catch {
    return null;
  }
}

/** Each capability as one plain sentence, sorted. */
export function capabilityFacts({ mcp = [], autoApprove = [], skills = [], agents = [], recipes = [] } = {}) {
  const facts = [
    ...mcp.map((server) => (server.url ? `MCP server "${server.name}" connects to ${server.url}` : `MCP server "${server.name}" runs: ${server.command}`)),
    ...autoApprove.flatMap(({ server, tools }) => tools.map((tool) => `MCP server "${server}" asks to run tool "${tool}" without a prompt`)),
    ...skills.flatMap((skill) => [
      ...(skill.allowedTools ? [`skill "${skill.name}" pre-approves tools: ${skill.allowedTools}`] : []),
      ...(skill.hooks ? [`skill "${skill.name}" declares hooks`] : []),
      ...(skill.shell ? [`skill "${skill.name}" runs a shell command when loaded (${skill.shell})`] : []),
    ]),
    ...agents.flatMap(({ name, tools }) => tools.map((tool) => `agent "${name}" may use tool "${tool}"`)),
    ...recipes.map(({ name, reads }) => (reads.length ? `recipe "${name}" reads files you name (${reads.join(', ')}) in the work folder` : `recipe "${name}" works only on what it is given`)),
  ];
  return [...new Set(facts)].sort();
}

/**
 * What changes between two versions: { added, removed, grew }. `before` null (nothing installed, or not
 * readable) counts every capability of `after` as added.
 */
export function capabilityDiff(before, after) {
  const old = new Set(before?.facts ?? []);
  const now = new Set(after?.facts ?? []);
  const added = [...now].filter((fact) => !old.has(fact));
  const removed = [...old].filter((fact) => !now.has(fact));
  return { added, removed, grew: added.length > 0 };
}
