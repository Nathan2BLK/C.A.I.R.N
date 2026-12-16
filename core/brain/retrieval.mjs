import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import { loadVaultConfig } from './config.mjs';
import { parseNote } from './frontmatter.mjs';
import { CLASSIFICATION_LEVELS, classificationOf, isRed, privacyOf, readLabel } from './labels.mjs';
import { loadNodeSqlite } from '../node-sqlite.mjs';
import { glossaryExpansions, loadGlossary } from './glossary.mjs';
import { watchVaultChanges } from './index-watch.mjs';
import { enabledIndexProviders, fuseRanks } from './providers.mjs';
import {
  contentTerms, fold, hasNoSpaceScript, noSpaceRuns, stem, tokenize, trigrams,
} from './text.mjs';
import { isListedNotePath, isRawLayerFile, listNotes } from './vault.mjs';
import { foreignProps, legacyProfile, listForeignNotes, readForeignNote } from './foreign.mjs';
import { parseJson } from '../fs/json.mjs';

const CACHE_DIRECTORY = join('_brain', 'cache');
const SQLITE_INDEX = 'index.sqlite';
const JSON_INDEX = 'index.json';
const JSON_SCHEMA_VERSION = 3;
// Bumped when the SQLite tables change shape; an index of another version is rebuilt, never migrated.
const SQLITE_SCHEMA_VERSION = '2';
// Up to this many notes every note is scored (exact, typo-tolerant, a few milliseconds). Above it, FTS5
// picks the candidates by BM25 first and only those are scored, so a search stays fast on a large brain.
export const SCAN_MAX_NOTES = 2_000;
const FTS_CANDIDATES = 200;
const BM25_WEIGHTS = '8.0, 6.0, 4.0, 1.0';
const TRIGRAM_MODES = new Set(['auto', 'on', 'off']);
const FIELD_WEIGHTS = { title: 8, summary: 6, tags: 4, body: 1 };
// A note whose status says it no longer holds is still found, but ranked below current notes on the same
// words: an outdated passage misleads more than no passage at all (HoH benchmark, ACL 2025: one outdated
// passage made a 70B model answer wrongly 83 % of the time against 29 % with no retrieval).
export const RETIRED_STATUSES = new Set(['superseded', 'deprecated', 'archived', 'obsolete']);
const RETIRED_FACTOR = 0.35;
// A file hashed this soon after its last modification may change again within the same mtime tick
// (coarse clocks on FAT, SMB or sync clients): it is re-hashed on the next refresh instead of trusted.
const RACY_WINDOW_MS = 2_000;
const MISSING = new Set(['ENOENT', 'ENOTDIR']);
// Change trackers of long-lived processes (MCP server), keyed by resolved vault path.
const trackers = new Map();

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function toRelative(vault, file) {
  return relative(vault, file).replaceAll('\\', '/');
}

