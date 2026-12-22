// Foreign brains: a folder of Markdown pages that does not follow Cairn's brain format (no _brain folder,
// unknown or missing note types, no card), for example a team wiki kept in another knowledge format with
// its own ingestion pages. Cairn can still register it, search it and let agents read it, with limits that
// are said everywhere it shows (registry list, hub, doctor, search ladder):
//   - read-only, always: Cairn never writes a note, a card, an index or a cache into it;
//   - best-effort parsing: any front matter is kept, the title comes from `title`, the first heading or the
//     file name, the summary from `summary`, `description` or the first paragraph, the type from `type` or
//     `page`; nothing is validated;
//   - no index: every search reads every page (bounded by MAX_FOREIGN_FILES), so it is slower on big brains;
//   - privacy fails closed: a page without labels takes the brain's declared defaults, red and confidential
//     until the owner declares less, and a page's own label only counts when it is stricter.
// This is the permissive side of the brain-format axis: a brain adapter (brain-adapters/) translates a
// known format note by note; the foreign mode reads an unknown one as it is, without translating it.
import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, relative } from 'node:path';
import { parseNote } from './frontmatter.mjs';
import { LABEL_KEYS, strictest } from './labels.mjs';
import { isRawLayerFile, listNotes } from './vault.mjs';
import { parseJson } from '../fs/json.mjs';

export const BRAIN_FORMATS = ['cairn', 'foreign'];
export const CLASSIFICATIONS = ['public', 'internal', 'confidential', 'restricted'];
const PRIVACY = ['green', 'orange', 'red'];
export const FOREIGN_DEFAULTS = Object.freeze({ privacy: 'red', classification: 'confidential' });
export const FOREIGN_NOTICE = 'Not Cairn-native: read-only, best-effort parsing, no index, limited support.';
export const MAX_FOREIGN_FILES = 20000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SKIPPED = new Set(['node_modules', '_brain']);
const MARKDOWN = new Set(['.md', '.markdown']);

export const isForeign = (brain) => brain?.format === 'foreign';

// The adaptation of a foreign brain (adaptation.mjs): which of its own front matter fields hold what Cairn
// calls title, summary, type, tags and updated. It lives in the brains registry, never in the brain. Labels are
// not in the list on purpose: a map must never be a way to lower the privacy of a page.
export const ADAPTATION_SCHEMA = 'cairn.brain-adaptation/1';
export const ADAPTED_ROLES = Object.freeze(['title', 'summary', 'type', 'tags', 'updated']);
export const FIELD_NAME = /^[A-Za-z_][\w-]{0,63}$/;

/**
 * A stored adaptation, cleaned: { schema, format, level, fields, owner }. Anything unknown or malformed is
 * dropped (the page is then read with the defaults), so a hand-edited registry never breaks reading.
 * `owner` lists the roles a person set, which a new measure keeps. null when there is nothing to keep, or when
 * a newer Cairn wrote another version of it.
 */
export function normalizeAdaptation(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.schema !== ADAPTATION_SCHEMA) return null;
  const given = raw.fields && typeof raw.fields === 'object' && !Array.isArray(raw.fields) ? raw.fields : {};
  const fields = {};
  for (const role of ADAPTED_ROLES) {
    const name = Object.hasOwn(given, role) ? given[role] : null;
    if (typeof name === 'string' && FIELD_NAME.test(name) && !Object.hasOwn(LABEL_KEYS, name)) fields[role] = name;
  }
  const word = (value, fallback) => (typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value) ? value : fallback);
  const owner = ADAPTED_ROLES.filter((role) => Array.isArray(raw.owner) && raw.owner.includes(role));
  return { schema: ADAPTATION_SCHEMA, format: word(raw.format, 'markdown'), level: word(raw.level, 'partial'), fields, ...(owner.length ? { owner } : {}) };
}

/**
 * What a foreign brain's pages are taken to be when they say nothing: the brain's declared privacy ceiling
 * and classification, red and confidential when undeclared (fail closed). null for a Cairn brain.
 */
export function foreignProfile(brain) {
  if (!isForeign(brain)) return null;
  const fields = normalizeAdaptation(brain.adaptation)?.fields;
  return {
    privacy: PRIVACY.includes(brain.privacyCeiling) ? brain.privacyCeiling : FOREIGN_DEFAULTS.privacy,
    classification: CLASSIFICATIONS.includes(brain.classification) ? brain.classification : FOREIGN_DEFAULTS.classification,
    ...(fields && Object.keys(fields).length ? { fields } : {}),
  };
}

/** True when nothing of this foreign brain can reach an agent yet (its defaults were never declared). */
export function foreignIsClosed(profile) {
  return Boolean(profile) && (profile.privacy === 'red' || !['public', 'internal'].includes(profile.classification));
}

/** Markdown files of a foreign brain: hidden folders, node_modules, links and very large files are left out. */
export function* listForeignNotes(root, { max = MAX_FOREIGN_FILES } = {}) {
  let count = 0;
  function* walk(directory) {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (count >= max) return;
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name)) yield* walk(path);
      } else if (entry.isFile() && MARKDOWN.has(extname(entry.name).toLowerCase())) {
        try {
          if (lstatSync(path).size > MAX_FILE_BYTES) continue;
        } catch {
          continue;
        }
        count += 1;
        yield path;
      }
    }
  }
  yield* walk(root);
}

