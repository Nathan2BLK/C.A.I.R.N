// Which AI tools are really on this computer. Cairn writes its own files into ~/.copilot, ~/.kiro,
// ~/.claude and ~/.claude.json, so those folders prove nothing: a tool counts as present only when
// the tool itself is found. The probes look for the tool's own program, never for Cairn's output:
//   - a program on PATH (copilot, claude, kiro, code...), skipping the `copilot` shim VS Code ships
//     inside its own install folder (that is VS Code, not the Copilot app or CLI);
//   - the tool's install folder or app bundle (%LOCALAPPDATA%\Programs\..., /Applications/....app);
//   - a Start menu shortcut, an MSIX/appx package folder, or (Windows, real profile only) an entry
//     of the installed-programs list in the registry ("uninstall entry").
// Detection only reads folders (and runs `reg query` once on Windows); it never installs or changes
// anything and it never throws. Every probe goes through seams so tests never touch the machine.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { delimiter as hostDelimiter, join, posix, win32 } from 'node:path';
import { resolveExecutable } from '../security/executable.mjs';

/** The five tools Cairn installs into, in the order Setup lists them. */
export const TOOL_IDS = Object.freeze(['copilot', 'vscode', 'kiro', 'claude-code', 'codex']);

const listDir = (dir) => { try { return readdirSync(dir); } catch { return []; } };

// PATH entries that belong to VS Code's own install: its `bin/copilot-shim` folder (VS Code 1.11x+
// ships `copilot.exe` there) and the Copilot Chat extension's global storage copy of the CLI.
const VSCODE_SHIM = /(copilot-shim|github\.copilot-chat|[\\/]microsoft vs code( insiders)?[\\/]|[\\/]visual studio code[^\\/]*\.app[\\/]|[\\/]share[\\/]code[\\/]|[\\/]\.vscode(-server)?[\\/])/i;

/** The executable names one command can have on this platform (Windows: PATHEXT, or `exts` when given). */
function commandNames(command, platform, env, exts = null) {
  if (platform !== 'win32') return [command];
  const list = (exts ?? String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';')).map((e) => e.trim().toLowerCase()).filter(Boolean);
  // A name that already carries one of the extensions (powershell.exe) is looked up as it is.
  if (list.some((ext) => command.toLowerCase().endsWith(ext))) return [command];
  return list.map((ext) => `${command}${ext}`);
}

/** A PATH folder written as a full path: relative entries ('.', 'bin', '') would be looked up in the working folder. */
export function absolutePathEntry(dir, platform = process.platform) {
  return platform === 'win32' ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\/])/.test(dir) : dir.startsWith('/');
}

/**
 * First PATH folder holding `command`, minus folders `skip` matches, or null. Only absolute PATH entries are
 * searched (a relative one would resolve against the working folder, which may be an untrusted repository).
 * `exts` (Windows) replaces PATHEXT, e.g. ['.exe', '.com'] for programs that can run without a shell.
 */
export function findOnPath(command, { env = process.env, platform = process.platform, exists = existsSync, skip = null, exts = null } = {}) {
  const raw = env.PATH ?? env.Path ?? env.path ?? '';
  const sep = platform === 'win32' ? ';' : platform === process.platform ? hostDelimiter : ':';
  const path = platform === 'win32' ? win32 : posix;
  for (const dir of String(raw).split(sep).map((d) => d.trim().replace(/^"|"$/g, '')).filter(Boolean)) {
    if (!absolutePathEntry(dir, platform)) continue;
    if (skip && skip.test(`${dir}/`)) continue;
    for (const name of commandNames(command, platform, env, exts)) {
      const full = path.join(dir, name);
      if (exists(full)) return full;
    }
  }
  return null;
}

/** Windows installed-programs list (HKCU + HKLM + WOW6432Node), as DisplayName strings. One `reg` per hive. */
export function readUninstallNames({ run = spawnSync, reg = null } = {}) {
  // %SystemRoot%\System32\reg.exe, never a reg.exe in the working folder.
  const program = reg ?? resolveExecutable('reg', { platform: 'win32' });
  if (!program) return [];
  const keys = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  const names = [];
  for (const key of keys) {
    try {
      const out = run(program, ['query', key, '/s', '/v', 'DisplayName'], { encoding: 'utf8', windowsHide: true, timeout: 5000, maxBuffer: 8 * 1024 * 1024 });
      const text = out && typeof out.stdout === 'string' ? out.stdout : '';
      for (const line of text.split(/\r?\n/)) {
        const match = /^\s*DisplayName\s+REG_\w+\s+(.+?)\s*$/.exec(line);
        if (match) names.push(match[1]);
      }
    } catch { /* no registry: not Windows or reg is blocked */ }
  }
  return names;
}

