// The brand model (docs/SPEC.md, "Branding"). Pure: the reader (read.mjs) passes parsed JSON.
//
// `cairn.branding/1` is the file without a `schema`: { name, colors, fonts, logos, voice }. It keeps
// working unchanged and never produces an error once it parses.
// `cairn.branding/2` declares its schema and adds what a deck author needs to stay inside a brand
// without copying another deck:
//   tokens    design tokens (tokens.mjs), inline or in a *.tokens.json file
//   musts     rules every deck respects, each with readable text and an optional machine check
//   defaults  what a deck gets when its author says nothing
//   knobs     the named, bounded choices an author may turn without leaving the brand
//   freedom   what may be invented, and the limits, in words
//   variety   how two decks of one brand avoid looking identical (rotation, named moods)
//   engines   per output engine, the theme or template in this folder that implements the brand
import { colorToHex, contrastOf, normalizeColor } from './color.mjs';
import { WCAG_LEVELS } from './contrast.mjs';
import { aliasTarget, resolveTokens, tokenCssVariables } from './tokens.mjs';

export const BRANDING_SCHEMAS = Object.freeze({ 1: 'cairn.branding/1', 2: 'cairn.branding/2' });
export const BRANDING_SCHEMA = BRANDING_SCHEMAS[2];
// `identity` (the brand's idea, signature moves, motion and what to avoid) is read in /1 and /2 alike.
const V1_FIELDS = ['name', 'colors', 'fonts', 'logos', 'voice', 'identity'];
const V2_FIELDS = ['tokens', 'musts', 'defaults', 'knobs', 'freedom', 'variety', 'engines'];
// The output engines a brand can carry a theme for, and the engine of core/engines/registry.mjs each
// one needs on the machine. `x-` keys are kept and not interpreted.
export const BRAND_OUTPUTS = Object.freeze({ slidev: 'slidev', marp: 'marp', pptx: 'python-pptx' });
export const MUST_CHECKS = Object.freeze(['fonts', 'contrast', 'logo', 'forbidden-colors', 'max-words']);
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const LIMITS = { musts: 40, rule: 400, knobs: 20, values: 24, moods: 16, lines: 20, line: 400 };

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isText = (value, max = LIMITS.line) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
const isExtension = (key) => typeof key === 'string' && key.startsWith('x-');
const textList = (value) => Array.isArray(value) && value.length <= LIMITS.lines && value.every((item) => isText(item));

/** The schema major of a parsed brand.json: 1 (no `schema`, or /1), 2, or null when it is another value. */
export function brandSchemaVersion(raw) {
  if (!isObject(raw) || raw.schema === undefined) return 1;
  const match = typeof raw.schema === 'string' ? /^cairn\.branding\/([1-9][0-9]*)$/.exec(raw.schema) : null;
  if (!match) return null;
  return Number(match[1]) <= 2 ? Number(match[1]) : null;
}

function pathProblem(path) {
  if (typeof path !== 'string' || path === '' || path.length > 200) return 'must be a non-empty relative path';
  if (path.includes('\\')) return 'must use "/" separators';
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return 'must be relative to the branding folder';
  if (path.replace(/\/$/, '').split('/').some((part) => part === '' || part === '.' || part === '..')) return 'must stay inside the branding folder';
  return null;
}
export const brandPathProblem = pathProblem;

// Legacy `colors` and `fonts` maps derived from tokens, so a /2 brand that only has tokens still
// answers the questions a /1 reader asks ("what is the primary colour", "which font").
function derived(tokens) {
  const colors = {};
  const fonts = {};
  const key = (token, group) => (token.segments[0] === group && token.segments.length > 1 ? token.segments.slice(1) : token.segments).join('.');
  for (const token of tokens.values()) {
    if (token.type === 'color') { const hex = colorToHex(token.value); if (hex) colors[key(token, 'color')] = hex.toUpperCase(); }
    if (token.type === 'fontFamily') fonts[key(token, 'font')] = tokenCssVariables(new Map([[token.path, token]]))[0][1];
  }
  return { colors, fonts };
}

