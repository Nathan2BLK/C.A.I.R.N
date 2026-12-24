// Settings › Appearance beyond theme, accent and density (motion, text size, corners, side bar) and the
// interactions that read them: the look shape shared by the hub and the server, the number ticker's parsing,
// and the CSS that keeps every effect behind the motion choice.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DEFAULT_LOOK, LOOK_OPTIONS, normalizeLook, lookProblems, lookToSave, lookAttributes, effectiveMotion } from '../hub/ui/lib/look.mjs';
import { tickerParts, tickerText, easeOut } from '../hub/ui/lib/ticker.mjs';
import { validateSettings, DEFAULT_SETTINGS } from '../core/hub/settings.mjs';

const ui = (path) => readFileSync(new URL(`../hub/ui/${path}`, import.meta.url), 'utf8');

test('look: anything becomes a complete look; unknown values fall back to the defaults', () => {
  assert.deepEqual(normalizeLook(null), DEFAULT_LOOK);
  assert.deepEqual(normalizeLook({ motion: 'calm', text: 'huge', corners: 'round', extra: 1 }), { motion: 'calm', text: 'default', corners: 'round', rail: 'labels', previews: 'hover' });
  for (const [key, values] of Object.entries(LOOK_OPTIONS)) assert.ok(values.includes(DEFAULT_LOOK[key]), `${key} default is one of its values`);
});

test('look: the system asking for less motion always wins', () => {
  assert.equal(effectiveMotion({ motion: 'full' }, true), 'still');
  assert.equal(effectiveMotion({ motion: 'calm' }, false), 'calm');
  assert.deepEqual(lookAttributes({ text: 'large', rail: 'icons' }, false), { motion: 'full', text: 'large', corners: 'stone', rail: 'icons' });
});

test('look: an untouched look saves as null, so older settings files stay as they were', () => {
  assert.equal(lookToSave(DEFAULT_LOOK), null);
  assert.equal(lookToSave(undefined), null);
  assert.deepEqual(lookToSave({ corners: 'sharp' }), { ...DEFAULT_LOOK, corners: 'sharp' });
});

test('look: the server keeps a valid look and refuses an unknown key or value with the reason', () => {
  const base = { ...DEFAULT_SETTINGS };
  assert.equal(validateSettings(base).look, null, 'a file without a look reads as null');
  assert.deepEqual(validateSettings({ ...base, look: { motion: 'still', rail: 'icons' } }).look, { motion: 'still', rail: 'icons' });
  assert.deepEqual(lookProblems({ motion: 'wild' }), ['look.motion must be one of full, calm, still']);
  assert.throws(() => validateSettings({ ...base, look: { motion: 'wild' } }), /look\.motion must be one of/);
  assert.throws(() => validateSettings({ ...base, look: { glow: true } }), /unknown key: glow/);
  assert.throws(() => validateSettings({ ...base, look: [] }), /look must be null or an object/);
});

test('ticker: a shown number keeps its shape while it counts; other values are left alone', () => {
  const p = tickerParts('1,240.5 AIU');
  assert.deepEqual({ value: p.value, decimals: p.decimals, commas: p.commas, suffix: p.suffix }, { value: 1240.5, decimals: 1, commas: true, suffix: ' AIU' });
  assert.equal(tickerText(p, 620.25), '620.3 AIU');
  assert.equal(tickerText(p, 1240.5), '1,240.5 AIU');
  const signed = tickerParts('\u221212.5 %');
  assert.equal(signed.value, -12.5);
  assert.equal(tickerText(signed, -3), '\u22123.0 %');
  assert.equal(tickerText(tickerParts('+48'), 12), '+12');
  assert.equal(tickerParts(7).value, 7);
  for (const text of ['3 of 7', '2026-12-22', '–', '', null, '12–20']) assert.equal(tickerParts(text), null, String(text));
  assert.equal(easeOut(0), 0);
  assert.equal(easeOut(1), 1);
  assert.ok(easeOut(0.5) > 0.5, 'fast first, settles at the end');
});

test('look: the CSS reads the look from <html> and every pointer effect stays behind motion Full', () => {
  const tokens = ui('styles/tokens.css');
  for (const rule of ['[data-motion="still"]', ':root[data-text="small"]', ':root[data-text="large"]', '[data-corners="sharp"]', '[data-corners="round"]', '[data-rail="icons"] .rail-label']) {
    assert.ok(tokens.includes(rule), `tokens.css has ${rule}`);
  }
  assert.match(tokens, /\[data-motion="still"\] \{[^}]*--p-dur-1: 0ms/);
  const lively = ui('lib/lively.mjs');
  assert.match(lively, /dataset\.motion \|\| 'full'\) !== 'full'/, 'calm and still turn the pointer effects off');
  assert.match(lively, /attributeFilter: \['data-motion'\]/, 'a change in Settings applies at once');
  const css = ui('styles/lively.css').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const s of css.match(/^[^@{}\n][^{}]*(?=\{)/gm).map((x) => x.trim()).filter((x) => x && !/^(from|to)$/.test(x))) {
    assert.match(s, /^\.lively\b/, `${s} hangs on .lively`);
  }
  const settings = ui('lib/settings.mjs');
  assert.match(settings, /root\.dataset\.motion = look\.motion/);
  assert.match(settings, /prefers-reduced-motion: reduce/);
});

test('controls: hold to confirm needs the whole hold, by pointer or keyboard, and says so to screen readers', () => {
  const controls = ui('components/controls.mjs');
  assert.match(controls, /export const HOLD_MS = 900/);
  assert.match(controls, /onPointerUp=\$\{cancel\} onPointerLeave=\$\{cancel\}/);
  assert.match(controls, /e\.key === 'Enter' \|\| e\.key === ' '/);
  assert.match(controls, /aria-describedby=\$\{hintId\}/);
  assert.match(ui('screens/settings.mjs'), /<\$\{HoldButton\} label="Hold to reset"/);
  assert.match(ui('styles/components.css'), /\.hold-btn\.is-holding \.hold-fill \{ transform: scaleX\(1\); transition: transform 900ms linear; \}/);
});

test('all sessions: a long session name is cut, it does not push the times and New session off the screen', () => {
  const css = readFileSync(new URL('../hub/ui/styles/screens/workspace-projects.css', import.meta.url), 'utf8');
  for (const name of ['wo-group', 'wo-rows']) assert.match(css, new RegExp(`\\.${name} \\{[^}]*grid-template-columns: minmax\\(0, 1fr\\)`), name);
});
