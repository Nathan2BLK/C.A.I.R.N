// Design tokens of a brand, in the Design Tokens Community Group format (Format Module 2025.10 and
// Color Module 2025.10): nested groups, tokens with `$value` and `$type`, a group's `$type` inherited
// by its tokens, and aliases written "{group.token}". Pure functions: the reader passes the parsed
// JSON, nothing here touches the disk and nothing throws on token content.
//
// Read: every type of the format (color, dimension, fontFamily, fontWeight, duration, cubicBezier,
// number, strokeStyle, border, transition, shadow, gradient, typography), aliases as a whole value
// and inside composite values, the `$root` token of a group.
// Not read, and reported instead of guessed: JSON Pointer references (`$ref`) and group inheritance
// (`$extends`). A brand palette does not need them, and a half-implemented resolver would silently
// give another tool's file a different meaning.
import { colorProblem, colorToCss, hexDisagrees, normalizeColor } from './color.mjs';

export const TOKEN_TYPES = Object.freeze([
  'color', 'dimension', 'fontFamily', 'fontWeight', 'duration', 'cubicBezier', 'number',
  'strokeStyle', 'border', 'transition', 'shadow', 'gradient', 'typography',
]);
export const FONT_WEIGHTS = Object.freeze({
  thin: 100, hairline: 100, 'extra-light': 200, 'ultra-light': 200, light: 300, normal: 400, regular: 400, book: 400,
  medium: 500, 'semi-bold': 600, 'demi-bold': 600, bold: 700, 'extra-bold': 800, 'ultra-bold': 800, black: 900, heavy: 900,
  'extra-black': 950, 'ultra-black': 950,
});
const STROKE_STYLES = ['solid', 'dashed', 'dotted', 'double', 'groove', 'ridge', 'outset', 'inset'];
const LINE_CAPS = ['round', 'butt', 'square'];
const GROUP_PROPERTIES = new Set(['$type', '$description', '$deprecated', '$extensions']);
const TOKEN_PROPERTIES = new Set(['$value', '$type', '$description', '$deprecated', '$extensions']);
const ALIAS = /^\{([^{}]+)\}$/;
const LIMITS = { tokens: 2000, depth: 12 };

export const isAlias = (value) => typeof value === 'string' && ALIAS.test(value);
/** The token path an alias "{a.b}" names ("a.b"), or null. */
export const aliasTarget = (value) => (isAlias(value) ? ALIAS.exec(value)[1] : null);

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const fail = (message) => ({ problem: message });

// Every token and group of the tree, flat. Structural problems are findings; the walk never throws.
function collect(tree, add) {
  const tokens = new Map();
  let overflowed = false;
  if (!isObject(tree)) {
    add('brand-token', 'error', '', 'Tokens must be an object of groups and tokens.');
    return tokens;
  }
  const visit = (node, segments, inherited) => {
    if (segments.length > LIMITS.depth) { add('brand-token', 'error', segments.join('.'), `Groups are nested deeper than ${LIMITS.depth} levels.`); return; }
    let groupType = inherited;
    if (node.$type !== undefined) {
      if (TOKEN_TYPES.includes(node.$type)) groupType = node.$type;
      else add('brand-token', 'error', segments.join('.'), `Unknown $type ${JSON.stringify(node.$type)} on a group.`);
    }
    for (const [name, child] of Object.entries(node)) {
      const path = [...segments, name].join('.');
      if (name.startsWith('$') && name !== '$root') {
        if (name === '$ref' || name === '$extends') add('brand-token', 'error', path, `${name} is not supported; write the tokens out or use a "{group.token}" alias.`);
        else if (!GROUP_PROPERTIES.has(name)) add('brand-token', 'warn', path, `Unknown group property ${name} is ignored.`);
        continue;
      }
      if (/[{}.]/.test(name) || name === '') { add('brand-token', 'error', path, `Token and group names cannot be empty or contain "{", "}" or ".": ${JSON.stringify(name)}.`); continue; }
      if (!isObject(child)) { add('brand-token', 'error', path, 'A token is an object with "$value"; a group is an object of tokens.'); continue; }
      if (!Object.hasOwn(child, '$value')) {
        if (name === '$root') add('brand-token', 'error', path, '$root must be a token (an object with "$value").');
        else visit(child, [...segments, name], groupType);
        continue;
      }
      const nested = Object.keys(child).filter((key) => !key.startsWith('$'));
      if (nested.length > 0) { add('brand-token', 'error', path, `A token cannot contain other tokens or groups (found ${nested.join(', ')}).`); continue; }
      for (const key of Object.keys(child)) {
        if (key === '$ref') add('brand-token', 'error', path, '$ref is not supported; use a "{group.token}" alias as the $value.');
        else if (!TOKEN_PROPERTIES.has(key)) add('brand-token', 'warn', path, `Unknown token property ${key} is ignored.`);
      }
      if (child.$type !== undefined && !TOKEN_TYPES.includes(child.$type)) { add('brand-token', 'error', path, `Unknown $type ${JSON.stringify(child.$type)}.`); continue; }
      if (tokens.size >= LIMITS.tokens) {
        if (!overflowed) add('brand-token', 'error', path, `More than ${LIMITS.tokens} tokens; the rest are not read.`);
        overflowed = true;
        continue;
      }
      tokens.set(path, {
        path, segments: [...segments, name], declared: child.$type ?? groupType ?? null, raw: child.$value,
        ...(typeof child.$description === 'string' ? { description: child.$description } : {}),
      });
    }
  };
  visit(tree, [], null);
  return tokens;
}

