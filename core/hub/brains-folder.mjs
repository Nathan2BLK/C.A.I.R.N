// The brains folder: one folder that holds every brain, each in its own subfolder (~/Repos/Brains/life,
// ~/Repos/Brains/team-docs...). Given once (Setup › Brain, or `cairn brain brains folder <path> --apply`), it
// is kept in config.json (`brainsFolder`: { path, skip }); every brain found one level down is connected, and
// one that appears later is connected when the hub starts. Only a folder with _brain/config.json or .obsidian
// counts as a brain; others are left out and named. A brain taken off the list stays off (`skip`).
// Registration only: the folders and their notes are never changed, beyond the main vault's _brain/brains.json.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { BRAIN_ID_PATTERN, brainsRegistryPath, loadBrains, upsertBrain } from '../brain/brains.mjs';
import { readUserConfig, updateUserConfig, userConfigPath } from '../config/user-config.mjs';
import { applyBrainAdd, brainAddPlan } from './brains.mjs';
import { HubError } from './util.mjs';
import { overlaps, samePlace } from '../security/real-path.mjs';
import { exampleFolder } from './example-path.mjs';

const MAX_PATH = 1024;
const MAX_FOLDERS = 500; // subfolders looked at; a folder of brains holds a few, never thousands
const bad = (code, message) => { throw new HubError(400, code, message); };
const samePath = (a, b) => samePlace(a, b); // real paths: links and junctions followed
const isBrain = (path) => existsSync(join(path, '_brain', 'config.json')) || existsSync(join(path, '.obsidian'));
const quote = (value) => `"${value}"`;
// The last part of a path written on any system (a registry kept in git may come from another computer).
const lastPart = (path) => String(path).split(/[\\/]/).filter(Boolean).pop() ?? '';

/** The saved brains folder, { path, skip }, or null. An unreadable or odd config reads as none. */
export function savedBrainsFolder({ home, env = process.env } = {}) {
  let value;
  try { value = readUserConfig({ home, env }).brainsFolder; } catch { return null; }
  if (!value || typeof value !== 'object' || typeof value.path !== 'string' || !value.path.trim()) return null;
  return { path: value.path, skip: Array.isArray(value.skip) ? value.skip.filter((name) => typeof name === 'string') : [] };
}

function checkFolder(raw, { home } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) bad('invalid_arguments', 'path is required: the full path of the folder that holds your brains');
  const given = raw.trim().replace(/^"(.*)"$/, '$1');
  if (given.length > MAX_PATH) bad('invalid_arguments', `path is limited to ${MAX_PATH} characters`);
  if (given.includes('\0')) bad('invalid_arguments', 'path contains a NUL character');
  if (!isAbsolute(given)) bad('not_absolute', `Use the full path, for example ${exampleFolder('Brains')} (got "${given}")`);
  const path = resolve(given);
  if (!existsSync(path)) bad('not_found', `No folder at ${path}. Check the spelling.`);
  if (!statSync(path).isDirectory()) bad('not_a_folder', `${path} is a file, not a folder.`);
  // Real paths: a link or junction to ~/.cairn is ~/.cairn.
  if (home && overlaps(home, path)) bad('refused', 'The brains folder cannot live inside the Cairn home (~/.cairn), nor contain it. Pick another folder.');
  return path;
}

/** Subfolders of `folder`: { brains: [{ name, path }], others: [name] }. One level down, links and dot folders left out. */
export function scanBrainsFolder(folder) {
  const names = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !entry.name.startsWith('_') && entry.name !== 'node_modules')
    .map((entry) => entry.name).sort((a, b) => a.localeCompare(b)).slice(0, MAX_FOLDERS);
  const brains = [];
  const others = [];
  for (const name of names) {
    const path = join(folder, name);
    if (isBrain(path)) brains.push({ name, path }); else others.push(name);
  }
  return { brains, others };
}

function idFor(name, taken) {
  let base = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+|-+$/g, '').slice(0, 60);
  if (!base || !BRAIN_ID_PATTERN.test(base)) base = 'brain';
  if (base.toLowerCase() === 'own') base = `${base}-brain`;
  let id = base;
  for (let n = 2; taken.has(id.toLowerCase()); n += 1) id = `${base}-${n}`;
  taken.add(id.toLowerCase());
  return id;
}