// What each tool's own program looks like. `surface` says which way of using the tool was found.
// `paths(ctx)` are files or folders whose existence proves the tool; `menu` matches Start menu
// shortcut names; `appx` matches MSIX package folder names; `uninstall` matches registry DisplayNames.
const SPECS = {
  copilot: {
    path: [{ command: 'copilot', surface: 'cli', skip: VSCODE_SHIM }],
    paths: ({ home, local, appData, platform }) => (platform === 'win32' ? [
      { path: join(local, 'Programs', 'GitHub Copilot', 'GitHub Copilot.exe'), surface: 'app' },
      { path: join(local, 'Programs', 'github-copilot', 'GitHub Copilot.exe'), surface: 'app' },
      { path: join(local, 'GitHubCopilot'), surface: 'app' },
      { path: join(appData, 'npm', 'copilot.cmd'), surface: 'cli' },
      { path: join(local, 'Microsoft', 'WinGet', 'Links', 'copilot.exe'), surface: 'cli' },
    ] : platform === 'darwin' ? [
      { path: '/Applications/GitHub Copilot.app', surface: 'app' },
      { path: join(home, 'Applications', 'GitHub Copilot.app'), surface: 'app' },
      { path: '/opt/homebrew/bin/copilot', surface: 'cli' },
      { path: '/usr/local/bin/copilot', surface: 'cli' },
    ] : [
      { path: join(home, '.local', 'bin', 'copilot'), surface: 'cli' },
    ]),
    dirs: ({ home, platform }) => (platform === 'linux' ? [{ dir: join(home, 'Applications'), match: /^GitHub-Copilot.*\.AppImage$/i, surface: 'app' }] : []),
    menu: /^GitHub Copilot(?! for)(\.lnk)?$/i,
    appx: /^GitHub\.Copilot(App)?_/i,
    uninstall: /^GitHub Copilot( app)?(\s|$)(?!for)/i,
    menuSurface: 'app',
  },
  vscode: {
    path: [{ command: 'code', surface: 'app' }],
    paths: ({ home, local, programFiles, platform }) => (platform === 'win32' ? [
      { path: join(local, 'Programs', 'Microsoft VS Code', 'Code.exe'), surface: 'app' },
      { path: join(programFiles, 'Microsoft VS Code', 'Code.exe'), surface: 'app' },
      { path: join(local, 'Programs', 'Microsoft VS Code Insiders', 'Code - Insiders.exe'), surface: 'app' },
    ] : platform === 'darwin' ? [
      { path: '/Applications/Visual Studio Code.app', surface: 'app' },
      { path: join(home, 'Applications', 'Visual Studio Code.app'), surface: 'app' },
      { path: '/Applications/Visual Studio Code - Insiders.app', surface: 'app' },
    ] : [
      { path: '/usr/share/code/code', surface: 'app' },
      { path: '/snap/bin/code', surface: 'app' },
      { path: '/usr/bin/code', surface: 'app' },
    ]),
    menu: /^Visual Studio Code( - Insiders)?(\.lnk)?$/i,
    appx: null,
    uninstall: /^Microsoft Visual Studio Code/i,
    menuSurface: 'app',
  },
  kiro: {
    path: [{ command: 'kiro-cli', surface: 'cli' }, { command: 'kiro', surface: 'app' }],
    paths: ({ home, local, programFiles, platform }) => (platform === 'win32' ? [
      { path: join(local, 'Programs', 'Kiro', 'Kiro.exe'), surface: 'app' },
      { path: join(programFiles, 'Kiro', 'Kiro.exe'), surface: 'app' },
      { path: join(home, '.local', 'bin', 'kiro-cli.exe'), surface: 'cli' },
    ] : platform === 'darwin' ? [
      { path: '/Applications/Kiro.app', surface: 'app' },
      { path: join(home, 'Applications', 'Kiro.app'), surface: 'app' },
      { path: join(home, '.local', 'bin', 'kiro-cli'), surface: 'cli' },
    ] : [
      { path: join(home, '.local', 'bin', 'kiro-cli'), surface: 'cli' },
      { path: '/usr/share/kiro/kiro', surface: 'app' },
      { path: '/usr/bin/kiro', surface: 'app' },
    ]),
    menu: /^Kiro(\.lnk)?$/i,
    appx: null,
    uninstall: /^Kiro(\s|$)/i,
    menuSurface: 'app',
  },
  'claude-code': {
    path: [{ command: 'claude', surface: 'cli' }],
    paths: ({ home, local, appData, platform }) => (platform === 'win32' ? [
      { path: join(home, '.local', 'bin', 'claude.exe'), surface: 'cli' },
      { path: join(appData, 'npm', 'claude.cmd'), surface: 'cli' },
      { path: join(home, '.claude', 'local', 'claude.exe'), surface: 'cli' },
      // The Claude desktop app: its Code tab runs Claude Code.
      { path: join(local, 'AnthropicClaude', 'claude.exe'), surface: 'app' },
      { path: join(local, 'Programs', 'Claude', 'Claude.exe'), surface: 'app' },
    ] : platform === 'darwin' ? [
      { path: join(home, '.local', 'bin', 'claude'), surface: 'cli' },
      { path: join(home, '.claude', 'local', 'claude'), surface: 'cli' },
      { path: '/opt/homebrew/bin/claude', surface: 'cli' },
      { path: '/usr/local/bin/claude', surface: 'cli' },
      { path: '/Applications/Claude.app', surface: 'app' },
    ] : [
      { path: join(home, '.local', 'bin', 'claude'), surface: 'cli' },
      { path: join(home, '.claude', 'local', 'claude'), surface: 'cli' },
    ]),
    menu: /^Claude(\.lnk)?$/i,
    appx: /^(AnthropicPBC\.)?Claude_/i,
    uninstall: /^Claude(\s|$)/i,
    menuSurface: 'app',
  },
  codex: {
    path: [{ command: 'codex', surface: 'cli' }],
    paths: ({ home, local, appData, platform }) => (platform === 'win32' ? [
      { path: join(appData, 'npm', 'codex.cmd'), surface: 'cli' },
      { path: join(local, 'Microsoft', 'WinGet', 'Links', 'codex.exe'), surface: 'cli' },
    ] : platform === 'darwin' ? [
      { path: '/opt/homebrew/bin/codex', surface: 'cli' },
      { path: '/usr/local/bin/codex', surface: 'cli' },
      { path: '/Applications/Codex.app', surface: 'app' },
    ] : [
      { path: join(home, '.local', 'bin', 'codex'), surface: 'cli' },
    ]),
    menu: /^Codex(\.lnk)?$/i,
    appx: /^OpenAI\.Codex_/i,
    uninstall: /^(OpenAI )?Codex(\s|$)/i,
    menuSurface: 'app',
  },
};

