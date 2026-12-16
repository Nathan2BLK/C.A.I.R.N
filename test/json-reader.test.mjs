import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseJson, readJsonFile } from '../core/fs/json.mjs';
import { loadVaultConfig } from '../core/brain/config.mjs';

// A UTF-8 byte order mark (Notepad, Windows PowerShell 5 `-Encoding utf8`) must never make Cairn refuse a
// JSON file. All product code parses through core/fs/json.mjs; this test keeps it that way.

const root = fileURLToPath(new URL('..', import.meta.url));
const PRODUCT = ['core', 'cli', 'adapters', 'brain-adapters', 'scripts', 'hub'];
// Browser code (hub/ui) cannot import core/fs; these files are being reworked in another change and move
// to the shared reader there. An entry that no longer has a raw parse fails below, so the list only shrinks.
const ALLOWED = new Set(['core/fs/json.mjs', 'core/lint/definitions.mjs']);

function files(dir) {
  const out = [];
  for (const name of readdirSync(join(root, dir))) {
    const path = join(dir, name);
    if (name === 'node_modules' || path.replaceAll('\\', '/').startsWith('hub/ui')) continue;
    if (statSync(join(root, path)).isDirectory()) out.push(...files(path));
    else if (name.endsWith('.mjs')) out.push(path.replaceAll('\\', '/'));
  }
  return out;
}

test('product code parses JSON only through core/fs/json.mjs (BOM-safe)', () => {
  const raw = /(?<![\w.])JSON\.parse\(/;
  const offenders = [];
  const allowedSeen = new Set();
  for (const dir of PRODUCT) {
    for (const file of files(dir)) {
      const text = readFileSync(join(root, file), 'utf8');
      if (!raw.test(text)) continue;
      if (ALLOWED.has(file)) allowedSeen.add(file);
      else offenders.push(file);
    }
  }
  assert.deepEqual(offenders, [], `use parseJson/readJsonFile from core/fs/json.mjs instead of JSON.parse in: ${offenders.join(', ')}`);
  const stale = [...ALLOWED].filter((file) => file !== 'core/fs/json.mjs' && !allowedSeen.has(file));
  assert.deepEqual(stale, [], `remove from ALLOWED (no raw JSON.parse left): ${stale.join(', ')}`);
});

test('parseJson ignores a BOM and otherwise behaves like JSON.parse', () => {
  assert.deepEqual(parseJson('﻿{"a":1}'), { a: 1 });
  assert.deepEqual(parseJson('[1,2]'), [1, 2]);
  assert.deepEqual(parseJson(Buffer.from('﻿{"b":true}', 'utf8')), { b: true });
  assert.throws(() => parseJson('{oops'), SyntaxError);
  assert.equal(parseJson('{"n":2}', (key, value) => (key === 'n' ? value * 2 : value)).n, 4);
});

test('a brain config saved with a BOM still loads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-bom-'));
  try {
    mkdirSync(join(dir, '_brain'), { recursive: true });
    writeFileSync(join(dir, '_brain', 'config.json'), `﻿${JSON.stringify({ vault_id: 'bom-test', schema: 'cairn.vault/1' })}`);
    const file = join(dir, 'x.json');
    writeFileSync(file, '﻿{"ok":1}');
    assert.deepEqual(readJsonFile(file), { ok: 1 });
    let config;
    assert.doesNotThrow(() => { config = loadVaultConfig(dir); });
    assert.ok(config, relative(root, dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
