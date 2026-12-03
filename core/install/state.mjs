import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function cairnHome(explicit, env = process.env) {
  return resolve(explicit ?? env.CAIRN_HOME ?? join(homedir(), '.cairn'));
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function readJson(path, fallback = null) {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function assertDirectory(path, label = 'directory') {
  if (typeof path !== 'string' || path.trim() === '') throw new Error(`${label} is required`);
  return resolve(path);
}
