import { readFileSync } from 'node:fs';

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
