import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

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
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  renameSync(temporary, path);
  return config;
}
