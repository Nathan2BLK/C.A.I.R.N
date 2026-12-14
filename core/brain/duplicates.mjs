// Near-duplicate notes, found by a script and never by a model. Two notes that say nearly the same thing
// are distractors for each other: one hard distractor next to the right passage costs a reader 6 to 11
// accuracy points (arXiv 2505.06914). The method is the reference one for near-duplicate text (Lee et al.,
// arXiv 2107.06499): word 5-gram shingles compared by Jaccard similarity, 0.8 and above meaning "the same
// text, lightly edited". Candidates come from shared shingles, so the cost follows the overlap, not n².
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { parseNote } from './frontmatter.mjs';
import { isEligibleNote, isRetired } from './retrieval.mjs';
import { fold } from './text.mjs';
import { listNotes } from './vault.mjs';

export const DUPLICATE_THRESHOLD = 0.8;
const SHINGLE_WORDS = 5;
// A note shorter than this many shingles (about a dozen words) is too short to call a copy of another.
const MIN_SHINGLES = 8;
// A shingle shared by this many notes is boilerplate (a template heading), not evidence of copying.
const COMMON_SHINGLE = 50;
const WORD = /[\p{L}\p{N}]+/gu;

/** The set of word 5-grams of a text, folded (case, accents) so that a re-typed copy still matches. */
export function shingles(text) {
  const words = fold(String(text)).match(WORD) ?? [];
  const set = new Set();
  for (let start = 0; start + SHINGLE_WORDS <= words.length; start += 1) set.add(words.slice(start, start + SHINGLE_WORDS).join(' '));
  return set;
}

/**
 * Pairs of current notes whose bodies share at least `threshold` of their shingles (Jaccard), most similar
 * first. Retired notes (superseded, archived...) are left out: keeping the old version is their purpose.
 */
export function findNearDuplicates(vault, { threshold = DUPLICATE_THRESHOLD, limit = 20 } = {}) {
  const notes = [];
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    let parsed;
    try {
      parsed = parseNote(readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (!isEligibleNote(path, parsed.props) || isRetired(parsed.props.status)) continue;
    const set = shingles(parsed.body);
    if (set.size >= MIN_SHINGLES) notes.push({ path, set });
  }
  const owners = new Map();
  notes.forEach(({ set }, position) => {
    for (const shingle of set) (owners.get(shingle) ?? owners.set(shingle, []).get(shingle)).push(position);
  });
  const shared = new Map();
  for (const list of owners.values()) {
    if (list.length < 2 || list.length > COMMON_SHINGLE) continue;
    for (let left = 0; left < list.length; left += 1) {
      for (let right = left + 1; right < list.length; right += 1) {
        const key = `${list[left]}:${list[right]}`;
        shared.set(key, (shared.get(key) ?? 0) + 1);
      }
    }
  }
  const pairs = [];
  for (const [key, count] of shared) {
    const [left, right] = key.split(':').map(Number);
    const a = notes[left];
    const b = notes[right];
    // Upper bound first: two sets this different in size cannot reach the threshold.
    if (Math.min(a.set.size, b.set.size) / Math.max(a.set.size, b.set.size) < threshold) continue;
    const similarity = count / (a.set.size + b.set.size - count);
    if (similarity >= threshold) {
      const paths = [a.path, b.path].sort();
      pairs.push({ paths, similarity: Number(similarity.toFixed(2)) });
    }
  }
  pairs.sort((x, y) => y.similarity - x.similarity || x.paths[0].localeCompare(y.paths[0]));
  return { notes: notes.length, pairs: pairs.slice(0, limit), more: Math.max(0, pairs.length - limit) };
}
