// Versions and ranges for `version`, `cairn` and `requires` (docs/SPEC.md, "Versioning").
// Supported: x.y.z with an optional -prerelease; comparators >=, >, <=, <, = and bare versions;
// ^ and ~; partial versions (1, 1.2); space-separated comparators (all must hold); "||" between
// alternatives; "*" for any. Prereleases sort before their release. Anything else is invalid,
// never guessed.

export const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const PARTIAL = /^(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:\.(0|[1-9]\d*))?(?:-([0-9A-Za-z.-]+))?$/;
const MAX_RANGE = 200;

export function parseVersion(text) {
  const match = typeof text === 'string' ? VERSION.exec(text) : null;
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] ?? null };
}

function comparePre(a, b) {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const left = a.split('.');
  const right = b.split('.');
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    if (left[index] === undefined) return -1;
    if (right[index] === undefined) return 1;
    // semver 2.0.0 §11: numeric identifiers compare numerically and sort before alphanumeric ones;
    // alphanumeric ones compare in ASCII order (so "RC" < "beta"), never by locale.
    const leftNumeric = /^\d+$/.test(left[index]);
    const rightNumeric = /^\d+$/.test(right[index]);
    if (leftNumeric && rightNumeric) {
      const order = Number(left[index]) - Number(right[index]);
      if (order !== 0) return Math.sign(order);
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    } else if (left[index] !== right[index]) {
      return left[index] < right[index] ? -1 : 1;
    }
  }
  return 0;
}

export function compareVersions(a, b) {
  return Math.sign(a.major - b.major) || Math.sign(a.minor - b.minor) || Math.sign(a.patch - b.patch) || comparePre(a.pre, b.pre);
}

const version = (major, minor = 0, patch = 0, pre = null) => ({ major, minor, patch, pre });

// One comparator token to a list of [operator, version] bounds; null when invalid.
function comparator(token) {
  if (token === '*') return [];
  const match = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(token);
  const partial = PARTIAL.exec(match[2]);
  if (!partial) return null;
  const [major, minor, patch] = [1, 2, 3].map((index) => (partial[index] === undefined ? undefined : Number(partial[index])));
  const pre = partial[4] ?? null;
  const low = version(major, minor ?? 0, patch ?? 0, pre);
  const op = match[1] ?? '=';
  if (op === '^') {
    if (major > 0 || minor === undefined) return [['>=', low], ['<', version(major + 1)]];
    if (minor > 0 || patch === undefined) return [['>=', low], ['<', version(0, minor + 1)]];
    return [['>=', low], ['<', version(0, 0, patch + 1)]];
  }
  if (op === '~') return [['>=', low], ['<', minor === undefined ? version(major + 1) : version(major, minor + 1)]];
  if (op === '=') {
    if (patch !== undefined) return [['=', low]];
    return [['>=', low], ['<', minor === undefined ? version(major + 1) : version(major, minor + 1)]];
  }
  return [[op, low]];
}

/** Parses a range into alternatives of bounds; null when invalid. */
export function parseRange(range) {
  if (typeof range !== 'string' || range.trim() === '' || range.length > MAX_RANGE) return null;
  const alternatives = [];
  for (const part of range.split('||')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return null;
    const bounds = [];
    for (const token of tokens) {
      const parsed = comparator(token);
      if (!parsed) return null;
      bounds.push(...parsed);
    }
    alternatives.push(bounds);
  }
  return alternatives;
}

export const isValidRange = (range) => parseRange(range) !== null;

const holds = (op, order) => ({ '>=': order >= 0, '>': order > 0, '<=': order <= 0, '<': order < 0, '=': order === 0 })[op];

/** True when `text` satisfies `range`. Throws on an invalid version or range (callers validate first). */
export function satisfies(text, range) {
  const value = parseVersion(text);
  if (!value) throw new Error(`Invalid version: ${text}`);
  const alternatives = parseRange(range);
  if (!alternatives) throw new Error(`Invalid version range: ${range}`);
  return alternatives.some((bounds) => bounds.every(([op, bound]) => holds(op, compareVersions(value, bound))));
}

/**
 * True when `text` misses `range` only because the range ends in an earlier major than `text`:
 * "<1" or "^0.8" on 1.x. Some alternative of the range must have every lower bound met (this Cairn
 * is not too old) and fail only on upper bounds below the major of `text`. An exact pin ("=0.12.1")
 * or a range that leaves out an older Cairn is never "outgrown". Throws like `satisfies`.
 */
export function outgrownByMajor(text, range) {
  const value = parseVersion(text);
  if (!value) throw new Error(`Invalid version: ${text}`);
  const alternatives = parseRange(range);
  if (!alternatives) throw new Error(`Invalid version range: ${range}`);
  if (satisfies(text, range)) return false;
  // The last major an upper bound lets in: "<1.0.0" ends in major 0, "<1.2.0" and "<=1.4.0" in major 1.
  const lastMajor = (op, bound) => (op === '<' && bound.minor === 0 && bound.patch === 0 && bound.pre === null ? bound.major - 1 : bound.major);
  return alternatives.some((bounds) => {
    const failing = bounds.filter(([op, bound]) => !holds(op, compareVersions(value, bound)));
    return failing.length > 0 && failing.every(([op, bound]) => (op === '<' || op === '<=') && lastMajor(op, bound) < value.major);
  });
}
