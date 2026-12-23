// Talks to the background hub on loopback only: is it up, which version, stop or restart it.
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { join } from 'node:path';
import { CLI_PATH } from './supervisor.mjs';
import { readServiceState, supervisorAlive } from './state.mjs';
import { parseJson } from '../fs/json.mjs';

const HOST = '127.0.0.1';

function call(port, path, { method = 'GET', token, timeoutMs = 1500 } = {}) {
  return new Promise((done) => {
    const req = request({ host: HOST, port, path, method, timeout: timeoutMs,
      headers: { Host: `${HOST}:${port}`, ...(token ? { 'X-Cairn-Token': token, 'Content-Type': 'application/json' } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        try { done({ status: res.statusCode, body: parseJson(Buffer.concat(chunks).toString('utf8')) }); } catch { done({ status: res.statusCode, body: null }); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => done(null));
    req.end(method === 'POST' ? '{}' : undefined);
  });
}

/** The running background hub, or null: { state, health } where health is GET /api/health's data. */
export async function probeService(home, { callApi = call } = {}) {
  const state = readServiceState(home);
  if (!state?.port || !supervisorAlive(state)) return state ? { state, health: null } : null;
  const answer = await callApi(state.port, '/api/health');
  return { state, health: answer?.status === 200 ? answer.body?.data ?? null : null };
}

export async function requestStop(home, { callApi = call, restart = false } = {}) {
  const state = readServiceState(home);
  if (!state?.port || !state.token) return false;
  const answer = await callApi(state.port, `/api/actions/${restart ? 'hub-restart' : 'hub-stop'}`, { method: 'POST', token: state.token });
  return answer?.status === 200;
}

/**
 * Start the supervisor detached from this terminal. On Windows it runs under `conhost --headless`, so the
 * hub and the git it runs get a hidden console instead of opening windows.
 */
export function launchDetached({ home, port, vault, platform = process.platform, node = process.execPath, cli = CLI_PATH, spawnProcess = spawn, env = process.env } = {}) {
  const args = [cli, 'service', 'run', '--home', home, ...(port !== undefined ? ['--port', String(port)] : []), ...(vault ? ['--vault', vault] : [])];
  const [command, argv] = platform === 'win32'
    ? [join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'conhost.exe'), ['--headless', node, ...args]]
    : [node, args];
  const child = spawnProcess(command, argv, { detached: true, stdio: 'ignore', windowsHide: true, shell: false });
  child.on?.('error', () => {});
  child.unref?.();
  return { command, args: argv };
}

/** Poll until the background hub answers (or `timeoutMs` passes); returns probeService's answer or null. */
export async function waitForService(home, { timeoutMs = 20_000, intervalMs = 300, probe = probeService, sleep = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const found = await probe(home);
    if (found?.health) return found;
    if (found?.state?.status === 'failed') return found;
    await sleep(intervalMs);
  }
  return null;
}

/**
 * Poll until the background hub that was asked to stop is gone; false when it still runs after `timeoutMs`.
 * Whoever starts Cairn right after a stop (an app that has just updated itself) would otherwise find the one
 * that is leaving, take it for running, and start nothing.
 */
export async function waitForStop(home, supervisorPid, { timeoutMs = 15_000, intervalMs = 100, read = readServiceState, alive = supervisorAlive, sleep = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const state = read(home);
    if (state?.supervisorPid !== supervisorPid || !alive(state)) return true;
    await sleep(intervalMs);
  }
  return false;
}
