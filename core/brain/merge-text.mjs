// Three-way merge of note text, line by line, that never writes a conflict marker and never drops a line.
//
// `base` is the text both people started from, `theirs` the version already shared, `ours` the one being
// merged into it. Changes in different places are both applied. Lines added at the same place by both are both
// kept (theirs first). When both rewrote the same passage, theirs stays in place and ours is returned in
// `conflicts`: the caller decides where to keep it (merge-note.mjs puts it in the note's Conflict section).
//
// Notes are prose, one paragraph per line more often than not, so two finer rules apply: two changes on
// neighbouring lines are independent unless both lines are prose of one paragraph, and a single line changed by
// both is compared sentence by sentence before it counts as a conflict.

// Above this many cells the middle of a file is taken as one change instead of being aligned.
const MAX_CELLS = 16_000_000;

const HEADING = /^#{1,6}\s/;
const LIST = /^\s*(?:[-*+]|\d+[.)])\s/;
const TABLE = /^\s*\|/;
const FENCE = /^\s*(?:```|~~~)/;
const blank = (line) => line.trim() === '';
const prose = (line) => line !== undefined && !blank(line) && !HEADING.test(line) && !LIST.test(line) && !TABLE.test(line) && !FENCE.test(line);
const sameLines = (a, b) => a.length === b.length && a.every((line, index) => line === b[index]);

/** Pairs [i, j] of equal lines, in order: a longest common subsequence of `a` and `b`. */
export function matches(a, b, usable = () => true) {
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  const head = [];
  const tail = [];
  while (start < endA && start < endB && a[start] === b[start]) {
    if (usable(a[start])) head.push([start, start]);
    start += 1;
  }
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
    if (usable(a[endA])) tail.push([endA, endB]);
  }
  tail.reverse();
  const n = endA - start;
  const m = endB - start;
  if (!n || !m || n * m > MAX_CELLS) return [...head, ...tail];
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] = a[start + i] === b[start + j] && usable(a[start + i])
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const middle = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[start + i] === b[start + j] && usable(a[start + i])) { middle.push([start + i, start + j]); i += 1; j += 1; }
    else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i += 1;
    else j += 1;
  }
  return [...head, ...middle, ...tail];
}

// What `side` changed in `base`: [{ from, to, lines }] replaces base[from, to) by `lines` (from === to: added).
function changes(base, side, name) {
  const result = [];
  let i = 0;
  let j = 0;
  for (const [nextI, nextJ] of [...matches(base, side), [base.length, side.length]]) {
    if (nextI > i || nextJ > j) result.push({ side: name, from: i, to: nextI, lines: side.slice(j, nextJ) });
    i = nextI + 1;
    j = nextJ + 1;
  }
  return result;
}

const lastWritten = (lines) => lines.findLast((line) => !blank(line));
const firstWritten = (lines) => lines.find((line) => !blank(line));

// Two runs of lines one after the other, without gluing two paragraphs into one or splitting a list in two.
function follow(first, second) {
  if (!first.length || !second.length) return [...first, ...second];
  const before = lastWritten(first);
  const after = firstWritten(second);
  if (before === undefined || after === undefined) return [...first, ...second];
  const oneList = (LIST.test(before) && LIST.test(after)) || (TABLE.test(before) && TABLE.test(after));
  if (oneList) {
    let end = first.length;
    while (end > 0 && blank(first[end - 1])) end -= 1;
    return [...first.slice(0, end), ...second.slice(second.findIndex((line) => !blank(line))), ...first.slice(end)];
  }
  return blank(first.at(-1)) || blank(second[0]) ? [...first, ...second] : [...first, '', ...second];
}

/** Everything both sides added at one place, theirs first; a heading both added is written once. */
function addBoth(theirs, ours) {
  if (sameLines(theirs, ours)) return theirs;
  // Inside a code block a line that looks like a heading is not one, so nothing is aligned.
  const pairs = [...theirs, ...ours].some((line) => FENCE.test(line)) ? [] : matches(theirs, ours, (line) => HEADING.test(line));
  const out = [];
  let i = 0;
  let j = 0;
  for (const [nextI, nextJ] of [...pairs, [theirs.length, ours.length]]) {
    const theirPart = theirs.slice(i, nextI);
    const ourPart = ours.slice(j, nextJ);
    out.push(...(sameLines(theirPart, ourPart) ? theirPart : follow(theirPart, ourPart)));
    if (nextI < theirs.length) out.push(theirs[nextI]);
    i = nextI + 1;
    j = nextJ + 1;
  }
  return out;
}

const applied = (base, from, to, list) => {
  const out = [];
  let at = from;
  for (const change of list) {
    out.push(...base.slice(at, change.from), ...change.lines);
    at = change.to;
  }
  return [...out, ...base.slice(at, to)];
};

function groups(base, list) {
  const result = [];
  for (const change of list) {
    const last = result.at(-1);
    const added = change.from === change.to;
    const overlaps = last && (change.from < last.to
      // The same place, added to by both.
      || (added && last.from === last.to && last.from === change.from)
      // Neighbouring lines of one paragraph.
      || (change.from === last.to && !added && last.from !== last.to && prose(base[last.to - 1]) && prose(base[change.from])));
    if (overlaps) {
      last.to = Math.max(last.to, change.to);
      last.items.push(change);
    } else result.push({ from: change.from, to: change.to, items: [change] });
  }
  return result;
}

const sentences = (line) => line.split(/(?<=[.!?;:])(?=\s)/);

function mergeLists(base, ours, theirs, { refine, add = addBoth }) {
  const all = [...changes(base, theirs, 'theirs'), ...changes(base, ours, 'ours')]
    .sort((a, b) => a.from - b.from || (a.from === a.to ? 0 : 1) - (b.from === b.to ? 0 : 1) || a.to - b.to);
  const out = [];
  const conflicts = [];
  let at = 0;
  for (const group of groups(base, all)) {
    out.push(...base.slice(at, group.from));
    at = group.to;
    const their = applied(base, group.from, group.to, group.items.filter((item) => item.side === 'theirs'));
    const our = applied(base, group.from, group.to, group.items.filter((item) => item.side === 'ours'));
    const sides = new Set(group.items.map((item) => item.side));
    if (sides.size === 1) out.push(...(sides.has('ours') ? our : their));
    else if (sameLines(their, our)) out.push(...their);
    else if (group.from === group.to) out.push(...add(their, our));
    else {
      const finer = refine ? refine(base.slice(group.from, group.to), our, their) : null;
      if (finer) out.push(...finer);
      else {
        conflicts.push({ at: out.length, ours: our, theirs: their });
        out.push(...their);
      }
    }
  }
  return { lines: [...out, ...base.slice(at)], conflicts };
}

// One line changed by both in different sentences: both changes, or null when they meet.
function bySentence(base, ours, theirs) {
  if (base.length !== 1 || ours.length !== 1 || theirs.length !== 1) return null;
  const [from, our, their] = [base[0], ours[0], theirs[0]].map(sentences);
  const mine = changes(from, our, 'ours');
  const others = changes(from, their, 'theirs');
  // Touching counts as meeting here: two sentences written at one spot need a person.
  if (mine.some((a) => others.some((b) => a.from <= b.to && b.from <= a.to))) return null;
  const list = [...mine, ...others].sort((a, b) => a.from - b.from);
  return [applied(from, 0, from.length, list).join('')];
}

/** Merge three lists of lines: { lines, conflicts: [{ at, ours, theirs }] } (`at`: index in `lines`). */
export function mergeLines(base, ours, theirs) {
  return mergeLists(base, ours, theirs, { refine: bySentence });
}

/**
 * Merge a file that is a plain list of lines (log.md, .gitignore): every line of both is kept, theirs first,
 * a line removed by one and untouched by the other is removed. Never a conflict.
 */
export function mergeUnion(base, ours, theirs) {
  const all = (their, our) => { const had = new Set(their); return [...their, ...our.filter((line) => !had.has(line))]; };
  return mergeLists(base, ours, theirs, { add: all, refine: (_, our, their) => all(their, our) }).lines;
}

/** The starting point of two texts written apart (no common version): the written lines they share, in order. */
export function sharedLines(ours, theirs) {
  return matches(theirs, ours, (line) => !blank(line)).map(([index]) => theirs[index]);
}

/** Text as lines, without the last line break: { lines, eol, bom, end }. `join` writes it back the same way. */
export function splitText(text) {
  const bom = text.startsWith('\uFEFF');
  const raw = bom ? text.slice(1) : text;
  const eol = raw.match(/\r\n|\n|\r/)?.[0] ?? '\n';
  const plain = raw.replace(/\r\n|\r/g, '\n');
  const end = plain.endsWith('\n');
  const body = end ? plain.slice(0, -1) : plain;
  return { lines: body === '' && !end ? [] : body.split('\n'), eol, bom, end };
}

export function joinText(lines, { eol = '\n', bom = false, end = true } = {}) {
  return `${bom ? '\uFEFF' : ''}${lines.join(eol)}${end && lines.length ? eol : ''}`;
}