function titleFor(path, body, props) {
  return String(props.title ?? body.match(/^#\s+(.+)$/m)?.[1] ?? basename(path, extname(path)));
}

/** One front matter value as a single string for an index column (a list joined), or null. */
function scalar(value) {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.flat(Infinity).map(String).join(', ');
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function listValue(value) {
  if (Array.isArray(value)) return value.map(String);
  return value ? [String(value)] : [];
}

// A template (Templates/ folder, or "{{...}}" placeholders where an id or title goes) is not a note: it would
// show as "{{title}}" on Home, in recent activity and in the brief.
export function isTemplateNote(path, props = {}) {
  const at = String(path).replaceAll('\\', '/');
  if (/^templates\//i.test(at)) return true;
  return [props.id, props.title].some((value) => typeof value === 'string' && /\{\{[^}]*\}\}/.test(value));
}

export function isEligibleNote(path, props) {
  return Boolean(props.type)
    && !isRawLayerFile(path, props)
    && !isTemplateNote(path, props)
    && !/^log\.md$/i.test(path.replaceAll('\\', '/'));
}

// Typed notes left out of the index are reported, so an exclusion rule cannot hide knowledge silently.
function isReportedSkip(path, type) {
  return Boolean(type) && !/^(journal\/|templates\/|log\.md$)/i.test(path);
}

function tokenCounts(value) {
  const counts = Object.create(null);
  for (const token of tokenize(value)) counts[token] = (counts[token] ?? 0) + 1;
  return counts;
}

// `foreign` (a profile from foreignProfile) reads a brain that does not follow Cairn's format: every page
// is a note, with best-effort properties and the brain's declared privacy and classification as a floor.
// `legacy` (an adopted brain's profile, see legacyProfile) reads a note without a Cairn id the same way.
function noteRecord(path, text, mtime, hash, foreign = null, legacy = null) {
  const raw = parseNote(text);
  if (!foreign && legacy && !raw.props?.id && !isRawLayerFile(path, raw.props) && !/^(templates\/|journal\/|log\.md$)/i.test(path)) foreign = legacy;
  const parsed = foreign ? { ...raw, props: foreignProps(path, raw, foreign) } : raw;
  const type = parsed.props.type ? String(parsed.props.type) : null;
  if (!foreign && !isEligibleNote(path, parsed.props)) return { record: null, type };
  const tags = [...listValue(parsed.props.tags), ...listValue(parsed.props.topics),
    ...listValue(parsed.props.systems), ...listValue(parsed.props.aliases)];
  const record = {
    path,
    id: parsed.props.id ?? path,
    type,
    title: titleFor(path, parsed.body, parsed.props),
    summary: String(parsed.props.summary ?? ''),
    tags: tags.join(' '),
    body: parsed.body,
    // Labels are stored as read by labels.mjs (one value, fail closed), the other columns as one string:
    // a list in front matter (`status: [a, b]`) cannot be bound to SQLite and used to abort the refresh.
    classification: classificationOf(parsed.props),
    privacy: privacyOf(parsed.props),
    visibility: scalar(parsed.props.visibility),
    sensitivity: scalar(parsed.props.sensitivity),
    status: scalar(parsed.props.status),
    updated: scalar(parsed.props.updated),
    topics: listValue(parsed.props.topics).map((topic) => topic.replace(/^\[\[|\]\]$/g, '')),
    ...structureOf(parsed.props, parsed.body),
    hash,
    mtime,
  };
  return { record, type };
}

const WIKILINK = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const STRUCTURE_SKIPPED = new Set(['summary', 'id']);
const MAX_PROPERTY_VALUES = 50;

/**
 * What structure queries read: every front matter property as a list of folded strings, and typed links.
 * A link's type is the property that holds it (`topics: [[Azure]]` is a `topics` link); a wikilink in the
 * body is a `mentions` link. Targets are folded note names, so a query matches whatever the case or accents.
 */
function structureOf(props, body) {
  const properties = {};
  const links = [];
  const seen = new Set();
  const addLink = (rel, target) => {
    const name = fold(target.trim());
    if (!name || seen.has(`${rel}\u0000${name}`)) return;
    seen.add(`${rel}\u0000${name}`);
    links.push({ rel, target: name });
  };
  for (const [key, value] of Object.entries(props)) {
    const name = key.toLowerCase();
    if (STRUCTURE_SKIPPED.has(name)) continue;
    const values = listValue(value).slice(0, MAX_PROPERTY_VALUES);
    for (const item of values) for (const match of item.matchAll(WIKILINK)) addLink(name, match[1]);
    properties[name] = values.map((item) => fold(item.replace(/^\[\[|\]\]$/g, '')).slice(0, 200));
  }
  for (const match of body.matchAll(WIKILINK)) addLink('mentions', match[1]);
  return { props: properties, links: links.slice(0, 500) };
}

// Notes read directly (brains searched without an index: read-only and foreign brains), kept between
// searches in a long-running process (the hub) and read again only when a file's size or mtime changed.
// A search across dozens of such brains used to read and parse every note of every brain each time.
// Bounded (a cached note with its token counts weighs ~10 KB): past RECORD_CACHE_MAX notes, the brains
// least recently searched are dropped first.
const RECORD_CACHE_MAX = 5_000;
const recordCache = new Map(); // key -> Map(file -> { size, mtimeMs, record })
let recordCacheSize = 0;

function cachedBrain(key) {
  const hit = recordCache.get(key);
  if (hit) {
    recordCache.delete(key); // most recent last
    recordCache.set(key, hit);
  }
  return hit ?? new Map();
}

function keepBrain(key, files) {
  recordCacheSize -= recordCache.get(key)?.size ?? 0;
  recordCache.delete(key);
  recordCache.set(key, files);
  recordCacheSize += files.size;
  for (const [other, entries] of recordCache) {
    if (recordCacheSize <= RECORD_CACHE_MAX || other === key) break;
    recordCache.delete(other);
    recordCacheSize -= entries.size;
  }
}

/** Test seam and memory valve: forget every note read directly. */
export function clearRecordCache() {
  recordCache.clear();
  recordCacheSize = 0;
}

/** Read every note directly, without the index: used for other brains and when the index is unusable. */
function collectRecords(vault, foreign = null) {
  const legacy = foreign ? null : legacyProfile(vault);
  const key = `${resolve(vault)}\u0000${foreign ? JSON.stringify(foreign) : ''}\u0000${legacy ? JSON.stringify(legacy) : ''}`;
  const before = cachedBrain(key);
  const after = new Map();
  const records = [];
  for (const file of foreign ? listForeignNotes(vault) : listNotes(vault)) {
    let stat;
    try { stat = statSync(file); } catch { continue; }
    let entry = before.get(file);
    if (!entry || entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs) {
      const contents = readFileSync(file);
      const { record } = noteRecord(toRelative(vault, file), contents.toString('utf8'), stat.mtimeMs, digest(contents), foreign, legacy);
      entry = { size: stat.size, mtimeMs: stat.mtimeMs, record };
    }
    after.set(file, entry);
    if (entry.record) records.push(entry.record);
  }
  keepBrain(key, after);
  return records;
}

function publicRecord(record, includePrivateLabels = false) {
  return {
    title: record.title,
    type: record.type,
    summary: record.summary,
    path: record.path,
    classification: record.classification,
    ...(includePrivateLabels ? {
      privacy: record.privacy ?? null,
      visibility: record.visibility ?? null,
    } : {}),
  };
}

let sqliteModule;
let trigramSupported = false;

function loadSqlite() {
  if (sqliteModule !== undefined) return sqliteModule;
  sqliteModule = null;
  try {
    const module = loadNodeSqlite();
    if (module) {
      const probe = new module.DatabaseSync(':memory:');
      probe.exec("CREATE VIRTUAL TABLE probe USING fts5(value, tokenize='unicode61')");
      try {
        probe.exec("CREATE VIRTUAL TABLE probe_trigram USING fts5(value, tokenize='trigram')");
        trigramSupported = true;
      } catch {
        // An older SQLite without the trigram tokenizer: lexical search still works, and `brain doctor` says so.
        trigramSupported = false;
      }
      probe.close();
      sqliteModule = module;
    }
  } catch {
    sqliteModule = null;
  }
  return sqliteModule;
}

function chosenBackend({ forceJson = process.env.CAIRN_BRAIN_FORCE_JSON === '1' } = {}) {
  return !forceJson && loadSqlite() ? 'sqlite' : 'json';
}

// Brains indexed outside their own folder (see `indexHome` in retrieveFromBrain): resolved folder -> cache folder.
const externalCaches = new Map();

function cacheDir(vault) {
  return externalCaches.get(resolve(vault)) ?? join(vault, CACHE_DIRECTORY);
}

function cachePath(vault, name) {
  return join(cacheDir(vault), name);
}

// A read-only brain indexed in the Cairn home is checked for changes at most every EXTERNAL_FRESH_MS:
// checking means a stat of every note, and a search across dozens of such brains (the hub's search box,
// while typing) would otherwise stat every note of every brain at each keystroke. A brain Cairn only
// reads changes by a pull or an edit elsewhere; such a change shows within that delay.
export const EXTERNAL_FRESH_MS = 30_000;
const externalChecked = new Map(); // cache folder -> time of the last refresh that succeeded

function freshExternal(vault) {
  const dir = cacheDir(vault);
  const backend = chosenBackend();
  const last = externalChecked.get(dir);
  if (last !== undefined && Date.now() - last < EXTERNAL_FRESH_MS && indexExists(vault, backend)) {
    return { backend, mode: 'recent', watch: 'off', changed: 0, unreadable: [] };
  }
  const index = ensureFresh(vault);
  if (!index.stale) externalChecked.set(dir, Date.now());
  return index;
}

/**
 * Where a read-only brain's index lives when it is kept outside the brain (`indexHome`): one folder per
 * brain path. Cairn never writes into a brain it only reads; the index is a private copy in the Cairn home.
 */
export function externalIndexDir(indexHome, vault) {
  return join(indexHome, createHash('sha256').update(resolve(vault)).digest('hex').slice(0, 24));
}

function indexExists(vault, backend) {
  return existsSync(cachePath(vault, backend === 'sqlite' ? SQLITE_INDEX : JSON_INDEX));
}

function removeSqliteFiles(vault) {
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${cachePath(vault, SQLITE_INDEX)}${suffix}`, { force: true });
}

function resetIndex(vault) {
  removeSqliteFiles(vault);
  rmSync(cachePath(vault, JSON_INDEX), { force: true });
}

class CorruptIndexError extends Error {
  constructor(message) {
    super(message);
    this.code = 'CAIRN_INDEX_CORRUPT';
  }
}

// A cache left by another tool or version, or damaged on disk, is rebuilt; a busy or unwritable one is not.
function isCorruption(error) {
  return error?.code === 'CAIRN_INDEX_CORRUPT' || [11, 26].includes(error?.errcode)
    || /malformed|not a database|no such (table|column)|has no column/i.test(String(error?.message ?? ''));
}

/** The trigram mode in force: the brain's setting, or 'off' when this SQLite has no trigram tokenizer. */
function trigramMode(vault) {
  loadSqlite();
  if (!trigramSupported) return 'off';
  try {
    const mode = loadVaultConfig(vault).retrieval.trigram;
    return TRIGRAM_MODES.has(mode) ? mode : 'auto';
  } catch {
    return 'auto';
  }
}

function wantsTrigram(mode, record) {
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  return hasNoSpaceScript(`${record.title}\n${record.summary}\n${record.tags}\n${record.body}`);
}

function sqliteStore(vault) {
  const { DatabaseSync } = loadSqlite();
  const database = new DatabaseSync(cachePath(vault, SQLITE_INDEX));
  const mode = trigramMode(vault);
  let generation;
  try {
    database.exec('PRAGMA busy_timeout=5000');
    // An index written by another version of the tables, or under another trigram mode, is rebuilt whole.
    const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('note_index', 'index_meta')").all();
    if (tables.length) {
      let meta = {};
      try {
        meta = Object.fromEntries(database.prepare('SELECT key, value FROM index_meta').all().map(({ key, value }) => [key, value]));
      } catch {
        meta = {};
      }
      if (meta.schema !== SQLITE_SCHEMA_VERSION) throw new CorruptIndexError('index.sqlite was written by another version of Cairn');
      if (meta.trigram !== mode) throw new CorruptIndexError('the trigram setting changed since the index was built');
    }
    database.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS note_index (
        path TEXT PRIMARY KEY, id TEXT, type TEXT, title TEXT, summary TEXT, tags TEXT, body TEXT,
        classification TEXT, privacy TEXT, visibility TEXT, sensitivity TEXT, status TEXT,
        updated TEXT, topics TEXT, hash TEXT, mtime REAL, fts_rowid INTEGER,
        trigram_rowid INTEGER, props TEXT, links TEXT
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS note_search USING fts5(
        title, summary, tags, body, tokenize='unicode61 remove_diacritics 2'
      );
      ${mode === 'off' ? '' : `CREATE VIRTUAL TABLE IF NOT EXISTS note_trigram USING fts5(
        title, summary, tags, body, tokenize='trigram'
      );`}
      CREATE TABLE IF NOT EXISTS file_state (
        path TEXT PRIMARY KEY, mtime REAL, size INTEGER, hash TEXT, indexed INTEGER, type TEXT, checked REAL
      );
      CREATE TABLE IF NOT EXISTS index_meta (key TEXT PRIMARY KEY, value TEXT);
    `);
    const read = database.prepare("SELECT value FROM index_meta WHERE key = 'generation'");
    generation = read.get()?.value;
    if (!generation) {
      database.prepare("INSERT OR IGNORE INTO index_meta(key, value) VALUES ('generation', ?)").run(randomUUID());
      generation = read.get().value;
    }
    const setMeta = database.prepare('INSERT OR REPLACE INTO index_meta(key, value) VALUES (?, ?)');
    setMeta.run('schema', SQLITE_SCHEMA_VERSION);
    setMeta.run('trigram', mode);
  } catch (error) {
    database.close();
    throw error;
  }
  return {
    backend: 'sqlite',
    generation,
    // A partial scope (a write, a watcher event) reads only its own rows, by primary key: loading both
    // tables made every small refresh grow with the brain (793 ms per ask at 50,000 notes, scripts/brain-bench.mjs).
    files(scope) {
      return new Map(scopedRows(database, 'SELECT path, mtime, size, hash, indexed, type, checked FROM file_state', scope)
        .map(({ path, ...state }) => [path, state]));
    },
    notes(scope) {
      return new Map(scopedRows(database, 'SELECT path, hash FROM note_index', scope).map(({ path, hash }) => [path, hash]));
    },
    apply(outcomes) {
      const ftsRow = database.prepare('SELECT fts_rowid, trigram_rowid FROM note_index WHERE path = ?');
      const removeTrigram = mode === 'off' ? null : database.prepare('DELETE FROM note_trigram WHERE rowid = ?');
      const insertTrigram = mode === 'off' ? null
        : database.prepare('INSERT INTO note_trigram(title,summary,tags,body) VALUES (?,?,?,?)');
      const removeNote = database.prepare('DELETE FROM note_index WHERE path = ?');
      const removeFts = database.prepare('DELETE FROM note_search WHERE rowid = ?');
      const insertFts = database.prepare('INSERT INTO note_search(title,summary,tags,body) VALUES (?,?,?,?)');
      const insertNote = database.prepare(`
        INSERT INTO note_index (
          path,id,type,title,summary,tags,body,classification,privacy,visibility,sensitivity,status,
          updated,topics,hash,mtime,fts_rowid,trigram_rowid,props,links
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `);
      const removeFile = database.prepare('DELETE FROM file_state WHERE path = ?');
      const upsertFile = database.prepare(`
        INSERT OR REPLACE INTO file_state (path, mtime, size, hash, indexed, type, checked) VALUES (?,?,?,?,?,?,?)
      `);
      const removePrevious = (path) => {
        const previous = ftsRow.get(path);
        if (!previous) return;
        removeFts.run(previous.fts_rowid);
        if (previous.trigram_rowid !== null && removeTrigram) removeTrigram.run(previous.trigram_rowid);
        removeNote.run(path);
      };
      const store = (record) => {
        // Both full-text tables hold folded text (lower case, no accents), like the query terms.
        const folded = [record.title, record.summary, record.tags, record.body].map(fold);
        const { lastInsertRowid } = insertFts.run(...folded);
        const trigramRow = insertTrigram && wantsTrigram(mode, record)
          ? Number(insertTrigram.run(...folded).lastInsertRowid) : null;
        insertNote.run(
          record.path, String(record.id), record.type, record.title, record.summary, record.tags, record.body,
          record.classification, record.privacy, record.visibility, record.sensitivity, record.status,
          record.updated === null ? null : String(record.updated), JSON.stringify(record.topics), record.hash,
          record.mtime, Number(lastInsertRowid), trigramRow,
          JSON.stringify(record.props), JSON.stringify(record.links),
        );
      };
      const failed = [];
      database.exec('BEGIN IMMEDIATE');
      try {
        for (const { path, state: observed, record } of outcomes) {
          let state = observed;
          if (record !== undefined) {
            removePrevious(path);
            if (record) {
              // One note that cannot be stored is left out of the index and reported (M2): it no longer
              // aborts the whole refresh, which used to leave every other note stale.
              database.exec('SAVEPOINT cairn_note');
              try {
                store(record);
                database.exec('RELEASE cairn_note');
              } catch {
                database.exec('ROLLBACK TO cairn_note');
                database.exec('RELEASE cairn_note');
                failed.push({ path, reason: 'INDEX_FAILED' });
                if (state) state = { ...state, indexed: 0 };
              }
            }
          }
          if (state === null) removeFile.run(path);
          else upsertFile.run(path, state.mtime, state.size, state.hash, state.indexed, state.type, state.checked);
        }
        database.exec('COMMIT');
        return failed;
      } catch (error) {
        try {
          database.exec('ROLLBACK');
        } catch {
          // The original error explains the failure.
        }
        throw error;
      }
    },
    count() {
      return database.prepare('SELECT COUNT(*) AS count FROM note_index').get().count;
    },
    skipped() {
      return database.prepare('SELECT path, type FROM file_state WHERE indexed = 0 AND type IS NOT NULL').all()
        .filter(({ path, type }) => isReportedSkip(path, type))
        .map(({ path, type }) => ({ path, type }))
        .sort((a, b) => a.path.localeCompare(b.path));
    },
    finish() {
      rmSync(cachePath(vault, JSON_INDEX), { force: true });
    },
    close() {
      database.close();
    },
  };
}

/**
 * Rows of `select` (a SELECT over a table keyed by path) inside a refresh scope: every row for a full scope,
 * otherwise the listed paths and the paths under each listed folder, found through the primary key.
 */
export function scopedRows(database, select, scope) {
  if (!scope || scope.full) return database.prepare(select).all();
  const rows = [];
  const byPath = database.prepare(`${select} WHERE path = ?`);
  for (const path of scope.paths) {
    const row = byPath.get(path);
    if (row) rows.push(row);
  }
  // '0' is the character after '/', so the range holds exactly the paths that start with "dir/".
  const under = database.prepare(`${select} WHERE path >= ? AND path < ?`);
  for (const dir of scope.dirs) rows.push(...under.all(`${dir}/`, `${dir}0`));
  return rows;
}

function jsonStore(vault) {
  const indexPath = cachePath(vault, JSON_INDEX);
  let index = null;
  if (existsSync(indexPath)) {
    try {
      index = parseJson(readFileSync(indexPath, 'utf8'));
    } catch (error) {
      throw new CorruptIndexError(`index.json is unreadable: ${error.message}`);
    }
    if (!Array.isArray(index?.documents)) throw new CorruptIndexError('index.json has no documents list');
  }
  const current = index?.schemaVersion === JSON_SCHEMA_VERSION;
  const documents = new Map((index?.documents ?? []).map((document) => [document.path, document]));
  const files = new Map(Object.entries(current ? index.files ?? {} : {}));
  const generation = (current && index.generation) || randomUUID();
  let dirty = !current;
  return {
    backend: 'json',
    generation,
    files: () => new Map(files),
    notes: () => new Map([...documents].map(([path, document]) => [path, document.hash])),
    apply(outcomes) {
      for (const { path, state, record } of outcomes) {
        if (record !== undefined) {
          documents.delete(path);
          if (record) {
            const { body, ...rest } = record;
            documents.set(path, { ...rest, fields: searchableFields(record) });
          }
        }
        if (state === null) files.delete(path);
        else files.set(path, state);
      }
      dirty = true;
    },
    count: () => documents.size,
    skipped: () => [...files].filter(([path, state]) => !state.indexed && isReportedSkip(path, state.type))
      .map(([path, state]) => ({ path, type: state.type }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    finish() {
      if (dirty) {
        const list = [...documents.values()];
        const postings = Object.create(null);
        for (let position = 0; position < list.length; position += 1) {
          for (const [field, weights] of Object.entries(list[position].fields)) {
            for (const token of Object.keys(weights)) (postings[token] ??= []).push([position, field]);
          }
        }
        const temporary = `${indexPath}.${process.pid}.${randomUUID()}.tmp`;
        try {
          writeFileSync(temporary, `${JSON.stringify({
            schemaVersion: JSON_SCHEMA_VERSION, backend: 'json', generation, documents: list, postings,
            files: Object.fromEntries(files),
          })}\n`);
          renameSync(temporary, indexPath);
        } catch (error) {
          rmSync(temporary, { force: true });
          throw error;
        }
        dirty = false;
      }
      try {
        removeSqliteFiles(vault);
      } catch {
        // Another process still holds the SQLite cache; the JSON backend answers regardless.
      }
    },
    close() {},
  };
}

function normalizeScope(scope) {
  const directory = (value) => String(value).replaceAll('\\', '/').replace(/\/+$/, '');
  return {
    full: Boolean(scope.full),
    paths: new Set((scope.paths ?? []).map((path) => String(path).replaceAll('\\', '/')).filter(isListedNotePath)),
    dirs: (scope.dirs ?? []).map(directory)
      .filter((dir) => dir && !dir.split('/').some((part) => ['', '.', '..'].includes(part))),
  };
}

function inScope(scope, path) {
  return scope.full || scope.paths.has(path) || scope.dirs.some((dir) => path.startsWith(`${dir}/`));
}

/** Stat the files in scope. Stat runs before any read, so a stored stat is never newer than its content. */
function observe(vault, scope, unreadable) {
  const observed = new Map();
  const visit = (file, path = toRelative(vault, file)) => {
    try {
      const stat = statSync(file);
      if (stat.isFile()) observed.set(path, { mtime: stat.mtimeMs, size: stat.size });
    } catch (error) {
      if (MISSING.has(error.code)) return;
      observed.set(path, null);
      unreadable.push({ path, reason: error.code ?? error.message });
    }
  };
  if (scope.full) {
    for (const file of listNotes(vault)) visit(file);
    return observed;
  }
  for (const dir of scope.dirs) {
    const root = join(vault, dir);
    let isDirectory = false;
    try {
      isDirectory = statSync(root).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (isDirectory) for (const file of listNotes(root)) visit(file);
  }
  for (const path of scope.paths) visit(join(vault, path), path);
  return observed;
}

function reconcile(vault, path, seen, known, hash, { verify, now, stats, unreadable, legacy = null }) {
  const indexed = hash !== undefined;
  const gone = () => {
    if (indexed) stats.removed += 1;
    return known || indexed ? { path, state: null, record: indexed ? null : undefined } : null;
  };
  if (seen === null) return null;
  if (!seen) return gone();
  if (!verify && known && known.mtime === seen.mtime && known.size === seen.size
    && known.checked - known.mtime >= RACY_WINDOW_MS && Boolean(known.indexed) === indexed) {
    if (indexed) stats.unchanged += 1;
    return null;
  }
  let contents;
  stats.read += 1;
  try {
    contents = readFileSync(join(vault, path));
  } catch (error) {
    if (MISSING.has(error.code)) return gone();
    // Keep the previous entry and say so: an unreadable file (locked, offline placeholder) is retried next time.
    unreadable.push({ path, reason: error.code ?? error.message });
    return null;
  }
  const contentHash = digest(contents);
  const state = { mtime: seen.mtime, size: seen.size, hash: contentHash, checked: now };
  if (indexed && hash === contentHash) {
    stats.unchanged += 1;
    return { path, state: { ...state, indexed: 1, type: known?.type ?? null }, record: undefined };
  }
  if (!indexed && known && !known.indexed && known.hash === contentHash) {
    return { path, state: { ...state, indexed: 0, type: known.type ?? null }, record: undefined };
  }
  const { record, type } = noteRecord(path, contents.toString('utf8'), seen.mtime, contentHash, null, legacy);
  if (record) stats[indexed ? 'updated' : 'added'] += 1;
  else if (indexed) stats.removed += 1;
  return { path, state: { ...state, indexed: record ? 1 : 0, type }, record: record ?? (indexed ? null : undefined) };
}

/**
 * The single index update path. Scope is the whole vault ({ full: true }), or only some paths and folders
 * (writes through Cairn, watcher events). Unchanged files are recognised by size and mtime and never read,
 * unless `verify` asks to re-hash everything. When `generation` is given and the index was recreated since,
 * a partial scope is widened to the whole vault.
 */
function refreshIndex(vault, requestedScope, {
  backend = chosenBackend(), verify = false, generation, withSkipped = false,
} = {}) {
  const started = performance.now();
  mkdirSync(cacheDir(vault), { recursive: true });
  const store = backend === 'sqlite' ? sqliteStore(vault) : jsonStore(vault);
  try {
    let scope = normalizeScope(requestedScope);
    if (!scope.full && generation !== undefined && generation !== store.generation) scope = normalizeScope({ full: true });
    const stats = { added: 0, updated: 0, removed: 0, unchanged: 0, read: 0 };
    const unreadable = [];
    if (scope.full || scope.paths.size || scope.dirs.length) {
      const observed = observe(vault, scope, unreadable);
      const files = store.files(scope);
      const notes = store.notes(scope);
      const candidates = new Set(observed.keys());
      for (const path of files.keys()) if (inScope(scope, path)) candidates.add(path);
      for (const path of notes.keys()) if (inScope(scope, path)) candidates.add(path);
      const now = Date.now();
      const outcomes = [];
      const legacy = legacyProfile(vault);
      for (const path of candidates) {
        const outcome = reconcile(vault, path, observed.get(path), files.get(path), notes.get(path), {
          verify, now, stats, unreadable, legacy,
        });
        if (outcome) outcomes.push(outcome);
      }
      if (outcomes.length) unreadable.push(...(store.apply(outcomes) ?? []));
    }
    store.finish();
    return {
      backend: store.backend,
      scope: scope.full ? 'full' : 'partial',
      ...stats,
      changed: stats.added + stats.updated + stats.removed,
      notes: store.count(),
      unreadable,
      ...(withSkipped ? { skipped: store.skipped() } : {}),
      generation: store.generation,
      ms: Math.round(performance.now() - started),
    };
  } finally {
    store.close();
  }
}

function refreshOrRebuild(vault, scope, options) {
  try {
    return { ...refreshIndex(vault, scope, options), rebuilt: false };
  } catch (error) {
    if (!isCorruption(error)) throw error;
    resetIndex(vault);
    return { ...refreshIndex(vault, { full: true }, { ...options, generation: undefined }), rebuilt: true };
  }
}

/** Explicit full index: re-reads and re-hashes every note, and lists typed notes left out of the index. */
export async function buildBrainIndex(vault, { forceJson = process.env.CAIRN_BRAIN_FORCE_JSON === '1' } = {}) {
  const result = refreshOrRebuild(vault, { full: true }, {
    backend: chosenBackend({ forceJson }), verify: true, withSkipped: true,
  });
  const tracker = trackers.get(resolve(vault));
  if (tracker) tracker.generation = result.generation;
  const {
    backend, added, updated, removed, unchanged, notes, skipped, unreadable,
  } = result;
  return { backend, added, updated, removed, unchanged, notes, skipped, unreadable };
}

/**
 * Bring the index up to date for paths Cairn just wrote. Never throws: the write already succeeded, so a
 * failure is returned for the caller to report, and the next search refreshes again.
 */
export function indexWrittenNotes(vault, paths) {
  const notes = paths.map((path) => String(path).replaceAll('\\', '/')).filter(isListedNotePath);
  if (!notes.length) return { status: 'none' };
  const backend = chosenBackend();
  if (!indexExists(vault, backend)) return { status: 'deferred', reason: 'no search index yet; the next search builds it' };
  try {
    const result = refreshIndex(vault, { paths: notes }, { backend });
    return { status: 'updated', changed: result.changed, unreadable: result.unreadable };
  } catch (error) {
    trackers.get(resolve(vault))?.invalidate();
    return { status: 'failed', reason: error.message };
  }
}

/**
 * Watch the vault from a long-lived process, so searches refresh only the paths that changed instead of
 * stat-scanning every note. Returns a handle whose close() must be called when the process stops serving.
 */
export function watchBrainVault(vault) {
  const key = resolve(vault);
  trackers.get(key)?.close();
  trackers.delete(key);
  const tracker = watchVaultChanges(vault);
  if (!tracker.active) return { active: false, reason: tracker.reason, close() {} };
  trackers.set(key, tracker);
  return {
    active: true,
    close() {
      tracker.close();
      if (trackers.get(key) === tracker) trackers.delete(key);
    },
  };
}

/** Refresh before a read. Never throws: a failed refresh is returned as `stale` with the reason. */
function ensureFresh(vault) {
  const tracker = trackers.get(resolve(vault));
  const backend = chosenBackend();
  let scope = { full: true };
  let watching = false;
  if (tracker?.healthy && tracker.generation && indexExists(vault, backend)) {
    const pending = tracker.drain();
    if (!pending.full) {
      scope = pending;
      watching = true;
    }
  } else tracker?.drain();
  const watch = tracker ? (tracker.healthy ? 'active' : tracker.reason) : 'off';
  try {
    const result = refreshOrRebuild(vault, scope, { backend, generation: watching ? tracker.generation : undefined });
    if (tracker) tracker.generation = result.generation;
    const mode = result.rebuilt ? 'rebuild' : result.scope === 'full' ? 'scan' : 'watch';
    return { ...result, mode, watch };
  } catch (error) {
    tracker?.invalidate();
    return {
      backend, mode: watching ? 'watch' : 'scan', watch, changed: 0, unreadable: [], stale: true, reason: error.message,
    };
  }
}

/**
 * What the search index of a vault looks like right now, without refreshing or creating it: for
 * `cairn brain doctor`. `current` is false when the next search will rebuild it (other version, other
 * trigram setting).
 */
export function brainIndexStatus(vault) {
  const backend = chosenBackend();
  const status = { backend, sqlite: Boolean(loadSqlite()), trigramSupported, exists: indexExists(vault, backend), notes: null, current: null };
  if (!status.exists) return status;
  try {
    if (backend === 'json') {
      const index = parseJson(readFileSync(cachePath(vault, JSON_INDEX), 'utf8'));
      return { ...status, notes: index.documents?.length ?? 0, current: index.schemaVersion === JSON_SCHEMA_VERSION };
    }
    const database = new (loadSqlite().DatabaseSync)(cachePath(vault, SQLITE_INDEX));
    try {
      const meta = Object.fromEntries(database.prepare('SELECT key, value FROM index_meta').all().map(({ key, value }) => [key, value]));
      const wanted = trigramMode(vault);
      return {
        ...status,
        notes: database.prepare('SELECT COUNT(*) AS count FROM note_index').get().count,
        trigram: meta.trigram ?? null,
        trigramNotes: meta.trigram && meta.trigram !== 'off' ? database.prepare('SELECT COUNT(*) AS count FROM note_trigram').get().count : 0,
        current: meta.schema === SQLITE_SCHEMA_VERSION && meta.trigram === wanted,
      };
    } finally {
      database.close();
    }
  } catch (error) {
    return { ...status, current: false, problem: String(error.message).slice(0, 200) };
  }
}

/** Compact freshness note for search answers, or null when the index was already current. */
export function indexFreshnessNote(index) {
  if (!index) return null;
  const note = {};
  if (index.changed) {
    Object.assign(note, {
      refreshed: true, added: index.added, updated: index.updated, removed: index.removed,
    });
  }
  if (index.rebuilt) note.rebuilt = true;
  if (index.stale) {
    Object.assign(note, {
      stale: true,
      reason: `index could not be refreshed (${index.reason}); results may miss recent edits`,
    });
  }
  if (index.fallback) Object.assign(note, { fallback: index.fallback, reason: index.reason });
  if (index.unreadable?.length) note.unreadable = index.unreadable;
  return Object.keys(note).length ? note : null;
}

/** One-line human description of a freshness note, or null. */
export function describeFreshness(note) {
  if (!note) return null;
  const lines = [];
  if (note.refreshed) {
    lines.push(`Index refreshed before searching: ${note.added} added, ${note.updated} updated, ${note.removed} removed.`);
  }
  if (note.rebuilt) lines.push('Index was unusable and has been rebuilt.');
  if (note.fallback) lines.push(`Searched the notes directly (no usable index): ${note.reason}.`);
  else if (note.stale) lines.push(`Index may be stale: ${note.reason}.`);
  for (const { path, reason } of note.unreadable ?? []) {
    lines.push(`Not readable, previous index entry kept: ${path} (${reason}).`);
  }
  return lines.join('\n');
}

// Token counts of a note, computed once per record object: a record kept by collectRecords is scored
// again on the next search without tokenizing its body again.
const fieldsCache = new WeakMap();
function cachedFields(record) {
  let fields = fieldsCache.get(record);
  if (!fields) {
    fields = searchableFields(record);
    fieldsCache.set(record, fields);
  }
  return fields;
}

function searchableFields(record) {
  return {
    title: tokenCounts(record.title),
    summary: tokenCounts(record.summary),
    tags: tokenCounts(record.tags),
    body: tokenCounts(record.body),
  };
}

function editDistanceAtMostOne(left, right) {
  if (Math.abs(left.length - right.length) > 1) return false;
  if (left.length === right.length) {
    return [...left].filter((character, index) => character !== right[index]).length <= 1;
  }
  const [longer, shorter] = left.length > right.length ? [left, right] : [right, left];
  let edits = 0;
  for (let longIndex = 0, shortIndex = 0; longIndex < longer.length; longIndex += 1) {
    if (longer[longIndex] === shorter[shortIndex]) shortIndex += 1;
    else {
      edits += 1;
      if (edits > 1) return false;
    }
  }
  return edits <= 1;
}

// The stems of a field's words, kept with the field's counts (a record cached by collectRecords is scored
// on every search: its stems are not recomputed for each query term).
const stemsCache = new WeakMap();
function stemsOf(counts) {
  let stems = stemsCache.get(counts);
  if (!stems) {
    stems = new Set(Object.keys(counts).map(stem));
    stemsCache.set(counts, stems);
  }
  return stems;
}

// An exact occurrence always beats an approximate one; more occurrences help a little, with a ceiling.
function termScore(term, counts) {
  const exact = counts[term] ?? 0;
  if (exact) return 0.85 + 0.15 * (1 - 1 / exact);
  if (hasNoSpaceScript(term)) return 0;
  const root = stem(term);
  // A shared stem is the best approximate match there is: answered from the field's stems, computed once.
  if (root.length >= 3 && stemsOf(counts).has(root)) return 0.75;
  if (term.length < 3) return 0;
  let best = 0;
  for (const candidate of Object.keys(counts)) {
    if (candidate.startsWith(term)) return 0.65; // the next best after a shared stem
    if (!best && term.length >= 5 && editDistanceAtMostOne(term, candidate)) best = 0.55;
  }
  return best;
}

// A synonym from the brain's glossary counts a little less than the word the person typed.
const SYNONYM_WEIGHT = 0.8;
const STRONG_FIELDS = ['title', 'summary', 'tags'];

/**
 * What a query asks for, computed once per search: one group per content term, each with the term itself
 * and its glossary synonyms. Deterministic: no model is involved.
 */
function queryPlan(query, glossary) {
  const terms = contentTerms(query);
  const expansions = glossaryExpansions(glossary, terms);
  const groups = terms.map((term) => ({
    term,
    variants: [
      { term, weight: 1 },
      ...[...(expansions.get(term) ?? [])].flatMap((synonym) => tokenize(synonym))
        .filter((synonym) => synonym !== term).map((synonym) => ({ term: synonym, weight: SYNONYM_WEIGHT })),
    ],
  }));
  return { groups, phrase: tokenize(query).join(' '), expanded: groups.some(({ variants }) => variants.length > 1) };
}

function groupScore(group, counts) {
  let best = 0;
  for (const { term, weight } of group.variants) {
    const score = weight * termScore(term, counts);
    if (score > best) best = score;
  }
  return best;
}

/** Score of one note for a plan, with how many query terms it covers and whether a strong field matched. */
function scoreDetail(record, plan, fields = searchableFields(record)) {
  let score = 0;
  let covered = 0;
  let strong = false;
  for (const group of plan.groups) {
    let matched = false;
    for (const [field, counts] of Object.entries(fields)) {
      const value = groupScore(group, counts);
      if (!value) continue;
      score += FIELD_WEIGHTS[field] * value;
      matched = true;
      if (STRONG_FIELDS.includes(field)) strong = true;
    }
    if (matched) covered += 1;
  }
  const title = tokenize(record.title).join(' ');
  if (plan.phrase && title === plan.phrase) score += 20;
  else if (plan.phrase && title.includes(plan.phrase)) score += 8;
  return { score, coverage: plan.groups.length ? covered / plan.groups.length : 0, strong };
}

function parsed(value, fallback) {
  if (typeof value !== 'string') return value ?? fallback;
  try {
    return parseJson(value);
  } catch {
    return fallback;
  }
}

/**
 * Structure filter (rung 2 of the ladder): `where` is { property: value | [values] } matched against the
 * note's front matter (every listed property must hold one of the values), `linksTo` is a note name the
 * note must link to, optionally through one link type (`rel`: the property holding the link, or `mentions`).
 */
export function normalizeStructure({ where, linksTo, rel } = {}) {
  const conditions = Object.entries(where ?? {}).map(([key, value]) => ({
    key: key.toLowerCase(),
    values: (Array.isArray(value) ? value : [value]).map((item) => fold(String(item).replace(/^\[\[|\]\]$/g, ''))),
  }));
  const target = linksTo ? fold(String(linksTo).replace(/^\[\[|\]\]$/g, '').replace(/\.md$/i, '').split('/').at(-1)) : null;
  if (rel && !target) throw new Error('A link type needs a link target.');
  return conditions.length || target ? { conditions, target, rel: rel ? String(rel).toLowerCase() : null } : null;
}

function matchesStructure(row, structure) {
  if (!structure) return true;
  const props = parsed(row.props, {});
  for (const { key, values } of structure.conditions) {
    const own = key === 'type' ? [fold(row.type ?? '')] : props[key] ?? [];
    if (!values.some((value) => own.includes(value))) return false;
  }
  if (structure.target) {
    const links = parsed(row.links, []);
    if (!links.some((link) => link.target === structure.target && (!structure.rel || link.rel === structure.rel))) return false;
  }
  return true;
}

function allowed(row, { type, mcp = false, audience = null, structure = null }) {
  return (!type || row.type === type) && (!mcp || !isRed(row))
    && classificationAllowed(row.classification, audience) && matchesStructure(row, structure);
}

/** Whether a note's `status` says it was replaced or retired (case and spacing ignored). */
export function isRetired(status) {
  return typeof status === 'string' && RETIRED_STATUSES.has(status.trim().toLocaleLowerCase());
}

function rank(rows, plan, options, fieldsOf = cachedFields) {
  return rows.filter((row) => allowed(row, options))
    .map((row) => ({ row, ...scoreDetail(row, plan, fieldsOf(row)) }))
    .map((item) => (isRetired(item.row.status) ? { ...item, score: item.score * RETIRED_FACTOR, retired: true } : item))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.row.path.localeCompare(b.row.path));
}

const ROW_COLUMNS = 'n.path,n.title,n.type,n.summary,n.classification,n.privacy,n.visibility,n.tags,n.body,n.status,n.updated,n.props,n.links';

function quoted(term) {
  return `"${term.replaceAll('"', '')}"`;
}

/** FTS5 query of the word table: any query term, its stem or a glossary synonym, as a prefix. */
function lexicalMatch(plan) {
  const parts = new Set();
  for (const { variants } of plan.groups) {
    for (const { term } of variants) {
      if (hasNoSpaceScript(term)) continue;
      parts.add(term.length >= 3 ? `${quoted(term)}*` : quoted(term));
      const root = stem(term);
      if (root !== term && root.length >= 3) parts.add(`${quoted(root)}*`);
    }
  }
  return [...parts].join(' OR ');
}

/**
 * Candidate notes for a large brain, best first by BM25 (title 8, summary 6, tags 4, body 1), from the word
 * table and, for text written without spaces or when few words matched, from the trigram table.
 */
function ftsCandidates(database, query, plan, mode, limit) {
  const ids = { fts: new Set(), trigram: new Set() };
  const match = lexicalMatch(plan);
  if (match) {
    for (const { rowid } of database.prepare(
      `SELECT rowid FROM note_search WHERE note_search MATCH ? ORDER BY bm25(note_search, ${BM25_WEIGHTS}) LIMIT ?`,
    ).all(match, FTS_CANDIDATES)) ids.fts.add(rowid);
  }
  if (mode === 'off') return ids;
  const runs = noSpaceRuns(query);
  const grams = new Set();
  const short = new Set();
  for (const run of runs) {
    if ([...run].length >= 3) for (const gram of trigrams(run)) grams.add(gram);
    else short.add(run);
  }
  // With `trigram: on`, words that found few notes are also tried as trigrams: this is what finds a typo
  // or a part of a word on a brain too large to score note by note.
  if (mode === 'on' && ids.fts.size < limit) {
    for (const { term } of plan.groups) {
      if (!hasNoSpaceScript(term) && term.length >= 4) for (const gram of trigrams(term)) grams.add(gram);
    }
  }
  if (grams.size) {
    for (const { rowid } of database.prepare(
      `SELECT rowid FROM note_trigram WHERE note_trigram MATCH ? ORDER BY bm25(note_trigram, ${BM25_WEIGHTS}) LIMIT ?`,
    ).all([...grams].map(quoted).join(' OR '), FTS_CANDIDATES)) ids.trigram.add(rowid);
  }
  // One or two characters cannot be a trigram: they are looked up by substring, in the trigram table only.
  for (const run of short) {
    const pattern = `%${run.replace(/[%_\\]/g, '\\$&')}%`;
    for (const { rowid } of database.prepare(`
      SELECT rowid FROM note_trigram
      WHERE title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\'
      LIMIT ?
    `).all(pattern, pattern, pattern, pattern, FTS_CANDIDATES)) ids.trigram.add(rowid);
  }
  return ids;
}

function rowsByIds(database, column, ids) {
  if (!ids.size) return [];
  const list = [...ids];
  return database.prepare(
    `SELECT ${ROW_COLUMNS} FROM note_index n WHERE n.${column} IN (${list.map(() => '?').join(',')})`,
  ).all(...list);
}

function searchSqlite(vault, query, plan, options) {
  const { DatabaseSync } = loadSqlite();
  const database = new DatabaseSync(cachePath(vault, SQLITE_INDEX));
  try {
    database.exec('PRAGMA busy_timeout=5000');
    const notes = database.prepare('SELECT COUNT(*) AS count FROM note_index').get().count;
    const strategy = options.strategy === 'scan' || options.strategy === 'fts'
      ? options.strategy : notes > SCAN_MAX_NOTES ? 'fts' : 'scan';
    if (strategy === 'scan') {
      const rows = database.prepare(`SELECT ${ROW_COLUMNS} FROM note_index n ${options.type ? 'WHERE n.type = ?' : ''}`)
        .all(...(options.type ? [options.type] : []));
      return { ranked: rank(rows, plan, options), strategy, notes };
    }
    const mode = database.prepare("SELECT value FROM index_meta WHERE key = 'trigram'").get()?.value ?? 'off';
    const ids = ftsCandidates(database, query, plan, mode, options.limit ?? 10);
    const rows = new Map();
    for (const row of rowsByIds(database, 'fts_rowid', ids.fts)) rows.set(row.path, row);
    for (const row of rowsByIds(database, 'trigram_rowid', ids.trigram)) rows.set(row.path, row);
    return { ranked: rank([...rows.values()], plan, options), strategy, notes, trigram: mode };
  } finally {
    database.close();
  }
}

function searchJson(vault, plan, options) {
  const index = parseJson(readFileSync(cachePath(vault, JSON_INDEX), 'utf8'));
  return {
    ranked: rank(index.documents, plan, options, (document) => document.fields),
    strategy: 'scan',
    notes: index.documents.length,
  };
}

function searchIndex(vault, query, plan, options, backend) {
  const sqlite = existsSync(cachePath(vault, SQLITE_INDEX)) && loadSqlite();
  const json = existsSync(cachePath(vault, JSON_INDEX));
  if (sqlite && (backend === 'sqlite' || !json)) return searchSqlite(vault, query, plan, options);
  if (json) return searchJson(vault, plan, options);
  throw new Error('no search index is available');
}

/** Rows by path from whichever index is present: used to place what an index provider returned. */
function rowsByPaths(vault, paths, backend) {
  if (!paths.length) return [];
  const sqlite = existsSync(cachePath(vault, SQLITE_INDEX)) && loadSqlite();
  if (sqlite && (backend === 'sqlite' || !existsSync(cachePath(vault, JSON_INDEX)))) {
    const database = new (loadSqlite().DatabaseSync)(cachePath(vault, SQLITE_INDEX));
    try {
      return database.prepare(
        `SELECT ${ROW_COLUMNS} FROM note_index n WHERE n.path IN (${paths.map(() => '?').join(',')})`,
      ).all(...paths);
    } finally {
      database.close();
    }
  }
  const wanted = new Set(paths);
  return parseJson(readFileSync(cachePath(vault, JSON_INDEX), 'utf8')).documents.filter(({ path }) => wanted.has(path));
}

// Ranked low to high; a cross-brain `audience` ceiling only allows classifications at or below it,
// and (unlike the owner's own vault) an unlabeled note is excluded rather than trusted by default.
const CLASSIFICATION_RANK = ['public', 'internal', 'confidential', 'restricted'];

// The classification ceiling applied to every cross-brain read (MCP, hub, and the CLI alike): a note
// crosses into another brain only when it is labelled public or internal, same as a share proposal's gate.
export const CROSS_BRAIN_AUDIENCE = 'internal';

export function classificationAllowed(classification, audience) {
  if (!audience) return true;
  // Read like every label (labels.mjs): `Internal`, `internal # team` and `[internal]` are internal, a value
  // Cairn does not know is restricted.
  const rank = CLASSIFICATION_RANK.indexOf(readLabel(CLASSIFICATION_LEVELS, classification).value);
  const ceiling = CLASSIFICATION_RANK.indexOf(audience);
  return rank >= 0 && ceiling >= 0 && rank <= ceiling;
}

/**
 * How far the best hit can be trusted, from what matched and where, in three plain bands:
 *   high    at least three quarters of the query terms, one of them in the title, summary or tags
 *   medium  at least half of the terms, or a match in the title, summary or tags
 *   low     a thin match in a body only
 *   none    nothing matched
 */
export function confidenceOf(ranked) {
  const top = ranked[0];
  if (!top) return { band: 'none', coverage: 0 };
  const coverage = Number(top.coverage.toFixed(2));
  if (top.coverage >= 0.75 && top.strong) return { band: 'high', coverage };
  if (top.coverage >= 0.5 || top.strong) return { band: 'medium', coverage };
  return { band: 'low', coverage };
}

function settingsOf(vault) {
  try {
    return loadVaultConfig(vault).retrieval;
  } catch {
    return { trigram: 'auto', strategy: 'auto', providers: [], budget: 2000, problems: [] };
  }
}

/**
 * Optional rung: when the built-in search is not confident, ask the index providers this brain enabled
 * (none by default) and fuse their ranking with the lexical one. What a provider returns goes through the
 * same privacy, classification, type and structure gates as any other result.
 */
async function semanticRung(vault, query, plan, ranked, options, settings, backend) {
  const semantic = options.semantic ?? 'auto';
  if (semantic === 'off' || !settings.providers.length || options.readOnly || options.foreign) return { ranked, used: [], problems: [] };
  if (semantic !== 'always' && ['high', 'medium'].includes(confidenceOf(ranked).band)) {
    return { ranked, used: [], problems: [] };
  }
  const { providers, problems } = await enabledIndexProviders(settings.providers, options.providerOptions);
  const used = [];
  const lists = [ranked.map(({ row }) => row.path)];
  for (const provider of providers) {
    try {
      const hits = await provider.search({ vault, query, limit: Math.max(20, (options.limit ?? 10) * 2) });
      const paths = (Array.isArray(hits) ? hits : []).filter((hit) => typeof hit?.path === 'string')
        .map((hit) => hit.path.replaceAll('\\', '/'));
      lists.push(paths);
      used.push(provider.id);
    } catch (error) {
      problems.push({ id: provider.id, reason: String(error.message).slice(0, 200) });
    }
  }
  if (!used.length) return { ranked, used, problems };
  const known = new Map(ranked.map((entry) => [entry.row.path, entry]));
  const missing = [...new Set(lists.slice(1).flat())].filter((path) => !known.has(path));
  for (const row of rowsByPaths(vault, missing, backend)) {
    if (allowed(row, options)) known.set(row.path, { row, ...scoreDetail(row, plan), semantic: true });
  }
  const fused = fuseRanks(lists).map((path) => known.get(path)).filter(Boolean);
  return { ranked: fused, used, problems };
}

export const MAX_QUERY_VARIANTS = 3;
const VARIANT_MAX_CHARS = 300;
const BAND_ORDER = ['none', 'low', 'medium', 'high'];

/** Up to three other phrasings of the question (trimmed, distinct from it and from one another). */
export function queryVariants(also, query = '') {
  if (also === undefined || also === null) return [];
  if (!Array.isArray(also)) throw new Error('also must be a list of other phrasings');
  const seen = new Set([String(query).trim().toLocaleLowerCase()]);
  const variants = [];
  for (const value of also) {
    if (typeof value !== 'string') throw new Error('also must be a list of other phrasings');
    const text = value.trim().slice(0, VARIANT_MAX_CHARS);
    if (!text || seen.has(text.toLocaleLowerCase())) continue;
    seen.add(text.toLocaleLowerCase());
    variants.push(text);
  }
  if (variants.length > MAX_QUERY_VARIANTS) throw new Error(`also takes at most ${MAX_QUERY_VARIANTS} other phrasings`);
  return variants;
}

/**
 * Other phrasings of the question, searched on the same path and fused with the question's own ranking by
 * reciprocal rank (k = 60). The caller writes them (for example the question in the other language of the
 * notes): query rewriting and expansion lift BM25 by 3 to 15 % (query2doc, arXiv 2303.07678), and Cairn's
 * lexical search otherwise misses a question asked in another language than the note. Each note keeps the
 * plan of the phrasing that scored it best, so its passages match; a retired note keeps its penalty.
 */
function fuseVariants(vault, found, variants, glossary, scoped, index) {
  const runs = [found.ranked.map((entry) => ({ ...entry, plan: entry.plan }))];
  let best = confidenceOf(found.ranked);
  for (const variant of variants) {
    const variantPlan = queryPlan(variant, glossary);
    let ranked;
    if (scoped.direct || index.fallback) {
      ranked = rank(collectRecords(vault, scoped.foreign ?? null), variantPlan, scoped);
    } else {
      ranked = searchIndex(vault, variant, variantPlan, scoped, index.backend).ranked;
    }
    const band = confidenceOf(ranked);
    if (BAND_ORDER.indexOf(band.band) > BAND_ORDER.indexOf(best.band)
      || (band.band === best.band && band.coverage > best.coverage)) best = band;
    runs.push(ranked.map((entry) => ({ ...entry, plan: variantPlan })));
  }
  const entries = new Map();
  const fused = new Map();
  for (const run of runs) {
    run.forEach((entry, position) => {
      const path = entry.row.path;
      const known = entries.get(path);
      if (!known || entry.score > known.score) entries.set(path, entry);
      fused.set(path, (fused.get(path) ?? 0) + 1 / (60 + position + 1));
    });
  }
  const ranked = [...fused]
    .map(([path, score]) => [path, entries.get(path).retired ? score * RETIRED_FACTOR : score])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([path]) => entries.get(path));
  return { ...found, ranked, confidence: best };
}

/**
 * The retrieval ladder for one brain, without any model call:
 *   1. lexical: every note scored up to SCAN_MAX_NOTES notes, FTS5 + BM25 candidates above (word table, plus
 *      the trigram table for text written without spaces), with accent folding, light French and English
 *      stemming and the brain's own glossary;
 *   2. structure: `where` / `linksTo` filters on front matter properties and typed links;
 *   3. optional index providers, only when the lexical answer is weak.
 * Returns the ranked rows (with bodies, for the context pack), a confidence band and a freshness report.
 * If the index refresh fails, the last index answers and `index.stale` says why; if no index is usable, the
 * notes are searched directly and `index.fallback` says so.
 */
export async function retrieveFromBrain(vault, query, options = {}) {
  const started = performance.now();
  const glossary = loadGlossary(vault);
  const plan = queryPlan(query, glossary);
  const settings = settingsOf(vault);
  const structure = options.structure ?? normalizeStructure(options);
  const scoped = { ...options, structure, strategy: options.strategy ?? settings.strategy };
  let index;
  let found;
  // A read-only brain is indexed only when the caller gives `indexHome` (a folder of the Cairn home, the
  // hub's): the index then lives there, never in the brain. Without it, and always for a foreign brain,
  // its notes are read directly. With dozens of read-only brains, reading every note at each search took
  // seconds (scripts/hub-stress.mjs).
  const external = Boolean(options.readOnly && !options.foreign && options.indexHome);
  const direct = (options.readOnly || options.foreign) && !external;
  scoped.direct = direct;
  const key = resolve(vault);
  const variants = queryVariants(options.also, query);
  if (external) externalCaches.set(key, externalIndexDir(options.indexHome, vault));
  try {
    if (direct) {
      const records = collectRecords(vault, options.foreign ?? null);
      found = { ranked: rank(records, plan, scoped), strategy: 'scan', notes: records.length };
      index = { mode: 'direct', changed: 0, unreadable: [] };
    } else {
      index = external ? freshExternal(vault) : ensureFresh(vault);
      try {
        found = searchIndex(vault, query, plan, scoped, index.backend);
      } catch (error) {
        const records = collectRecords(vault);
        found = { ranked: rank(records, plan, scoped), strategy: 'scan', notes: records.length };
        index.fallback = 'direct-scan';
        index.reason = index.stale ? index.reason : error.message;
        index.stale = false;
      }
    }
    if (variants.length) found = fuseVariants(vault, found, variants, glossary, scoped, index);
    // A stale index (its refresh failed) may hold labels a note no longer has: before an agent sees a
    // result, its privacy and classification are read again from the file (M2). Fail closed.
    if (options.mcp && index.stale && !direct) {
      found = { ...found, ranked: found.ranked.filter(({ row }) => servableNow(vault, row.path, scoped)) };
    }
  } finally {
    if (external) externalCaches.delete(key);
  }
  const lexical = found.confidence ?? confidenceOf(found.ranked);
  const rung = await semanticRung(vault, query, plan, found.ranked, scoped, settings, index.backend);
  const semanticTop = Boolean(rung.used.length && rung.ranked[0]?.semantic);
  // A note only an index provider found is never called "high": the words of the query are not in it.
  const confidence = semanticTop ? { band: 'medium', coverage: lexical.coverage, basis: 'semantic' }
    : rung.used.length ? confidenceOf(rung.ranked) : lexical;
  index.ms = Math.round(performance.now() - started);
  return {
    ranked: rung.ranked,
    confidence,
    plan,
    index,
    ladder: {
      strategy: found.strategy,
      notes: found.notes,
      ...(found.trigram ? { trigram: found.trigram } : {}),
      ...(plan.expanded ? { glossary: true } : {}),
      ...(variants.length ? { also: variants.length } : {}),
      ...(structure ? { structure: true } : {}),
      ...(options.foreign ? { foreign: true } : {}),
      ...(rung.used.length ? { providers: rung.used } : {}),
      ...(rung.problems.length ? { providerProblems: rung.problems } : {}),
      ...(glossary.problems.length ? { glossaryProblems: glossary.problems } : {}),
    },
  };
}

/** Is the note at `path` still one an agent may read, from its file as it is now? false when unreadable. */
function servableNow(vault, path, { audience = null } = {}) {
  try {
    const { record } = noteRecord(path, readFileSync(join(vault, path), 'utf8'), 0, '', null, legacyProfile(vault));
    return Boolean(record) && !isRed(record) && classificationAllowed(record.classification, audience);
  } catch {
    return false;
  }
}

/**
 * Search with a freshness report. The index is refreshed first (changed paths only when a watcher runs,
 * otherwise a size/mtime scan), so notes written by Cairn or edited elsewhere are found immediately.
 */
export async function searchBrainDetailed(vault, query, options = {}) {
  const { ranked, confidence, index, ladder } = await retrieveFromBrain(vault, query, options);
  const results = ranked.slice(0, options.limit ?? 10).map(({ row, score, retired }) => ({
    ...publicRecord(row), score, ...(retired ? { status: String(row.status).trim().toLocaleLowerCase() } : {}),
  }));
  return { results, index, confidence, ladder };
}

export async function searchBrain(vault, query, options = {}) {
  return (await searchBrainDetailed(vault, query, options)).results;
}

/**
 * Structure query alone (no words): notes whose properties and typed links match, most recently updated
 * first. Reads note metadata only, never a body.
 */
export async function queryBrainStructure(vault, options = {}) {
  const structure = normalizeStructure(options);
  if (!structure && !options.type) throw new Error('A structure query needs at least one --where, --type or --links-to.');
  const scoped = { ...options, structure };
  let rows;
  let index;
  if (options.readOnly || options.foreign) {
    rows = collectRecords(vault, options.foreign ?? null);
    index = { mode: 'direct', changed: 0, unreadable: [] };
  } else {
    index = ensureFresh(vault);
    try {
      const sqlite = existsSync(cachePath(vault, SQLITE_INDEX)) && loadSqlite();
      if (sqlite && (index.backend === 'sqlite' || !existsSync(cachePath(vault, JSON_INDEX)))) {
        const database = new (loadSqlite().DatabaseSync)(cachePath(vault, SQLITE_INDEX));
        try {
          rows = database.prepare(
            'SELECT n.path,n.title,n.type,n.summary,n.classification,n.privacy,n.visibility,n.status,n.updated,n.props,n.links FROM note_index n',
          ).all();
        } finally {
          database.close();
        }
      } else rows = parseJson(readFileSync(cachePath(vault, JSON_INDEX), 'utf8')).documents;
    } catch (error) {
      rows = collectRecords(vault);
      index.fallback = 'direct-scan';
      index.reason = index.stale ? index.reason : error.message;
      index.stale = false;
    }
  }
  const matched = rows.filter((row) => allowed(row, scoped))
    .sort((a, b) => String(b.updated ?? '').localeCompare(String(a.updated ?? '')) || a.path.localeCompare(b.path));
  const limit = options.limit ?? 20;
  return {
    total: matched.length,
    results: matched.slice(0, limit).map((row) => ({
      ...publicRecord(row), status: row.status ?? null, updated: row.updated ?? null,
    })),
    index,
  };
}

/** Notes a reader may open: typed notes of a Cairn brain, or every page of a foreign brain. */
function* readableNotes(vault, foreign = null) {
  if (foreign) {
    for (const file of listForeignNotes(vault)) yield readForeignNote(vault, file, foreign);
    return;
  }
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    const parsed = parseNote(readFileSync(file, 'utf8'));
    if (isEligibleNote(path, parsed.props)) yield { file, path, parsed };
  }
}

function matchingNote(vault, requested, foreign = null) {
  const normalized = requested.replace(/\.(md|markdown)$/i, '').toLocaleLowerCase();
  for (const { file, path, parsed } of readableNotes(vault, foreign)) {
    const aliases = listValue(parsed.props.aliases).map((value) => value.toLocaleLowerCase());
    if ([
      path.toLocaleLowerCase(), path.replace(/\.(md|markdown)$/i, '').toLocaleLowerCase(),
      basename(file, extname(file)).toLocaleLowerCase(), String(parsed.props.id ?? '').toLocaleLowerCase(),
      ...aliases,
    ].includes(normalized)) return { file, path, parsed, title: titleFor(path, parsed.body, parsed.props) };
  }
  return null;
}

// Linear time: the old `^(#{1,6})\s+(.+?)\s*$` backtracked on a long run of spaces (seconds on 40 kB).
// The title is trimmed in JavaScript instead.
function headings(body) {
  const found = [];
  let line = 1;
  let last = 0;
  for (const match of body.matchAll(/^(#{1,6})[ \t]+([^\n]*)$/gm)) {
    const title = match[2].trim();
    if (!title) continue;
    for (let at = body.indexOf('\n', last); at >= 0 && at < match.index; at = body.indexOf('\n', at + 1)) line += 1;
    last = match.index;
    found.push({ depth: match[1].length, title, index: match.index, line });
  }
  return found;
}

/** A visible warning on a note that no longer holds, with where its replacement is when the note says. */
function retiredNotice(props) {
  if (!isRetired(props.status)) return {};
  const status = String(props.status).trim().toLocaleLowerCase();
  const target = [props.superseded_by, props.supersededBy].flat().find((value) => typeof value === 'string' && value.trim());
  const replacement = target ? target.trim().replace(/^\[\[|\]\]$/g, '') : null;
  return {
    status,
    ...(replacement ? { supersededBy: replacement } : {}),
    notice: `This note is ${status}${replacement ? `; read ${replacement} instead` : ''}. Do not rely on it for current facts.`,
  };
}

export function getBrainNote(vault, requested, mode = 'summary', section = '', { mcp = false, audience = null, foreign = null } = {}) {
  const note = matchingNote(vault, requested, foreign);
  if (!note) throw new Error(`Note not found: ${requested}`);
  if (mcp && isRed(note.parsed.props)) {
    throw new Error(`Note not found: ${requested}`);
  }
  if (!classificationAllowed(note.parsed.props.classification ?? null, audience)) {
    throw new Error(`Note not found: ${requested}`);
  }
  const metadata = {
    title: note.title,
    type: note.parsed.props.type ?? null,
    summary: note.parsed.props.summary ?? '',
    path: note.path,
    classification: note.parsed.props.classification ?? null,
    ...retiredNotice(note.parsed.props),
  };
  if (mode === 'summary') return metadata;
  const outline = headings(note.parsed.body);
  if (mode === 'outline') return { ...metadata, outline: outline.map(({ depth, title, line }) => ({ depth, title, line })) };
  const wanted = section.toLocaleLowerCase();
  const selected = outline.find(({ title }) => title.toLocaleLowerCase() === wanted);
  if (!selected) throw new Error(`Section not found: ${section}`);
  const next = outline.find(({ index, depth }) => index > selected.index && depth <= selected.depth);
  return { ...metadata, section: selected.title, text: note.parsed.body.slice(selected.index, next?.index) };
}

export function brainContext(vault, { mcp = false, audience = null, foreign = null } = {}) {
  const counts = Object.create(null);
  const topics = new Map();
  const recent = [];
  for (const { file, path, parsed } of readableNotes(vault, foreign)) {
    if (mcp && isRed(parsed.props)) continue;
    if (!classificationAllowed(parsed.props.classification ?? null, audience)) continue;
    const type = String(parsed.props.type);
    counts[type] = (counts[type] ?? 0) + 1;
    for (const topic of listValue(parsed.props.topics)) {
      const clean = topic.replace(/^\[\[|\]\]$/g, '');
      topics.set(clean, (topics.get(clean) ?? 0) + 1);
    }
    recent.push({
      title: titleFor(path, parsed.body, parsed.props),
      path,
      updated: parsed.props.updated ?? statSync(file).mtime.toISOString().slice(0, 10),
    });
  }
  return {
    counts: Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))),
    topTopics: [...topics].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10)
      .map(([topic, count]) => ({ topic, count })),
    recent: recent.sort((a, b) => String(b.updated).localeCompare(String(a.updated))).slice(0, 10),
  };
}
