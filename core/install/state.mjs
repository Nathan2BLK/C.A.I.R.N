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

/**
/**
 * A JSON file Cairn keeps (config, install manifest, state) that cannot be parsed. The message names the
 * file and the fix, so a half-written file never surfaces as a bare parser error; `code` lets callers
 * (the hub, doctor) recognise it.
 */
export class UnreadableJsonError extends Error {
  constructor(path, cause) {
    const reason = cause?.message ?? String(cause);
    super(`Cannot read ${path}: ${reason}. Fix or delete it (cairn doctor shows the problem).`);
    this.name = 'UnreadableJsonError';
    this.code = 'unreadable_json';
    this.path = path;
    this.reason = reason;
  }
}

/**
 * Parse a JSON file Cairn keeps (config, manifests, state). Missing or empty (0 bytes, only spaces): the
 * fallback. A UTF-8 BOM (Windows editors) is ignored. Unreadable: an UnreadableJsonError naming the file.
 */
export function readJson(path, fallback = null) {
  if (!existsSync(path)) return fallback;
  let text;
  try {
    text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    throw new UnreadableJsonError(path, error);
  }
  if (text.trim() === '') return fallback;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new UnreadableJsonError(path, error);
  }
}

export function assertDirectory(path, label = 'directory') {
  if (typeof path !== 'string' || path.trim() === '') throw new Error(`${label} is required`);
  return resolve(path);
}
