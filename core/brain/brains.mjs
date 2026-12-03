import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { findVault } from './config.mjs';

const KINDS = new Set(['own', 'team', 'pod', 'provider']);
const ACCESS = new Set(['read', 'write']);
const SCHEMA_VERSION = 1;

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

function validEntry(entry) {
  if (!entry || typeof entry.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry.id)) {
    throw new Error('Brain id must contain only letters, numbers, dots, underscores, and dashes.');
  }
  if (!KINDS.has(entry.kind)) throw new Error('Brain --kind must be own, team, pod, or provider.');
  if (!ACCESS.has(entry.access)) throw new Error('Brain --access must be read or write.');
  if (Boolean(entry.path) === Boolean(entry.url)) throw new Error('Brain requires exactly one of --path or --url.');
  return { ...entry, ...(entry.path ? { path: resolve(entry.path) } : {}) };
}

export function saveBrains(registry, vault = findVault()) {
  const file = brainsRegistryPath(vault);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    brains: registry.brains.map(validEntry).sort((a, b) => a.id.localeCompare(b.id)),
  }, null, 2)}\n`);
  return file;
}

export function upsertBrain(entry, vault = findVault()) {
  const brain = validEntry(entry);
  const registry = loadBrains(vault);
  registry.brains = registry.brains.filter(({ id }) => id !== brain.id);
  registry.brains.push(brain);
  return { brain, file: saveBrains(registry, vault) };
}

export function removeBrain(id, vault = findVault()) {
  const registry = loadBrains(vault);
  const before = registry.brains.length;
  registry.brains = registry.brains.filter((brain) => brain.id !== id);
  if (registry.brains.length === before) throw new Error(`Brain not registered: ${id}`);
  return saveBrains(registry, vault);
}

export function findBrain(id, vault = findVault()) {
  const brain = loadBrains(vault).brains.find((entry) => entry.id === id);
  if (!brain) throw new Error(`Brain not registered: ${id}`);
  return validEntry(brain);
}
