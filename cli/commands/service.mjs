// `cairn service`: the hub as a background app.
//   install    start at sign-in (+ Start menu shortcut on Windows), then start now
//   uninstall  stop it and remove the sign-in start
//   start      start in the background now (no sign-in start)       stop | restart
//   status     is it running, on which port, which version, sign-in start on or off
//   open       start it when needed, then open the hub as an app window
//   autostart  on|off: sign-in start only, without starting or stopping the hub (the desktop app's tray uses it)
//   run        the supervisor itself, in this terminal (what sign-in start runs)
import { cairnHome } from '../../core/install/state.mjs';
import { DEFAULT_PORT } from '../../core/hub/server.mjs';
import { openAppWindow } from '../../core/service/app-window.mjs';
import { autostartPlan, autostartState, disableAutostart, enableAutostart } from '../../core/service/autostart.mjs';
import { launchDetached, probeService, requestStop, waitForService, waitForStop } from '../../core/service/client.mjs';
import { clearServiceState, serviceLogPath, supervisorAlive } from '../../core/service/state.mjs';
import { runSupervisor } from '../../core/service/supervisor.mjs';
import { launchUrl } from '../../core/hub/launch.mjs';

const USAGE = 'Usage: cairn service <install|uninstall|start|stop|restart|status|open|run|autostart on|off> [--home <dir>] [--port <n>] [--vault <dir>] [--force] [--json]';

function parse(args) {
  const [command, ...more] = args;
  const options = { command, json: false };
  let rest = more;
  if (command === 'autostart') {
    if (!['on', 'off'].includes(more[0])) throw new Error(USAGE);
    options.value = more[0] === 'on';
    rest = more.slice(1);
  }
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (argument === '--json') options.json = true;
    else if (argument === '--force') options.force = true;
    else if (argument === '--home' || argument === '--port' || argument === '--vault') {
      const value = rest[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      if (argument === '--port' && (!/^\d+$/.test(value) || Number(value) > 65535)) throw new Error(`--port must be an integer from 0 to 65535: ${value}`);
      options[argument.slice(2)] = argument === '--port' ? Number(value) : value;
    } else throw new Error(`Unknown service option: ${argument}\n${USAGE}`);
  }
  return options;
}

async function ensureStarted(home, seams, log, { port, vault } = {}) {
  const running = await seams.probe(home);
  if (running?.health) {
    if (port !== undefined && running.state?.port !== port) log(`The background hub already runs on ${running.state.url}: --port ${port} applies at its next start (cairn service stop, then start).`);
    return running;
  }
  if (supervisorAlive(running?.state)) {
    const waited = await seams.wait(home, { timeoutMs: 10_000 });
    if (waited?.health) return waited;
  }
  // A "failed" state left by an earlier supervisor that is gone: start fresh, so the wait below does not
  // read the old state and report a failure while the new hub starts.
  if (running?.state && !supervisorAlive(running.state)) seams.clear(home);
  seams.launch({ home, ...(port !== undefined ? { port } : {}), ...(vault ? { vault } : {}) });
  log('Starting the Cairn hub in the background...');
  const started = await seams.wait(home);
  if (!started?.health) throw new Error(`The background hub did not answer. See ${serviceLogPath(home)}, or run cairn service run to see it in this terminal.`);
  return started;
}

