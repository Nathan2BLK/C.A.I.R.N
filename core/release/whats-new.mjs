import { existsSync, readFileSync } from 'node:fs';
import { docsPageFor } from '../docs/pages.mjs';
import { CAIRN_REPOSITORY } from '../pack-source/scaffold.mjs';
import { compareVersions, parseVersion } from '../spec/semver.mjs';
import { currentVersion } from '../version.mjs';
import { CHANGELOG_PATH, readSeen } from './changelog.mjs';
import { NEXT, STORIES_DIR, readStory, storyView } from './stories.mjs';
import { REQUIRED_SECTIONS, changelogVersions, subsections, versionSection } from './notes.mjs';

// "What's new": the release notes of CHANGELOG.md shaped for reading, in the hub (GET /api/changelog) and in
// GitHub release bodies (scripts/release-notes.mjs --github). One source, CHANGELOG.md, written as it is today
// (Keep a Changelog, `### Why update` and `### Compatibility` first); nothing here asks for a new format.
//
// A version's notes become: highlights (the `Why update` bullets, each split into its bold lead and the rest),
// compatibility (what it means for brains, packs and settings) and the other sections, item by item. Links to
// repository files are rewritten for where the notes are read: the local documentation (/docs/…) when the
// page is published and served, otherwise the file on GitHub.

export const REPOSITORY_URL = `https://github.com/${CAIRN_REPOSITORY}`;
export const WHATS_NEW_SCHEMA = 'cairn.whats-new/1';

// Section kinds, for the icon and the order of "Everything in this version".
const KINDS = { added: 'added', changed: 'changed', fixed: 'fixed', security: 'security', removed: 'removed', deprecated: 'removed', documentation: 'docs' };
const ORDER = ['Added', 'Changed', 'Fixed', 'Security', 'Deprecated', 'Removed', 'Documentation'];
const isRequired = (title) => REQUIRED_SECTIONS.some((name) => name.toLowerCase() === title.toLowerCase());
const rank = (title) => { const at = ORDER.findIndex((name) => name.toLowerCase() === title.toLowerCase()); return at === -1 ? ORDER.length : at; };

/**
 * The bullets of a section body, one string each (continuation lines and nested bullets joined to their item).
 * Text that is not a bullet (a paragraph) is its own item.
 */
export function sectionItems(body) {
  const items = [];
  let current = null;
  for (const line of String(body ?? '').split(/\r?\n/)) {
    if (!line.trim()) { current = null; continue; }
    const top = /^[-*] +(.*)$/.exec(line);
    if (top) { current = { text: top[1].trim() }; items.push(current); continue; }
    const nested = /^\s+[-*] +(.*)$/.exec(line);
    const text = nested ? nested[1].trim() : line.trim();
    if (current) current.text += `${nested ? '; ' : ' '}${text}`;
    else { current = { text }; items.push(current); }
  }
  return items.map(({ text }) => text);
}

/**
 * "**Lead sentence.** The rest" -> { title: 'Lead sentence', body: 'The rest' }; without a bold lead, the whole
 * text is the body. A trailing period or colon of the lead is dropped (it reads as a title).
 */
export function splitLead(text) {
  const match = /^\*\*(.+?)\*\*\s*(.*)$/s.exec(String(text).trim());
  if (!match) return { title: null, body: String(text).trim() };
  return { title: match[1].trim().replace(/[.:]$/, ''), body: match[2].trim() };
}

/** Where a link of CHANGELOG.md leads when read in the hub (`docs: 'local'`) or on GitHub (`docs: 'github'`). */
export function linkTarget(target, { docs = 'github', ref = 'main' } = {}) {
  const value = String(target).trim();
  if (/^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(value)) return value;
  const path = value.replace(/^\.\//, '');
  if (docs === 'local') {
    const local = docsPageFor(path);
    if (local) return local;
  }
  return `${REPOSITORY_URL}/blob/${ref}/${path}`;
}

/** Rewrites the `[text](target)` links of one Markdown string (images are left alone). */
export function rewriteLinks(markdown, options) {
  return String(markdown).replace(/(?<!!)\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_, text, target) => `[${text}](${linkTarget(target, options)})`);
}

