import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import { parseNote } from './frontmatter.mjs';
import { watchVaultChanges } from './index-watch.mjs';
import { isListedNotePath, isRawLayerFile, listNotes } from './vault.mjs';

const CACHE_DIRECTORY = join('_brain', 'cache');
const SQLITE_INDEX = 'index.sqlite';
const JSON_INDEX = 'index.json';
const JSON_SCHEMA_VERSION = 2;
const FIELD_WEIGHTS = { title: 8, summary: 6, tags: 4, body: 1 };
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

function listValue(value) {
  if (Array.isArray(value)) return value.map(String);
  return value ? [String(value)] : [];
}

function tokenize(value) {
  return String(value).toLocaleLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [];
}

export function isEligibleNote(path, props) {
  return Boolean(props.type)
    && !isRawLayerFile(path, props)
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

function noteRecord(path, text, mtime, hash) {
  const parsed = parseNote(text);
  const type = parsed.props.type ? String(parsed.props.type) : null;
  if (!isEligibleNote(path, parsed.props)) return { record: null, type };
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
    classification: parsed.props.classification ?? null,
    privacy: parsed.props.privacy ?? null,
    visibility: parsed.props.visibility ?? null,
    sensitivity: parsed.props.sensitivity ?? null,
    status: parsed.props.status ?? null,
    updated: parsed.props.updated ?? null,
    topics: listValue(parsed.props.topics).map((topic) => topic.replace(/^\[\[|\]\]$/g, '')),
    hash,
    mtime,
  };
  return { record, type };
}

