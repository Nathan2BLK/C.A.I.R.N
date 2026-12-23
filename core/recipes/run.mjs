// Runs one recipe: checks what the caller gave, opens the files it names, and has a separate thread carry out the
// steps under a time and memory limit. Reads only; nothing is written and nothing from the pack is executed.
import { createHash } from 'node:crypto';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
import { isRiskyFile } from '../brain/sync.mjs';
import { readFileWithStat } from '../fs/json.mjs';
import { envCairnHome } from '../install/state.mjs';
import { protectedPath } from '../security/edit-scope.mjs';
import { isInside, realPathOf } from '../security/real-path.mjs';
import { RecipeError, cellText } from './values.mjs';
import { inputProblem, recipeFile } from './model.mjs';

export const RUN_SCHEMA = 'cairn.recipe-run/1';
export const RUN_LIMITS = Object.freeze({ fileBytes: 20 * 1024 * 1024, timeoutMs: 10_000, memoryMb: 512, textChars: 24_000 });
const fail = (message) => { throw new RecipeError(message); };

function readText(path, label) {
  let read;
  try { read = readFileWithStat(path, { maxBytes: RUN_LIMITS.fileBytes }); } catch (error) { fail(`${label} cannot be read (${error.code ?? 'error'}).`); }
  if (read.text === null) fail(read.stat.isFile() ? `${label} is over ${RUN_LIMITS.fileBytes / 1024 / 1024} MB.` : `${label} is not a file.`);
  if (read.text.includes('\0')) fail(`${label} is not a text file (UTF-8 is expected).`);
  // A file in another encoding would give wrong letters, so wrong groups: better to stop.
  if (read.text.includes('\uFFFD')) fail(`${label} is not in UTF-8. Save it again as UTF-8 (in Excel: "CSV UTF-8").`);
  return read.text;
}

// Folders that hold keys, wherever they are.
const KEY_FOLDERS = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.gcloud', '.password-store']);
const GCLOUD = /(^|\/)(\.config|roaming)\/gcloud(\/|$)/;
// Folders of Cairn and of the AI tools: settings, sign-ins, histories. Only the copies of a project kept there are work folders.
const TOOL_FOLDERS = new Set(['.cairn', '.claude', '.codex', '.copilot', '.cursor', '.gemini', '.kiro']);
const COPIES = /^(worktrees|workspace\/copies)\/[^/]+/;
const partsOf = (path) => path.toLowerCase().split(/[\\/]/).filter(Boolean);

const holdsKeys = (parts) => parts.some((part) => KEY_FOLDERS.has(part)) || GCLOUD.test(parts.join('/'));

/** Whether a real path stands in a folder of keys, of git's own files or of a tool's settings. */
function closedFolder(real, cairnFolder) {
  const parts = partsOf(real);
  if (holdsKeys(parts) || parts.some((part, index) => part === '.git' || (TOOL_FOLDERS.has(part) && !COPIES.test(parts.slice(index + 1).join('/'))))) return true;
  return Boolean(cairnFolder) && isInside(cairnFolder, real, { allowEqual: true }) && !COPIES.test(partsOf(relative(cairnFolder, real)).join('/'));
}

/**
 * The real path of a file the caller names, which must be inside `folder` once links are followed. The home folder,
 * a folder above it and folders of keys or tool settings are not work folders, and keys, .env files and tool settings are never read.
 */
export function openable(folder, name, extensions, { home = homedir(), cairnFolder = envCairnHome(), examples = false } = {}) {
  const root = realPathOf(folder);
  const label = `The file "${String(name).slice(0, 120)}"`;
  if (!root) fail('The work folder cannot be read.');
  const realHome = realPathOf(home);
  if (resolve(root, '..') === root || (realHome && isInside(root, realHome, { allowEqual: true }))) fail('A recipe reads files of a work folder, and this is your home folder, a folder above it or the root of a disk. Start from the folder that holds the files.');
  // The examples of a pack Cairn installed stand in Cairn's own folder, and are read from there.
  if (!examples && closedFolder(root, cairnFolder && realPathOf(cairnFolder))) fail('A recipe reads files of a work folder, and this one holds keys or settings.');
  const real = realPathOf(isAbsolute(name) ? name : join(root, name));
  if (!real || !isInside(root, real)) fail(`${label} is not inside the work folder.`);
  const inside = relative(root, real).split(sep).join('/');
  // package.json is only protected against edits: reading it is harmless and useful.
  if (protectedPath(inside.replace(/(^|\/)package\.json$/i, '$1package')) || isRiskyFile(inside) || /\.env(rc)?(\.|$)/i.test(basename(real)) || holdsKeys(partsOf(inside))) fail(`${label} may hold keys or settings, so recipes do not read it.`);
  if (!extensions.some((extension) => real.toLowerCase().endsWith(extension))) fail(`${label} must end with ${extensions.join(' or ')}.`);
  return real;
}

/** The values a recipe gets, or a RecipeError that says what to give. */
function checkedInputs(recipe, given) {
  if (!given || typeof given !== 'object' || Array.isArray(given)) fail('The input must be an object.');
  const usage = () => Object.entries(recipe.input).map(([name, input]) => `${name} (${input.type}${input.optional || input.default !== undefined ? ', optional' : ''}): ${input.description}`).join('; ') || 'none';
  for (const name of Object.keys(given)) if (!Object.hasOwn(recipe.input, name)) fail(`${recipe.name} has no input "${String(name).slice(0, 40)}". Its inputs: ${usage()}`);
  const inputs = {};
  for (const [name, input] of Object.entries(recipe.input)) {
    const value = Object.hasOwn(given, name) && given[name] !== null && given[name] !== '' ? given[name] : input.default;
    if (value === undefined) { if (input.optional) continue; fail(`${recipe.name} needs "${name}". Its inputs: ${usage()}`); }
    const problem = inputProblem(input, value);
    if (problem) fail(`The input "${name}" ${problem}.`);
    inputs[name] = input.type === 'number' || input.type === 'boolean' ? String(value).trim() : value;
  }
  return inputs;
}

