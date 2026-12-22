import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { withFileLock, writeFileAtomic } from '../fs/atomic.mjs';
import { ENCRYPTIONS, LOCATIONS, normalizeCard, POLICIES, PRIVACY_LEVELS, PRIVATE_NOTE_RULES } from './cards.mjs';
import { assertBrainWritable, findVault } from './config.mjs';
import { BRAIN_FORMATS, CLASSIFICATIONS, normalizeAdaptation } from './foreign.mjs';
import { samePlace } from '../security/real-path.mjs';
import { parseJson } from '../fs/json.mjs';

const KINDS = new Set(['own', 'team', 'pod', 'provider', 'pack']);
const ACCESS = new Set(['read', 'write']);
const SCHEMA_VERSION = 1;
// Shared with anywhere a brain id is accepted from outside the registry itself (the hub's brain-use
// action, `cairn brain use`): letters, numbers, dots, underscores and dashes, same as a registered id.
export const BRAIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function brainsRegistryPath(vault = findVault()) {
  return vault
    ? join(resolve(vault), '_brain', 'brains.json')
    : join(homedir(), '.cairn', 'brains.json');
}

export function loadBrains(vault = findVault()) {
  const file = brainsRegistryPath(vault);
  if (!existsSync(file)) return { schemaVersion: SCHEMA_VERSION, brains: [] };
  let value;
  try {
    value = parseJson(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`Cannot read brains registry ${file}: ${error.message}`);
  }
  if (value?.schemaVersion !== SCHEMA_VERSION || !Array.isArray(value.brains)) {
    if (Number.isInteger(value?.schemaVersion) && value.schemaVersion > SCHEMA_VERSION) {
      throw Object.assign(new Error(`The list of brains ${file} was written by a newer Cairn (schemaVersion ${value.schemaVersion}; this one reads ${SCHEMA_VERSION}). Update Cairn to use it. Nothing was changed.`), { code: 'registry-newer' });
    }
    throw new Error(`Unsupported brains registry: ${file} (expected schemaVersion ${SCHEMA_VERSION} and a list of brains)`);
  }
  return value;
}

// A kind word Cairn does not define, as a pack or a hand edit may write in brains.json ("sibling"):
// readable (it only orders the brain after the known kinds), never written by Cairn itself.
const OTHER_KIND = /^[a-z][a-z0-9-]{0,31}$/;

