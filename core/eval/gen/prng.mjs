// A small seeded random source for task generators. It is for building test material, never for secrets
// (tokens and nonces come from node:crypto, see docs/SECURITY-STANDARDS.md).
//
// The same seed gives the same sequence on every machine and Node version: FNV-1a folds the seed into 32 bits,
// mulberry32 draws from it, and nothing depends on the clock, the locale or the platform. A generator forks one
// stream per concern (`rng.fork('names')`, `rng.fork('cases')`), so adding a draw to one concern does not
// change what another concern produced for the same seed.

/** The 32-bit state a seed (an integer or a non-empty string) folds into. */
export function seedToUint32(seed) {
  const valid = (Number.isInteger(seed) && Number.isSafeInteger(seed)) || (typeof seed === 'string' && seed.length > 0);
  if (!valid) throw new TypeError(`A seed is a safe integer or a non-empty string, not ${JSON.stringify(seed)}.`);
  const text = typeof seed === 'number' ? `n:${seed}` : `s:${seed}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/**
 * A deterministic random stream for `seed`.
 * next() is in [0, 1); int(min, max) is inclusive; pick(list) one item; sample(list, count) distinct items in
 * a drawn order; shuffle(list) a copy; chance(p) a boolean; fork(label) an independent stream derived from the
 * seed and the label.
 */
export function createRng(seed) {
  let state = seedToUint32(seed);
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min, max) => {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) throw new RangeError(`int(${min}, ${max}) needs integers with min <= max.`);
    return min + Math.floor(next() * (max - min + 1));
  };
  const pick = (list) => {
    if (!Array.isArray(list) || list.length === 0) throw new RangeError('pick() needs a non-empty list.');
    return list[int(0, list.length - 1)];
  };
  const shuffle = (list) => {
    const out = [...list];
    for (let index = out.length - 1; index > 0; index -= 1) {
      const other = int(0, index);
      [out[index], out[other]] = [out[other], out[index]];
    }
    return out;
  };
  const sample = (list, count) => {
    if (count > list.length) throw new RangeError(`sample() cannot take ${count} of ${list.length} items.`);
    return shuffle(list).slice(0, count);
  };
  const chance = (probability = 0.5) => next() < probability;
  const fork = (label) => createRng(`${typeof seed === 'number' ? `n:${seed}` : `s:${seed}`}/${label}`);
  return { next, int, pick, sample, shuffle, chance, fork };
}
