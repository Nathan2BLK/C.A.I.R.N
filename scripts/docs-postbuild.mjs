#!/usr/bin/env node
// Runs after `astro build` (npm run docs:build): records the hash of the sources the site was built from,
// so docs:check can tell when docs-site/dist is stale, and removes Pagefind files the site never loads.
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { BUILD_INFO, DIST_DIR, listFiles, ROOT, sourcesHash } from './docs-site-lib.mjs';
import { readFileSync } from 'node:fs';
import { parseJson } from '../core/fs/json.mjs';

// Starlight bundles its own Pagefind UI (ui-core) and loads only pagefind.js, its worker, wasm and index files.
const UNUSED_PAGEFIND = ['pagefind-ui.js', 'pagefind-ui.css', 'pagefind-component-ui.js', 'pagefind-component-ui.css', 'pagefind-modular-ui.js', 'pagefind-modular-ui.css', 'pagefind-highlight.js'];

if (!existsSync(join(DIST_DIR, 'index.html'))) {
  console.error('docs-postbuild: docs-site/dist/index.html is missing; run the Astro build first.');
  process.exit(1);
}
const removed = [];
for (const name of UNUSED_PAGEFIND) {
  const file = join(DIST_DIR, 'pagefind', name);
  if (existsSync(file)) { removed.push(`pagefind/${name}`); rmSync(file); }
}
const { hash, files } = sourcesHash();
const cairnVersion = parseJson(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const info = join(DIST_DIR, BUILD_INFO);
mkdirSync(dirname(info), { recursive: true });
writeFileSync(info, `${JSON.stringify({ schema: 'cairn.docs-build/1', cairnVersion, sourcesHash: hash, sourceFiles: files }, null, 2)}\n`);
const all = listFiles(DIST_DIR);
const bytes = all.reduce((sum, file) => sum + statSync(file).size, 0);
console.log(`docs-postbuild: recorded Cairn v${cairnVersion} and sources hash ${hash.slice(0, 12)} (${files} source files) in dist/${BUILD_INFO}.`);
console.log(`docs-postbuild: removed unused Pagefind files: ${removed.length ? removed.join(', ') : 'none found'}.`);
console.log(`docs-postbuild: dist has ${all.length} files, ${(bytes / 1024).toFixed(0)} KB (${all.filter((f) => f.endsWith('.html')).length} pages, ${relative(process.cwd(), DIST_DIR) || '.'}).`);
