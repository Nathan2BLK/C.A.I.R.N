// Three-way merge of a brain's JSON files (_brain/card.json, config.json, glossary.json, .obsidian settings,
// canvases): key by key, so two people changing different settings both keep their change. Lists of plain
// values keep what both kept plus what either added; lists of objects with an `id` are merged entry by entry.
// The same key given two values keeps the one already shared, and its path is listed in `clashes`; the privacy
// settings of a card take the strictest instead.
import { isDeepStrictEqual } from 'node:util';
import { PRIVACY_LEVELS, PRIVATE_NOTE_RULES } from './cards.mjs';
import { assertSafeKeys } from '../security/safe-keys.mjs';
import { parseJson } from '../fs/json.mjs';

const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const byId = (value) => Array.isArray(value) && value.length > 0 && value.every((item) => plain(item) && ['string', 'number'].includes(typeof item.id))
  && new Set(value.map((item) => item.id)).size === value.length;
const scalars = (value) => Array.isArray(value) && value.every((item) => item === null || typeof item !== 'object');
const table = (value) => new Map(value.map((item) => [item.id, item]));

// Ordered from the loosest to the strictest.
const STRICTEST = { privacyCeiling: [...PRIVACY_LEVELS].reverse(), privateNotes: [...PRIVATE_NOTE_RULES] };

function mergeValue(base, ours, theirs, path, clashes) {
  if (isDeepStrictEqual(ours, theirs) || isDeepStrictEqual(ours, base)) return theirs;
  if (isDeepStrictEqual(theirs, base)) return ours;
  // Removed by one side, changed by the other: the change stays.
  if (ours === undefined || theirs === undefined) return ours ?? theirs;
  if (plain(ours) && plain(theirs)) {
    const from = plain(base) ? base : {};
    const out = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
      const value = mergeValue(from[key], ours[key], theirs[key], [...path, key], clashes);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  if (scalars(ours) && scalars(theirs)) {
    const had = Array.isArray(base) ? base : [];
    return [...new Set([...theirs, ...ours])].filter((item) => !had.includes(item) || (ours.includes(item) && theirs.includes(item)));
  }
  if ((byId(ours) || byId(theirs)) && [ours, theirs].every((value) => byId(value) || (Array.isArray(value) && !value.length))) {
    const [had, our, their] = [byId(base) ? base : [], ours, theirs].map(table);
    const out = [];
    for (const id of new Set([...their.keys(), ...our.keys()])) {
      const value = mergeValue(had.get(id), our.get(id), their.get(id), [...path, String(id)], clashes);
      if (value !== undefined) out.push(value);
    }
    return out;
  }
  const scale = STRICTEST[path.at(-1)];
  if (scale?.includes(ours) && scale.includes(theirs)) return scale[Math.max(scale.indexOf(ours), scale.indexOf(theirs))];
  clashes.push(path.join('.'));
  return theirs;
}

/** { text, clashes } or null when a version is not JSON Cairn can read (the caller keeps both files). */
export function mergeJson(base, ours, theirs) {
  let values;
  try { values = [base ?? '{}', ours, theirs].map((text) => parseJson(text)); } catch { return null; }
  try { for (const value of values) assertSafeKeys(value, 'file', { depth: 40 }); } catch { return null; }
  const clashes = [];
  const merged = mergeValue(values[0], values[1], values[2], [], clashes);
  const indent = theirs.match(/\n([ \t]+)\S/)?.[1] ?? '  ';
  return { text: `${JSON.stringify(merged, null, indent)}\n`, clashes };
}
