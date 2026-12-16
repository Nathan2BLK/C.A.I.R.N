import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BRANDING_SCHEMA, SUMMARY_WORD_LIMIT, brandSummary, colorToCss, colorToHex, countWords, hexToColor, listBrands, normalizeColor,
  packBrand, readBrand, resolveTokens, tokensToCss, validateBrand, validateTokens, wcagContrast,
} from '../core/branding/index.mjs';
import { lintDefinitions } from '../core/lint/definitions.mjs';
import { validatePack } from '../core/pack-source/validate.mjs';
import { readBranding } from '../core/packs.mjs';
import { kindFor } from '../core/spec/kinds.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(ROOT, 'cli/bin/cairn.mjs');
const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-brand-model-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const px = (value) => ({ value, unit: 'px' });
const rules = (findings, severity = 'error') => findings.filter((item) => item.severity === severity).map(({ rule }) => rule);

// A complete /2 brand of a made-up organisation: every section, every check type.
const TOKENS = {
  color: {
    $type: 'color',
    ink: { $value: '#101418' },
    paper: { $value: { colorSpace: 'srgb', components: [1, 1, 1], hex: '#ffffff' } },
    river: { $value: '#0B6E99' },
    ember: { $value: '#C2410C' },
    accent: { $value: '{color.river}' },
  },
  font: { $type: 'fontFamily', body: { $value: ['Inter', 'system-ui', 'sans-serif'] }, mono: { $value: 'JetBrains Mono' } },
  space: { $type: 'dimension', gutter: { $value: px(24) } },
  motion: { fast: { $type: 'duration', $value: { value: 150, unit: 'ms' } }, ease: { $type: 'cubicBezier', $value: [0.2, 0, 0, 1] } },
  type: { title: { $type: 'typography', $value: { fontFamily: '{font.body}', fontSize: px(44), fontWeight: 'semi-bold', letterSpacing: px(0), lineHeight: 1.1 } } },
  shadow: { card: { $type: 'shadow', $value: { color: '#00000040', offsetX: px(0), offsetY: px(2), blur: px(8), spread: px(0) } } },
};
const fullBrand = () => ({
  schema: 'cairn.branding/2',
  name: 'Example org',
  voice: 'Plain and direct.',
  logos: { mark: 'The river mark, never recoloured.' },
  tokens: structuredClone(TOKENS),
  musts: [
    { id: 'no-back-references', rule: 'Never define a private code early and refer back to it later.' },
    { id: 'fonts', rule: 'Only the brand fonts.', check: { type: 'fonts', allow: ['{font.body}', '{font.mono}'] } },
    { id: 'contrast', rule: 'Body text meets AA.', check: { type: 'contrast', min: 'AA', pairs: [['{color.ink}', '{color.paper}'], ['#FFFFFF', '{color.river}']] } },
    { id: 'logo-on-cover', rule: 'The mark is on the cover.', check: { type: 'logo', layouts: ['cover'], logo: 'mark' } },
    { id: 'no-red', rule: 'No pure red.', check: { type: 'forbidden-colors', colors: ['#FF0000'] } },
    { id: 'short-slides', rule: 'At most 40 words per slide.', check: { type: 'max-words', max: 40 } },
  ],
  defaults: { layouts: ['cover', 'default', 'section'], density: 'balanced' },
  knobs: {
    accent: { values: ['{color.river}', '{color.ember}'], default: '{color.river}', description: 'The one accent of a deck.' },
    density: { values: ['airy', 'balanced', 'dense'] },
    motion: { values: ['none', 'subtle', 'expressive'], default: 'subtle' },
  },
  freedom: { may: ['Invent a new layout when no layout fits.', 'Choose an illustration style within the palette.'], limits: ['Never recolour the mark.'] },
  variety: {
    guidance: ['Alternate the section-opener layout between decks.'],
    rotate: ['accent'],
    moods: { calm: { density: 'airy', motion: 'none' }, launch: { accent: '{color.ember}', motion: 'expressive' } },
  },
  engines: { slidev: { theme: 'theme/' }, pptx: { template: 'assets/master.potx' } },
});

test('branding kind: the registry names cairn.branding/2 and keeps the schema implicit so /1 files stay valid', () => {
  const kind = kindFor('branding');
  assert.equal(kind.schema, BRANDING_SCHEMA);
  assert.equal(kind.schemaOn, 'implicit');
});

test('/1: a brand.json without schema reads unchanged and never has an error', (t) => {
  const dir = scratch(t);
  const raw = { name: 'Acme', colors: { primary: '#112233' }, fonts: { primary: 'Arial' }, logos: { note: 'none' }, voice: 'Short.', theme: 'default' };
  writeFileSync(join(dir, 'brand.json'), JSON.stringify(raw));
  writeFileSync(join(dir, 'sources.md'), '# Sources\n');
  const read = readBrand(dir);
  assert.equal(read.ok, true);
  assert.deepEqual(read.findings, []);
  assert.deepEqual(read.raw, raw);
  assert.equal(read.brand.schema, 'cairn.branding/1');
  assert.deepEqual(read.brand.colors, raw.colors);
  assert.deepEqual(read.brand.fonts, raw.fonts);
  assert.equal(read.brand.tokens.size, 0);
  assert.deepEqual(read.brand.musts, []);
  assert.equal(read.sources, '# Sources\n');
  // The loader's own reader is untouched: same raw object as before.
  assert.deepEqual(readBranding(dir).brand, raw);
});

