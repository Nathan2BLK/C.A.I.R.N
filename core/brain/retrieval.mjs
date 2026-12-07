import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, extname, join, relative } from 'node:path';
import { parseNote } from './frontmatter.mjs';
import { isRawLayerFile, listNotes } from './vault.mjs';

const CACHE_DIRECTORY = join('_brain', 'cache');
const SQLITE_INDEX = 'index.sqlite';
const JSON_INDEX = 'index.json';
const FIELD_WEIGHTS = { title: 8, summary: 6, tags: 4, body: 1 };

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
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

function tokenCounts(value) {
  const counts = Object.create(null);
  for (const token of tokenize(value)) counts[token] = (counts[token] ?? 0) + 1;
  return counts;
}

function noteRecord(vault, file, stat, hash, text) {
  const path = relative(vault, file).replaceAll('\\', '/');
  const parsed = parseNote(text);
  if (!isEligibleNote(path, parsed.props)) return null;
  const tags = [...listValue(parsed.props.tags), ...listValue(parsed.props.topics),
    ...listValue(parsed.props.systems), ...listValue(parsed.props.aliases)];
  const record = {
    path,
    id: parsed.props.id ?? path,
    type: String(parsed.props.type),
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
    mtime: stat.mtimeMs,
  };
  return record;
}

