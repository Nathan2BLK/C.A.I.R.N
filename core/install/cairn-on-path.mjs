// Which `cairn` a terminal (and every tool configuration that runs `cairn mcp serve`) really starts.
// On Windows the Cairn app writes its launcher, cairn.cmd, into %LOCALAPPDATA%\Cairn\bin and appends
// that folder to the user's PATH (desktop/src-tauri/src/cli_shim.rs). An older `cairn` earlier on
// PATH (an `npm link` of an old clone, a global npm install) then wins: new commands are "Unknown"
// and the tools' MCP servers run the old Cairn. Read-only: lists files, starts nothing.
import { readFileSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';

const isFile = (path) => { try { return statSync(path).isFile(); } catch { return false; } };
const readText = (path) => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };

/** The npm package an npm launcher (cairn.cmd, cairn.ps1, cairn) starts, read from its text, or null. */
/** The cairn.mjs a hand-written launcher starts (`node "...\\cli\\bin\\cairn.mjs" %*`), or null. */
export function launcherTargetOf(launcherText) {
  const match = /"([^"\r\n]*cairn\.mjs)"/i.exec(String(launcherText ?? ''));
  return match && !/node_modules[\\/]/i.test(match[1]) && !/%dp0%|\$basedir|\$PSScriptRoot/i.test(match[1]) ? match[1] : null;
}

export function npmPackageOf(launcherText) {
  const match = /node_modules[\\/]((?:@[^\\/"'\s]+[\\/])?[^\\/"'\s]+)[\\/]/i.exec(String(launcherText ?? ''));
  return match ? match[1].replace(/\\/g, '/') : null;
}

/** The folder of the app's launcher, or null off Windows / without LOCALAPPDATA. */
export function appShimDir({ env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32' || !env.LOCALAPPDATA) return null;
  return win32.join(env.LOCALAPPDATA, 'Cairn', 'bin');
}

const sameDir = (a, b) => String(a).trim().replace(/[\\/]+$/, '').toLowerCase() === String(b).trim().replace(/[\\/]+$/, '').toLowerCase();

/**
 * cairnOnPath({ env, platform, exists }) -> { status, path, appShim, candidates[] }
 * status: 'app' (the app's launcher runs), 'shadowed' (another cairn comes before it), 'other' (no app
 * launcher on this computer, another cairn runs), 'absent'.
 */
export function cairnOnPath({ env = process.env, platform = process.platform, exists = isFile, read = readText } = {}) {
  const windows = platform === 'win32';
  // Paths of the platform asked about, not of the one running (tests ask about Windows from Linux and back).
  const { join, dirname, delimiter } = windows ? win32 : posix;
  const pathValue = env.PATH ?? env.Path ?? '';
  const extensions = windows ? [...new Set(['.ps1', ...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e) => e.toLowerCase())])] : [''];
  const directories = pathValue.split(windows ? ';' : delimiter).map((d) => d.trim().replace(/^"(.*)"$/, '$1').trim().replace(/(?<=.)[\\/]+$/, '')).filter(Boolean);
  const shimDir = appShimDir({ env, platform });
  const appShim = shimDir && exists(join(shimDir, 'cairn.cmd')) ? join(shimDir, 'cairn.cmd') : null;
  const candidates = [];
  const seen = new Set();
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = join(directory, `cairn${extension}`);
      const key = windows ? candidate.toLowerCase() : candidate;
      if (seen.has(key) || !exists(candidate)) continue;
      seen.add(key);
      candidates.push({ path: candidate, app: Boolean(shimDir) && sameDir(dirname(candidate), shimDir) });
    }
  }
  const first = candidates[0] ?? null;
  const status = !first ? 'absent' : first.app ? 'app' : appShim ? 'shadowed' : 'other';
  const text = status === 'shadowed' ? read(first.path) : '';
  const npmPackage = text ? npmPackageOf(text) : null;
  const target = text && !npmPackage ? launcherTargetOf(text) : null;
  return { status, path: first?.path ?? null, appShim, candidates, npmPackage, target };
}

export function cairnOnPathFindings(result) {
  if (result.status === 'absent') {
    // The app puts its folder at the end of the user PATH: only programs started after that see it. Tools'
    // hooks and MCP servers do not need it (they name Node and the CLI file), a terminal does.
    return [{
      rule: 'cairn-absent', severity: 'info', file: result.appShim ?? undefined,
      message: result.appShim
        ? `\`cairn\` is not on the PATH of this process, though the Cairn app's launcher exists (${result.appShim}): this terminal or tool was started before the app added its folder to your user PATH.`
        : '`cairn` is not on PATH: typing `cairn` in a terminal does not work. AI tools are not affected (Cairn writes Node and its CLI file by absolute path into their hooks and MCP entries).',
      fix: result.appShim
        ? `Open a new terminal (or restart the tool, or sign out and in). Until then run it by its full path: "${result.appShim}" --version.`
        : 'Install the Cairn app (it adds `cairn` to your PATH), or from a clone run `npm link`. Then open a new terminal.',
    }];
  }
  if (result.status !== 'shadowed') return [];
  return [{
    rule: 'cairn-shadowed', severity: 'warn', file: result.path,
    message: `The \`cairn\` command your terminal and your tools run is ${result.path}, not the Cairn app's (${result.appShim}): it comes first on PATH. It may be an older Cairn, so new commands say "Unknown" and the tools' brain connection (\`cairn mcp serve\`) runs the old code.`,
    fix: result.target
      ? `It is a hand-written launcher that starts ${result.target}, unknown to npm. Delete the \`cairn\` launchers in ${(/^[A-Za-z]:|\\/.test(result.path) ? win32 : posix).dirname(result.path)} (cairn, cairn.cmd, cairn.ps1), leave the clone itself, then open a new terminal and run \`cairn --version\`.`
      : result.npmPackage
      ? `Remove the older one: \`npm uninstall -g ${result.npmPackage}\` (its npm package; \`npm uninstall -g cairn\` does nothing when the name differs), or move the Cairn app's folder before it in your user PATH. Then open a new terminal and run \`cairn --version\`.`
      : 'Remove the older one (find its package with `npm ls -g --depth=0`, then `npm uninstall -g <package>`), or move the Cairn app\'s folder before it in your user PATH. Then open a new terminal and run `cairn --version`.',
  }];
}
