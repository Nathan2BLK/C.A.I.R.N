// Scheduled tasks: what the person asked Cairn to run by itself, on a cron schedule. Two kinds:
//   ai      a message to one of the installed AI tools, as a Workspace session nobody watches (run.mjs);
//   script  one of the person's own scripts, started without a shell.
// Tasks are ~/.cairn/hub/schedules.json, what their runs did ~/.cairn/hub/schedules-state.json.
//
// Limits, because nobody is there when a task runs (docs/howto/schedule.md says them to the person):
// - an AI task only reads, or edits files inside one git folder; it never runs a command, and a question the
//   agent asks is refused, never approved. There is no "ask me" and no wider level to choose;
// - an AI task runs at most once an hour, all AI tasks together at most `aiRunsPerDay` times a day, and each
//   run stops after `maxMinutes` (and at `maxBudgetUsd` in a tool that can hold a cap);
// - a script runs as it was when it was saved: its SHA-256 is kept, and a changed file waits for the person;
// - a task that fails three times in a row turns itself off.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { describeCron, minGapMinutes, nextRun, parseCron } from '../../hub/ui/lib/cron.mjs';
import { redactSecrets } from '../brain/secrets.mjs';
import { writeFileAtomic, withFileLock } from '../fs/atomic.mjs';
import { parseJson } from '../fs/json.mjs';
import { keepBrokenCopy, HubError } from '../hub/util.mjs';
import { resolveExecutable } from '../security/executable.mjs';
import { git as safeGit } from '../security/git.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import { toolById } from '../workspace/tools.mjs';

export const SCHEDULES_SCHEMA = 'cairn.schedules/1';
export const STATE_SCHEMA = 'cairn.schedules-state/1';
export const TASK_KINDS = Object.freeze(['ai', 'script']);
/** What an AI task may do. No "ask": nobody would answer. */
export const TASK_LEVELS = Object.freeze(['read', 'edits']);
export const LIMITS = Object.freeze({
  tasks: 50, nameLength: 80, textLength: 20_000, args: 20, argLength: 500, runsKept: 20, failuresBeforeOff: 3,
  minGapMinutes: Object.freeze({ ai: 60, script: 5 }),
  maxMinutes: Object.freeze({ min: 1, max: 60, default: 15 }),
  maxBudgetUsd: Object.freeze({ min: 0.1, max: 50, default: 1 }),
  aiRunsPerDay: Object.freeze({ min: 1, max: 48, default: 12 }),
});
const ID = /^task-[a-z0-9-]{4,40}$/;

export const schedulesPath = (home) => join(resolve(home), 'hub', 'schedules.json');
export const schedulesStatePath = (home) => join(resolve(home), 'hub', 'schedules-state.json');

const bad = (message, field) => { throw new HubError(400, 'invalid_task', message, field ? { field } : {}); };
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const within = (value, { min, max }) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

/** `undefined` when the file is there but cannot be read as a JSON object, null when it is not there. */
function readObject(path) {
  if (!existsSync(path)) return null;
  try {
    const value = parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    return isObject(value) ? value : undefined;
  } catch { return undefined; }
}

/** A stored task still has the shape this version runs; anything else is left out with a note, never guessed. */
function storedTaskProblem(task) {
  if (!isObject(task) || !ID.test(task.id ?? '') || typeof task.name !== 'string') return 'it has no valid id or name';
  if (!TASK_KINDS.includes(task.kind) || !isObject(task[task.kind])) return `its kind is not one of ${TASK_KINDS.join(', ')}`;
  if (task.kind === 'ai' && (!TASK_LEVELS.includes(task.ai.level) || typeof task.ai.text !== 'string')) return 'what it may do is not one of the levels Cairn allows';
  if (task.kind === 'script' && (typeof task.script.path !== 'string' || typeof task.script.sha256 !== 'string' || !Array.isArray(task.script.args))) return 'its script was not approved';
  const cron = parseCron(task.cron);
  if (!cron.ok) return `its schedule is not valid (${cron.error})`;
  if (minGapMinutes(task.cron) < LIMITS.minGapMinutes[task.kind]) return `it would run more often than every ${LIMITS.minGapMinutes[task.kind]} minutes`;
  return null;
}