function validEntry(entry, { anyKind = false } = {}) {
  if (!entry || typeof entry.id !== 'string' || !BRAIN_ID_PATTERN.test(entry.id)) {
    throw new Error('Brain id must contain only letters, numbers, dots, underscores, and dashes.');
  }
  if (!KINDS.has(entry.kind) && !(anyKind && typeof entry.kind === 'string' && OTHER_KIND.test(entry.kind))) {
    throw new Error(anyKind ? `Brain ${entry.id} has kind ${JSON.stringify(entry.kind)} in brains.json: use own, team, pod or provider.` : 'Brain --kind must be own, team, pod, or provider (pack is set by Cairn for a brain that comes with a pack).');
  }
  if (!ACCESS.has(entry.access)) throw new Error('Brain --access must be read or write.');
  if (Boolean(entry.path) === Boolean(entry.url)) throw new Error('Brain requires exactly one of --path or --url.');
  // Optional fields, all absent on a registry written before brain cards existed (read as: a local brain,
  // opened automatically, like before).
  if (entry.location !== undefined && !LOCATIONS.includes(entry.location)) {
    throw new Error(`Brain --location must be one of ${LOCATIONS.join(', ')}.`);
  }
  if (entry.location === 'remote' && !entry.url) throw new Error('Brain --location remote needs --url.');
  if (entry.url && entry.location && entry.location !== 'remote') throw new Error('A URL-backed brain has --location remote.');
  if (entry.policy !== undefined && !POLICIES.includes(entry.policy)) {
    throw new Error(`Brain --policy must be one of ${POLICIES.join(', ')}.`);
  }
  if (entry.encryption !== undefined && !ENCRYPTIONS.includes(entry.encryption)) {
    throw new Error(`Brain --encryption must be one of ${ENCRYPTIONS.join(', ')}.`);
  }
  if (entry.privateNotes !== undefined && !PRIVATE_NOTE_RULES.includes(entry.privateNotes)) {
    throw new Error(`Brain --private-notes must be one of ${PRIVATE_NOTE_RULES.join(', ')}.`);
  }
  if (entry.privacyCeiling !== undefined && !PRIVACY_LEVELS.includes(entry.privacyCeiling)) {
    throw new Error('Brain --privacy-ceiling must be green, orange or red.');
  }
  if (entry.repo !== undefined && (typeof entry.repo !== 'string' || !entry.repo.trim() || /\s/.test(entry.repo))) {
    throw new Error('Brain --repo must be a repository address without spaces.');
  }
  if (entry.location === 'encrypted-git' && (entry.encryption ?? 'none') === 'none') {
    throw new Error('Brain --location encrypted-git needs --encryption (git-crypt, sops, age or other).');
  }
  // `format: foreign` is a brain that does not follow Cairn's format (see foreign.mjs): read-only, always.
  if (entry.format !== undefined && !BRAIN_FORMATS.includes(entry.format)) {
    throw new Error(`Brain --format must be one of ${BRAIN_FORMATS.join(', ')}.`);
  }
  if (entry.format === 'foreign' && entry.access !== 'read') {
    throw new Error('A foreign brain (not Cairn-native) is read-only: Cairn never writes to it. Use --access read.');
  }
  if (entry.classification !== undefined && !CLASSIFICATIONS.includes(entry.classification)) {
    throw new Error(`Brain --classification must be one of ${CLASSIFICATIONS.join(', ')}.`);
  }
  // A brain Cairn cloned from git (`cairn brain add --git`): the ref asked for and the commit it holds.
  if (entry.ref !== undefined && (typeof entry.ref !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/+-]{0,199}$/.test(entry.ref) || entry.ref.includes('..'))) {
    throw new Error('Brain ref must be a tag, branch or commit name.');
  }
  if (entry.commit !== undefined && (typeof entry.commit !== 'string' || !/^[0-9a-f]{40}$/.test(entry.commit))) {
    throw new Error('Brain commit must be a full commit id.');
  }
  if (entry.managed !== undefined && typeof entry.managed !== 'boolean') throw new Error('Brain managed must be true or false.');
  // A brain that comes with a pack (pack-brains.mjs): read-only, kept by Cairn, tied to its pack's id.
  if (entry.kind === 'pack') {
    if (typeof entry.pack !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.pack)) throw new Error('A pack brain names its pack (pack: <pack id>).');
    if (entry.access !== 'read' || entry.managed !== true) throw new Error('A pack brain is read-only and kept by Cairn: edit it in the pack\'s own repository.');
  } else if (entry.pack !== undefined) throw new Error('Only a brain of kind pack names a pack.');
  // The vault_id the brain's _brain/config.json held when it was registered: how a moved folder is found again.
  if (entry.vaultId !== undefined && (typeof entry.vaultId !== 'string' || !entry.vaultId.trim() || entry.vaultId.length > 200)) {
    throw new Error('Brain vaultId must be a short text.');
  }
  const card = entry.card === undefined ? {} : { card: normalizeCard(entry.card).card };
  // How Cairn reads a foreign brain (adaptation.mjs). One this Cairn does not know is kept as it is, unused.
  const adaptation = entry.adaptation === undefined ? {} : { adaptation: normalizeAdaptation(entry.adaptation) ?? entry.adaptation };
  return { ...entry, ...card, ...adaptation, ...(entry.path ? { path: resolve(entry.path) } : {}) };
}

export function saveBrains(registry, vault = findVault(), { env = process.env } = {}) {
  const file = brainsRegistryPath(vault);
  // A new brain's kind was checked by upsertBrain; one already listed keeps its kind, even a pack's own.
  const brains = registry.brains.map((entry) => validEntry(entry, { anyKind: true })).sort((a, b) => a.id.localeCompare(b.id));
  writeFileAtomic(file, `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, brains }, null, 2)}\n`);
  if (vault) mirrorRegistry(vault, brains, { env });
  return file;
}

// ---------------------------------------------------------------------------------------------------
// No brain is indispensable. The list of brains lives in the main vault (_brain/brains.json), so a copy
// is kept on this machine at every save (~/.cairn/state/brains/<vault>.json): when the main vault is
// unplugged, moved or gone, Cairn still knows every other brain, and another brain can become the main one
// with the list carried over (carryRegistry). The copy holds what the registry holds: ids, paths, cards.

const samePath = (a, b) => samePlace(a, b); // links and junctions followed (security/real-path.mjs)
const pathKey = (vault) => createHash('sha256').update(resolve(vault).replace(/[\\/]+$/, '').toLowerCase()).digest('hex').slice(0, 16);

/** Folder of the registry copies: CAIRN_HOME (or ~/.cairn) / state / brains. */
export function registryMirrorDir(env = process.env) {
  return join(resolve(env.CAIRN_HOME || join(homedir(), '.cairn')), 'state', 'brains');
}

function vaultIdOf(vault) {
  try { return parseJson(readFileSync(join(vault, '_brain', 'config.json'), 'utf8')).vault_id ?? null; } catch { return null; }
}

