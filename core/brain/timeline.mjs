// `cairn brain timeline`: a project's history from its notes (decisions, releases, milestones and which
// note replaced which), as a Mermaid `timeline`, a Markdown list or JSON, for a presentation or a review.
// Read-only and deterministic. Only public and internal notes are shown unless the owner asks for all of
// them; what is hidden, undated, before --since or cut by the cap is counted, never dropped silently.
import { readFileSync } from 'node:fs';
import { basename, extname, relative } from 'node:path';
import { parseNote } from './frontmatter.mjs';
import { classificationOf } from './labels.mjs';
import { isRetired } from './retrieval.mjs';
import { fold } from './text.mjs';
import { isRawLayerFile, listNotes } from './vault.mjs';

export const DEFAULT_TYPES = Object.freeze(['decision', 'release', 'milestone']);
export const DEFAULT_MAX = 50;
export const MAX_LABEL = 80;
export const SHOWN_CLASSES = Object.freeze(['public', 'internal']);
const DATE_FIELDS = ['date', 'decided', 'released', 'released_on', 'created'];
const SKIP_PATH = /^(journal\/|templates\/|log\.md$)/i;

function listValue(value) {
  if (Array.isArray(value)) return value.map(String);
  return value === undefined || value === null || value === '' ? [] : [String(value)];
}

function linkTarget(value) {
  return String(value).trim().replace(/^\[\[|\]\]$/g, '').split('|')[0].split('#')[0].trim();
}