// Which found brain should be the main one when none is connected: the one that already lists other brains,
// then one named like a main brain, then the first.
const suggestMain = (brains) => (brains.find(({ path }) => existsSync(join(path, '_brain', 'brains.json')))
  ?? brains.find(({ name }) => /^(brain|main|main[-_ ]?(brain|vault))$/i.test(name)) ?? brains[0]);

/**
 * What using `body.path` as the brains folder would do, without writing anything. `body.main` names the
 * subfolder that becomes the main brain, only when none is connected yet. `keepSkipped` (the hub's own start)
 * leaves the brains the person took off the list where they are; asking again by hand brings them back.
 * Each found brain has a state: main, connected, new, moved (listed under a folder that is gone), skipped, refused.
 */
export function brainsFolderPlan(body, { vault, home, env = process.env, keepSkipped = false } = {}) {
  const path = checkFolder(body.path, { home });
  const { brains, others } = scanBrainsFolder(path);
  if (!brains.length) {
    if (isBrain(path)) bad('is_a_brain', `${path} is itself a brain. Give the folder that contains it: ${dirname(path)}.`);
    bad('no_brain', `No brain found in ${path}: none of its ${others.length} subfolders has a _brain or .obsidian folder.`);
  }
  if (body.main !== undefined && body.main !== null && typeof body.main !== 'string') bad('invalid_arguments', 'main must be the name of a subfolder');
  let main = null;
  if (vault) {
    if (body.main && !samePath(join(path, body.main), vault)) bad('refused', 'A main brain is already connected. To change it, use "Use a different main brain".');
  } else {
    main = body.main ? brains.find(({ name }) => name === body.main) : suggestMain(brains);
    if (!main) bad('invalid_arguments', `main must be one of ${brains.map(({ name }) => name).join(', ')}`);
  }
  const root = vault ?? main.path;
  let registered;
  try { registered = loadBrains(root).brains; } catch (error) { throw new HubError(409, 'registry_unreadable', error.message); }
  const skip = new Set(keepSkipped ? savedBrainsFolder({ home, env })?.skip ?? [] : []);
  const taken = new Set(['own', ...registered.map(({ id }) => id.toLowerCase())]);
  const claimed = new Set();
  const found = brains.map((brain) => {
    if (samePath(brain.path, root)) return { ...brain, id: 'own', state: 'main' };
    const known = registered.find((entry) => entry.path && samePath(entry.path, brain.path));
    if (known) { claimed.add(known.id); return { ...brain, id: known.id, state: 'connected' }; }
    if (skip.has(brain.name)) return { ...brain, id: null, state: 'skipped', reason: 'you took it off the list' };
    const moved = registered.find((entry) => !claimed.has(entry.id) && entry.path && !entry.managed && !existsSync(entry.path)
      && (entry.id === brain.name || lastPart(entry.path) === brain.name));
    if (moved) { claimed.add(moved.id); return { ...brain, id: moved.id, state: 'moved', from: moved.path }; }
    const id = idFor(brain.name, taken);
    try {
      const plan = brainAddPlan({ id, path: brain.path, kind: 'own', access: 'read' }, { vault: root, home });
      return { ...brain, id, state: 'new', foreign: plan.foreign, plan };
    } catch (error) {
      return { ...brain, id, state: 'refused', reason: error.message };
    }
  });
  const changes = found.filter(({ state }) => state === 'new' || state === 'moved');
  const before = savedBrainsFolder({ home, env });
  const configFile = userConfigPath(home, env);
  const saveFolder = !before || !samePath(before.path, path) || (!keepSkipped && before.skip.length > 0);
  const notes = [];
  if (changes.some(({ state }) => state === 'new')) notes.push('New brains are connected read-only: open one and change its Access in Settings to let agents write in it.');
  notes.push('A brain you add to this folder later is connected when Cairn starts. One you remove from the list stays off.');
  if (main && env.CAIRN_BRAIN) notes.push(`CAIRN_BRAIN is set (${env.CAIRN_BRAIN}); it wins over the config when the hub or the CLI starts. Remove it to use this folder everywhere.`);
  for (const item of found) if (item.state === 'refused') notes.push(`${item.name} is left out: ${item.reason}`);
  return {
    path, root, main: main ? main.name : null, mainOptions: vault ? [] : brains.map(({ name }) => name), found, others,
    changes: changes.length, saveFolder, unchanged: !changes.length && !saveFolder && !main, configFile, registryFile: brainsRegistryPath(root),
    command: keepSkipped && !saveFolder && !main ? 'cairn brain brains folder --apply' : `cairn brain brains folder ${quote(path)}${main ? ` --main ${quote(main.name)}` : ''} --apply`,
    writes: [
      ...(saveFolder || main ? [`${configFile} (brainsFolder${main ? ' and vault' : ''})`] : []),
      ...(changes.length ? [`${brainsRegistryPath(root)} (${changes.map(({ id }) => id).join(', ')})`] : []),
    ],
    notes,
  };
}

