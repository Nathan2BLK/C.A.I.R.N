// Colours for branding tokens (docs/SPEC.md, "Branding"). Pure functions, no I/O.
//
// Two authoring forms are read:
//   - the structured value of the Design Tokens Color Module 2025.10:
//     { "colorSpace": "srgb", "components": [r, g, b], "alpha"?: 0..1, "hex"?: "#rrggbb" }
//   - a CSS hex string ("#rgb", "#rrggbb", "#rrggbbaa"), the form of earlier drafts and of most
//     brand guides.
// The structured value is canonical: it is the only form the stable specification defines, so a
// tokens file written that way opens in any conforming tool, and it carries alpha and wide-gamut
// spaces that a hex string cannot. A hex string is normalised to it on read (sRGB, with `hex` kept
// as the fallback), so everything after the reader handles one shape.
import { wcagContrast } from './contrast.mjs';

export const COLOR_SPACES = Object.freeze([
  'srgb', 'srgb-linear', 'hsl', 'hwb', 'lab', 'lch', 'oklab', 'oklch',
  'display-p3', 'a98-rgb', 'prophoto-rgb', 'rec2020', 'xyz-d65', 'xyz-d50',
]);

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const HEX6 = /^#[0-9a-f]{6}$/i;
const round = (value, digits = 4) => Number(value.toFixed(digits));
const pair = (channel) => Math.round(Math.min(1, Math.max(0, channel)) * 255).toString(16).padStart(2, '0');

export const isHexColor = (value) => typeof value === 'string' && HEX.test(value);

/** "#rgb", "#rrggbb" or "#rrggbbaa" as the canonical structured colour, or null. */
export function hexToColor(text) {
  if (!isHexColor(text)) return null;
  const digits = text.slice(1).toLowerCase();
  const full = digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits;
  const channel = (index) => parseInt(full.slice(index, index + 2), 16) / 255;
  const color = { colorSpace: 'srgb', components: [0, 2, 4].map((index) => round(channel(index))), hex: `#${full.slice(0, 6)}` };
  if (full.length === 8 && full.slice(6) !== 'ff') color.alpha = round(channel(6));
  return color;
}

/** What is wrong with a structured colour value, or null. */
export function colorProblem(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'must be a colour object ({colorSpace, components}) or a hex string';
  if (!COLOR_SPACES.includes(value.colorSpace)) return `colorSpace must be one of ${COLOR_SPACES.join(', ')}`;
  const { components } = value;
  if (!Array.isArray(components) || components.length !== 3 || components.some((item) => item !== 'none' && !Number.isFinite(item))) {
    return 'components must be three numbers (or "none")';
  }
  if (value.colorSpace === 'srgb' && components.some((item) => item !== 'none' && (item < 0 || item > 1))) return 'srgb components must be between 0 and 1';
  if (value.alpha !== undefined && (!Number.isFinite(value.alpha) || value.alpha < 0 || value.alpha > 1)) return 'alpha must be a number between 0 and 1';
  if (value.hex !== undefined && (typeof value.hex !== 'string' || !HEX6.test(value.hex))) return 'hex must be a 6-digit CSS hex colour';
  const extra = Object.keys(value).find((key) => !['colorSpace', 'components', 'alpha', 'hex'].includes(key));
  if (extra) return `unknown colour property "${extra}"`;
  return null;
}

/** A hex string or structured value as the canonical structured colour; null when it is neither. */
export function normalizeColor(value) {
  if (typeof value === 'string') return hexToColor(value);
  if (colorProblem(value)) return null;
  const color = { colorSpace: value.colorSpace, components: [...value.components] };
  if (value.alpha !== undefined && value.alpha !== 1) color.alpha = value.alpha;
  if (value.hex !== undefined) color.hex = value.hex.toLowerCase();
  return color;
}

/**
 * The sRGB channels (0..1) of a canonical colour, or null when it has none: an sRGB colour gives its
 * components, any other space its `hex` fallback. Nothing is converted between colour spaces here;
 * a wide-gamut colour without a fallback is simply not comparable.
 */
export function srgbChannels(color) {
  if (!color) return null;
  if (color.colorSpace === 'srgb') return color.components.map((item) => (item === 'none' ? 0 : item));
  return color.hex ? hexToColor(color.hex).components : null;
}

/** "#rrggbb" for a canonical colour ("#rrggbbaa" when it is translucent), or null without sRGB channels. */
export function colorToHex(color, { alpha = true } = {}) {
  const channels = srgbChannels(color);
  if (!channels) return null;
  const opacity = alpha && color.alpha !== undefined && color.alpha < 1 ? pair(color.alpha) : '';
  return `#${channels.map(pair).join('')}${opacity}`;
}

const num = (value) => (value === 'none' ? 'none' : String(round(value, 5)));
const percent = (value) => (value === 'none' ? 'none' : `${round(value, 3)}%`);

/** A canonical colour as CSS: hex for sRGB, the matching CSS Color 4 function for any other space. */
export function colorToCss(color) {
  if (color.colorSpace === 'srgb') return colorToHex(color);
  const [a, b, c] = color.components;
  const tail = color.alpha !== undefined && color.alpha < 1 ? ` / ${num(color.alpha)}` : '';
  switch (color.colorSpace) {
    case 'hsl': return `hsl(${num(a)} ${percent(b)} ${percent(c)}${tail})`;
    case 'hwb': return `hwb(${num(a)} ${percent(b)} ${percent(c)}${tail})`;
    case 'lab': case 'lch': case 'oklab': case 'oklch': return `${color.colorSpace}(${num(a)} ${num(b)} ${num(c)}${tail})`;
    default: return `color(${color.colorSpace} ${num(a)} ${num(b)} ${num(c)}${tail})`;
  }
}

/** True when a structured colour's `hex` fallback is not the colour its sRGB components give. */
export function hexDisagrees(color) {
  if (color.colorSpace !== 'srgb' || !color.hex) return false;
  return colorToHex({ ...color, alpha: undefined }, { alpha: false }) !== color.hex.toLowerCase();
}

/** WCAG contrast ratio of two canonical colours (alpha ignored), or null when one has no sRGB channels. */
export function contrastOf(first, second) {
  const a = srgbChannels(first);
  const b = srgbChannels(second);
  return a && b ? wcagContrast(a, b) : null;
}
