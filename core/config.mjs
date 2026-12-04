import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cairnHome } from './install/state.mjs';

const TOP_LEVEL_KEYS = new Set(['vault', 'enabledPacks', 'preferences']);
const STORED_KEYS = new Set([...TOP_LEVEL_KEYS, 'backup']);

function emptyConfig() {
  return { vault: null, enabledPacks: [], preferences: {} };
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
  mkdirSync(resolve(path, '..'), { recursive: true });
  const temporary = join(resolve(path, '..'), `.config-${process.pid}-${Date.now()}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(normalizeConfig(value), null, 2)}\n`, {
      flag: 'wx', mode: 0o600,
    });
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return path;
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
  if (value.enabledPacks !== undefined &&
      (!Array.isArray(value.enabledPacks) || value.enabledPacks.some((pack) =>
        typeof pack !== 'string' || pack.trim() === ''))) {
    throw new Error('Config key enabledPacks must be an array of non-empty strings');
  }
  if (value.preferences !== undefined &&
      (!value.preferences || typeof value.preferences !== 'object' || Array.isArray(value.preferences))) {
    throw new Error('Config key preferences must be an object');
  }
  if (value.backup !== undefined && (!value.backup || typeof value.backup !== 'object' ||
      Array.isArray(value.backup) || typeof value.backup.remote !== 'string')) {
    throw new Error('Config key backup must contain a remote string');
  }
  return true;
}

export function getConfigValue(config, key) {
  validateKey(key);
  if (!key.includes('.')) return config[key];
  const [, preference] = key.split('.', 2);
  if (!preference) throw new Error('Config key is required');
  return config.preferences[preference];
}

export function setConfigValue(config, key, rawValue) {
  validateKey(key);
  const next = normalizeConfig(config);
  let value = parseValue(rawValue);
  if (key === 'vault') value = value === null ? null : String(value);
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
  };
  if (value.backup !== undefined) normalized.backup = value.backup;
  return normalized;
}

function validateKey(key) {
  if (TOP_LEVEL_KEYS.has(key)) return;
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
