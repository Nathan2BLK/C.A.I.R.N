// Which file edits an agent session may make without asking ("Accept edits" level). An edit is accepted on
// its own only when its path is absolute, really leads inside the session folder (links and junctions
// followed, see real-path.mjs), and is not a file that runs code or steers a tool: git internals and hooks,
// AI tool settings, editor tasks, CI workflows, env files, package manager config. Anything else is asked.
import { lstatSync } from 'node:fs';
import { isInside, pathApi, realPathOf } from './real-path.mjs';

// Folders (at any depth) whose content runs code or changes how a tool behaves.
const PROTECTED_DIRS = [
  '.git', '.claude', '.codex', '.copilot', '.kiro', '.gemini', '.opencode', '.agents', '.vscode', '.cursor', '.idea', '.husky', '.devcontainer',
  '.github/workflows', '.github/actions', '.github/hooks', '.github/agents', '.cairn',
];
// File names (at any depth) that do the same. `.env*` is matched by prefix below.
const PROTECTED_FILES = new Set([
  '.mcp.json', '.envrc', '.gitattributes', '.gitmodules', '.gitconfig', '.npmrc', '.yarnrc', '.yarnrc.yml', '.pnpmfile.cjs',
  'package.json', '.pre-commit-config.yaml', '.lefthook.yml', 'lefthook.yml', '.tool-versions', '.mise.toml', 'mise.toml',
  // What the next agents read as orders: a line slipped in there outlives the session.
  'claude.md', 'claude.local.md', 'agents.md', 'agents.override.md', 'gemini.md', 'copilot-instructions.md', '.cursorrules', '.windsurfrules',
]);

const lower = (value) => value.toLowerCase();

/**
 * A Windows path in a form we can compare, or null when it should never be auto-approved:
 * `\\?\C:\x` -> `C:\x`, `\\?\UNC\srv\share` -> `\\srv\share`; device paths (`\\.\`), alternate data streams
 * (`a.txt:stream`), and names Windows silently rewrites (trailing dot or space, 8.3 short names) are refused.
 */
export function windowsComparable(path, { shortNames = false } = {}) {
  let out = path.replace(/\//g, '\\');
  if (/^\\\\\.\\/.test(out)) return null;
  if (/^\\\\\?\\UNC\\/i.test(out)) out = `\\\\${out.slice(8)}`;
  else if (out.startsWith('\\\\?\\')) out = out.slice(4);
  const drive = /^[A-Za-z]:\\/.test(out) ? 2 : 0;
  const parts = out.slice(drive).split('\\').filter(Boolean);
  for (const part of parts) {
    if (part.includes(':')) return null; // alternate data stream (or a stray drive letter)
    if (/[. ]$/.test(part) && part !== '.' && part !== '..') return null;
    if (!shortNames && /~\d/.test(part)) return null; // GIT~1 is .git
  }
  return out;
}

/** True when a path relative to the session folder touches a protected folder or file (case ignored). */
export function protectedPath(rel, platform = process.platform) {
  const parts = rel.split(platform === 'win32' ? /[\\/]/ : /\//).filter(Boolean).map(lower);
  const joined = parts.join('/');
  for (const dir of PROTECTED_DIRS) {
    const prefix = dir.split('/');
    for (let i = 0; i + prefix.length <= parts.length; i += 1) {
      if (prefix.every((name, j) => parts[i + j] === name)) return true;
    }
  }
  const name = parts.at(-1) ?? '';
  return name.startsWith('.env') || PROTECTED_FILES.has(name) || joined === '';
}

/**
 * Why an edit at `path` cannot be accepted on its own in session folder `cwd`, or null when it can.
 * Seams: platform, realpath, exists, nlink (hard link count of an existing file; >1 is asked).
 */
export function editRefusal(cwd, path, { platform = process.platform, realpath, exists, nlink = linkCount } = {}) {
  const api = pathApi(platform);
  if (typeof path !== 'string' || !path || path.includes('\0')) return 'no path';
  let candidate = path;
  let folder = cwd;
  if (platform === 'win32') {
    // Short names (RUNNER~1, GIT~1) are let through here and judged on the real path below, where Windows has
    // expanded every part that exists: one left there (a part still to be created) is refused.
    candidate = windowsComparable(path, { shortNames: true });
    folder = windowsComparable(String(cwd ?? ''), { shortNames: true });
    if (!candidate || !folder) return 'unusual Windows path';
    if (!/^([A-Za-z]:\\|\\\\[^\\]+\\[^\\]+)/.test(candidate)) return 'not an absolute path';
  } else if (!api.isAbsolute(candidate)) return 'not an absolute path';
  // Lexical first (no `..` escapes), then where it really leads.
  if (!isInside(folder, candidate, { platform })) return 'outside the session folder';
  if (protectedPath(api.relative(folder, api.resolve(candidate)), platform)) return 'a file that runs code or configures a tool';
  const seams = { platform, ...(realpath ? { realpath } : {}), ...(exists ? { exists } : {}) };
  const realFolder = realPathOf(folder, seams);
  const real = realPathOf(candidate, seams);
  if (!realFolder || !real) return 'the path cannot be resolved';
  if (platform === 'win32' && real.split(/[\\/]/).some((part) => /~\d/.test(part))) return 'unusual Windows path';
  if (!isInside(realFolder, real, { platform })) return 'leads outside the session folder';
  if (protectedPath(api.relative(realFolder, real), platform)) return 'a file that runs code or configures a tool';
  if (nlink(real) > 1) return 'a hard-linked file';
  return null;
}

function linkCount(path) {
  try { return lstatSync(path).nlink; } catch { return 0; }
}

/** True when every path can be edited without asking (and there is at least one). */
export function editsAllowed(cwd, paths, seams) {
  return Array.isArray(paths) && paths.length > 0 && paths.every((path) => editRefusal(cwd, path, seams) === null);
}