// The steps run in a thread while this one waits, so callers stay synchronous and a slow step has a hard end.
function inThread(recipe, values, timeoutMs) {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
    workerData: { port: port2, signal, recipe, values }, transferList: [port2], env: {}, execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: RUN_LIMITS.memoryMb },
  });
  worker.on('error', () => {});
  worker.unref();
  try {
    Atomics.wait(signal, 0, 0, timeoutMs);
    const message = receiveMessageOnPort(port1)?.message;
    if (!message) fail(`${recipe.name} was stopped: it took more than ${timeoutMs / 1000} seconds or too much memory.`);
    if (!message.ok) { if (message.known) fail(message.message); throw new Error(message.message); }
    return message.result;
  } finally {
    port1.close();
    worker.terminate();
  }
}

/**
 * Runs `recipe` (core/recipes/model.mjs readPackRecipes) with `input`, reading files inside `folder`.
 * @returns {{schema, recipe, pack?, text, count, shown, columns, rows, notes, sources: Array<{name, file?, rows?, sha256}>}}
 *   `sources` says exactly what the answer comes from: each file, how many rows, and its content hash
 */
export function runRecipe(recipe, { input = {}, folder = process.cwd(), home, timeoutMs = RUN_LIMITS.timeoutMs, inExample = false } = {}) {
  const inputs = checkedInputs(recipe, input);
  const sources = {};
  const data = {};
  const used = [];
  for (const step of recipe.steps) {
    if (step.do !== 'read') continue;
    const name = step.from ?? step.data;
    if (Object.hasOwn(step.from === undefined ? data : sources, name)) continue;
    let text;
    let file;
    if (step.from === undefined) { text = readText(recipeFile(recipe.folder, step.data) ?? fail(`The recipe's file "${step.data}" is not inside the recipes folder.`), `The recipe's file "${step.data}"`); data[name] = text; file = step.data; } else {
      if (inputs[name] === undefined) continue;
      if (recipe.input[name].type === 'file') {
        file = inputs[name];
        text = readText(inExample ? openable(recipe.folder, file, recipe.input[name].extensions, { home: '', examples: true }) : openable(folder, file, recipe.input[name].extensions, { home }), `The file "${file}"`);
      } else text = inputs[name];
      sources[name] = text;
    }
    used.push({ name, ...(file ? { file } : {}), sha256: createHash('sha256').update(text).digest('hex') });
  }
  const { read, ...result } = inThread({ name: recipe.name, steps: recipe.steps, output: recipe.output }, { inputs, sources, data }, timeoutMs);
  if (result.text.length > RUN_LIMITS.textChars) result.text = `${result.text.slice(0, RUN_LIMITS.textChars)}\n\nCut at ${RUN_LIMITS.textChars} characters: ask for less.`;
  for (const source of used) { const found = read.find(({ name }) => name === source.name); if (found) source.rows = found.rows; }
  return { schema: RUN_SCHEMA, recipe: recipe.name, ...(recipe.pack ? { pack: recipe.pack } : {}), ...result, sources: used };
}

/** What differs between a run and what its example expects, or null. */
function difference(expect, run, error) {
  if (expect.fails !== undefined) return error ? (error.message.includes(expect.fails) ? null : `it stopped with "${error.message}" instead of "${expect.fails}"`) : `it gave an answer instead of stopping with "${expect.fails}"`;
  if (error) return `it stopped: ${error.message}`;
  if (expect.count !== undefined && run.count !== expect.count) return `${run.count} rows instead of ${expect.count}`;
  if (expect.text !== undefined && run.text !== expect.text) return `the text is ${JSON.stringify(run.text.slice(0, 300))} instead of ${JSON.stringify(String(expect.text).slice(0, 300))}`;
  if (expect.rows !== undefined) {
    const plain = (rows) => JSON.stringify((Array.isArray(rows) ? rows : []).map((row) => Object.fromEntries(Object.entries(row ?? {}).map(([name, value]) => [name, cellText(value)]).sort(([a], [b]) => (a < b ? -1 : 1)))));
    if (plain(run.rows) !== plain(expect.rows)) return `the rows are ${plain(run.rows).slice(0, 300)} instead of ${plain(expect.rows).slice(0, 300)}`;
  }
  return null;
}

/**
 * Replays the examples of a recipe: `[{ title, ok, problem? }]`. Files are read from the recipes folder. An example
 * is small, so it gets 3 seconds: a pack cannot hold `cairn pack add` for long.
 */
export function replayExamples(recipe, { timeoutMs = 3000 } = {}) {
  return recipe.examples.map((example, index) => {
    let run;
    let error;
    try { run = runRecipe(recipe, { input: example.input ?? {}, inExample: true, timeoutMs }); } catch (cause) { error = cause; }
    const problem = difference(example.expect, run, error);
    return { title: example.title ?? `example ${index + 1}`, ok: !problem, ...(problem ? { problem } : {}) };
  });
}
