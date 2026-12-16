import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from '../fs/atomic.mjs';
import { cairnHome } from '../install/state.mjs';
import { compareVersions, parseVersion } from '../spec/semver.mjs';
import { currentVersion } from '../version.mjs';
import { changelogVersions, missingSections, subsections, versionSection, REQUIRED_SECTIONS } from './notes.mjs';
import { parseJson } from '../fs/json.mjs';

// `cairn changelog`: what changed since the version you last read about, from the CHANGELOG.md of
// the Cairn that is running (no network). The last version read is kept in
// ~/.cairn/state/changelog.json, written only by `cairn changelog --mark-seen`. Every version of the
// file that is not shown (newer than this Cairn, unparseable, before the window, Unreleased) is
// listed in `skipped` with the reason; nothing is left out silently.

export const CHANGELOG_PATH = fileURLToPath(new URL('../../CHANGELOG.md', import.meta.url));
export const DEFAULT_LAST = 1;

export const seenPath = (home) => join(cairnHome(home), 'state', 'changelog.json');

/** The version recorded by --mark-seen, or null (no file, unreadable, not a version). */
export function readSeen(home) {
  const path = seenPath(home);
  if (!existsSync(path)) return null;
  try {
    const value = parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    return parseVersion(value?.lastSeen) ? { version: value.lastSeen, markedAt: typeof value.markedAt === 'string' ? value.markedAt : null } : null;
  } catch {
    return null;
  }
}

export function markSeen({ home, version = currentVersion(), now = new Date() } = {}) {
  if (!parseVersion(version)) throw new Error(`Not a version: ${version}`);
  const previous = readSeen(home);
  const path = seenPath(home);
  // Marked already: the file is left as it is (a second run changes nothing, not even the date).
  if (previous?.version === version) return { path, version, previous: version, unchanged: true };
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomic(path, `${JSON.stringify({ schemaVersion: 1, lastSeen: version, markedAt: now.toISOString() }, null, 2)}\n`);
  return { path, version, previous: previous?.version ?? null };
}

const ORDER = [...REQUIRED_SECTIONS, 'Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'];
const rank = (title) => { const at = ORDER.findIndex((name) => name.toLowerCase() === title.toLowerCase()); return at === -1 ? ORDER.length : at; };

/**
 * The versions to show. Options (one window at most): `since` (versions after it), `last` (the N
 * newest up to this Cairn). Without either: after the recorded last-seen version, or only the current
 * version when none is recorded.
 * Returns { current, lastSeen, window: { mode, since?, last? }, versions: [{ version, date, intro,
 * sections: [{ title, body }], missing }], skipped: [{ version, reason }] }.
 */
export function changelogReport({ changelog, current = currentVersion(), home, since, last } = {}) {
  if (since !== undefined && last !== undefined) throw new Error('--since and --last cannot be combined');
  if (since !== undefined && !parseVersion(since)) throw new Error(`--since needs a version like 0.11.0, not "${since}"`);
  if (last !== undefined && (!Number.isInteger(last) || last < 1)) throw new Error('--last needs a whole number of versions, 1 or more');
  const currentParsed = parseVersion(current);
  if (!currentParsed) throw new Error(`The running Cairn has no valid version (${current})`);
  const seen = readSeen(home);
  const window = since !== undefined ? { mode: 'since', since }
    : last !== undefined ? { mode: 'last', last }
      : seen ? { mode: 'last-seen', since: seen.version }
        : { mode: 'current', last: DEFAULT_LAST };

  const skipped = [];
  if (versionSection(changelog, 'Unreleased') !== null) skipped.push({ version: 'Unreleased', reason: 'not released yet' });
  const eligible = [];
  for (const entry of changelogVersions(changelog)) {
    const parsed = parseVersion(entry.version);
    if (!parsed) { skipped.push({ version: entry.version, reason: 'not a version number' }); continue; }
    if (compareVersions(parsed, currentParsed) > 0) { skipped.push({ version: entry.version, reason: `newer than this Cairn (${current})` }); continue; }
    eligible.push({ ...entry, parsed });
  }
  eligible.sort((a, b) => compareVersions(b.parsed, a.parsed));
  let shown = eligible;
  if (window.since !== undefined) {
    const floor = parseVersion(window.since);
    shown = eligible.filter(({ parsed }) => compareVersions(parsed, floor) > 0);
  } else {
    shown = eligible.slice(0, window.last);
  }
  const before = eligible.length - shown.length;
  if (before > 0) skipped.push({ version: `${before} older version${before === 1 ? '' : 's'}`, reason: window.since !== undefined ? `at or before ${window.since}` : `outside the last ${window.last}` });

  const versions = shown.map(({ version, date }) => {
    const text = versionSection(changelog, version) ?? '';
    const { intro, sections } = subsections(text);
    return { version, date, intro, sections: [...sections].sort((a, b) => rank(a.title) - rank(b.title)), missing: missingSections(text) };
  });
  return { current, lastSeen: seen?.version ?? null, window, versions, skipped };
}

/** Reads the CHANGELOG.md of the running Cairn (or `path`) and builds the report. */
export function readChangelogReport({ path = CHANGELOG_PATH, ...options } = {}) {
  let changelog;
  try { changelog = readFileSync(path, 'utf8'); } catch (error) { throw new Error(`Cannot read the changelog of this Cairn (${path}): ${error.code ?? error.message}`); }
  return { changelog: path, ...changelogReport({ changelog, ...options }) };
}

export function formatChangelog(report) {
  const lines = [];
  const { window } = report;
  const scope = window.mode === 'last-seen' ? `since ${window.since}, the version you last marked as seen`
    : window.mode === 'since' ? `since ${window.since}`
      : window.mode === 'last' ? `the last ${window.last} version${window.last === 1 ? '' : 's'}`
        : 'this version (no version marked as seen yet)';
  lines.push(`Cairn ${report.current}: release notes, ${scope}.`);
  if (report.versions.length === 0) lines.push('', `Nothing new: you are up to date with ${report.current}.`);
  for (const entry of report.versions) {
    lines.push('', `## ${entry.version}${entry.date ? ` - ${entry.date}` : ''}`);
    if (entry.intro) lines.push('', entry.intro);
    for (const { title, body } of entry.sections) lines.push('', `### ${title}`, '', body);
    if (entry.missing.length) lines.push('', `(No ${entry.missing.join(' or ')} section in this version's notes.)`);
  }
  if (report.skipped.length) lines.push('', `Not shown: ${report.skipped.map(({ version, reason }) => `${version} (${reason})`).join('; ')}.`);
  if (report.lastSeen !== report.current) lines.push('', 'Run `cairn changelog --mark-seen` once you have read them.');
  return lines.join('\n');
}
