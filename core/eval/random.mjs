// A small seeded random source for the experiment schedule. Not for secrets or ids (those come from
// node:crypto, SEC-18): the point is that the same seed gives the same order, so a run can be replayed and
// reviewed. The seed is hashed first, so seeds 1 and 2 give unrelated sequences.
import { createHash } from 'node:crypto';

/** A function returning numbers in [0, 1), the same sequence for the same seed (mulberry32 over a SHA-256 of the seed). */
export function seeded(seed) {
  let state = createHash('sha256').update(String(seed)).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A shuffled copy (Fisher-Yates) driven by `random`. */
export function shuffled(list, random) {
  const out = [...list];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [out[index], out[other]] = [out[other], out[index]];
  }
  return out;
}
