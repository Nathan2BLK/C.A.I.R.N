// POST /api/actions/schedule-*: the person's scheduled tasks (core/schedule). Only the hub's page makes, changes
// or runs one: neither the CLI nor the MCP server can, so an agent cannot give itself a schedule.
import { join } from 'node:path';
import { describeCron, nextRuns } from '../../hub/ui/lib/cron.mjs';
import { hashFile, isTaskId, LIMITS, normalizeTask, readSchedules, resolveScript, scriptFolder, updateSchedules, updateScheduleState } from '../schedule/tasks.mjs';
import { assertSafeKeys } from '../security/safe-keys.mjs';
import { displayCommand } from '../workspace/launch.mjs';
import { checkFolder, WorkspaceError } from '../workspace/manager.mjs';
import { toolById } from '../workspace/tools.mjs';
import { HubError } from './util.mjs';

const ALLOWED = Object.freeze({
  'schedule-save': ['id', 'task'],
  'schedule-set': ['id', 'enabled'],
  'schedule-delete': ['id'],
  'schedule-run': ['id'],
  'schedule-stop': ['id'],
  'schedule-limits': ['paused', 'aiRunsPerDay'],
});
export const SCHEDULE_ACTIONS = Object.freeze(Object.keys(ALLOWED));

const bad = (message) => { throw new HubError(400, 'invalid_arguments', message); };

/** What saving this task means, in plain words, for the preview. */
function describePlan({ task, plan, launch }, now) {
  const runs = { schedule: describeCron(task.cron), next: nextRuns(task.cron, 3, now).map((at) => at.toISOString()) };
  if (task.kind === 'script') {
    return {
      ...runs, command: displayCommand(launch.file, [...launch.prefix, ...task.script.args]), folder: scriptFolder(task.script),
      can: ['Runs this script as you, with everything your account may do. Cairn does not limit what is inside it.'],
      limits: [`Stops after ${task.script.maxMinutes} min.`, 'Waits for you when the content of the script changes.', `Turns itself off after ${LIMITS.failuresBeforeOff} failures in a row.`],
      warnings: [],
    };
  }
  const { ai } = task;
  const tool = toolById(ai.tool);
  const edits = ai.level === 'edits';
  return {
    ...runs, command: plan.command, folder: ai.folder, tool: tool.name,
    can: [
      edits ? 'Reads, and edits files in this folder.' : 'Reads only.',
      ai.web ? 'Searches and opens web pages.' : null,
    ].filter(Boolean),
    limits: [
      `Refuses ${edits ? 'commands' : 'edits, commands'} and anything else ${tool.name} asks you about.`,
      `Stops after ${ai.maxMinutes} min${ai.maxBudgetUsd ? ` or $${ai.maxBudgetUsd}` : ''}.`,
      edits && ai.skipDirty ? 'Skips a run while the folder has changes that are not committed.' : null,
      `Turns itself off after ${LIMITS.failuresBeforeOff} failures in a row.`,
    ].filter(Boolean),
    warnings: [
      `What you already allowed in ${tool.name}'s own settings runs without asking Cairn.`,
      ai.maxBudgetUsd ? null : `${tool.name} has no spending cap Cairn can set: the time limit is the only one.`,
      ai.web && ai.folder ? 'It reads this folder and opens web pages: a page could try to make it send out what it read. Keep private files out of the folder.' : null,
      edits && !ai.skipDirty ? 'It may edit files you are working on.' : null,
    ].filter(Boolean),
  };
}

/** The person looked at the task: its count of failures starts again. */
function clearFailures(home, id) {
  updateScheduleState(home, (state) => {
    if (state.tasks[id]) Object.assign(state.tasks[id], { failures: 0, pausedWhy: null });
  });
}

function setLimits(body, { home, now }) {
  const saved = updateSchedules(home, (stored) => {
    const resumes = stored.paused && body.paused === false;
    if (body.paused !== undefined) stored.paused = body.paused;
    if (body.aiRunsPerDay !== undefined) stored.aiRunsPerDay = body.aiRunsPerDay;
    // Times that passed during the pause were asked not to run: they are not caught up.
    if (resumes) for (const task of stored.tasks) task.armedAt = now.toISOString();
    return { paused: stored.paused, aiRunsPerDay: stored.aiRunsPerDay };
  });
  return saved;
}

