// Which program Cairn really starts when it runs `git`, `reg`, `powershell` or another tool by name.
//
// On Windows, starting a bare name looks in the child's working folder (and the current folder) before
// PATH, so a `git.exe` planted in a shared brain or a cloned repository would run instead of Git. Every
// tool Cairn starts is resolved here once to an absolute path:
//   - only absolute PATH entries are searched, and never the working folder itself;
//   - Windows system tools (reg, powershell, schtasks, taskkill, rundll32, cmd) come from %SystemRoot% first;
//   - on Windows only .exe and .com are accepted: a .cmd or .bat would need a shell to start.
// The answer is cached per name and PATH, so a changed PATH (a test, a new install) is looked up again.
import { statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { findOnPath } from '../tools/presence.mjs';

const isFile = (path) => {
  try { return statSync(path).isFile(); } catch { return false; }
};

// Where Windows keeps its own tools, below %SystemRoot%.
const WINDOWS_SYSTEM = Object.freeze({
  reg: ['System32'],
  schtasks: ['System32'],
  taskkill: ['System32'],
  tasklist: ['System32'],
  rundll32: ['System32'],
  cmd: ['System32'],
  where: ['System32'],
  icacls: ['System32'],
  powershell: ['System32', 'WindowsPowerShell', 'v1.0'],
  explorer: [],
});

const cache = new Map();

/**
 * The absolute path of the program `name` (with or without .exe on Windows), or null when it is not found.
 * Seams: env, platform, cwd (the working folder, never searched), exists (a file test).
 */
export function resolveExecutable(name, { env = process.env, platform = process.platform, cwd = process.cwd(), exists = isFile } = {}) {
  if (typeof name !== 'string' || !name || /[\\/]/.test(name) || name.startsWith('-')) return null;
  const path = platform === 'win32' ? win32 : posix;
  const fold = (value) => (platform === 'win32' ? value.toLowerCase() : value);
  const here = fold(path.resolve(cwd));
  const key = [platform, name, env.PATH ?? env.Path ?? env.path ?? '', env.SystemRoot ?? env.SYSTEMROOT ?? '', here].join('\0');
  const seamed = exists !== isFile;
  if (!seamed && cache.has(key)) return cache.get(key);
  let found = null;
  const base = fold(name).replace(/\.(exe|com)$/, '');
  const system = platform === 'win32' ? WINDOWS_SYSTEM[base] : null;
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? env.WINDIR ?? 'C:\\Windows';
  if (system && /^[A-Za-z]:[\\/]/.test(root)) {
    const full = path.join(root, ...system, `${base}.exe`);
    if (exists(full)) found = full;
  }
  if (!found) {
    // The working folder is skipped even when PATH names it absolutely.
    const skip = { test: (dir) => fold(path.resolve(dir.slice(0, -1))) === here };
    found = findOnPath(name, { env, platform, exists, skip, exts: platform === 'win32' ? ['.exe', '.com'] : null });
  }
  if (!seamed) cache.set(key, found);
  return found;
}

/** resolveExecutable, or an ENOENT error naming the program (what spawning a missing program throws). */
export function requireExecutable(name, seams = {}) {
  const found = resolveExecutable(name, seams);
  if (found) return found;
  throw Object.assign(new Error(`${name} was not found on PATH (only absolute PATH folders are searched)`), { code: 'ENOENT', path: name });
}