/** Read every note directly, without the index: used for other brains and when the index is unusable. */
function collectRecords(vault) {
  const records = [];
  for (const file of listNotes(vault)) {
    const contents = readFileSync(file);
    const { record } = noteRecord(toRelative(vault, file), contents.toString('utf8'), statSync(file).mtimeMs, digest(contents));
    if (record) records.push(record);
  }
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

function loadSqlite() {
  if (sqliteModule !== undefined) return sqliteModule;
  sqliteModule = null;
  try {
    const module = process.getBuiltinModule?.('node:sqlite');
    if (module) {
      const probe = new module.DatabaseSync(':memory:');
      probe.exec("CREATE VIRTUAL TABLE probe USING fts5(value, tokenize='unicode61')");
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

function cachePath(vault, name) {
  return join(vault, CACHE_DIRECTORY, name);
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

function sqliteStore(vault) {
  const { DatabaseSync } = loadSqlite();
  const database = new DatabaseSync(cachePath(vault, SQLITE_INDEX));
  let generation;
  try {
    database.exec('PRAGMA busy_timeout=5000');
    database.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS note_index (
        path TEXT PRIMARY KEY, id TEXT, type TEXT, title TEXT, summary TEXT, tags TEXT, body TEXT,
        classification TEXT, privacy TEXT, visibility TEXT, sensitivity TEXT, status TEXT,
        updated TEXT, topics TEXT, hash TEXT, mtime REAL, fts_rowid INTEGER
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS note_search USING fts5(
        title, summary, tags, body, tokenize='unicode61'
      );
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
  } catch (error) {
    database.close();
    throw error;
  }
  return {
    backend: 'sqlite',
    generation,
    files() {
      return new Map(database.prepare('SELECT path, mtime, size, hash, indexed, type, checked FROM file_state').all()
        .map(({ path, ...state }) => [path, state]));
    },
    notes() {
      return new Map(database.prepare('SELECT path, hash FROM note_index').all().map(({ path, hash }) => [path, hash]));
    },
    apply(outcomes) {
      const ftsRow = database.prepare('SELECT fts_rowid FROM note_index WHERE path = ?');
      const removeNote = database.prepare('DELETE FROM note_index WHERE path = ?');
      const removeFts = database.prepare('DELETE FROM note_search WHERE rowid = ?');
      const insertFts = database.prepare('INSERT INTO note_search(title,summary,tags,body) VALUES (?,?,?,?)');
      const insertNote = database.prepare(`
        INSERT INTO note_index (
          path,id,type,title,summary,tags,body,classification,privacy,visibility,sensitivity,status,
          updated,topics,hash,mtime,fts_rowid
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `);
      const removeFile = database.prepare('DELETE FROM file_state WHERE path = ?');
      const upsertFile = database.prepare(`
        INSERT OR REPLACE INTO file_state (path, mtime, size, hash, indexed, type, checked) VALUES (?,?,?,?,?,?,?)
      `);
      database.exec('BEGIN IMMEDIATE');
      try {
        for (const { path, state, record } of outcomes) {
          if (record !== undefined) {
            const previous = ftsRow.get(path);
            if (previous) {
              removeFts.run(previous.fts_rowid);
              removeNote.run(path);
            }
            if (record) {
              const { lastInsertRowid } = insertFts.run(record.title, record.summary, record.tags, record.body);
              insertNote.run(
                record.path, String(record.id), record.type, record.title, record.summary, record.tags, record.body,
                record.classification, record.privacy, record.visibility, record.sensitivity, record.status,
                record.updated === null ? null : String(record.updated), JSON.stringify(record.topics), record.hash,
                record.mtime, Number(lastInsertRowid),
              );
            }
          }
          if (state === null) removeFile.run(path);
          else upsertFile.run(path, state.mtime, state.size, state.hash, state.indexed, state.type, state.checked);
        }
        database.exec('COMMIT');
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

function jsonStore(vault) {
  const indexPath = cachePath(vault, JSON_INDEX);
  let index = null;
  if (existsSync(indexPath)) {
    try {
      index = JSON.parse(readFileSync(indexPath, 'utf8'));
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

function reconcile(vault, path, seen, known, hash, { verify, now, stats, unreadable }) {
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
  const { record, type } = noteRecord(path, contents.toString('utf8'), seen.mtime, contentHash);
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
  mkdirSync(join(vault, CACHE_DIRECTORY), { recursive: true });
  const store = backend === 'sqlite' ? sqliteStore(vault) : jsonStore(vault);
  try {
    let scope = normalizeScope(requestedScope);
    if (!scope.full && generation !== undefined && generation !== store.generation) scope = normalizeScope({ full: true });
    const stats = { added: 0, updated: 0, removed: 0, unchanged: 0, read: 0 };
    const unreadable = [];
    if (scope.full || scope.paths.size || scope.dirs.length) {
      const observed = observe(vault, scope, unreadable);
      const files = store.files();
      const notes = store.notes();
      const candidates = new Set(observed.keys());
      for (const path of files.keys()) if (inScope(scope, path)) candidates.add(path);
      for (const path of notes.keys()) if (inScope(scope, path)) candidates.add(path);
      const now = Date.now();
      const outcomes = [];
      for (const path of candidates) {
        const outcome = reconcile(vault, path, observed.get(path), files.get(path), notes.get(path), {
          verify, now, stats, unreadable,
        });
        if (outcome) outcomes.push(outcome);
      }
      if (outcomes.length) store.apply(outcomes);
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

function searchableFields(record) {
  return {
    title: tokenCounts(record.title),
    summary: tokenCounts(record.summary),
    tags: tokenCounts(record.tags),
    body: tokenCounts(record.body),
  };
}

function stem(token) {
  if (token.length <= 3) return token;
  if (token.endsWith('ies') && token.length > 4) return `${token.slice(0, -3)}y`;
  if (token.endsWith('ing') && token.length > 5) return token.slice(0, -3);
  if (token.endsWith('ed') && token.length > 4) return token.slice(0, -2);
  if (token.endsWith('es') && token.length > 4) return token.slice(0, -2);
  if (token.endsWith('s') && token.length > 4) return token.slice(0, -1);
  return token;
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

function termScore(term, counts) {
  const exact = counts[term] ?? 0;
  if (exact) return (exact / (1 + exact));
  const root = stem(term);
  let best = 0;
  for (const candidate of Object.keys(counts)) {
    let similarity = 0;
    if (term.length >= 3 && candidate.startsWith(term)) similarity = 0.72;
    else if (root.length >= 3 && stem(candidate) === root) similarity = 0.82;
    else if (term.length >= 5 && editDistanceAtMostOne(term, candidate)) similarity = 0.6;
    if (similarity > best) best = similarity;
  }
  return best;
}

function scoreRecord(record, query, fields = searchableFields(record)) {
  const terms = [...new Set(tokenize(query))];
  const score = terms.reduce((total, term) =>
    total + Object.entries(fields).reduce((fieldTotal, [field, counts]) =>
      fieldTotal + FIELD_WEIGHTS[field] * termScore(term, counts), 0), 0);
  const title = tokenize(record.title).join(' ');
  const phrase = tokenize(query).join(' ');
  return score + (phrase && (title === phrase ? 20 : title.includes(phrase) ? 8 : 0));
}

function searchSqlite(vault, query, { type, limit = 10, mcp = false }) {
  const { DatabaseSync } = loadSqlite();
  const database = new DatabaseSync(cachePath(vault, SQLITE_INDEX));
  try {
    database.exec('PRAGMA busy_timeout=5000');
    const rows = database.prepare(`
      SELECT n.path,n.title,n.type,n.summary,n.classification,n.privacy,n.visibility,
             n.tags,n.body
      FROM note_index n
      WHERE 1=1 ${type ? 'AND n.type = ?' : ''}
        ${mcp ? "AND n.privacy IS NOT 'red'" : ''}
    `).all(...(type ? [type] : []));
    return rankRows(rows, query, limit);
  } finally {
    database.close();
  }
}

function rankRows(rows, query, limit) {
  return rows.map((row) => ({ ...publicRecord(row), score: scoreRecord(row, query) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, limit);
}

function searchJson(vault, query, { type, limit = 10, mcp = false }) {
  const index = JSON.parse(readFileSync(cachePath(vault, JSON_INDEX), 'utf8'));
  const candidates = mcp
    ? index.documents.filter((document) => document.privacy !== 'red')
    : index.documents;
  return candidates
    .map((document) => ({
      ...publicRecord(document),
      score: (!type || document.type === type) ? scoreRecord(document, query, document.fields) : 0,
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, limit);
}

function searchIndex(vault, query, options, backend) {
  const sqlite = existsSync(cachePath(vault, SQLITE_INDEX)) && loadSqlite();
  const json = existsSync(cachePath(vault, JSON_INDEX));
  if (sqlite && (backend === 'sqlite' || !json)) return searchSqlite(vault, query, options);
  if (json) return searchJson(vault, query, options);
  throw new Error('no search index is available');
}

// Ranked low to high; a cross-brain `audience` ceiling only allows classifications at or below it,
// and (unlike the owner's own vault) an unlabeled note is excluded rather than trusted by default.
const CLASSIFICATION_RANK = ['public', 'internal', 'confidential', 'restricted'];

// The classification ceiling applied to every cross-brain read (MCP, hub, and the CLI alike): a note
// crosses into another brain only when it is labelled public or internal, same as a share proposal's gate.
export const CROSS_BRAIN_AUDIENCE = 'internal';

export function classificationAllowed(classification, audience) {
  if (!audience) return true;
  const rank = CLASSIFICATION_RANK.indexOf(classification);
  const ceiling = CLASSIFICATION_RANK.indexOf(audience);
  return rank >= 0 && ceiling >= 0 && rank <= ceiling;
}

function searchRecords(records, query, {
  type, limit = 10, mcp = false, audience = null,
} = {}) {
  return records.filter((record) => (!type || record.type === type) && (!mcp || record.privacy !== 'red')
      && classificationAllowed(record.classification, audience))
    .map((record) => ({ ...publicRecord(record), score: scoreRecord(record, query) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, limit);
}

/**
 * Search with a freshness report. The index is refreshed first (changed paths only when a watcher runs,
 * otherwise a size/mtime scan), so notes written by Cairn or edited elsewhere are found immediately.
 * If the refresh fails, the last index answers and `index.stale` says why; if no index is usable, the notes
 * are searched directly and `index.fallback` says so.
 */
export async function searchBrainDetailed(vault, query, options = {}) {
  const started = performance.now();
  if (options.readOnly) {
    const results = searchRecords(collectRecords(vault), query, options);
    return { results, index: { mode: 'direct', changed: 0, unreadable: [], ms: Math.round(performance.now() - started) } };
  }
  const index = ensureFresh(vault);
  let results;
  try {
    results = searchIndex(vault, query, options, index.backend);
  } catch (error) {
    results = searchRecords(collectRecords(vault), query, options);
    index.fallback = 'direct-scan';
    index.reason = index.stale ? index.reason : error.message;
    index.stale = false;
  }
  index.ms = Math.round(performance.now() - started);
  return { results, index };
}

export async function searchBrain(vault, query, options = {}) {
  return (await searchBrainDetailed(vault, query, options)).results;
}

function matchingNote(vault, requested) {
  const normalized = requested.replace(/\.md$/i, '').toLocaleLowerCase();
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    const parsed = parseNote(readFileSync(file, 'utf8'));
    if (!isEligibleNote(path, parsed.props)) continue;
    const aliases = listValue(parsed.props.aliases).map((value) => value.toLocaleLowerCase());
    if ([
      path.toLocaleLowerCase(), path.replace(/\.md$/i, '').toLocaleLowerCase(),
      basename(file, '.md').toLocaleLowerCase(), String(parsed.props.id ?? '').toLocaleLowerCase(),
      ...aliases,
    ].includes(normalized)) return { file, path, parsed, title: titleFor(path, parsed.body, parsed.props) };
  }
  return null;
}

function headings(body) {
  return [...body.matchAll(/^(#{1,6})\s+(.+?)\s*$/gm)].map((match) => ({
    depth: match[1].length, title: match[2], index: match.index, line: body.slice(0, match.index).split('\n').length,
  }));
}

export function getBrainNote(vault, requested, mode = 'summary', section = '', { mcp = false, audience = null } = {}) {
  const note = matchingNote(vault, requested);
  if (!note) throw new Error(`Note not found: ${requested}`);
  if (mcp && (note.parsed.props.privacy === 'red')) {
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

export function brainContext(vault, { mcp = false, audience = null } = {}) {
  const counts = Object.create(null);
  const topics = new Map();
  const recent = [];
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    const parsed = parseNote(readFileSync(file, 'utf8'));
    if (!isEligibleNote(path, parsed.props)) continue;
    if (mcp && (parsed.props.privacy === 'red')) continue;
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