const SURFACE_WORD = { cli: 'command line', app: 'desktop app' };

/**
 * detectTools({ home, env, platform, exists, list, uninstallNames, realProfile }) ->
 *   { [id]: { present, surfaces: ['app'|'cli'], via: string|null, evidence: string[] } }
 * `home` is the user's home folder. `realProfile` false (a test or sandbox home) ignores PATH, the
 * registry and every folder outside `home`, so the result depends only on what is under `home`.
 * `uninstallNames` is a seam: a list of DisplayNames, or a function returning one (called lazily).
 */
export function detectTools({
  home, env = process.env, platform = process.platform, exists = existsSync, list = listDir,
  uninstallNames = null, realProfile = true,
} = {}) {
  const inHome = (p) => realProfile || (typeof p === 'string' && home && p.startsWith(home));
  const local = realProfile && env.LOCALAPPDATA ? env.LOCALAPPDATA : join(home, 'AppData', 'Local');
  const appData = realProfile && env.APPDATA ? env.APPDATA : join(home, 'AppData', 'Roaming');
  const programData = realProfile && env.ProgramData ? env.ProgramData : join(home, 'ProgramData');
  const programFiles = realProfile && env.ProgramFiles ? env.ProgramFiles : join(home, 'Program Files');
  const ctx = { home, local, appData, programFiles, platform };
  const safeExists = (p) => { try { return inHome(p) && exists(p); } catch { return false; } };

  // Start menu shortcuts (two levels: "Programs/<name>.lnk" and "Programs/<folder>/<name>.lnk").
  let menuNames = null;
  const menu = () => {
    if (menuNames) return menuNames;
    menuNames = [];
    if (platform !== 'win32') return menuNames;
    for (const base of [join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs')]) {
      if (!inHome(base)) continue;
      for (const name of list(base)) {
        menuNames.push(name);
        if (!/\.lnk$/i.test(name)) for (const inner of list(join(base, name))) menuNames.push(inner);
      }
    }
    return menuNames;
  };
  let appxNames = null;
  const appx = () => (appxNames ??= platform === 'win32' ? list(join(local, 'Packages')) : []);
  let registry = null;
  const reg = () => {
    if (registry) return registry;
    if (Array.isArray(uninstallNames)) registry = uninstallNames;
    else if (typeof uninstallNames === 'function') { try { registry = uninstallNames() || []; } catch { registry = []; } }
    else registry = platform === 'win32' && realProfile ? readUninstallNames() : [];
    return registry;
  };

  const result = {};
  for (const id of TOOL_IDS) {
    const spec = SPECS[id];
    const evidence = [];
    const surfaces = new Set();
    const add = (surface, text) => { surfaces.add(surface); evidence.push(text); };
    if (realProfile) {
      for (const probe of spec.path) {
        const hit = findOnPath(probe.command, { env, platform, exists, skip: probe.skip || null });
        if (hit) add(probe.surface, `${probe.command} on PATH (${hit})`);
      }
    }
    for (const probe of spec.paths(ctx)) if (safeExists(probe.path)) add(probe.surface, probe.path);
    for (const probe of (spec.dirs ? spec.dirs(ctx) : [])) {
      if (!inHome(probe.dir)) continue;
      const name = list(probe.dir).find((n) => probe.match.test(n));
      if (name) add(probe.surface, join(probe.dir, name));
    }
    if (!surfaces.size || !surfaces.has(spec.menuSurface)) {
      const shortcut = spec.menu && menu().find((n) => spec.menu.test(n));
      if (shortcut) add(spec.menuSurface, `Start menu shortcut "${shortcut.replace(/\.lnk$/i, '')}"`);
      const pkg = spec.appx && appx().find((n) => spec.appx.test(n));
      if (pkg) add(spec.menuSurface, `app package ${pkg}`);
    }
    if (!surfaces.size && spec.uninstall) {
      const entry = reg().find((n) => spec.uninstall.test(n));
      if (entry) add(spec.menuSurface, `installed programs: ${entry}`);
    }
    const kinds = [...surfaces].sort();
    result[id] = {
      present: kinds.length > 0,
      surfaces: kinds,
      via: kinds.length ? kinds.map((s) => SURFACE_WORD[s]).join(' and ') : null,
      evidence,
    };
  }
  return result;
}

// No tool comes before another by default (Nate, 2026-12-15: users have no hierarchy between their
// tools, so Cairn must not invent one). A tool is put forward only when the usage says so: the one
// present tool, or the present tool that did strictly the most sessions in the window. Otherwise
// there is no lead and every view shows the tools side by side, in a neutral order (by name).
const RECORD = (id) => (id === 'vscode' ? 'copilot' : id); // VS Code sessions land in Copilot's record

/** The display order when nothing decides: alphabetical by the tool's usual name. */
export const NEUTRAL_NAME = Object.freeze({ 'claude-code': 'Claude Code', copilot: 'GitHub Copilot', codex: 'Codex', kiro: 'Kiro', vscode: 'VS Code' });
export const neutralSort = (ids) => [...ids].sort((a, b) => (NEUTRAL_NAME[a] ?? a).localeCompare(NEUTRAL_NAME[b] ?? b));

/**
 * leadTool(present: string[], sessionsByTool?: {[record]: number}) -> id | null
 * `present` is the ids found on this computer; `sessionsByTool` the sessions each usage record holds
 * in the window (VS Code and the Copilot app share one record, under 'copilot'). null = no lead.
 */
export function leadTool(present, sessionsByTool = {}) {
  if (!present.length) return null;
  if (present.length === 1) return present[0];
  const records = [...new Set(present.map(RECORD))];
  const pick = (record) => (record === 'copilot' ? (present.includes('copilot') ? 'copilot' : 'vscode') : record);
  if (records.length === 1) return pick(records[0]);
  const counts = records.map((record) => ({ record, n: Number(sessionsByTool[record]) || 0 })).sort((a, b) => b.n - a.n);
  if (counts[0].n === 0 || counts[0].n === counts[1].n) return null;
  return pick(counts[0].record);
}
