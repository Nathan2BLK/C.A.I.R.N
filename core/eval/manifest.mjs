// The manifest hash of a profile: what the agent is given (instructions, agents, skills, settings), as one
// number. The runner recomputes it before every session and stops when it changed, so two arms differ only by
// what was meant to differ and a profile cannot drift (or be edited) in the middle of a run.
//
// The hash is SHA-256 over the sorted (relative path, SHA-256 of the bytes) pairs. Two rules keep it about
// what the agent is given, not about where Cairn is installed:
//   - a JSON file that declares MCP servers (`mcpServers` or `servers`) contributes the server NAMES only, not
//     the commands and absolute paths that start them;
//   - line endings are not part of a text file's identity (a file rewritten by an editor hashes the same).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseJson } from '../fs/json.mjs';

const MCP_KEYS = ['mcpServers', 'servers'];
const TEXT = /\.(md|json|txt|ya?ml|toml|mjs|js)$/i;

/**
 * What `path` is without following links: 'link', 'dir', 'file', 'other', or null when it does not exist. Asked of
 * its parent folder's listing, so there is no separate check of the path before it is used.
 */
export function kindOf(path) {
  const full = resolve(path);
  const parent = dirname(full);
  if (parent === full) return 'dir';
  let entries;
  try { entries = readdirSync(parent, { withFileTypes: true }); } catch { return null; }
  const entry = entries.find((item) => item.name === basename(full));
  if (!entry) return null;
  if (entry.isSymbolicLink()) return 'link';
  if (entry.isDirectory()) return 'dir';
  return entry.isFile() ? 'file' : 'other';
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** The same value with object keys in sorted order, so equal content stringifies equally. */
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
  return value;
}

/** What one file contributes to the hash: its bytes, or for a JSON file with MCP servers, the same file with those servers reduced to their names. */
export function fileDigest(path, bytes) {
  if (/\.json$/i.test(path)) {
    try {
      const value = parseJson(bytes.toString('utf8'));
      if (value && typeof value === 'object' && !Array.isArray(value) && MCP_KEYS.some((key) => value[key] && typeof value[key] === 'object')) {
        const reduced = { ...value };
        for (const key of MCP_KEYS) if (reduced[key] && typeof reduced[key] === 'object') reduced[key] = { names: Object.keys(reduced[key]).sort() };
        return digest(`mcp-names:${JSON.stringify(sorted(reduced))}`);
      }
    } catch { /* not valid JSON: its bytes count */ }
  }
  return digest(TEXT.test(path) ? bytes.toString('utf8').replace(/\r\n/g, '\n') : bytes);
}

/**
 * { sha256, files, list, entries } of the files below `dir`. `paths` limits the walk to those relative paths (files or
 * folders; one that does not exist contributes nothing, which is how "this must be absent" is checked).
 * `skip` names relative folders left out (caches a tool rebuilds). Links are never followed: a link counts as "link".
 */
export function hashProfileDir(dir, { paths = null, skip = [] } = {}) {
  const pairs = [];
  const walk = (current, rel) => {
    if (skip.includes(rel)) return;
    const kind = kindOf(current);
    if (kind === 'link') { pairs.push([rel, 'link']); return; }
    if (kind === 'dir') {
      for (const entry of readdirSync(current, { withFileTypes: true })) walk(join(current, entry.name), rel ? `${rel}/${entry.name}` : entry.name);
    } else if (kind === 'file') {
      let bytes;
      try { bytes = readFileSync(current); } catch { return; }
      pairs.push([rel, fileDigest(rel, bytes)]);
    }
  };
  if (paths) for (const path of paths) walk(join(dir, ...path.split('/')), path);
  else walk(dir, '');
  pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const hash = createHash('sha256');
  for (const [path, value] of pairs) hash.update(`${path}\0${value}\n`);
  return { sha256: hash.digest('hex'), files: pairs.length, list: pairs.map(([path]) => path), entries: Object.fromEntries(pairs) };
}

/**
 * A profile made from a folder the person prepared (`--profile <arm>=<dir> --profile-env <NAME>`): the tool is
 * pointed at it through the environment variable the person names. Nothing is built, copied or checked beyond
 * the hash; isolation of the REST of the tool's files is the person's responsibility. The isolated-profile
 * builder (profile.mjs) is the supported way; this is the escape hatch (and the seam the tests use).
 */
export function folderProfile({ arm, dir, envVar }) {
  const first = hashProfileDir(dir);
  return {
    arm, kind: 'folder', dir, env: { [envVar]: dir }, removeEnv: [], agent: null,
    manifest: { sha256: first.sha256, files: first.files },
    activate: () => {},
    verify: () => { const now = hashProfileDir(dir); return { ok: now.sha256 === first.sha256, sha256: now.sha256 }; },
    evidence: () => ({ confirmed: null, detail: 'not checked for a folder you prepared' }),
    isolation: { status: 'unverified', notes: [`pointed at ${envVar} only; nothing else of the tool's own folders was checked`] },
    cleanup: () => {},
  };
}
