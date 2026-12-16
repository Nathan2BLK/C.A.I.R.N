// Composition of a brain template: a template may extend a shipped one. The base is applied first,
// then the paths the template explicitly omits are removed, then its own files are added or override.
// Nothing here writes: the result is a table of zones and a map of vault path -> source file, plus
// findings. Everything that could make a template unsafe to copy (a link, a path leaving the
// folder, a name Windows cannot hold, code) is a finding, never an exception.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { checkManifest, error, isPortableName } from './manifest.mjs';
import { FILES_DIR, locateShipped, locateTemplate, MANIFEST_FILE } from './registry.mjs';
import { parseJson } from '../../fs/json.mjs';

export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
export const MAX_FILES = 2000;
const MAX_DEPTH = 4;

// A vault a template creates is Markdown, JSON, CSS and Bases. Anything that runs is refused,
// and so is anything that would switch on Obsidian community plugins or themes.
const FORBIDDEN_EXTENSION = /\.(js|mjs|cjs|ts|exe|dll|bat|cmd|ps1|psm1|sh|vbs|msi|scr|com|jar|py|rb|pl|lnk)$/i;
const FORBIDDEN_PATH = /^\.obsidian\/(plugins|themes)\/|^\.obsidian\/community-plugins\.json$|(^|\/)\.git(\/|$)/i;
// What an extending template may never remove: without them the result is not a Cairn vault.
const PROTECTED = ['_brain', '_brain/config.json', 'AGENTS.md'];

const lower = (text) => text.toLowerCase();
const isUnder = (path, parent) => lower(path) === lower(parent) || lower(path).startsWith(`${lower(parent)}/`);

/**
 * Lists the files of a template's `files/` folder without following any link.
 * @returns {{files: Map<string, string>, bytes: number, findings: object[]}} vault path -> absolute source
 */
export function listTemplateFiles(filesRoot, templateDir = null) {
  const files = new Map();
  const findings = [];
  let bytes = 0;
  if (!existsSync(filesRoot)) return { files, bytes, findings };
  const top = lstatSync(filesRoot);
  if (top.isSymbolicLink()) {
    return { files, bytes, findings: [error('SYMLINK', `${FILES_DIR}/ is a link; a template must contain its own files.`, { path: FILES_DIR })] };
  }
  if (!top.isDirectory()) return { files, bytes, findings: [error('FILES_SHAPE', `${FILES_DIR} must be a folder.`, { path: FILES_DIR })] };
  // Belt and braces for a parent folder that is itself a link or a junction.
  if (templateDir) {
    const inside = relative(realpathSync(templateDir), realpathSync(filesRoot));
    if (inside.startsWith('..') || inside.includes(`..${sep}`)) {
      return { files, bytes, findings: [error('PATH_ESCAPE', `${FILES_DIR}/ resolves outside the template folder.`, { path: FILES_DIR })] };
    }
  }
  const seen = new Map();
  const walk = (directory, prefix) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = join(directory, entry.name);
      if (entry.isSymbolicLink()) { findings.push(error('SYMLINK', `${path} is a link; links are refused.`, { path })); continue; }
      if (!isPortableName(entry.name)) { findings.push(error('INVALID_NAME', `${path}: this name is not valid on Windows.`, { path })); continue; }
      const key = lower(path);
      if (seen.has(key)) findings.push(error('CASE_COLLISION', `${path} and ${seen.get(key)} differ only by case; they are one file on Windows.`, { path }));
      seen.set(key, path);
      if (entry.isDirectory()) {
        if (FORBIDDEN_PATH.test(`${path}/`)) findings.push(error('FORBIDDEN_FILE', `${path}/ is refused: a template ships no plugin, theme or git data.`, { path }));
        else walk(absolute, path);
      } else if (entry.isFile()) {
        if (FORBIDDEN_EXTENSION.test(entry.name) || FORBIDDEN_PATH.test(path)) {
          findings.push(error('FORBIDDEN_FILE', `${path} is refused: a template ships notes and settings, never code or plugin enablement.`, { path }));
          continue;
        }
        const { size } = lstatSync(absolute);
        if (size > MAX_FILE_BYTES) { findings.push(error('FILE_TOO_LARGE', `${path} is ${size} bytes; the limit is ${MAX_FILE_BYTES}.`, { path })); continue; }
        bytes += size;
        files.set(path, absolute);
      } else {
        findings.push(error('SPECIAL_FILE', `${path} is not a regular file.`, { path }));
      }
    }
  };
  walk(filesRoot, '');
  if (files.size > MAX_FILES) findings.push(error('TOO_MANY_FILES', `${files.size} files; the limit is ${MAX_FILES}.`));
  if (bytes > MAX_TOTAL_BYTES) findings.push(error('TEMPLATE_TOO_LARGE', `${bytes} bytes; the limit is ${MAX_TOTAL_BYTES}.`));
  return { files, bytes, findings };
}

function readManifest(dir) {
  const file = join(dir, MANIFEST_FILE);
  // Read first, then refuse a link: the text of a link is never parsed (no check-then-read race).
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (cause) {
    if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) text = null;
    else throw cause;
  }
  if (text === null || lstatSync(file).isSymbolicLink()) return { manifest: null, findings: [error('SYMLINK', `${MANIFEST_FILE} is a link.`, { path: MANIFEST_FILE })] };
  try {
    const manifest = parseJson(text);
    return { manifest, findings: checkManifest(manifest) };
  } catch (cause) {
    return { manifest: null, findings: [error('MANIFEST_UNREADABLE', `${MANIFEST_FILE} is not valid JSON: ${cause.message}`, { path: MANIFEST_FILE })] };
  }
}

