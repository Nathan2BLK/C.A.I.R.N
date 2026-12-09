// Content hashes for packs, lock entries and multi-file proposals (docs/SPEC.md, "Content hash").
// sha256 over the files sorted by path, each fed as `path\0content\0`. Text is normalised first
// (BOM removed, CRLF to LF, trailing whitespace removed from every line, trailing blank lines
// removed, one final newline) so a checkout on another OS hashes the same. Files containing a NUL
// byte are hashed as raw bytes.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const SHA256 = /^[0-9a-f]{64}$/;
const SKIPPED_DIRECTORIES = new Set(['.git', 'node_modules']);

export function normalizeText(text) {
  const body = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    .split('\n').map((line) => line.replace(/[ \t]+$/, '')).join('\n')
    .replace(/\n+$/, '');
  return body === '' ? '' : `${body}\n`;
}

function contentBytes(content) {
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  if (buffer.includes(0)) return buffer;
  return Buffer.from(normalizeText(buffer.toString('utf8')), 'utf8');
}

/**
 * @param {Array<{path: string, content: string|Buffer}>} files paths relative, "/" separated
 * @returns {string} 64 hex characters
 */
export function contentHash(files) {
  const seen = new Set();
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const hash = createHash('sha256');
  for (const { path, content } of sorted) {
    if (typeof path !== 'string' || path === '' || path.includes('\\') || path.includes('\0')) throw new Error(`Invalid hashed path: ${JSON.stringify(path)}`);
    if (seen.has(path)) throw new Error(`Duplicate hashed path: ${path}`);
    seen.add(path);
    hash.update(path, 'utf8');
    hash.update('\0');
    hash.update(contentBytes(content));
    hash.update('\0');
  }
  return hash.digest('hex');
}

/**
 * Hashes every regular file below `root`. Symbolic links and .git/node_modules are not
 * followed; they are listed in `skipped` rather than dropped silently.
 * @returns {{sha256: string, files: string[], skipped: Array<{path: string, reason: string}>}}
 */
export function hashDirectory(root) {
  const files = [];
  const skipped = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const display = relative(root, path).split(sep).join('/');
      if (lstatSync(path).isSymbolicLink()) skipped.push({ path: display, reason: 'symbolic link' });
      else if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) skipped.push({ path: display, reason: 'ignored directory' });
        else visit(path);
      } else if (entry.isFile()) files.push({ path: display, content: readFileSync(path) });
      else skipped.push({ path: display, reason: 'not a regular file' });
    }
  };
  visit(root);
  return { sha256: contentHash(files), files: files.map(({ path }) => path).sort(), skipped };
}
