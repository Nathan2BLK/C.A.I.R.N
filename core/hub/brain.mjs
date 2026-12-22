import { existsSync, readFileSync, statSync } from 'node:fs';
import { loadNodeSqlite } from '../node-sqlite.mjs';
import { basename, join, relative, resolve } from 'node:path';
import { BRAIN_SCHEMA_VERSION, loadVaultConfig } from '../brain/config.mjs';
import { parseNote } from '../brain/frontmatter.mjs';
import { isRed } from '../brain/labels.mjs';
import {
  classificationAllowed, getBrainNote, isEligibleNote, searchBrain,
} from '../brain/retrieval.mjs';
import { FOREIGN_NOTICE, foreignProps, legacyProfile, listForeignNotes, readForeignNote } from '../brain/foreign.mjs';
import { validateNote } from '../brain/validate.mjs';
import { isRawLayerFile, listNotes } from '../brain/vault.mjs';
import { HubError } from './util.mjs';
import { plural } from '../plural.mjs';
import { parseJson } from '../fs/json.mjs';

const MAX_LISTED = 100;
const listValue = (value) => (Array.isArray(value) ? value.map(String) : value ? [String(value)] : []);
// Whether a note crosses into another brain: unlike the own vault (any privacy or classification,
// gated only by the showRestricted preference), a foreign brain never shows privacy:red, and only
// public/internal classifications cross the boundary (same ceiling as MCP's readTarget).
const foreignVisible = (props, audience) => !audience
  || (!isRed(props) && classificationAllowed(props?.classification ?? null, audience));

// Same exclusions as `cairn brain lint` and the index (journal, templates, log are not knowledge notes).
const notLinted = (path, props) => isRawLayerFile(path, props) || /^(templates\/|journal\/|log\.md$)/i.test(path);

/**
 * One pass over the vault: eligible notes (title, type, summary, updated, privacy, classification, topics),
 * typed notes the index leaves out (raw layer), and lint findings. No body text is kept.
 * `audience` scans someone else's brain read-only: notes that fail the classification/privacy ceiling
 * are left out entirely (not counted, not listed, no finding), the same as they would be over MCP.
 */
