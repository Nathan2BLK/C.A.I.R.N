// Scheduled screen view models: the person's tasks (GET /api/schedules), Cairn's own jobs (GET /api/maintenance),
// the next 24 hours, and the form of a task. Pure functions, no DOM (test/hub-scheduled-model.test.mjs).
import { choiceOf, cronOf, describeCron, minGapMinutes, nextRun, nextRuns, parseCron, REPEATS } from './cron.mjs';
import { fmtDayTime, fmtDurationMs, fmtTime, plural, relTime } from './format.mjs';
import { every } from './model-maintenance.mjs';
import { toolName } from './model-workspace.mjs';

const DAY = 86400000;
const baseName = (path) => String(path || '').split(/[\\/]/).filter(Boolean).at(-1) || '';

/* ---------- When ---------- */

/** "Today at 18:00", "Tomorrow at 09:00", else "12 Jan, 09:00". */
export function whenWords(iso, now = new Date()) {
  const at = new Date(iso);
  const days = Math.round((new Date(at).setHours(12, 0, 0, 0) - new Date(now).setHours(12, 0, 0, 0)) / DAY);
  if (at <= now) return 'Any moment now';
  if (days === 0) return `Today at ${fmtTime(iso)}`;
  if (days === 1) return `Tomorrow at ${fmtTime(iso)}`;
  return fmtDayTime(iso);
}

/** The presets a task or job can use: nothing more frequent than `minGap` minutes. */
export const repeatsFor = (minGap) => REPEATS.filter((r) => r.value !== 'minutes' || minGap < 60);

/** Why this schedule cannot be used, in one sentence, or null. */
export function cronError(cron, minGap = 1) {
  if (!cron) return 'Choose at least one day and a time.';
  const parsed = parseCron(cron);
  if (!parsed.ok) return parsed.error;
  if (!nextRun(cron)) return 'This date never comes.';
  const gap = minGapMinutes(cron);
  return gap < minGap ? `At most ${minGap === 60 ? 'once an hour' : `every ${minGap} minutes`} here: this schedule has two runs ${gap} min apart.` : null;
}

/** The picker choice of a maintenance job: its cron, or the preset closest to its plain interval. */
export function jobChoice(job) {
  if (job.cron) return choiceOf(job.cron);
  const base = choiceOf('0 9 * * *');
  if (job.everyHours < 24) return { ...base, repeat: 'hours', hours: job.everyHours };
  return { ...base, repeat: job.everyHours >= 168 ? 'weekly' : 'daily' };
}

/* ---------- Runs ---------- */

const OUTCOME = {
  done: ['ok', 'Done'], failed: ['problem', 'Failed'], timeout: ['problem', 'Stopped at the time limit'], stopped: ['info', 'Stopped by you'],
  skipped: ['info', 'Skipped'], missed: ['info', 'Missed'], interrupted: ['problem', 'Interrupted'], running: ['pending', 'Running'],
};
const TRIGGER = { schedule: 'On schedule', 'catch-up': 'Caught up after Cairn was closed', manual: 'Started by you' };

export function runRow(run, now = new Date()) {
  const [glyph, label] = OUTCOME[run.status] || ['info', run.status];
  const cost = typeof run.costUsd === 'number' ? (run.costUsd < 0.01 ? 'under $0.01' : `$${run.costUsd.toFixed(2)}`) : null;
  return {
    id: run.id, glyph, label, status: run.status, at: run.at, when: fmtDayTime(run.at), ago: relTime(run.at, now), trigger: TRIGGER[run.trigger] || '',
    text: run.error || run.summary || '', isError: Boolean(run.error), sessionId: run.sessionId || null,
    facts: [
      typeof run.ms === 'number' && run.status !== 'missed' && run.status !== 'skipped' ? fmtDurationMs(run.ms) : null,
      cost,
      run.refused ? `${plural(run.refused, 'request')} refused` : null,
    ].filter(Boolean),
  };
}

/* ---------- Tasks ---------- */