/** One version's notes, shaped: { highlights, compatibility, sections, intro, total }. */
export function shapeNotes(text, options = {}) {
  const { intro, sections } = subsections(text ?? '');
  const items = (body) => (body ? sectionItems(rewriteLinks(body, options)) : []);
  const find = (name) => sections.find((section) => section.title.toLowerCase() === name.toLowerCase());
  const highlights = items(find('Why update')?.body).map(splitLead);
  const compatibility = items(find('Compatibility')?.body);
  const rest = sections.filter((section) => !isRequired(section.title) && section.body)
    .sort((a, b) => rank(a.title) - rank(b.title))
    .map(({ title, body }) => ({ title, kind: KINDS[title.toLowerCase()] ?? 'other', items: items(body).map(splitLead) }))
    .filter((section) => section.items.length);
  const total = rest.reduce((sum, section) => sum + section.items.length, 0);
  return { intro: intro ? rewriteLinks(intro, options) : '', highlights, compatibility, sections: rest, total };
}

const normalize = (text) => String(text).replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The report the hub shows. Versions newer than the running Cairn are left out (their notes are not installed
 * yet); Unreleased is `upcoming`, minus every item already in a released version (a pre-release keeps its notes
 * in Unreleased for the final release), and null when nothing is left.
 * `isNew`: newer than the version last read (`cairn changelog --mark-seen`, or opening the page); when nothing
 * was ever read, only the running version is new.
 */
export function whatsNewReport({ changelog, current = currentVersion(), home, docs = 'github', storiesDir = STORIES_DIR } = {}) {
  const running = parseVersion(current);
  if (!running) throw new Error(`The running Cairn has no valid version (${current})`);
  const seen = readSeen(home);
  const seenParsed = seen ? parseVersion(seen.version) : null;
  const options = { docs };
  // A story that cannot be read is left out (the notes still show); `cairn` tests and release.mjs catch it.
  const story = (name) => { try { return storyView(readStory(name, { dir: storiesDir }), name, { link: (path) => linkTarget(path, options) }); } catch { return null; } };
  const versions = [];
  let newer = 0;
  for (const { version, date } of changelogVersions(changelog)) {
    const parsed = parseVersion(version);
    if (!parsed) continue;
    if (compareVersions(parsed, running) > 0) { newer += 1; continue; }
    const heading = new RegExp(`^## \\[${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\][^\\n]*$`, 'm').exec(changelog)?.[0] ?? '';
    const installed = compareVersions(parsed, running) === 0;
    const isNew = seenParsed ? compareVersions(parsed, seenParsed) > 0 : installed;
    versions.push({
      version, date, installed, isNew,
      prerelease: Boolean(parsed.pre) || /pre-release/i.test(heading),
      ...shapeNotes(versionSection(changelog, version), options),
      story: story(version),
    });
  }
  versions.sort((a, b) => compareVersions(parseVersion(b.version), parseVersion(a.version)));

  let upcoming = null;
  const unreleased = versionSection(changelog, 'Unreleased');
  if (unreleased) {
    const released = new Set();
    for (const entry of versions) {
      for (const item of entry.highlights) released.add(normalize(`${item.title ?? ''}${item.body}`));
      for (const item of entry.compatibility) released.add(normalize(item));
      for (const section of entry.sections) for (const item of section.items) released.add(normalize(`${item.title ?? ''}${item.body}`));
    }
    const notes = shapeNotes(unreleased, options);
    const fresh = (item) => !released.has(normalize(`${item.title ?? ''}${item.body}`));
    const shaped = {
      highlights: notes.highlights.filter(fresh),
      compatibility: notes.compatibility.filter((item) => !released.has(normalize(item))),
      sections: notes.sections.map((section) => ({ ...section, items: section.items.filter(fresh) })).filter((section) => section.items.length),
    };
    shaped.total = shaped.sections.reduce((sum, section) => sum + section.items.length, 0);
    shaped.story = story(NEXT);
    if (shaped.highlights.length || shaped.compatibility.length || shaped.total || shaped.story) upcoming = shaped;
  }

  const unread = versions.filter((entry) => entry.isNew).length;
  return {
    schema: WHATS_NEW_SCHEMA,
    current,
    lastSeen: seen?.version ?? null,
    unread,
    newerInFile: newer,
    docs,
    repository: REPOSITORY_URL,
    upcoming,
    versions,
  };
}

/** Reads the CHANGELOG.md of the running Cairn (or `path`) and builds the report. */
export function readWhatsNew({ path = CHANGELOG_PATH, docsDir = null, ...options } = {}) {
  let changelog;
  try { changelog = readFileSync(path, 'utf8'); } catch (error) { throw new Error(`Cannot read the changelog of this Cairn (${path}): ${error.code ?? error.message}`); }
  const docs = options.docs ?? (docsDir && existsSync(docsDir) ? 'local' : 'github');
  return whatsNewReport({ changelog, ...options, docs });
}