const stringMap = (value) => Object.fromEntries(Object.entries(isObject(value) ? value : {}).filter(([, item]) => typeof item === 'string'));

/**
 * Checks a parsed brand.json and returns it normalised. Never throws on content.
 * @param {unknown} raw the parsed brand.json
 * @param {{tokens?: unknown, exists?: (relativePath: string) => boolean}} [context]
 *   `tokens`: the parsed tokens file when `raw.tokens` is a path (the reader loads it);
 *   `exists`: whether a path inside the branding folder exists (engine themes); unchecked without it.
 * @returns {{ok: boolean, brand: null | {
 *     schema: string, version: 1|2, name: string|null, voice: string|null,
 *     colors: Record<string, string>, fonts: Record<string, string>, logos: Record<string, string>,
 *     tokens: Map<string, object>, tokensFile: string|null,
 *     musts: Array<{id: string, rule: string, check?: object, source?: string}>,
 *     defaults: Record<string, unknown>,
 *     knobs: Record<string, {values: string[], default: string, description?: string}>,
 *     freedom: {may: string[], limits: string[]},
 *     variety: {guidance: string[], rotate: string[], moods: Record<string, Record<string, string>>},
 *     engines: Record<string, {theme?: string, template?: string, requires: string|null}>},
 *   findings: Array<{rule: string, severity: 'error'|'warn'|'info', message: string, path?: string}>}}
 * `ok` is false when a finding is an error. A valid /1 file never has one.
 */