const WHY_OFF = {
  failures: 'Turned off after 3 failures in a row. Look at the last run, then turn it on again.',
  'script-changed': 'The script changed since you approved it. Turn the task on to accept it as it is now.',
};

export function taskRow(task, { running = null, paused = false, now = new Date() } = {}) {
  const isRunning = running?.id === task.id;
  const runs = task.runs.map((run) => runRow(run, now));
  const last = runs.find((run) => run.status !== 'running') || null;
  const ai = task.kind === 'ai' ? task.ai : null;
  const folder = ai ? ai.folder : task.script.folder;
  return {
    id: task.id, name: task.name, kind: task.kind, enabled: task.enabled, cron: task.cron, when: describeCron(task.cron),
    icon: ai ? 'spark' : 'terminal',
    does: ai ? `${toolName(ai.tool)}, ${ai.level === 'edits' ? `edits ${baseName(folder)}` : folder ? `reads ${baseName(folder)}` : 'no folder'}` : baseName(task.script.path),
    text: ai ? ai.text : [task.script.path, ...task.script.args].join(' '),
    next: isRunning ? 'Running now' : !task.enabled ? 'Off' : paused ? 'Paused' : task.next[0] ? whenWords(task.next[0], now) : 'No run ahead',
    nextList: task.next.map((iso) => whenWords(iso, now)),
    isRunning, sessionId: isRunning ? running.sessionId : null, last, runs, needsYou: task.pausedWhy ? WHY_OFF[task.pausedWhy] || null : null,
    facts: [
      ['Schedule', describeCron(task.cron)],
      ai ? ['Runs with', toolName(ai.tool)] : ['Script', task.script.path],
      ['Folder', folder || (ai ? 'None' : 'The folder of the script')],
      ai ? ['May', [ai.level === 'edits' ? 'Read and edit files in the folder' : 'Read only', ai.web ? 'open web pages' : null].filter(Boolean).join(', ')] : null,
      ['Stops after', `${(ai || task.script).maxMinutes} min${ai?.maxBudgetUsd ? ` or $${ai.maxBudgetUsd}` : ''}`],
      ['When Cairn was closed', task.catchUp ? 'Runs once when it opens again, within a day' : 'The run is missed'],
    ].filter(Boolean),
  };
}

/* ---------- Cairn's own jobs ---------- */

export const jobWhen = (job) => job.words || every(job.everyHours);

/* ---------- The next 24 hours ---------- */

const SLOTS = 48;
const MAX_STACK = 4;

/** Every time a maintenance job starts in the next day (from its schedule, or its interval). */
function jobTimes(job, now, end) {
  if (!job.enabled || job.managedBy === 'app') return [];
  if (job.cron) return nextRuns(job.cron, SLOTS, now).filter((at) => at <= end);
  const out = [];
  const step = job.everyHours * 3600000;
  for (let at = Math.max(Date.parse(job.nextRun || '') || Infinity, now.getTime()); at <= end.getTime() && out.length < SLOTS; at += step) out.push(new Date(at));
  return out;
}

/**
 * The day ahead as a trail: one small cairn per half hour in which something runs, one stone per run.
 * `{ slots: [{ index, at, stones, more, yours, title }], hours: [{ index, label }], next: { name, when } | null }`
 */
export function dayAhead({ tasks = [], jobs = [], paused = false }, now = new Date()) {
  const end = new Date(now.getTime() + DAY);
  const events = [
    ...(paused ? [] : tasks.filter((t) => t.enabled).flatMap((t) => nextRuns(t.cron, 288, now).filter((at) => at <= end).map((at) => ({ at, name: t.name, yours: true })))),
    ...jobs.flatMap((job) => jobTimes(job, now, end).map((at) => ({ at, name: job.title, yours: false }))),
  ].sort((a, b) => a.at - b.at);
  const slots = new Map();
  for (const event of events) {
    const index = Math.min(SLOTS - 1, Math.floor((event.at - now) / (DAY / SLOTS)));
    if (!slots.has(index)) slots.set(index, []);
    slots.get(index).push(event);
  }
  const hours = [];
  const first = new Date(now); first.setMinutes(0, 0, 0); first.setHours(first.getHours() + 1);
  for (let at = first; at < end; at = new Date(at.getTime() + 3600000)) if (at.getHours() % 6 === 0) hours.push({ position: (at - now) / DAY, label: fmtTime(at) });
  return {
    slots: [...slots].map(([index, list]) => ({
      index, position: (index + 0.5) / SLOTS, stones: Math.min(MAX_STACK, list.length), yours: list.some((e) => e.yours),
      title: [...new Set(list.map((e) => `${fmtTime(e.at)} ${e.name}`))].slice(0, 8).join('\n'),
    })),
    hours, count: events.length, next: events[0] ? { name: events[0].name, when: whenWords(events[0].at, now) } : null,
  };
}

