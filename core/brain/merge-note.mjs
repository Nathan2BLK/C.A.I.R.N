// Two versions of one note, changed apart from the same starting point, made into one note: nothing written by
// either person is lost, the result is a valid note, and no git conflict marker is ever written.
//
// Front matter, property by property: a property only one side changed takes that change. Changed by both:
//   privacy, classification   the strictest, even when only one side changed it (the other wrote its text
//                             believing the stricter label held)
//   updated, verified         the latest date
//   created                   the earliest
//   id                        never changes
//   lists (tags, sources...)  what both kept, plus what either added
//   status                    a retired note stays retired (superseded, deprecated, archived...)
//   anything else             the version already shared; the other goes to the Conflict section
// Body: see merge-text.mjs. A passage both rewrote keeps the shared version in place, and the other version is
// kept word for word in a `## Conflict` section at the end of the note, with `confidence: low` until someone
// settles it. `CONFLICT_MARK` in that section is how Cairn finds these notes again.
import { parseNote, serializeNote } from './frontmatter.mjs';
import { CLASSIFICATION_LEVELS, classificationOf, LABEL_KEYS, PRIVACY_LEVELS, privacyOf, strictest } from './labels.mjs';
import { joinText, mergeLines, sharedLines, splitText } from './merge-text.mjs';
import { RETIRED_STATUSES } from './retrieval.mjs';

export const CONFLICT_MARK = '<!-- cairn:conflict -->';
const CONFLICT_HEADING = '## Conflict';
const CONFLICT_TEXT = 'The same passage was changed twice at the same time. The note above holds the version that was shared first; the other version is kept here so that nothing is lost. Keep what is right above, then delete this section.';

const LATEST = new Set(['updated', 'verified']);
const EARLIEST = new Set(['created']);
const RETIRED = new Set([...RETIRED_STATUSES, 'retracted']);
const isRetired = (value) => typeof value === 'string' && RETIRED.has(value.trim().toLowerCase());

/** Does this note hold a Conflict section someone still has to settle? */
export const hasConflict = (text) => String(text).split(/\r?\n/).includes(CONFLICT_MARK);

// The front matter as blocks of raw lines, one per property, so what nobody touched is written back as it was
// (comments, quoting, YAML Cairn does not read). Null when the note has none.
function frontBlocks(lines) {
  if (lines[0] !== '---') return null;
  const end = lines.indexOf('---', 1);
  if (end < 0) return null;
  const blocks = new Map();
  let key = '';
  for (const line of lines.slice(1, end)) {
    const found = line.match(/^([A-Za-z_][\w-]*):/);
    if (found) key = found[1];
    blocks.set(key, [...(blocks.get(key) ?? []), line]);
  }
  return { blocks, body: lines.slice(end + 1) };
}

const same = (a, b) => (a === undefined || b === undefined ? a === b : a.length === b.length && a.every((line, index) => line === b[index]));
const list = (value) => (Array.isArray(value) ? value : value === undefined || value === '' ? [] : [value]).map(String);
const written = (key, value) => serializeNote({ [key]: value }, '').split('\n').slice(1, -2);

function mergeLists(base, ours, theirs) {
  const [had, our, their] = [base, ours, theirs].map((value) => new Set(list(value)));
  return [...new Set([...their, ...our])].filter((item) => (had.has(item) ? our.has(item) && their.has(item) : true));
}

// One property both sides changed: { value } to write, { keep } for a side's own lines, or a conflict.
function mergeProperty(key, base, ours, theirs) {
  if (key === 'id') return { keep: base === undefined ? 'theirs' : 'base' };
  if (LATEST.has(key) || EARLIEST.has(key)) {
    if (ours === undefined || theirs === undefined) return { keep: ours === undefined ? 'theirs' : 'ours' };
    const oursIsLater = String(ours) > String(theirs);
    return { keep: oursIsLater === LATEST.has(key) ? 'ours' : 'theirs' };
  }
  if (key === 'status' && isRetired(ours) !== isRetired(theirs)) return { keep: isRetired(ours) ? 'ours' : 'theirs' };
  if (Array.isArray(ours) || Array.isArray(theirs)) return { value: mergeLists(base, ours, theirs) };
  if (String(ours) === String(theirs)) return { keep: 'theirs' };
  return { keep: 'theirs', conflict: true };
}

function mergeFront(base, ours, theirs) {
  const props = Object.fromEntries(Object.entries({ base, ours, theirs }).map(([side, front]) => [side, front.props]));
  const sides = { base: base.blocks, ours: ours.blocks, theirs: theirs.blocks };
  const out = new Map();
  const conflicts = [];
  for (const key of new Set([...theirs.blocks.keys(), ...ours.blocks.keys()])) {
    const [from, our, their] = [sides.base.get(key), sides.ours.get(key), sides.theirs.get(key)];
    if (Object.hasOwn(LABEL_KEYS, key)) {
      const value = strictest(LABEL_KEYS[key], props.ours[key], props.theirs[key]);
      const keep = [their, our].find((lines, index) => lines && strictest(LABEL_KEYS[key], props[index ? 'ours' : 'theirs'][key]) === value);
      out.set(key, keep ?? (value ? written(key, value) : their ?? our));
      continue;
    }
    if (same(our, their)) { out.set(key, their); continue; }
    if (from && same(our, from)) { if (their) out.set(key, their); continue; }
    if (from && same(their, from)) { if (our) out.set(key, our); continue; }
    if (!our || !their) {
      // Added by one side only, or removed by one and changed by the other: the written one stays.
      out.set(key, our ?? their);
      continue;
    }
    if (key === '') { out.set(key, [...new Set([...their, ...our])]); continue; }
    const result = mergeProperty(key, props.base[key], props.ours[key], props.theirs[key]);
    if (result.conflict) conflicts.push({ property: key, ours: our });
    out.set(key, result.value ? written(key, result.value) : sides[result.keep].get(key) ?? their);
  }
  return { blocks: out, conflicts };
}

