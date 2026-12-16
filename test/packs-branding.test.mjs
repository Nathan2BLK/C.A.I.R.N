import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import path from 'node:path';
import test from 'node:test';
import {
  packBranding, readBranding, resolvePackSet, selectedBranding,
} from '../core/packs.mjs';
import { playwrightDir, playwrightInstallCommand, themeArg } from '../packs/cairn-deck/tools/theme-path.mjs';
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
    'M41 39.5 C40.9 40.3 41 41.1 40.4 41.7 C39.7 42.2 38.7 42.5 37.1 42.8 C35.6 43.1 34.3 43.3 31 43.4 C27.7 43.6 20.4 43.6 17.1 43.5 C13.9 43.4 13.2 43 11.4 42.8 C9.6 42.6 7.3 42.6 6.4 42.1 C5.5 41.6 6.1 40.6 6.2 39.7 C6.2 38.9 5.9 37.6 6.6 36.9 C7.4 36.2 8.8 35.9 10.5 35.6 C12.2 35.2 13.5 34.9 16.8 34.8 C20.2 34.7 26.9 35.1 30.4 35.2 C33.9 35.3 36.1 35.1 37.9 35.3 C39.7 35.5 40.9 36 41.4 36.7 C41.9 37.4 41.2 38.7 41 39.5Z',
    'M35.4 29.6 C35.5 30.3 36.4 31.1 35.9 31.5 C35.3 32 33.8 32.2 32.4 32.4 C31 32.5 29.6 32.5 27.3 32.6 C25 32.6 20.7 32.9 18.6 32.7 C16.5 32.6 15.6 32.2 14.4 31.9 C13.2 31.7 12.1 31.5 11.4 31.1 C10.8 30.7 10.3 30.1 10.3 29.6 C10.4 29 11 28.2 11.7 27.7 C12.4 27.3 13.3 27 14.5 26.7 C15.7 26.5 17 26.3 19.1 26.1 C21.2 26 25.1 25.9 27.4 26 C29.6 26 31 26 32.4 26.3 C33.8 26.5 35.3 26.8 35.8 27.3 C36.3 27.9 35.4 28.9 35.4 29.6Z',
    'M33.5 20.9 C33.5 21.5 32.8 22.1 32.3 22.5 C31.8 22.9 31.3 23.1 30.6 23.3 C29.8 23.5 29.2 23.7 27.7 23.8 C26.2 23.9 23.2 24 21.7 23.9 C20.2 23.9 19.4 23.7 18.7 23.5 C17.9 23.3 17.6 23.1 17.1 22.8 C16.7 22.5 16.3 22 16.3 21.5 C16.2 21 16.5 20.2 16.9 19.8 C17.3 19.3 17.7 19.1 18.4 18.8 C19.2 18.5 19.9 18.3 21.4 18.1 C22.9 17.9 25.9 17.8 27.4 17.8 C29 17.8 29.8 17.9 30.6 18.1 C31.4 18.3 31.8 18.5 32.3 19 C32.8 19.5 33.5 20.3 33.5 20.9Z',
    'M30.3 13.2 C30.3 13.6 30.1 14 29.8 14.3 C29.5 14.6 29.1 14.8 28.7 15 C28.2 15.2 27.8 15.4 26.9 15.5 C26.1 15.6 24.5 15.7 23.6 15.6 C22.7 15.6 22.1 15.5 21.6 15.4 C21.1 15.2 20.9 15 20.7 14.7 C20.5 14.4 20.5 14 20.5 13.6 C20.5 13.2 20.3 12.6 20.4 12.2 C20.6 11.9 21.1 11.6 21.6 11.4 C22.1 11.2 22.7 11 23.5 10.9 C24.3 10.9 25.8 10.8 26.7 10.8 C27.5 10.9 28.1 10.9 28.6 11.1 C29.1 11.2 29.5 11.4 29.8 11.8 C30.1 12.1 30.3 12.8 30.3 13.2Z',
  ]) {
    assert.ok(source.includes(value), `source mark contains ${value}`);
    assert.ok(mark.includes(value), `theme mark contains ${value}`);
  }
});

test('deck-check passes the theme relative to the deck with forward slashes, on posix and Windows paths', () => {
  assert.equal(themeArg('/w/deck/slides.md', '/r/packs/cairn-deck/branding/theme', path.posix), '../../r/packs/cairn-deck/branding/theme');
  assert.equal(themeArg('/r/decks/a/slides.md', '/r/packs/theme', path.posix), '../../packs/theme');
  assert.equal(themeArg('/r/decks/slides.md', '/r/decks/theme', path.posix), './theme');
  assert.equal(themeArg('/r/decks/slides.md', '/r/decks', path.posix), '.');
  const win = themeArg('C:\\Users\\me\\deck\\slides.md', 'C:\\Users\\me\\Repos\\C.A.I.R.N\\packs\\cairn-deck\\branding\\theme', path.win32);
  assert.equal(win, '../Repos/C.A.I.R.N/packs/cairn-deck/branding/theme');
  assert.equal(themeArg('C:\\d\\slides.md', 'C:\\d\\theme', path.win32), './theme');
  assert.ok(!win.includes('\\') && !/^[A-Za-z]:/.test(win));
  assert.throws(() => themeArg('C:\\d\\slides.md', 'D:\\theme', path.win32), /another drive/);
  assert.equal(playwrightDir({ CAIRN_PLAYWRIGHT_DIR: '/x/pw' }, '/home/u', path.posix), path.posix.resolve('/x/pw'));
  assert.equal(playwrightDir({}, '/home/u', path.posix),   '/home/u/.cairn-playwright');
    assert.match(playwrightInstallCommand('/home/u/.cairn-playwright'), /npm install --prefix "\/home\/u\/\.cairn-playwright" playwright-chromium@1\.57\.0/);
});

test('cairn-deck spotlight gives each instance its own mask id and reports a zone key it does not know', () => {
  const source = readFileSync(join(ROOT, 'packs/cairn-deck/branding/theme/layouts/spotlight.vue'), 'utf8');
  assert.ok(!/<mask id=/.test(source) && !/url\(#cairn-spot\)/.test(source), 'no fixed mask id');
  assert.match(source, /<mask :id="maskId">/);
  assert.match(source, /:mask="`url\(#\$\{maskId\}\)`"/);
  assert.match(source, /maskId = `cairn-spot-\$\{\+\+spotCount\}`/);
  assert.match(source, /<script lang="ts">\s*let spotCount = 0/, 'the counter lives at module level, shared by instances');
  assert.match(source, /console\.error\(`spotlight zone/);
  assert.match(source, /ZONE_KEYS = \['x', 'y', 'w', 'h', 'note'\]/);
  assert.match(readFileSync(join(ROOT, 'packs/cairn-deck/branding/theme/LAYOUTS.md'), 'utf8'), /Quote a note that\s+contains a comma/);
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
    // The one picture: the Cairn hub's own Home screen with its sample data (hub ?mock=default), for the spotlight slide.
    if (relative === 'theme/public/hub-home.webp') continue;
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
