import { existsSync, lstatSync, readFileSync, readdirSync, rmdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { removeMarkedBlock } from './blocks.mjs';
import { allowedInstallRoots, backupAndApply, foreignManifest, insideRealRoots, realExistingPath, within } from './install.mjs';
import { userHome } from './paths.mjs';
import { cairnHome, readJson, sha256 } from './state.mjs';
import { cairnOwns } from './mcp-ownership.mjs';
import { isExternalSource, lockPath, readLock, removeLockEntry, serializeLock } from '../spec/lock.mjs';
import { parseJson } from '../fs/json.mjs';

// `cairn uninstall`: removes what `cairn install --apply` wrote, and only that. The install manifest
// (~/.cairn/rendered/install/manifest.json) lists every file, marked block and MCP entry with its
// hash; a file whose bytes changed since install was edited by someone else and is kept unless
// `force`. Everything removed goes through the install backup first, so `cairn rollback` restores it.
// Brains, ~/.cairn/config.json, packs (including the personal pack) and backups are never touched.

const NEVER_TOUCHED = Object.freeze([
  'brains (your vaults and ~/.cairn/brains)',
  '~/.cairn/config.json',
  'packs (~/.cairn/packs, including the personal pack and its pack.json)',
  '~/.cairn/backups (cairn rollback restores from them)',
  'files Cairn did not write, and every other entry of shared config files',
  'the background hub service (remove it with `cairn service uninstall`)',
]);

function manifestPath(root) {
  return join(root, 'rendered', 'install', 'manifest.json');
}

function readManifest(root) {
  const path = manifestPath(root);
  let manifest;
  try {
    manifest = readJson(path);
  } catch (error) {
    throw new Error(`The install manifest could not be read (${error.message.replace(/\. Fix or delete it.*$/, '')}); nothing was removed. Run \`cairn install --apply\` to rewrite it (install rebuilds an unreadable manifest), then uninstall again.`);
  }
  const files = Array.isArray(manifest?.files) ? manifest.files.filter((entry) => entry && typeof entry.path === 'string') : [];
  return { path, exists: manifest !== null, manifest, files };
}

// Folders `cairn install --apply` recorded as created, from every install backup still kept.
function recordedFolders(root) {
  const backups = join(root, 'backups');
  const folders = new Set();
  if (!existsSync(backups)) return folders;
  for (const name of readdirSync(backups)) {
    let manifest = null;
    try { manifest = readJson(join(backups, name, 'manifest.json')); } catch { continue; }
    for (const path of Array.isArray(manifest?.createdDirectories) ? manifest.createdDirectories : []) {
      if (typeof path === 'string') folders.add(resolve(path));
    }
  }
  return folders;
}

function insideRoots(roots, path, user) {
  const target = resolve(path);
  if (!roots.some((allowed) => within(allowed, target))) return false;
  // A link anywhere on the way must not lead out of the install roots (the user's home itself may be a link).
  return insideRealRoots(roots, realExistingPath(target), user);
}

function label(entry) {
  const kind = entry.operation === 'mcp' ? 'mcp entry' : entry.operation === 'setting' ? 'setting' : entry.operation === 'file' ? 'file' : 'block';
  return { path: resolve(entry.path), tool: entry.adapter ?? 'unknown', kind, name: entry.name };
}

const EDITED = 'edited after install: kept (use --force to remove it; a backup is taken first)';

/**
 * What `cairn uninstall` would do, without writing. `tool` limits it to one tool's entries.
 * @returns {{home: string, tools: string[], remove: object[], keep: object[], gone: object[], folders: string[], changes: object[], never: string[]}}
 */
export function planUninstall({ home, tool, force = false } = {}) {
  const root = cairnHome(home);
  const installed = readManifest(root);
  const tools = [...new Set(installed.files.map((entry) => entry.adapter).filter(Boolean))].sort();
  const roots = allowedInstallRoots(root);
  // A manifest copied from another home lists that home's files: nothing here is touched, the pack lock
  // included, and the fix is named (install --apply rewrites the manifest for this home).
  const foreign = foreignManifest(root, installed.files);
  const selected = installed.files.filter((entry) => !tool || entry.adapter === tool);
  const remove = [];
  const keep = [];
  const gone = [];
  const texts = new Map(); // path -> { original: Buffer, text: string, json: object|null, delete: boolean }
  const removedEntries = new Set();

  for (const entry of selected) {
    const item = label(entry);
    const { path } = item;
    if (foreign.foreign) {
      keep.push({ ...item, reason: 'listed by an install manifest made for another home (this Cairn home was copied or moved): left as it is; run cairn install --apply here first' });
      continue;
    }
    if (!insideRoots(roots, path, userHome(root))) {
      keep.push({ ...item, reason: 'outside the folders Cairn installs into, or reached through a link: left as it is' });
      continue;
    }
    if (!existsSync(path)) {
      gone.push({ ...item, reason: 'already absent' });
      removedEntries.add(entry);
      continue;
    }
    if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) {
      keep.push({ ...item, reason: 'not a regular file (a link or a folder): left as it is' });
      continue;
    }
    if (!texts.has(path)) {
      const original = readFileSync(path);
      texts.set(path, { original, text: original.toString('utf8'), json: undefined, delete: false });
    }
    const state = texts.get(path);
    const operation = entry.operation ?? 'block';
    if (operation === 'file') {
      if (sha256(state.original) !== entry.hash && !force) { keep.push({ ...item, reason: EDITED }); continue; }
      state.delete = true;
      remove.push({ ...item, ...(sha256(state.original) !== entry.hash ? { note: 'edited after install; removed because of --force' } : {}) });
      removedEntries.add(entry);
      continue;
    }
    if (operation === 'setting') {
      if (state.json === undefined) {
        try { state.json = parseJson(state.text.replace(/^\uFEFF/, '') || '{}'); } catch { state.json = null; }
      }
      if (!state.json || typeof state.json !== 'object' || Array.isArray(state.json)) {
        keep.push({ ...item, reason: 'the settings file is not valid JSON: left as it is, remove the setting by hand' });
        continue;
      }
      if (!Object.hasOwn(state.json, entry.name)) { gone.push({ ...item, reason: 'setting already absent' }); removedEntries.add(entry); continue; }
      const edited = sha256(Buffer.from(JSON.stringify(state.json[entry.name]))) !== entry.hash;
      if (edited && !force) { keep.push({ ...item, reason: 'changed after install: kept (use --force to remove it; a backup is taken first)' }); continue; }
      delete state.json[entry.name];
      state.jsonChanged = true;
      state.settings = true;
      remove.push({ ...item, ...(edited ? { note: 'changed after install; removed because of --force' } : {}) });
      removedEntries.add(entry);
      continue;
    }
    if (operation === 'mcp') {
      if (state.json === undefined) {
        try { state.json = parseJson(state.text.replace(/^﻿/, '') || '{}'); } catch { state.json = null; }
      }
      if (!state.json || typeof state.json !== 'object' || Array.isArray(state.json)) {
        keep.push({ ...item, reason: 'the config file is not valid JSON: left as it is, remove the entry by hand' });
        continue;
      }
      const collection = ['mcpServers', 'servers'].find((key) => state.json[key] && typeof state.json[key] === 'object' && Object.hasOwn(state.json[key], entry.name));
      if (!collection) { gone.push({ ...item, reason: 'entry already absent' }); removedEntries.add(entry); continue; }
      // Only the entry Cairn wrote: a server the user put under that name since is theirs.
      const replaced = !cairnOwns(state.json[collection][entry.name], entry);
      if (replaced && !force) { keep.push({ ...item, reason: 'the entry under this name is not the one Cairn wrote: kept (use --force to remove it; a backup is taken first)' }); continue; }
      delete state.json[collection][entry.name];
      state.jsonChanged = true;
      remove.push({ ...item, ...(replaced ? { note: 'not the entry Cairn wrote; removed because of --force' } : {}) });
      removedEntries.add(entry);
      continue;
    }
    const result = removeMarkedBlock(state.text, entry.name, { style: entry.style ?? 'html', hash: entry.hash });
    if (!result.found) { gone.push({ ...item, reason: 'block already absent' }); removedEntries.add(entry); continue; }
    if (!result.intact && !force) { keep.push({ ...item, reason: EDITED }); continue; }
    state.text = result.text;
    state.textChanged = true;
    remove.push({ ...item, ...(result.intact ? {} : { note: 'edited after install; removed because of --force' }) });
    removedEntries.add(entry);
  }

  const changes = [];
  for (const [path, state] of texts) {
    let next = null;
    let deleteFile = state.delete;
    if (!deleteFile && state.jsonChanged) {
      const config = state.json;
      const keys = Object.keys(config);
      // A settings file is never removed: Kiro keeps its own keys there and recreates it anyway.
      const empty = !state.settings && keys.every((key) => ['mcpServers', 'servers'].includes(key) && config[key] && typeof config[key] === 'object' && Object.keys(config[key]).length === 0);
      if (empty) deleteFile = true;
      else next = Buffer.from(`${JSON.stringify(config, null, 2)}\n`);
    } else if (!deleteFile && state.textChanged) {
      // A file that held nothing but Cairn's block was created by the install.
      if (state.text.trim() === '') deleteFile = true;
      else next = Buffer.from(state.text);
    }
    if (deleteFile) {
      changes.push({ path, previousExists: true, previous: state.original, next: Buffer.alloc(0), operation: 'delete' });
      const item = remove.find((entry) => entry.path === path && entry.kind !== 'file');
      if (item) item.note = 'nothing else was left in the file: the file is removed';
    } else if (next && !next.equals(state.original)) {
      changes.push({ path, previousExists: true, previous: state.original, next, operation: 'file' });
    }
  }

  // Install state: the manifest keeps what is still installed (kept, or another tool's entries).
  const stateItems = [];
  if (installed.exists && changes.length + gone.length > 0) {
    const remaining = installed.files.filter((entry) => !removedEntries.has(entry));
    const previous = readFileSync(installed.path);
    if (remaining.length === 0) {
      changes.push({ path: installed.path, previousExists: true, previous, next: Buffer.alloc(0), operation: 'delete' });
      stateItems.push({ path: installed.path, tool: 'install', kind: 'state', name: 'manifest' });
    } else {
      const next = Buffer.from(`${JSON.stringify({ ...installed.manifest, files: remaining }, null, 2)}\n`);
      if (!next.equals(previous)) {
        changes.push({ path: installed.path, previousExists: true, previous, next, operation: 'file' });
        stateItems.push({ path: installed.path, tool: 'install', kind: 'state', name: 'manifest', note: `updated: ${remaining.length} entr${remaining.length === 1 ? 'y stays' : 'ies stay'} installed` });
      }
    }
  }
  // The pack lock entries install wrote (repo: and home: sources); pins of external packs stay.
  if (!tool && installed.exists && !foreign.foreign) {
    const path = lockPath(root);
    const current = readLock(path);
    if (current.exists && current.ok) {
      let lock = current.lock;
      const dropped = [];
      for (const entry of lock.packs) {
        if (/^(repo|home):/.test(entry.source) && !isExternalSource(entry)) { lock = removeLockEntry(lock, entry.id).lock; dropped.push(entry.id); }
      }
      if (dropped.length > 0) {
        const previous = readFileSync(path);
        const extensions = Object.keys(lock).filter((key) => !['schema', 'packs'].includes(key));
        if (lock.packs.length === 0 && extensions.length === 0) {
          changes.push({ path, previousExists: true, previous, next: Buffer.alloc(0), operation: 'delete' });
          stateItems.push({ path, tool: 'install', kind: 'state', name: 'packs-lock', note: `entries written by install: ${dropped.join(', ')}` });
        } else {
          changes.push({ path, previousExists: true, previous, next: Buffer.from(serializeLock(lock)), operation: 'file' });
          stateItems.push({ path, tool: 'install', kind: 'state', name: 'packs-lock', note: `entries written by install removed (${dropped.join(', ')}); pins of added packs stay` });
        }
      }
    } else if (current.exists) {
      keep.push({ path, tool: 'install', kind: 'state', name: 'packs-lock', reason: 'the pack lock is not valid: left as it is' });
    }
  }
  remove.push(...stateItems);

  return {
    home: root,
    installed: installed.exists,
    ...(foreign.foreign ? { foreign: true, foreignExample: foreign.example } : {}),
    tools,
    ...(tool ? { tool } : {}),
    remove,
    keep,
    gone,
    folders: foldersToRemove(root, changes.filter(({ operation }) => operation === 'delete').map(({ path }) => path)),
    changes,
    never: [...NEVER_TOUCHED],
  };
}