test('/1: odd shapes are warnings, /2 fields without the schema are only pointed out, and nothing is an error', () => {
  const odd = validateBrand({ colors: 'blue', musts: [{ id: 'x', rule: 'y' }], knobs: 3 });
  assert.equal(odd.ok, true);
  assert.deepEqual(rules(odd.findings), []);
  assert.ok(odd.findings.some(({ rule, severity }) => rule === 'brand-shape' && severity === 'warn'));
  assert.ok(odd.findings.some(({ rule, severity, message }) => rule === 'brand-schema' && severity === 'info' && /musts, knobs/.test(message)));
  assert.deepEqual(odd.brand.musts, [], 'a /1 file never gets /2 sections read');
  assert.equal(validateBrand({ schema: 'cairn.branding/1', name: 'Acme' }).brand.version, 1);
});

test('readBrand: missing, unreadable and non-object files are findings, never exceptions', (t) => {
  const dir = scratch(t);
  const missing = readBrand(dir);
  assert.equal(missing.exists, false);
  assert.deepEqual(missing.findings.map(({ rule, severity }) => [rule, severity]), [['brand-missing', 'warn']]);
  assert.equal(readBrand(join(dir, 'nowhere')).exists, false);
  writeFileSync(join(dir, 'brand.json'), '{ not json');
  const broken = readBrand(dir);
  assert.equal(broken.ok, false);
  assert.equal(broken.brand, null);
  assert.deepEqual(rules(broken.findings), ['brand-json']);
  writeFileSync(join(dir, 'brand.json'), '[1, 2]');
  assert.deepEqual(rules(readBrand(dir).findings), ['brand-shape']);
  writeFileSync(join(dir, 'brand.json'), JSON.stringify({ schema: 'cairn.branding/9', name: 'Later' }));
  assert.deepEqual(rules(readBrand(dir).findings), ['brand-schema']);
});

test('/2: a complete brand is valid and normalised', () => {
  const { ok, brand, findings } = validateBrand(fullBrand(), { exists: () => true });
  assert.deepEqual(findings, []);
  assert.equal(ok, true);
  assert.equal(brand.schema, 'cairn.branding/2');
  // colours and fonts are derived from the tokens for whoever asks the /1 questions
  assert.equal(brand.colors.ink, '#101418');
  assert.equal(brand.colors.accent, '#0B6E99');
  assert.equal(brand.fonts.body, 'Inter, system-ui, sans-serif');
  assert.equal(brand.fonts.mono, '"JetBrains Mono"');
  assert.equal(brand.musts.length, 6);
  const contrast = brand.musts.find(({ id }) => id === 'contrast').check;
  assert.equal(contrast.min, 4.5);
  assert.ok(contrast.pairs.every(({ ratio }) => ratio >= 4.5));
  assert.deepEqual(brand.musts.find(({ id }) => id === 'short-slides').check, { type: 'max-words', max: 40, per: 'slide' });
  // a knob's default may live in `defaults`; both places end up agreeing
  assert.equal(brand.knobs.density.default, 'balanced');
  assert.deepEqual(brand.defaults, { layouts: ['cover', 'default', 'section'], density: 'balanced', accent: '{color.river}', motion: 'subtle' });
  assert.deepEqual(brand.freedom.limits, ['Never recolour the mark.']);
  assert.deepEqual(brand.variety.rotate, ['accent']);
  assert.deepEqual(Object.keys(brand.variety.moods), ['calm', 'launch']);
  assert.deepEqual(brand.engines, { slidev: { theme: 'theme/', requires: 'slidev' }, pptx: { template: 'assets/master.potx', requires: 'python-pptx' } });
});

test('/2: freedom may be a plain list; x- keys and x- check types are kept and not interpreted', () => {
  const raw = { ...fullBrand(), freedom: ['Invent a layout.'], 'x-notes': { anything: true } };
  raw.musts.push({ id: 'custom', rule: 'A house rule.', check: { type: 'x-house', data: [1] } });
  raw.engines['x-keynote'] = { theme: 'nowhere/' };
  const { ok, brand, findings } = validateBrand(raw, { exists: (path) => path !== 'nowhere/' });
  assert.equal(ok, true, JSON.stringify(findings));
  assert.deepEqual(brand.freedom, { may: ['Invent a layout.'], limits: [] });
  assert.deepEqual(brand.musts.at(-1).check, { type: 'x-house', data: [1] });
  assert.equal(brand.engines['x-keynote'], undefined);
});