const dimension = (raw, units, label) => {
  if (!isObject(raw) || !Number.isFinite(raw.value) || !units.includes(raw.unit)) return fail(`${label} must be {"value": <number>, "unit": ${units.map((unit) => `"${unit}"`).join(' or ')}}`);
  return { value: { value: raw.value, unit: raw.unit } };
};

// One literal value checked against its type. `sub` resolves a part of a composite value, which may
// itself be an alias. Returns { value } (normalised) or { problem }.
const VALIDATORS = {
  color(raw) {
    const value = normalizeColor(raw);
    if (value) return { value, ...(hexDisagrees(value) ? { warning: `hex ${value.hex} is not the colour its components give` } : {}) };
    return fail(typeof raw === 'string' ? 'colour must be "#rgb", "#rrggbb" or "#rrggbbaa", or a {colorSpace, components} object' : colorProblem(raw));
  },
  dimension: (raw) => dimension(raw, ['px', 'rem'], 'dimension'),
  duration: (raw) => dimension(raw, ['ms', 's'], 'duration'),
  fontFamily(raw) {
    const names = Array.isArray(raw) ? raw : [raw];
    if (names.length === 0 || names.some((name) => typeof name !== 'string' || name.trim() === '')) return fail('fontFamily must be a font name or a list of font names');
    return { value: names.map((name) => name.trim()) };
  },
  fontWeight(raw) {
    if (typeof raw === 'string' && Object.hasOwn(FONT_WEIGHTS, raw)) return { value: FONT_WEIGHTS[raw] };
    if (Number.isFinite(raw) && raw >= 1 && raw <= 1000) return { value: raw };
    return fail(`fontWeight must be a number from 1 to 1000 or one of ${Object.keys(FONT_WEIGHTS).join(', ')}`);
  },
  cubicBezier(raw) {
    if (!Array.isArray(raw) || raw.length !== 4 || raw.some((item) => !Number.isFinite(item))) return fail('cubicBezier must be four numbers [x1, y1, x2, y2]');
    if ([raw[0], raw[2]].some((x) => x < 0 || x > 1)) return fail('cubicBezier x values must be between 0 and 1');
    return { value: [...raw] };
  },
  number: (raw) => (Number.isFinite(raw) ? { value: raw } : fail('number must be a JSON number')),
  strokeStyle(raw, sub) {
    if (typeof raw === 'string') return STROKE_STYLES.includes(raw) ? { value: raw } : fail(`strokeStyle must be one of ${STROKE_STYLES.join(', ')}, or {dashArray, lineCap}`);
    if (!isObject(raw) || !Array.isArray(raw.dashArray) || !LINE_CAPS.includes(raw.lineCap)) return fail(`strokeStyle must be one of ${STROKE_STYLES.join(', ')}, or {"dashArray": [...], "lineCap": ${LINE_CAPS.join('|')}}`);
    return composite({ lineCap: raw.lineCap }, { dashArray: raw.dashArray.map((item) => sub('dimension', item, 'dashArray')) });
  },
  border: (raw, sub) => parts(raw, sub, 'border', { color: 'color', width: 'dimension', style: 'strokeStyle' }),
  transition: (raw, sub) => parts(raw, sub, 'transition', { duration: 'duration', delay: 'duration', timingFunction: 'cubicBezier' }),
  typography: (raw, sub) => parts(raw, sub, 'typography', { fontFamily: 'fontFamily', fontSize: 'dimension', fontWeight: 'fontWeight', letterSpacing: 'dimension', lineHeight: 'number' }),
  shadow(raw, sub) {
    const one = (item) => {
      if (isAlias(item)) return sub('shadow', item, 'shadow');
      if (isObject(item) && item.inset !== undefined && typeof item.inset !== 'boolean') return fail('shadow inset must be true or false');
      const result = parts(item, sub, 'shadow', { color: 'color', offsetX: 'dimension', offsetY: 'dimension', blur: 'dimension', spread: 'dimension' });
      return result.problem !== undefined ? result : { value: { ...result.value, ...(item.inset ? { inset: true } : {}) } };
    };
    if (!Array.isArray(raw)) return one(raw);
    if (raw.length === 0) return fail('shadow list cannot be empty');
    return composite({}, { list: raw.map(one) }, (value) => value.list.flat());
  },
  gradient(raw, sub) {
    if (!Array.isArray(raw) || raw.length === 0) return fail('gradient must be a list of {color, position} stops');
    const stops = raw.map((stop) => {
      const result = parts(stop, sub, 'gradient stop', { color: 'color', position: 'number' });
      // The format clamps positions outside 0..1 instead of rejecting them.
      return result.problem !== undefined ? result : { value: { ...result.value, position: Math.min(1, Math.max(0, result.value.position)) } };
    });
    return composite({}, { stops }, (value) => value.stops);
  },
};

