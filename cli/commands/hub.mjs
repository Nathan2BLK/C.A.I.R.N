import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { findVault } from '../../core/brain/config.mjs';
import { readUserConfig } from '../../core/config/user-config.mjs';
import { DEFAULT_PORT, HUB_HOST, createHub } from '../../core/hub/server.mjs';
import { cairnHome } from '../../core/install/state.mjs';

const USAGE = 'Usage: cairn hub [--port <n>] [--no-open] [--home <dir>] [--vault <dir>]';

function parse(args) {
  const options = { port: DEFAULT_PORT, open: true };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--no-open') options.open = false;
    else if (['--port', '--home', '--vault', '--host'].includes(argument)) {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      if (argument === '--port') {
        // 0 asks the OS for a free port.
        if (!/^\d+$/.test(value) || Number(value) > 65535) throw new Error(`--port must be an integer from 0 to 65535: ${value}`);
        options.port = Number(value);
      } else if (argument === '--host') {
        if (value !== HUB_HOST) throw new Error(`Refused: the hub binds ${HUB_HOST} only (asked for ${value})`);
      } else options[argument.slice(2)] = value;
    } else throw new Error(`Unknown hub option: ${argument}\n${USAGE}`);
  }
  return options;
}

// The vault the hub reads: --vault, else CAIRN_BRAIN, the config of this Cairn home, or the current directory.
function hubVault(explicit, home) {
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`Vault not found: ${explicit}`);
    return resolve(explicit);
  }
  if (process.env.CAIRN_BRAIN && existsSync(process.env.CAIRN_BRAIN)) return resolve(process.env.CAIRN_BRAIN);
  try {
    // The loose reader: a config that also lists packs (cairn pack enable) still gives its vault.
    const configured = readUserConfig({ home }).vault;
    if (typeof configured === 'string' && configured && existsSync(configured)) return resolve(configured);
  } catch {
    // An unreadable config falls back to the lookup below; doctor reports the config itself.
  }
  return findVault();
}

// Opens the URL we built (never user input) without a shell.
export function openBrowser(url, platform = process.platform) {
  const [command, args] = platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = spawn(command, args, { detached: true, stdio: 'ignore', shell: false });
  child.on('error', () => console.error(`Could not open a browser; open ${url} yourself.`));
  child.unref();
}

/** `cairn hub`: serves until Ctrl+C. `waitForStop` is a test seam (default: SIGINT/SIGTERM). */
export async function runHub(args = [], { waitForStop, open = openBrowser, log = console.log, ...seams } = {}) {
  let options;
  let hub;
  try {
    options = parse(args);
    const home = cairnHome(options.home);
    const vault = hubVault(options.vault, home);
    hub = createHub({ home, vault, ...seams });
    const started = Date.now();
    await hub.warm();
    const { url, port } = await hub.listen(options.port, { onBusy: (busy) => log(`Port ${busy} is in use; trying ${busy + 1}.`) });
    log(`Cairn Hub on ${url} (127.0.0.1 only; ready in ${Date.now() - started} ms). Press Ctrl+C to stop.`);
    if (!vault) log('No brain vault found: connect one on the Setup screen, or set CAIRN_BRAIN or pass --vault <dir>.');
    if (options.port !== 0 && port !== options.port) log(`Note: port ${options.port} was busy; the hub uses ${port}.`);
    if (options.open) open(url);
  } catch (error) {
    console.error(error.message);
    await hub?.close();
    return 1;
  }
  await (waitForStop ? waitForStop(hub) : new Promise((resolvePromise) => {
    const stop = () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      resolvePromise();
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }));
  await hub.close();
  log('Cairn Hub stopped.');
  return 0;
}