// A page's own label counts only when stricter; one Cairn cannot read (`RED`, a list, a typo) counts as the
// strictest level (labels.mjs), never as absent.
const stricter = (list, own, floor) => strictest(list, own, floor);
const listOf = (value) => (Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value])
  .filter((item) => item !== null && typeof item !== 'object').map(String);

function firstParagraph(body) {
  for (const block of body.split(/\n\s*\n/)) {
    const text = block.split('\n').filter((line) => !/^\s*(#|>|\||```|<!--|---)/.test(line)).join(' ').trim();
    if (text) return text.replace(/\s+/g, ' ').slice(0, 240);
  }
  return '';
}

/**
 * Best-effort Cairn properties for a foreign page. Every property it has is kept (structure queries still
 * work on them); title, type, summary, tags, privacy and classification are filled in as described above.
 */
export function foreignProps(path, parsed, profile) {
  const props = { ...parsed.props };
  // A field named by the brain's adaptation comes first, on the pages that have it; the usual names follow.
  const adapted = (role) => {
    const name = profile.fields?.[role];
    const value = name && Object.hasOwn(props, name) ? listOf(props[name])[0]?.trim() : null;
    return value || null;
  };
  const ownType = typeof props.type === 'string' && props.type.trim() ? props.type.trim() : null;
  const updated = adapted('updated');
  const tagField = profile.fields?.tags;
  return {
    ...props,
    ...(updated ? { updated } : {}),
    type: adapted('type') ?? ownType ?? 'page',
    title: String(adapted('title') ?? props.title ?? parsed.body.match(/^#\s+(.+)$/m)?.[1] ?? basename(path, extname(path))),
    summary: String(adapted('summary') ?? props.summary ?? props.description ?? props.abstract ?? firstParagraph(parsed.body)),
    tags: [...listOf(props.tags), ...listOf(props.keywords), ...listOf(props.labels), ...listOf(props.categories),
      ...(tagField && Object.hasOwn(props, tagField) ? listOf(props[tagField]) : [])],
    privacy: stricter(PRIVACY, props.privacy, profile.privacy),
    classification: stricter(CLASSIFICATIONS, props.classification, profile.classification),
  };
}

/** Read one foreign page: { path, parsed } with best-effort properties in parsed.props. */
export function readForeignNote(root, file, profile, text = readFileSync(file, 'utf8')) {
  const path = relative(root, file).replaceAll('\\', '/');
  const parsed = parseNote(text);
  return { file, path, parsed: { ...parsed, props: foreignProps(path, parsed, profile) } };
}

/**
 * Does this folder follow Cairn's brain format? `cairn` when it has a _brain folder (config or card), or
 * when most of its notes carry a type and a summary, or when it has no note yet; `foreign` otherwise. Reads at most `sample` notes.
 */
export function detectBrainFormat(root, { sample = 200 } = {}) {
  const has = (name) => {
    try {
      return statSync(join(root, '_brain', name)).isFile();
    } catch {
      return false;
    }
  };
  if (has('config.json') || has('card.json')) return { format: 'cairn', notes: null, typed: null, reason: 'it has a _brain folder' };
  let notes = 0;
  let typed = 0;
  for (const file of listNotes(root)) {
    if (notes >= sample) break;
    const path = relative(root, file).replaceAll('\\', '/');
    let props;
    try {
      props = parseNote(readFileSync(file, 'utf8')).props;
    } catch {
      continue;
    }
    if (isRawLayerFile(path, props)) continue;
    notes += 1;
    if (props.type && props.summary) typed += 1;
  }
  // An empty folder (or one without notes yet) is a brain to start: Cairn's format.
  if (!notes) return { format: 'cairn', notes, typed, reason: 'it has no note yet' };
  if (typed / notes >= 0.6) return { format: 'cairn', notes, typed, reason: `${typed} of ${notes} notes follow Cairn's note format` };
  return {
    format: 'foreign',
    notes,
    typed,
    reason: `only ${typed} of ${notes} sampled notes have a Cairn type and summary, and it has no _brain folder`,
  };
}

/**
 * An adopted brain (`cairn brain adopt`: _brain/config.json says `conformance: "tolerant"`): notes written
 * before Cairn (no Cairn id) are read like a foreign brain's pages, with the defaults declared at adoption
 * (`legacy`: { privacy, classification }), red and confidential when none were (fail closed). null otherwise.
 */
export function legacyProfile(vault) {
  let config;
  try { config = parseJson(readFileSync(join(vault, '_brain', 'config.json'), 'utf8')); } catch { return null; }
  if (config?.conformance !== 'tolerant') return null;
  const legacy = config.legacy && typeof config.legacy === 'object' ? config.legacy : {};
  // The field map the brain had while it was foreign, carried over by adopt.
  const fields = normalizeAdaptation({ schema: ADAPTATION_SCHEMA, fields: legacy.fields }).fields;
  return {
    privacy: PRIVACY.includes(legacy.privacy) ? legacy.privacy : FOREIGN_DEFAULTS.privacy,
    classification: CLASSIFICATIONS.includes(legacy.classification) ? legacy.classification : FOREIGN_DEFAULTS.classification,
    ...(Object.keys(fields).length ? { fields } : {}),
  };
}