/** `{ paused, aiRunsPerDay, tasks, notes }`: a file changed by hand is checked again here, at every read. */
export function readSchedules(home) {
  const path = schedulesPath(home);
  const stored = readObject(path);
  const out = { paused: false, aiRunsPerDay: LIMITS.aiRunsPerDay.default, tasks: [], notes: [] };
  if (stored === undefined) out.notes.push(`${path} is not valid JSON; no scheduled task runs until it is repaired`);
  if (!stored) return out;
  out.paused = stored.paused === true;
  if (Number.isInteger(stored.aiRunsPerDay) && within(stored.aiRunsPerDay, LIMITS.aiRunsPerDay)) out.aiRunsPerDay = stored.aiRunsPerDay;
  for (const task of Array.isArray(stored.tasks) ? stored.tasks.slice(0, LIMITS.tasks) : []) {
    const problem = storedTaskProblem(task);
    if (problem) out.notes.push(`the task "${String(task?.name ?? task?.id ?? 'without a name').slice(0, 80)}" does not run: ${problem}`);
    else out.tasks.push(task);
  }
  return out;
}

/** Read, change and write the tasks under the file's lock. `change(schedules)` edits it in place and may return a value. */
export function updateSchedules(home, change) {
  const path = safeHomePath(home, schedulesPath(home));
  return withFileLock(path, () => {
    const stored = readObject(path);
    if (stored === undefined) keepBrokenCopy(path);
    const schedules = readSchedules(home);
    // Tasks this version cannot run stay in the file as they are: a newer Cairn may have written them.
    const kept = (Array.isArray(stored?.tasks) ? stored.tasks : []).filter((task) => storedTaskProblem(task));
    const result = change(schedules);
    writeFileAtomic(path, `${JSON.stringify({ schema: SCHEDULES_SCHEMA, paused: schedules.paused, aiRunsPerDay: schedules.aiRunsPerDay, tasks: [...schedules.tasks, ...kept] }, null, 2)}\n`, { mode: 0o600 });
    return result;
  });
}

export function readScheduleState(home) {
  const stored = readObject(schedulesStatePath(home));
  return { tasks: isObject(stored?.tasks) ? stored.tasks : {}, aiDay: isObject(stored?.aiDay) ? stored.aiDay : { day: null, count: 0 } };
}

export function updateScheduleState(home, change) {
  const path = safeHomePath(home, schedulesStatePath(home));
  return withFileLock(path, () => {
    const state = readScheduleState(home);
    const result = change(state);
    writeFileAtomic(path, `${JSON.stringify({ schema: STATE_SCHEMA, ...state }, null, 1)}\n`, { mode: 0o600 });
    return result;
  });
}

/* ---------- scripts ---------- */

const INTERPRETERS = {
  '.mjs': ['node'], '.js': ['node'], '.cjs': ['node'], '.py': ['python3', 'python', 'py'], '.sh': ['bash', 'sh'], '.ps1': ['pwsh', 'powershell'],
};
const MAX_SCRIPT_BYTES = 256 * 1024 * 1024;

export const hashFile = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** How a script starts, without a shell: `{ file, prefix, path }`, or a 400 that says what is not possible. */
export function resolveScript(input, { platform = process.platform, env = process.env, find = resolveExecutable } = {}) {
  if (typeof input !== 'string' || !input.trim()) bad('Choose the script to run (its full path).', 'script');
  const raw = input.trim().replace(/^"(.*)"$/, '$1');
  if (!isAbsolute(raw)) bad(`Use the script's full path (got "${raw.slice(0, 120)}").`, 'script');
  let path;
  try { path = realpathSync.native(raw); } catch { bad(`No file at ${raw}.`, 'script'); }
  const stat = statSync(path);
  if (!stat.isFile()) bad(`${raw} is a folder, not a script.`, 'script');
  if (stat.size > MAX_SCRIPT_BYTES) bad('This file is too large for Cairn to check before each run.', 'script');
  const ext = extname(path).toLowerCase();
  if (ext === '.cmd' || ext === '.bat') bad('A .cmd or .bat file needs a shell, which Cairn never uses. Save it as a PowerShell script (.ps1).', 'script');
  if (INTERPRETERS[ext]) {
    const names = INTERPRETERS[ext];
    if (names[0] === 'node') return { path, file: process.execPath, prefix: [path], runner: 'Node.js' };
    const file = names.map((name) => find(name, { env, platform })).find(Boolean);
    if (!file) bad(`${names[0]} was not found on this computer, so ${basename(path)} cannot run.`, 'script');
    // RemoteSigned lets the person's own script run and still refuses an unsigned one downloaded from the
    // internet; a policy set by an organisation wins over this switch.
    return { path, file, prefix: ext === '.ps1' ? ['-NoProfile', '-NonInteractive', ...(platform === 'win32' ? ['-ExecutionPolicy', 'RemoteSigned'] : []), '-File', path] : [path], runner: basename(file) };
  }
  const runs = platform === 'win32' ? ext === '.exe' : (stat.mode & 0o111) !== 0;
  if (!runs) bad(`Cairn cannot start ${basename(path)}. It runs .mjs, .js, .py, .sh and .ps1 scripts${platform === 'win32' ? ' and .exe programs' : ' and files marked as executable'}.`, 'script');
  return { path, file: path, prefix: [], runner: null };
}

