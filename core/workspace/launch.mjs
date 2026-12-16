// How the workspace starts a tool's CLI as a child process, on every platform, without a shell.
//
// Windows: since Node's 2024 fix (CVE-2024-27980) a `.cmd` or `.bat` file cannot be spawned without a shell.
// npm installs CLIs as such shims (copilot.cmd, codex-acp.cmd); the shim only runs `node <script> %*`, so the
// workspace reads the shim and runs that script with Node itself. Prompts always travel on stdin, never in argv.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, normalize } from 'node:path';
import { childEnv } from '../security/child-env.mjs';
import { findOnPath } from '../tools/presence.mjs';

/** The script an npm `.cmd` shim runs, as an absolute path, or null. */
export function shimScript(shimPath, { read = (path) => readFileSync(path, 'utf8') } = {}) {
  let text;
  try { text = read(shimPath); } catch { return null; }
  // npm (cmd-shim): "%_prog%"  "%dp0%\node_modules\@github\copilot\index.js" %*
  const match = /"%~?dp0%?\\([^"%]+?\.(?:mjs|cjs|js))"/i.exec(text);
  if (!match) return null;
  return normalize(join(dirname(shimPath), match[1]));
}

/**
 * Resolve `command` (a name looked up on PATH, or an absolute path) into what to spawn.
 * @returns {{ ok: true, file: string, prefix: string[], path: string, via: 'exe'|'shim' } | { ok: false, reason: 'not-found'|'shim-unreadable', path?: string }}
 */
export function resolveLaunch(command, {
  platform = process.platform, env = process.env, exists = existsSync, read, nodePath = process.execPath, skip = null,
} = {}) {
  const path = isAbsolute(command) ? (exists(command) ? command : null) : findOnPath(command, { env, platform, exists, skip });
  if (!path) return { ok: false, reason: 'not-found' };
  const ext = extname(path).toLowerCase();
  if (platform === 'win32' && (ext === '.cmd' || ext === '.bat')) {
    const script = shimScript(path, read ? { read } : {});
    if (!script || !exists(script)) return { ok: false, reason: 'shim-unreadable', path };
    return { ok: true, file: nodePath, prefix: [script], path, via: 'shim' };
  }
  return { ok: true, file: path, prefix: [], path, via: 'exe' };
}

/** The command line a person would type for the same run (shown in previews; never executed through a shell). */
export function displayCommand(name, args) {
  const quote = (part) => (/^[\w./:=@+,-]+$/.test(part) ? part : `"${String(part).replace(/"/g, '\\"')}"`);
  return [name, ...args].map(quote).join(' ');
}

/**
 * Spawn a resolved launch with pipes on every stream, in an environment without Cairn's secrets (childEnv). The child gets its own process group on POSIX so
 * stopping a session also stops what the tool started; Windows uses `taskkill /T` (see `stopTree`).
 */
export function spawnLaunch(launch, args, { cwd, env = process.env, spawnImpl = spawn } = {}) {
  return spawnImpl(launch.file, [...launch.prefix, ...args], {
    cwd, env: childEnv(env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32',
  });
}

/** Stop a child and the processes it started. Never throws. */
export function stopTree(child, { platform = process.platform, spawnImpl = spawn, signal = 'SIGTERM' } = {}) {
  if (!child || child.exitCode !== null || child.killed && child.signalCode) return;
  try {
    if (platform === 'win32' && child.pid) {
      spawnImpl('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', env: childEnv() }).on?.('error', () => {});
      return;
    }
    if (child.pid && platform !== 'win32') {
      try { process.kill(-child.pid, signal); return; } catch { /* not a group leader: fall back */ }
    }
    child.kill(signal);
  } catch { /* already gone */ }
}

/** Calls `onLine` for each complete line of a readable stream (UTF-8), keeping partial lines across chunks. */
export function readLines(stream, onLine, { maxLine = 16 * 1024 * 1024 } = {}) {
  let buffer = '';
  stream.setEncoding?.('utf8');
  stream.on('data', (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).replace(/\r$/, '');
      buffer = buffer.slice(at + 1);
      if (line.trim()) onLine(line);
    }
    if (buffer.length > maxLine) buffer = ''; // a line this long is not protocol; drop it
  });
  stream.on('end', () => { if (buffer.trim()) onLine(buffer.replace(/\r$/, '')); buffer = ''; });
}
