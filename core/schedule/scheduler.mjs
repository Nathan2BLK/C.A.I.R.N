// Runs the scheduled tasks (tasks.mjs) while the hub is up: one at a time, never while a hub job runs, after a
// quiet delay at start. A time that passed while the computer was off is caught up at most once, and only
// within a day; ten missed times never make ten runs.
import { nextRun, nextRuns, parseCron } from '../../hub/ui/lib/cron.mjs';
import { HubError } from '../hub/util.mjs';
import { logEvent } from '../log/events.mjs';
import { runAiTask, runScriptTask } from './run.mjs';
import { dueSince, LIMITS, readScheduleState, readSchedules, updateScheduleState, updateSchedules } from './tasks.mjs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A task started later than this was missed (the hub was off), unless it was waiting for its turn. */
const ON_TIME_MS = 5 * MINUTE;
/** Workspace sessions kept per task; older ones are deleted with their history. */
const SESSIONS_KEPT = 10;

const localDay = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const FAILED = new Set(['failed', 'timeout']);

export class TaskScheduler {
  /** `manager()` gives the WorkspaceManager, made only when an AI task needs it. `busy()` is true while a hub job runs. */
  constructor({ home, manager, busy = () => false, now = () => new Date(), tickMs = 30_000, startDelayMs = 120_000, setTimer = setTimeout, clearTimer = clearTimeout, runAi = runAiTask, runScript = runScriptTask }) {
    Object.assign(this, { home, manager, busy, now, tickMs, startDelayMs, setTimer, clearTimer, runAi, runScript });
    this.timer = null;
    this.current = null; // { id, runId, at, sessionId, controller, done }
    this.waiting = new Set(); // due on time, held back by another run
    this.closing = false;
  }

  start() {
    if (!this.timer) this.schedule(this.startDelayMs);
  }

  schedule(ms) {
    this.timer = this.setTimer(() => { this.timer = null; try { this.tick(); } catch { /* the next tick tries again */ } this.schedule(this.tickMs); }, ms);
    this.timer?.unref?.();
  }

  /** The hub stops: no more ticks, and the running task stops with it. */
  stop() {
    this.closing = true;
    if (this.timer) this.clearTimer(this.timer);
    this.timer = null;
    this.current?.controller.abort();
    return this.current?.done ?? Promise.resolve();
  }

  /** What each due task is owed: `{ task, last, onTime }`, `last` being its latest time that passed, or null when over a day ago. */
  dueTasks(at = this.now()) {
    const { paused, tasks } = readSchedules(this.home);
    if (paused) return [];
    const state = readScheduleState(this.home);
    const out = [];
    for (const task of tasks) {
      if (!task.enabled) continue;
      const entry = state.tasks[task.id];
      const first = dueSince(task, entry, at);
      if (!first || first > at) { this.waiting.delete(task.id); continue; }
      const parsed = parseCron(task.cron);
      let last = null;
      let time = nextRun(parsed, new Date(Math.max(first.getTime() - 1, at.getTime() - DAY)));
      while (time && time <= at) { last = time; time = nextRun(parsed, time); }
      const onTime = this.waiting.has(task.id) || (last !== null && at - last <= ON_TIME_MS);
      if (onTime) this.waiting.add(task.id);
      out.push({ task, last, first, onTime });
    }
    return out.sort((a, b) => a.first - b.first);
  }

  /** Start the task that waited longest, if any may start now. Returns its run, or null. */
  tick() {
    if (this.closing) return null;
    const at = this.now();
    const due = this.dueTasks(at);
    if (this.current || this.busy()) return null;
    for (const { task, last, onTime } of due) {
      this.waiting.delete(task.id);
      const caughtUp = !onTime && task.catchUp && last !== null;
      const trigger = onTime ? 'schedule' : 'catch-up';
      const claimed = this.claim(task, at, { trigger, missed: !onTime && !caughtUp });
      if (claimed) { this.launch(task, claimed, at); return claimed; }
    }
    return null;
  }

  /**
   * Take a due time under the state file's lock, so a second hub on the same home does not run it too.
   * Returns the run that starts, or null when it is recorded as missed or over the daily limit, or was taken.
   */
  claim(task, at, { trigger, missed }) {
    const { aiRunsPerDay } = readSchedules(this.home);
    return updateScheduleState(this.home, (state) => {
      const entry = (state.tasks[task.id] ??= {});
      const due = dueSince(task, entry, at);
      if (!due || due > at) return null;
      entry.cursor = at.toISOString();
      if (missed) {
        this.push(entry, { id: this.runId(at), at: at.toISOString(), endedAt: at.toISOString(), trigger, status: 'missed', error: 'Cairn was not running at that time.' });
        return null;
      }
      if (task.kind === 'ai') {
        const today = localDay(at);
        if (state.aiDay.day !== today) state.aiDay = { day: today, count: 0 };
        if (state.aiDay.count >= aiRunsPerDay) {
          this.push(entry, { id: this.runId(at), at: at.toISOString(), endedAt: at.toISOString(), trigger, status: 'skipped', error: `Your limit of ${aiRunsPerDay} scheduled AI runs a day was reached.` });
          return null;
        }
        state.aiDay.count += 1;
      }
      const run = { id: this.runId(at), at: at.toISOString(), trigger, status: 'running' };
      this.push(entry, run);
      return run;
    });
  }

  runId(at) {
    this.serial = (this.serial ?? 0) + 1;
    return `run-${at.getTime().toString(36)}-${process.pid.toString(36)}-${this.serial}`;
  }