/* ---------- git folders (tasks that edit) ---------- */

/** The changed files of a git folder, or a 400 when it is not one Cairn can read safely. */
export function changedFiles(folder, { git = safeGit } = {}) {
  let top;
  try { top = String(git(folder, ['rev-parse', '--show-toplevel'])).trim(); } catch (error) {
    if (/^Refused/.test(error.message)) bad(error.message, 'folder');
    top = null;
  }
  if (!top) bad('A task may edit files only in a git folder, so you can see every change and undo it. Run git init there first, or let the task only read.', 'folder');
  return String(git(folder, ['status', '--porcelain', '--', '.'])).split('\n').filter(Boolean);
}

/* ---------- checking what the person asked for ---------- */

function noSecrets(text, field) {
  if (redactSecrets(text).count) bad('This looks like it holds a password, a token or a key. The task is saved as plain text: keep the secret where it is and name that place instead.', field);
}

function normalizeAi(input, { manager }) {
  if (!isObject(input)) bad('Say what the AI should do.', 'text');
  const tool = toolById(input.tool);
  if (!tool) bad('Choose the AI tool that runs this task.', 'tool');
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text) bad('Say what the AI should do.', 'text');
  if (text.length > LIMITS.textLength) bad(`Keep the instructions under ${LIMITS.textLength} characters.`, 'text');
  noSecrets(text, 'text');
  const level = input.level ?? 'read';
  if (!TASK_LEVELS.includes(level)) bad('A scheduled task can read, or edit files in one folder. Nothing wider: nobody is there to approve.', 'level');
  const folder = typeof input.folder === 'string' && input.folder.trim() ? input.folder.trim() : null;
  if (level === 'edits' && !folder) bad('Choose the folder this task may edit.', 'folder');
  const maxMinutes = input.maxMinutes ?? LIMITS.maxMinutes.default;
  if (!Number.isInteger(maxMinutes) || !within(maxMinutes, LIMITS.maxMinutes)) bad(`Each run can last ${LIMITS.maxMinutes.min} to ${LIMITS.maxMinutes.max} minutes.`, 'maxMinutes');
  const capped = tool.protocol === 'claude-stream';
  const maxBudgetUsd = capped ? input.maxBudgetUsd ?? LIMITS.maxBudgetUsd.default : null;
  if (capped && !within(maxBudgetUsd, LIMITS.maxBudgetUsd)) bad(`The cap for one run is ${LIMITS.maxBudgetUsd.min} to ${LIMITS.maxBudgetUsd.max} dollars.`, 'maxBudgetUsd');
  const ai = { tool: tool.id, text, level, folder, agent: input.agent || null, options: isObject(input.options) ? input.options : {}, web: input.web === true, skipDirty: input.skipDirty !== false, maxMinutes, maxBudgetUsd };
  // The Workspace checks the folder, agent, options and that the tool is there; its plan is the preview.
  const plan = manager.plan(sessionInput(ai));
  ai.folder = plan.chat ? null : plan.folder;
  ai.options = plan.options.choices;
  if (level === 'edits') changedFiles(ai.folder);
  return { ai, plan };
}

/** What the Workspace is asked to start for an AI task (docs/workspace/DESIGN.md, permission levels). */
export const sessionInput = (ai) => ({ tool: ai.tool, cwd: ai.folder, agent: ai.agent, level: ai.level === 'edits' ? 'edits' : 'plan', options: ai.options, maxBudgetUsd: ai.maxBudgetUsd });