/** Keep this machine's copy of a vault's registry. Best effort: a copy that cannot be written never fails a save. */
export function mirrorRegistry(vault, brains, { env = process.env } = {}) {
  try {
    const dir = registryMirrorDir(env);
    mkdirSync(dir, { recursive: true });
    writeFileAtomic(join(dir, `${pathKey(vault)}.json`), `${JSON.stringify({ vault: resolve(vault), vaultId: vaultIdOf(vault), savedAt: new Date().toISOString(), brains }, null, 2)}\n`);
    pruneMirrors(dir);
    return true;
  } catch {
    return false;
  }
}

// Copies of throwaway vaults (tests, demos under the temp folder) that no longer exist are dropped.
function pruneMirrors(dir) {
  const temp = resolve(tmpdir());
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const { vault } = parseJson(readFileSync(join(dir, name), 'utf8').replace(/^\uFEFF/, ''));
      const rel = relative(temp, resolve(vault));
      if (!rel.startsWith('..') && !existsSync(vault)) rmSync(join(dir, name), { force: true });
    } catch { /* an unreadable copy is left alone */ }
  }
}

/** This machine's copy of the registry of `vault` ({ vault, vaultId, savedAt, brains }), or null. */
export function readMirror(vault, { env = process.env } = {}) {
  if (!vault) return null;
  try {
    const value = parseJson(readFileSync(join(registryMirrorDir(env), `${pathKey(vault)}.json`), 'utf8').replace(/^\uFEFF/, ''));
    if (!Array.isArray(value?.brains)) return null;
    const brains = [];
    for (const entry of value.brains) {
      try { brains.push(validEntry(entry, { anyKind: true })); } catch { /* a bad line is left out, never fatal */ }
    }
    return { vault: value.vault ?? resolve(vault), vaultId: value.vaultId ?? null, savedAt: value.savedAt ?? null, brains };
  } catch {
    return null;
  }
}

/** The brains registered from `vault`: its own registry when it can be read, else this machine's copy. */
export function registeredBrains(vault, { env = process.env } = {}) {
  if (vault && existsSync(vault)) {
    try { return { brains: loadBrains(vault).brains, source: 'vault' }; } catch { /* fall back to the copy */ }
  }
  const mirror = readMirror(vault, { env });
  return mirror ? { brains: mirror.brains, source: 'copy', savedAt: mirror.savedAt, vaultId: mirror.vaultId } : { brains: [], source: 'none' };
}