/** The plan as the API and --json show it: without the inner registration plans. */
export const brainsFolderView = ({ found, ...plan }) => ({ ...plan, found: found.map(({ plan: _plan, ...item }) => item) });

/** Do what brainsFolderPlan said. One brain that cannot be connected is reported and never stops the others. */
export async function applyBrainsFolder(plan, { home, env = process.env, keepSkipped = false } = {}) {
  const added = [];
  const moved = [];
  const failed = [];
  for (const item of plan.found) {
    try {
      if (item.state === 'new') {
        await applyBrainAdd(item.plan, { vault: plan.root, home });
        added.push(item.id);
      } else if (item.state === 'moved') {
        const entry = loadBrains(plan.root).brains.find(({ id }) => id === item.id);
        if (!entry) throw new Error(`${item.id} is no longer listed`);
        upsertBrain({ ...entry, path: item.path }, plan.root);
        moved.push(item.id);
      }
    } catch (error) {
      failed.push({ id: item.id, reason: error.message });
    }
  }
  if (plan.saveFolder || plan.main) {
    updateUserConfig((config) => ({
      ...config,
      ...(plan.main ? { vault: plan.root } : {}),
      brainsFolder: { path: plan.path, ...(keepSkipped && config.brainsFolder?.skip?.length ? { skip: config.brainsFolder.skip } : {}) },
    }), { home, env });
  }
  return { path: plan.path, main: plan.main, vault: plan.root, added, moved, failed };
}

/** At hub start: connect the brains that appeared in the saved folder. Never throws; null when there is nothing to do. */
export async function syncBrainsFolder({ vault, home, env = process.env } = {}) {
  const saved = savedBrainsFolder({ home, env });
  if (!saved || !vault) return null;
  try {
    const plan = brainsFolderPlan({ path: saved.path }, { vault, home, env, keepSkipped: true });
    if (!plan.changes) return null;
    return await applyBrainsFolder(plan, { home, env, keepSkipped: true });
  } catch (error) {
    return { path: saved.path, added: [], moved: [], failed: [{ id: null, reason: error.message }] };
  }
}

/** A brain of the saved folder was taken off the list: remember it, so the next start does not add it back. */
export function skipRemovedBrain(brainPath, { home, env = process.env } = {}) {
  const saved = savedBrainsFolder({ home, env });
  if (!saved || !brainPath || !samePath(dirname(resolve(brainPath)), saved.path)) return false;
  const name = basename(resolve(brainPath));
  updateUserConfig((config) => ({ ...config, brainsFolder: { path: saved.path, skip: [...new Set([...(config.brainsFolder?.skip ?? []), name])] } }), { home, env });
  return true;
}

/** Forget the folder: brains already connected stay connected. */
export function forgetBrainsFolder({ home, env = process.env } = {}) {
  updateUserConfig(({ brainsFolder: _folder, ...config }) => config, { home, env });
}

/** For GET /api/brain/brains: the saved folder and what is in it that is not connected yet. null when none is saved. */
export function brainsFolderStatus({ vault, home, env = process.env } = {}) {
  const saved = savedBrainsFolder({ home, env });
  if (!saved) return null;
  try {
    const plan = brainsFolderPlan({ path: saved.path }, { vault, home, env, keepSkipped: true });
    const names = (state) => plan.found.filter((item) => item.state === state).map(({ name }) => name);
    return { path: saved.path, reachable: true, brains: plan.found.length, waiting: [...names('new'), ...names('moved')], skipped: names('skipped') };
  } catch (error) {
    return { path: saved.path, reachable: existsSync(saved.path), brains: 0, waiting: [], skipped: [], reason: error.message };
  }
}