export function runScheduleAction(name, body, hub, preview) {
  const { home, schedules, workspace } = hub;
  assertSafeKeys(body, name, { fail: bad });
  for (const key of Object.keys(body)) if (key !== 'preview' && !ALLOWED[name].includes(key)) bad(`unknown argument for ${name}: ${key}`);
  if (body.preview !== undefined && typeof body.preview !== 'boolean') bad('preview must be true or false');
  const file = join(home, 'hub', 'schedules.json');
  const stateFile = join(home, 'hub', 'schedules-state.json');
  const now = schedules.now();
  const answer = (data, status = 200) => ({ status, notes: [], data: { action: name, preview, ...data } });
  const { tasks } = readSchedules(home);
  const known = () => {
    const found = isTaskId(body.id) ? tasks.find((one) => one.id === body.id) : null;
    if (!found) throw new HubError(404, 'unknown_task', 'This task is no longer there.');
    return found;
  };

  if (name === 'schedule-limits') {
    const { min, max } = LIMITS.aiRunsPerDay;
    if (body.paused === undefined && body.aiRunsPerDay === undefined) bad('Send paused or aiRunsPerDay.');
    if (body.paused !== undefined && typeof body.paused !== 'boolean') bad('paused must be true or false');
    if (body.aiRunsPerDay !== undefined && (!Number.isInteger(body.aiRunsPerDay) || body.aiRunsPerDay < min || body.aiRunsPerDay > max)) bad(`aiRunsPerDay must be a whole number from ${min} to ${max}`);
    return preview ? answer({ writes: [file] }) : answer({ result: setLimits(body, { home, now }) });
  }

  if (name === 'schedule-save') {
    const previous = body.id === undefined || body.id === null ? null : known();
    if (!previous && tasks.length >= LIMITS.tasks) throw new HubError(409, 'too_many_tasks', `Cairn keeps at most ${LIMITS.tasks} scheduled tasks. Delete one first.`);
    let checked;
    try {
      const { manager } = workspace;
      checked = normalizeTask(body.task, { manager, previous, now, checkFolder: (folder) => checkFolder(folder, { home: manager.home, cairnHome: manager.cairnHome }) });
    } catch (error) {
      if (error instanceof WorkspaceError) throw new HubError(error.status, error.code, error.message);
      throw error;
    }
    if (preview) return answer({ writes: [file], plan: describePlan(checked, now), task: checked.task });
    updateSchedules(home, (stored) => {
      const at = stored.tasks.findIndex((one) => one.id === checked.task.id);
      if (at >= 0) stored.tasks[at] = checked.task;
      else stored.tasks.push(checked.task);
    });
    clearFailures(home, checked.task.id);
    return answer({ result: { id: checked.task.id, enabled: checked.task.enabled } });
  }

  const task = known();
  if (name === 'schedule-set') {
    if (typeof body.enabled !== 'boolean') bad('enabled must be true or false');
    // Turning a script on accepts it as it is now: the preview says so when it changed.
    const sha256 = task.kind === 'script' && body.enabled ? hashFile(resolveScript(task.script.path).path) : null;
    const scriptChanged = sha256 !== null && sha256 !== task.script.sha256;
    if (preview) return answer({ writes: [file], scriptChanged });
    updateSchedules(home, (stored) => {
      const one = stored.tasks.find((entry) => entry.id === task.id);
      if (!one) return;
      if (body.enabled && !one.enabled) one.armedAt = now.toISOString();
      one.enabled = body.enabled;
      if (sha256) one.script.sha256 = sha256;
    });
    if (body.enabled) clearFailures(home, task.id);
    return answer({ result: { id: task.id, enabled: body.enabled, scriptChanged } });
  }
  if (name === 'schedule-delete') {
    if (schedules.current?.id === task.id) throw new HubError(409, 'task_running', 'This task is running. Stop it first.');
    if (preview) return answer({ writes: [file, stateFile] });
    updateSchedules(home, (stored) => { stored.tasks = stored.tasks.filter((one) => one.id !== task.id); });
    updateScheduleState(home, (state) => { state.tasks = Object.fromEntries(Object.entries(state.tasks).filter(([id]) => id !== task.id)); });
    return answer({ result: { id: task.id, deleted: true } });
  }
  if (preview) return answer({ writes: [stateFile] });
  if (name === 'schedule-run') {
    const run = schedules.runNow(task.id);
    return answer({ result: { id: task.id, run: run.id, status: run.status } }, 202);
  }
  schedules.stopRun(task.id);
  return answer({ result: { id: task.id, stopping: true } });
}