export async function runService(args = [], {
  log = console.log, probe = probeService, wait = waitForService, launch = launchDetached, stop = requestStop, gone = waitForStop,
  supervise = runSupervisor, openWindow = openAppWindow, plan = autostartPlan, enable = enableAutostart, disable = disableAutostart, state: autostart = autostartState,
  enabled = null, clear = clearServiceState,
} = {}) {
  const seams = { probe, wait, launch, clear };
  let options;
  try {
    options = parse(args);
    const home = cairnHome(options.home);
    const { command } = options;
    if (command === 'run') {
      const running = await probe(home);
      if (running?.health) throw new Error(`Refused: the background hub already runs on ${running.state.url}. Stop it first with cairn service stop.`);
      return await supervise({ home, port: options.port ?? DEFAULT_PORT, vault: options.vault });
    }
    const where = { port: options.port, vault: options.vault };
    const planFor = () => plan({ home, ...(options.port !== undefined ? { port: options.port } : {}), ...(options.vault ? { vault: options.vault } : {}) });
    if (command === 'start') {
      const { state, health } = await ensureStarted(home, seams, log, where);
      log(`Cairn Hub runs in the background on ${state.url} (Cairn ${health.version}). Open it with cairn service open.`);
      return 0;
    }
    if (command === 'open') {
      const { state } = await ensureStarted(home, seams, log, where);
      const opened = openWindow(launchUrl(state.url, state.token));
      log(`Opened ${state.url}${opened.app ? ' as an app window' : ''}.`);
      return 0;
    }
    if (command === 'stop' || command === 'restart') {
      const running = await probe(home);
      if (!running?.health) { log('The background hub is not running.'); return command === 'stop' ? 0 : (await runService(['start', '--home', home, ...(options.port !== undefined ? ['--port', String(options.port)] : [])], { log, probe, wait, launch, stop, gone, supervise, openWindow, plan, enable, disable, state: autostart, enabled, clear })); }
      if (!(await stop(home, { restart: command === 'restart' }))) throw new Error('The background hub did not accept the request; see cairn service status.');
      if (command === 'restart') {
        const previous = running.health.bootId;
        const until = Date.now() + 20_000;
        let again = null;
        while (Date.now() < until) {
          again = await probe(home);
          if (again?.health && again.health.bootId !== previous) break;
          await new Promise((done) => setTimeout(done, 300));
        }
        log(again?.health && again.health.bootId !== previous ? `Restarted on ${again.state.url} (Cairn ${again.health.version}).` : 'Restart asked; the hub has not answered yet (see cairn service status).');
      } else log(await gone(home, running.state.supervisorPid) ? 'The background hub is stopped.' : `The background hub was asked to stop and is still finishing; see ${serviceLogPath(home)}.`);
      return 0;
    }
    if (command === 'install') {
      // Sign-in start that belongs to another Cairn home is left alone (said, not fatal): the hub still starts.
      let signIn = true;
      try {
        const steps = enable(planFor(), { force: Boolean(options.force) });
        for (const step of steps) log(`Sign-in start: ${step}`);
      } catch (error) {
        signIn = false;
        log(`Sign-in start not changed: ${error.message}`);
      }
      const { state } = await ensureStarted(home, seams, log, where);
      log(signIn
        ? `Cairn Hub runs in the background on ${state.url} and starts when you sign in. Turn it off with cairn service uninstall or in the hub's Settings.`
        : `Cairn Hub runs in the background on ${state.url}.`);
      return 0;
    }
    if (command === 'autostart') {
      const force = Boolean(options.force);
      const steps = options.value ? enable(planFor(), { force }) : disable(planFor(), { force });
      log(options.value ? `Start at sign-in is on${steps.length ? ` (${steps.join(', ')})` : ''}.` : 'Start at sign-in is off.');
      return 0;
    }
    if (command === 'uninstall') {
      let steps = [];
      try {
        steps = disable(planFor(), { force: Boolean(options.force) });
      } catch (error) {
        log(`Sign-in start not removed: ${error.message}`);
      }
      for (const step of steps) log(`Removed: ${step}`);
      const running = await probe(home);
      if (running?.health && await stop(home, { restart: false })) await gone(home, running.state.supervisorPid);
      log('Sign-in start is off and the background hub is stopped. Your settings and maintenance choices stay in ~/.cairn/hub.');
      return 0;
    }
    if (command === 'status') {
      const running = await probe(home);
      let signIn = null;
      try { signIn = enabled ? { on: Boolean(enabled(plan({ home }))) } : autostart(plan({ home })); } catch { /* unknown on this platform */ }
      const autostartOn = signIn === null ? null : Boolean(signIn.on);
      const status = {
        running: Boolean(running?.health),
        url: running?.health ? running.state.url : null,
        // The address that opens the screens with access (the desktop app navigates there; never printed).
        openUrl: running?.health ? launchUrl(running.state.url, running.state.token) : null,
        version: running?.health?.version ?? null,
        installedVersion: running?.health?.installedVersion ?? null,
        since: running?.health?.startedAt ?? null,
        state: running?.state?.status ?? null,
        supervisor: supervisorAlive(running?.state),
        autostart: autostartOn,
        ...(signIn?.other ? { autostartHome: signIn.home } : {}),
        log: serviceLogPath(home),
      };
      if (options.json) log(JSON.stringify({ schema: 'cairn.service-status/1', ...status }, null, 2));
      else {
        log(status.running ? `Running on ${status.url} (Cairn ${status.version}, since ${status.since}).` : status.state === 'failed' ? 'Stopped after repeated errors: see the log, then run cairn service start.' : 'Not running.');
        if (status.running && status.installedVersion && status.installedVersion !== status.version) log(`Cairn ${status.installedVersion} is installed: the hub moves to it at its next restart (cairn service restart).`);
        log(`Start at sign-in: ${autostartOn === null ? 'unknown' : autostartOn ? 'on' : signIn.other ? `off for this home (on for ${signIn.home ?? 'another Cairn home'})` : 'off'}. Log: ${status.log}`);
      }
      return 0;
    }
    throw new Error(USAGE);
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