export function validateBrand(raw, { tokens: tokensFile, exists } = {}) {
  const findings = [];
  const add = (rule, severity, message, path) => findings.push({ rule, severity, message, ...(path ? { path } : {}) });
  const done = (brand) => ({ ok: !findings.some(({ severity }) => severity === 'error'), brand, findings });

  if (!isObject(raw)) {
    add('brand-shape', 'error', 'brand.json must be a JSON object.');
    return done(null);
  }
  const version = brandSchemaVersion(raw);
  if (version === null) {
    add('brand-schema', 'error', `Unsupported "schema" ${JSON.stringify(raw.schema)}; this Cairn reads ${BRANDING_SCHEMAS[1]} (or no schema) and ${BRANDING_SCHEMAS[2]}.`);
    return done(null);
  }
  const strict = version === 2;
  // In a /1 file a wrong shape is only worth a warning: the file predates any check and still loads.
  const shape = (message, path) => add('brand-shape', strict ? 'error' : 'warn', message, path);

  if (!isText(raw.name, 80)) shape('"name" must be the brand name (a string of 1 to 80 characters).', 'name');
  for (const field of ['colors', 'fonts', 'logos']) {
    if (raw[field] !== undefined && (!isObject(raw[field]) || Object.values(raw[field]).some((item) => typeof item !== 'string'))) shape(`"${field}" must be an object of name to text.`, field);
  }
  if (raw.voice !== undefined && typeof raw.voice !== 'string') shape('"voice" must be text.', 'voice');
  const identity = { idea: null, signatures: [], motion: null, avoid: [] };
  if (raw.identity !== undefined) {
    const lines = (value) => Array.isArray(value) && value.length <= 12 && value.every((line) => isText(line, 300));
    const value = raw.identity;
    if (!isObject(value) || (value.idea !== undefined && !isText(value.idea, 400)) || (value.motion !== undefined && !isText(value.motion, 400))
      || (value.signatures !== undefined && !lines(value.signatures)) || (value.avoid !== undefined && !lines(value.avoid))) {
      shape('"identity" must be {"idea": text, "signatures": [up to 12 lines], "motion": text, "avoid": [up to 12 lines]}.', 'identity');
    } else {
      Object.assign(identity, {
        idea: value.idea ?? null, motion: value.motion ?? null,
        signatures: [...(value.signatures ?? [])], avoid: [...(value.avoid ?? [])],
      });
    }
  }

  const brand = {
    schema: BRANDING_SCHEMAS[version], version,
    name: typeof raw.name === 'string' ? raw.name : null,
    voice: typeof raw.voice === 'string' ? raw.voice : null,
    colors: stringMap(raw.colors), fonts: stringMap(raw.fonts), logos: stringMap(raw.logos), identity,
    tokens: new Map(), tokensFile: null,
    musts: [], defaults: {}, knobs: {}, freedom: { may: [], limits: [] }, variety: { guidance: [], rotate: [], moods: {} }, engines: {},
  };

  if (!strict) {
    const later = V2_FIELDS.filter((field) => raw[field] !== undefined);
    if (later.length > 0) add('brand-schema', 'info', `${later.join(', ')} ${later.length > 1 ? 'are' : 'is'} read only when brand.json declares "schema": "${BRANDING_SCHEMA}".`);
    return done(brand);
  }

  for (const key of Object.keys(raw)) {
    if (key !== 'schema' && !V1_FIELDS.includes(key) && !V2_FIELDS.includes(key) && !isExtension(key)) add('brand-field-unknown', 'warn', `Unknown field "${key}" is ignored.`, key);
  }

  // tokens: inline, or the file the reader loaded for a path.
  let tree = null;
  if (typeof raw.tokens === 'string') { brand.tokensFile = raw.tokens; tree = tokensFile ?? null; } else if (raw.tokens !== undefined) tree = raw.tokens;
  if (tree !== null) {
    const resolved = resolveTokens(tree);
    brand.tokens = resolved.tokens;
    for (const finding of resolved.findings) add(finding.rule, finding.severity, finding.path ? `Token ${finding.path}: ${finding.message}` : finding.message, finding.path ? `tokens.${finding.path}` : 'tokens');
  }
  const fromTokens = derived(brand.tokens);
  // The /1 maps stay readable for whoever reads the file directly; they must not drift from the tokens.
  for (const [field, own, computed, same] of [
    ['colors', brand.colors, fromTokens.colors, (a, b) => a.toLowerCase() === b.toLowerCase()],
    ['fonts', brand.fonts, fromTokens.fonts, (a, b) => a.replace(/\s+/g, ' ').trim() === b],
  ]) {
    for (const [name, value] of Object.entries(own)) {
      if (computed[name] !== undefined && !same(value, computed[name])) add('brand-legacy-drift', 'warn', `"${field}.${name}" is ${value} but the token of the same name gives ${computed[name]}; keep one value.`, `${field}.${name}`);
    }
    brand[field] = { ...computed, ...own };
  }

  // A colour given as an alias or a literal, for the checks below. null (with a finding) when unusable.
  const colorOf = (value, where, rule) => {
    const target = aliasTarget(value);
    if (target !== null) {
      const token = brand.tokens.get(target);
      if (token?.type === 'color') return token.value;
      add(rule, 'error', `${where}: {${target}} is not a colour token of this brand.`, where);
      return null;
    }
    const color = normalizeColor(value);
    if (!color) add(rule, 'error', `${where}: ${JSON.stringify(value)} is neither a "{group.token}" alias nor a colour.`, where);
    return color;
  };
  // A value that may be an alias must name a real token; anything else is taken as written.
  const aliasOk = (value, where, rule) => {
    const target = aliasTarget(value);
    if (target === null || brand.tokens.has(target)) return true;
    add(rule, 'error', `${where}: {${target}} does not name a token of this brand.`, where);
    return false;
  };

  // knobs, before musts and defaults refer to them. A knob that is declared but invalid is reported
  // once, here: what refers to it later (a default, a mood, a rotation) is skipped without a second error.
  const declaredKnobs = new Set(isObject(raw.knobs) ? Object.keys(raw.knobs) : []);
  const brokenKnob = (id) => declaredKnobs.has(id) && !brand.knobs[id];
  if (raw.knobs !== undefined) {
    if (!isObject(raw.knobs) || Object.keys(raw.knobs).length > LIMITS.knobs) add('brand-knob', 'error', `"knobs" must be an object of at most ${LIMITS.knobs} knobs: {"<id>": {"values": [...], "default": "..."}}.`, 'knobs');
    else {
      for (const [id, knob] of Object.entries(raw.knobs)) {
        const where = `knobs.${id}`;
        if (isExtension(id)) continue;
        if (!ID.test(id)) { add('brand-knob', 'error', `Knob id ${JSON.stringify(id)} must be kebab-case.`, where); continue; }
        if (!isObject(knob) || !Array.isArray(knob.values) || knob.values.length === 0 || knob.values.length > LIMITS.values
          || knob.values.some((value) => !isText(value, 120)) || new Set(knob.values).size !== knob.values.length) {
          add('brand-knob', 'error', `Knob ${id} needs "values": a list of 1 to ${LIMITS.values} distinct strings.`, where);
          continue;
        }
        if (!knob.values.every((value) => aliasOk(value, where, 'brand-knob'))) continue;
        const fallback = knob.default ?? (isObject(raw.defaults) ? raw.defaults[id] : undefined);
        if (fallback === undefined) { add('brand-knob', 'error', `Knob ${id} has no default: give "default" here or "${id}" in "defaults".`, where); continue; }
        if (!knob.values.includes(fallback)) { add('brand-knob', 'error', `Knob ${id}: the default ${JSON.stringify(fallback)} is not one of its values (${knob.values.join(', ')}).`, where); continue; }
        if (knob.description !== undefined && !isText(knob.description)) add('brand-knob', 'error', `Knob ${id}: "description" must be a short text.`, where);
        brand.knobs[id] = { values: [...knob.values], default: fallback, ...(isText(knob.description) ? { description: knob.description } : {}) };
      }
    }
  }

  // defaults: free keys; a key that names a knob must agree with that knob.
  if (raw.defaults !== undefined) {
    if (!isObject(raw.defaults)) add('brand-default', 'error', '"defaults" must be an object.', 'defaults');
    else {
      for (const [key, value] of Object.entries(raw.defaults)) {
        const where = `defaults.${key}`;
        const simple = (item) => ['string', 'number', 'boolean'].includes(typeof item);
        if (!simple(value) && !(Array.isArray(value) && value.every(simple))) { add('brand-default', 'error', `${where} must be a string, a number, true/false or a list of those.`, where); continue; }
        if (brokenKnob(key)) continue;
        const knob = brand.knobs[key];
        if (knob && !knob.values.includes(value)) { add('brand-default', 'error', `${where} is ${JSON.stringify(value)}, which is not a value of the knob ${key} (${knob.values.join(', ')}).`, where); continue; }
        if (knob && knob.default !== value) { add('brand-default', 'error', `${where} is ${JSON.stringify(value)} but the knob ${key} says its default is ${JSON.stringify(knob.default)}; keep one.`, where); continue; }
        if (!(Array.isArray(value) ? value : [value]).every((item) => aliasOk(item, where, 'brand-default'))) continue;
        brand.defaults[key] = value;
      }
    }
  }
  // Every knob has its default in `defaults`, so one place answers "what does a deck get by default".
  for (const [id, knob] of Object.entries(brand.knobs)) brand.defaults[id] ??= knob.default;

  // musts.
  if (raw.musts !== undefined) {
    if (!Array.isArray(raw.musts) || raw.musts.length > LIMITS.musts) add('brand-must', 'error', `"musts" must be a list of at most ${LIMITS.musts} rules: {"id", "rule", "check"?}.`, 'musts');
    else {
      const seen = new Set();
      raw.musts.forEach((must, index) => {
        const where = `musts[${index}]`;
        if (!isObject(must) || typeof must.id !== 'string' || !ID.test(must.id)) { add('brand-must', 'error', `${where} needs a kebab-case "id".`, where); return; }
        const label = `musts.${must.id}`;
        if (seen.has(must.id)) { add('brand-must', 'error', `Must "${must.id}" is defined twice.`, label); return; }
        seen.add(must.id);
        // The text is what a person and an agent read; a check without it would be a rule nobody can explain.
        if (!isText(must.rule, LIMITS.rule)) { add('brand-must', 'error', `Must "${must.id}" needs a "rule": the rule in words (1 to ${LIMITS.rule} characters).`, label); return; }
        if (must.source !== undefined && !isText(must.source)) { add('brand-must', 'error', `Must "${must.id}": "source" must be a short text.`, label); return; }
        const entry = { id: must.id, rule: must.rule, ...(must.source ? { source: must.source } : {}) };
        if (must.check !== undefined) {
          const check = mustCheck(must.check, { label, add, colorOf, brand });
          if (!check) return;
          entry.check = check;
        }
        brand.musts.push(entry);
      });
    }
  }

  // freedom: {may, limits}, or a plain list read as `may`.
  if (raw.freedom !== undefined) {
    const freedom = Array.isArray(raw.freedom) ? { may: raw.freedom } : raw.freedom;
    if (!isObject(freedom) || !textList(freedom.may ?? []) || !textList(freedom.limits ?? [])) add('brand-freedom', 'error', `"freedom" must be {"may": [...], "limits": [...]}: at most ${LIMITS.lines} sentences each.`, 'freedom');
    else brand.freedom = { may: [...(freedom.may ?? [])], limits: [...(freedom.limits ?? [])] };
  }

  // variety.
  if (raw.variety !== undefined) {
    const { variety } = raw;
    if (!isObject(variety) || !textList(variety.guidance ?? []) || (variety.rotate !== undefined && !Array.isArray(variety.rotate)) || (variety.moods !== undefined && !isObject(variety.moods))) {
      add('brand-variety', 'error', '"variety" must be {"guidance": [...], "rotate": [<knob id>...], "moods": {"<name>": {"<knob id>": "<value>"}}}.', 'variety');
    } else {
      brand.variety.guidance = [...(variety.guidance ?? [])];
      for (const id of variety.rotate ?? []) {
        if (brand.knobs[id]) brand.variety.rotate.push(id);
        else if (!brokenKnob(id)) add('brand-variety', 'error', `variety.rotate names ${JSON.stringify(id)}, which is not a knob of this brand.`, 'variety.rotate');
      }
      const moods = Object.entries(variety.moods ?? {});
      if (moods.length > LIMITS.moods) add('brand-variety', 'error', `At most ${LIMITS.moods} moods.`, 'variety.moods');
      for (const [name, preset] of moods.slice(0, LIMITS.moods)) {
        const where = `variety.moods.${name}`;
        if (!ID.test(name) || !isObject(preset) || Object.keys(preset).length === 0) { add('brand-variety', 'error', `Mood ${JSON.stringify(name)} must have a kebab-case name and set at least one knob.`, where); continue; }
        // A mood is only a preset of knob values: it can never take a deck outside the knobs.
        if (Object.keys(preset).some(brokenKnob)) continue;
        const bad = Object.entries(preset).find(([id, value]) => !brand.knobs[id] || !brand.knobs[id].values.includes(value));
        if (bad) { add('brand-variety', 'error', `Mood ${name}: ${bad[0]} = ${JSON.stringify(bad[1])} is not a value of a knob of this brand.`, where); continue; }
        brand.variety.moods[name] = { ...preset };
      }
    }
  }

  // engines.
  if (raw.engines !== undefined) {
    if (!isObject(raw.engines)) add('brand-engine', 'error', '"engines" must be an object: {"<engine>": {"theme": "<folder>/"} or {"template": "<file>"}}.', 'engines');
    else {
      for (const [id, entry] of Object.entries(raw.engines)) {
        const where = `engines.${id}`;
        if (isExtension(id)) continue;
        if (!Object.hasOwn(BRAND_OUTPUTS, id)) { add('brand-engine', 'warn', `Unknown engine "${id}" is ignored (known: ${Object.keys(BRAND_OUTPUTS).join(', ')}; use an "x-" key for another).`, where); continue; }
        const targets = isObject(entry) ? ['theme', 'template'].filter((key) => entry[key] !== undefined) : [];
        if (targets.length === 0) { add('brand-engine', 'error', `${where} needs "theme" (a folder) or "template" (a file) inside the branding folder.`, where); continue; }
        let ok = true;
        for (const key of targets) {
          const problem = pathProblem(entry[key]);
          if (problem) { add('brand-engine', 'error', `${where}.${key} ${problem}.`, where); ok = false; } else if (exists && !exists(entry[key])) { add('brand-engine', 'error', `${where}.${key} points at ${entry[key]}, which is missing.`, where); ok = false; }
        }
        if (ok) brand.engines[id] = { ...Object.fromEntries(targets.map((key) => [key, entry[key]])), requires: BRAND_OUTPUTS[id] };
      }
    }
  }

  return done(brand);
}