// Folders that would be empty once the deleted files are gone, deepest first. Only folders that are
// entirely Cairn's (the Claude Code plugin folder, ~/.cairn/rendered) or that an install recorded as
// created are removed; any other folder stays even when empty.
function foldersToRemove(root, deleted) {
  const roots = allowedInstallRoots(root);
  const user = resolve(userHome(root));
  const owned = [join(user, '.claude', 'skills', 'cairn'), join(root, 'rendered')].map((path) => resolve(path));
  const recorded = recordedFolders(root);
  const gone = new Set(deleted.map((path) => resolve(path)));
  const candidates = new Set();
  for (const path of gone) {
    for (let folder = dirname(path); folder !== dirname(folder) && within(user, folder) && folder !== user && folder !== root; folder = dirname(folder)) {
      candidates.add(folder);
    }
  }
  const removable = (folder) => {
    if (owned.some((tree) => within(tree, folder))) return true;
    if (!recorded.has(folder)) return false;
    // Same rule as rollback: inside an install root, or a parent of one inside the user's home.
    return roots.some((allowed) => within(allowed, folder) || within(folder, allowed));
  };
  const result = [];
  const removed = new Set();
  for (const folder of [...candidates].sort((left, right) => right.length - left.length)) {
    if (!existsSync(folder) || !removable(folder)) continue;
    if (lstatSync(folder).isSymbolicLink()) continue;
    const left = readdirSync(folder).map((name) => resolve(join(folder, name))).filter((path) => !gone.has(path) && !removed.has(path));
    if (left.length > 0) continue;
    removed.add(folder);
    result.push(folder);
  }
  return result;
}

/**
 * Dry run unless `apply`. Apply backs up every changed file (the install backup, so `cairn rollback`
 * restores it), removes Cairn's files, blocks and MCP entries, then the empty folders it created.
 */
export function runUninstall({ home, tool, force = false, apply = false } = {}) {
  const plan = planUninstall({ home, tool, force });
  const report = {
    home: plan.home,
    installed: plan.installed,
    ...(plan.foreign ? { foreign: true, foreignExample: plan.foreignExample } : {}),
    tools: plan.tools,
    ...(plan.tool ? { tool: plan.tool } : {}),
    keep: plan.keep,
    gone: plan.gone,
    never: plan.never,
  };
  if (!apply) return { dryRun: true, ...report, remove: plan.remove, folders: plan.folders };
  if (plan.changes.length === 0) return { applied: true, ...report, removed: [], folders: [], backup: null };
  const backup = backupAndApply(plan.home, plan.changes);
  const folders = [];
  for (const folder of plan.folders) {
    try {
      rmdirSync(folder);
      folders.push(folder);
    } catch (error) {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
    }
  }
  return { applied: true, ...report, removed: plan.remove, folders, backup };
}