test('/2: each invalid section is an error with its own rule', async (t) => {
  const broken = (change) => { const raw = fullBrand(); change(raw); return validateBrand(raw, { exists: (path) => path !== 'missing/' }); };
  const cases = {
    'name missing': [(raw) => { delete raw.name; }, 'brand-shape'],
    'colors of the wrong type': [(raw) => { raw.colors = ['#fff']; }, 'brand-shape'],
    'must without rule text': [(raw) => { raw.musts[0] = { id: 'silent', check: { type: 'max-words', max: 3 } }; }, 'brand-must'],
    'must without id': [(raw) => { raw.musts[0] = { rule: 'No id.' }; }, 'brand-must'],
    'must defined twice': [(raw) => { raw.musts.push({ id: 'fonts', rule: 'Again.' }); }, 'brand-must'],
    'unknown check type': [(raw) => { raw.musts[0].check = { type: 'telepathy' }; }, 'brand-must'],
    'fonts check naming a colour token': [(raw) => { raw.musts[1].check.allow = ['{color.ink}']; }, 'brand-must'],
    'contrast check without a minimum': [(raw) => { delete raw.musts[2].check.min; }, 'brand-must'],
    'contrast pair naming no token': [(raw) => { raw.musts[2].check.pairs = [['{color.ghost}', '{color.paper}']]; }, 'brand-must'],
    'logo check naming an unknown logo': [(raw) => { raw.musts[3].check.logo = 'wordmark'; }, 'brand-must'],
    'forbidden colour that is no colour': [(raw) => { raw.musts[4].check.colors = ['reddish']; }, 'brand-must'],
    'max-words without a number': [(raw) => { raw.musts[5].check.max = 'few'; }, 'brand-must'],
    'a pair below the brand\'s own contrast minimum': [(raw) => { raw.musts[2].check.pairs = [['{color.river}', '{color.ink}']]; }, 'brand-contrast'],
    'knob without values': [(raw) => { raw.knobs.density = { default: 'airy' }; }, 'brand-knob'],
    'knob without any default': [(raw) => { delete raw.defaults.density; }, 'brand-knob'],
    'knob default outside its values': [(raw) => { raw.knobs.motion.default = 'wild'; }, 'brand-knob'],
    'knob value naming no token': [(raw) => { raw.knobs.accent.values = ['{color.ghost}', '{color.river}']; }, 'brand-knob'],
    'default disagreeing with its knob': [(raw) => { raw.defaults.motion = 'none'; }, 'brand-default'],
    'default outside its knob': [(raw) => { raw.defaults.motion = 'wild'; }, 'brand-default'],
    'default of the wrong type': [(raw) => { raw.defaults.layouts = { cover: true }; }, 'brand-default'],
    'freedom of the wrong shape': [(raw) => { raw.freedom = { may: 'anything' }; }, 'brand-freedom'],
    'variety rotating a non-knob': [(raw) => { raw.variety.rotate = ['mood']; }, 'brand-variety'],
    'mood setting a value outside the knob': [(raw) => { raw.variety.moods.calm = { density: 'crowded' }; }, 'brand-variety'],
    'mood setting something that is not a knob': [(raw) => { raw.variety.moods.calm = { palette: 'neon' }; }, 'brand-variety'],
    'engine without theme or template': [(raw) => { raw.engines.slidev = {}; }, 'brand-engine'],
    'engine path leaving the folder': [(raw) => { raw.engines.slidev = { theme: '../theme/' }; }, 'brand-engine'],
    'engine path that is missing': [(raw) => { raw.engines.slidev = { theme: 'missing/' }; }, 'brand-engine'],
    'invalid token': [(raw) => { raw.tokens.color.ink.$value = 'blackish'; }, 'brand-token'],
    'unresolved alias': [(raw) => { raw.tokens.color.accent.$value = '{color.ghost}'; }, 'brand-token-alias'],
  };
  for (const [name, [change, rule]] of Object.entries(cases)) {
    await t.test(name, () => {
      const result = broken(change);
      assert.equal(result.ok, false);
      assert.ok(rules(result.findings).includes(rule), `${rule} expected, got ${JSON.stringify(result.findings)}`);
    });
  }
});

test('/2: unknown fields and unknown engines warn; legacy maps that drift from the tokens warn', () => {
  const raw = { ...fullBrand(), palette: {}, colors: { ink: '#000000', extra: '#abcdef' }, fonts: { body: 'Inter,  system-ui, sans-serif' } };
  raw.engines.keynote = { theme: 'theme/' };
  const { ok, brand, findings } = validateBrand(raw, { exists: () => true });
  assert.equal(ok, true);
  assert.deepEqual(rules(findings, 'warn').sort(), ['brand-engine', 'brand-field-unknown', 'brand-legacy-drift']);
  assert.match(findings.find(({ rule }) => rule === 'brand-legacy-drift').message, /colors\.ink/);
  assert.equal(brand.colors.extra, '#abcdef', 'a legacy colour without a token is kept');
});

test('tokens: types are checked, a group type is inherited, and colours normalise to the structured form', () => {
  const { tokens, findings } = resolveTokens(TOKENS);
  assert.deepEqual(findings, []);
  assert.deepEqual(tokens.get('color.ink').value, { colorSpace: 'srgb', components: [0.0627, 0.0784, 0.0941], hex: '#101418' });
  assert.equal(tokens.get('color.accent').alias, 'color.river');
  assert.deepEqual(tokens.get('color.accent').value, tokens.get('color.river').value);
  assert.equal(tokens.get('type.title').value.fontWeight, 600);
  assert.deepEqual(tokens.get('type.title').value.fontFamily, ['Inter', 'system-ui', 'sans-serif']);
  assert.equal(tokens.get('shadow.card').value.color.alpha, 0.251);
});

