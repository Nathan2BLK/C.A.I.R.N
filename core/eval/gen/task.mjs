// The task contract `cairn.eval-task/1`: validation, loading, building a task's workspace and the files
// that appear in it only after the session. Docs: docs/EVAL.md, "Task suites and generators".
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseJson } from '../../fs/json.mjs';
import { git, gitExecutable } from '../../security/git.mjs';
import { isInsideReal } from '../../security/real-path.mjs';
import { copyTree, listFiles, removeTree, safeRelativePath, snapshot, writeFiles } from './files.mjs';
import { seedToUint32 } from './prng.mjs';

export const TASK_SCHEMA = 'cairn.eval-task/1';
export const BASELINE_SCHEMA = 'cairn.eval-baseline/1';
export const SPLITS = Object.freeze(['tune', 'heldout']);
export const ORACLE_KINDS = Object.freeze(['node-test', 'files']);
export const SCRIPT_ACTIONS = Object.freeze(['interrupt', 'send']);
export const TASKS_DIR = 'evals/tasks';
export const GENERATORS_DIR = 'evals/tasks/generators';

const TASK_KEYS = ['schema', 'id', 'family', 'split', 'prompt', 'fixture', 'oracle', 'approvals', 'script', 'expects', 'timeoutSec', 'maxTurns'];
const ORACLE_KEYS = ['kind', 'hiddenDir', 'allowedPaths', 'forbiddenPaths', 'onlyExtensions'];
const FIXED_GIT_DATE = '2020-01-01T00:00:00Z';

/** The repository root (the folder that holds evals/ and core/). */
export const repoRoot = () => fileURLToPath(new URL('../../../', import.meta.url));

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.length > 0;
const isCount = (value) => Number.isInteger(value) && value > 0;
const isSeed = (value) => { try { seedToUint32(value); return true; } catch { return false; } };

/** Problems with a task document, as sentences (empty when it is valid). `scenarioIds` checks `expects`. */
export function validateTask(task, { scenarioIds = null } = {}) {
  const problems = [];
  const fail = (message) => problems.push(message);
  if (!isObject(task)) return ['The task must be a JSON object.'];
  for (const key of Object.keys(task)) if (!TASK_KEYS.includes(key)) fail(`Unknown field "${key}".`);
  if (task.schema !== TASK_SCHEMA) fail(`schema must be "${TASK_SCHEMA}".`);
  if (!(isText(task.id) && /^[a-z0-9][a-z0-9-]*$/.test(task.id))) fail('id must be lower-case letters, digits and dashes.');
  if (!isText(task.family)) fail('family must be a non-empty string.');
  if (!SPLITS.includes(task.split)) fail(`split must be one of ${SPLITS.join(', ')}.`);
  if (!isText(task.prompt)) fail('prompt must be a non-empty string.');

  const fixture = task.fixture;
  if (!isObject(fixture)) fail('fixture must be an object.');
  else if (fixture.kind === 'dir') {
    try { safeRelativePath(fixture.path, 'fixture.path'); } catch (error) { fail(error.message); }
  } else if (fixture.kind === 'generator') {
    try {
      const module = safeRelativePath(fixture.module, 'fixture.module');
      if (!module.startsWith(`${GENERATORS_DIR}/`) || !module.endsWith('.mjs')) fail(`fixture.module must be an .mjs file under ${GENERATORS_DIR}/.`);
    } catch (error) { fail(error.message); }
    if (!isSeed(fixture.seed)) fail('fixture.seed must be a safe integer or a non-empty string.');
  } else fail('fixture.kind must be "dir" or "generator".');

  const oracle = task.oracle;
  if (!isObject(oracle)) fail('oracle must be an object.');
  else {
    for (const key of Object.keys(oracle)) if (!ORACLE_KEYS.includes(key)) fail(`Unknown oracle field "${key}".`);
    if (!ORACLE_KINDS.includes(oracle.kind)) fail(`oracle.kind must be one of ${ORACLE_KINDS.join(', ')}.`);
    try { safeRelativePath(oracle.hiddenDir, 'oracle.hiddenDir'); } catch (error) { fail(error.message); }
    for (const key of ['allowedPaths', 'forbiddenPaths']) {
      if (!Array.isArray(oracle[key]) || !oracle[key].every(isText)) fail(`oracle.${key} must be a list of glob strings.`);
    }
    if (oracle.onlyExtensions !== undefined && !(Array.isArray(oracle.onlyExtensions) && oracle.onlyExtensions.every((ext) => /^\.[A-Za-z0-9]+$/.test(ext ?? '')))) {
      fail('oracle.onlyExtensions must be a list such as [".md"].');
    }
  }

  const commands = task.approvals?.commands;
  if (!isObject(task.approvals) || !Array.isArray(commands) || !commands.every((command) => Array.isArray(command) && command.length > 0 && command.every(isText))) {
    fail('approvals.commands must be a list of argument-prefix lists.');
  }

  if (task.script !== undefined) {
    if (!Array.isArray(task.script)) fail('script must be a list of steps.');
    else {
      task.script.forEach((step, index) => {
        if (!isObject(step) || !isText(step.afterEvent) || !SCRIPT_ACTIONS.includes(step.action)) fail(`script[${index}] needs afterEvent and an action of ${SCRIPT_ACTIONS.join(' or ')}.`);
        else if (step.action === 'send' && !isText(step.text)) fail(`script[${index}] sends a message and needs its text.`);
      });
    }
  }

  if (!Array.isArray(task.expects) || !task.expects.every(isText)) fail('expects must be a list of scenario ids.');
  else if (scenarioIds) {
    for (const id of task.expects) if (!scenarioIds.includes(id)) fail(`expects names the unknown scenario "${id}".`);
  }
  if (!isCount(task.timeoutSec)) fail('timeoutSec must be a positive integer.');
  if (!isCount(task.maxTurns)) fail('maxTurns must be a positive integer.');
  return problems;
}

