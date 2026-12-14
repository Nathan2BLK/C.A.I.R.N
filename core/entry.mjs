// Is this module the script Node was asked to run? `node script.mjs` and an installed launcher must
// both answer yes, including on Windows when the launcher spells the path with the `\\?\` prefix or
// another letter case (the Cairn app 0.11.1 did: the CLI then ran nothing and printed nothing).
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The plain spelling of a Windows path: `\\?\C:\x` → `C:\x`, `\\?\UNC\srv\share` → `\\srv\share`. */
export function plainWindowsPath(path) {
  const text = String(path);
  if (/^\\\\\?\\UNC\\/i.test(text)) return `\\\\${text.slice(8)}`;
  if (/^\\\\\?\\[A-Za-z]:/.test(text)) return text.slice(4);
  return text;
}

/** Same file, as Windows compares names (prefix and case ignored); exact elsewhere. */
export function samePath(a, b, platform = process.platform) {
  if (platform !== 'win32') return a === b;
  const norm = (p) => plainWindowsPath(p).replace(/\//g, '\\').toLowerCase();
  return norm(a) === norm(b);
}

/** True when `metaUrl` (pass `import.meta.url`) is the entry script in `argv1` (default process.argv[1]). */
export function isEntry(metaUrl, argv1 = process.argv[1], platform = process.platform) {
  if (!argv1) return false;
  const script = fileURLToPath(metaUrl);
  const given = platform === 'win32' ? plainWindowsPath(argv1) : argv1;
  return samePath(resolve(given), script, platform);
}
