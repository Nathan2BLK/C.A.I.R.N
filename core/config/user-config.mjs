import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { withFileLock, writeFileAtomic } from '../fs/atomic.mjs';

function configHome(home, env = process.env) {
  return resolve(home ?? env.CAIRN_HOME ?? join(homedir(), '.cairn'));
}

export function userConfigPath(home, env = process.env) {
  return join(configHome(home, env), 'config.json');
}

export function readUserConfig({ home, env = process.env } = {}) {
  try {
    return JSON.parse(readFileSync(userConfigPath(home, env), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

export function writeUserConfig(config, { home, env = process.env } = {}) {
  const path = userConfigPath(home, env);
  // 0600: this file can hold the active brain id and other settings; only the owner reads or writes it,
  // same as core/config.mjs's saveConfig (this module stays schema-free to keep legacy/unknown keys).
  writeFileAtomic(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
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
