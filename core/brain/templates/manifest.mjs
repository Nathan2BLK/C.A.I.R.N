// The brain template manifest (`template.json`): shape, and the checks every manifest must pass.
// A brain template is a folder: this manifest plus `files/`, the files copied into a new vault.
// The schema is versioned and closed (an unknown field is refused), because the same gate will
// later apply to templates that come from packs: what Cairn does not understand, it does not accept.
import { DEFAULT_ROLES } from '../config.mjs';
import { PALETTE } from '../obsidian/generate.mjs';
import { NOTE_TYPES } from '../validate.mjs';

export const TEMPLATE_SCHEMA = 'cairn.brain-template/1';
export const TEMPLATE_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
export const CLASSIFICATIONS = Object.freeze(['public', 'internal', 'confidential', 'restricted']);
export const PRIVACY_LEVELS = Object.freeze(['green', 'orange', 'red']);

const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const TOP_LEVEL = new Set(['schema', 'id', 'title', 'description', 'version', 'extends', 'omit', 'scope', 'zones']);
const ZONE_FIELDS = new Set(['folder', 'title', 'purpose', 'colour', 'defaults', 'types', 'vocabulary', 'roles']);
// Names Windows refuses whatever the extension (the owner's vault lives on NTFS).
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
// Folders a zone can never be: Cairn's own state, Obsidian's settings, git.
const RESERVED_FOLDERS = new Set(['_brain', '.obsidian', '.git', 'node_modules']);

export const error = (code, message, extra = {}) => ({ code, severity: 'error', message, ...extra });

/** One file or folder name that is valid on NTFS, macOS and Linux alike. */
export function isPortableName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 120
    && !/[<>:"/\\|?*\x00-\x1f]/.test(name)
    && !/[. ]$/.test(name) && !/^ /.test(name)
    && name !== '.' && name !== '..'
    && !WINDOWS_RESERVED.test(name);
}

/** A vault-relative path with forward slashes that cannot leave the vault. */
export function isSafeRelativePath(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 400
    && !path.startsWith('/') && !/^[A-Za-z]:/.test(path)
    && path.split('/').every(isPortableName);
}

const isLine = (value, max) => typeof value === 'string' && value.trim() === value
  && value.length > 0 && value.length <= max && !/[\r\n]/.test(value);

function checkZone(zone, index, seen, roleOwners) {
  const findings = [];
  const where = `zones[${index}]`;
  if (!zone || typeof zone !== 'object' || Array.isArray(zone)) {
    return [error('ZONE_SHAPE', `${where} must be an object.`, { field: where })];
  }
  const label = typeof zone.folder === 'string' ? zone.folder : where;
  for (const key of Object.keys(zone)) {
    if (!ZONE_FIELDS.has(key)) findings.push(error('UNKNOWN_FIELD', `${label}: unknown zone field "${key}".`, { field: `${where}.${key}` }));
  }
  if (!isPortableName(zone.folder) || zone.folder.startsWith('.') || RESERVED_FOLDERS.has(String(zone.folder).toLowerCase())) {
    findings.push(error('ZONE_FOLDER', `${label}: folder must be one top-level folder name that is valid on Windows and is not reserved (_brain, .obsidian, .git).`, { field: `${where}.folder` }));
  } else {
    // NTFS is case-insensitive: "Health" and "health" are the same folder there.
    const key = zone.folder.toLowerCase();
    if (seen.has(key)) findings.push(error('ZONE_DUPLICATE', `${label}: folder is declared twice (names differing only by case count as the same folder).`, { field: `${where}.folder` }));
    seen.add(key);
  }
  if (!isLine(zone.title, 60)) findings.push(error('ZONE_TITLE', `${label}: title must be one line of 1 to 60 characters.`, { field: `${where}.title` }));
  if (!isLine(zone.purpose, 200)) findings.push(error('ZONE_PURPOSE', `${label}: purpose must be one line of 1 to 200 characters.`, { field: `${where}.purpose` }));
  if (typeof zone.colour !== 'string' || !Object.hasOwn(PALETTE, zone.colour)) {
    findings.push(error('ZONE_COLOUR', `${label}: colour must be one of ${Object.keys(PALETTE).join(', ')}.`, { field: `${where}.colour` }));
  }
  if (zone.defaults !== undefined) {
    const defaults = zone.defaults;
    if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)
      || Object.keys(defaults).some((key) => key !== 'classification' && key !== 'privacy')) {
      findings.push(error('ZONE_DEFAULTS', `${label}: defaults accepts only classification and privacy.`, { field: `${where}.defaults` }));
    } else {
      if (defaults.classification !== undefined && !CLASSIFICATIONS.includes(defaults.classification)) {
        findings.push(error('ZONE_DEFAULTS', `${label}: defaults.classification must be one of ${CLASSIFICATIONS.join(', ')}.`, { field: `${where}.defaults.classification` }));
      }
      if (defaults.privacy !== undefined && !PRIVACY_LEVELS.includes(defaults.privacy)) {
        findings.push(error('ZONE_DEFAULTS', `${label}: defaults.privacy must be one of ${PRIVACY_LEVELS.join(', ')}.`, { field: `${where}.defaults.privacy` }));
      }
    }
  }
  if (zone.types !== undefined && (!Array.isArray(zone.types) || zone.types.some((type) => !NOTE_TYPES.includes(type)))) {
    findings.push(error('ZONE_TYPES', `${label}: types must list existing note types (${NOTE_TYPES.join(', ')}).`, { field: `${where}.types` }));
  }
  if (zone.vocabulary !== undefined && (!Array.isArray(zone.vocabulary) || zone.vocabulary.length > 24
    || zone.vocabulary.some((word) => !isLine(word, 40)))) {
    findings.push(error('ZONE_VOCABULARY', `${label}: vocabulary must be at most 24 short routing words or phrases.`, { field: `${where}.vocabulary` }));
  }
  if (zone.roles !== undefined) {
    if (!Array.isArray(zone.roles) || zone.roles.some((role) => !Object.hasOwn(DEFAULT_ROLES, role))) {
      findings.push(error('ZONE_ROLES', `${label}: roles must list vault roles (${Object.keys(DEFAULT_ROLES).join(', ')}).`, { field: `${where}.roles` }));
    } else {
      for (const role of zone.roles) {
        if (roleOwners.has(role)) findings.push(error('ZONE_ROLES', `${label}: role "${role}" is already given to ${roleOwners.get(role)}.`, { field: `${where}.roles` }));
        roleOwners.set(role, label);
      }
    }
  }
  return findings;
}

