// Background maintenance: small jobs the hub runs on its own while it is up, each one opt-in.
// Config (what is on, how often) is ~/.cairn/hub/maintenance.json; what happened last is
// ~/.cairn/hub/maintenance-state.json, so a restart does not run everything again.
// Light by design: one job at a time, never while another hub job runs, a quiet delay after start,
// each job in a worker thread, at most once per interval (one hour minimum).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { safeHomePath } from '../security/home-path.mjs';
import { HubError, keepBrokenCopy } from './util.mjs';
import { appManaged } from '../install/update.mjs';
import { plural } from '../plural.mjs';
import { retrySync } from '../fs/atomic.mjs';
import { ownValue } from '../security/safe-keys.mjs';
import { parseJson } from '../fs/json.mjs';

/**
 * A job's last run time in ms, or null when there is none to trust: a value that is not a date, or one in
 * the future (a clock that was wrong, then corrected), counts as never run, so the job is due again
 * instead of waiting forever.
 */
export function lastRunMs(value, at) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms <= at ? ms : null;
}

export const MAINTENANCE_SCHEMA = 'cairn.hub-maintenance/1';
export const INTERVALS = [1, 3, 6, 12, 24, 72, 168];
const HOUR = 3_600_000;

// id -> worker job kind, default interval, and what it does (shown in the hub).
export const MAINTENANCE_JOBS = Object.freeze({
  'brains-pull': { kind: 'brains-pull', everyHours: 6, title: 'Pull connected brains',
    detail: 'Brings each git brain to its newest version: Cairn clones are updated, your own brain folders only fast-forward, and never when they have local changes.' },
  'brains-index': { kind: 'brains-index', everyHours: 6, title: 'Reindex brains',
    detail: 'Refreshes the search index of your brain and of the brains you can write to (only changed notes are read again).' },
  'usage-collect': { kind: 'collect', everyHours: 6, title: 'Collect usage stats',
    detail: 'Reads new Copilot and Kiro session rows into the usage ledger, so Usage shows the latest consumption.' },
  'architecture-check': { kind: 'architecture-check', everyHours: 24, title: 'Check the setup',
    detail: 'Runs doctor and the definition checks, and keeps the result for the hub.' },
  'packs-update': { kind: 'packs-update', everyHours: 24, title: 'Check for pack updates',
    detail: 'Asks the repository of each pack you added what it holds now, so Setup › Packs shows which packs have a newer version. Downloads and changes nothing.' },
  'packs-apply': { kind: 'packs-apply', everyHours: 24, title: 'Install pack updates',
    detail: 'Moves each added pack to its newer version (a new major version waits for you), checked against the pack contract and pinned again, then reinstalls your tools with a backup when a pack that is on changed.' },
  'update-check': { kind: 'update-check', everyHours: 24, title: 'Check for Cairn updates',
    detail: 'Fetches the upstream of your Cairn clone and tells you when a newer version is there. Changes nothing.' },
  'update-apply': { kind: 'update-apply', everyHours: 24, title: 'Install Cairn updates',
    detail: 'Fast-forwards your Cairn clone, reinstalls your tools with a backup, then restarts the hub on the new version.' },
  'brain-digest-weekly': { kind: 'brain-digest-weekly', everyHours: 168, title: 'Weekly brain digest',
    detail: 'Writes one note per week into your own brain\'s Journal: notes created and updated last week by type (from their dates), and the titles of the new decisions and gotchas. Once per week; never into another brain.' },
  'backup-watch': { kind: 'backup-watch', everyHours: 24, title: 'Watch the brain backup',
    detail: 'Reads the backup remote of your private brain backup and flags it when the last backup is older than the days you set, or when the remote cannot be read. Skipped while backup is not set up. Changes nothing.',
    settings: { maxAgeDays: { default: 7, min: 1, max: 90, label: 'Flag a backup older than (days)' } } },
});
export const MAINTENANCE_IDS = Object.keys(MAINTENANCE_JOBS);

// Under the desktop app, Cairn is updated with the app (signed app updates): the git update jobs stand aside.
const APP_UPDATED = new Set(['update-check', 'update-apply']);
export const maintenanceManaged = (id, env = process.env) => APP_UPDATED.has(id) && appManaged(env);

