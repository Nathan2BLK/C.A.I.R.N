// Sample data for Scheduled (?mock): tasks can be made, run, switched and deleted for the time of the visit.
// Nothing runs: a "run" ends by itself after a few seconds with a made-up line. Used by api.mjs in sample mode only.
import { describeCron, nextRuns, parseCron } from './cron.mjs';

const RUN_MS = 6000;
const COMMAND = { 'claude-code': 'claude -p --input-format stream-json --output-format stream-json', copilot: 'copilot --acp --stdio', kiro: 'kiro-cli acp', codex: 'codex-acp' };

let data = null; // the answer of GET /api/schedules, once loaded
let running = null; // { id, runId, at }
let made = 0;

const find = (id) => data.tasks.find((task) => task.id === id);

function endRun(now, result) {
  const run = find(running.id)?.runs.find((one) => one.id === running.runId);
  if (run) Object.assign(run, { ...result, endedAt: new Date(now).toISOString(), ms: now - running.at });
  running = null;
}

/** The current view, in the shape of GET /api/schedules. */
export function mockSchedulesView(loaded, now = Date.now()) {
  data ??= loaded;
  if (running && now - running.at >= RUN_MS) endRun(now, { status: 'done', summary: 'Sample run: nothing was started on this computer.' });
  const tasks = data.tasks.map((task) => ({ ...task, next: task.enabled && !data.paused ? nextRuns(task.cron, 3, new Date(now)).map((at) => at.toISOString()) : [] }));
  return structuredClone({ ...data, running: running ? { id: running.id, at: new Date(running.at).toISOString(), sessionId: null } : null, tasks });
}

function planOf(task) {
  const { ai, script } = task;
  const base = { schedule: describeCron(task.cron), next: nextRuns(task.cron, 3).map((at) => at.toISOString()) };
  if (!ai) {
    return { ...base, command: [script.path, ...script.args].join(' '), folder: script.folder, can: ['Runs this script as you, with everything your account may do. Cairn does not limit what is inside it.'],
      limits: [`Stops after ${script.maxMinutes} min.`, 'Waits for you when the content of the script changes.', 'Turns itself off after 3 failures in a row.'], warnings: [] };
  }
  const edits = ai.level === 'edits';
  return { ...base, command: COMMAND[ai.tool], folder: ai.folder,
    can: [edits ? 'Reads, and edits files in this folder.' : 'Reads only.', ai.web ? 'Searches and opens web pages.' : null].filter(Boolean),
    limits: [`Refuses ${edits ? 'commands' : 'edits, commands'} and anything else the tool asks you about.`, `Stops after ${ai.maxMinutes} min${ai.maxBudgetUsd ? ` or $${ai.maxBudgetUsd}` : ''}.`,
      edits && ai.skipDirty ? 'Skips a run while the folder has changes that are not committed.' : null, 'Turns itself off after 3 failures in a row.'].filter(Boolean),
    warnings: ['What you already allowed in the tool’s own settings runs without asking Cairn.', ai.maxBudgetUsd ? null : 'This tool has no spending cap Cairn can set: the time limit is the only one.',
      ai.web && ai.folder ? 'It reads this folder and opens web pages: a page could try to make it send out what it read. Keep private files out of the folder.' : null].filter(Boolean) };
}

/** POST /api/actions/schedule-* on sample data: the `data` of the answer, or an Error with the reason. */
export function mockScheduleAction(name, body, loaded, now = Date.now()) {
  mockSchedulesView(loaded, now);
  const answer = (more) => ({ action: name, preview: Boolean(body.preview), ...more });
  const writes = ['~/.cairn/hub/schedules.json'];
  if (name === 'schedule-save') {
    const cron = parseCron(body.task.cron);
    if (!cron.ok) throw new Error(cron.error);
    if (body.preview) return answer({ writes, plan: planOf(body.task), task: body.task });
    const old = body.id ? find(body.id) : null;
    const id = old?.id ?? `task-sample-${made += 1}`;
    const task = { pausedWhy: null, failures: 0, runs: [], ...old, ...body.task, id, cron: cron.cron };
    data.tasks = old ? data.tasks.map((one) => (one.id === id ? task : one)) : [...data.tasks, task];
    return answer({ result: { id, enabled: task.enabled } });
  }
  if (name === 'schedule-limits') {
    if (body.preview) return answer({ writes });
    for (const key of ['paused', 'aiRunsPerDay']) if (body[key] !== undefined) data[key] = body[key];
    return answer({ result: { paused: data.paused, aiRunsPerDay: data.aiRunsPerDay } });
  }
  const task = find(body.id);
  if (!task) throw new Error('This task is no longer there.');
  if (name === 'schedule-set') {
    if (body.preview) return answer({ writes, scriptChanged: task.pausedWhy === 'script-changed' });
    Object.assign(task, { enabled: body.enabled, pausedWhy: null, failures: 0 });
    return answer({ result: { id: task.id, enabled: task.enabled } });
  }
  if (body.preview) return answer({ writes });
  if (name === 'schedule-delete') data.tasks = data.tasks.filter((one) => one !== task);
  if (name === 'schedule-stop' && running) endRun(now, { status: 'stopped' });
  if (name === 'schedule-run') {
    if (running) throw new Error('Another task is running. One runs at a time.');
    running = { id: task.id, runId: `run-sample-${now}`, at: now };
    task.runs = [{ id: running.runId, at: new Date(now).toISOString(), endedAt: null, trigger: 'manual', status: 'running', summary: null, error: null, refused: 0, costUsd: null, sessionId: null, ms: null }, ...task.runs];
  }
  return answer({ result: { id: task.id } });
}