test('tokens: every invalid value is reported and left out', () => {
  const tree = {
    untyped: { $value: 3 },
    color: { $type: 'color', bad: { $value: '#12' }, space: { $value: { colorSpace: 'cmyk', components: [0, 0, 0] } }, range: { $value: { colorSpace: 'srgb', components: [2, 0, 0] } }, ok: { $value: '#abc' } },
    size: { $type: 'dimension', text: { $value: '16px' }, unit: { $value: { value: 1, unit: 'em' } } },
    weight: { $type: 'fontWeight', heavy: { $value: 1200 }, name: { $value: 'chunky' } },
    curve: { $type: 'cubicBezier', out: { $value: [1.2, 0, 0, 1] } },
    type: { $type: 'typography', partial: { $value: { fontFamily: 'Inter' } }, mixed: { $value: { fontFamily: '{color.ok}', fontSize: px(1), fontWeight: 400, letterSpacing: px(0), lineHeight: 1 } } },
    odd: { $type: 'sparkle', token: { $value: 1 } },
    'bad.name': { $type: 'number', $value: 1 },
    nested: { $type: 'number', $value: 1, child: { $value: 2 } },
    ref: { $type: 'color', $ref: '#/color/ok', $value: '#000000' },
    group: { $extends: '{color}' },
    wrong: { $type: 'dimension', $value: '{color.ok}' },
  };
  const { tokens, findings } = resolveTokens(tree);
  assert.deepEqual([...tokens.keys()], ['color.ok', 'ref']);
  assert.deepEqual(colorToHex(tokens.get('color.ok').value), '#aabbcc');
  const failed = new Set(findings.filter(({ severity }) => severity === 'error').map(({ path }) => path));
  for (const path of ['untyped', 'color.bad', 'color.space', 'color.range', 'size.text', 'size.unit', 'weight.heavy', 'weight.name', 'curve.out',
    'type.partial', 'type.mixed', 'odd', 'bad.name', 'nested', 'ref', 'group.$extends', 'wrong']) assert.ok(failed.has(path), `${path} is reported`);
  assert.deepEqual(validateTokens('nope').map(({ rule }) => rule), ['brand-token']);
  assert.deepEqual(validateTokens(tree), findings);
});

test('tokens: unresolved and circular aliases are errors; a chain of aliases resolves', () => {
  const { tokens, findings } = resolveTokens({
    color: {
      $type: 'color',
      base: { $value: '#336699' }, one: { $value: '{color.base}' }, two: { $value: '{color.one}' },
      a: { $value: '{color.b}' }, b: { $value: '{color.c}' }, c: { $value: '{color.a}' },
      self: { $value: '{color.self}' }, lost: { $value: '{color.nowhere}' }, viaCycle: { $value: '{color.a}' },
    },
    border: { $type: 'border', loop: { $value: { color: '{color.a}', width: px(1), style: 'solid' } } },
  });
  assert.deepEqual([...tokens.keys()], ['color.base', 'color.one', 'color.two']);
  assert.equal(colorToHex(tokens.get('color.two').value), '#336699');
  const cycles = findings.filter(({ message }) => message.startsWith('Circular alias'));
  assert.equal(cycles.length, 2);
  assert.match(cycles[0].message, /color\.a -> color\.b -> color\.c -> color\.a/);
  assert.match(cycles[1].message, /color\.self -> color\.self/);
  assert.ok(findings.every(({ rule, severity }) => rule === 'brand-token-alias' && severity === 'error'), JSON.stringify(findings));
  assert.ok(findings.some(({ path, message }) => path === 'color.lost' && /does not name a token/.test(message)));
});

test('tokensToCss: one custom property per token, composites flattened, any engine can read it', () => {
  const css = tokensToCss(resolveTokens(TOKENS).tokens);
  assert.equal(css, `:root {
  --brand-color-ink: #101418;
  --brand-color-paper: #ffffff;
  --brand-color-river: #0b6e99;
  --brand-color-ember: #c2410c;
  --brand-color-accent: #0b6e99;
  --brand-font-body: Inter, system-ui, sans-serif;
  --brand-font-mono: "JetBrains Mono";
  --brand-space-gutter: 24px;
  --brand-motion-fast: 150ms;
  --brand-motion-ease: cubic-bezier(0.2, 0, 0, 1);
  --brand-type-title-font-family: Inter, system-ui, sans-serif;
  --brand-type-title-font-size: 44px;
  --brand-type-title-font-weight: 600;
  --brand-type-title-letter-spacing: 0px;
  --brand-type-title-line-height: 1.1;
  --brand-shadow-card: 0px 2px 8px 0px #00000040;
}
`);
  const themed = tokensToCss(resolveTokens({ color: { $type: 'color', nightGround: { $value: '#000528' }, wide: { $value: { colorSpace: 'display-p3', components: [1, 0, 0.5], alpha: 0.5 } } } }).tokens, { prefix: 'acme', selector: '.deck' });
  assert.equal(themed, '.deck {\n  --acme-color-night-ground: #000528;\n  --acme-color-wide: color(display-p3 1 0 0.5 / 0.5);\n}\n');
  assert.equal(tokensToCss(new Map()), ':root {\n}\n');
});

