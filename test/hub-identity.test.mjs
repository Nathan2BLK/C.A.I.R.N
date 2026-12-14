// The shared visual layer of the hub (Waymark identity): tokens resolve, fonts are self-hosted with their
// licences, every screen has its own stylesheet, the brand components exist, and the settings that
// drive the look keep their stored values.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ROUTES } from '../hub/ui/lib/router.mjs';
import { WAYMARK_KINDS, TONE_WAYMARK } from '../hub/ui/components/icons.mjs';
import { validateSettings, DEFAULT_SETTINGS } from '../core/hub/settings.mjs';

const ui = fileURLToPath(new URL('../hub/ui/', import.meta.url));
const read = (p) => readFileSync(join(ui, p), 'utf8');
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
const own = files(ui).filter((p) => /\.(css|mjs|html)$/.test(p) && !/[\\/](vendor|mock|fonts)[\\/]/.test(p));

test('every var(--…) used in the hub UI is defined somewhere (no silent fallback to nothing)', () => {
  const defined = new Set();
  const used = new Map();
  for (const path of own) {
    const text = readFileSync(path, 'utf8');
    for (const m of text.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) defined.add(m[1]);
    for (const m of text.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*(,)?/g)) if (!m[2]) used.set(m[1], relative(ui, path));
  }
  const missing = [...used].filter(([name]) => !defined.has(name));
  assert.deepEqual(missing, [], `undefined custom properties: ${missing.map(([n, f]) => `${n} (${f})`).join(', ')}`);
});

test('fonts are self-hosted woff2 files with their OFL licences, declared with font-display: swap', () => {
  const tokens = read('styles/tokens.css');
  const urls = [...tokens.matchAll(/url\("\.\.\/fonts\/([^"]+)"\)/g)].map((m) => m[1]);
  assert.ok(urls.length >= 4, 'tokens.css declares the hub fonts');
  for (const name of new Set(urls)) {
    assert.match(name, /\.woff2$/);
    assert.ok(existsSync(join(ui, 'fonts', name)), `fonts/${name} exists`);
  }
  const faces = tokens.match(/@font-face\s*{[^}]*}/g) || [];
  assert.ok(faces.length >= 4 && faces.every((f) => /font-display:\s*swap/.test(f)), 'every @font-face swaps');
  assert.doesNotMatch(tokens + read('index.html'), /https?:\/\/[^"')\s]*(fonts|googleapis|gstatic)/i, 'no remote font');
  for (const licence of ['OFL-Geologica.txt', 'OFL-IBM-Plex-Mono.txt']) assert.ok(existsSync(join(ui, 'fonts', licence)), licence);
  const licences = read('vendor/LICENSES.md');
  for (const name of new Set(urls)) assert.ok(licences.includes(name), `vendor/LICENSES.md lists ${name}`);
  assert.match(read('index.html'), /font-src 'self'/);
});

test('every screen has its own stylesheet, linked from index.html after components.css', () => {
  const html = read('index.html');
  const at = (href) => html.indexOf(`href="${href}"`);
  assert.ok(at('styles/components.css') > at('styles/base.css') && at('styles/base.css') > at('styles/tokens.css'));
  for (const route of ROUTES) {
    const href = `styles/screens/${route.name}.css`;
    assert.ok(existsSync(join(ui, href)), `${href} exists`);
    assert.ok(at(href) > at('styles/components.css'), `${href} is linked after components.css`);
  }
});

test('brand components: the four-stone mark, the outlined wordmark and the waymark glyphs', () => {
  const icons = read('components/icons.mjs');
  assert.match(icons, /export function CairnMark/);
  assert.match(icons, /class="mark-cap"/);
  assert.match(icons, /export function Wordmark/);
  assert.match(icons, /export function Stones/);
  assert.deepEqual(WAYMARK_KINDS.sort(), ['check', 'info', 'needs', 'ok', 'pending', 'problem']);
  for (const tone of ['ok', 'warn', 'error', 'attention', 'info', 'neutral']) assert.ok(WAYMARK_KINDS.includes(TONE_WAYMARK[tone]), tone);
  const favicon = read('favicon.svg');
  assert.match(favicon, /M20\.9 15\.6/, 'favicon carries the capstone');
});

test('accent and theme labels are the mineral names; stored values stay the same', () => {
  const settings = read('lib/settings.mjs');
  for (const [value, label] of [['sky', 'Lichen'], ['lagoon', 'Tarn'], ['twilight', 'Heather'], ['sunrise', 'Ochre']]) {
    assert.match(settings, new RegExp(`value: '${value}', label: '${label}'`));
  }
  assert.match(settings, /value: 'dark', label: 'Slate'/);
  assert.match(settings, /value: 'light', label: 'Paper'/);
  for (const accent of ['lagoon', 'twilight', 'sunrise']) assert.match(read('styles/tokens.css'), new RegExp(`data-accent="${accent}"`));
});

test('"Show commands" is a hub setting, off by default, optional in older files', () => {
  assert.equal(DEFAULT_SETTINGS.showCommands, false);
  const base = { schema: 'hub-settings/1', theme: 'dark', density: 'comfortable', accent: null, layoutPreset: 'overview', layout: [], showRestricted: false };
  assert.equal(validateSettings(base).showCommands, false, 'a file written before the setting existed reads as off');
  assert.equal(validateSettings({ ...base, showCommands: true }).showCommands, true);
  assert.throws(() => validateSettings({ ...base, showCommands: 'yes' }), /showCommands/);
  // The card source footer hides through CSS unless html[data-commands="on"].
  assert.match(read('styles/components.css'), /:root:not\(\[data-commands="on"\]\) \.cmd-hint\.is-source/);
  assert.match(read('lib/settings.mjs'), /root\.dataset\.commands/);
});

test('motion respects reduced motion and nothing in the shared layer loops on a timer', () => {
  const base = read('styles/base.css');
  assert.match(base, /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-duration: 0ms !important/);
  assert.match(read('styles/tokens.css'), /prefers-reduced-motion: reduce\)\s*{\s*:root\s*{[^}]*--p-dur-trail: 0ms/);
  const components = read('styles/components.css');
  const infinite = [...components.matchAll(/animation:[^;]*infinite[^;]*;/g)].map((m) => m[0]);
  for (const rule of infinite) assert.match(rule, /spin|stone-breathe/, `only spinners and skeletons loop: ${rule}`);
});
