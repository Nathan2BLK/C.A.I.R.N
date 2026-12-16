// Where a path really leads, and whether it stays inside a folder: the one containment check for paths that
// come from outside (an agent's edit, a folder typed in the hub). Symlinks and Windows junctions are followed
// first, so a link inside the folder that points elsewhere is seen as elsewhere.
import { lstatSync, realpathSync } from 'node:fs';
import { posix, win32 } from 'node:path';

/** node:path for `platform` (win32 or posix), so the Windows rules can be checked on any machine. */
export const pathApi = (platform = process.platform) => (platform === 'win32' ? win32 : posix);

const present = (path) => {
  try { lstatSync(path); return true; } catch { return false; }
};

/**
 * The real path of `path`: realpath of the path itself when it exists, else realpath of its deepest existing
 * parent with the missing part appended (a file about to be created). Null when a link on the way leads
 * nowhere (a dangling link would be written through) or the path cannot be resolved.
 * Seams: platform, realpath, exists (must not follow links: a dangling link counts as present).
 */
export function realPathOf(path, { platform = process.platform, realpath = realpathSync.native, exists = present } = {}) {
  if (typeof path !== 'string' || !path || path.includes('\0')) return null;
  const api = pathApi(platform);
  let current = api.resolve(path);
  const missing = [];
  for (;;) {
    if (exists(current)) {
      let real;
      try { real = realpath(current); } catch { return null; }
      return missing.length ? api.join(real, ...missing.reverse()) : real;
    }
    const parent = api.dirname(current);
    if (parent === current) return null;
    missing.push(api.basename(current));
    current = parent;
  }
}

/**
 * True when `path` is below `root` (or equal, with allowEqual). Lexical: pass real paths (realPathOf) to
 * compare where they lead. Windows compares without case, as its file systems do.
 */
export function isInside(root, path, { allowEqual = false, platform = process.platform } = {}) {
  if (typeof root !== 'string' || typeof path !== 'string' || !root || !path) return false;
  const api = pathApi(platform);
  const fold = (value) => (platform === 'win32' ? value.toLowerCase() : value);
  const rel = api.relative(fold(api.resolve(root)), fold(api.resolve(path)));
  if (rel === '') return allowEqual;
  return rel !== '..' && !rel.startsWith(`..${api.sep}`) && !api.isAbsolute(rel);
}

/** Real path of `path` inside the real path of `root`; both resolved with realPathOf. */
export function isInsideReal(root, path, { allowEqual = false, ...seams } = {}) {
  const realRoot = realPathOf(root, seams);
  const real = realPathOf(path, seams);
  return Boolean(realRoot && real) && isInside(realRoot, real, { allowEqual, platform: seams.platform });
}

/** Where `path` really leads (realPathOf), or its plain resolved form when nothing on the way exists. */
const realOrResolved = (path, seams = {}) => realPathOf(path, seams) ?? pathApi(seams.platform).resolve(path);

/** True when `a` and `b` really lead to the same folder (links and junctions followed). */
export function samePlace(a, b, seams = {}) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const platform = seams.platform ?? process.platform;
  const fold = (value) => (platform === 'win32' ? value.toLowerCase() : value);
  return fold(realOrResolved(a, seams)) === fold(realOrResolved(b, seams));
}

/** True when `a` and `b` really lead to the same folder, or one is inside the other. */
export function overlaps(a, b, seams = {}) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ra = realOrResolved(a, seams);
  const rb = realOrResolved(b, seams);
  const platform = seams.platform ?? process.platform;
  return isInside(ra, rb, { allowEqual: true, platform }) || isInside(rb, ra, { allowEqual: true, platform });
}
