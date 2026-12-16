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

// ---------------------------------------------------------------------------------------------------
// Writing below a root (a vault, a brain, a restore target). A file name a Windows machine cannot hold, or
// holds as something else, is refused: a device name (NUL.md writes to the device and the note is lost),
// a trailing dot or space (Windows drops it, so two names land on one file), a colon (an alternate data
// stream, or a drive), and \\?\ or UNC prefixes. Vaults move between machines through git or a synced
// folder, so names that are created (titles, config folders) follow the Windows rules on every platform.

const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$|clock\$)$/i;
// eslint-disable-next-line no-control-regex
const BAD_CHARACTER = /[\u0000-\u001f<>:"|?*]/;

/** True when `name` (a file or folder name) is a Windows device name, with or without an extension. */
export function isReservedName(name) {
  const stem = String(name ?? '').replace(/[. ]+$/, '').split('.')[0].trim();
  return DEVICE.test(stem);
}

/** Why `name` cannot be one part of a path Cairn creates, or null. `windows: false` keeps only the portable rules. */
export function nameProblem(name, { windows = true } = {}) {
  const value = String(name ?? '');
  if (!value) return 'an empty name';
  if (value === '.' || value === '..') return `"${value}"`;
  if (value.includes('\0') || /[\\/]/.test(value)) return 'a path separator or NUL';
  if (!windows) return null;
  if (BAD_CHARACTER.test(value)) return 'a character Windows refuses (< > : " | ? * or a control character)';
  if (/[. ]$/.test(value)) return 'a trailing dot or space';
  if (isReservedName(value)) return `the Windows device name ${value.replace(/[. ]+$/, '').split('.')[0].toUpperCase()}`;
  return null;
}

/**
 * Why `rel` cannot be a relative path below a root (a config folder, a manifest entry), or null: absolute,
 * a drive or UNC or \\?\ prefix, a '..' or '.' part, an empty part, or a name nameProblem refuses.
 */
export function relativeProblem(rel, { windows = true } = {}) {
  if (typeof rel !== 'string' || !rel.trim()) return 'it is empty';
  if (/^[\\/]/.test(rel) || /^[A-Za-z]:/.test(rel)) return 'it is absolute (or names a drive, a share or a \\\\?\\ path)';
  for (const part of rel.split(/[\\/]/)) {
    const problem = nameProblem(part, { windows });
    if (problem) return `it holds ${problem}`;
  }
  return null;
}

/** A file stem that names a note safely everywhere: trailing dots and spaces dropped; null for a device name. */
export function portableStem(stem) {
  const value = String(stem ?? '').replace(/[. ]+$/, '');
  if (!value || isReservedName(value)) return null;
  return value;
}

export class ContainmentError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ContainmentError';
    this.code = 'outside-root';
    Object.assign(this, details);
  }
}

/**
 * The absolute path `rel` names below `root`, checked before Cairn writes there; throws ContainmentError.
 *   - `rel` passes relativeProblem (Windows rules on Windows, or with windows: true);
 *   - the path stays inside `root` as text, and where it really leads (links and junctions followed);
 *   - no part between the root and the target is a link or a junction (a link inside the vault could
 *     point anywhere, and a later write would follow it).
 * Seams: platform, realpath, exists, lstat.
 */
export function resolveInside(root, rel, { platform = process.platform, windows = platform === 'win32', lstat = lstatSync, ...seams } = {}) {
  const api = pathApi(platform);
  const refuse = (why) => { throw new ContainmentError(`Refused to write ${JSON.stringify(String(rel))} in ${root}: ${why}.`, { root, rel }); };
  const problem = relativeProblem(rel, { windows });
  if (problem) refuse(problem);
  const base = api.resolve(root);
  const target = api.resolve(base, rel);
  if (!isInside(base, target, { platform })) refuse('it is outside');
  const realRoot = realPathOf(base, { platform, ...seams });
  const real = realPathOf(target, { platform, ...seams });
  if (!realRoot || !real || !isInside(realRoot, real, { platform })) refuse('it leads outside (a link, a junction or a short name)');
  let current = base;
  for (const part of api.relative(base, target).split(api.sep)) {
    current = api.join(current, part);
    let stats;
    try { stats = lstat(current); } catch { break; }
    if (stats.isSymbolicLink()) refuse(`${api.relative(base, current)} is a link or a junction`);
  }
  return target;
}

/** resolveInside for an absolute or root-relative `path` already joined to `root`. */
export function assertWritableInside(root, path, seams = {}) {
  const api = pathApi(seams.platform ?? process.platform);
  const rel = api.relative(api.resolve(root), api.resolve(root, path));
  return resolveInside(root, rel, seams);
}