function setFile(files, path, source) {
  // An override written with another case replaces the base file instead of sitting next to it.
  for (const existing of files.keys()) if (existing !== path && lower(existing) === lower(path)) files.delete(existing);
  files.set(path, source);
}

function composeLocated(location, depth, trail) {
  const { manifest, findings } = readManifest(location.dir);
  const result = {
    id: manifest?.id ?? null,
    title: manifest?.title ?? null,
    description: manifest?.description ?? null,
    version: manifest?.version ?? null,
    scope: manifest?.scope ?? manifest?.description ?? null,
    dir: location.dir,
    shipped: location.shipped,
    verbatim: location.verbatim,
    extends: manifest?.extends ?? null,
    chain: [],
    zones: [],
    files: new Map(),
    ownFiles: 0,
    omitted: [],
    findings,
  };
  if (!manifest || findings.length > 0) return result;
  if (location.shipped && manifest.id !== location.dir.split(sep).at(-1)) {
    findings.push(error('MANIFEST_ID', `id "${manifest.id}" does not match its folder name.`, { field: 'id' }));
  }

  let inherited = [];
  if (manifest.extends) {
    if (depth >= MAX_DEPTH || trail.includes(manifest.extends)) {
      findings.push(error('EXTENDS_CYCLE', `extends chain is circular or deeper than ${MAX_DEPTH}: ${[...trail, manifest.id, manifest.extends].join(' -> ')}.`, { field: 'extends' }));
      return result;
    }
    let base;
    try {
      base = composeLocated(locateShipped(manifest.extends), depth + 1, [...trail, manifest.id]);
    } catch (cause) {
      findings.push(error('EXTENDS_UNKNOWN', cause.message, { field: 'extends' }));
      return result;
    }
    if (base.findings.length > 0) {
      findings.push(error('EXTENDS_INVALID', `The base template "${manifest.extends}" has findings of its own: ${base.findings.map(({ code }) => code).join(', ')}.`, { field: 'extends' }));
      return result;
    }
    result.chain = [...base.chain];
    result.files = new Map(base.files);
    inherited = base.zones;
    // A template built on a base always gets its explorer colours generated from its zones.
    result.verbatim = false;
  }

  for (const path of manifest.omit ?? []) {
    if (PROTECTED.some((required) => isUnder(required, path))) {
      findings.push(error('OMIT_PROTECTED', `omit cannot remove ${path}: every vault needs _brain/config.json and AGENTS.md.`, { field: 'omit' }));
      continue;
    }
    const before = result.files.size + inherited.length;
    for (const file of [...result.files.keys()]) if (isUnder(file, path)) result.files.delete(file);
    inherited = inherited.filter((zone) => lower(zone.folder) !== lower(path));
    if (result.files.size + inherited.length === before) {
      findings.push(error('OMIT_UNKNOWN', `omit names ${path}, which the base template "${manifest.extends}" does not contain.`, { field: 'omit' }));
    } else result.omitted.push(path);
  }

  const own = listTemplateFiles(location.filesRoot, location.shipped ? null : location.dir);
  findings.push(...own.findings);
  for (const [path, source] of own.files) setFile(result.files, path, source);
  result.ownFiles = own.files.size;

  const ownZones = manifest.zones.map((zone) => ({ ...zone, from: manifest.id }));
  const redefined = new Set(ownZones.map((zone) => lower(zone.folder)));
  // Own zones first (they are what the template is about), then what the base still provides.
  result.zones = [...ownZones, ...inherited.filter((zone) => !redefined.has(lower(zone.folder)))];
  result.chain.push({ id: manifest.id, version: manifest.version });

  const roleOwners = new Map();
  for (const zone of result.zones) {
    for (const role of zone.roles ?? []) {
      // An inherited zone loses a role the template gives to one of its own zones.
      if (roleOwners.has(role)) zone.roles = zone.roles.filter((name) => name !== role);
      else roleOwners.set(role, zone.folder);
    }
  }
  return result;
}

/**
 * Composes a template named by shipped id or folder. Throws only when the reference itself
 * cannot be resolved; every problem inside the template is in `findings`.
 */
export function composeTemplate(reference, options = {}) {
  return composeLocated(locateTemplate(reference, options), 0, []);
}

/** Top-level folders of the composed vault, without Cairn's and Obsidian's own. */
export function topLevelFolders(files) {
  const folders = new Set();
  for (const path of files.keys()) {
    const [top, ...rest] = path.split('/');
    if (rest.length > 0 && top !== '_brain' && top !== '.obsidian') folders.add(top);
  }
  return [...folders].sort();
}

/** Findings about the composed result as a whole: required files, zones against folders. */
export function checkComposition(composed) {
  const findings = [];
  const paths = [...composed.files.keys()].map(lower);
  for (const required of ['_brain/config.json', 'AGENTS.md']) {
    if (!paths.includes(lower(required))) findings.push(error('MISSING_REQUIRED_FILE', `The composed vault has no ${required}.`, { path: required }));
  }
  const folders = topLevelFolders(composed.files);
  const zoneFolders = new Set(composed.zones.map((zone) => zone.folder));
  for (const zone of composed.zones) {
    if (!folders.includes(zone.folder)) {
      findings.push(error('ZONE_FOLDER_MISSING', `Zone ${zone.folder} has no file in the composed vault; give it at least an index note.`, { path: zone.folder }));
    }
  }
  for (const folder of folders) {
    if (!zoneFolders.has(folder)) {
      findings.push(error('FOLDER_NOT_A_ZONE', `Folder ${folder}/ is copied but no zone declares it; declare it, or omit it.`, { path: folder }));
    }
  }
  return findings;
}
