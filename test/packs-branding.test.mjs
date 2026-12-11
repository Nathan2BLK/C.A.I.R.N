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
  for (const layout of ['cover', 'default', 'section', 'architecture', 'evidence', 'statement', 'big-number', 'before-after', 'stack', 'journey', 'waterfall', 'spotlight', 'closing']) {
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
    'M3 27.5c4-2.2 8.3-3.3 13-3.3s9 1.1 13 3.3',
    'cx="16" cy="20.6" rx="8.2" ry="3.4"',
    'cx="15.2" cy="14.4" rx="5.9" ry="2.8"',
    'cx="16.4" cy="9.2" rx="3.7" ry="2.2"',
  ]) {
    assert.ok(source.includes(value), `source mark contains ${value}`);
    assert.ok(mark.includes(value), `theme mark contains ${value}`);
  }
});

test('cairn-deck contains no private/licensed asset payloads or theme dependencies', () => {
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
  for (const path of files) {
    const relative = path.slice(branding.length + 1).replaceAll('\\', '/');
    assert.match(relative, /\.(json|md|css|vue)$/);
    const text = readFileSync(path, 'utf8');
    assert.doesNotMatch(text, /SharePoint|assetbank|brand-private/i, relative);
    assert.doesNotMatch(text, /https?:\/\//, relative);
  }
  const pkg = JSON.parse(readFileSync(join(branding, 'theme/package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
});