function normalizeScript(input, { checkFolder, seams }) {
  if (!isObject(input)) bad('Choose the script to run (its full path).', 'script');
  const launch = resolveScript(input.path, seams);
  const args = input.args ?? [];
  if (!Array.isArray(args) || args.length > LIMITS.args || args.some((arg) => typeof arg !== 'string' || arg.length > LIMITS.argLength || /[\0\r\n]/.test(arg))) bad(`Give at most ${LIMITS.args} arguments, one per line, each under ${LIMITS.argLength} characters.`, 'args');
  noSecrets(args.join('\n'), 'args');
  const folder = typeof input.folder === 'string' && input.folder.trim() ? checkFolder(input.folder) : null;
  const maxMinutes = input.maxMinutes ?? LIMITS.maxMinutes.default;
  if (!Number.isInteger(maxMinutes) || !within(maxMinutes, LIMITS.maxMinutes)) bad(`Each run can last ${LIMITS.maxMinutes.min} to ${LIMITS.maxMinutes.max} minutes.`, 'maxMinutes');
  return { script: { path: launch.path, args, folder, sha256: hashFile(launch.path), maxMinutes }, launch };
}

/**
 * Check a task as the form sends it: `{ name, kind, cron, enabled, catchUp, ai | script }`. Throws a 400
 * naming the `field`, or returns `{ task, plan | launch }` ready to store. `manager` is the WorkspaceManager.
 */
export function normalizeTask(input, { manager, checkFolder, now = new Date(), previous = null, seams = {} }) {
  if (!isObject(input)) bad('Send the task as an object.');
  if (!TASK_KINDS.includes(input.kind)) bad(`kind must be one of ${TASK_KINDS.join(', ')}.`, 'kind');
  const name = typeof input.name === 'string' ? input.name.replace(/\s+/g, ' ').trim() : '';
  if (!name) bad('Give the task a name.', 'name');
  if (name.length > LIMITS.nameLength) bad(`Keep the name under ${LIMITS.nameLength} characters.`, 'name');
  noSecrets(name, 'name');
  const cron = parseCron(input.cron);
  if (!cron.ok) bad(cron.error, 'cron');
  const gap = minGapMinutes(cron.cron);
  const least = LIMITS.minGapMinutes[input.kind];
  if (gap < least) bad(input.kind === 'ai' ? `An AI task runs at most once an hour, because each run uses your plan or your credits. This schedule has two runs ${gap} min apart.` : `A script runs at most every ${least} minutes. This schedule has two runs ${gap} min apart.`, 'cron');
  const enabled = input.enabled !== false;
  const at = now.toISOString();
  // Armed now when it is new, turned on, or on another schedule: a time already past never starts it.
  const rearm = !previous || !previous.enabled || previous.cron !== cron.cron;
  const task = { id: previous?.id ?? `task-${now.getTime().toString(36)}-${randomBytes(3).toString('hex')}`, name, kind: input.kind, enabled, cron: cron.cron,
    catchUp: input.catchUp !== false, createdAt: previous?.createdAt ?? at, armedAt: rearm ? at : previous.armedAt ?? at };
  if (input.kind === 'ai') {
    const { ai, plan } = normalizeAi(input.ai, { manager });
    return { task: { ...task, ai }, plan };
  }
  const { script, launch } = normalizeScript(input.script, { checkFolder, seams });
  return { task: { ...task, script }, launch };
}

/* ---------- when ---------- */

const SKEW_MS = 60_000;

/** A stored time in ms, or null when there is none to trust (not a date, or in the future after a clock fix). */
export function trustedMs(value, now) {
  const ms = Date.parse(value ?? '');
  return Number.isFinite(ms) && ms <= now.getTime() + SKEW_MS ? ms : null;
}

/** The first run of `task` its schedule asks for that was not handled yet, or null when nothing says since when. */
export function dueSince(task, entry, now) {
  const since = Math.max(trustedMs(task.armedAt, now) ?? 0, trustedMs(entry?.cursor, now) ?? 0);
  return since ? nextRun(task.cron, new Date(since)) : null;
}

export const scheduleWords = describeCron;
export const scriptFolder = (script) => script.folder ?? dirname(script.path);
export const isTaskId = (id) => typeof id === 'string' && ID.test(id);
