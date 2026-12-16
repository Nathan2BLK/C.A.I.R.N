// `cairn service run`: a small supervisor that keeps the hub running in the background.
// It starts the hub as a child process and:
//   - starts it again on exit code 75 (RESTART_EXIT), which the hub uses after an update, so the new
//     version runs without anyone pressing Ctrl+C;
//   - starts it again after a crash, waiting longer each time, and gives up after too many crashes;
//   - stops on exit code 0 (asked to stop) or on SIGINT/SIGTERM.
// The token is made here once and passed to every child, so an open page keeps working across restarts.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv } from '../security/child-env.mjs';
import { currentVersion } from '../version.mjs';
import { logEvent } from '../log/events.mjs';
import { clearServiceState, HEARTBEAT_MS, serviceLogPath, updateServiceState } from './state.mjs';

export const RESTART_EXIT = 75;
export const CLI_PATH = fileURLToPath(new URL('../../cli/bin/cairn.mjs', import.meta.url));
const LOG_MAX = 1024 * 1024;

export function fileLogger(home) {
  const file = serviceLogPath(home);
  return (line) => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      try {
        if (statSync(file).size > LOG_MAX) renameSync(file, `${file}.1`);
      } catch { /* no log yet */ }
      appendFileSync(file, `${new Date().toISOString()} ${String(line).trimEnd()}\n`);
    } catch { /* logging never stops the service */ }
  };
}

/** Wait before the next start after `crashes` crashes in a row: 1 s, 2 s, 4 s ... at most 30 s. */
export const backoffMs = (crashes) => Math.min(30_000, 1000 * 2 ** Math.max(0, crashes - 1));

/**
 * Runs until the hub asks to stop, a signal arrives, or it crashed `maxCrashes` times within `crashWindowMs`.
 * Seams for tests: spawnChild, sleep, now, signals (an EventEmitter-like with on/off), log.
 */
export async function runSupervisor({
  home, port, vault, node = process.execPath, cli = CLI_PATH, spawnChild = spawn,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = () => Date.now(),
  signals = process, log = fileLogger(home), event = (ev, fields, level) => logEvent(ev, fields, { home, level }), maxCrashes = 5, crashWindowMs = 120_000, token: givenToken,
} = {}) {
  if (!home) throw new Error('runSupervisor requires the Cairn home');
  const token = givenToken ?? randomBytes(32).toString('base64url');
  let stopping = false;
  let stopReason = 'asked';
  let child = null;
  const onSignal = () => {
    stopping = true;
    log('Stop asked (signal): stopping the hub.');
    stopReason = 'signal';
    child?.kill();
  };
  signals.on('SIGINT', onSignal);
  signals.on('SIGTERM', onSignal);
  updateServiceState(home, { supervisorPid: process.pid, token, status: 'starting', startedAt: new Date(now()).toISOString(), heartbeatAt: new Date(now()).toISOString(), version: currentVersion(), port: null, url: null, childPid: null });
  // The heartbeat tells the app and the CLI that this supervisor, not a process that got its id later, still runs.
  const heartbeat = setInterval(() => {
    try { updateServiceState(home, { heartbeatAt: new Date(now()).toISOString() }); } catch { /* next beat */ }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();
  log(`Supervisor ${process.pid} started (Cairn ${currentVersion()}).`);
  event('service.start', { node: process.versions.node });
  const crashes = [];
  let outcome = 'stopped';
  try {
    while (!stopping) {
      const args = [cli, 'hub', '--supervised', '--no-open', '--home', home, ...(port !== undefined ? ['--port', String(port)] : []), ...(vault ? ['--vault', vault] : [])];
      child = spawnChild(node, args, {
        env: { ...childEnv(process.env), CAIRN_HUB_TOKEN: token, CAIRN_HOME: home },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      updateServiceState(home, { childPid: child.pid ?? null, status: 'running' });
      const childStarted = now();
      child.stdout?.on('data', (chunk) => String(chunk).split(/\r?\n/).filter(Boolean).forEach((line) => log(`hub: ${line}`)));
      child.stderr?.on('data', (chunk) => String(chunk).split(/\r?\n/).filter(Boolean).forEach((line) => log(`hub error: ${line}`)));
      const code = await new Promise((done) => {
        child.once('error', (error) => { log(`Could not start the hub: ${error.message}`); done(1); });
        child.once('exit', (exitCode, signal) => done(exitCode ?? (signal ? 1 : 0)));
      });
      child = null;
      if (stopping || code === 0) { outcome = 'stopped'; break; }
      event('service.hub.exit', { exit: code, restart: code === RESTART_EXIT, crashes: code === RESTART_EXIT ? crashes.length : crashes.length + 1, ms: now() - childStarted }, code === RESTART_EXIT ? 'info' : 'error');
      if (code === RESTART_EXIT) {
        log('The hub asked for a restart (update or settings): starting it again.');
        updateServiceState(home, { status: 'restarting' });
        continue;
      }
      const at = now();
      crashes.push(at);
      while (crashes.length && at - crashes[0] > crashWindowMs) crashes.shift();
      if (crashes.length >= maxCrashes) {
        log(`The hub stopped with an error ${crashes.length} times in ${Math.round(crashWindowMs / 1000)} s: giving up. See this log, then run cairn service start.`);
        outcome = 'failed';
        stopReason = 'crashes';
        event('service.giveup', { crashes: crashes.length }, 'error');
        break;
      }
      const wait = backoffMs(crashes.length);
      log(`The hub stopped with code ${code}; starting it again in ${Math.round(wait / 1000)} s.`);
      updateServiceState(home, { status: 'restarting' });
      await sleep(wait);
    }
  } finally {
    clearInterval(heartbeat);
    signals.off('SIGINT', onSignal);
    signals.off('SIGTERM', onSignal);
    if (outcome === 'failed') updateServiceState(home, { status: 'failed', childPid: null, supervisorPid: null });
    else clearServiceState(home);
    log(`Supervisor ${process.pid} ${outcome}.`);
    event('service.stop', { reason: stopReason }, 'info');
  }
  return outcome === 'failed' ? 1 : 0;
}
