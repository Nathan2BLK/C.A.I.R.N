import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { withFileLock, writeFileAtomic } from '../fs/atomic.mjs';
import { ENCRYPTIONS, LOCATIONS, normalizeCard, POLICIES, PRIVACY_LEVELS, PRIVATE_NOTE_RULES } from './cards.mjs';
import { findVault } from './config.mjs';
import { BRAIN_FORMATS, CLASSIFICATIONS } from './foreign.mjs';

const KINDS = new Set(['own', 'team', 'pod', 'provider']);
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
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read brains registry ${file}: ${error.message}`);
  }
  if (value?.schemaVersion !== SCHEMA_VERSION || !Array.isArray(value.brains)) {
    throw new Error(`Unsupported brains registry: ${file}`);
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
    throw new Error(anyKind ? `Brain ${entry.id} has kind ${JSON.stringify(entry.kind)} in brains.json: use own, team, pod or provider.` : 'Brain --kind must be own, team, pod, or provider.');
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
  const card = entry.card === undefined ? {} : { card: normalizeCard(entry.card).card };
  return { ...entry, ...card, ...(entry.path ? { path: resolve(entry.path) } : {}) };
}

export function saveBrains(registry, vault = findVault()) {
  const file = brainsRegistryPath(vault);
  writeFileAtomic(file, `${JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    // A new brain's kind was checked by upsertBrain; one already listed keeps its kind, even a pack's own.
    brains: registry.brains.map((entry) => validEntry(entry, { anyKind: true })).sort((a, b) => a.id.localeCompare(b.id)),
  }, null, 2)}\n`);
  return file;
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
    const brain = validEntry(entry, { anyKind: Boolean(before) && before.kind === entry.kind });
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
