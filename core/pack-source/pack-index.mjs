// The public pack index (docs/pack-index.json, schema cairn.pack-index/1): the packs a person can
// find with `cairn pack search`. An entry is a pointer, never code: id, title, description, the
// https repository to add it from, tags, the Cairn range it supports and who maintains it. Packs
// shipped with Cairn say `shipped: true` and are enabled, not added. An index that fails the schema
// is refused whole (no entry of a broken index is shown). The network is used only when an https
// URL is given explicitly with --index; the default index is the file in this Cairn.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fold } from '../brain/text.mjs';
import { getPacksRoot } from '../packs.mjs';
import { NAME_GRAMMAR } from '../spec/protected.mjs';
import { isValidRange } from '../spec/semver.mjs';
import { parseJson } from '../fs/json.mjs';

export const PACK_INDEX_SCHEMA = 'cairn.pack-index/1';
export const DEFAULT_PACK_INDEX = fileURLToPath(new URL('../../docs/pack-index.json', import.meta.url));
export const MAX_INDEX_BYTES = 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const REQUIRED = ['id', 'title', 'description', 'repository', 'tags', 'cairn', 'maintainer'];
const OPTIONAL = ['shipped', 'path', 'ref'];
const TOP = ['schema', 'description', 'packs'];

export class PackIndexError extends Error {
  constructor(message, problems = []) {
    super(problems.length ? `${message}:\n${problems.map((problem) => `  - ${problem}`).join('\n')}` : message);
    this.problems = problems;
  }
}

const text = (value) => typeof value === 'string' && value.trim() !== '';

/** An https URL without a login, or null. */
export function httpsUrl(value) {
  if (typeof value !== 'string') return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) return null;
  return url;
}

