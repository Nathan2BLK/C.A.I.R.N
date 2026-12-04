import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { findSecretCategory } from '../brain/secrets.mjs';

const SKIPPED_DIRECTORIES = new Set(['.git', 'node_modules']);

function ignoredDirectory(root, path) {
  const name = path.split(sep).at(-1);
  if (SKIPPED_DIRECTORIES.has(name)) return true;
  return name === 'cache' && path.slice(0, -(name.length + 1)).split(sep).at(-1) === '_brain';
}

function findingsForFile(root, path) {
  const bytes = readFileSync(path);
  if (bytes.includes(0)) return [];
  const findings = [];
  for (const [index, line] of bytes.toString('utf8').split(/\r?\n/).entries()) {
    const category = findSecretCategory(line);
    if (category) findings.push({
      file: relative(root, path).split(sep).join('/'),
      line: index + 1,
      category,
    });
  }
  return findings;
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