test('colours: hex and structured forms meet in one canonical value', () => {
  assert.deepEqual(hexToColor('#FFF'), { colorSpace: 'srgb', components: [1, 1, 1], hex: '#ffffff' });
  assert.equal(hexToColor('#12345'), null);
  assert.deepEqual(normalizeColor('#3A8BFF'), normalizeColor({ colorSpace: 'srgb', components: [0.2275, 0.5451, 1], hex: '#3A8BFF' }));
  assert.equal(normalizeColor({ colorSpace: 'srgb', components: [0, 0] }), null);
  assert.equal(colorToCss(normalizeColor({ colorSpace: 'oklch', components: [0.7, 0.15, 250] })), 'oklch(0.7 0.15 250)');
  assert.equal(colorToCss(normalizeColor('#00000080')), '#00000080');
  // A hex fallback that is not the colour its components give is pointed out, not silently trusted.
  const drift = resolveTokens({ c: { $type: 'color', $value: { colorSpace: 'srgb', components: [1, 0, 0], hex: '#00ff00' } } });
  assert.deepEqual(drift.findings.map(({ rule, severity }) => [rule, severity]), [['brand-token', 'warn']]);
});

test('contrast: the WCAG ratio, in either order', () => {
  assert.equal(wcagContrast([0, 0, 0], [1, 1, 1]), 21);
  assert.equal(wcagContrast([1, 1, 1], [0, 0, 0]), 21);
  assert.equal(wcagContrast([0.5, 0.5, 0.5], [0.5, 0.5, 0.5]), 1);
  // #767676 on white is the well-known "just AA" grey.
  const grey = hexToColor('#767676').components;
  assert.ok(Math.abs(wcagContrast(grey, [1, 1, 1]) - 4.54) < 0.01);
});

test('brandSummary: a compact card under the word budget, for /1, /2 and an oversized brand', () => {
  const full = validateBrand(fullBrand(), { exists: () => true }).brand;
  const card = brandSummary(full);
  assert.ok(countWords(card) <= SUMMARY_WORD_LIMIT, `${countWords(card)} words`);
  for (const expected of ['Brand: Example org (cairn.branding/2)', 'no-back-references', 'ink #101418', '- accent: color.river | color.ember', '- density: balanced | airy | dense', 'You may invent:', 'mood calm: density=airy, motion=none', 'slidev theme/']) {
    assert.ok(card.includes(expected), `summary has "${expected}"\n${card}`);
  }
  const legacy = brandSummary(validateBrand({ name: 'Acme', colors: { primary: '#112233' }, fonts: { primary: '"Acme Sans", Arial' }, voice: 'Short.' }).brand);
  assert.match(legacy, /Brand: Acme \(cairn\.branding\/1\)/);
  assert.match(legacy, /primary Acme Sans/);

  const huge = fullBrand();
  huge.musts = Array.from({ length: 40 }, (_, index) => ({ id: `rule-${index}`, rule: `${'Every slide keeps to this long rule about layout and tone. '.repeat(5)}${index}` }));
  for (let index = 0; index < 60; index += 1) huge.tokens.color[`shade${index}`] = { $value: '#123456' };
  const big = validateBrand(huge, { exists: () => true });
  assert.equal(big.ok, true);
  const capped = brandSummary(big.brand);
  assert.ok(countWords(capped) <= SUMMARY_WORD_LIMIT, `${countWords(capped)} words`);
  assert.match(capped, /more: read "musts" in brand\.json|left out to stay short/);
  assert.ok(countWords(brandSummary(big.brand, { limit: 80 })) <= 80);
  assert.equal(brandSummary(null), '');
});

test('readBrand: a tokens file beside brand.json is loaded; a bad path or file is an error', (t) => {
  const dir = scratch(t);
  mkdirSync(join(dir, 'theme'));
  const raw = { ...fullBrand(), tokens: 'example.tokens.json', engines: { slidev: { theme: 'theme/' } } };
  writeFileSync(join(dir, 'brand.json'), JSON.stringify(raw));
  writeFileSync(join(dir, 'example.tokens.json'), JSON.stringify(TOKENS));
  const read = readBrand(dir);
  assert.deepEqual(read.findings.map(({ rule }) => rule), ['brand-sources']);
  assert.equal(read.ok, true);
  assert.equal(read.brand.tokensFile, 'example.tokens.json');
  assert.equal(read.brand.tokens.size, resolveTokens(TOKENS).tokens.size);

  writeFileSync(join(dir, 'example.tokens.json'), JSON.stringify({ color: { $type: 'color', ink: { $value: 'ink' } } }));
  const bad = readBrand(dir);
  assert.equal(bad.ok, false);
  assert.ok(bad.findings.some(({ rule, file }) => rule === 'brand-token' && file === 'example.tokens.json'));

  for (const tokens of ['../outside.tokens.json', 'absent.tokens.json', 'tokens.txt']) {
    writeFileSync(join(dir, 'brand.json'), JSON.stringify({ ...raw, tokens }));
    assert.ok(rules(readBrand(dir).findings).includes('brand-tokens-file'), tokens);
  }
  writeFileSync(join(dir, 'brand.json'), JSON.stringify({ ...raw, engines: { slidev: { theme: 'nope/' } } }));
  assert.ok(rules(readBrand(dir).findings).includes('brand-engine'));
});

