import { createRequire } from 'node:module';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const require = createRequire(import.meta.url);

/**
 * Runs `read(database)` on a SQLite file opened read-only. When the file is locked, a temporary
 * copy (with its -wal and -shm files) is read instead. The original is never written.
 * Returns { mode: 'read-only' | 'temp-copy', result }. Needs node:sqlite (Node 22.13 or later); on an
 * older Node it throws a plain message, and callers report it as a note (Copilot usage then comes from
 * events.jsonl, the Kiro quota from session credits).
 */
export function readSqlite(path, read) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {
    throw new Error(`node:sqlite is not available in Node ${process.versions.node}; use Node 22.13 or later`);
  }
  let database;
  let temp;
  let mode = 'read-only';
  try {
    database = new DatabaseSync(path, { readOnly: true });
    database.prepare('SELECT count(*) AS n FROM sqlite_master').get();
  } catch {
    try {
      database?.close();
    } catch {
      // not open
    }
    temp = mkdtempSync(join(tmpdir(), 'cairn-sqlite-'));
    const copy = join(temp, basename(path));
    copyFileSync(path, copy);
    for (const suffix of ['-wal', '-shm']) if (existsSync(path + suffix)) copyFileSync(path + suffix, copy + suffix);
    database = new DatabaseSync(copy);
    mode = 'temp-copy';
  }
  try {
    return { mode, result: read(database) };
  } finally {
    database.close();
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}

export function tableColumns(database, table) {
  return new Set(database.prepare(`PRAGMA table_info("${table}")`).all().map((row) => row.name));
}