  push(entry, run) {
    entry.runs = [run, ...(Array.isArray(entry.runs) ? entry.runs : [])].slice(0, LIMITS.runsKept);
  }

  /** Run a task now because the person asked: also when it is off or everything is paused, and not counted in the day's limit. */
  runNow(id) {
    const task = readSchedules(this.home).tasks.find((one) => one.id === id);
    if (!task) throw new HubError(404, 'unknown_task', 'This task is no longer there.');
    if (this.current) throw new HubError(409, 'task_running', 'A scheduled task is running. Wait for it to end, or stop it.');
    const at = this.now();
    const run = { id: this.runId(at), at: at.toISOString(), trigger: 'manual', status: 'running' };
    updateScheduleState(this.home, (state) => { this.push(state.tasks[id] ??= {}, run); });
    this.launch(task, run, at);
    return run;
  }

  launch(task, run, at) {
    const controller = new AbortController();
    const current = { id: task.id, runId: run.id, at: run.at, sessionId: null, controller, done: null };
    this.current = current;
    const work = task.kind === 'ai'
      ? () => this.runAi(task, { manager: this.manager(), signal: controller.signal, onSession: (sessionId) => { current.sessionId = sessionId; } })
      : () => this.runScript(task, { signal: controller.signal });
    current.done = Promise.resolve().then(work)
      .catch((error) => ({ status: 'failed', error: error.message, summary: null, refused: 0, costUsd: null, sessionId: current.sessionId }))
      .then((result) => { this.finished(task, run, at, result); })
      .catch(() => { /* the state file could not be written: the run shows as interrupted */ })
      .finally(() => { this.current = null; });
    return current.done;
  }

  finished(task, run, at, { changed = false, ...result }) {
    const ended = this.now();
    const status = this.closing && result.status === 'stopped' ? 'interrupted' : result.status;
    const error = status === 'interrupted' ? 'Cairn stopped while it ran.' : result.error;
    let off = null;
    let old = [];
    updateScheduleState(this.home, (state) => {
      const entry = (state.tasks[task.id] ??= {});
      const done = { ...run, ...result, error, status, endedAt: ended.toISOString(), ms: Math.max(0, ended - at) };
      entry.runs = (entry.runs ?? []).map((one) => (one.id === run.id ? done : one));
      if (status === 'done') { entry.failures = 0; entry.pausedWhy = null; }
      if (FAILED.has(status)) entry.failures = (entry.failures ?? 0) + 1;
      if (changed) off = 'script-changed';
      else if (FAILED.has(status) && entry.failures >= LIMITS.failuresBeforeOff) off = 'failures';
      if (off) entry.pausedWhy = off;
      const kept = entry.runs.filter((one) => one.sessionId);
      old = kept.slice(SESSIONS_KEPT);
      for (const one of old) this.forget(one);
    });
    if (off) updateSchedules(this.home, (schedules) => { const stored = schedules.tasks.find((one) => one.id === task.id); if (stored) stored.enabled = false; });
    logEvent('schedule.run', { kind: task.kind, status, ms: Math.max(0, ended - at) }, { home: this.home, level: FAILED.has(status) ? 'error' : 'info' });
  }

  /** Delete an old run's session, unless the person went on with it. */
  forget(run) {
    try {
      const manager = this.manager();
      if (manager.get(run.sessionId).state.turn <= 1) { manager.forget(run.sessionId); run.sessionId = null; }
    } catch { run.sessionId = null; }
  }

  stopRun(id) {
    if (this.current?.id !== id) throw new HubError(409, 'not_running', 'This task is not running.');
    this.current.controller.abort();
  }

  /** What the Scheduled screen shows (GET /api/schedules). */
  view() {
    const at = this.now();
    const { paused, aiRunsPerDay, tasks, notes } = readSchedules(this.home);
    const state = readScheduleState(this.home);
    return {
      paused, aiRunsPerDay, aiRunsToday: state.aiDay.day === localDay(at) ? state.aiDay.count : 0, notes, limits: LIMITS,
      running: this.current ? { id: this.current.id, at: this.current.at, sessionId: this.current.sessionId } : null,
      tasks: tasks.map((task) => {
        const entry = state.tasks[task.id] ?? {};
        const runs = (Array.isArray(entry.runs) ? entry.runs : []).map((run) => {
          const { changed, ...rest } = run;
          if (rest.status === 'running' && this.current?.runId !== rest.id) return { ...rest, status: 'interrupted', error: 'Cairn stopped while it ran.' };
          return rest.status === 'running' ? { ...rest, sessionId: this.current.sessionId } : rest;
        });
        const due = task.enabled && !paused ? dueSince(task, entry, at) : null;
        return { ...task, pausedWhy: task.enabled ? null : entry.pausedWhy ?? null, failures: entry.failures ?? 0, runs,
          next: task.enabled && !paused ? (due && due <= at ? [at.toISOString()] : nextRuns(task.cron, 3, at).map((time) => time.toISOString())) : [] };
      }),
    };
  }
}

/** How many tasks need the person (last run failed, or Cairn turned them off), for Home and the notifications. */
export function tasksNeedingAttention(home) {
  const { tasks } = readSchedules(home);
  const state = readScheduleState(home);
  return tasks.filter((task) => {
    const entry = state.tasks[task.id];
    const last = (Array.isArray(entry?.runs) ? entry.runs : []).find((run) => !['running', 'missed', 'skipped'].includes(run.status));
    return task.enabled ? FAILED.has(last?.status) : Boolean(entry?.pausedWhy);
  }).length;
}