// Combines already-resolved parts ({value}|{problem}, or arrays of them) into one result.
function composite(base, resolved, finish = (value) => value) {
  const value = { ...base };
  for (const [key, part] of Object.entries(resolved)) {
    const list = Array.isArray(part) ? part : [part];
    const bad = list.find((item) => item.problem !== undefined);
    if (bad) return bad;
    value[key] = Array.isArray(part) ? list.map((item) => item.value) : part.value;
  }
  return { value: finish(value) };
}

function parts(raw, sub, label, shape) {
  if (!isObject(raw)) return fail(`${label} must be an object with ${Object.keys(shape).join(', ')}`);
  const missing = Object.keys(shape).filter((key) => raw[key] === undefined);
  if (missing.length > 0) return fail(`${label} is missing ${missing.join(', ')}`);
  return composite({}, Object.fromEntries(Object.entries(shape).map(([key, type]) => [key, sub(type, raw[key], key)])));
}

/**
 * Checks a token tree and resolves every alias.
 * @param {unknown} tree the parsed tokens (the `tokens` object of a brand, or a `*.tokens.json` file)
 * @returns {{tokens: Map<string, {path: string, segments: string[], type: string, value: unknown,
 *              alias?: string, description?: string}>,
 *            findings: Array<{rule: 'brand-token'|'brand-token-alias', severity: 'error'|'warn', path: string, message: string}>}}
 * `tokens` holds only the tokens that are valid, in file order, each with its resolved, normalised
 * value (a colour is always the structured form). A token that is invalid, or aliases one that is,
 * is left out and explained in `findings`.
 */
export function resolveTokens(tree) {
  const findings = [];
  const add = (rule, severity, path, message) => findings.push({ rule, severity, path, message });
  const declared = collect(tree, add);
  const resolved = new Map();
  const state = new Map(); // path -> 'open' | 'done'
  const cyclic = new Set();

  const resolve = (path, stack) => {
    if (state.get(path) === 'done') return resolved.get(path) ?? null;
    if (state.get(path) === 'open') {
      const cycle = stack.slice(stack.indexOf(path));
      for (const member of cycle) cyclic.add(member);
      add('brand-token-alias', 'error', path, `Circular alias: ${[...cycle, path].join(' -> ')}.`);
      return null;
    }
    const token = declared.get(path);
    state.set(path, 'open');
    const chain = [...stack, path];
    let failed = false;
    // A part of this token's value: an alias to a token of the wanted type, or a literal of that type.
    const part = (type, raw, label) => {
      const target = aliasTarget(raw);
      if (target === null) return VALIDATORS[type](raw, part);
      if (!declared.has(target)) { add('brand-token-alias', 'error', path, `${label ? `${label}: ` : ''}alias {${target}} does not name a token.`); failed = true; return fail(''); }
      const found = resolve(target, chain);
      if (!found) { failed = true; return fail(''); }
      if (found.type !== type) return fail(`${label ? `${label}: ` : ''}alias {${target}} is a ${found.type} token; a ${type} is needed`);
      return { value: found.value };
    };
    let entry = null;
    const target = aliasTarget(token.raw);
    if (target !== null) {
      if (!declared.has(target)) add('brand-token-alias', 'error', path, `Alias {${target}} does not name a token.`);
      else {
        const found = resolve(target, chain);
        if (found && token.declared && token.declared !== found.type) add('brand-token-alias', 'error', path, `Alias {${target}} is a ${found.type} token, but this token is declared ${token.declared}.`);
        else if (found) entry = { type: found.type, value: found.value, alias: target };
      }
    } else if (!token.declared) {
      add('brand-token', 'error', path, 'The token has no $type, and no group above it gives one.');
    } else {
      const result = VALIDATORS[token.declared](token.raw, part);
      if (result.problem !== undefined) { if (!failed && !cyclic.has(path)) add('brand-token', 'error', path, `Invalid ${token.declared}: ${result.problem}.`); } else {
        if (result.warning) add('brand-token', 'warn', path, `${result.warning}.`);
        entry = { type: token.declared, value: result.value };
      }
    }
    state.set(path, 'done');
    if (entry && !cyclic.has(path)) {
      resolved.set(path, { path, segments: token.segments, ...entry, ...(token.description ? { description: token.description } : {}) });
    }
    return resolved.get(path) ?? null;
  };

  for (const path of declared.keys()) resolve(path, []);
  // File order, and only what resolved: a token inside a cycle found late is dropped again here.
  const tokens = new Map([...declared.keys()].filter((path) => resolved.has(path) && !cyclic.has(path)).map((path) => [path, resolved.get(path)]));
  const names = new Map();
  for (const token of tokens.values()) {
    const name = cssVariableName(token.segments);
    if (names.has(name)) add('brand-token', 'warn', token.path, `Tokens ${names.get(name)} and ${token.path} both become the CSS variable ${name}.`);
    else names.set(name, token.path);
  }
  return { tokens, findings };
}