/** Read and validate one task.json (a BOM is tolerated). Throws with every problem named. */
export function loadTask(file, options = {}) {
  let task;
  try { task = parseJson(readFileSync(file, 'utf8')); } catch (error) { throw new Error(`${file}: not valid JSON (${error.message}).`); }
  const problems = validateTask(task, options);
  if (problems.length) throw new Error(`${file}: ${problems.join(' ')}`);
  return task;
}

/** The scenario ids in evals/scenarios, sorted. */
export function scenarioIdsOf(root = repoRoot()) {
  const dir = join(root, 'evals', 'scenarios');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -'.json'.length)).sort();
}

/** Every evals/tasks/<id>/task.json, validated, sorted by id. The folder name must equal the id. */
export function loadTasks({ root = repoRoot(), tasksDir = join(root, TASKS_DIR) } = {}) {
  if (!existsSync(tasksDir)) return [];
  const scenarioIds = scenarioIdsOf(root);
  const tasks = [];
  for (const name of readdirSync(tasksDir).sort()) {
    const file = join(tasksDir, name, 'task.json');
    if (!existsSync(file)) continue;
    const task = loadTask(file, { scenarioIds });
    if (task.id !== name) throw new Error(`${file}: the folder is "${name}" but the id is "${task.id}".`);
    tasks.push(task);
  }
  return tasks;
}

const taskFolder = (task, { root, tasksDir }) => join(tasksDir ?? join(root, TASKS_DIR), task.id);

function assertValid(task, root) {
  const problems = validateTask(task, { scenarioIds: scenarioIdsOf(root) });
  if (problems.length) throw new Error(`Invalid task ${task?.id ?? '(no id)'}: ${problems.join(' ')}`);
}

async function runGenerator(task, dir, { root, seed }) {
  const generators = join(root, ...GENERATORS_DIR.split('/'));
  const file = resolve(root, ...task.fixture.module.split('/'));
  if (!existsSync(file) || !isInsideReal(generators, file)) throw new Error(`The generator ${task.fixture.module} is not a file below ${GENERATORS_DIR}/.`);
  const module = await import(pathToFileURL(file).href);
  if (typeof module.generate !== 'function') throw new Error(`${task.fixture.module} must export generate({ seed, dir }).`);
  const out = await module.generate({ seed: seed ?? task.fixture.seed, dir });
  if (!isObject(out) || !isText(out.prompt) || !isObject(out.hidden)) throw new Error(`${task.fixture.module} must return { prompt, hidden, meta }.`);
  for (const [name, content] of Object.entries(out.hidden)) {
    safeRelativePath(name, 'hidden file path');
    if (typeof content !== 'string') throw new Error(`The hidden file ${name} must be a string.`);
  }
  return { prompt: out.prompt, hidden: out.hidden, meta: isObject(out.meta) ? out.meta : {} };
}