export const maintenanceConfigPath = (home) => join(resolve(home), 'hub', 'maintenance.json');
export const maintenanceStatePath = (home) => join(resolve(home), 'hub', 'maintenance-state.json');

// A job's own settings (`settings` in MAINTENANCE_JOBS): whole numbers within [min, max], defaults otherwise.
const settingDefaults = (id) => Object.fromEntries(Object.entries(MAINTENANCE_JOBS[id].settings ?? {}).map(([key, spec]) => [key, spec.default]));
const validSetting = (spec, value) => Number.isInteger(value) && value >= spec.min && value <= spec.max;
const defaults = () => Object.fromEntries(MAINTENANCE_IDS.map((id) => [id, {
  enabled: false, everyHours: MAINTENANCE_JOBS[id].everyHours, ...(MAINTENANCE_JOBS[id].settings ? { settings: settingDefaults(id) } : {}),
}]));

function readJsonFile(path) {
  if (!existsSync(path)) return null;
  try { return parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')); } catch { return undefined; }
}

function writeJsonFile(home, path, value) {
  const target = safeHomePath(home, path);
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}`;
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
    retrySync(() => renameSync(temporary, target));
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** The stored config merged over the defaults (everything off); unknown ids and bad values are dropped with a note. */
export function readMaintenanceConfig(home) {
  const stored = readJsonFile(maintenanceConfigPath(home));
  const jobs = defaults();
  const notes = [];
  if (stored === undefined) notes.push(`${maintenanceConfigPath(home)} is not valid JSON; every background job is off until it is saved again`);
  else if (stored?.jobs && typeof stored.jobs === 'object') {
    for (const [id, value] of Object.entries(stored.jobs)) {
      if (!jobs[id] || !value || typeof value !== 'object') continue;
      if (typeof value.enabled === 'boolean') jobs[id].enabled = value.enabled;
      if (INTERVALS.includes(value.everyHours)) jobs[id].everyHours = value.everyHours;
      for (const [key, spec] of Object.entries(MAINTENANCE_JOBS[id].settings ?? {})) {
        const stored = value.settings?.[key];
        if (stored === undefined) continue;
        if (validSetting(spec, stored)) jobs[id].settings[key] = stored;
        else notes.push(`${id}: setting ${key} must be a whole number from ${spec.min} to ${spec.max}; the default ${spec.default} is used`);
      }
    }
  }
  return { jobs, notes };
}

export function writeMaintenanceJob(home, id, patch) {
  if (!ownValue(MAINTENANCE_JOBS, id)) throw new HubError(400, 'invalid_arguments', `Unknown maintenance job: ${id}. Known: ${MAINTENANCE_IDS.join(', ')}`);
  const { jobs } = readMaintenanceConfig(home);
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') throw new HubError(400, 'invalid_arguments', 'enabled must be true or false');
    jobs[id].enabled = patch.enabled;
  }
  if (patch.everyHours !== undefined) {
    if (!INTERVALS.includes(patch.everyHours)) throw new HubError(400, 'invalid_arguments', `everyHours must be one of ${INTERVALS.join(', ')}`);
    jobs[id].everyHours = patch.everyHours;
  }
  if (patch.settings !== undefined) {
    const specs = MAINTENANCE_JOBS[id].settings ?? {};
    if (!patch.settings || typeof patch.settings !== 'object' || Array.isArray(patch.settings)) throw new HubError(400, 'invalid_arguments', 'settings must be an object');
    for (const [key, value] of Object.entries(patch.settings)) {
      const spec = ownValue(specs, key);
      if (!spec) throw new HubError(400, 'invalid_arguments', `${id} has no setting ${key}${Object.keys(specs).length ? ` (known: ${Object.keys(specs).join(', ')})` : ''}`);
      if (!validSetting(spec, value)) throw new HubError(400, 'invalid_arguments', `${key} must be a whole number from ${spec.min} to ${spec.max}`);
      jobs[id].settings[key] = value;
    }
  }
  // An unreadable maintenance.json is kept as maintenance.json.broken-<date> before this save replaces it.
  const configFile = safeHomePath(home, maintenanceConfigPath(home));
  if (readJsonFile(configFile) === undefined) keepBrokenCopy(configFile);
  writeJsonFile(home, maintenanceConfigPath(home), { schema: MAINTENANCE_SCHEMA, jobs });
  return jobs[id];
}

export function readMaintenanceState(home) {
  const stored = readJsonFile(maintenanceStatePath(home));
  return stored && typeof stored === 'object' && stored.jobs && typeof stored.jobs === 'object' ? stored : { jobs: {} };
}

function summarize(id, result) {
  if (!result || typeof result !== 'object') return null;
  if (id === 'brains-pull') return `${result.updated ?? 0} updated, ${result.unchanged ?? 0} up to date, ${result.skipped?.length ?? 0} skipped`;
  if (id === 'brains-index') return `${plural(result.brains ?? 0, 'brain')}, ${plural(result.changed ?? 0, 'note')} changed`;
  if (id === 'usage-collect') return `${plural(result.added ?? 0, 'new usage row')}`;
  if (id === 'architecture-check') return `doctor: ${result.doctor ?? 'unknown'}; checks: ${plural(result.warnings ?? 0, 'warning')}`;
  if (id === 'packs-update') return result.failed ? `${plural(result.available ?? 0, 'update')} available, ${plural(result.failed, 'pack repository', 'pack repositories')} not read` : result.available ? `${plural(result.available, 'update')} available` : 'every pack up to date';
  if (id === 'packs-apply') return result.updated?.length ? `${plural(result.updated.length, 'pack')} updated${result.held?.length ? `, ${plural(result.held.length, 'update')} ${result.held.length === 1 ? 'needs' : 'need'} your review` : ''}${result.failed?.length ? `, ${result.failed.length} failed` : ''}` : result.held?.length ? `${plural(result.held.length, 'update')} ${result.held.length === 1 ? 'needs' : 'need'} your review` : 'nothing to install';
  if (id === 'update-check') return result.update ? `update available: ${result.available ?? `${plural(result.behind, 'new commit')}`}` : 'up to date';
  if (id === 'update-apply') return result.applied ? `updated to ${result.available ?? 'the newest commit'}` : (result.reason ?? 'nothing to install');
  if (id === 'brain-digest-weekly') return result.written ? `${result.week}: ${result.created} created, ${result.updated} updated` : result.reason === 'exists' ? `${result.week} already written` : `skipped: ${result.reason}`;
  if (id === 'backup-watch') return result.skipped ? `skipped: ${result.reason}` : result.attention ? `attention: ${result.attention}` : `last backup ${result.ageDays} day(s) ago`;
  return null;
}

/**
 * Starts due jobs through the hub's JobManager. `jobs` must call `scheduler.finished(job)` when a job ends
 * (createHub wires it). `onUpdateApplied` runs after update-apply brought a new version (the hub restarts).
 */
export class MaintenanceScheduler {
  constructor({ home, jobs, now = () => new Date(), tickMs = 60_000, startDelayMs = 120_000, onUpdateApplied = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
    Object.assign(this, { home, jobs, now, tickMs, startDelayMs, onUpdateApplied, setTimer, clearTimer });
    this.timer = null;
    this.running = new Map(); // job id (JobManager) -> maintenance id
  }

  start() {
    if (this.timer) return;
    this.schedule(this.startDelayMs);
  }

  schedule(ms) {
    this.timer = this.setTimer(() => { this.timer = null; this.tick(); this.schedule(this.tickMs); }, ms);
    this.timer?.unref?.();
  }

  stop() {
    if (this.timer) this.clearTimer(this.timer);
    this.timer = null;
  }

  /** The maintenance job that is most overdue, or null. */
  due() {
    const { jobs } = readMaintenanceConfig(this.home);
    const state = readMaintenanceState(this.home).jobs;
    const at = this.now().getTime();
    let best = null;
    for (const id of MAINTENANCE_IDS) {
      const job = jobs[id];
      if (!job.enabled || maintenanceManaged(id)) continue;
      const last = lastRunMs(state[id]?.lastRun, at) ?? 0;
      const late = at - (last + job.everyHours * HOUR);
      if (late >= 0 && (!best || late > best.late)) best = { id, late };
    }
    return best?.id ?? null;
  }

  tick() {
    if (this.jobs.list().some((job) => job.status === 'running')) return null;
    const id = this.due();
    if (!id) return null;
    try {
      return this.run(id, { trigger: 'schedule' });
    } catch {
      return null; // a refusal (another job started meanwhile) waits for the next tick
    }
  }

  run(id, { trigger = 'manual' } = {}) {
    const spec = MAINTENANCE_JOBS[id];
    if (!spec) throw new HubError(400, 'invalid_arguments', `Unknown maintenance job: ${id}`);
    const settings = readMaintenanceConfig(this.home).jobs[id].settings;
    const job = this.jobs.start(spec.kind, { maintenance: id, ...(settings ? { settings } : {}) });
    this.running.set(job.id, id);
    this.record(id, { lastRun: this.now().toISOString(), lastStatus: 'running', trigger, jobId: job.id });
    return job;
  }

  finished(job) {
    const id = this.running.get(job.id);
    if (!id) return;
    this.running.delete(job.id);
    // `attention`: the job ran but found something the user should act on (backup-watch); shown with the
    // job and as a Home alert, like a failure, until a later run finds nothing.
    const attention = job.status === 'done' && typeof job.result?.attention === 'string' ? job.result.attention : null;
    this.record(id, { lastStatus: job.status, finishedAt: job.finishedAt, summary: job.status === 'done' ? summarize(id, job.result) : null, error: job.error ?? null, attention,
      ...(id === 'update-check' && job.status === 'done' ? { update: job.result ? { update: Boolean(job.result.update), available: job.result.available ?? null, behind: job.result.behind ?? 0 } : null } : {}) });
    if (id === 'update-apply' && job.status === 'done' && job.result?.applied) this.onUpdateApplied(job.result);
  }

  record(id, patch) {
    const state = readMaintenanceState(this.home);
    state.jobs[id] = { ...(state.jobs[id] ?? {}), ...patch };
    try { writeJsonFile(this.home, maintenanceStatePath(this.home), { schema: MAINTENANCE_SCHEMA, jobs: state.jobs }); } catch { /* state is best effort */ }
  }

  view() {
    const { jobs, notes } = readMaintenanceConfig(this.home);
    const state = readMaintenanceState(this.home).jobs;
    return {
      notes,
      jobs: MAINTENANCE_IDS.map((id) => {
        const last = { ...(state[id] ?? {}) };
        // A job that was running when the hub stopped never reported back.
        if (last.lastStatus === 'running' && ![...this.running.values()].includes(id)) last.lastStatus = 'interrupted';
        const at = this.now().getTime();
        const lastMs = lastRunMs(last.lastRun, at);
        if (last.lastRun && lastMs === null) last.lastRun = null;
        const next = jobs[id].enabled ? new Date(lastMs === null ? at + this.startDelayMs : lastMs + jobs[id].everyHours * HOUR).toISOString() : null;
        if (maintenanceManaged(id)) {
          return { id, title: MAINTENANCE_JOBS[id].title, detail: 'The Cairn app does this: it tells you when a new version is out, with its release notes, and installs it only when you choose.', managedBy: 'app',
            enabled: false, everyHours: jobs[id].everyHours, lastRun: null, lastStatus: null, summary: null, error: null, nextRun: null };
        }
        return { id, title: MAINTENANCE_JOBS[id].title, detail: MAINTENANCE_JOBS[id].detail, enabled: jobs[id].enabled, everyHours: jobs[id].everyHours,
          lastRun: last.lastRun ?? null, lastStatus: last.lastStatus ?? null, summary: last.summary ?? null, error: last.error ?? null, attention: last.attention ?? null, nextRun: next,
          ...(MAINTENANCE_JOBS[id].settings ? { settings: jobs[id].settings, settingsSpec: MAINTENANCE_JOBS[id].settings } : {}),
          ...(last.update !== undefined ? { update: last.update } : {}) };
      }),
      intervals: INTERVALS,
    };
  }
}