/** The findings of `resolveTokens` alone: what is wrong with a token tree (empty when it is valid). */
export const validateTokens = (tree) => resolveTokens(tree).findings;

const kebab = (segment) => segment
  .replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** `--brand-color-night-ground` for the token `color.nightGround`. A `$root` token takes its group's name. */
export function cssVariableName(segments, prefix = 'brand') {
  return `--${[prefix, ...segments.filter((segment) => segment !== '$root').map(kebab)].filter(Boolean).join('-')}`;
}

const GENERIC_FAMILY = /^-?[a-zA-Z_][a-zA-Z0-9_-]*$/;
const length = ({ value, unit }) => `${value}${unit}`;
const fontFamily = (names) => names.map((name) => (GENERIC_FAMILY.test(name) ? name : `"${name.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`)).join(', ');
const bezier = (points) => `cubic-bezier(${points.join(', ')})`;
const stroke = (style) => (typeof style === 'string' ? style : 'dashed');
const shadow = (item) => `${item.inset ? 'inset ' : ''}${length(item.offsetX)} ${length(item.offsetY)} ${length(item.blur)} ${length(item.spread)} ${colorToCss(item.color)}`;

// One resolved token as CSS declarations. A composite with one CSS shorthand becomes one variable;
// typography has none that is safe to reuse (`font` resets more than it sets), so it becomes one
// variable per property.
function cssDeclarations(token, prefix) {
  const name = cssVariableName(token.segments, prefix);
  const { value } = token;
  switch (token.type) {
    case 'color': return [[name, colorToCss(value)]];
    case 'dimension': case 'duration': return [[name, length(value)]];
    case 'fontFamily': return [[name, fontFamily(value)]];
    case 'fontWeight': case 'number': return [[name, String(value)]];
    case 'cubicBezier': return [[name, bezier(value)]];
    case 'strokeStyle': return [[name, stroke(value)]];
    case 'border': return [[name, `${length(value.width)} ${stroke(value.style)} ${colorToCss(value.color)}`]];
    case 'transition': return [[name, `${length(value.duration)} ${bezier(value.timingFunction)} ${length(value.delay)}`]];
    case 'shadow': return [[name, (Array.isArray(value) ? value : [value]).map(shadow).join(', ')]];
    case 'gradient': return [[name, value.map((stop) => `${colorToCss(stop.color)} ${Number((stop.position * 100).toFixed(3))}%`).join(', ')]];
    case 'typography': return [
      [`${name}-font-family`, fontFamily(value.fontFamily)], [`${name}-font-size`, length(value.fontSize)],
      [`${name}-font-weight`, String(value.fontWeight)], [`${name}-letter-spacing`, length(value.letterSpacing)],
      [`${name}-line-height`, String(value.lineHeight)],
    ];
    default: return [];
  }
}

/** The CSS custom properties of resolved tokens as [name, value] pairs, in token order. */
export function tokenCssVariables(tokens, { prefix = 'brand' } = {}) {
  return [...tokens.values()].flatMap((token) => cssDeclarations(token, prefix));
}

/**
 * Resolved tokens as one CSS rule of custom properties, so a theme of any engine (Slidev, Marp, a
 * web page) reads the same brand values: `:root { --brand-color-primary: #3a8bff; ... }`.
 * @param {Map<string, object>} tokens the `tokens` of `resolveTokens`
 */
export function tokensToCss(tokens, { prefix = 'brand', selector = ':root' } = {}) {
  const lines = tokenCssVariables(tokens, { prefix }).map(([name, value]) => `  ${name}: ${value};`);
  return `${selector} {\n${lines.join('\n')}${lines.length > 0 ? '\n' : ''}}\n`;
}
