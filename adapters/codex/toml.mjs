// The little TOML the Codex adapter writes, and the one question it asks of the user's config.toml: which MCP
// servers it names. Cairn has no TOML parser (zero dependencies): it only writes values it can encode exactly,
// in files that are entirely its own.

import { parseJson } from '../../core/fs/json.mjs';

const wellFormed = (value) => (typeof value.toWellFormed === 'function' ? value.toWellFormed() : value);
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
const unicode = (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`;

/** A TOML basic string on one line. */
export function tomlString(value) {
  return JSON.stringify(wellFormed(String(value))).replace(/\u007f/g, unicode);
}

/** A TOML multi-line basic string: the text stays readable in the file, and reads back exactly as given. */
export function tomlText(value) {
  const text = wellFormed(String(value)).replace(/\r\n/g, '\n')
    .replaceAll('\\', '\\\\')
    .replace(CONTROL, unicode)
    // Three quotes in a row, or one at the very end, would close the string.
    .replace(/"(?="|$)/g, '\\"');
  return `"""\n${text}"""`;
}

export const tomlArray = (values) => `[${values.map(tomlString).join(', ')}]`;

/** A dotted-key part: bare when TOML allows it, quoted otherwise. */
export const tomlKey = (name) => (/^[A-Za-z0-9_-]+$/.test(name) ? name : tomlString(name));

/**
 * Lines of a TOML file that are code: comments and the inside of multi-line strings left out.
 * Good enough to look for table headers and keys; never used to read a value.
 */
export function tomlCodeLines(text) {
  const lines = [];
  let open = null;
  for (const line of String(text).split(/\r?\n/)) {
    if (open) { if (line.includes(open)) open = null; continue; }
    const code = line.trim();
    if (!code || code.startsWith('#')) continue;
    lines.push(code);
    for (const mark of ['"""', "'''"]) if (code.split(mark).length % 2 === 0) open = mark;
  }
  return lines;
}

const unquote = (part) => part.trim().replace(/^(["'])(.*)\1$/, '$2');
const parts = (dotted) => (dotted.match(/"[^"]*"|'[^']*'|[^.]+/g) ?? []).map(unquote);

/** The names of the MCP servers a config.toml defines; nothing else of it is read. */
export function tomlServers(text) {
  const servers = new Set();
  let table = [];
  for (const line of tomlCodeLines(text)) {
    const header = /^\[\[?\s*([^[\]]+?)\s*\]?\]\s*(?:#.*)?$/.exec(line);
    const pair = header ? null : /^((?:"[^"]*"|'[^']*'|[A-Za-z0-9_.\s-])+?)\s*=/.exec(line);
    if (header) table = parts(header[1]);
    if (!header && !pair) continue;
    const path = header ? table : [...table, ...parts(pair[1])];
    if (path[0] === 'mcp_servers' && path[1]) servers.add(path[1]);
  }
  return servers;
}

/** One MCP server as TOML lines, from the neutral entry a pack declares. */
export function serverTable(name, entry) {
  const lines = [`[mcp_servers.${tomlKey(name)}]`];
  if (entry.command) lines.push(`command = ${tomlString(entry.command)}`, `args = ${tomlArray(entry.args ?? [])}`);
  if (entry.url) lines.push(`url = ${tomlString(entry.url)}`);
  return lines;
}

/**
 * Reads back a file Cairn wrote with the functions above (never a user's own TOML): its one-line string and
 * array values, by table. `{ '': { name }, 'mcp_servers.cairn': { command, args } }`; a repeated table keeps its last.
 */
export function readOwnToml(text) {
  const tables = { '': {} };
  let table = '';
  for (const line of tomlCodeLines(text)) {
    const header = /^\[\[?([^[\]]+)\]?\]$/.exec(line);
    if (header) { table = header[1]; tables[table] = {}; continue; }
    const pair = /^([A-Za-z0-9_-]+) = (.+)$/.exec(line);
    if (!pair || pair[2].startsWith('"""')) continue;
    tables[table][pair[1]] = parseJson(pair[2]);
  }
  return tables;
}
