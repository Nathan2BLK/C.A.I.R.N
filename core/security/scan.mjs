import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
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

function findingsForFile(root, path) {
  const bytes = readFileSync(path);
  if (bytes.includes(0)) return [];
  const file = relative(root, path).split(sep).join('/');
  return scanText(bytes.toString('utf8')).map((finding) => ({ file, ...finding }));
}

export function scanDirectory(path = process.cwd()) {
  const root = resolve(path);
  const findings = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!ignoredDirectory(root, path)) visit(path);
      } else if (entry.isFile()) {
        if (lstatSync(path).size <= 5 * 1024 * 1024) findings.push(...findingsForFile(root, path));
      }
    }
  };
  visit(root);
  return { path: root, findings };
}