export function scanBrain(vault, { audience = null, foreign = null } = {}) {
  if (foreign) return scanForeignBrain(vault, { audience, foreign });
  const started = Date.now();
  let config;
  let configError = null;
  try {
    config = loadVaultConfig(vault);
  } catch (error) {
    configError = error.message;
    config = { vault_id: null, owner: 'unknown', schema_version: null };
  }
  const notes = [];
  const skipped = [];
  const findings = [];
  if (configError) findings.push({ code: 'VAULT_CONFIG_UNREADABLE', severity: 'error', field: 'config', path: '_brain/config.json' });
  else if (config.schema_version > BRAIN_SCHEMA_VERSION) findings.push({ code: 'VAULT_NEWER', severity: 'warning', field: 'schema_version' });
  else if (config.schema_version !== BRAIN_SCHEMA_VERSION || !existsSync(join(vault, '_brain', 'config.json'))) {
    findings.push({ code: 'VAULT_NOT_V2', severity: 'warning', field: 'schema_version' });
  }
  let files = 0;
  const legacy = legacyProfile(vault);
  for (const file of listNotes(vault)) {
    files += 1;
    const path = relative(vault, file).replaceAll('\\', '/');
    let parsed = parseNote(readFileSync(file, 'utf8'));
    // An adopted brain: a note from before Cairn is read best effort and said once, as a warning.
    const old = legacy && !parsed.props?.id && !notLinted(path, parsed.props);
    if (old) parsed = { ...parsed, props: foreignProps(path, parsed, legacy) };
    const { props } = parsed;
    if (isEligibleNote(path, props) && !foreignVisible(props, audience)) continue;
    if (old) findings.push({ code: 'LEGACY_NOTE', severity: 'warning', field: 'frontmatter', path });
    else if (!notLinted(path, props)) {
      for (const error of parsed.errors ?? []) findings.push({ code: error, severity: 'error', field: 'frontmatter', path });
      for (const finding of validateNote(props)) findings.push({ ...finding, path });
    }
    if (isEligibleNote(path, props)) {
      notes.push({
        path,
        title: String(props.title ?? parsed.body.match(/^#\s+(.+)$/m)?.[1] ?? path.split('/').at(-1).replace(/\.md$/i, '')),
        type: String(props.type),
        summary: String(props.summary ?? ''),
        updated: String(props.updated ?? statSync(file).mtime.toISOString().slice(0, 10)),
        privacy: props.privacy ?? null,
        classification: props.classification ?? null,
        topics: listValue(props.topics).map((topic) => topic.replace(/^\[\[|\]\]$/g, '')),
      });
    } else if (!audience && props.type && !/^(journal\/|templates\/|log\.md$)/i.test(path)) {
      skipped.push({ path, type: String(props.type) });
    }
  }
  return {
    vault: { id: config.vault_id, owner: config.owner, displayName: config.display_name ?? null, schemaVersion: config.schema_version, configError },
    files,
    notes,
    skipped,
    lint: {
      errors: findings.filter(({ severity }) => severity === 'error').length,
      warnings: findings.filter(({ severity }) => severity !== 'error').length,
      findings,
    },
    scannedAt: new Date().toISOString(),
    scanMs: Date.now() - started,
  };
}

/**
 * A foreign brain (not Cairn-native): every page with best-effort properties, nothing linted (its format is
 * not Cairn's), pages above the audience's ceiling left out like any cross-brain read.
 */
function scanForeignBrain(vault, { audience, foreign }) {
  const started = Date.now();
  const notes = [];
  let files = 0;
  for (const file of listForeignNotes(vault)) {
    files += 1;
    let note;
    try {
      note = readForeignNote(vault, file, foreign);
    } catch {
      continue;
    }
    const { path, parsed: { props } } = note;
    if (isRed(props) || !foreignVisible(props, audience)) continue;
    notes.push({
      path,
      title: props.title,
      type: String(props.type),
      summary: props.summary,
      updated: String(props.updated ?? statSync(file).mtime.toISOString().slice(0, 10)),
      privacy: props.privacy,
      classification: props.classification,
      topics: listValue(props.topics).map((topic) => topic.replace(/^\[\[|\]\]$/g, '')),
    });
  }
  return {
    vault: { id: null, owner: 'unknown', displayName: null, schemaVersion: null, configError: null, foreign: true },
    files,
    notes,
    skipped: [],
    lint: { errors: 0, warnings: 0, findings: [] },
    scannedAt: new Date().toISOString(),
    scanMs: Date.now() - started,
  };
}

/** Notes the screen may show: privacy red is hidden unless `showRestricted`; the hidden count is returned. */
export function visibleNotes(scan, showRestricted) {
  if (showRestricted) return { notes: scan.notes, hidden: 0 };
  const notes = scan.notes.filter((note) => !isRed(note));
  return { notes, hidden: scan.notes.length - notes.length };
}

export const hiddenNote = (count) => `${plural(count, 'restricted note')} (privacy: red) hidden; set showRestricted in the hub settings to show them`;

export function brainContextView(scan, showRestricted) {
  const { notes, hidden } = visibleNotes(scan, showRestricted);
  const counts = {};
  const topics = new Map();
  for (const note of notes) {
    counts[note.type] = (counts[note.type] ?? 0) + 1;
    for (const topic of note.topics) topics.set(topic, (topics.get(topic) ?? 0) + 1);
  }
  return {
    hidden,
    data: {
      vault: scan.vault,
      notes: notes.length,
      counts: Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))),
      topTopics: [...topics].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(([topic, count]) => ({ topic, count })),
      recent: recentNotes(notes, 10),
      scannedAt: scan.scannedAt,
    },
  };
}

export function recentNotes(notes, limit) {
  return [...notes].sort((a, b) => b.updated.localeCompare(a.updated) || a.path.localeCompare(b.path)).slice(0, limit)
    .map(({ title, type, summary, path, updated }) => ({ title, type, summary, path, updated }));
}

function sqliteCount(file) {
  try {
    const { DatabaseSync } = loadNodeSqlite();
    const database = new DatabaseSync(file, { readOnly: true });
    try {
      return database.prepare('SELECT COUNT(*) AS count FROM note_index').get().count;
    } finally {
      database.close();
    }
  } catch {
    return null;
  }
}

/** Index cache stats read from disk (no rebuild). */
export function indexStats(vault) {
  const cache = join(vault, '_brain', 'cache');
  const sqlite = join(cache, 'index.sqlite');
  const json = join(cache, 'index.json');
  if (existsSync(sqlite)) {
    const times = [sqlite, `${sqlite}-wal`].filter(existsSync).map((file) => statSync(file).mtime.getTime());
    return { backend: 'sqlite', indexedNotes: sqliteCount(sqlite), lastIndexed: new Date(Math.max(...times)).toISOString() };
  }
  if (existsSync(json)) {
    let count = null;
    try {
      count = parseJson(readFileSync(json, 'utf8')).documents?.length ?? null;
    } catch {
      count = null;
    }
    return { backend: 'json', indexedNotes: count, lastIndexed: statSync(json).mtime.toISOString() };
  }
  return { backend: null, indexedNotes: 0, lastIndexed: null };
}