/** Every reason the value is not a cairn.pack-index/1 index; empty when it is one. */
export function packIndexProblems(index) {
  const problems = [];
  if (!index || typeof index !== 'object' || Array.isArray(index)) return ['the index is not a JSON object'];
  if (index.schema !== PACK_INDEX_SCHEMA) problems.push(`schema must be "${PACK_INDEX_SCHEMA}" (found ${JSON.stringify(index.schema ?? null)})`);
  for (const key of Object.keys(index)) if (!TOP.includes(key)) problems.push(`unknown top-level field "${key}"`);
  if (index.description !== undefined && typeof index.description !== 'string') problems.push('description must be a string');
  if (!Array.isArray(index.packs)) return [...problems, 'packs must be an array'];
  const seen = new Set();
  index.packs.forEach((entry, position) => {
    const where = `packs[${position}]${entry && typeof entry.id === 'string' ? ` (${entry.id})` : ''}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { problems.push(`${where} is not an object`); return; }
    for (const key of REQUIRED) if (entry[key] === undefined) problems.push(`${where}: ${key} is missing`);
    for (const key of Object.keys(entry)) if (!REQUIRED.includes(key) && !OPTIONAL.includes(key)) problems.push(`${where}: unknown field "${key}"`);
    if (entry.id !== undefined && !(typeof entry.id === 'string' && NAME_GRAMMAR.test(entry.id))) problems.push(`${where}: id must be lower-case words joined by hyphens`);
    if (typeof entry.id === 'string') {
      if (seen.has(entry.id)) problems.push(`${where}: id is listed twice`);
      seen.add(entry.id);
    }
    for (const key of ['title', 'description', 'maintainer']) if (entry[key] !== undefined && !text(entry[key])) problems.push(`${where}: ${key} must be a non-empty string`);
    if (entry.repository !== undefined && !httpsUrl(entry.repository)) problems.push(`${where}: repository must be an https URL without a login`);
    if (entry.tags !== undefined && !(Array.isArray(entry.tags) && entry.tags.every(text))) problems.push(`${where}: tags must be an array of non-empty strings`);
    if (entry.cairn !== undefined && !(typeof entry.cairn === 'string' && isValidRange(entry.cairn))) problems.push(`${where}: cairn must be a version range such as ">=0.11 <1"`);
    if (entry.shipped !== undefined && typeof entry.shipped !== 'boolean') problems.push(`${where}: shipped must be true or false`);
    if (entry.path !== undefined && !(text(entry.path) && !entry.path.startsWith('/') && !entry.path.split(/[\\/]/).includes('..'))) problems.push(`${where}: path must be a relative folder inside the repository`);
    if (entry.ref !== undefined && !text(entry.ref)) problems.push(`${where}: ref must be a non-empty string`);
  });
  return problems;
}

function parseIndex(body, source) {
  let index;
  try {
    index = parseJson(body);
  } catch (error) {
    throw new PackIndexError(`Refused: the pack index ${source} is not valid JSON (${error.message})`);
  }
  const problems = packIndexProblems(index);
  if (problems.length) throw new PackIndexError(`Refused: the pack index ${source} does not meet ${PACK_INDEX_SCHEMA}`, problems);
  return index;
}

/**
 * Reads an index: `source` is a file path, an https URL (fetched, the only network use) or undefined
 * for the index shipped in this Cairn. Anything else that looks like a URL (http:, ftp:...) is refused.
 * @returns {Promise<{index, source, remote: boolean}>}
 */
export async function loadPackIndex(source, { fetchImpl = globalThis.fetch, cwd = process.cwd() } = {}) {
  if (source === undefined) source = DEFAULT_PACK_INDEX;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
    const url = httpsUrl(source);
    if (!url) throw new PackIndexError(`Refused: ${source} is not an https URL without a login. Give an https URL or a file.`);
    const response = await fetchImpl(url.href, { redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json' } });
    if (!response.ok) throw new PackIndexError(`Could not fetch the pack index ${url.href}: HTTP ${response.status}`);
    const body = await response.text();
    if (Buffer.byteLength(body) > MAX_INDEX_BYTES) throw new PackIndexError(`Refused: the pack index ${url.href} is over ${MAX_INDEX_BYTES} bytes`);
    return { index: parseIndex(body, url.href), source: url.href, remote: true };
  }
  const file = resolve(cwd, source);
  if (!existsSync(file)) throw new PackIndexError(`No pack index at ${file}`);
  const body = readFileSync(file, 'utf8');
  if (Buffer.byteLength(body) > MAX_INDEX_BYTES) throw new PackIndexError(`Refused: the pack index ${file} is over ${MAX_INDEX_BYTES} bytes`);
  return { index: parseIndex(body, file), source: file, remote: false };
}

/** Command-line words, safe to paste: quoted only when needed. */
const arg = (value) => (/^[A-Za-z0-9_./:@=+-]+$/.test(value) ? value : `"${value.replace(/"/g, '\\"')}"`);

/** The command that gets the pack: enable for a pack shipped with this Cairn, add from its repository otherwise. */
export function packCommand(entry, { shippedHere = false } = {}) {
  if (entry.shipped && shippedHere) return `cairn pack enable ${entry.id}`;
  // Shipped with another Cairn version: it comes with Cairn, not from `pack add` of the Cairn repository.
  if (entry.shipped) return 'cairn update --check';
  const repository = entry.repository.endsWith('.git') ? entry.repository : `${entry.repository.replace(/\/+$/, '')}.git`;
  return `cairn pack add ${arg(repository)}${entry.ref ? ` --ref ${arg(entry.ref)}` : ''}`;
}

/**
 * Searches title, description, tags (and id) for every term, accent- and case-insensitive.
 * No term lists every pack. Ranked: tag and id matches first, then title, then description; ties by id.
 * `shipped` is the set of pack ids shipped with this Cairn: an entry marked shipped that this Cairn
 * does not ship says so (`shippedHere: false`) and gets the add command.
 */
export function searchPackIndex(index, terms = [], { shipped = new Set() } = {}) {
  const words = terms.flatMap((term) => fold(term).split(/\s+/)).filter(Boolean);
  const results = [];
  for (const entry of index.packs) {
    const fields = { tag: fold([entry.id, ...entry.tags].join(' ')), title: fold(entry.title), description: fold(entry.description) };
    let score = 0;
    let all = true;
    for (const word of words) {
      const hit = fields.tag.includes(word) ? 3 : fields.title.includes(word) ? 2 : fields.description.includes(word) ? 1 : 0;
      if (!hit) { all = false; break; }
      score += hit;
    }
    if (!all) continue;
    const shippedHere = Boolean(entry.shipped) && shipped.has(entry.id);
    results.push({
      ...entry,
      shipped: Boolean(entry.shipped),
      shippedHere,
      status: shippedHere ? 'shipped' : entry.shipped ? 'shipped-elsewhere' : 'installable',
      command: packCommand(entry, { shippedHere }),
      score,
    });
  }
  return results.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/** Ids of the packs shipped in this Cairn's packs/ folder (a folder with a pack.json). */
export function shippedPackIds(root = getPacksRoot()) {
  if (!existsSync(root)) return new Set();
  return new Set(readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, 'pack.json'))).map(({ name }) => name));
}