// A packs root with one pack that contributes the branding in `brand` (and optional extra files).
function packsRoot(t, brand, files = {}) {
  const root = scratch(t);
  const pack = join(root, 'river-brand');
  mkdirSync(join(pack, 'branding', 'theme'), { recursive: true });
  writeFileSync(join(pack, 'pack.json'), JSON.stringify({
    schema: 'cairn.pack/2', name: 'river-brand', version: '0.1.0', cairn: '>=0.1 <2', title: 'River brand', description: 'A brand.', contributes: { branding: 'branding/' },
  }));
  writeFileSync(join(pack, 'README.md'), '# River brand\n');
  writeFileSync(join(pack, 'branding', 'brand.json'), typeof brand === 'string' ? brand : JSON.stringify(brand));
  writeFileSync(join(pack, 'branding', 'sources.md'), '# Sources\n');
  for (const [name, content] of Object.entries(files)) writeFileSync(join(pack, 'branding', name), content);
  return { root, pack };
}

test('cairn lint: an invalid /2 brand is an error, a valid /1 or /2 brand is silent', (t) => {
  const brandFindings = (brand) => lintDefinitions({ root: packsRoot(t, brand).root, orgPacks: [] }).filter(({ rule }) => rule.startsWith('brand-'));
  assert.deepEqual(brandFindings({ name: 'River', colors: { primary: '#0B6E99' } }), []);
  assert.deepEqual(brandFindings({ ...fullBrand(), engines: { slidev: { theme: 'theme/' } } }), []);
  const broken = fullBrand();
  broken.engines = { slidev: { theme: 'theme/' } };
  broken.musts[0] = { id: 'no-text' };
  const found = brandFindings(broken);
  assert.deepEqual(found.map(({ rule, severity, file }) => [rule, severity, file]), [['brand-must', 'error', 'river-brand/branding/brand.json']]);
  assert.deepEqual(brandFindings('{ nope').map(({ rule, severity }) => [rule, severity]), [['brand-json', 'error']]);
});

test('pack contract: cairn pack validate fails on an invalid /2 brand and passes a valid /1 or /2', (t) => {
  const v1 = validatePack(packsRoot(t, { name: 'River', colors: { primary: '#0B6E99' } }).pack);
  assert.equal(v1.ok, true, JSON.stringify(v1.findings));
  assert.deepEqual(v1.findings.filter(({ rule }) => rule.startsWith('brand-')), []);
  const v2 = validatePack(packsRoot(t, { ...fullBrand(), engines: { slidev: { theme: 'theme/' } } }).pack);
  assert.equal(v2.ok, true, JSON.stringify(v2.findings));
  const broken = fullBrand();
  broken.engines = { slidev: { theme: 'gone/' } };
  broken.knobs.motion.default = 'wild';
  const report = validatePack(packsRoot(t, broken).pack);
  assert.equal(report.ok, false);
  assert.deepEqual(report.findings.filter(({ severity }) => severity === 'error').map(({ rule, file }) => [rule, file]).sort(),
    [['brand-engine', 'branding/brand.json'], ['brand-knob', 'branding/brand.json']]);
});

