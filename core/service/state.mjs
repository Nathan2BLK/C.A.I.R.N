// The background hub's state file (~/.cairn/hub/service.json): who runs it, on which port, with which token.
// The token lets `cairn service stop` and the page ask the running hub to stop or restart; the file is
// written for the owner only (0600) and lives in the Cairn home, like the rest of the user's state.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { safeHomePath } from '../security/home-path.mjs';
import { retrySync } from '../fs/atomic.mjs';
import { parseJson } from '../fs/json.mjs';

export const SERVICE_SCHEMA = 'cairn.hub-service/1';

export const serviceStatePath = (home) => join(resolve(home), 'hub', 'service.json');
export const serviceLogPath = (home) => join(resolve(home), 'hub', 'service.log');

export function readServiceState(home) {
  const path = serviceStatePath(home);
  if (!existsSync(path)) return null;
  try {
    const value = parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    return value?.schema === SERVICE_SCHEMA ? value : null;
  } catch {
    return null;
  }
}

function writeState(home, value) {
  const path = safeHomePath(home, serviceStatePath(home));
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  try { chmodSync(temporary, 0o600); } catch { /* Windows: the profile folder is already private */ }
  // Windows: an antivirus or indexer reading the file makes a rename fail for a moment (EPERM, EBUSY).
  try {
    retrySync(() => renameSync(temporary, path));
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return value;
}

/** Merge `patch` into the state file (creating it); returns the new state. */
export function updateServiceState(home, patch) {
  const current = readServiceState(home) ?? { schema: SERVICE_SCHEMA };
  return writeState(home, { ...current, ...patch, schema: SERVICE_SCHEMA });
}

export function clearServiceState(home) {
  rmSync(safeHomePath(home, serviceStatePath(home)), { force: true });
}

/** How often a supervisor says it is alive, and after how long without a word it counts as gone. */
export const HEARTBEAT_MS = 15_000;
export const HEARTBEAT_STALE_MS = 60_000;

/**
 * True when the supervisor the state names still runs: its process exists and, for supervisors that write a
 * heartbeat (0.12.2 and later), it wrote one recently. Windows reuses process ids, so an id alone can name an
 * unrelated process long after the supervisor died; then the app waited for a hub nobody was starting.
 */
export function supervisorAlive(state, now = Date.now()) {
  if (!state?.supervisorPid || !processAlive(state.supervisorPid)) return false;
  if (!state.heartbeatAt) return true;
  const at = Date.parse(state.heartbeatAt);
  return Number.isFinite(at) && now - at < HEARTBEAT_STALE_MS;
}

/** True when a process with this id exists (signal 0 checks without touching it). */
export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}
