// Lint for the Obsidian files Cairn ships or proposes: CSS snippets and the plugin allowlist.
// Snippets are theme-level CSS that Obsidian loads with full access to the app's DOM, so the lint is
// strict: no imports, no network or script URLs, no hiding of content, no secrets, readable colours.
// Everything the lint cannot compute is reported in `notes`, not dropped silently.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { findSecretCategory } from '../secrets.mjs';

export const MAX_SNIPPET_BYTES = 32 * 1024;
export const MAX_DATA_URI_BYTES = 4 * 1024;
export const MIN_CONTRAST = 4.5; // WCAG AA, normal text

const HIDE_SELECTOR = /\.markdown-|\.callout|\.metadata-|\.property|\[data-property|\.inline-title|\.cm-/i;

const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');

/** Parses #rgb, #rrggbb, rgb(r,g,b) and rgb(r g b) (opaque) into [r,g,b]; null when not computable. */
export function parseColour(value) {
  const text = String(value).trim().toLowerCase();
  let match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (match) {
    const hex = match[1].length === 3 ? [...match[1]].map((c) => c + c).join('') : match[1];
    return [0, 2, 4].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
  }
  match = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/.exec(text);
  if (match) {
    const alpha = match[4] === undefined ? 1 : (match[4].endsWith('%') ? Number.parseFloat(match[4]) / 100 : Number.parseFloat(match[4]));
    if (alpha !== 1) return null;
    const channels = match.slice(1, 4).map(Number);
    return channels.every((channel) => channel <= 255) ? channels : null;
  }
  return null;
}

const luminance = ([r, g, b]) => {
  const [lr, lg, lb] = [r, g, b].map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
};

export function contrastRatio(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

function* rules(css) {
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) yield { selector: match[1].trim(), body: match[2] };
}

function declaration(body, names) {
  const pattern = new RegExp(`(?:^|;)\\s*(${names.join('|')})\\s*:\\s*([^;]+)`, 'i');
  return pattern.exec(body)?.[2].replace(/!important/i, '').trim();
}

/**
 * @param {string} name snippet file name, used in findings
 * @param {string} text snippet CSS
 * @returns {{findings: Array<{code: string, file: string, message: string}>, notes: string[]}}
 */
export function lintSnippet(name, text) {
  const findings = [];
  const notes = [];
  const add = (code, message) => findings.push({ code, file: name, message });
  const css = stripComments(String(text));

  const bytes = Buffer.byteLength(String(text), 'utf8');
  if (bytes > MAX_SNIPPET_BYTES) add('SNIPPET_TOO_LARGE', `${bytes} bytes; the limit is ${MAX_SNIPPET_BYTES}.`);
  if (/@import\b/i.test(css)) add('SNIPPET_IMPORT', '@import is refused; a snippet must be self-contained.');
  for (const match of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)) {
    const target = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (/^data:image\//i.test(target)) {
      if (Buffer.byteLength(target, 'utf8') > MAX_DATA_URI_BYTES) add('SNIPPET_URL_LARGE', `A data:image URL is over ${MAX_DATA_URI_BYTES} bytes.`);
    } else {
      add('SNIPPET_URL', `url(${target.slice(0, 40)}) is refused; only data:image/* up to ${MAX_DATA_URI_BYTES} bytes is allowed.`);
    }
  }
  if (/\bhttps?:/i.test(css)) add('SNIPPET_NETWORK', 'http: and https: references are refused.');
  if (/javascript:/i.test(css)) add('SNIPPET_JAVASCRIPT', 'javascript: is refused.');
  if (/expression\s*\(/i.test(css)) add('SNIPPET_EXPRESSION', 'expression( is refused.');
  if (/[^\\]\\[0-9a-f]{1,6}/i.test(css.replace(/(["'])(?:\\.|(?!\1).)*\1/g, '""'))) {
    add('SNIPPET_ESCAPE', 'CSS escapes outside strings are refused (they can hide the patterns above).');
  }
  const secret = findSecretCategory(String(text));
  if (secret) add('SNIPPET_SECRET', `The snippet looks like it contains a ${secret}.`);

  let uncomputable = 0;
  let checked = 0;
  for (const { selector, body } of rules(css)) {
    if (HIDE_SELECTOR.test(selector) && /display\s*:\s*none/i.test(body)) {
      add('SNIPPET_HIDES_CONTENT', `display:none on "${selector.slice(0, 60)}" would hide notes, callouts or properties.`);
    }
    const foreground = declaration(body, ['color']);
    const background = declaration(body, ['background-color', 'background']);
    if (foreground === undefined || background === undefined) continue;
    const fg = parseColour(foreground);
    const bg = parseColour(background);
    if (!fg || !bg) { uncomputable += 1; continue; }
    checked += 1;
    const ratio = contrastRatio(fg, bg);
    if (ratio < MIN_CONTRAST) add('SNIPPET_CONTRAST', `"${selector.slice(0, 60)}": ${foreground} on ${background} is ${ratio.toFixed(2)}:1; WCAG AA needs ${MIN_CONTRAST}:1.`);
  }
  notes.push(`${name}: contrast checked for ${checked} rule(s) with literal colours; ${uncomputable} rule(s) use variables, gradients or alpha and were not computed.`);
  return { findings, notes };
}

/** Lints every .css file in a snippets folder. */
export function lintSnippetsDir(directory) {
  const findings = [];
  const notes = [];
  const files = readdirSync(directory).filter((file) => file.endsWith('.css')).sort();
  for (const file of files) {
    const path = join(directory, file);
    const size = statSync(path).size;
    const text = size > MAX_SNIPPET_BYTES * 4 ? '' : readFileSync(path, 'utf8');
    if (size > MAX_SNIPPET_BYTES * 4) {
      findings.push({ code: 'SNIPPET_TOO_LARGE', file, message: `${size} bytes; not read.` });
      continue;
    }
    const result = lintSnippet(file, text);
    findings.push(...result.findings);
    notes.push(...result.notes);
  }
  return { files, findings, notes };
}

export const PLUGIN_SCHEMA = 'cairn.obsidian-plugins/1';

/**
 * Validates `_brain/obsidian/recommended.json`: an allowlist of optional community plugins.
 * Cairn never ships plugin code; each entry must name a verifiable repository and licence.
 */
export function lintRecommended(value) {
  const findings = [];
  const add = (code, message) => findings.push({ code, file: '_brain/obsidian/recommended.json', message });
  if (!value || typeof value !== 'object' || Array.isArray(value)) { add('PLUGINS_SHAPE', 'Expected an object.'); return { findings }; }
  if (value.schema !== PLUGIN_SCHEMA) add('PLUGINS_SCHEMA', `schema must be ${PLUGIN_SCHEMA}.`);
  if (!Array.isArray(value.plugins)) { add('PLUGINS_SHAPE', 'plugins must be an array.'); return { findings }; }
  const seen = new Set();
  for (const plugin of value.plugins) {
    const label = plugin?.id ?? '<unnamed>';
    if (typeof plugin?.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(plugin.id)) add('PLUGIN_ID', `${label}: id must be a lowercase plugin id.`);
    if (seen.has(plugin?.id)) add('PLUGIN_DUPLICATE', `${label}: listed twice.`);
    seen.add(plugin?.id);
    if (typeof plugin?.repo !== 'string' || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(plugin.repo)) add('PLUGIN_REPO', `${label}: repo must be https://github.com/<owner>/<repo>.`);
    if (typeof plugin?.testedVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(plugin.testedVersion)) add('PLUGIN_VERSION', `${label}: testedVersion must be x.y.z.`);
    if (typeof plugin?.licence !== 'string' || plugin.licence.trim() === '' || /verify|unknown|tbd|\?/i.test(plugin.licence)) add('PLUGIN_LICENCE', `${label}: licence must be a verified SPDX id.`);
    if (typeof plugin?.why !== 'string' || plugin.why.trim().length < 10) add('PLUGIN_WHY', `${label}: why is required.`);
    if (plugin?.optional !== true) add('PLUGIN_OPTIONAL', `${label}: every plugin must be optional: true (Cairn never requires a community plugin).`);
    for (const key of Object.keys(plugin ?? {})) {
      if (/^(main|code|script|bundle|files?)$/i.test(key)) add('PLUGIN_CODE', `${label}: "${key}" would ship plugin code; refused.`);
    }
  }
  return { findings };
}
