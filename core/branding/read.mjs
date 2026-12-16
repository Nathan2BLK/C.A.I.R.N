// Reads a branding folder from disk: brand.json (/1 or /2), the tokens file a /2 brand may point at,
// and sources.md. Everything about the content comes back as findings; nothing here throws for it.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { brandPathProblem, validateBrand } from './model.mjs';
import { parseJson, readFileWithStat } from '../fs/json.mjs';

export const BRAND_FILE = 'brand.json';
// A brand is a card of facts, not an asset store: a file larger than this is refused, not parsed.
const MAX_BYTES = 512 * 1024;

function readJson(path) {
  const { text } = readFileWithStat(path, { maxBytes: MAX_BYTES });
  if (text === null) return { error: `is larger than ${MAX_BYTES} bytes` };
  try {
    return { value: parseJson(text) };
  } catch (error) {
    return { error: `is not valid JSON: ${error.message}` };
  }
}

const isFile = (path) => { try { return lstatSync(path).isFile(); } catch { return false; } };

/**
 * The brand at `folder` (a pack's `contributes.branding` target).
 * @returns {{path: string, exists: boolean, ok: boolean, raw: unknown, brand: object|null,
 *            sources: string|null, findings: Array<{rule, severity, message, file, path?}>}}
 * `exists` is false when there is no brand.json (one `brand-missing` finding). `brand` is the
 * normalised model of `validateBrand` (null when the file cannot be used); `ok` is false when a
 * finding is an error. Never throws on what the folder holds.
 */
export function readBrand(folder) {
  const path = resolve(folder);
  const findings = [];
  const add = (rule, severity, message, file = BRAND_FILE, extra = {}) => findings.push({ rule, severity, message, file, ...extra });
  const done = (fields) => ({ path, exists: true, raw: null, brand: null, sources: null, ...fields, ok: !findings.some(({ severity }) => severity === 'error'), findings });
  const file = join(path, BRAND_FILE);
  if (!isFile(file)) {
    add('brand-missing', 'warn', `${BRAND_FILE} is missing: the branding folder contributes nothing.`);
    return done({ exists: false });
  }
  let sources = null;
  try { if (isFile(join(path, 'sources.md'))) sources = readFileSync(join(path, 'sources.md'), 'utf8'); } catch { sources = null; }
  let parsed;
  try { parsed = readJson(file); } catch (error) { parsed = { error: `cannot be read (${error.code ?? error.message})` }; }
  if (parsed.error) {
    add('brand-json', 'error', `${BRAND_FILE} ${parsed.error}.`);
    return done({ sources });
  }
  const raw = parsed.value;
  // A /2 brand may keep its tokens in a separate *.tokens.json file, the name other token tools open.
  let tokens;
  if (raw && typeof raw === 'object' && typeof raw.tokens === 'string' && raw.schema !== undefined) {
    const problem = brandPathProblem(raw.tokens) ?? (/\.(tokens|tokens\.json|json)$/.test(raw.tokens) ? null : 'must be a *.tokens.json file');
    if (problem) add('brand-tokens-file', 'error', `"tokens" ${problem}.`);
    else if (!isFile(join(path, raw.tokens))) add('brand-tokens-file', 'error', `"tokens" points at ${raw.tokens}, which is missing.`, raw.tokens);
    else {
      let loaded;
      try { loaded = readJson(join(path, raw.tokens)); } catch (error) { loaded = { error: `cannot be read (${error.code ?? error.message})` }; }
      if (loaded.error) add('brand-tokens-file', 'error', `${raw.tokens} ${loaded.error}.`, raw.tokens);
      else tokens = loaded.value;
    }
  }
  const checked = validateBrand(raw, { tokens, exists: (relative) => existsSync(join(path, relative)) });
  for (const finding of checked.findings) {
    const inTokens = typeof raw?.tokens === 'string' && finding.path?.startsWith('tokens');
    add(finding.rule, finding.severity, finding.message, inTokens ? raw.tokens : BRAND_FILE, finding.path ? { path: finding.path } : {});
  }
  if (checked.brand && sources === null) add('brand-sources', 'info', 'No sources.md: say where each colour, font and rule comes from, with the date.', 'sources.md');
  return done({ raw, brand: checked.brand, sources });
}
