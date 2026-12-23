#!/usr/bin/env node
// Keeps the release notes current as pull requests merge: a pull request that changes what Cairn ships
// (the CLI, the hub, the app, packs, adapters...) adds a file in changelog.d/ (see its README.md), or at
// least one line under `## [Unreleased]` in CHANGELOG.md. Those lines become the app's "What's new" page, the update window and the GitHub release.
//
//   node scripts/changelog-check.mjs [--base <git ref>]   (default HEAD^1: the base side of a PR merge commit)
//
// Not needed: docs, tests, CI and tooling only (see SHIPPED below), Dependabot, or a pull request labelled
// "no changelog" (CI passes the labels in CAIRN_PR_LABELS). Exit 1 with what to write when a line is missing.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { subsections, versionSection } from '../core/release/notes.mjs';
import { sectionItems } from '../core/release/whats-new.mjs';
import { FRAGMENTS_DIR, mergeFragments, parseFragment, readFragments } from './changelog-fragments.mjs';

// What a person installs: a change here is a change someone may notice.
export const SHIPPED = ['cli/', 'core/', 'hub/', 'adapters/', 'brain-adapters/', 'brain-templates/', 'packs/', 'vault-template/', 'desktop/', 'package.json'];
const NOT_SHIPPED = [/^hub\/ui\/mock\//, /\.test\.mjs$/, /^packs\/[^/]+\/README\.md$/];
export const SKIP_LABEL = 'no changelog';

/** The Unreleased lines of a CHANGELOG.md text, normalised (one string per item, every section). */
export function unreleasedItems(changelog) {
  const text = versionSection(String(changelog ?? ''), 'Unreleased');
  if (!text) return new Set();
  const { intro, sections } = subsections(text);
  const items = [...sectionItems(intro), ...sections.flatMap((section) => sectionItems(section.body))];
  return new Set(items.map((item) => item.replace(/\s+/g, ' ').trim()).filter(Boolean));
}

/**
 * { ok, shipped: [files], added: n, reason } for a pull request: `files` it changes, the CHANGELOG.md
 * before and after, the changelog.d/ files it adds or changes, its labels and author.
 */
export function changelogVerdict({ files, before, after, fragments = [], labels = [], actor = '' }) {
  const shipped = files.filter((file) => SHIPPED.some((prefix) => file === prefix || file.startsWith(prefix)) && !NOT_SHIPPED.some((re) => re.test(file)));
  const old = unreleasedItems(before);
  const written = fragments.flatMap(({ name, text }) => parseFragment(text, name).sections.flatMap((section) => sectionItems(section.body)));
  const added = [...unreleasedItems(after)].filter((item) => !old.has(item)).length + written.length;
  if (!shipped.length) return { ok: true, shipped, added, reason: 'nothing Cairn ships changed' };
  if (added) return { ok: true, shipped, added, reason: `${added} new line${added === 1 ? '' : 's'}` };
  if (labels.map((label) => label.trim().toLowerCase()).includes(SKIP_LABEL)) return { ok: true, shipped, added, reason: `labelled "${SKIP_LABEL}"` };
  if (/^dependabot(\[bot\])?$/i.test(actor)) return { ok: true, shipped, added, reason: 'Dependabot update' };
  return { ok: false, shipped, added, reason: 'no new line' };
}

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--base');
  const base = at === -1 ? 'HEAD^1' : process.argv[at + 1];
  try {
    if (!/^[\w./^~-]+$/.test(base ?? '')) throw new Error('--base needs a git ref');
    const files = git(['diff', '--name-only', base, 'HEAD']).split('\n').filter(Boolean);
    let before = '';
    try { before = git(['show', `${base}:CHANGELOG.md`]); } catch { before = ''; }
    const after = readFileSync(fileURLToPath(new URL('../CHANGELOG.md', import.meta.url)), 'utf8');
    // Every file must fit, whoever wrote it: a broken one would stop the release.
    const all = readFragments(fileURLToPath(new URL('..', import.meta.url)));
    mergeFragments(after, all);
    const fragments = all.filter((fragment) => files.includes(fragment.name));
    const labels = String(process.env.CAIRN_PR_LABELS ?? '').split(',').filter(Boolean);
    const verdict = changelogVerdict({ files, before, after, fragments, labels, actor: process.env.CAIRN_PR_ACTOR ?? '' });
    if (verdict.ok) {
      console.log(`Changelog: OK (${verdict.reason}).`);
    } else {
      console.error([
        `Changelog: this pull request changes what Cairn ships (${verdict.shipped.slice(0, 5).join(', ')}${verdict.shipped.length > 5 ? `, and ${verdict.shipped.length - 5} more` : ''}) but adds no changelog line.`,
        `Add a file ${FRAGMENTS_DIR}/<name>.md with a line under Added, Changed, Fixed or Security (see ${FRAGMENTS_DIR}/README.md), written for the person who uses Cairn: what they will notice, in plain words (a bold lead sentence, then the details).`,
        'If it is something no one will notice, label the pull request "no changelog".',
      ].join('\n'));
      process.exit(1);
    }
  } catch (error) {
    console.error(`Changelog check could not run: ${error.message}`);
    process.exit(1);
  }
}
