import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const refuse = (message) => { throw new Error(`Refused: ${message}`); };

const inside = (root, path) => {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/**
 * Resolve `target` (relative to `base`, default the Cairn home) for a write or delete
 * that must stay inside the Cairn home. Refuses when the path leaves the home, when any
 * existing component below the home is a link (symlinks and Windows junctions both
 * report isSymbolicLink), or when the deepest existing parent resolves outside the home.
 * The home itself may be a link; nothing below it may be.
 */
export function safeHomePath(home, target, base = home) {
  const root = resolve(home);
  const path = resolve(base, target);
  if (!inside(root, path)) refuse(`${path} is outside the Cairn home ${root}`);
  if (!existsSync(root)) return path;
  let current = root;
  for (const part of relative(root, path).split(sep)) {
    current = join(current, part);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') break;
      throw error;
    }
    if (stat.isSymbolicLink()) refuse(`${current} is a link; Cairn writes only to real paths inside ${root}`);
  }
  let parent = dirname(path);
  while (!existsSync(parent)) parent = dirname(parent);
  const realRoot = realpathSync(root);
  const realParent = realpathSync(parent);
  if (realParent !== realRoot && !inside(realRoot, realParent)) refuse(`${parent} resolves outside the Cairn home ${root}`);
  return path;
}
