import { lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import { findSecretCategory } from '../brain/secrets.mjs';

const SKIPPED_DIRECTORIES = new Set(['.git', 'node_modules']);

function ignoredDirectory(root, path) {
  const name = path.split(sep).at(-1);
  if (SKIPPED_DIRECTORIES.has(name)) return true;
  return name === 'cache' && path.slice(0, -(name.length + 1)).split(sep).at(-1) === '_brain';
}

// Line-level secret findings for a text: [{ line, category }]. Never returns the matched text.
export function scanText(text) {
  const findings = [];
  for (const [index, line] of String(text).split(/\r?\n/).entries()) {
    const category = findSecretCategory(line);
    if (category) findings.push({ line: index + 1, category });
  }
  return findings;
}

const MAX_BYTES = 5 * 1024 * 1024;
const NATIVE = { readFileSync, readdirSync, lstatSync };

function findingsForFile(root, path, fs, texts) {
  const bytes = fs.readFileSync(path);
  if (bytes.includes(0)) return [];
  const file = relative(root, path).split(sep).join('/') || basename(path);
  const text = bytes.toString('utf8');
  if (texts) texts.push({ file, text });
  return scanText(text).map((finding) => ({ file, ...finding }));
}

/**
 * Secret findings in a folder (every file under it, but .git, node_modules and a brain's _brain/cache) or
 * in one file. A file or folder that cannot be read (no permission, locked by another program on Windows)
 * does not stop the scan: it is listed in `skipped` with the reason. `fs` is a test seam. `keepText` also
 * returns the text of every file read as `texts: [{ file, text }]` (the organisation term check).
 * Returns { path, findings: [{ file, line, category }], skipped: [{ file, reason }] }.
 */
export function scanDirectory(path = process.cwd(), { fs = NATIVE, keepText = false } = {}) {
  const target = resolve(path);
  const findings = [];
  const texts = keepText ? [] : null;
  const skipped = [];
  const stat = statSync(target);
  const root = stat.isDirectory() ? target : dirname(target);
  const name = (entry) => relative(root, entry).split(sep).join('/') || basename(entry);
  const scanFile = (file) => {
    try {
      if (fs.lstatSync(file).size <= MAX_BYTES) findings.push(...findingsForFile(root, file, fs, texts));
      else skipped.push({ file: name(file), reason: 'larger than 5 MB' });
    } catch (error) {
      skipped.push({ file: name(file), reason: error.code ?? error.message });
    }
  };
  const visit = (directory) => {
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      skipped.push({ file: name(directory), reason: error.code ?? error.message });
      return;
    }
    for (const entry of entries) {
      const path = resolve(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!ignoredDirectory(root, path)) visit(path);
      } else if (entry.isFile()) {
        scanFile(path);
      }
    }
  };
  if (stat.isDirectory()) visit(root);
  else scanFile(target);
  return { path: target, findings, skipped, ...(texts ? { texts } : {}) };
}
