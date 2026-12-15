import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  packBranding, readBranding, resolvePackSet, selectedBranding,
} from '../core/packs.mjs';
import { fileURLToPath } from 'node:url';
import { useExamplePacks } from './support/example-packs.mjs';

// Organisation branding is tested on the neutral fixture pack.
useExamplePacks();

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-branding-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('readBranding: brand.json without sources.md leaves sources null', (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'brand.json'), JSON.stringify({ name: 'Acme' }));
  const branding = readBranding(dir);
  assert.deepEqual(branding.brand, { name: 'Acme' });
  assert.equal(branding.sources, null);
  assert.equal(branding.path, dir);
});

test('readBranding: brand.json with sources.md returns both', (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'brand.json'), JSON.stringify({ name: 'Acme' }));
  writeFileSync(join(dir, 'sources.md'), '# Sources\n');
  const branding = readBranding(dir);
  assert.deepEqual(branding.brand, { name: 'Acme' });
  assert.equal(branding.sources, '# Sources\n');
});

test('readBranding: no brand.json (missing folder or missing file) is null', (t) => {
  const dir = scratch(t);
  assert.equal(readBranding(dir), null);
  assert.equal(readBranding(join(dir, 'does-not-exist')), null);
});

test('packBranding: a pack with no contributes.branding (core, dev) is null', () => {
  assert.equal(packBranding('core'), null);
  assert.equal(packBranding('dev'), null);
  assert.equal(packBranding('brain-skill'), null);
});

test('packBranding: example-org resolves its branding folder with pack, brand and sources', () => {
  const branding = packBranding('example-org');
  assert.ok(branding);
  assert.equal(branding.pack, 'example-org');
  assert.equal(branding.brand.name, 'Example Org');
  assert.ok(branding.brand.colors);
  assert.ok(branding.sources && branding.sources.includes('brand.example.com'));
});

test('selectedBranding: no pack contributing branding selected (example-org disabled) is null', () => {
  assert.equal(selectedBranding(['core']), null);
  assert.equal(selectedBranding(['core', 'dev', 'creative', 'brain-skill']), null);
  assert.equal(selectedBranding([]), null);
});

test('selectedBranding: a later-ordered enabled pack (example-org) contributes and is resolved', () => {
  const branding = selectedBranding(['core', 'example-org']);
  assert.ok(branding);
  assert.equal(branding.pack, 'example-org');
  assert.equal(branding.brand.name, 'Example Org');
});

test('selectedBranding: resolution honors shippedPackOrder, not the input array order', () => {
  const inOrder = selectedBranding(['core', 'example-org']);
  const reversed = selectedBranding(['example-org', 'core']);
  assert.deepEqual(inOrder, reversed);
  // example-org alone (core not selected) still resolves: shippedPackOrder does not require core.
  assert.ok(selectedBranding(['example-org']));
});

test('cairn-deck is an opt-in core branding pack that depends on creative (the presenter that uses it)', () => {
  const result = resolvePackSet(['cairn-deck', 'creative', 'core']);
  assert.deepEqual(result.loaded, ['core', 'cairn-deck', 'creative']);
  assert.deepEqual(result.findings.filter(({ severity }) => severity !== 'info'), []);
  for (const selection of [['cairn-deck'], ['cairn-deck', 'core']]) {
    const withoutCreative = resolvePackSet(selection);
    assert.ok(withoutCreative.findings.some(({ rule, pack }) => rule === 'requires-disabled' && pack === 'cairn-deck'), selection.join('+'));
    assert.equal(withoutCreative.loaded.includes('cairn-deck'), false);
  }
  const branding = packBranding('cairn-deck');
  assert.ok(branding);
  assert.equal(branding.pack, 'cairn-deck');
  assert.equal(branding.brand.name, 'Cairn');
  assert.match(branding.sources, /hub\/ui\/styles\/tokens\.css/);
  assert.match(branding.sources, /hub\/ui\/components\/icons\.mjs/);
});

test('cairn-deck precedes an organisation brand when both are selected; either alone remains distinct', () => {
  assert.equal(selectedBranding(['core', 'example-org']).pack, 'example-org', 'Organisation-only behaviour is unchanged');
  assert.equal(selectedBranding(['core', 'creative', 'cairn-deck']).pack, 'cairn-deck');
  const forward = selectedBranding(['core', 'creative', 'example-org', 'cairn-deck']);
  const reverse = selectedBranding(['cairn-deck', 'example-org', 'creative', 'core']);
  assert.equal(forward.pack, 'cairn-deck');
  assert.deepEqual(forward, reverse);
  assert.equal(selectedBranding(['core', 'creative']), null, 'neutral default remains when branding is disabled');
});