function collectRecords(vault, skipped = []) {
  const records = [];
  for (const file of listNotes(vault)) {
    const stat = statSync(file);
    const contents = readFileSync(file);
    const text = contents.toString('utf8');
    const record = noteRecord(vault, file, stat, digest(contents), text);
    if (record) records.push(record);
    else {
      const path = relative(vault, file).replaceAll('\\', '/');
      const { type } = parseNote(text).props;
      if (type && !/^(journal\/|templates\/|log\.md$)/i.test(path)) skipped.push({ path, type: String(type) });
    }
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

async function sqliteModule() {
  try {
    const module = await import('node:sqlite');
    const probe = new module.DatabaseSync(':memory:');
    probe.exec("CREATE VIRTUAL TABLE probe USING fts5(value, tokenize='unicode61')");
    probe.close();
    return module;
  } catch {
    return null;
  }
}

async function buildSqlite(vault, records) {
  const { DatabaseSync } = await sqliteModule();
  const cache = join(vault, CACHE_DIRECTORY);
  const database = new DatabaseSync(join(cache, SQLITE_INDEX));
  const stats = { backend: 'sqlite', added: 0, updated: 0, removed: 0, unchanged: 0, notes: records.length };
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
  `);
  const existing = new Map();
  for (const row of database.prepare(
    'SELECT path, hash, mtime, fts_rowid FROM note_index',
  ).all()) existing.set(row.path, row);
  const remove = database.prepare('DELETE FROM note_index WHERE path = ?');
  const removeFts = database.prepare('DELETE FROM note_search WHERE rowid = ?');
  const insert = database.prepare(`
    INSERT INTO note_index (
      path,id,type,title,summary,tags,body,classification,privacy,visibility,sensitivity,status,
      updated,topics,hash,mtime,fts_rowid
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  const insertFts = database.prepare('INSERT INTO note_search(title,summary,tags,body) VALUES (?,?,?,?)');

  for (const [path, row] of existing) {
    if (!records.some((record) => record.path === path)) {
      removeFts.run(row.fts_rowid);
      remove.run(path);
      stats.removed += 1;
    }
  }
  for (const record of records) {
    const previous = existing.get(record.path);
    if (previous && previous.hash === record.hash) {
      stats.unchanged += 1;
      continue;
    }
    if (previous) {
      removeFts.run(previous.fts_rowid);
      remove.run(record.path);
      stats.updated += 1;
    } else stats.added += 1;
    const { lastInsertRowid } = insertFts.run(record.title, record.summary, record.tags, record.body);
    insert.run(
      record.path, record.id, record.type, record.title, record.summary, record.tags, record.body,
      record.classification, record.privacy, record.visibility, record.sensitivity, record.status,
      record.updated, JSON.stringify(record.topics), record.hash, record.mtime, Number(lastInsertRowid),
    );
  }
  database.close();
  rmSync(join(cache, JSON_INDEX), { force: true });
  return stats;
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

function buildJson(vault, records) {
  const cache = join(vault, CACHE_DIRECTORY);
  const indexPath = join(cache, JSON_INDEX);
  let previous = null;
  if (existsSync(indexPath)) {
    try {
      previous = JSON.parse(readFileSync(indexPath, 'utf8'));
    } catch {
      previous = null;
    }
  }
  const previousByPath = new Map((previous?.documents ?? []).map((record) => [record.path, record]));
  const currentPaths = new Set(records.map(({ path }) => path));
  const stats = {
    backend: 'json',
    added: 0,
    updated: 0,
    removed: [...previousByPath.keys()].filter((path) => !currentPaths.has(path)).length,
    unchanged: 0,
    notes: records.length,
  };
  for (const record of records) {
    const old = previousByPath.get(record.path);
    if (!old) stats.added += 1;
    else if (old.hash === record.hash) stats.unchanged += 1;
    else stats.updated += 1;
  }
  if (previous && stats.added + stats.updated + stats.removed === 0) return stats;
  const documents = records.map(({ body, ...record }) => ({
    ...record,
    fields: searchableFields({ ...record, body }),
  }));
  const postings = Object.create(null);
  for (let index = 0; index < documents.length; index += 1) {
    for (const [field, weights] of Object.entries(documents[index].fields)) {
      for (const token of Object.keys(weights)) {
        if (!postings[token]) postings[token] = [];
        postings[token].push([index, field]);
      }
    }
  }
  writeFileSync(indexPath, `${JSON.stringify({
    schemaVersion: 1, backend: 'json', documents, postings,
  })}\n`);
  rmSync(join(cache, SQLITE_INDEX), { force: true });
  rmSync(`${join(cache, SQLITE_INDEX)}-wal`, { force: true });
  rmSync(`${join(cache, SQLITE_INDEX)}-shm`, { force: true });
  return stats;
}

export async function buildBrainIndex(vault, { forceJson = process.env.CAIRN_BRAIN_FORCE_JSON === '1' } = {}) {
  mkdirSync(join(vault, CACHE_DIRECTORY), { recursive: true });
  // Typed notes left out of the index are reported, so an exclusion rule cannot hide knowledge silently.
  const skipped = [];
  const records = collectRecords(vault, skipped);
  const sqlite = forceJson ? null : await sqliteModule();
  const stats = sqlite ? await buildSqlite(vault, records) : buildJson(vault, records);
  return { ...stats, skipped };
}

async function searchSqlite(vault, query, { type, limit, mcp = false }) {
  const module = await sqliteModule();
  if (!module) return null;
  const database = new module.DatabaseSync(join(vault, CACHE_DIRECTORY, SQLITE_INDEX));
  try {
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

function searchJson(vault, query, { type, limit, mcp = false }) {
  const indexPath = join(vault, CACHE_DIRECTORY, JSON_INDEX);
  if (!existsSync(indexPath)) return null;
  const index = JSON.parse(readFileSync(indexPath, 'utf8'));
  const candidates = mcp
    ? index.documents.filter((document) => document.privacy !== 'red')
    : index.documents;
  const scored = candidates
    .map((document) => ({
      ...publicRecord(document),
      score: (!type || document.type === type) ? scoreRecord(document, query, document.fields) : 0,
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, limit);
  return scored;
}

export async function searchBrain(vault, query, options = {}) {
  if (options.readOnly) return searchRecords(collectRecords(vault), query, options);
  try {
    return await searchBrainOnce(vault, query, options);
  } catch {
    // A cache left by another tool or version is unusable: rebuild once.
    await buildBrainIndex(vault);
    return await searchBrainOnce(vault, query, options);
  }
}

function searchRecords(records, query, { type, limit = 10 } = {}) {
  return records.filter((record) => !type || record.type === type).map((record) => {
    return { ...publicRecord(record), score: scoreRecord(record, query) };
  }).filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, limit);
}

async function searchBrainOnce(vault, query, options) {
  if (!existsSync(join(vault, CACHE_DIRECTORY, SQLITE_INDEX))
    && !existsSync(join(vault, CACHE_DIRECTORY, JSON_INDEX))) {
    await buildBrainIndex(vault);
  }
  if (existsSync(join(vault, CACHE_DIRECTORY, SQLITE_INDEX))) {
    const sqliteResults = await searchSqlite(vault, query, options);
    if (sqliteResults !== null) return sqliteResults;
  }
  return searchJson(vault, query, options) ?? [];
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

export function getBrainNote(vault, requested, mode = 'summary', section = '', { mcp = false } = {}) {
  const note = matchingNote(vault, requested);
  if (!note) throw new Error(`Note not found: ${requested}`);
  if (mcp && (note.parsed.props.privacy === 'red')) {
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

export function brainContext(vault, { mcp = false } = {}) {
  const counts = Object.create(null);
  const topics = new Map();
  const recent = [];
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    const parsed = parseNote(readFileSync(file, 'utf8'));
    if (!isEligibleNote(path, parsed.props)) continue;
    if (mcp && (parsed.props.privacy === 'red')) continue;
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
