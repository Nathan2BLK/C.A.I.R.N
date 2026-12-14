#!/usr/bin/env node
// Release notes for one version, from CHANGELOG.md: what the desktop app shows when it proposes the
// version, and the body of its GitHub release. Every release says why it is worth installing and
// what it means for brains, packs and settings (`### Why update`, `### Compatibility`, checked by
// scripts/release.mjs); those come first.
//
//   node scripts/release-notes.mjs <version> [--changelog <path>]
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REQUIRED_SECTIONS = ['Why update', 'Compatibility'];

/** The text under `## [<version>]` (or `## [Unreleased]`), or null. */
export function versionSection(changelog, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = changelog.match(new RegExp(`^## \\[${escaped}\\][^\\n]*\\r?\\n([\\s\\S]*?)(?=^## \\[|(?![\\s\\S]))`, 'm'));
  return match ? match[1].trim() : null;
}

/** `### Heading` sections in order, with any text before the first heading as `intro`. */
export function subsections(text) {
  const parts = text.split(/^### +(.+?)\s*$/m);
  const intro = parts[0].trim();
  const sections = [];
  for (let index = 1; index < parts.length; index += 2) sections.push({ title: parts[index].trim(), body: parts[index + 1].trim() });
  return { intro, sections };
}

/** Which required sections are missing or empty. */
export function missingSections(text) {
  const { sections } = subsections(text ?? '');
  return REQUIRED_SECTIONS.filter((title) => !sections.some((section) => section.title.toLowerCase() === title.toLowerCase() && section.body));
}

/** The notes with Why update and Compatibility first. */
export function releaseNotes(changelog, version) {
  const text = versionSection(changelog, version);
  if (text === null) throw new Error(`CHANGELOG.md has no section for ${version}`);
  const { intro, sections } = subsections(text);
  const rank = (title) => { const at = REQUIRED_SECTIONS.findIndex((name) => name.toLowerCase() === title.toLowerCase()); return at === -1 ? REQUIRED_SECTIONS.length : at; };
  const ordered = [...sections].sort((a, b) => rank(a.title) - rank(b.title));
  return [intro, ...ordered.map(({ title, body }) => `### ${title}\n\n${body}`)].filter(Boolean).join('\n\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [version, ...rest] = process.argv.slice(2);
  const at = rest.indexOf('--changelog');
  const path = at === -1 ? fileURLToPath(new URL('../CHANGELOG.md', import.meta.url)) : resolve(rest[at + 1]);
  try {
    if (!version) throw new Error('usage: node scripts/release-notes.mjs <version> [--changelog <path>]');
    process.stdout.write(`${releaseNotes(readFileSync(path, 'utf8'), version)}\n`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
