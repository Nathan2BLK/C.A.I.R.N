import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withFileLock, writeFileAtomic } from './fs/atomic.mjs';
import { validatePassthrough } from './config/passthrough.mjs';
import { cairnHome } from './install/state.mjs';

const TOP_LEVEL_KEYS = new Set(['vault', 'enabledPacks', 'preferences', 'activeBrain', 'ignoredTools']);
// `ignoredTools`: tool ids Cairn leaves alone even when found (core/tools/ignored.mjs).
const TOOL_IDS = ['copilot', 'vscode', 'kiro', 'claude-code'];
// `packs` (the enabled pack names, written by `cairn pack enable|disable`) and `personal` (the user layer switch)
// are stored but not set through `cairn config set`, except `personal.enabled`. `models` (written by
// `cairn team model`) and `preset` (the preset `cairn preset apply` recorded) are kept the same way.
// `packCompat` (written by `cairn pack enable --force`) maps a pack id to the pack version enabled outside its `cairn` range.
// `passthrough` (native tool options Cairn does not model, core/config/passthrough.mjs) is edited by hand.
const STORED_KEYS = new Set([...TOP_LEVEL_KEYS, 'backup', 'packs', 'personal', 'models', 'preset', 'packCompat', 'passthrough', 'brainsFolder']);
// `brainsFolder` ({ path, skip }, written by `cairn brain brains folder` and the hub): core/hub/brains-folder.mjs.
const PERSONAL_KEY = 'personal.enabled';

function emptyConfig() {
  return {
    vault: null, enabledPacks: [], preferences: {}, activeBrain: null,
  };
}

export function configPath({ home, env = process.env } = {}) {
  return join(cairnHome(home, env), 'config.json');
}