test('cairn-deck theme has the Slidev layout contract and exact internal mark geometry', () => {
  const theme = join(ROOT, 'packs/cairn-deck/branding/theme');
  const pkg = JSON.parse(readFileSync(join(theme, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'slidev-theme-cairn-deck');
  assert.equal(pkg.slidev.aspectRatio, '16/9');
  assert.equal(pkg.slidev.canvasWidth, 960);
  assert.equal(pkg.slidev.defaults.aspectRatio, '16/9');
  assert.equal(pkg.slidev.defaults.canvasWidth, 960);
  assert.equal(pkg.slidev.canvasWidth / 16 * 9, 540);
  for (const layout of ['cover', 'default', 'section', 'architecture', 'evidence', 'statement', 'big-number', 'before-after', 'stack', 'journey', 'waterfall', 'spotlight', 'closing', 'trail-map', 'trail-number', 'cost-compare', 'quote']) {
    assert.ok(existsSync(join(theme, 'layouts', `${layout}.vue`)), `${layout} layout exists`);
  }
  assert.ok(existsSync(join(theme, 'components/CairnMark.vue')));
  assert.ok(existsSync(join(theme, 'styles/index.css')));
  assert.ok(existsSync(join(theme, 'example.md')));
  assert.ok(existsSync(join(theme, 'gallery.md')));
  const sheets = readFileSync(join(theme, 'LAYOUTS.md'), 'utf8');
  for (const layout of readdirSync(join(theme, 'layouts')).map((name) => name.replace(/\.vue$/, ''))) {
    assert.ok(sheets.includes(`### ${layout}\n`), `${layout} has a sheet in LAYOUTS.md`);
  }

  const source = readFileSync(join(ROOT, 'hub/ui/components/icons.mjs'), 'utf8');
  const mark = readFileSync(join(theme, 'components/CairnMark.vue'), 'utf8');
  for (const value of [
    // Waymark identity mark: four split stones (the capstone last).
    'M6.4 41.6 9.2 36.6 20 34.9 35.8 35.6 41.8 38.6 40.9 42.7 26 44 11 43.8Z',
    'M10.8 31.2 13.9 27.6 27 26.5 33.9 27.9 34.9 30.9 29.9 32.4 15.2 32.8Z',
    'M17.1 24.2 19.2 19.9 28 18.5 32.2 20.5 31.6 23.6 24 25Z',
    'M20.9 15.6 22.5 11.9 27.6 11.1 29.6 13.3 27.9 16.1Z',
  ]) {
    assert.ok(source.includes(value), `source mark contains ${value}`);
    assert.ok(mark.includes(value), `theme mark contains ${value}`);
  }
});

test('cairn-deck contains no private asset payloads or theme dependencies; its only third-party files are the OFL fonts', () => {
  // Identity v2 ("Waymark") ships two SIL OFL 1.1 font families with their licence texts, and the Cairn logos
  // as SVG. Nothing else may be a binary or a third-party file, and no file may point at the network.
  const branding = join(ROOT, 'packs/cairn-deck/branding');
  const files = [];
  const visit = (folder) => {
    for (const name of readdirSync(folder)) {
      if (name === 'node_modules') continue;
      const path = join(folder, name);
      if (statSync(path).isDirectory()) visit(path);
      else files.push(path);
    }
  };
  visit(branding);
  assert.ok(!existsSync(join(branding, 'assets')), 'no licensed asset bucket is shipped');
  const fonts = files.map((path) => path.slice(branding.length + 1).replaceAll('\\', '/')).filter((relative) => relative.startsWith('theme/fonts/'));
  assert.deepEqual(fonts.sort(), [
    'theme/fonts/OFL-Geologica.txt', 'theme/fonts/OFL-IBM-Plex-Mono.txt',
    'theme/fonts/geologica-latin-ext-full-normal.woff2', 'theme/fonts/geologica-latin-full-normal.woff2',
    'theme/fonts/ibm-plex-mono-latin-400-normal.woff2', 'theme/fonts/ibm-plex-mono-latin-500-normal.woff2',
  ]);
  for (const font of fonts.filter((relative) => relative.endsWith('.woff2'))) {
    const name = font.split('/').pop();
    assert.deepEqual(readFileSync(join(branding, font)), readFileSync(join(ROOT, 'hub/ui/fonts', name)), `${name} is the hub's audited file`);
  }
  for (const path of files) {
    const relative = path.slice(branding.length + 1).replaceAll('\\', '/');
    if (relative.endsWith('.woff2')) continue;
    assert.match(relative, /\.(json|md|css|vue|ts|svg)$|^theme\/fonts\/OFL-[\w-]+\.txt$/);
    const text = readFileSync(path, 'utf8');
    assert.doesNotMatch(text, /SharePoint|assetbank|brand-private/i, relative);
    if (relative.startsWith('theme/fonts/OFL-')) { assert.match(text, /SIL OPEN FONT LICENSE Version 1\.1/, relative); continue; }
    // An SVG declares its XML namespace; that is a name, not a request.
    assert.doesNotMatch(text.replaceAll('xmlns="http://www.w3.org/2000/svg"', ''), /https?:\/\//, relative);
  }
  const pkg = JSON.parse(readFileSync(join(branding, 'theme/package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});