function freeId(base, taken) {
  let id = String(base ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+|-+$/g, '').slice(0, 60);
  if (!id || !BRAIN_ID_PATTERN.test(id)) id = 'brain';
  if (id.toLowerCase() === 'own') id = 'previous-main';
  let candidate = id;
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) candidate = `${id}-${n}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

/**
 * What making `to` the main vault does to the list of brains, without writing: every brain registered from
 * `from` (its registry, or this machine's copy when `from` is gone) is carried to `to`'s registry, `to`
 * itself leaves the list (it is the main vault now) and `from` joins it as a brain of its own, so nothing is
 * forgotten. A brain `to` already lists stays as it is; a clash of ids gets a suffix.
 * Returns { carry: [entries to add], kept: [ids already there], dropped: [ids], previous: entry|null, source }.
 */
export function carryPlan({ from, to, env = process.env } = {}) {
  const empty = { carry: [], kept: [], dropped: [], previous: null, source: 'none' };
  if (!to || (from && samePath(from, to))) return empty;
  let target;
  try { target = existsSync(brainsRegistryPath(to)) ? loadBrains(to).brains : []; } catch (error) {
    return { ...empty, problem: `the registry of the new main vault cannot be read (${error.message})` };
  }
  const { brains: source, source: where, vaultId } = from ? registeredBrains(from, { env }) : { brains: [], source: 'none' };
  const taken = new Set(['own', ...target.map(({ id }) => id.toLowerCase())]);
  const carry = [];
  const kept = [];
  const dropped = [];
  for (const entry of source) {
    if (entry.path && samePath(entry.path, to)) { dropped.push(entry.id); continue; }
    const there = target.find((t) => (t.path && entry.path && samePath(t.path, entry.path)) || (t.url && t.url === entry.url));
    if (there) { kept.push(there.id); continue; }
    const id = taken.has(entry.id.toLowerCase()) ? freeId(entry.id, taken) : (taken.add(entry.id.toLowerCase()), entry.id);
    carry.push({ ...entry, id });
  }
  let previous = null;
  if (from && !target.some((t) => t.path && samePath(t.path, from)) && !carry.some((c) => c.path && samePath(c.path, from))) {
    const name = (existsSync(from) ? vaultIdOf(from) : null) ?? vaultId ?? basename(resolve(from));
    previous = { id: freeId(name, taken), kind: 'own', access: 'write', path: resolve(from), location: 'local' };
    carry.push(previous);
  }
  return { carry, kept, dropped, previous, source: where };
}

/** Do what carryPlan said: one locked write of `to`'s registry. Returns the plan with `file` (null when nothing changed). */
export function applyCarry(plan, to, { env = process.env } = {}) {
  if (!plan.carry.length) return { ...plan, file: null };
  mkdirSync(join(resolve(to), '_brain'), { recursive: true });
  const file = withBrainsLock(to, () => {
    const registry = existsSync(brainsRegistryPath(to)) ? loadBrains(to) : { schemaVersion: SCHEMA_VERSION, brains: [] };
    const ids = new Set(registry.brains.map(({ id }) => id));
    registry.brains.push(...plan.carry.filter(({ id }) => !ids.has(id)));
    return saveBrains(registry, to, { env });
  });
  return { ...plan, file };
}

/**
 * Hold the registry's lock while `fn` loads, changes and saves it: the CLI, the hub and the MCP server
 * all write brains.json, and without it two adds at once keep only one of the two brains.
 */
export function withBrainsLock(vault, fn) {
  return withFileLock(brainsRegistryPath(vault), fn);
}

export function upsertBrain(entry, vault = findVault()) {
  return withBrainsLock(vault, () => {
    const registry = loadBrains(vault);
    // Editing a brain keeps a kind the registry already gave it, even one Cairn does not define.
    const before = registry.brains.find(({ id }) => id === entry?.id);
    const checked = validEntry(entry, { anyKind: Boolean(before) && before.kind === entry.kind });
    // Remember the brain's own vault_id, so the folder can be found again if it moves (relocate.mjs).
    const recorded = checked.path && !checked.vaultId ? vaultIdOf(checked.path) : null;
    const brain = recorded && typeof recorded === 'string' ? { ...checked, vaultId: recorded } : checked;
    registry.brains = registry.brains.filter(({ id }) => id !== brain.id);
    registry.brains.push(brain);
    return { brain, file: saveBrains(registry, vault) };
  });
}

export function removeBrain(id, vault = findVault()) {
  return withBrainsLock(vault, () => {
    const registry = loadBrains(vault);
    const before = registry.brains.length;
    registry.brains = registry.brains.filter((brain) => brain.id !== id);
    if (registry.brains.length === before) throw new Error(`Brain not registered: ${id}`);
    return saveBrains(registry, vault);
  });
}

export function findBrain(id, vault = findVault()) {
  const brain = loadBrains(vault).brains.find((entry) => entry.id === id);
  if (!brain) throw new Error(`Brain not registered: ${id}`);
  return validEntry(brain, { anyKind: true });
}

/**
 * A registered brain only (no ad hoc filesystem paths): used wherever an untrusted caller
 * names a brain, such as the MCP server, and wherever a stored default (the active brain) is
 * resolved without the user re-typing a path. URL-backed brains are rejected (unsupported);
 * `write: true` additionally requires `access: write`. Never includes the brain's absolute path
 * in a thrown message: callers (including MCP, which echoes errors to the model) must not leak it.
 */
export function resolveRegisteredBrain(vault, id, { write = false } = {}) {
  const brain = findBrain(id, vault);
  if (brain.url) throw new Error(`Brain ${brain.id} is URL-backed and is not supported (file-only, local brains only).`);
  if (!existsSync(brain.path)) throw new Error(`Brain ${brain.id} is not reachable.`);
  if (write && brain.format === 'foreign') throw new Error(`Brain ${brain.id} is not Cairn-native: Cairn never writes to it.`);
  if (write && brain.access !== 'write') throw new Error(`Brain ${brain.id} does not grant write access.`);
  if (write) assertBrainWritable(brain.path);
  if (brain.access !== 'read' && brain.access !== 'write') throw new Error(`Brain ${brain.id} does not grant read access.`);
  return { ...brain, path: resolve(brain.path) };
}

/**
 * Resolves a stored default (the active brain set by `cairn brain use`, in the CLI or the hub):
 * strict registry-or-fail, with a message naming the recovery step, never a silent fallback to the
 * own vault and never a silent empty result. Only an explicit, user-typed `--brain <path>` gets the
 * ad hoc filesystem fallback (see `reachableBrain` in cli/commands/brain-bridge.mjs); a stored id never does.
 */
export function resolveActiveBrain(vault, id) {
  try {
    return resolveRegisteredBrain(vault, id);
  } catch (error) {
    if (/not registered/i.test(error.message)) {
      throw new Error(`Active brain '${id}' is no longer registered; run \`cairn brain use own\`.`);
    }
    throw new Error(`Active brain '${id}' is not reachable; run \`cairn brain use own\` or reconnect it.`);
  }
}
