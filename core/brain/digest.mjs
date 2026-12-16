import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, relative } from 'node:path';

import { listForeignNotes, readForeignNote } from './foreign.mjs';
import { parseNote } from './frontmatter.mjs';
import { isRed } from './labels.mjs';
import { classificationAllowed } from './retrieval.mjs';
import { estimateTokens } from './text.mjs';
import { isRawLayerFile, listNotes } from './vault.mjs';
import { git as safeGit } from '../security/git.mjs';

// What changed in a brain over a window of days, from each note's own `created` / `updated` dates and,
// when the brain is a git repository, from git history. No model, no network: titles, summaries and
// paths only, never note bodies. Whatever is left out (private notes, notes above a classification
// ceiling, unreadable files, notes cut by a budget) is counted in the result, never dropped silently.

export const DIGEST_SCHEMA_VERSION = 1;
// Listed first, in this order: the note types a returning reader most needs to know about.
export const EMPHASIS_TYPES = Object.freeze(['decision', 'gotcha', 'release', 'procedure']);
// Statuses that mean a note stopped being current; a note in the window with one of these is a state change.
export const ENDED_STATUSES = Object.freeze(['superseded', 'deprecated', 'archived', 'retired', 'obsolete', 'done', 'closed', 'cancelled']);
export const DEFAULT_DIGEST_DAYS = 7;
const DATE = /^(\d{4}-\d{2}-\d{2})/;
const GIT_TIMEOUT_MS = 10_000;

function dateOf(value) {
  const match = DATE.exec(String(value ?? '').trim());
  return match ? match[1] : null;
}

/** Local calendar date (YYYY-MM-DD) of a Date. */
export function localDay(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** The first day of a window of `days` days ending today (today counts: --days 1 is today only). */
export function sinceDays(days, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  return localDay(start);
}

/** Validates a --since value: a real calendar date written YYYY-MM-DD. */
export function parseSince(value) {
  const day = dateOf(value);
  if (!day || day !== String(value).trim()) throw new Error('--since expects a date written YYYY-MM-DD');
  const [year, month, date] = day.split('-').map(Number);
  const check = new Date(year, month - 1, date);
  if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== date) {
    throw new Error(`--since is not a calendar date: ${value}`);
  }
  return day;
}

function list(value) {
  if (Array.isArray(value)) return value.map(String);
  return value ? [String(value)] : [];
}

function titleOf(path, body, props) {
  return String(props.title ?? body.match(/^#\s+(.+)$/m)?.[1] ?? basename(path, extname(path))).trim();
}

/**
 * Changes recorded by git since `since`, per vault-relative path: `added`, `modified`, `deleted`,
 * plus the number of commits read. `{ used: false, reason }` when the brain is not a git repository or
 * git cannot be run: the digest then relies on note dates alone, and says so.
 */
export function gitChanges(vault, since) {
  if (!existsSync(join(vault, '.git'))) return { used: false, reason: 'not a git repository' };
  let output;
  try {
    output = safeGit(vault, [
      '-c', 'core.quotePath=false', 'log', '-z', '--relative', '--name-status', '--no-renames', '--no-ext-diff', '--no-textconv',
      `--since=${since}T00:00:00`, '--format=%x01%H%x09%cs', '--', '*.md',
    ], { timeout: GIT_TIMEOUT_MS });
  } catch (error) {
    const reason = error.code === 'ENOENT' ? 'git is not installed' : error.code === 'unsafe-git-config' ? 'its own git settings would run a program: git not used' : 'git log failed';
    return { used: false, reason };
  }
  const files = new Map();
  let commits = 0;
  let commitDay = null;
  const tokens = output.split('\0');
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index].replace(/^\n+/, '');
    if (!token) continue;
    if (token.startsWith('\u0001')) {
      commits += 1;
      commitDay = token.split('\t')[1]?.trim() ?? null;
      continue;
    }
    const status = token[0];
    const path = tokens[index + 1];
    index += 1;
    if (!path || !['A', 'M', 'D', 'T'].includes(status)) continue;
    const rel = path.replaceAll('\\', '/');
    // git log lists the newest commit first: the first status seen for a file is its latest.
    const entry = files.get(rel) ?? { latest: status, added: false, day: commitDay };
    if (status === 'A') entry.added = true;
    files.set(rel, entry);
  }
  return { used: true, commits, files };
}

