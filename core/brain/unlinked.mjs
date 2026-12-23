// Missing links: a note whose text names another note without linking it ("the release train" in a brain that has
// a note called "Release train"). Obsidian calls them unlinked mentions. Read only, plain matching, no model:
// the longest name wins at each place, names are folded (case, accents), and a name that says too little to be
// sure of (a common word, a word most notes use, a name two notes share) is left out: a short list that is
// right beats a long one nobody reads.
import { basename } from 'node:path';
import { fold, isStopword } from './text.mjs';

export const MAX_UNLINKED = 2000;
const WORD = /[\p{L}\p{N}]+/gu;
// File names that name a place, not a subject.
const GENERIC = new Set(['readme', 'index', 'home', 'log', 'notes', 'todo', 'inbox', 'overview', 'changelog', 'glossary', 'license', 'template', 'untitled']);
// Text that is not prose, or already a link: blanked, so a name never spans it.
const NOT_PROSE = [
  /^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, /`[^`\n]*`/g, /!?\[\[[^\]]*\]\]/g, /!?\[[^\]]*\]\([^)]*\)/g, /<!--[\s\S]*?-->/g, /\bhttps?:\/\/\S+/gi, /%%[\s\S]*?%%/g,
];
const BREAK = ' \u0001 '; // never part of a name
const prose = (body) => NOT_PROSE.reduce((text, re) => text.replace(re, BREAK), String(body ?? '')).replace(/^#{1,6}\s.*$/gm, (line) => `${line}${BREAK}`);
// Between two words: the end of a sentence, a paragraph, a list item or a table cell. A line that only wraps is not an end.
const ENDS = /[.!?;:\u0001|()]|\n\s*(?:\n|[-*+>#]|\d+[.)])/;

/** The words of a text, folded, with what was written; the end of a sentence or blanked text breaks a name. */
function words(text) {
  const out = [];
  let end = 0;
  for (const m of text.matchAll(WORD)) {
    out.push({ raw: m[0], key: fold(m[0]), broken: ENDS.test(text.slice(end, m.index)) });
    end = m.index + m[0].length;
  }
  return out;
}

// One word is a name only when it is written like one: "PoseidonDB", "RC4", "Kubernetes" (exact capitals; a plain
// capital only counts inside a sentence, since every sentence starts with one), never "release".
const distinctive = (raw) => raw.length >= 3 && /\p{L}/u.test(raw) && (/\p{N}/u.test(raw) || /.\p{Lu}/u.test(raw));
const properNoun = (raw) => raw.length >= 5 && /^\p{Lu}/u.test(raw);

function nameEntry(name) {
  const parts = words(String(name));
  if (!parts.length || parts.length > 8 || parts.some((p, i) => i && p.broken)) return null;
  if (!parts.some((p) => /\p{L}/u.test(p.raw))) return null; // a date or a number
  const keys = parts.map((p) => p.key);
  if (keys.length === 1) {
    const raw = parts[0].raw;
    if (GENERIC.has(keys[0]) || isStopword(keys[0]) || !(distinctive(raw) || properNoun(raw))) return null;
    return { keys, exact: raw, midSentence: !distinctive(raw) };
  }
  if (keys.join('').length < 6 || keys.filter((k) => !isStopword(k)).length < 1) return null;
  return { keys, exact: null };
}

/**
 * @param {Array<{path: string, title: string, props?: object, body: string}>} notes the notes the reader may see, and only those
 * @param {(a: string, b: string) => boolean} linked true when the two notes already link, either way
 * @param {{max?: number}} [options]
 * @returns {{pairs: Array<{source: string, target: string, name: string, count: number}>, total: number}} most named first
 */
export function unlinkedMentions(notes, linked, { max = MAX_UNLINKED } = {}) {
  const index = new Map(); // first word -> entries, longest first
  const owners = new Map(); // folded name -> Set of notes carrying it
  const entries = [];
  for (const note of notes) {
    const aliases = Array.isArray(note.props?.aliases) ? note.props.aliases : note.props?.aliases ? [note.props.aliases] : [];
    const seen = new Set();
    for (const name of [note.title, basename(note.path, '.md'), ...aliases]) {
      const entry = nameEntry(name);
      if (!entry) continue;
      const id = entry.keys.join(' ');
      if (seen.has(id)) continue;
      seen.add(id);
      owners.set(id, (owners.get(id) ?? new Set()).add(note.path));
      entries.push({ ...entry, id, note });
    }
  }
  for (const entry of entries) {
    const list = index.get(entry.keys[0]) ?? [];
    list.push(entry);
    index.set(entry.keys[0], list);
  }
  for (const list of index.values()) list.sort((a, b) => b.keys.length - a.keys.length);

  const pairs = new Map();
  const usedBy = new Map(); // one-word name -> how many notes write it
  for (const note of notes) {
    const text = words(prose(note.body));
    const singles = new Set();
    for (let i = 0; i < text.length; i += 1) {
      const list = index.get(text[i].key);
      if (!list) continue;
      const hit = list.find((e) => i + e.keys.length <= text.length
        && (e.exact ? text[i].raw === e.exact && !(e.midSentence && (i === 0 || text[i].broken)) : e.keys.every((k, j) => text[i + j].key === k && (j === 0 || !text[i + j].broken))));
      if (!hit) continue;
      i += hit.keys.length - 1;
      if (hit.exact) singles.add(hit.id);
      if (owners.get(hit.id).size > 1 || hit.note === note || linked(note.path, hit.note.path)) continue;
      const key = `${note.path}\0${hit.note.path}`;
      const pair = pairs.get(key) ?? { source: note.path, target: hit.note.path, name: hit.note.title, count: 0, id: hit.id, single: Boolean(hit.exact) };
      pair.count += 1;
      pairs.set(key, pair);
    }
    for (const id of singles) usedBy.set(id, (usedBy.get(id) ?? 0) + 1);
  }
  // A single word that a good share of the notes write is vocabulary, not a reference.
  const common = Math.max(8, notes.length * 0.05);
  const all = [...pairs.values()].filter((p) => !p.single || usedBy.get(p.id) <= common)
    .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source) || a.target.localeCompare(b.target));
  return { pairs: all.slice(0, max).map(({ source, target, name, count }) => ({ source, target, name, count })), total: all.length };
}