export function brainHealthView(scan, vault, showRestricted) {
  const { notes, hidden } = visibleNotes(scan, showRestricted);
  const messages = [];
  if (hidden) messages.push(hiddenNote(hidden));
  const red = new Set(scan.notes.filter(isRed).map(({ path }) => path));
  const findings = showRestricted ? scan.lint.findings : scan.lint.findings.filter((item) => !red.has(item.path));
  if (findings.length > MAX_LISTED) messages.push(`lint lists the first ${MAX_LISTED} of ${plural(findings.length, 'finding')}; run \`cairn brain lint --json\` for all`);
  if (scan.skipped.length > MAX_LISTED) messages.push(`skipped lists the first ${MAX_LISTED} of ${plural(scan.skipped.length, 'raw-layer note')}; run \`cairn brain index\` for all`);
  const index = indexStats(vault);
  if (index.indexedNotes === null) messages.push('the index cache exists but its note count could not be read');
  if (scan.vault?.foreign) messages.push(`this brain is foreign. ${FOREIGN_NOTICE} Each search reads every page.`);
  else if (!index.backend) messages.push('no search index yet; the first search builds it (or run `cairn brain index`)');
  return {
    notes: messages,
    data: {
      vault: scan.vault,
      files: scan.files,
      notes: { visible: notes.length, eligible: scan.notes.length, skippedRawLayer: scan.skipped.length, skipped: scan.skipped.slice(0, MAX_LISTED) },
      lint: { errors: scan.lint.errors, warnings: scan.lint.warnings, findings: findings.slice(0, MAX_LISTED) },
      index,
      scannedAt: scan.scannedAt,
      scanMs: scan.scanMs,
    },
  };
}

/** Is the note red, read from the file itself (labels.mjs)? A file that cannot be read counts as red. */
function frontmatterRed(vault, path) {
  try {
    return isRed(parseNote(readFileSync(join(vault, path), 'utf8')).props);
  } catch {
    return true;
  }
}

const SEARCH_POOL = 100;

/**
 * Search through the core index; red notes are dropped (privacy read from the note itself) and counted.
 * `audience` searches someone else's brain: nothing is ever written in the other brain's folder (with `indexHome`,
 * the hub's, its index is kept in the Cairn home instead) and the classification ceiling applies, same as MCP's cross-brain search.
 * showRestricted is a preference about the user's own vault, so it never applies to a foreign brain.
 */
export async function brainSearchView(vault, {
  q, type, limit, audience = null, readOnly = false, foreign = null, indexHome = null, strategy = null,
}, showRestricted) {
  const effectiveShowRestricted = audience ? false : showRestricted;
  const results = await searchBrain(vault, q, {
    type: type || null, limit: effectiveShowRestricted ? limit : SEARCH_POOL, audience, readOnly, foreign, ...(indexHome ? { indexHome } : {}), ...(strategy ? { strategy } : {}), ...(foreign ? { mcp: true } : {}),
  });
  if (foreign) return { hidden: 0, results: results.slice(0, limit) };
  if (effectiveShowRestricted) return { hidden: 0, results };
  const visible = results.filter((result) => !frontmatterRed(vault, result.path));
  return { hidden: results.length - visible.length, results: visible.slice(0, limit) };
}

/**
 * "Open in Obsidian" link for a note: obsidian://open?vault=<vault folder name>&file=<path without .md>,
 * both URL-encoded. Obsidian names a vault after its folder, so the folder name is the vault name.
 */
export function obsidianUri(vault, path) {
  if (!vault || !path) return null;
  const name = basename(resolve(vault));
  const file = String(path).replaceAll('\\', '/').replace(/\.md$/i, '');
  return `obsidian://open?vault=${encodeURIComponent(name)}&file=${encodeURIComponent(file)}`;
}

/**
 * `audience` reads someone else's brain: always applies the mcp-style privacy gate plus the
 * classification ceiling, and the "restricted, set showRestricted to open it" hint only makes sense
 * for the user's own vault, so it is skipped (an excluded note simply reads as not found).
 */
export function brainNoteView(vault, { path, mode, section }, showRestricted, audience = null, foreign = null) {
  if (audience || foreign) return getBrainNote(vault, path, mode, section, { mcp: true, audience, foreign });
  try {
    return getBrainNote(vault, path, mode, section, { mcp: !showRestricted });
  } catch (error) {
    if (!showRestricted && /^Note not found/.test(error.message)) {
      try {
        getBrainNote(vault, path, 'summary', '', { mcp: false });
      } catch {
        throw error;
      }
      throw new HubError(403, 'restricted', 'This note is restricted (privacy: red); set showRestricted in the hub settings to open it.');
    }
    throw error;
  }
}