test('cairn-deck: the reference /2 brand carries the Waymark identity, its tokens match its palette and it is valid', () => {
  // Identity v2 ("Waymark", December 2026) replaced the night-trail palette and system fonts on purpose:
  // slate and survey paper, lichen and blaze, Geologica and IBM Plex Mono shipped under the OFL, named motion.
  const found = packBrand('cairn-deck');
  assert.ok(found);
  assert.equal(found.ok, true, JSON.stringify(found.findings));
  assert.deepEqual(found.findings, []);
  const { brand, raw } = found;
  assert.equal(brand.schema, 'cairn.branding/2');
  assert.equal(brand.tokensFile, 'cairn.tokens.json');
  // the hub's identity values, and every colour equal to its token
  assert.equal(raw.colors.slate, '#151B1E');
  assert.equal(raw.colors.paper, '#E6EAE6');
  assert.equal(raw.colors.lichen, '#C9D66B');
  assert.equal(raw.colors.blaze, '#FF8A4C');
  for (const [name, hex] of Object.entries(raw.colors)) assert.equal(colorToHex(brand.tokens.get(`color.${name}`).value), hex.toLowerCase(), name);
  assert.deepEqual(brand.colors, raw.colors);
  assert.deepEqual(brand.fonts, raw.fonts);
  assert.match(raw.fonts.primary, /^Geologica, /);
  assert.match(raw.fonts.mono, /^"IBM Plex Mono", /);
  // named motion from the identity, as tokens
  assert.equal(brand.tokens.get('duration.settle').type, 'duration');
  assert.deepEqual(brand.tokens.get('easing.settle').value, [0.3, 1.25, 0.5, 1]);
  assert.match(raw.identity.motion, /settle/);
  // the logos are files of the pack, and the fonts ship with their licences
  for (const file of ['mark.svg', 'mark-duotone.svg', 'wordmark.svg', 'app-icon.svg']) assert.ok(existsSync(join(ROOT, 'packs/cairn-deck/branding/logos', file)), file);
  for (const logo of Object.values(raw.logos)) assert.ok(existsSync(join(ROOT, 'packs/cairn-deck/branding', logo.split(':')[0])), logo);
  for (const file of ['OFL-Geologica.txt', 'OFL-IBM-Plex-Mono.txt', 'geologica-latin-full-normal.woff2', 'ibm-plex-mono-latin-400-normal.woff2']) {
    assert.ok(existsSync(join(ROOT, 'packs/cairn-deck/branding/theme/fonts', file)), file);
  }
  // the theme's stylesheet opens with the tokens as CSS: the theme cannot drift from the brand
  const themeCss = readFileSync(join(ROOT, 'packs/cairn-deck/branding/theme/styles/index.css'), 'utf8');
  for (const [, value] of tokensToCss(brand.tokens).matchAll(/: (.+);/g)) assert.ok(themeCss.includes(`: ${value};`), `theme has ${value}`);
  assert.ok(themeCss.includes(tokensToCss(brand.tokens).trim()), 'the generated --brand-* block is in the theme as printed');
  // the owner's deck rule is a must, in words
  const rule = brand.musts.find(({ id }) => id === 'no-back-references');
  assert.match(rule.rule, /refer back/);
  assert.match(rule.rule, /Acronyms and abbreviations the audience already shares are fine/);
  assert.ok(brand.musts.every(({ source }) => typeof source === 'string'), 'every must names where it comes from');
  const contrast = brand.musts.find(({ id }) => id === 'readable-contrast').check.pairs;
  assert.ok(contrast.every(({ ratio }) => ratio >= 4.5));
  assert.ok(contrast.some(({ background }) => background === '{color.paper}'), 'checked on survey paper too');
  assert.deepEqual(brand.musts.find(({ id }) => id === 'mark-on-cover').check, { type: 'logo', layouts: ['cover', 'closing'], logo: 'mark' });
  assert.deepEqual(brand.engines, { slidev: { theme: 'theme/', requires: 'slidev' } });
  for (const layout of brand.defaults.layouts) assert.ok(existsSync(join(ROOT, 'packs/cairn-deck/branding/theme/layouts', `${layout}.vue`)), layout);
  // nothing the repository does not state: no knobs, freedom or variety are invented
  assert.deepEqual(brand.knobs, {});
  assert.deepEqual(brand.variety.moods, {});
  assert.ok(countWords(brandSummary(brand)) <= SUMMARY_WORD_LIMIT);
});