/* ---------- The screen ---------- */

/** GET /api/schedules notes -> notices; a file that cannot be read offers Repair. */
export function scheduleNotices(notes = []) {
  return (Array.isArray(notes) ? notes : []).map((raw) => String(raw || '')).filter(Boolean).map((note) => {
    const bad = /^(.*schedules\.json) is not valid JSON/.exec(note);
    return bad
      ? { tone: 'warn', repair: 'schedules', text: `Your scheduled tasks file ${bad[1]} could not be read, so no task runs. Repair moves it aside and starts an empty list; the old file is kept next to it.` }
      : { tone: 'warn', text: `${note.charAt(0).toUpperCase()}${note.slice(1)}.` };
  });
}

export function scheduledView(schedules, maintenance, now = new Date()) {
  const jobs = maintenance?.jobs || [];
  const { tasks = [], paused = false, running = null } = schedules || {};
  const service = maintenance?.service || null;
  return {
    paused, tasks: tasks.map((task) => taskRow(task, { running, paused, now })),
    ahead: dayAhead({ tasks, jobs, paused }, now),
    ai: { used: schedules?.aiRunsToday ?? 0, max: schedules?.aiRunsPerDay ?? 0, range: schedules?.limits?.aiRunsPerDay ?? { min: 1, max: 48 } },
    notices: scheduleNotices(schedules?.notes),
    // Tasks only run while Cairn does: say so when nothing starts it at sign-in.
    startsAlone: service ? Boolean(service.autostart?.enabled) || !service.autostart?.available : true,
  };
}

/* ---------- The form ---------- */

export const TEMPLATES = [
  { id: 'repo', icon: 'note', title: 'Morning repo summary', body: 'What changed in a project since yesterday, before you start.',
    form: { name: 'Morning repo summary', kind: 'ai', choice: { repeat: 'weekdays', time: '08:30' }, needsFolder: true,
      text: 'Read this repository. Summarise what changed since yesterday, name what looks unfinished or risky, and suggest the first thing to do today. Ten lines at most.' } },
  { id: 'docs', icon: 'book', title: 'Weekly documentation check', body: 'Compares the docs of a project with its code and lists what is out of date.',
    form: { name: 'Weekly documentation check', kind: 'ai', choice: { repeat: 'weekly', time: '14:00', days: [5] }, needsFolder: true,
      text: 'Compare the README and the documentation of this project with its code. List each statement that is no longer true, with the file it is in and the correction you propose.' } },
  { id: 'watch', icon: 'eye', title: 'Weekly topic watch', body: 'Searches the web for news on a subject you follow.',
    form: { name: 'Weekly topic watch', kind: 'ai', choice: { repeat: 'weekly', time: '09:00', days: [1] }, web: true,
      text: 'Search the web for what is new this week about: (write your subject here). Give the five most useful items, each with its date, one sentence and a link.' } },
  { id: 'script', icon: 'terminal', title: 'Run a script', body: 'A script of yours, no AI: an export, a clean-up, a report.',
    form: { name: '', kind: 'script', choice: { repeat: 'daily', time: '18:00' } } },
];

export const LEVEL_CHOICES = [
  { value: 'read', label: 'Read only', hint: 'It reads and reports. Nothing changes on disk.' },
  { value: 'edits', label: 'Edit one folder', hint: 'It may also edit files in the folder, a git project, so you can see and undo what it did.' },
];