export function loadConfig(options = {}) {
  const path = configPath(options);
  if (!existsSync(path)) return emptyConfig();
  let value;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read config ${path}: ${error.message}`);
  }
  validateConfig(value);
  return normalizeConfig(value);
}

export function saveConfig(value, options = {}) {
  validateConfig(value);
  const path = configPath(options);
  writeFileAtomic(path, `${JSON.stringify(normalizeConfig(value), null, 2)}\n`, { mode: 0o600 });
  return path;
}

/**
 * Read-modify-write of config.json under its lock (shared with core/config/user-config.mjs, the hub and
 * the MCP server): `update(config)` returns the next config, which is validated and written atomically.
 */
export function updateConfig(update, options = {}) {
  return withFileLock(configPath(options), () => {
    const next = update(loadConfig(options));
    saveConfig(next, options);
    return next;
  });
}

export function validateConfig(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Config must be a JSON object');
  }
  for (const key of Object.keys(value)) {
    if (!STORED_KEYS.has(key)) throw new Error(`Unknown config key: ${key}`);
  }
  if (value.vault !== undefined && value.vault !== null &&
      (typeof value.vault !== 'string' || value.vault.trim() === '')) {
    throw new Error('Config key vault must be a path or null');
  }
  if (value.activeBrain !== undefined && value.activeBrain !== null &&
      (typeof value.activeBrain !== 'string' || value.activeBrain.trim() === '')) {
    throw new Error('Config key activeBrain must be a brain id or null');
  }
  if (value.enabledPacks !== undefined &&
      (!Array.isArray(value.enabledPacks) || value.enabledPacks.some((pack) =>
        typeof pack !== 'string' || pack.trim() === ''))) {
    throw new Error('Config key enabledPacks must be an array of non-empty strings');
  }
  if (value.ignoredTools !== undefined && (!Array.isArray(value.ignoredTools) || value.ignoredTools.some((id) => !TOOL_IDS.includes(id)))) {
    throw new Error(`Config key ignoredTools must list tools from ${TOOL_IDS.join(', ')}`);
  }
  if (value.preferences !== undefined &&
      (!value.preferences || typeof value.preferences !== 'object' || Array.isArray(value.preferences))) {
    throw new Error('Config key preferences must be an object');
  }
  if (value.backup !== undefined && (!value.backup || typeof value.backup !== 'object' ||
      Array.isArray(value.backup) || typeof value.backup.remote !== 'string')) {
    throw new Error('Config key backup must contain a remote string');
  }
  if (value.packs !== undefined && (!Array.isArray(value.packs) || value.packs.some((pack) => typeof pack !== 'string'))) {
    throw new Error('Config key packs must be an array of pack names');
  }
  if (value.personal !== undefined && (!value.personal || typeof value.personal !== 'object' || Array.isArray(value.personal) ||
      (value.personal.enabled !== undefined && typeof value.personal.enabled !== 'boolean'))) {
    throw new Error('Config key personal must be an object with enabled true or false');
  }
  if (value.models !== undefined && (!value.models || typeof value.models !== 'object' || Array.isArray(value.models))) {
    throw new Error('Config key models must be an object');
  }
  if (value.packCompat !== undefined && (!value.packCompat || typeof value.packCompat !== 'object' || Array.isArray(value.packCompat)
    || Object.values(value.packCompat).some((version) => typeof version !== 'string'))) {
    throw new Error('Config key packCompat must map pack ids to pack versions');
  }
  if (value.preset !== undefined && value.preset !== null && (typeof value.preset !== 'object' || Array.isArray(value.preset) || typeof value.preset.id !== 'string')) {
    throw new Error('Config key preset must be an object with an id');
  }
  if (value.brainsFolder !== undefined && (!value.brainsFolder || typeof value.brainsFolder !== 'object' || Array.isArray(value.brainsFolder)
    || typeof value.brainsFolder.path !== 'string' || !value.brainsFolder.path.trim()
    || (value.brainsFolder.skip !== undefined && (!Array.isArray(value.brainsFolder.skip) || value.brainsFolder.skip.some((name) => typeof name !== 'string'))))) {
    throw new Error('Config key brainsFolder must be an object with a path, and skip as a list of folder names');
  }
  if (value.passthrough !== undefined) {
    try {
      validatePassthrough(value.passthrough);
    } catch (error) {
      throw new Error(`Config key ${error.message}`);
    }
  }
  return true;
}

export function getConfigValue(config, key) {
  validateKey(key);
  if (key === PERSONAL_KEY) return config.personal?.enabled ?? true;
  if (!key.includes('.')) return config[key];
  const [, preference] = key.split('.', 2);
  if (!preference) throw new Error('Config key is required');
  return config.preferences[preference];
}

export function setConfigValue(config, key, rawValue) {
  validateKey(key);
  const next = normalizeConfig(config);
  let value = parseValue(rawValue);
  if (key === PERSONAL_KEY) {
    if (typeof value !== 'boolean') throw new Error('Config key personal.enabled must be true or false');
    next.personal = { ...next.personal, enabled: value };
    validateConfig(next);
    return next;
  }
  if (key === 'vault') value = value === null ? null : String(value);
  if (key === 'activeBrain') value = value === null ? null : String(value);
  if (key === 'ignoredTools' && value === null) value = [];
  if (key === 'ignoredTools' && !Array.isArray(value)) {
    value = String(value).split(',').map((item) => item.trim()).filter(Boolean);
  }
  if (key === 'enabledPacks' && !Array.isArray(value)) {
    value = String(value).split(',').map((item) => item.trim()).filter(Boolean);
  }
  if (key.includes('.')) {
    next.preferences[key.slice('preferences.'.length)] = value;
  } else {
    next[key] = value;
  }
  validateConfig(next);
  return next;
}

function normalizeConfig(value) {
  const normalized = {
    vault: value.vault ?? null,
    enabledPacks: value.enabledPacks ?? [],
    preferences: value.preferences ?? {},
    activeBrain: value.activeBrain ?? null,
  };
  if (value.backup !== undefined) normalized.backup = value.backup;
  if (value.packs !== undefined) normalized.packs = value.packs;
  if (value.personal !== undefined) normalized.personal = value.personal;
  if (value.models !== undefined) normalized.models = value.models;
  if (value.preset !== undefined) normalized.preset = value.preset;
  if (value.packCompat !== undefined) normalized.packCompat = value.packCompat;
  if (value.passthrough !== undefined) normalized.passthrough = value.passthrough;
  if (value.brainsFolder !== undefined) normalized.brainsFolder = value.brainsFolder;
  if (value.ignoredTools !== undefined) normalized.ignoredTools = value.ignoredTools;
  return normalized;
}

function validateKey(key) {
  if (TOP_LEVEL_KEYS.has(key) || key === PERSONAL_KEY) return;
  if (key.startsWith('preferences.') && key.length > 'preferences.'.length
    && !['__proto__', 'constructor', 'prototype'].includes(key.slice('preferences.'.length))) return;
  throw new Error(`Unknown config key: ${key}`);
}

function parseValue(rawValue) {
  if (typeof rawValue !== 'string') return rawValue;
  if (rawValue === 'null') return null;
  if (rawValue === 'true') return true;
  if (rawValue === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(rawValue)) return Number(rawValue);
  if (rawValue.startsWith('[') || rawValue.startsWith('{') || rawValue.startsWith('"')) {
    try {
      return JSON.parse(rawValue);
    } catch {
      // Plain strings, including paths and preferences, are valid values.
    }
  }
  return rawValue;
}