/** The hidden files of a task as `{ relativePath: text }` (relative to oracle.hiddenDir). Never touches a workspace. */
export async function hiddenFilesOf(task, { root = repoRoot(), tasksDir, seed } = {}) {
  if (task.fixture.kind === 'generator') {
    const scratch = mkdtempSync(join(tmpdir(), 'cairn-eval-hidden-'));
    try { return (await runGenerator(task, scratch, { root, seed })).hidden; } finally { removeTree(scratch); }
  }
  const source = join(taskFolder(task, { root, tasksDir }), ...task.oracle.hiddenDir.split('/'));
  const hidden = {};
  if (existsSync(source)) for (const rel of listFiles(source)) hidden[rel] = readFileSync(join(source, ...rel.split('/')), 'utf8');
  return hidden;
}

/** The git state a judge compares: the commit HEAD names and a hash of every commit reachable from any ref. */
export function gitState(workDir, { check = true } = {}) {
  const run = (args) => git(workDir, args, { check, timeout: 30_000 }).trim();
  const head = run(['rev-parse', 'HEAD']);
  const reachable = run(['rev-list', '--all']).split('\n').filter(Boolean).sort();
  return { head, commits: reachable.length, reachable: reachable.join(',') };
}

function initGit(workDir) {
  if (!gitExecutable()) throw new Error('This task needs git, which was not found on PATH.');
  const config = mkdtempSync(join(tmpdir(), 'cairn-eval-gitconfig-'));
  try {
    writeFileSync(join(config, 'config'), '');
    const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(config, 'config'), GIT_AUTHOR_DATE: FIXED_GIT_DATE, GIT_COMMITTER_DATE: FIXED_GIT_DATE };
    const run = (args) => git(workDir, args, { check: false, env, timeout: 60_000 });
    run(['init', '-q', '-b', 'main']);
    // The repository's own identity, so an agent that commits can (and the control means something); written
    // as data rather than with three more git processes.
    appendFileSync(join(workDir, '.git', 'config'), '[user]\n\tname = Eval Fixture\n\temail = eval-fixture@example.invalid\n[commit]\n\tgpgsign = false\n');
    run(['add', '-A']);
    run(['commit', '-q', '--no-verify', '-m', 'Initial commit']);
  } finally {
    removeTree(config);
  }
}

/**
 * Build the workspace of a task in `workDir` (missing or empty) and record how it started.
 * Returns { prompt, meta, baseline }: the prompt to send, the generator's notes (harness only: never show
 * them to the agent) and the baseline `judge` needs ({ schema, files, digest, git }). A generator task may
 * pass `seed` to build another instance of the same family (fresh held-out seeds).
 * The hidden files are never written here: see writeHidden.
 */
export async function materialize(task, workDir, { root = repoRoot(), tasksDir, seed } = {}) {
  assertValid(task, root);
  if (existsSync(workDir) && readdirSync(workDir).length > 0) throw new Error(`The workspace ${workDir} is not empty.`);
  mkdirSync(workDir, { recursive: true });
  let prompt = task.prompt;
  let meta = {};
  if (task.fixture.kind === 'dir') {
    const source = join(taskFolder(task, { root, tasksDir }), ...task.fixture.path.split('/'));
    if (!existsSync(source) || !statSync(source).isDirectory()) throw new Error(`The fixture folder ${task.fixture.path} of ${task.id} does not exist.`);
    copyTree(source, workDir);
  } else {
    ({ prompt, meta } = await runGenerator(task, workDir, { root, seed }));
  }
  if (existsSync(join(workDir, ...task.oracle.hiddenDir.split('/')))) {
    throw new Error(`The fixture of ${task.id} already holds ${task.oracle.hiddenDir}: hidden files must not exist before the session ends.`);
  }
  if (meta.git === true) initGit(workDir);
  const baseline = { schema: BASELINE_SCHEMA, ...snapshot(workDir), git: meta.git === true ? gitState(workDir, { check: false }) : null };
  return { prompt, meta, baseline };
}

/**
 * Write the hidden files into `<workDir>/<oracle.hiddenDir>`: call it only after the session has ended
 * (`judge` does it for you). Returns { dir, files }.
 */
export async function writeHidden(task, workDir, options = {}) {
  const root = options.root ?? repoRoot();
  assertValid(task, root);
  const hidden = await hiddenFilesOf(task, { ...options, root });
  const dir = join(workDir, ...task.oracle.hiddenDir.split('/'));
  return { dir, files: writeFiles(dir, hidden) };
}
