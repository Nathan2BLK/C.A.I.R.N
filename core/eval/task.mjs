// Experiment tasks: the loader and validator for `evals/tasks/<id>/task.json` (schema `cairn.eval-task/1`).
//
// A task is one piece of work given to an agent in a throw-away folder, and the oracle that judges the result
// without asking a model. The folder is built from a fixture (a directory, or a deterministic generator), the
// agent works in it, and only AFTER the session ends are the hidden tests written into it and run.
//
// Paths in a `dir` task (fixture path, hiddenDir) and in a runner-style generator task (module) are resolved from
// the task's own folder and must stay inside the suite's parent folder (for the standard layout, `evals/`), so a
// task can share a generator or a fixture with its neighbours but cannot reach elsewhere.
//
// A generator task whose `fixture.module` is a path from the repository root (`evals/tasks/generators/<family>.mjs`)
// belongs to the generator framework (core/eval/gen/): the loader validates it with that framework's contract,
// `oracle.hiddenDir` is then the NAME of a workspace folder that the framework fills after the session (it does
// not exist beforehand), and core/eval/framework.mjs builds and judges the session. A generator is code that runs on
// this computer: run only suites you trust (they are part of the repository, reviewed like any code).
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileWithStat, parseJson } from '../fs/json.mjs';
import { isInside } from '../security/real-path.mjs';
import { GENERATORS_DIR, repoRoot, scenarioIdsOf, validateTask as validateFrameworkTask } from './gen/task.mjs';

export const TASK_SCHEMA = 'cairn.eval-task/1';
export const SPLITS = Object.freeze(['tune', 'heldout']);
export const ORACLE_KINDS = Object.freeze(['node-test', 'files']);
export const MAX_TASK_BYTES = 256 * 1024;
export const MAX_FIXTURE_FILES = 2000;
export const MAX_FIXTURE_BYTES = 20 * 1024 * 1024;

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const EVENT = /^[a-z][a-z.]*(:[a-z_]+)?$/;
const EXTENSION = /^\.[A-Za-z0-9]{1,16}$/;
const KNOWN_KEYS = new Set(['schema', 'id', 'family', 'split', 'prompt', 'fixture', 'oracle', 'approvals', 'script', 'expects', 'timeoutSec', 'maxTurns']);
const posix = (path) => path.split(sep).join('/');