export function dayOf(value) {
  const match = String(value ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== match[0] ? null : match[0];
}

function idDay(id) {
  const match = String(id ?? '').match(/^([0-9a-f]{8})-([0-9a-f]{4})-7/i);
  return match ? new Date(Number.parseInt(`${match[1]}${match[2]}`, 16)).toISOString().slice(0, 10) : null;
}

function singular(word) {
  const folded = fold(word);
  return folded.endsWith('s') ? folded.slice(0, -1) : folded;
}

/** The kind a note counts as, among those asked: its type, else a tag, else a folder name (Releases -> release). */
function kindOf(path, props, kinds) {
  const type = props.type ? fold(String(props.type)) : null;
  if (type && kinds.has(type)) return type;
  for (const tag of listValue(props.tags)) {
    const folded = fold(tag.replace(/^#/, ''));
    if (kinds.has(folded)) return folded;
  }
  for (const folder of path.split('/').slice(0, -1)) {
    const folded = singular(folder);
    if (kinds.has(folded)) return folded;
  }
  return null;
}

function titleOf(path, body, props) {
  return String(props.title ?? body.match(/^#\s+(.+)$/m)?.[1] ?? basename(path, extname(path))).trim();
}

/** A label safe inside a Mermaid timeline: one line, no separator, comment or markup character. */
export function mermaidLabel(text, max = MAX_LABEL) {
  let label = String(text)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/%%/g, '%')
    .replace(/:/g, ' -')
    .replace(/;/g, ',')
    .replace(/#/g, 'no. ')
    .replace(/[<{[]/g, '(')
    .replace(/[>}\]]/g, ')')
    .replace(/[`"\\]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if ([...label].length > max) label = `${[...label].slice(0, max - 1).join('').trimEnd()}…`;
  return label || '(untitled)';
}

/** Inline Markdown text: characters that would format, link or open HTML are escaped. */
export function markdownText(text) {
  return String(text).replace(/[\r\n\t]+/g, ' ').replace(/([\\`*_[\]<>|#!~])/g, '\\$1').trim();
}

/**
 * The history of a brain. `kinds` are the note kinds shown; `since` a YYYY-MM-DD; `allClasses` shows
 * confidential and restricted notes too (the owner's own brain only: the CLI refuses it for another brain).
 */
export function buildTimeline(vault, { kinds = DEFAULT_TYPES, since = null, allClasses = false, max = DEFAULT_MAX } = {}) {
  const wanted = new Set(kinds.map((kind) => fold(kind)));
  const all = [];
  const skipped = { hiddenByClassification: 0, undated: [], beforeSince: 0, unreadable: 0 };
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    if (SKIP_PATH.test(path)) continue;
    let parsed;
    try {
      parsed = parseNote(readFileSync(file, 'utf8'));
    } catch {
      skipped.unreadable += 1;
      continue;
    }
    const { props, body } = parsed;
    if (isRawLayerFile(path, props)) continue;
    const visible = allClasses || SHOWN_CLASSES.includes(String(classificationOf(props) ?? ''));
    all.push({ path, props, body, visible, title: titleOf(path, body, props) });
  }
  // Name lookup for supersede links: file name, title, alias.
  const byName = new Map();
  for (const note of all) {
    for (const name of [basename(note.path, '.md'), note.path.replace(/\.md$/i, ''), note.title, ...listValue(note.props.aliases)]) {
      const key = fold(name);
      if (key && !byName.has(key)) byName.set(key, note);
    }
  }
  const named = (target) => {
    const note = byName.get(fold(linkTarget(target)));
    if (!note) return { title: linkTarget(target), path: null };
    return note.visible ? { title: note.title, path: note.path } : { title: 'a note not shown here', path: null, hidden: true };
  };

  const entries = [];
  for (const note of all) {
    const kind = kindOf(note.path, note.props, wanted);
    if (!kind) continue;
    if (!note.visible) {
      skipped.hiddenByClassification += 1;
      continue;
    }
    const date = DATE_FIELDS.map((field) => dayOf(note.props[field])).find(Boolean) ?? idDay(note.props.id);
    if (!date) {
      skipped.undated.push(note.path);
      continue;
    }
    if (since && date < since) {
      skipped.beforeSince += 1;
      continue;
    }
    const replaced = listValue(note.props.supersedes).map(named);
    entries.push({
      date,
      kind,
      title: note.title,
      path: note.path,
      status: note.props.status ? String(note.props.status) : null,
      retired: isRetired(note.props.status),
      replaced,
      ...(note.props.superseded_by ? { replacedBy: named(listValue(note.props.superseded_by)[0]) } : {}),
    });
  }
  entries.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title) || a.path.localeCompare(b.path));
  // The most recent entries are kept: a history is read up to today.
  const cut = entries.length > max ? entries.slice(0, entries.length - max) : [];
  const shown = entries.slice(cut.length);
  // Supersede chains: "X replaced Y on date", from the replacing note's side.
  const chains = shown.flatMap((entry) => entry.replaced.map((old) => ({ date: entry.date, by: entry.title, byPath: entry.path, replaced: old.title, replacedPath: old.path })));
  skipped.undated.sort();
  return {
    schemaVersion: 1,
    kinds: [...wanted],
    since,
    classes: allClasses ? 'all' : [...SHOWN_CLASSES],
    entries: shown,
    chains,
    cut: { count: cut.length, ...(cut.length ? { from: cut[0].date, to: cut.at(-1).date } : {}), max },
    skipped,
  };
}

function eventText(entry) {
  const parts = [`${entry.kind[0].toUpperCase()}${entry.kind.slice(1)} ${entry.title}`];
  if (entry.retired) parts[0] += ` (${entry.status})`;
  const replaced = entry.replaced.map(({ title }) => title);
  return { head: parts[0], replaced };
}

export function timelineMermaid(timeline, { title = 'Project history' } = {}) {
  const lines = ['timeline', `    title ${mermaidLabel(title)}`];
  let year = null;
  const byDate = new Map();
  for (const entry of timeline.entries) byDate.set(entry.date, [...(byDate.get(entry.date) ?? []), entry]);
  for (const [date, entries] of byDate) {
    if (date.slice(0, 4) !== year) {
      year = date.slice(0, 4);
      lines.push(`    section ${year}`);
    }
    const events = entries.map((entry) => {
      const { head, replaced } = eventText(entry);
      return mermaidLabel(replaced.length ? `${head}, replaced ${replaced.join(', ')}` : head);
    });
    lines.push(`        ${date} : ${events.join(' : ')}`);
  }
  if (!timeline.entries.length) lines.push('    section No entries', '        none : Nothing to show for these kinds and dates');
  return `${lines.join('\n')}\n`;
}

export function timelineMarkdown(timeline, { title = 'Project history' } = {}) {
  const lines = [`## ${markdownText(title)}`, ''];
  for (const entry of timeline.entries) {
    const { head, replaced } = eventText(entry);
    lines.push(`- **${entry.date}** ${markdownText(head)}${replaced.length ? `, replaced ${replaced.map(markdownText).join(', ')} on ${entry.date}` : ''} (\`${entry.path.replaceAll('`', "'")}\`)`);
  }
  if (!timeline.entries.length) lines.push('- Nothing to show for these kinds and dates.');
  const notes = timelineNotices(timeline);
  if (notes.length) lines.push('', ...notes.map((note) => `_${markdownText(note)}_`));
  return `${lines.join('\n')}\n`;
}

/** Plain sentences for everything left out, so a reader of the diagram knows it is not the whole story. */
export function timelineNotices(timeline) {
  const notes = [];
  const { cut, skipped } = timeline;
  if (cut.count) notes.push(`${cut.count} older entr${cut.count === 1 ? 'y' : 'ies'} (${cut.from} to ${cut.to}) not shown: at most ${cut.max} are kept (--max).`);
  if (skipped.hiddenByClassification) notes.push(`${skipped.hiddenByClassification} confidential or restricted note(s) not shown (--all-classes shows them, own brain only).`);
  if (skipped.beforeSince) notes.push(`${skipped.beforeSince} entr${skipped.beforeSince === 1 ? 'y' : 'ies'} before ${timeline.since} not shown.`);
  if (skipped.undated.length) notes.push(`${skipped.undated.length} note(s) without a date not shown: ${skipped.undated.slice(0, 5).join(', ')}${skipped.undated.length > 5 ? ', ...' : ''}.`);
  if (skipped.unreadable) notes.push(`${skipped.unreadable} file(s) could not be read.`);
  return notes;
}
