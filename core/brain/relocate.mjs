// A brain whose folder moved: Cairn looks for it where it is likely to be and links it again. A registry
// line keeps the folder's path, so a renamed parent folder, a brain moved into the brains folder or a drive
// mounted under another letter used to leave the brain "missing" for good.
//
// Where Cairn looks (one level down each, never a whole disk): the saved brains folder, the folder the
// brain used to be in, the main vault's parent folder, and folders the caller adds.
// How a candidate is recognised, best first:
//   vault-id  its _brain/config.json names the same vault_id the registry recorded (strong)
//   repo      its git remote is the repository the registry recorded (strong)
//   name      same folder name, and it looks like a brain (weak: offered, never linked on its own)
// Only a single strong match is linked without asking (relinkMovedBrains); everything else is offered.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { loadBrains, withBrainsLock, saveBrains } from './brains.mjs';
import { git as safeGit } from '../security/git.mjs';
import { samePlace } from '../security/real-path.mjs';
import { parseJson } from '../fs/json.mjs';

const MAX_DIRS = 500;
const samePath = (a, b) => samePlace(a, b); // links and junctions followed (security/real-path.mjs)
const lastPart = (path) => String(path).split(/[\\/]/).filter(Boolean).pop() ?? '';

/** vault_id from a brain folder's _brain/config.json, or null. */
export function vaultIdAt(path) {
  try { return parseJson(readFileSync(join(path, '_brain', 'config.json'), 'utf8')).vault_id ?? null; } catch { return null; }
}

/** A repository address reduced to host/owner/name, lower case, so https, ssh and .git spellings compare equal. */
export function repoKey(url) {
  const text = String(url ?? '').trim().toLowerCase().replace(/\.git$/, '').replace(/\/+$/, '');
  if (!text) return null;
  const scp = /^[\w.-]+@([\w.-]+):(.+)$/.exec(text);
  if (scp) return `${scp[1]}/${scp[2]}`;
  const url2 = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(text);
  if (url2) return `${url2[1]}/${url2[2]}`;
  return /^[\w.-]+\/[\w.-]+$/.test(text) ? `github.com/${text}` : null;
}

function remoteOf(path) {
  try {
    // Read as data: `git config --get` starts no program, so the folder's config is not checked first.
    return String(safeGit(path, ['config', '--get', 'remote.origin.url'], { timeout: 5000, check: false })).trim() || null;
  } catch { return null; }
}

const looksLikeBrain = (path) => existsSync(join(path, '_brain', 'config.json')) || existsSync(join(path, '.obsidian'))
  || (() => { try { return readdirSync(path).some((name) => name.endsWith('.md')); } catch { return false; } })();

function childFolders(root) {
  try {
    if (!statSync(root).isDirectory()) return [];
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
      .slice(0, MAX_DIRS).map((entry) => join(root, entry.name));
  } catch { return []; }
}

/**
 * Where a missing brain may be now: [{ path, match: 'vault-id'|'repo'|'name', strong }], best first.
 * `taken` are folders already registered (never offered). Reads only small files; no network.
 */
export function findMovedBrain(entry, { roots = [], taken = [], evenIfPresent = false } = {}) {
  if (!entry?.path || entry.url || entry.managed || (!evenIfPresent && existsSync(entry.path))) return [];
  const places = [...new Set([...roots, dirname(entry.path)].filter(Boolean).map((root) => resolve(root)))];
  const name = lastPart(entry.path).toLowerCase();
  const wantRepo = repoKey(entry.repo);
  const seen = new Set();
  const found = [];
  for (const root of places) {
    for (const path of [root, ...childFolders(root)]) {
      const key = path.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (taken.some((t) => t && samePath(t, path))) continue;
      const id = entry.vaultId ? vaultIdAt(path) : null;
      if (entry.vaultId && id === entry.vaultId) { found.push({ path, match: 'vault-id', strong: true }); continue; }
      if (wantRepo && existsSync(join(path, '.git')) && repoKey(remoteOf(path)) === wantRepo) { found.push({ path, match: 'repo', strong: true }); continue; }
      if (lastPart(path).toLowerCase() === name && path !== root && looksLikeBrain(path)) {
        // A folder of the same name whose vault_id says it is another brain is not this one.
        if (entry.vaultId && id && id !== entry.vaultId) continue;
        found.push({ path, match: 'name', strong: false });
      }
    }
  }
  const rank = { 'vault-id': 0, repo: 1, name: 2 };
  return found.sort((a, b) => rank[a.match] - rank[b.match] || a.path.localeCompare(b.path));
}

/** Folders already in use: the main vault and every registered brain's folder. */
export function takenFolders(vault, brains) {
  return [vault, ...brains.map((brain) => brain.path)].filter(Boolean);
}

/** Every missing brain of the registry with where it may be now: [{ id, from, candidates }]. */
export function movedBrains(vault, { roots = [] } = {}) {
  let brains;
  try { brains = loadBrains(vault).brains; } catch { return []; }
  const taken = takenFolders(vault, brains);
  const places = [...roots, vault ? dirname(resolve(vault)) : null].filter(Boolean);
  return brains.filter((brain) => brain.path && !brain.url && !brain.managed && !existsSync(brain.path))
    .map((brain) => ({ id: brain.id, from: brain.path, candidates: findMovedBrain(brain, { roots: places, taken }) }));
}

/** Point a registered brain at its new folder (registration only: no file of the brain changes). */
export function relinkBrain(vault, id, path) {
  const target = resolve(path);
  if (!existsSync(target) || !statSync(target).isDirectory()) throw new Error(`No folder at ${target}.`);
  return withBrainsLock(vault, () => {
    const registry = loadBrains(vault);
    const entry = registry.brains.find((brain) => brain.id === id);
    if (!entry) throw new Error(`Brain not registered: ${id}`);
    if (entry.url || entry.managed) throw new Error(`${id} is ${entry.url ? 'URL-backed' : 'a clone Cairn manages'}: it is not linked to a folder you move.`);
    const other = registry.brains.find((brain) => brain.id !== id && brain.path && samePath(brain.path, target));
    if (other) throw new Error(`${target} is already registered as ${other.id}.`);
    if (vault && samePath(vault, target)) throw new Error(`${target} is your main vault.`);
    if (entry.vaultId) {
      const found = vaultIdAt(target);
      if (found && found !== entry.vaultId) throw new Error(`${target} is another brain (vault_id ${found}, not ${entry.vaultId}).`);
    }
    const from = entry.path;
    entry.path = target;
    const recorded = vaultIdAt(target);
    if (recorded && !entry.vaultId) entry.vaultId = recorded;
    saveBrains(registry, vault);
    return { id, from, to: target };
  });
}

/**
 * Link again, without asking, every missing brain found at exactly one place by a strong match (same vault_id
 * or same repository). Never throws: returns { relinked: [{ id, from, to }], offered: [{ id, candidates }] }.
 */
export function relinkMovedBrains(vault, { roots = [] } = {}) {
  const relinked = [];
  const offered = [];
  if (!vault || !existsSync(vault)) return { relinked, offered };
  for (const moved of movedBrains(vault, { roots })) {
    const strong = moved.candidates.filter((c) => c.strong);
    if (strong.length === 1) {
      try { relinked.push(relinkBrain(vault, moved.id, strong[0].path)); continue; } catch { /* offered below */ }
    }
    if (moved.candidates.length) offered.push({ id: moved.id, candidates: moved.candidates });
  }
  return { relinked, offered };
}