test('cairn-deck: every brand colour with a hub counterpart equals its hub token, and the font families match', () => {
  // The hub's hub/ui/styles/tokens.css is the source of the Waymark identity. The deck pack's copy must not drift.
  const css = readFileSync(join(ROOT, 'hub/ui/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const declared = new Map(); // the first declaration of a name wins: the dark :root block comes first
  for (const [, name, value] of css.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) if (!declared.has(name)) declared.set(name, value.trim());
  const hub = (name, seen = []) => {
    assert.ok(declared.has(name), `hub/ui/styles/tokens.css no longer declares ${name}: update this mapping (and the deck pack) if it was renamed on purpose`);
    assert.ok(!seen.includes(name), `${name} refers to itself`);
    const alias = /^var\((--[\w-]+)\)$/.exec(declared.get(name));
    return alias ? hub(alias[1], [...seen, name]) : declared.get(name);
  };
  // deck token -> hub token (dark ground; the deck's "Deep" colours are the hub's paper-theme values)
  const COLORS = {
    slate: '--p-slate-950', slateSurface: '--p-slate-900', slateRaised: '--p-slate-800', slateSunk: '--surface-sunk',
    quartz: '--p-quartz', quartzSoft: '--p-slate-300', quartzMuted: '--p-slate-400',
    paper: '--p-paper-150', paperSurface: '--p-paper-50', ink: '--p-ink',
    lichen: '--p-lichen-500', lichenInk: '--p-lichen-400', lichenOnInk: '--text-on-accent', moss: '--p-lichen-600',
    blaze: '--p-blaze-400', blazeDeep: '--p-blaze-700', jade: '--p-jade-400', jadeDeep: '--p-jade-700',
    amber: '--p-amber-400', amberDeep: '--p-amber-700', rose: '--p-rose-400', roseDeep: '--p-rose-700',
    tarn: '--p-tarn-500', heather: '--p-heather-500', ochre: '--p-ochre-500', stone: '--stone', stonePast: '--stone-past',
  };
  // No hub token holds these values under a name of their own (the hub sets them only inside its light theme block).
  const NO_COUNTERPART = ['paperSunk', 'inkSoft', 'inkMuted'];
  const { brand } = packBrand('cairn-deck');
  const deckColors = [...brand.tokens.keys()].filter((key) => key.startsWith('color.')).map((key) => key.slice('color.'.length));
  assert.deepEqual(deckColors.filter((name) => !(name in COLORS) && !NO_COUNTERPART.includes(name)), [], 'a deck colour is neither mapped to a hub token nor listed as without counterpart');
  for (const [name, token] of Object.entries(COLORS)) {
    assert.equal(colorToHex(brand.tokens.get(`color.${name}`).value), hub(token).toLowerCase(), `deck ${name} differs from hub ${token}`);
  }
  const families = (list) => list.split(',').map((item) => item.trim().replace(/^["']|["']$/g, ''));
  for (const [font, token] of [['primary', '--p-font-sans'], ['display', '--p-font-display'], ['mono', '--p-font-mono']]) {
    assert.deepEqual(brand.tokens.get(`font.${font}`).value, families(hub(token)), `deck font ${font} differs from hub ${token}`);
  }
});

test('listBrands: every installed pack with branding, each read through the model', () => {
  const brands = listBrands();
  const deck = brands.find(({ pack }) => pack === 'cairn-deck');
  assert.equal(deck.brand.name, 'Cairn');
  assert.ok(brands.every(({ ok }) => ok), 'no shipped brand has an error');
  assert.equal(packBrand('no-such-pack'), null);
});

test('cairn brand list|show|check|tokens --css', (t) => {
  const list = cli('brand', 'list', '--json');
  assert.equal(list.status, 0, list.stderr);
  const deck = JSON.parse(list.stdout).brands.find(({ pack }) => pack === 'cairn-deck');
  assert.deepEqual({ name: deck.name, schema: deck.schema, ok: deck.ok, engines: deck.engines }, { name: 'Cairn', schema: 'cairn.branding/2', ok: true, engines: ['slidev'] });
  assert.match(cli('brand', 'list').stdout, /cairn-deck/);

  const show = cli('brand', 'show', 'cairn-deck');
  assert.equal(show.status, 0, show.stderr);
  assert.match(show.stdout, /^Brand: Cairn \(cairn\.branding\/2\)/);
  assert.ok(countWords(show.stdout) <= SUMMARY_WORD_LIMIT);
  const shown = JSON.parse(cli('brand', 'show', 'cairn-deck', '--json').stdout);
  assert.equal(shown.summary, show.stdout);
  assert.equal(shown.brand.tokens['color.lichen'].type, 'color');

  const css = cli('brand', 'tokens', 'cairn-deck', '--css');
  assert.equal(css.status, 0, css.stderr);
  assert.match(css.stdout, /^:root \{\n {2}--brand-color-slate: #151b1e;/);
  assert.match(cli('brand', 'tokens', 'cairn-deck', '--css', '--prefix', 'cairn').stdout, /--cairn-color-lichen: #c9d66b;/);
  assert.equal(cli('brand', 'tokens', 'cairn-deck').status, 1);

  assert.equal(cli('brand', 'check', 'cairn-deck').status, 0);
  // a folder works as well as a pack, and an invalid brand exits 1 with its findings
  const { pack } = packsRoot(t, { ...fullBrand(), engines: { slidev: { theme: 'theme/' } } });
  const good = cli('brand', 'check', join(pack, 'branding'));
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /Valid: Example org \(cairn\.branding\/2\)/);
  const broken = fullBrand();
  broken.tokens.color.accent.$value = '{color.accent}';
  const bad = cli('brand', 'check', join(packsRoot(t, broken).pack, 'branding'), '--json');
  assert.equal(bad.status, 1);
  const report = JSON.parse(bad.stdout);
  assert.equal(report.ok, false);
  assert.ok(report.findings.some(({ rule, message }) => rule === 'brand-token-alias' && /Circular alias/.test(message)));
  // a /1 brand has no tokens to print
  const legacy = cli('brand', 'tokens', join(packsRoot(t, { name: 'River' }).pack, 'branding'), '--css');
  assert.equal(legacy.status, 1);
  assert.match(legacy.stderr, /no design tokens/);

  assert.equal(cli('brand').status, 1);
  assert.equal(cli('brand', 'show', 'no-such-pack').status, 1);
  assert.equal(cli('brand', 'list', '--nope').status, 1);
  assert.match(cli('help').stdout, /cairn brand <list\|show <pack>\|check <pack\|folder>\|tokens <pack\|folder> --css>/);
});

test('identity: read in /1 and /2, shown first in the summary, and shape-checked', async () => {
  const { validateBrand, brandSummary } = await import('../core/branding/index.mjs');
  const identity = { idea: 'A trail walked at night.', signatures: ['one stone per idea'], motion: 'Reveal in speaking order only.', avoid: ['two accents on one slide'] };
  for (const schema of [undefined, 'cairn.branding/2']) {
    const { brand, findings } = validateBrand({ ...(schema ? { schema } : {}), name: 'Trail', identity });
    assert.deepEqual(findings.filter(({ severity }) => severity !== 'info'), []);
    assert.deepEqual(brand.identity, identity);
    const card = brandSummary(brand);
    assert.match(card, /Idea: A trail walked at night\./);
    assert.match(card, /one stone per idea/);
  }
  const bad = validateBrand({ schema: 'cairn.branding/2', name: 'Trail', identity: { signatures: 'not a list' } });
  assert.ok(bad.findings.some(({ rule, severity }) => rule === 'brand-shape' && severity === 'error'));
});