// One `check` of a must, validated and (for contrast) evaluated against the brand's own colours.
function mustCheck(check, { label, add, colorOf, brand }) {
  const bad = (message) => { add('brand-must', 'error', `${label}: ${message}`, label); return null; };
  if (!isObject(check) || typeof check.type !== 'string') return bad('"check" must be an object with a "type".');
  if (isExtension(check.type)) return { ...check };
  const strings = (value) => Array.isArray(value) && value.length > 0 && value.length <= 40 && value.every((item) => isText(item, 120));
  switch (check.type) {
    case 'fonts': {
      if (!strings(check.allow)) return bad('a "fonts" check needs "allow": the font names or font tokens a deck may use.');
      for (const item of check.allow) {
        const target = aliasTarget(item);
        if (target !== null && brand.tokens.get(target)?.type !== 'fontFamily') return bad(`{${target}} is not a fontFamily token of this brand.`);
      }
      return { type: 'fonts', allow: [...check.allow] };
    }
    case 'contrast': {
      const min = typeof check.min === 'string' ? WCAG_LEVELS[check.min] : check.min;
      if (!Number.isFinite(min) || min < 1 || min > 21) return bad(`a "contrast" check needs "min": a ratio from 1 to 21 or one of ${Object.keys(WCAG_LEVELS).join(', ')}.`);
      if (check.pairs !== undefined && (!Array.isArray(check.pairs) || check.pairs.some((pair) => !Array.isArray(pair) || pair.length !== 2))) return bad('"pairs" must be a list of [text colour, background colour].');
      const pairs = [];
      for (const [text, background] of check.pairs ?? []) {
        const first = colorOf(text, label, 'brand-must');
        const second = colorOf(background, label, 'brand-must');
        if (!first || !second) return null;
        const ratio = contrastOf(first, second);
        // The brand states its own pairs: one that fails its own minimum is a defect of the brand, found here
        // once instead of on every deck.
        if (ratio === null) add('brand-contrast', 'info', `${label}: ${text} on ${background} is not checked (a colour outside sRGB has no hex fallback).`, label);
        else if (ratio < min) add('brand-contrast', 'error', `${label}: ${text} on ${background} has a contrast of ${ratio.toFixed(2)}:1, below the minimum ${min}:1 this brand sets.`, label);
        pairs.push({ text, background, ratio: ratio === null ? null : Number(ratio.toFixed(2)) });
      }
      return { type: 'contrast', min, ...(pairs.length > 0 ? { pairs } : {}) };
    }
    case 'logo': {
      if (!strings(check.layouts)) return bad('a "logo" check needs "layouts": the layouts that must show the logo.');
      if (check.logo !== undefined && !Object.hasOwn(brand.logos, check.logo)) return bad(`"logo" names ${JSON.stringify(check.logo)}, which is not a key of "logos".`);
      return { type: 'logo', layouts: [...check.layouts], ...(check.logo ? { logo: check.logo } : {}) };
    }
    case 'forbidden-colors': {
      if (!strings(check.colors)) return bad('a "forbidden-colors" check needs "colors": hex colours or colour tokens.');
      for (const item of check.colors) if (!colorOf(item, label, 'brand-must')) return null;
      return { type: 'forbidden-colors', colors: [...check.colors] };
    }
    case 'max-words': {
      if (!Number.isInteger(check.max) || check.max < 1 || check.max > 2000) return bad('a "max-words" check needs "max": a whole number of words.');
      if (check.per !== undefined && !['slide', 'deck'].includes(check.per)) return bad('"per" must be "slide" or "deck".');
      return { type: 'max-words', max: check.max, per: check.per ?? 'slide' };
    }
    default:
      return bad(`unknown check type ${JSON.stringify(check.type)} (known: ${MUST_CHECKS.join(', ')}; use an "x-" type for your own).`);
  }
}
