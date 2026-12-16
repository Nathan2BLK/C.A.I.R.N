import { statSync } from 'node:fs';
import { withFileLock, writeFileAtomic } from '../fs/atomic.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import { assertNoSecret, refuse } from './guards.mjs';
import { canonicalJson } from './store.mjs';
import { parseJson, readFileWithStat } from '../fs/json.mjs';

// Second write root: ~/.cairn/config.json. A kind declares the keys it may touch
// (`configKeys`: dotted paths, `*` stands for exactly one segment). Every change records the
// previous value; revert refuses when the key no longer holds what accept wrote.
export const CONFIG_FILE = 'config.json';
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_VALUE_BYTES = 64 * 1024;
const MAX_DEPTH = 8;

export function parseKey(key) {
  if (typeof key !== 'string') refuse(`config key ${JSON.stringify(key)} is not a string`);
  const segments = key.split('.');
  for (const segment of segments) {
    if (!SEGMENT.test(segment) || FORBIDDEN.has(segment)) refuse(`config key ${JSON.stringify(key)} is not a valid key path (letters, digits, "-" and "_" separated by dots)`);
  }
  return segments;
}

/** A kind's allowlist must be specific: at least one literal segment, no empty or odd segment. */
export function assertKeyPattern(pattern) {
  const segments = String(pattern ?? '').split('.');
  const valid = segments.every((segment) => segment === '*' || (SEGMENT.test(segment) && !FORBIDDEN.has(segment)));
  if (!valid || segments.every((segment) => segment === '*')) throw new Error(`Invalid config key pattern: ${JSON.stringify(pattern)}`);
}

export function keyAllowed(patterns, key) {
  const segments = parseKey(key);
  return patterns.some((pattern) => {
    const parts = pattern.split('.');
    return parts.length === segments.length && parts.every((part, index) => part === '*' || part === segments[index]);
  });
}

// A value must survive a JSON round trip, stay small and shallow, and carry no secret.
export function assertJsonValue(value, label) {
  const depth = (item, level) => {
    if (level > MAX_DEPTH) refuse(`${label} is nested deeper than ${MAX_DEPTH} levels`);
    if (item && typeof item === 'object') for (const child of Object.values(item)) depth(child, level + 1);
  };
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    refuse(`${label} is not JSON`);
  }
  if (text === undefined || canonicalJson(parseJson(text)) !== canonicalJson(value)) refuse(`${label} is not plain JSON`);
  if (Buffer.byteLength(text) > MAX_VALUE_BYTES) refuse(`${label} is larger than ${MAX_VALUE_BYTES / 1024} KiB`);
  depth(value, 0);
  assertNoSecret(JSON.stringify(value, null, 2), label);
}

export function readConfig(home) {
  const path = safeHomePath(home, CONFIG_FILE);
  let text;
  try {
    ({ text } = readFileWithStat(path));
  } catch (error) {
    if (error.code === 'ENOENT') return { path, data: {}, existed: false };
    if (error.code !== 'EISDIR') throw error;
    text = null;
  }
  if (text === null) refuse(`${CONFIG_FILE} is not a file; fix it by hand first`);
  let data;
  try {
    data = parseJson(text);
  } catch (error) {
    refuse(`${CONFIG_FILE} is not valid JSON (${error.message}); fix it by hand first`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) refuse(`${CONFIG_FILE} is not a JSON object; fix it by hand first`);
  return { path, data, existed: true };
}

export function writeConfig(home, data, { path, existed }) {
  const mode = existed ? statSync(path).mode & 0o777 : 0o600;
  writeFileAtomic(safeHomePath(home, path), `${JSON.stringify(data, null, 2)}\n`, { mode });
}

/** Hold config.json's lock (shared with the CLI, the hub and the MCP server) for one read-modify-write. */
export function withConfigLock(home, fn) {
  return withFileLock(safeHomePath(home, CONFIG_FILE), fn);
}

export function getKey(data, segments) {
  let current = data;
  for (const segment of segments) {
    if (!current || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, segment)) return { exists: false, value: undefined };
    current = current[segment];
  }
  return { exists: true, value: current };
}

// Returns the dotted paths of the objects it had to create, outermost first.
export function setKey(data, segments, value) {
  const created = [];
  let current = data;
  segments.slice(0, -1).forEach((segment, index) => {
    if (!Object.hasOwn(current, segment)) {
      current[segment] = {};
      created.push(segments.slice(0, index + 1).join('.'));
    } else if (!current[segment] || typeof current[segment] !== 'object' || Array.isArray(current[segment])) {
      refuse(`config key ${segments.slice(0, index + 1).join('.')} holds a value that is not an object; fix it by hand first`);
    }
    current = current[segment];
  });
  current[segments.at(-1)] = value;
  return created;
}

// Remove a key, then the objects listed in `created` (innermost first) while they are empty.
export function deleteKey(data, segments, created = []) {
  const parent = getKey(data, segments.slice(0, -1)).value;
  if (parent && typeof parent === 'object') delete parent[segments.at(-1)];
  for (const dotted of [...created].reverse()) {
    const path = dotted.split('.');
    const holder = getKey(data, path.slice(0, -1)).value;
    const object = getKey(data, path);
    if (object.exists && holder && typeof object.value === 'object' && Object.keys(object.value).length === 0) delete holder[path.at(-1)];
  }
}
