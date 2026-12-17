// File helpers of the task generators: safe relative paths, writing a fixture, snapshots and their
// differences, glob matching. Walks use lstat and never follow links (SEC-12).
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** The name of git's own folder: never part of a fixture, never part of a snapshot. */
export const GIT_DIR_NAME = '.git';

/**
 * A relative path as a normalized forward-slash string, or a thrown Error when it is empty, absolute, drive
 * lettered, holds `..` or `.git` segments, a NUL or a backslash. Every path a generator or a task names goes
 * through here before it reaches the disk.
 */
export function safeRelativePath(path, what = 'path') {
  if (typeof path !== 'string' || path.length === 0) throw new Error(`The ${what} must be a non-empty string.`);
  if (path.includes('\0') || path.includes('\\') || path.startsWith('/') || /^[A-Za-z]:/.test(path)) {
    throw new Error(`The ${what} ${JSON.stringify(path)} must be a relative path with forward slashes.`);
  }
  const parts = path.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.length === 0 || parts.some((part) => part === '..' || part === GIT_DIR_NAME)) {
    throw new Error(`The ${what} ${JSON.stringify(path)} must stay inside its folder and avoid ${GIT_DIR_NAME}.`);
  }
  return parts.join('/');
}

/** Text with LF line endings only, so a fixture is the same bytes on every platform. */
export const lf = (text) => String(text).replace(/\r\n?/g, '\n');

/** Write `{ relativePath: text }` under `dir` (folders are made), LF endings, no BOM. Returns the sorted paths. */
export function writeFiles(dir, files) {
  const written = [];
  for (const [name, content] of Object.entries(files ?? {})) {
    const rel = safeRelativePath(name, 'file path');
    if (typeof content !== 'string') throw new Error(`The content of ${rel} must be a string.`);
    const target = join(dir, ...rel.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, lf(content), 'utf8');
    written.push(rel);
  }
  return written.sort();
}

/** Every file below `dir` as relative paths (sorted); links are listed, not followed; `skip(rel)` prunes. */
export function listFiles(dir, { skip = () => false } = {}) {
  const out = [];
  const walk = (current, prefix) => {
    let entries = [];
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (skip(rel)) continue;
      if (entry.isDirectory()) walk(join(current, entry.name), rel);
      else out.push(rel);
    }
  };
  walk(dir, '');
  return out.sort();
}

/** Copy the tree `from` into `to` (made if missing); links are skipped, never followed. Returns the copied paths. */
export function copyTree(from, to) {
  const copied = [];
  const walk = (source, target, prefix) => {
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(join(source, entry.name), join(target, entry.name), rel);
      else if (entry.isFile()) {
        copyFileSync(join(source, entry.name), join(target, entry.name));
        copied.push(rel);
      }
    }
  };
  walk(from, to, '');
  return copied.sort();
}

export const removeTree = (dir) => rmSync(dir, { recursive: true, force: true });

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * What is in `dir`: { files: { relativePath: sha256 }, digest }. `ignore` lists top-level names or paths left
 * out (git's folder is always left out: git state is compared separately). A link is recorded by its target.
 * `digest` is one hash of the whole listing, so two equal fixtures have equal digests.
 */
export function snapshot(dir, { ignore = [] } = {}) {
  const skipped = new Set([GIT_DIR_NAME, ...ignore]);
  const skip = (rel) => skipped.has(rel) || [...skipped].some((name) => rel.startsWith(`${name}/`));
  const files = {};
  const walk = (current, prefix) => {
    let entries = [];
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (skip(rel)) continue;
      const full = join(current, entry.name);
      if (entry.isSymbolicLink()) files[rel] = `link:${sha256(readlinkSync(full))}`;
      else if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) files[rel] = sha256(readFileSync(full));
    }
  };
  walk(dir, '');
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { files: sorted, digest: sha256(JSON.stringify(sorted)) };
}

/** The paths that differ between two snapshots: { added, modified, removed }, each sorted. */
export function diffSnapshots(before, after) {
  const a = before?.files ?? {};
  const b = after?.files ?? {};
  const added = Object.keys(b).filter((path) => !(path in a)).sort();
  const removed = Object.keys(a).filter((path) => !(path in b)).sort();
  const modified = Object.keys(b).filter((path) => path in a && a[path] !== b[path]).sort();
  return { added, modified, removed };
}

export const changedPaths = (diff) => [...diff.added, ...diff.modified, ...diff.removed].sort();

const regexCache = new Map();

/**
 * A glob as a RegExp over forward-slash relative paths. `*` and `?` stay inside one path segment, `**` crosses
 * segments, `**` + `/` also matches no folder at all (`**` + `/*.md` matches `a.md` and `x/y/a.md`), and
 * `dir/**` matches everything below `dir`. Everything else is literal; case counts.
 */
export function globToRegExp(glob) {
  if (typeof glob !== 'string' || glob.length === 0) throw new Error('A glob must be a non-empty string.');
  if (regexCache.has(glob)) return regexCache.get(glob);
  const pattern = glob.replace(/^\.\//, '');
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        if (pattern[index + 2] === '/') { source += '(?:.*/)?'; index += 2; } else { source += '.*'; index += 1; }
      } else source += '[^/]*';
    } else if (char === '?') source += '[^/]';
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const regex = new RegExp(`^${source}$`);
  regexCache.set(glob, regex);
  return regex;
}

/** True when `path` matches any of `globs`. */
export const matchesAny = (path, globs) => (globs ?? []).some((glob) => globToRegExp(glob).test(path));
