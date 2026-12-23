import { fileURLToPath } from 'node:url';

// How a tool starts the Cairn CLI: the one place that builds the command Cairn writes into a tool's
// configuration (MCP server entries and hooks, for every host).
//
// The command is always absolute: the Node that runs this install and the CLI file of this Cairn. A bare
// `cairn` is never written. On Windows a bare name is looked up in the current folder before PATH (cmd.exe
// for a hook, CreateProcess for an `.exe`/`.com`), so a repository that holds its own `cairn.cmd` or
// `cairn.exe` would run as soon as a tool starts a session in it. Several tools also start MCP servers
// without a shell and could not start the `cairn.cmd` shim of a global npm install by name anyway. Every
// install renders again, so the paths follow a moved or updated Cairn (or Node).
//
// Forward slashes work for Windows and Git Bash (a cmd.exe line gets backslashes). `command` + `args` go to a tool that starts the
// process itself (no shell, no quoting). `shell` is the same command for a tool that runs a command line:
// `posix` (bash, sh, Git Bash: Claude Code hooks, Kiro hooks on macOS and Linux) `cmd` (cmd.exe: Kiro
// hooks on Windows) or `powershell` (Copilot CLI hooks on Windows). A path that a shell would expand or that would break the quoting cannot be written
// safely for that shell: `shellCommand` then returns null and the caller leaves the hook out.
export const CLI_FILE = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const slashes = (path) => String(path).replaceAll('\\', '/');

// Inside double quotes: bash expands $ and `, \ escapes; a quote or a line break ends the string.
const POSIX_UNSAFE = /["$`\\\n\r]/;
// cmd.exe expands %VAR% even inside quotes (and !VAR! with delayed expansion); a quote ends the string.
const CMD_UNSAFE = /["%!\n\r]/;
// PowerShell expands nothing between single quotes; it also takes the curly ones as quotes.
const POWERSHELL_UNSAFE = /[\u2018-\u201b\n\r]/;
// A path made only of these needs no quotes in cmd.exe (fewer quotes also keep `cmd /c` without /s from
// stripping the first and last one of a line that holds more than two).
const CMD_PLAIN = /^[A-Za-z0-9_.\\:+@#,=~-]+$/;

/** Quotes `path` for one shell, or null when that shell cannot take it safely. */
export function quoteForShell(path, shell = 'posix') {
  const value = slashes(path);
  if (shell === 'cmd') {
    // Backslashes for cmd.exe: a quoted program path is then checked as a plain Windows path.
    const windows = value.replaceAll('/', '\\');
    if (CMD_UNSAFE.test(windows)) return null;
    return CMD_PLAIN.test(windows) ? windows : `"${windows}"`;
  }
  if (shell === 'powershell') return POWERSHELL_UNSAFE.test(value) ? null : `'${value.replaceAll("'", "''")}'`;
  if (shell !== 'posix') throw new Error(`Unknown shell: ${shell}`);
  return POSIX_UNSAFE.test(value) ? null : `"${value}"`;
}

/** The absolute command that starts this Cairn: `{ command, args, shell }` (`shell`: the posix line, or null). */
export function cairnLauncher({ node = process.execPath, cli = CLI_FILE } = {}) {
  const launcher = { command: slashes(node), args: [slashes(cli)] };
  return Object.freeze({ ...launcher, shell: shellCommand(launcher, [], { shell: 'posix' }) });
}

/**
 * The command line that runs `cairn <args>` through `launcher` in one shell, or null when a path cannot be
 * quoted safely for it. `args` are Cairn's own fixed words (never text from a pack or a note).
 */
export function shellCommand(launcher, args = [], { shell = 'posix' } = {}) {
  const parts = [launcher.command, ...launcher.args].map((part) => quoteForShell(part, shell));
  if (parts.some((part) => part === null)) return null;
  for (const arg of args) if (!/^[A-Za-z0-9_.:=-]+$/.test(arg)) throw new Error(`Not a plain argument: ${arg}`);
  // PowerShell reads a quoted path as text unless the call operator starts it.
  return [...(shell === 'powershell' ? ['&'] : []), ...parts, ...args].join(' ');
}

/** The shell a host runs hook command lines with on `platform`. */
export const hookShell = (platform = process.platform) => (platform === 'win32' ? 'cmd' : 'posix');

// An MCP entry that starts `cairn` (Cairn's own server, or any pack file that says `cairn`), rewritten to
// start it through the launcher: shipped pack files stay portable, the written entry is absolute.
export function launchedEntry(entry, launcher = cairnLauncher()) {
  if (entry.command !== 'cairn') return entry;
  return { ...entry, command: launcher.command, args: [...launcher.args, ...(entry.args ?? [])] };
}

/** True when a written command is the bare `cairn` (or `cairn.cmd`/`cairn.exe`) a tool would look up by name. */
export const isBareCairn = (command) => /^cairn(\.(cmd|bat|exe|com))?$/i.test(String(command ?? '').trim().split(/\s+/)[0] ?? '');

/** A `cairn <words>` line from a hook table, rendered absolute for one shell (null: not safely writable). */
export function cairnCommandLine(line, launcher = cairnLauncher(), { shell = 'posix' } = {}) {
  const [program, ...words] = String(line).trim().split(/\s+/);
  if (program !== 'cairn') throw new Error(`A hook line starts with cairn: ${line}`);
  return shellCommand(launcher, words, { shell });
}