// The Conflict section Cairn wrote earlier, taken out of the body so it is merged entry by entry.
function takeConflicts(lines) {
  const mark = lines.indexOf(CONFLICT_MARK);
  const start = mark < 0 ? -1 : lines.lastIndexOf(CONFLICT_HEADING, mark);
  if (start < 0) return { body: lines, entries: [] };
  const next = lines.findIndex((line, index) => index > mark && /^#{1,2}\s/.test(line));
  const end = next < 0 ? lines.length : next;
  const entries = [];
  for (const line of lines.slice(mark + 1, end)) {
    if (line.startsWith('### ')) entries.push([line]);
    else if (entries.length) entries.at(-1).push(line);
  }
  const before = lines.slice(0, start);
  while (before.length && before.at(-1).trim() === '') before.pop();
  const after = lines.slice(end);
  return { body: [...before, ...(before.length && after.length ? [''] : []), ...after], entries: entries.map((entry) => entry.join('\n').trimEnd()) };
}

function headingAt(lines, index) {
  let fenced = false;
  let found = null;
  for (const line of lines.slice(0, index + 1)) {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && /^#{1,6}\s/.test(line)) found = line.replace(/^#+\s+/, '').trim();
  }
  return found;
}

const quoted = (lines) => lines.map((line) => (line ? `> ${line}` : '>'));

/**
 * Merge a note: { text, conflicts } where `conflicts` is how many passages or properties need a person.
 * `base` is null when both people created the note apart. `who` and `day` name the version kept aside.
 */
export function mergeNote(base, ours, theirs, { who = 'the other version', day = '' } = {}) {
  const format = splitText(theirs);
  const read = (text) => {
    const lines = splitText(text).lines;
    const front = frontBlocks(lines);
    const taken = takeConflicts(front ? front.body : lines);
    return { front: front && { blocks: front.blocks, props: parseNote(text).props }, ...taken };
  };
  const our = read(ours);
  const their = read(theirs);
  const from = base === null ? { front: null, body: sharedLines(our.body, their.body), entries: [] } : read(base);

  const kept = [];
  const signature = (place) => `### ${place}: version of ${who}${day ? `, ${day}` : ''}`;
  const empty = { blocks: new Map(), props: {} };
  let blocks = null;
  if (our.front || their.front) {
    const merged = mergeFront(from.front ?? empty, our.front ?? empty, their.front ?? empty);
    blocks = merged.blocks;
    for (const { property, ours: lines } of merged.conflicts) kept.push([signature(`Property ${property}`), '', ...quoted(lines)].join('\n'));
  }

  const body = mergeLines(from.body, our.body, their.body);
  for (const conflict of body.conflicts) {
    const place = headingAt(body.lines, conflict.at) ?? 'Start of the note';
    const text = conflict.ours.some((line) => line.trim()) ? quoted(conflict.ours) : ['This version removes the passage.'];
    kept.push([signature(place), '', ...text].join('\n'));
  }

  // Entries of an earlier merge: settled by one side means settled.
  const earlier = [...new Set([...their.entries, ...our.entries])]
    .filter((entry) => !from.entries.includes(entry) || (our.entries.includes(entry) && their.entries.includes(entry)));
  const entries = [...new Set([...earlier, ...kept])];
  if (kept.length && blocks?.has('confidence') && !/^confidence:\s*low\s*$/.test(blocks.get('confidence').join('\n'))) {
    blocks.set('confidence', ['confidence: low']);
  }
  const lines = [...(blocks ? ['---', ...[...blocks.values()].flat(), '---'] : []), ...body.lines];
  if (entries.length) {
    while (lines.length && lines.at(-1).trim() === '') lines.pop();
    lines.push('', CONFLICT_HEADING, '', CONFLICT_MARK, CONFLICT_TEXT, '', ...entries.join('\n\n').split('\n'));
  }
  const text = joinText(lines, { ...format, end: format.end || entries.length > 0 });

  // Read back: the merged note is never less strict than either version.
  const labels = [text, ours, theirs].map((version) => parseNote(version).props);
  if (privacyOf(labels[0]) !== strictest(PRIVACY_LEVELS, privacyOf(labels[1]), privacyOf(labels[2]))
    || classificationOf(labels[0]) !== strictest(CLASSIFICATION_LEVELS, classificationOf(labels[1]), classificationOf(labels[2]))) {
    throw new Error('the merged note would not keep the strictest privacy or classification label');
  }
  return { text, conflicts: kept.length };
}
