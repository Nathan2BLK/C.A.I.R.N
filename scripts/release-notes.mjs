#!/usr/bin/env node
// Release notes for one version, from CHANGELOG.md: what the desktop app shows when it proposes the
// version, and the body of its GitHub release. Every release says why it is worth installing and
// what it means for brains, packs and settings (`### Why update`, `### Compatibility`, checked by
// scripts/release.mjs); those come first. The parser lives in core/release/notes.mjs (also used by
// `cairn changelog`); this script re-exports it.
//
//   node scripts/release-notes.mjs <version> [--changelog <path>]
//   node scripts/release-notes.mjs <version> --github [--repo <owner/name>]   the GitHub release body
//     (banner, highlights, compatibility, folded sections, links: core/release/github-notes.mjs); --linux when
//     the release carries the Linux packages
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseNotes } from '../core/release/notes.mjs';

export { REQUIRED_SECTIONS, missingSections, releaseNotes, subsections, versionSection } from '../core/release/notes.mjs';

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [version, ...rest] = process.argv.slice(2);
  const at = rest.indexOf('--changelog');
  const path = at === -1 ? fileURLToPath(new URL('../CHANGELOG.md', import.meta.url)) : resolve(rest[at + 1]);
  const repoAt = rest.indexOf('--repo');
  const repository = repoAt === -1 ? null : rest[repoAt + 1];
  try {
    if (!version || version.startsWith('--')) throw new Error('usage: node scripts/release-notes.mjs <version> [--changelog <path>] [--github [--repo <owner/name>]]');
    if (repository !== null && !/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) throw new Error('--repo needs owner/name');
    const changelog = readFileSync(path, 'utf8');
    // The GitHub layout is loaded only when asked: release.mjs runs this script with the parser alone.
    const github = rest.includes('--github') ? (await import('../core/release/github-notes.mjs')).githubReleaseNotes : null;
    process.stdout.write(github ? github(changelog, version, { repository, linux: rest.includes('--linux') }) : `${releaseNotes(changelog, version)}\n`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
