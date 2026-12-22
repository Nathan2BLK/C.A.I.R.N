// Repair an unreadable Cairn file from the hub: ~/.cairn/config.json, the hub settings, the background jobs
// config or the scheduled tasks. The file is moved aside as <file>.broken-<UTC time> (never deleted, never
// overwritten) and Cairn starts from its defaults for that file; nothing else changes. Previewed first, like
// every change (action `repair-file`).
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { retrySync, withFileLock } from '../fs/atomic.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import { readUserConfig, userConfigPath } from '../config/user-config.mjs';
import { readSettings, settingsPath } from './settings.mjs';
import { maintenanceConfigPath } from './maintenance.mjs';
import { schedulesPath } from '../schedule/tasks.mjs';
import { HubError } from './util.mjs';
import { parseJson } from '../fs/json.mjs';

/** What each repairable file is, where it lives and what its defaults mean, in plain words. */
export const REPAIRABLE = Object.freeze({
  config: {
    label: 'Cairn config',
    path: (home) => userConfigPath(home),
    after: 'Cairn starts from its defaults: no brain is connected and the default packs apply until you set them again (Setup › Brain connects your brain in one step). Your notes, packs and installed files are not touched.',
  },
  settings: {
    label: 'hub settings',
    path: (home) => settingsPath(home),
    after: 'The hub uses its default theme, accent and Home layout until you change them again. Your Cairn config, brains and agents are not touched.',
  },
  maintenance: {
    label: 'background jobs config',
    path: (home) => maintenanceConfigPath(home),
    after: 'Every background job stays off until you turn it on again in Scheduled. What they did last is kept.',
  },
  schedules: {
    label: 'scheduled tasks',
    path: (home) => schedulesPath(home),
    after: 'The list of your scheduled tasks is empty until you make them again; the copy keeps what the old file held. What the runs did is kept.',
  },
});
export const REPAIR_FILES = Object.keys(REPAIRABLE);

const stampOf = (now) => now.toISOString().replace(/\.\d+Z$/, 'Z').replaceAll(':', '-');

/** `<path>.broken-<UTC time>`, with -1, -2… when a copy of that second is already there. */
export function brokenName(path, now = new Date()) {
  const stamp = stampOf(now);
  for (let n = 0; n < 100; n += 1) {
    const target = `${path}.broken-${stamp}${n ? `-${n}` : ''}`;
    if (!existsSync(target)) return target;
  }
  throw new HubError(409, 'refused', `Refused: too many broken copies of ${path} for one second; try again`);
}

// Not valid JSON or not a JSON object, for the two hub files (read straight, so a BOM or an empty file counts as readable).
function jsonProblem(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8').replace(/^﻿/, '');
  } catch (error) {
    return `it cannot be read (${error.code || error.message})`;
  }
  if (!text.trim()) return null;
  let value;
  try {
    value = parseJson(text);
  } catch (error) {
    return `it is not valid JSON (${error.message})`;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'it does not hold a JSON object';
  return null;
}

/**
 * Whether a file needs repair: { file, label, path, exists, broken, reason }. Only a file Cairn cannot read is
 * broken: a config with a key this version does not know, or hub settings with one bad value, still count
 * (the hub settings are refused as a whole, so they are broken too); a missing file is not.
 */
export function repairState(home, file) {
  const spec = REPAIRABLE[file];
  if (!spec) throw new HubError(400, 'invalid_arguments', `file must be one of ${REPAIR_FILES.join(', ')}`);
  const path = spec.path(home);
  const base = { file, label: spec.label, path, exists: existsSync(path) };
  if (!base.exists) return { ...base, broken: false, reason: null };
  if (file === 'config') {
    try {
      readUserConfig({ home });
      return { ...base, broken: false, reason: null };
    } catch (error) {
      return { ...base, broken: true, reason: error.reason ? `it is not valid JSON (${error.reason})` : /not a JSON object/.test(error.message) ? 'it does not hold a JSON object' : `it cannot be read (${error.message})` };
    }
  }
  if (file === 'settings') {
    const problem = jsonProblem(path);
    if (problem) return { ...base, broken: true, reason: problem };
    const read = readSettings(home);
    if (read.stored) return { ...base, broken: false, reason: null };
    const why = /are invalid \(([\s\S]*)\); defaults/.exec(read.notes[0] || '');
    return { ...base, broken: true, reason: `its values are refused (${why ? why[1] : 'invalid'})` };
  }
  const problem = jsonProblem(path);
  return { ...base, broken: !!problem, reason: problem };
}

function refuseHealthy(state) {
  if (!state.exists) throw new HubError(409, 'nothing_to_repair', `Nothing to repair: ${state.path} does not exist, so Cairn already uses the defaults.`);
  if (!state.broken) throw new HubError(409, 'nothing_to_repair', `Nothing to repair: ${state.path} reads fine. Cairn never moves a file it can read.`);
}

/** The preview: which file moves where, why, and what starting from the defaults means. Writes nothing. */
export function repairPlan(home, file, { now = new Date() } = {}) {
  const state = repairState(home, file);
  refuseHealthy(state);
  const moveTo = brokenName(state.path, now);
  return { ...state, moveTo, after: REPAIRABLE[file].after, unchanged: 'Nothing else changes; the moved file stays next to the original so you can open it or put it back.' };
}

/**
 * Move the unreadable file aside, under its lock (the CLI and the hub never race on it), after checking again
 * that it is still unreadable: a file fixed by hand in the meantime is left alone (409 nothing_to_repair).
 */
export function applyRepair(home, file, { now = new Date() } = {}) {
  const spec = REPAIRABLE[file];
  if (!spec) throw new HubError(400, 'invalid_arguments', `file must be one of ${REPAIR_FILES.join(', ')}`);
  const path = safeHomePath(home, spec.path(home));
  return withFileLock(path, () => {
    const state = repairState(home, file);
    refuseHealthy(state);
    const moveTo = brokenName(path, now);
    retrySync(() => renameSync(path, moveTo));
    return { file, label: spec.label, path, movedTo: moveTo, after: spec.after };
  });
}
