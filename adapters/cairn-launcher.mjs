import { fileURLToPath } from 'node:url';

// How a tool starts the Cairn CLI. Several tools start MCP servers without a shell (Claude Code,
// Kiro CLI and IDE) and cannot start the `cairn.cmd` shim of a global npm install on Windows by its
// bare name. The launcher names the Node that runs this install and the CLI file of this Cairn, both
// absolute (every install renders again, so the paths follow a moved or updated Cairn). Forward
// slashes work for Windows and Git Bash. A path a shell could expand falls back to `cairn`.
export const CLI_FILE = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const slashes = (path) => path.replaceAll('\\', '/');

export function cairnLauncher({ node = process.execPath, cli = CLI_FILE } = {}) {
  const paths = [slashes(node), slashes(cli)];
  if (paths.some((path) => /["$`\\\n]/.test(path))) return { command: 'cairn', args: [], shell: 'cairn' };
  return { command: paths[0], args: [paths[1]], shell: paths.map((path) => `"${path}"`).join(' ') };
}

// The bare command, for platforms where `cairn` on PATH starts without a shell.
export const BARE_LAUNCHER = Object.freeze({ command: 'cairn', args: [], shell: 'cairn' });

// An MCP entry that starts `cairn`, rewritten to start it through the launcher. Other entries as is.
export function launchedEntry(entry, launcher) {
  if (entry.command !== 'cairn' || launcher.command === 'cairn') return entry;
  return { ...entry, command: launcher.command, args: [...launcher.args, ...(entry.args ?? [])] };
}