function* digestNotes(vault, foreign) {
  if (foreign) {
    for (const file of listForeignNotes(vault)) {
      try {
        yield { file, ...readForeignNote(vault, file, foreign) };
      } catch (error) {
        yield { file, path: relative(vault, file).replaceAll('\\', '/'), error };
      }
    }
    return;
  }
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    if (/^log\.md$/i.test(path)) continue;
    try {
      yield { file, path, parsed: parseNote(readFileSync(file, 'utf8')) };
    } catch (error) {
      yield { file, path, error };
    }
  }
}

/**
 * What changed in one brain since `since` (YYYY-MM-DD, inclusive).
 * @param {string} vault brain root
 * @param {object} options
 * @param {string} options.since first day of the window
 * @param {string|null} [options.audience] classification ceiling (cross-brain reads): notes above it are counted, not shown
 * @param {boolean} [options.mcp] leave out notes with privacy red (counted), as every MCP read does
 * @param {object|null} [options.foreign] foreign brain profile (see foreign.mjs); git is not read for it
 * @param {boolean} [options.git] read git history when the brain is a repository (default true)
 */
export function brainDigest(vault, {
  since, until = localDay(), audience = null, mcp = false, foreign = null, git = true, brain = null,
} = {}) {
  if (!since) throw new Error('brainDigest needs a since date');
  const history = !git ? { used: false, reason: 'not asked' }
    : foreign ? { used: false, reason: 'foreign brain: read without history' }
      : gitChanges(vault, since);
  const changes = history.used ? history.files : new Map();
  const hidden = { private: 0, classification: 0, unreadable: [] };
  const entries = [];
  const seen = new Set();
  let untyped = 0;
  for (const note of digestNotes(vault, foreign)) {
    seen.add(note.path);
    if (note.error) {
      hidden.unreadable.push({ path: note.path, reason: note.error.code ?? 'unreadable' });
      continue;
    }
    const { props, body } = note.parsed;
    if (!props.type) {
      if (changes.has(note.path)) untyped += 1;
      continue;
    }
    const created = dateOf(props.created);
    const updated = dateOf(props.updated);
    let mtimeDay = null;
    if (!created && !updated) {
      try {
        mtimeDay = localDay(statSync(note.file).mtime);
      } catch {
        mtimeDay = null;
      }
    }
    const tracked = changes.get(note.path);
    const createdInWindow = Boolean(created && created >= since && created <= until)
      || Boolean(tracked?.added);
    const updatedInWindow = Boolean(updated && updated >= since && updated <= until)
      || Boolean(tracked) || Boolean(mtimeDay && mtimeDay >= since && mtimeDay <= until);
    if (!createdInWindow && !updatedInWindow) continue;
    // Counted before anything about the note is used, so a hidden note never shapes the visible output.
    if (mcp && isRed(props)) { hidden.private += 1; continue; }
    if (!classificationAllowed(props.classification ?? null, audience)) { hidden.classification += 1; continue; }
    const fromDates = (created && created >= since) || (updated && updated >= since);
    const status = props.status ? String(props.status) : null;
    const supersedes = list(props.supersedes).map((link) => link.replace(/^\[\[|\]\]$/g, ''));
    entries.push({
      change: createdInWindow ? 'created' : 'updated',
      type: String(props.type),
      title: titleOf(note.path, body, props),
      summary: String(props.summary ?? ''),
      path: note.path,
      day: (createdInWindow ? created : updated) ?? tracked?.day ?? mtimeDay ?? updated ?? created,
      ...(status ? { status } : {}),
      ...(supersedes.length ? { supersedes } : {}),
      ...(isRawLayerFile(note.path, props) ? { raw: true } : {}),
      // Where the change was seen: the note's own dates, git only (dates not bumped), or the file time.
      source: fromDates ? 'dates' : tracked ? 'git' : 'file-time',
    });
  }
  const removed = history.used
    ? [...changes].filter(([path, entry]) => entry.latest === 'D' && !seen.has(path) && !existsSync(join(vault, path)))
      .map(([path]) => path).sort()
    : [];
  return assemble({ brain, since, until, entries, hidden, history, removed, untyped, crossBoundary: Boolean(audience || mcp) });
}

