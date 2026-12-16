import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { withFileLock, writeFileAtomic } from '../fs/atomic.mjs';
import { UnreadableJsonError, envCairnHome } from '../install/state.mjs';
import { withConfigSchema } from './schema.mjs';
import { parseJson } from '../fs/json.mjs';

function configHome(home, env = process.env) {
  return resolve(home ?? envCairnHome(env) ?? join(homedir(), '.cairn'));
}

export function userConfigPath(home, env = process.env) {
  return join(configHome(home, env), 'config.json');
}

// A missing or empty file (0 bytes or only spaces) is `{}`; a UTF-8 BOM (Windows editors) is ignored; any
// other unreadable content throws an error that names the file. `null` is `{}` too: nothing to keep.
export function readUserConfig({ home, env = process.env } = {}) {
  const path = userConfigPath(home, env);
  let text;
  try {
    text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error(`Cannot read config ${path}: ${error.message}. Fix or delete it (cairn doctor shows the problem).`);
  }
  if (text.trim() === '') return {};
  let value;
  try {
    value = parseJson(text);
  } catch (error) {
    throw new UnreadableJsonError(path, error);
  }
  if (value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Cannot read config ${path}: it is not a JSON object. Fix or delete it (cairn doctor shows the problem).`);
  }
  return value;
}

export function writeUserConfig(config, { home, env = process.env } = {}) {
  const path = userConfigPath(home, env);
  // 0600: this file can hold the active brain id and other settings; only the owner reads or writes it,
  // same as core/config.mjs's saveConfig (this module stays schema-free to keep legacy/unknown keys).
  // The schema id goes first (cairn.config/1, or the newer one the file already names).
  writeFileAtomic(path, `${JSON.stringify(withConfigSchema(config), null, 2)}\n`, { mode: 0o600 });
  return config;
}

/**
 * Hold config.json's lock while `fn` reads and rewrites it, so the CLI, the hub and the MCP server never
 * lose each other's changes. Re-entrant: `updateUserConfig` inside `fn` does not wait for itself.
 */
export function withUserConfigLock({ home, env = process.env } = {}, fn) {
  return withFileLock(userConfigPath(home, env), fn);
}

/** Read-modify-write of config.json under its lock: `update(config)` returns the next config. */
export function updateUserConfig(update, { home, env = process.env } = {}) {
  return withUserConfigLock({ home, env }, () => writeUserConfig(update(readUserConfig({ home, env })), { home, env }));
}