// ---- globs: `**` any depth, `*` within a folder, `?` one character; case is ignored (Windows file systems do) ----
export function globToRegExp(glob) {
  let out = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === '*') {
      if (glob[index + 1] === '*') {
        index += 1;
        if (glob[index + 1] === '/') { index += 1; out += '(?:.*/)?'; } else out += '.*';
      } else out += '[^/]*';
    } else if (char === '?') out += '[^/]';
    else out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`, 'i');
}

export const matchesAny = (globs, path) => globs.some((glob) => globToRegExp(glob).test(path));

/** A relative path inside its folder: no absolute path, no `..`, no drive, no NUL, no empty part. */
export function relativeSafe(value) {
  if (typeof value !== 'string' || !value || value.length > 260 || value.includes('\0')) return false;
  if (/^([A-Za-z]:|[\\/])/.test(value)) return false;
  return value.split(/[\\/]/).every((part) => part !== '' && part !== '..' && part !== '.');
}

/** A path field of task.json: relative (no drive, no leading slash), .. allowed here because the loader checks where it leads. */
export function relativePath(value) {
  if (typeof value !== 'string' || !value || value.length > 260 || value.includes('\0')) return false;
  if (/^([A-Za-z]:|[\\/])/.test(value)) return false;
  return value.split(/[\\/]/).every((part) => part !== '' && part !== '.');
}

const isString = (value) => typeof value === 'string' && value.length > 0;

/**
 * Check a parsed task.json against the contract.
 * @returns {{ errors: string[], warnings: string[] }} errors refuse the task; warnings are listed, never silent.
 */
export function validateTask(raw, { dirName = null } = {}) {
  const errors = [];
  const warnings = [];
  const need = (condition, message) => { if (!condition) errors.push(message); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { errors: ['task.json must be a JSON object.'], warnings };
  need(raw.schema === TASK_SCHEMA, `schema must be "${TASK_SCHEMA}" (got ${JSON.stringify(raw.schema)}).`);
  need(typeof raw.id === 'string' && ID.test(raw.id), 'id must be lowercase letters, digits, ".", "_" or "-" (at most 64, starting with a letter or digit).');
  if (dirName && raw.id !== dirName) errors.push(`id "${raw.id}" must equal its folder name "${dirName}".`);
  need(typeof raw.family === 'string' && ID.test(raw.family), 'family must be a short lowercase name.');
  need(SPLITS.includes(raw.split), `split must be one of ${SPLITS.join(', ')}.`);
  need(isString(raw.prompt) && raw.prompt.length <= 20000, 'prompt must be a text of 1 to 20000 characters.');

  const fixture = raw.fixture;
  if (!fixture || typeof fixture !== 'object') errors.push('fixture is required: { kind: "dir", path } or { kind: "generator", module, seed }.');
  else if (fixture.kind === 'dir') need(relativePath(fixture.path), 'fixture.path must be a relative path (no drive, no leading slash).');
  else if (fixture.kind === 'generator') {
    need(relativePath(fixture.module) && /\.mjs$/.test(fixture.module), 'fixture.module must be a relative path to a .mjs file.');
    need(Number.isInteger(fixture.seed) || (typeof fixture.seed === 'string' && fixture.seed.length > 0 && fixture.seed.length <= 64), 'fixture.seed must be an integer or a short text.');
  } else errors.push('fixture.kind must be "dir" or "generator".');

  const oracle = raw.oracle;
  if (!oracle || typeof oracle !== 'object') errors.push('oracle is required.');
  else {
    need(ORACLE_KINDS.includes(oracle.kind), `oracle.kind must be one of ${ORACLE_KINDS.join(', ')}.`);
    if (oracle.hiddenDir !== undefined) need(relativePath(oracle.hiddenDir), 'oracle.hiddenDir must be a relative path.');
    if (oracle.kind === 'node-test' && oracle.hiddenDir === undefined && fixture?.kind !== 'generator') errors.push('oracle.hiddenDir is required for a node-test oracle on a directory fixture (a generator may return the hidden tests itself).');
    for (const key of ['allowedPaths', 'forbiddenPaths']) {
      const list = oracle[key];
      if (!Array.isArray(list) || !list.every((glob) => typeof glob === 'string' && glob && !glob.includes('\0') && !/(^|\/)\.\.(\/|$)/.test(glob) && !/^([A-Za-z]:|[\\/])/.test(glob))) errors.push(`oracle.${key} must be a list of relative globs (it may be empty).`);
    }
    if (oracle.onlyExtensions !== undefined && !(Array.isArray(oracle.onlyExtensions) && oracle.onlyExtensions.every((ext) => typeof ext === 'string' && EXTENSION.test(ext)))) errors.push('oracle.onlyExtensions must be a list of extensions such as ".md".');
  }

  const approvals = raw.approvals;
  if (!approvals || typeof approvals !== 'object' || !Array.isArray(approvals.commands)) errors.push('approvals.commands is required: a list of argv prefixes, for example [["node", "--test"]] (it may be empty).');
  else if (!approvals.commands.every((prefix) => Array.isArray(prefix) && prefix.length > 0 && prefix.every((part) => isString(part) && !/[\0\r\n]/.test(part)))) errors.push('every entry of approvals.commands must be a non-empty list of argument texts.');

  if (raw.script !== undefined) {
    if (!Array.isArray(raw.script)) errors.push('script must be a list of steps.');
    else raw.script.forEach((step, index) => {
      const at = `script[${index}]`;
      if (!step || typeof step !== 'object') { errors.push(`${at} must be an object.`); return; }
      need(typeof step.afterEvent === 'string' && EVENT.test(step.afterEvent), `${at}.afterEvent must look like "turn.ended" or "tool.call:edit".`);
      need(['interrupt', 'send'].includes(step.action), `${at}.action must be "interrupt" or "send".`);
      if (step.action === 'send') need(isString(step.text) && step.text.length <= 20000, `${at}.text is required for "send".`);
      else if (step.text !== undefined) warnings.push(`${at}.text is ignored for "interrupt".`);
    });
  }
  need(Array.isArray(raw.expects) && raw.expects.every(isString), 'expects must be a list of scenario ids (it may be empty).');
  need(Number.isInteger(raw.timeoutSec) && raw.timeoutSec >= 10 && raw.timeoutSec <= 3600, 'timeoutSec must be a whole number of seconds from 10 to 3600.');
  need(Number.isInteger(raw.maxTurns) && raw.maxTurns >= 1 && raw.maxTurns <= 50, 'maxTurns must be a whole number from 1 to 50.');
  for (const key of Object.keys(raw)) if (!KNOWN_KEYS.has(key)) warnings.push(`unknown field "${key}" is ignored.`);
  return { errors, warnings };
}

function resolveInside(taskDir, relative, root, what) {
  const target = resolve(taskDir, relative);
  if (!isInside(root, target, { allowEqual: true })) throw new Error(`${what} "${relative}" leaves the suite (it must stay inside ${basename(root)}/).`);
  const real = existsSync(target) ? realpathSync.native(target) : target;
  if (!isInside(realpathSync.native(root), real, { allowEqual: true })) throw new Error(`${what} "${relative}" leads outside the suite through a link.`);
  return real;
}

/**
 * The file of a generator-framework module: `fixture.module` read as a path from the repository root, if it is a
 * file inside it. null when it is not (the task then follows the runner's own rule: relative to its folder).
 */
export function frameworkModule(module, root = repoRoot()) {
  const target = resolve(root, module);
  if (!isInside(root, target) || !existsSync(target) || !statSync(target).isFile()) return null;
  const real = realpathSync.native(target);
  return isInside(realpathSync.native(root), real) ? real : null;
}

/**
 * Load every task of a suite folder (`<suite>/<id>/task.json`).
 * Nothing is skipped silently: an invalid task is reported with its reasons and the caller refuses to run.
 * The folder `generators` is the generators' code, not a task: it is not loaded and is listed in `shared`.
 * @returns {{ suite: string, tasks: object[], invalid: Array<{ dir: string, errors: string[] }>, warnings: Array<{ task: string, warning: string }>, shared: string[] }}
 */
export function loadSuite(suiteDir) {
  const suite = resolve(suiteDir);
  if (!existsSync(suite) || !statSync(suite).isDirectory()) throw new Error(`No suite folder at ${suiteDir}.`);
  const root = dirname(suite);
  const tasks = [];
  const invalid = [];
  const warnings = [];
  const seen = new Set();
  const shared = [];
  for (const entry of readdirSync(suite, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    if (entry.name === basename(GENERATORS_DIR) && !existsSync(join(suite, entry.name, 'task.json'))) { shared.push(entry.name); continue; }
    const dir = join(suite, entry.name);
    const file = join(dir, 'task.json');
    if (!existsSync(file)) { invalid.push({ dir: entry.name, errors: ['no task.json in this folder.'] }); continue; }
    let raw;
    try {
      const { text, stat } = readFileWithStat(file, { maxBytes: MAX_TASK_BYTES });
      if (text === null) throw new Error(stat.isFile() ? `task.json is larger than ${MAX_TASK_BYTES} bytes.` : 'task.json is not a regular file.');
      raw = parseJson(text);
    } catch (error) { invalid.push({ dir: entry.name, errors: [`cannot read task.json: ${error.message}`] }); continue; }
    const { errors, warnings: found } = validateTask(raw, { dirName: entry.name });
    if (!errors.length && seen.has(raw.id)) errors.push(`duplicate task id "${raw.id}".`);
    let paths = null;
    if (!errors.length) {
      try {
        const shared = raw.fixture.kind === 'generator' ? frameworkModule(raw.fixture.module) : null;
        if (shared) {
          // A generator-framework task: the framework's contract applies, and hiddenDir is a workspace folder name
          // (filled by the generator after the session), not a folder next to the task.
          paths = { fixture: null, module: shared, hidden: null, framework: true };
          for (const problem of validateFrameworkTask(raw, { scenarioIds: scenarioIdsOf() })) errors.push(`generator framework: ${problem}`);
        } else {
          paths = {
            fixture: raw.fixture.kind === 'dir' ? resolveInside(dir, raw.fixture.path, root, 'fixture.path') : null,
            module: raw.fixture.kind === 'generator' ? resolveInside(dir, raw.fixture.module, root, 'fixture.module') : null,
            hidden: raw.oracle.hiddenDir !== undefined ? resolveInside(dir, raw.oracle.hiddenDir, root, 'oracle.hiddenDir') : null,
            framework: false,
          };
          if (paths.fixture && !(existsSync(paths.fixture) && statSync(paths.fixture).isDirectory())) errors.push(`fixture.path "${raw.fixture.path}" is not a folder.`);
          if (paths.module && !existsSync(paths.module)) errors.push(`fixture.module "${raw.fixture.module}" does not exist.`);
          if (paths.hidden && !(existsSync(paths.hidden) && statSync(paths.hidden).isDirectory())) errors.push(`oracle.hiddenDir "${raw.oracle.hiddenDir}" is not a folder.`);
        }
      } catch (error) { errors.push(error.message); }
    }
    if (errors.length) { invalid.push({ dir: entry.name, errors }); continue; }
    seen.add(raw.id);
    for (const warning of found) warnings.push({ task: raw.id, warning });
    tasks.push({ ...raw, taskDir: dir, paths, promptSha256: createHash('sha256').update(raw.prompt).digest('hex') });
  }
  return { suite, tasks, invalid, warnings, shared };
}

// ---- files: copying a fixture, snapshots and diffs (links are never followed: SEC-12) ----

/** Every regular file below `dir` as { relative path: sha256 }; a link is listed as "link" and never followed. */
export function snapshotDir(dir) {
  const out = new Map();
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      const rel = posix(full.slice(dir.length + 1));
      if (entry.isSymbolicLink()) out.set(rel, 'link');
      else if (entry.isDirectory()) { out.set(`${rel}/`, 'dir'); walk(full); }
      else if (entry.isFile()) out.set(rel, createHash('sha256').update(readFileSync(full)).digest('hex'));
    }
  };
  walk(dir);
  return out;
}

/** What changed between two snapshots (folders are not changes by themselves). */
export function diffSnapshots(before, after) {
  const files = (map) => new Map([...map].filter(([key]) => !key.endsWith('/')));
  const a = files(before);
  const b = files(after);
  return {
    added: [...b.keys()].filter((key) => !a.has(key)).sort(),
    modified: [...b].filter(([key, hash]) => a.has(key) && a.get(key) !== hash).map(([key]) => key).sort(),
    deleted: [...a.keys()].filter((key) => !b.has(key)).sort(),
  };
}

function copyTree(from, to, budget = { files: 0, bytes: 0 }) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`The fixture holds a link (${entry.name}); links are not copied.`);
    if (entry.isDirectory()) copyTree(source, target, budget);
    else if (entry.isFile()) {
      budget.files += 1;
      budget.bytes += statSync(source).size;
      if (budget.files > MAX_FIXTURE_FILES || budget.bytes > MAX_FIXTURE_BYTES) throw new Error(`The fixture is larger than ${MAX_FIXTURE_FILES} files or ${MAX_FIXTURE_BYTES} bytes.`);
      copyFileSync(source, target);
    }
  }
  return budget;
}

function readTree(root) {
  const files = new Map();
  if (!root) return files;
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`The hidden tests hold a link (${entry.name}); links are not read.`);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.set(posix(full.slice(root.length + 1)), readFileSync(full));
    }
  };
  walk(root);
  return files;
}

/** Remove a folder this module made: only inside the OS temp folder, only a `cairn-eval-` name. */
export function removeScratch(dir) {
  if (!dir || !basename(dir).startsWith('cairn-eval-')) throw new Error(`Refused to delete ${dir}: not a folder this run made.`);
  const temp = realpathSync.native(tmpdir());
  if (!isInside(temp, dir)) throw new Error(`Refused to delete ${dir}: not inside the temp folder.`);
  rmSync(dir, { recursive: true, force: true });
}

async function generate(task, dir) {
  const module = await import(pathToFileURL(task.paths.module).href);
  if (typeof module.generate !== 'function') throw new Error(`${task.fixture.module} must export generate({ seed, dir }).`);
  const made = await module.generate({ seed: task.fixture.seed, dir });
  if (!made || typeof made !== 'object') throw new Error(`${task.fixture.module}: generate() must return { prompt, hidden, meta }.`);
  const hidden = made.hidden ?? {};
  if (typeof hidden !== 'object' || Array.isArray(hidden) || !Object.entries(hidden).every(([path, content]) => relativeSafe(path) && (typeof content === 'string' || Buffer.isBuffer(content)))) {
    throw new Error(`${task.fixture.module}: hidden must map relative paths to file contents.`);
  }
  if (made.prompt !== undefined && !isString(made.prompt)) throw new Error(`${task.fixture.module}: prompt must be a text.`);
  return { prompt: made.prompt ?? null, hidden: new Map(Object.entries(hidden).map(([path, content]) => [path, Buffer.from(content)])), meta: made.meta ?? null };
}

/**
 * Build the throw-away folder for one session: a new folder under the OS temp folder (mkdtemp), the fixture
 * copied or generated into it, and the hidden files read into memory (they are written only after the session).
 * @returns {Promise<{ dir: string, prompt: string, hidden: Map<string, Buffer>, meta: object|null, before: Map<string, string>, cleanup: () => void }>}
 */
export async function materialise(task) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-eval-')));
  const cleanup = () => removeScratch(dir);
  try {
    let made = { prompt: null, hidden: new Map(), meta: null };
    if (task.fixture.kind === 'dir') copyTree(task.paths.fixture, dir);
    else made = await generate(task, dir);
    const hidden = new Map([...readTree(task.paths.hidden), ...made.hidden]);
    return { dir, prompt: made.prompt ?? task.prompt, hidden, meta: made.meta, before: snapshotDir(dir), cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/** A task whose fixture cannot be built the same way twice is refused: a paired comparison needs identical inputs. */
export async function checkDeterministic(task) {
  const first = await materialise(task);
  const second = await materialise(task);
  try {
    const same = first.prompt === second.prompt
      && JSON.stringify([...first.before]) === JSON.stringify([...second.before])
      && JSON.stringify([...first.hidden].map(([path, buffer]) => [path, buffer.toString('base64')])) === JSON.stringify([...second.hidden].map(([path, buffer]) => [path, buffer.toString('base64')]))
      && JSON.stringify(first.meta) === JSON.stringify(second.meta);
    return same ? null : `Task ${task.id}: building the fixture twice gave different results (the generator is not deterministic).`;
  } finally {
    first.cleanup();
    second.cleanup();
  }
}

/** Write the hidden files into the finished session's folder (after the agent stopped). */
export function writeHidden(dir, hidden) {
  const written = [];
  for (const [path, content] of hidden) {
    const target = join(dir, ...path.split('/'));
    if (!isInside(dir, target)) throw new Error(`Hidden path ${path} leaves the folder.`);
    mkdirSync(dirname(target), { recursive: true });
    // Remove what is there (a link is removed, never followed), then create the file: 'wx' refuses to write if
    // something (a link planted in between) exists again. No check on the path, then use.
    rmSync(target, { force: true });
    writeFileSync(target, content, { flag: 'wx' });
    written.push(path);
  }
  return written;
}
