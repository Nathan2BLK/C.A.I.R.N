import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';

// The one way Cairn parses JSON text it did not build itself in this process (files, tool output, pack
// data). A UTF-8 byte order mark, which Windows editors (Notepad, PowerShell `Set-Content -Encoding utf8`
// on Windows PowerShell 5) put at the start of a file, is not JSON: `JSON.parse` rejects it, and a config a
// user saved in Notepad would then make every command fail. Every reader goes through here, and a test
// (test/json-reader.test.mjs) refuses a raw `JSON.parse` anywhere else in the product code.

const BOM = /^﻿/;

/** `JSON.parse` that ignores a leading UTF-8 byte order mark. Same errors as `JSON.parse` otherwise. */
export function parseJson(text, reviver) {
  return JSON.parse(String(text).replace(BOM, ''), reviver);
}

/** Reads and parses a JSON file (BOM-safe). Errors as `readFileSync` and `JSON.parse`. */
export function readJsonFile(path) {
  return parseJson(readFileSync(path, 'utf8'));
}

/**
 * Reads a file through one open handle, so the checks on its stat (a regular file, a size limit) are
 * about the very file that is read (no check-then-read race on the path). `text` is null when the
 * path is not a regular file or is larger than `maxBytes`; `stat` tells which. A path that does not
 * exist throws ENOENT, a folder may throw EISDIR, as `openSync`.
 */
export function readFileWithStat(path, { maxBytes = Infinity } = {}) {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return { stat, text: null };
    return { stat, text: readFileSync(fd, 'utf8') };
  } finally {
    closeSync(fd);
  }
}
