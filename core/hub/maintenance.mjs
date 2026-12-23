// Background maintenance: small jobs the hub runs on its own while it is up, each one opt-in.
// Config (what is on, how often) is ~/.cairn/hub/maintenance.json; what happened last is
// ~/.cairn/hub/maintenance-state.json, so a restart does not run everything again.
// Light by design: one job at a time, never while another hub job runs, a quiet delay after start,
// each job in a worker thread, at most once per interval (one hour minimum). A job follows its interval, or a
// cron schedule when it has one (`cron`; `everyHours` stays for a Cairn that does not know schedules).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { safeHomePath } from '../security/home-path.mjs';
import { HubError, keepBrokenCopy } from './util.mjs';
import { appManaged } from '../install/update.mjs';
import { plural } from '../plural.mjs';
import { retrySync } from '../fs/atomic.mjs';
import { ownValue } from '../security/safe-keys.mjs';
import { parseJson } from '../fs/json.mjs';
import { describeCron, minGapMinutes, nextRun, parseCron } from '../../hub/ui/lib/cron.mjs';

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
  'brains-share': { kind: 'brains-share', everyHours: 1, title: 'Share team brains',
    detail: 'For brains set to Shared and chosen on this computer only: saves your notes in a commit under your name, brings in the notes of the others, merges them note by note and pushes. Privacy-red notes stay here, every check of a push you start yourself applies, and nothing is ever force-pushed.' },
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
  'backup-run': { kind: 'backup-run', everyHours: 168, title: 'Back up the brain',
    detail: 'Pushes a copy of your brain to its private backup repository, with every check of a backup you start yourself: a note that looks like it holds a secret stops it. Skipped while backup is not set up.' },
  // Off, no session is read for this: the job is asked on every pass (core/learn/learn.mjs).
  'learn-sessions': { kind: 'learn-sessions', everyHours: 6, title: 'Learn from sessions',
    detail: 'Reads the messages you typed to your AI tools on this computer, finds what sounds lasting (a preference, a correction, a decision, a trap) with fixed rules, and lists it in Control › Learning. Nothing is written in a brain until you say yes, and nothing leaves this computer.' },
  audit: { kind: 'audit', everyHours: 168, title: 'Run the audit',
    detail: 'Collects usage, then measures how your agents, skills and instructions are used and what they cost, so Improve has fresh findings. Changes none of your files.',
    settings: { days: { default: 30, min: 1, max: 365, label: 'Look back over (days)' } }, args: (settings) => ({ days: settings.days }) },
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

/** Why a maintenance job cannot follow `cron`, or null. */
function cronProblem(cron) {
  const parsed = parseCron(cron);
  if (!parsed.ok) return parsed.error;
  const gap = minGapMinutes(cron);
  return gap < 60 ? `Cairn's own jobs run at most once an hour; this schedule has two runs ${gap} min apart.` : null;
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
      if (value.cron !== undefined && value.cron !== null) {
        const problem = cronProblem(value.cron);
        if (problem) notes.push(`${id}: its schedule is not used (${problem}); it runs every ${jobs[id].everyHours} h`);
        else Object.assign(jobs[id], { cron: parseCron(value.cron).cron, cronSince: typeof value.cronSince === 'string' ? value.cronSince : null });
      }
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

export function writeMaintenanceJob(home, id, patch, now = new Date()) {
  if (!ownValue(MAINTENANCE_JOBS, id)) throw new HubError(400, 'invalid_arguments', `Unknown maintenance job: ${id}. Known: ${MAINTENANCE_IDS.join(', ')}`);
  const { jobs } = readMaintenanceConfig(home);
  const wasOn = jobs[id].enabled;
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') throw new HubError(400, 'invalid_arguments', 'enabled must be true or false');
    jobs[id].enabled = patch.enabled;
  }
  if (patch.everyHours !== undefined) {
    if (!INTERVALS.includes(patch.everyHours)) throw new HubError(400, 'invalid_arguments', `everyHours must be one of ${INTERVALS.join(', ')}`);
    jobs[id].everyHours = patch.everyHours;
    // An interval chosen on its own replaces a schedule.
    if (patch.cron === undefined) { delete jobs[id].cron; delete jobs[id].cronSince; }
  }
  if (patch.cron === null) { delete jobs[id].cron; delete jobs[id].cronSince; } else if (patch.cron !== undefined) {
    const problem = cronProblem(patch.cron);
    if (problem) throw new HubError(400, 'invalid_arguments', problem);
    Object.assign(jobs[id], { cron: parseCron(patch.cron).cron, cronSince: now.toISOString() });
  } else if (jobs[id].cron && jobs[id].enabled && !wasOn) jobs[id].cronSince = now.toISOString();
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
  if (id === 'brains-share') return result.brains?.length ? `${plural(result.shared ?? 0, 'brain')} shared, ${result.unchanged ?? 0} up to date, ${result.skipped?.length ?? 0} skipped` : 'no brain is shared from this computer';
  if (id === 'learn-sessions') return result.on === false ? 'off: no session was read' : `${plural(result.messages ?? 0, 'message')} read, ${plural(result.found ?? 0, 'new proposal')}, ${result.waiting ?? 0} waiting for you`;
  if (id === 'brains-index') return `${plural(result.brains ?? 0, 'brain')}, ${plural(result.changed ?? 0, 'note')} changed`;
  if (id === 'usage-collect') return `${plural(result.added ?? 0, 'new usage row')}`;
  if (id === 'architecture-check') return `doctor: ${result.doctor ?? 'unknown'}; checks: ${plural(result.warnings ?? 0, 'warning')}`;
  if (id === 'packs-update') return result.failed ? `${plural(result.available ?? 0, 'update')} available, ${plural(result.failed, 'pack repository', 'pack repositories')} not read` : result.available ? `${plural(result.available, 'update')} available` : 'every pack up to date';
  if (id === 'packs-apply') return result.updated?.length ? `${plural(result.updated.length, 'pack')} updated${result.held?.length ? `, ${plural(result.held.length, 'update')} ${result.held.length === 1 ? 'needs' : 'need'} your review` : ''}${result.failed?.length ? `, ${result.failed.length} failed` : ''}` : result.held?.length ? `${plural(result.held.length, 'update')} ${result.held.length === 1 ? 'needs' : 'need'} your review` : 'nothing to install';
  if (id === 'update-check') return result.update ? `update available: ${result.available ?? `${plural(result.behind, 'new commit')}`}` : 'up to date';
  if (id === 'update-apply') return result.applied ? `updated to ${result.available ?? 'the newest commit'}` : (result.reason ?? 'nothing to install');
  if (id === 'brain-digest-weekly') return result.written ? `${result.week}: ${result.created} created, ${result.updated} updated` : result.reason === 'exists' ? `${result.week} already written` : `skipped: ${result.reason}`;
  if (id === 'backup-run') return result.skipped ? `skipped: ${result.reason}` : `backed up${result.keptLocal ? `, ${plural(result.keptLocal, 'private note')} kept on this computer` : ''}`;
  if (id === 'audit') return `${plural(result.counts?.warn ?? 0, 'warning')} over ${plural(result.days ?? 0, 'day')}`;
  if (id === 'backup-watch') return result.skipped ? `skipped: ${result.reason}` : result.attention ? `attention: ${result.attention}` : `last backup ${result.ageDays} day(s) ago`;
  return null;
}

