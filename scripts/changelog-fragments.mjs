#!/usr/bin/env node
// Changelog lines written one file per pull request (changelog.d/<name>.md), so that parallel pull requests
// never conflict on CHANGELOG.md. See changelog.d/README.md.
//
//   node scripts/changelog-fragments.mjs [--check]   moves the files into CHANGELOG.md (--check: only reads them)
//
// scripts/release.mjs does it for each release; changelog-check.mjs and the notes of test builds read them.
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { subsections } from '../core/release/notes.mjs';

export const FRAGMENTS_DIR = 'changelog.d';
/** The sections a fragment may have, in the order they take in CHANGELOG.md. */
export const SECTIONS = ['Why update', 'Compatibility', 'Added', 'Fixed', 'Changed', 'Security', 'Removed'];

/** `{ target, sections: [{ title, body }] }` of one fragment; throws when it cannot be placed. */
export function parseFragment(text, name = 'fragment') {
  const clean = String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const headings = [...clean.matchAll(/^## +(.*)$/gm)];
  const heading = /^\s*## \[(Unreleased|Upcoming \d+\.\d+\.\d+)\][ \t]*\n/.exec(clean);
  if (headings.length > (heading ? 1 : 0)) throw new Error(`${name}: the only "## " heading allowed is a first line such as "## [Upcoming 1.2.0]"`);
  const { intro, sections } = subsections(heading ? clean.slice(heading[0].length) : clean);
  if (intro) throw new Error(`${name}: text before the first "### " section`);
  if (!sections.length) throw new Error(`${name}: no "### " section (one of ${SECTIONS.join(', ')})`);
  for (const { title, body } of sections) {
    if (!SECTIONS.includes(title)) throw new Error(`${name}: unknown section "${title}" (one of ${SECTIONS.join(', ')})`);
    if (!/^- /.test(body)) throw new Error(`${name}: "${title}" must be a list of "- " lines`);
  }
  return { target: heading ? heading[1] : 'Unreleased', sections };
}

/** Every fragment of a repository: `[{ name, path, text }]`, sorted by name. */
export function readFragments(root) {
  const dir = join(root, FRAGMENTS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith('.md') && name !== 'README.md').sort()
    .map((name) => ({ name: `${FRAGMENTS_DIR}/${name}`, path: join(dir, name), text: readFileSync(join(dir, name), 'utf8') }));
}

function insertLines(block, title, body) {
  const at = block.search(new RegExp(`^### ${title}[ \\t]*$`, 'm'));
  if (at !== -1) {
    const line = block.indexOf('\n', at);
    const rest = (line === -1 ? '' : block.slice(line + 1)).replace(/^\n+/, '');
    return `${block.slice(0, line === -1 ? block.length : line)}\n${body}\n${rest.startsWith('- ') || !rest ? '' : '\n'}${rest}`;
  }
  // A new section goes before the first one that comes later in the usual order, else at the end.
  const later = SECTIONS.slice(SECTIONS.indexOf(title) + 1).map((name) => block.search(new RegExp(`^### ${name}[ \\t]*$`, 'm'))).filter((index) => index !== -1);
  const text = `### ${title}\n${body}\n`;
  if (later.length) { const index = Math.min(...later); return `${block.slice(0, index)}${text}\n${block.slice(index)}`; }
  return `${block.replace(/\s*$/, '')}\n\n${text}\n`;
}

/** CHANGELOG.md with the fragments' lines first in their sections. */
export function mergeFragments(changelog, fragments) {
  let out = String(changelog);
  for (const { name, text } of fragments) {
    const { target, sections } = parseFragment(text, name);
    const start = out.indexOf(`## [${target}]`);
    if (start === -1) throw new Error(`${name}: CHANGELOG.md has no "## [${target}]" section`);
    const next = out.indexOf('\n## [', start);
    const end = next === -1 ? out.length : next + 1;
    let block = out.slice(start, end);
    for (const { title, body } of sections) block = insertLines(block, title, body);
    out = out.slice(0, start) + block + out.slice(end);
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const fragments = readFragments(root);
    const path = join(root, 'CHANGELOG.md');
    const merged = mergeFragments(readFileSync(path, 'utf8'), fragments);
    if (process.argv.includes('--check')) {
      console.log(`Changelog files: ${fragments.length} read, all can be placed.`);
    } else {
      writeFileSync(path, merged);
      for (const fragment of fragments) rmSync(fragment.path);
      console.log(`Moved ${fragments.length} file${fragments.length === 1 ? '' : 's'} into CHANGELOG.md. Now run: npm run docs:gen`);
    }
  } catch (error) { console.error(error.message); process.exit(1); }
}