/**
 * Shape findings for a parsed manifest. Pure: reads no file.
 * @returns {Array<{code: string, severity: 'error', message: string, field?: string}>}
 */
export function checkManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return [error('MANIFEST_SHAPE', 'template.json must be a JSON object.')];
  }
  const findings = [];
  for (const key of Object.keys(manifest)) {
    if (!TOP_LEVEL.has(key)) findings.push(error('UNKNOWN_FIELD', `Unknown manifest field "${key}".`, { field: key }));
  }
  if (manifest.schema !== TEMPLATE_SCHEMA) findings.push(error('MANIFEST_SCHEMA', `schema must be "${TEMPLATE_SCHEMA}".`, { field: 'schema' }));
  if (typeof manifest.id !== 'string' || !TEMPLATE_ID_PATTERN.test(manifest.id)) {
    findings.push(error('MANIFEST_ID', 'id must be lowercase letters, digits and dashes, starting with a letter (at most 40 characters).', { field: 'id' }));
  }
  if (!isLine(manifest.title, 80)) findings.push(error('MANIFEST_TITLE', 'title must be one line of 1 to 80 characters.', { field: 'title' }));
  if (!isLine(manifest.description, 300)) findings.push(error('MANIFEST_DESCRIPTION', 'description must be one line of 1 to 300 characters.', { field: 'description' }));
  if (typeof manifest.version !== 'string' || !VERSION_PATTERN.test(manifest.version)) {
    findings.push(error('MANIFEST_VERSION', 'version must be x.y.z.', { field: 'version' }));
  }
  if (manifest.scope !== undefined && !isLine(manifest.scope, 300)) {
    findings.push(error('MANIFEST_SCOPE', 'scope must be one sentence of at most 300 characters.', { field: 'scope' }));
  }
  if (manifest.extends !== undefined && (typeof manifest.extends !== 'string' || !TEMPLATE_ID_PATTERN.test(manifest.extends))) {
    findings.push(error('MANIFEST_EXTENDS', 'extends must be the id of a template shipped with Cairn.', { field: 'extends' }));
  }
  if (manifest.extends !== undefined && manifest.extends === manifest.id) {
    findings.push(error('MANIFEST_EXTENDS', 'A template cannot extend itself.', { field: 'extends' }));
  }
  if (manifest.omit !== undefined) {
    if (manifest.extends === undefined) findings.push(error('MANIFEST_OMIT', 'omit only makes sense with extends: it removes paths of the base template.', { field: 'omit' }));
    if (!Array.isArray(manifest.omit)) findings.push(error('MANIFEST_OMIT', 'omit must be a list of vault-relative paths.', { field: 'omit' }));
    else {
      for (const path of manifest.omit) {
        if (!isSafeRelativePath(path)) findings.push(error('PATH_ESCAPE', `omit entry ${JSON.stringify(path)} is not a vault-relative path (forward slashes, no "..", no drive or root).`, { field: 'omit' }));
      }
    }
  }
  if (!Array.isArray(manifest.zones)) {
    findings.push(error('MANIFEST_ZONES', 'zones must be a list (it may be empty when the template extends another).', { field: 'zones' }));
  } else {
    if (manifest.zones.length === 0 && manifest.extends === undefined) {
      findings.push(error('MANIFEST_ZONES', 'A template that extends nothing must declare at least one zone.', { field: 'zones' }));
    }
    const seen = new Set();
    const roleOwners = new Map();
    manifest.zones.forEach((zone, index) => findings.push(...checkZone(zone, index, seen, roleOwners)));
  }
  return findings;
}