function order(a, b) {
  return String(b.day ?? '').localeCompare(String(a.day ?? '')) || a.title.localeCompare(b.title);
}

function assemble({ brain, since, until, entries, hidden, history, removed, untyped, crossBoundary }) {
  const byType = new Map();
  for (const entry of entries) {
    const group = byType.get(entry.type) ?? { type: entry.type, emphasis: EMPHASIS_TYPES.includes(entry.type), created: [], updated: [] };
    group[entry.change].push(entry);
    byType.set(entry.type, group);
  }
  const groups = [...byType.values()].sort((a, b) => {
    const left = EMPHASIS_TYPES.indexOf(a.type);
    const right = EMPHASIS_TYPES.indexOf(b.type);
    if (left !== right) return (left < 0 ? 99 : left) - (right < 0 ? 99 : right);
    return a.type.localeCompare(b.type);
  });
  for (const group of groups) {
    group.created.sort(order);
    group.updated.sort(order);
  }
  const stateChanges = entries
    .filter((entry) => ENDED_STATUSES.includes(String(entry.status ?? '').toLowerCase()) || entry.supersedes)
    .sort(order)
    .map(({ title, type, path, status, supersedes }) => ({ title, type, path, ...(status ? { status } : {}), ...(supersedes ? { supersedes } : {}) }));
  return {
    schemaVersion: DIGEST_SCHEMA_VERSION,
    ...(brain ? { brain } : {}),
    since,
    until,
    counts: {
      created: entries.filter(({ change }) => change === 'created').length,
      updated: entries.filter(({ change }) => change === 'updated').length,
      stateChanges: stateChanges.length,
      removed: removed.length,
    },
    groups,
    stateChanges,
    // Outside the owner's own vault, a removed file's name is not shown: its labels can no longer be checked.
    removed: crossBoundary ? [] : removed,
    git: history.used
      ? { used: true, commits: history.commits, gitOnly: entries.filter(({ source }) => source === 'git').length }
      : { used: false, reason: history.reason },
    notShown: {
      private: hidden.private,
      aboveClassification: hidden.classification,
      unreadable: hidden.unreadable.length,
      // Paths only in the owner's own vault, like removed files.
      unreadableFiles: crossBoundary ? [] : hidden.unreadable,
      untypedChanged: untyped,
      removedNames: crossBoundary ? removed.length : 0,
    },
  };
}

/** Every listed entry of a digest, in reading order: emphasis types first, created before updated. */
export function digestEntries(digest) {
  return digest.groups.flatMap((group) => [...group.created, ...group.updated]);
}

/**
 * Fits a digest into an estimated token budget, keeping the most important entries (emphasis types,
 * created before updated, newest first) and dropping summaries before dropping notes. What was cut is
 * stated in `cut`: the number of notes and summaries left out, per type.
 */
export function fitDigest(digest, budget) {
  const size = (value) => estimateTokens(JSON.stringify(value));
  if (size(digest) <= budget) return { ...digest, budget, tokens: size(digest), cut: { notes: 0, summaries: 0, byType: {} } };
  const fitted = structuredClone(digest);
  const cut = { notes: 0, summaries: 0, byType: {} };
  const drop = (type) => { cut.byType[type] = (cut.byType[type] ?? 0) + 1; };
  // 1. Summaries of the least important entries go first (they are the largest part).
  const entries = digestEntries(fitted).reverse();
  for (const entry of entries) {
    if (size(fitted) <= budget) break;
    if (entry.summary) {
      delete entry.summary;
      cut.summaries += 1;
    }
  }
  // 2. Then whole entries, least important first; state changes are kept, they are short.
  for (const group of [...fitted.groups].reverse()) {
    for (const key of ['updated', 'created']) {
      while (group[key].length && size(fitted) > budget) {
        group[key].pop();
        cut.notes += 1;
        drop(group.type);
      }
    }
  }
  fitted.groups = fitted.groups.filter((group) => group.created.length || group.updated.length);
  if (size(fitted) > budget) {
    cut.stateChanges = fitted.stateChanges.length;
    fitted.stateChanges = [];
  }
  return { ...fitted, budget, tokens: size({ ...fitted, cut }), cut };
}
