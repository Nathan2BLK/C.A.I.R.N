#!/usr/bin/env node
// Release notes for one version, from CHANGELOG.md: what the desktop app shows when it proposes the
// version, and the body of its GitHub release. Every release says why it is worth installing and
// what it means for brains, packs and settings (`### Why update`, `### Compatibility`, checked by
// scripts/release.mjs); those come first. The parser lives in core/release/notes.mjs (also used by
// `cairn changelog`); this script re-exports it.
//
//   node scripts/release-notes.mjs <version> [--changelog <path>]
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseNotes } from '../core/release/notes.mjs';

export { REQUIRED_SECTIONS, missingSections, releaseNotes, subsections, versionSection } from '../core/release/notes.mjs';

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
