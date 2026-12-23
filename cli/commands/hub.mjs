import { logEvent } from '../../core/log/events.mjs';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { findVault } from '../../core/brain/config.mjs';
import { readUserConfig } from '../../core/config/user-config.mjs';
import { DEFAULT_PORT, HUB_HOST, createHub } from '../../core/hub/server.mjs';
import { cairnHome } from '../../core/install/state.mjs';
import { probeService } from '../../core/service/client.mjs';
import { updateServiceState } from '../../core/service/state.mjs';
import { childEnv, takeSecret } from '../../core/security/child-env.mjs';
import { constants as osConstants, setPriority } from 'node:os';
import { resolveExecutable } from '../../core/security/executable.mjs';
import { desktopAppInstalled, launchUrl } from '../../core/hub/launch.mjs';

const USAGE = 'Usage: cairn hub [--port <n>] [--no-open] [--browser] [--foreground] [--home <dir>] [--vault <dir>]';

function parse(args) {
  const options = { port: DEFAULT_PORT, open: true };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--no-open') options.open = false;
    else if (argument === '--browser') options.browser = true; // open the screens in a browser even where the app is installed
    else if (argument === '--supervised') options.supervised = true; // started by `cairn service run`
    else if (argument === '--foreground') options.foreground = true;
    else if (['--port', '--home', '--vault', '--host'].includes(argument)) {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      if (argument === '--port') {
        options.portGiven = true;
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
    if (typeof configured === 'string' && configured) {
      if (existsSync(configured)) return resolve(configured);
      // Configured but out of reach (moved, unplugged drive): no silent switch to another brain found from
      // the current folder. Doctor names the missing place, and Setup offers to reconnect it.
      return null;
    }
  } catch {
    // An unreadable config falls back to the lookup below; doctor reports the config itself.
  }
  return findVault();
}

// "Your brain at <path> is not reachable" when the config names a folder that is not there; null otherwise.
function missingVaultLine(home) {
  try {
    const configured = readUserConfig({ home }).vault;
    if (typeof configured === 'string' && configured && !existsSync(configured)) {
      return `Your brain at ${configured} is not reachable (moved, or on a drive that is not mounted): reconnect it on the Setup screen.`;
    }
  } catch {
    // The config itself is unreadable: doctor and the hub's Home name it.
  }
  return null;
}

// A hub that needs longer than this to warm its first screens is logged as a warning (hub.warm).
export const SLOW_WARM_MS = 20_000;

// Opens the URL we built (never user input) without a shell.
export function openBrowser(url, platform = process.platform) {
  const [command, args] = platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  // By absolute path: never a program of that name in the folder the hub was started from.
  const program = resolveExecutable(command, { platform });
  if (!program) { console.error(`Could not open a browser; open ${url} yourself.`); return; }
  const child = spawn(program, args, { detached: true, stdio: 'ignore', shell: false, env: childEnv() });
  child.on('error', () => console.error(`Could not open a browser; open ${url} yourself.`));
  child.unref();
}

/**
 * `cairn hub`: serves until Ctrl+C, or until the page asks it to stop. When the background hub
 * (cairn service) already runs, opens that one instead, unless --port or --foreground asks for another.
 * Under the service (--supervised) it returns 75 to be started again (after an update), else 0.
 * Seams: waitForStop (default: SIGINT/SIGTERM), open, log, probe, and createHub's.
 */
export async function runHub(args = [], { waitForStop, open = openBrowser, log = console.log, probe = probeService, appInstalled = desktopAppInstalled, ...seams } = {}) {
  let options;
  let hub;
  let requested = null;
  let wake = () => {};
  // Read once, then gone from process.env: nothing the hub starts (agents, git, tools) inherits it.
  const given = takeSecret('CAIRN_HUB_TOKEN');
  try {
    options = parse(args);
    const home = cairnHome(options.home);
    if (!options.supervised && !options.portGiven && !options.foreground) {
      const running = await probe(home);
      if (running?.health && running.state?.url) {
        // Where the desktop app is installed it is the way in: a browser only on request (--browser).
        if (options.open && !options.browser && appInstalled()) {
          log(`Cairn already runs in the background (Cairn ${running.health.version}): open the Cairn app. To open it in a browser instead: cairn hub --browser.`);
          return 0;
        }
        log(`Cairn Hub already runs in the background on ${running.state.url} (Cairn ${running.health.version}).${options.open ? ' Opening it.' : ''}`);
        if (options.open) open(launchUrl(running.state.url, running.state.token));
        return 0;
      }
    }
    const vault = hubVault(options.vault, home);
    const token = options.supervised ? given : undefined;
    hub = createHub({ home, vault, ...(token ? { token } : {}), ...seams,
      lifecycle: { supervised: Boolean(options.supervised), requestExit: (code) => { requested = code; wake(); } } });
    if (options.supervised) {
      // A background hub gives way to whatever the user is doing.
      try { setPriority(osConstants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not allowed here: keep the normal priority */ }
    }
    const started = Date.now();
    // Listen first, then warm the caches: with many brains (or a slow disk) warming can take longer than
    // the app waits for the hub to answer (a minute), and a page asked during the warm-up joins the reads
    // already under way instead of failing. Maintenance jobs start once the warm-up is over.
    const { url, port } = await hub.listen(options.port, { onBusy: (busy) => log(`Port ${busy} is in use; trying ${busy + 1}.`) });
    if (options.supervised) updateServiceState(home, { port, url, childPid: process.pid, bootId: hub.life.bootId, version: hub.life.version, status: 'running' });
    log(`Cairn Hub on ${url} (127.0.0.1 only; answering in ${Date.now() - started} ms). ${options.supervised ? 'Running in the background.' : 'Press Ctrl+C to stop.'}`);
    logEvent('hub.start', { port, ms: Date.now() - started, supervised: Boolean(options.supervised), node: process.versions.node }, { home });
    try {
      const parts = await hub.warm();
      log(`Cairn Hub warmed up in ${Date.now() - started} ms.`);
      const warmMs = Date.now() - started;
      // Over SLOW_WARM_MS it is a warning, so the support report lists it as a finding with each part's time.
      logEvent('hub.warm', { ms: warmMs, ...(parts && typeof parts === 'object' ? parts : {}) }, { home, level: warmMs > SLOW_WARM_MS ? 'warn' : 'info' });
    } catch (error) {
      log(`Cairn Hub warm-up failed (${error.message}); pages load their data when asked.`);
    }
    hub.maintenance.start();
    hub.schedules.start();
    if (!vault) log(missingVaultLine(home) ?? 'No brain vault found: connect one on the Setup screen, or set CAIRN_BRAIN or pass --vault <dir>.');
    if (options.port !== 0 && port !== options.port) log(`Note: port ${options.port} was busy; the hub uses ${port}.`);
    if (options.open) open(hub.launchUrl());
    else if (!options.supervised) log(`Not opened (--no-open). Open the screens with this address (it gives access; a plain ${url} shows no data): ${hub.launchUrl()}`);
  } catch (error) {
    console.error(error.message);
    await hub?.close();
    return 1;
  }
  await new Promise((resolvePromise) => {
    const stop = () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      resolvePromise();
    };
    wake = stop;
    if (requested !== null) stop();
    if (waitForStop) Promise.resolve(waitForStop(hub)).then(stop);
    else {
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    }
  });
  const stopping = Date.now();
  await hub.close();
  logEvent('hub.stop', { ms: Date.now() - stopping }, { home: cairnHome(options.home) });
  const restart = requested === 75 && options.supervised;
  log(restart ? 'Cairn Hub restarting.' : 'Cairn Hub stopped.');
  return restart ? 75 : 0;
}