/** When a job is due next, in ms: its schedule's first time since it last ran (or was scheduled), or its interval. */
function nextMs(job, last, at) {
  if (!job.cron) return last === null ? 0 : last + job.everyHours * HOUR;
  const since = Math.max(last ?? 0, lastRunMs(job.cronSince, at) ?? 0);
  return since ? nextRun(job.cron, new Date(since))?.getTime() ?? Infinity : 0;
}

/**
 * Starts due jobs through the hub's JobManager. `jobs` must call `scheduler.finished(job)` when a job ends
 * (createHub wires it). `onUpdateApplied` runs after update-apply brought a new version (the hub restarts).
 */
export class MaintenanceScheduler {
  constructor({ home, jobs, busy = () => false, now = () => new Date(), tickMs = 60_000, startDelayMs = 120_000, onUpdateApplied = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
    Object.assign(this, { home, jobs, busy, now, tickMs, startDelayMs, onUpdateApplied, setTimer, clearTimer });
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
      const late = at - nextMs(job, lastRunMs(state[id]?.lastRun, at), at);
      if (late >= 0 && (!best || late > best.late)) best = { id, late };
    }
    return best?.id ?? null;
  }

  tick() {
    // `busy`: a scheduled task is running (core/schedule/scheduler.mjs); it may be editing files.
    if (this.busy() || this.jobs.list().some((job) => job.status === 'running')) return null;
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
    const job = this.jobs.start(spec.kind, { maintenance: id, ...(settings ? { settings } : {}), ...(spec.args ? spec.args(settings) : {}) });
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
        const due = nextMs(jobs[id], lastMs, at);
        const next = jobs[id].enabled && Number.isFinite(due) ? new Date(due || at + this.startDelayMs).toISOString() : null;
        if (maintenanceManaged(id)) {
          return { id, title: MAINTENANCE_JOBS[id].title, detail: 'The Cairn app does this: it tells you when a new version is out, with its release notes, and installs it only when you choose.', managedBy: 'app',
            enabled: false, everyHours: jobs[id].everyHours, lastRun: null, lastStatus: null, summary: null, error: null, nextRun: null };
        }
        return { id, title: MAINTENANCE_JOBS[id].title, detail: MAINTENANCE_JOBS[id].detail, enabled: jobs[id].enabled, everyHours: jobs[id].everyHours, cron: jobs[id].cron ?? null, words: jobs[id].cron ? describeCron(jobs[id].cron) : null,
          lastRun: last.lastRun ?? null, lastStatus: last.lastStatus ?? null, summary: last.summary ?? null, error: last.error ?? null, attention: last.attention ?? null, nextRun: next,
          ...(MAINTENANCE_JOBS[id].settings ? { settings: jobs[id].settings, settingsSpec: MAINTENANCE_JOBS[id].settings } : {}),
          ...(last.update !== undefined ? { update: last.update } : {}) };
      }),
      intervals: INTERVALS,
    };
  }
}
