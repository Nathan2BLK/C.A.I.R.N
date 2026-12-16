import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ui = fileURLToPath(new URL('../hub/ui/', import.meta.url));

function files(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
}

const all = files(ui);
const rel = (path) => relative(ui, path).replaceAll('\\', '/');

test('hub UI: every module parses and every mock is valid JSON', () => {
  for (const file of all.filter((path) => path.endsWith('.mjs'))) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${rel(file)}: ${result.stderr}`);
  }
  for (const file of all.filter((path) => path.endsWith('.json'))) {
    assert.doesNotThrow(() => JSON.parse(readFileSync(file, 'utf8')), rel(file));
  }
});

test('hub UI: loads nothing from the network (CSP default-src self)', () => {
  const remote = /(?:\bimport\b[^'"\n]*['"]https?:|\bfrom\s+['"]https?:|url\(\s*['"]?https?:|\b(?:src|href)\s*=\s*['"]https?:|\bfetch\(\s*['"]https?:)/i;
  for (const file of all.filter((path) => /\.(mjs|html|css)$/.test(path))) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), remote, rel(file));
  }
  const html = readFileSync(join(ui, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>\s*\S/i, 'no inline script (CSP script-src self)');
  assert.doesNotMatch(html, /<style[\s>]/i, 'no inline style block (CSP style-src self)');
});

test('hub UI: every route has a screen, every stylesheet link exists, vendored code is licensed', () => {
  const routes = [...readFileSync(join(ui, 'lib', 'router.mjs'), 'utf8').matchAll(/name: '([a-z-]+)', path:/g)].map((match) => match[1]);
  const app = readFileSync(join(ui, 'app.mjs'), 'utf8');
  for (const name of routes) assert.match(app, new RegExp(`(?:\\b${name}|'${name}'): \\(`), `route ${name} has a screen in app.mjs`);
  const html = readFileSync(join(ui, 'index.html'), 'utf8');
  for (const [, href] of html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)) {
    assert.ok(all.some((path) => rel(path) === href), `stylesheet ${href} exists`);
  }
  const licenses = readFileSync(join(ui, 'vendor', 'LICENSES.md'), 'utf8');
  for (const vendored of all.filter((path) => rel(path).startsWith('vendor/') && path.endsWith('.mjs'))) {
    assert.match(licenses, new RegExp(rel(vendored).replace('vendor/', '').replace('.', '\\.')), `${rel(vendored)} listed in LICENSES.md`);
  }
});