/** The state of the form: a task being edited, a template, or an empty one. */
export function formOf({ task = null, template = null, tools = [], limits = {} } = {}) {
  const first = tools[0]?.id ?? '';
  const base = {
    name: '', kind: 'ai', choice: choiceOf('0 9 * * *'), catchUp: true, tool: first, text: '', level: 'read', folder: '', cairnTeam: false, options: {}, web: false, skipDirty: true,
    maxMinutes: limits.maxMinutes?.default ?? 15, maxBudgetUsd: limits.maxBudgetUsd?.default ?? 1, path: '', args: '',
  };
  if (task) {
    const common = { ...base, name: task.name, kind: task.kind, choice: choiceOf(task.cron), catchUp: task.catchUp };
    if (task.kind === 'script') return { ...common, path: task.script.path, args: task.script.args.join('\n'), folder: task.script.folder || '', maxMinutes: task.script.maxMinutes };
    const { ai } = task;
    return { ...common, tool: ai.tool, text: ai.text, level: ai.level, folder: ai.folder || '', cairnTeam: Boolean(ai.agent), options: { ...ai.options }, web: ai.web, skipDirty: ai.skipDirty,
      maxMinutes: ai.maxMinutes, maxBudgetUsd: ai.maxBudgetUsd ?? base.maxBudgetUsd };
  }
  const found = TEMPLATES.find((t) => t.id === template);
  if (!found) return base;
  const { choice, ...rest } = found.form;
  return { ...base, ...rest, choice: { ...base.choice, ...choice } };
}

/** What the form sends (actions/schedule-save `task`). `tool` is the chosen tool from GET /api/workspace. */
export function taskOf(form, { tool = null, enabled = true } = {}) {
  const common = { name: form.name, kind: form.kind, cron: cronOf(form.choice), catchUp: form.catchUp, enabled };
  if (form.kind === 'script') {
    return { ...common, script: { path: form.path, args: form.args.split('\n').map((line) => line.trim()).filter(Boolean), folder: form.folder || null, maxMinutes: form.maxMinutes } };
  }
  const offered = new Map((tool?.options || []).map((option) => [option.id, option]));
  const options = Object.fromEntries(Object.entries(form.options).filter(([id, value]) => offered.get(id)?.choices.some((c) => c.value === value) && offered.get(id).value !== value));
  return { ...common, ai: { tool: form.tool, text: form.text, level: form.level, folder: form.folder || null, agent: form.cairnTeam ? tool?.defaultAgent ?? null : null, options, web: form.web,
    skipDirty: form.skipDirty, maxMinutes: form.maxMinutes, ...(tool?.supports?.cost === true ? { maxBudgetUsd: form.maxBudgetUsd } : {}) } };
}

/** What is still to fill in before Cairn can check the task: `{ field, text }`, or null. */
export function formGap(form, minGap) {
  if (form.kind === 'ai' && !form.tool) return { field: 'tool', text: 'No AI tool was found on this computer.' };
  if (form.kind === 'ai' && !form.text.trim()) return { field: 'text', text: 'Say what the AI should do.' };
  if (form.kind === 'script' && !form.path.trim()) return { field: 'script', text: 'Give the full path of the script.' };
  if (form.kind === 'ai' && form.needsFolder && !form.folder) return { field: 'folder', text: 'Choose the project folder.' };
  if (form.kind === 'ai' && form.level === 'edits' && !form.folder) return { field: 'folder', text: 'Choose the folder it may edit.' };
  const cron = cronError(cronOf(form.choice), minGap);
  if (cron) return { field: 'cron', text: cron };
  if (!form.name.trim()) return { field: 'name', text: 'Give the task a name.' };
  return null;
}

/** Number boxes: a whole or decimal number kept inside its range. */
export function clampNumber(value, { min, max }, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && String(value).trim() !== '' ? Math.min(max, Math.max(min, n)) : fallback;
}
