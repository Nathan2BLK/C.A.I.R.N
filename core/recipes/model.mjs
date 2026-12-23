// The recipe format (`cairn.recipe/1`, docs/SPEC.md "Recipes"): a task written once as fixed steps, which Cairn
// carries out itself. No model takes part and no code from the pack runs: a step is one word from the list below
// with its settings, so the same input always gives the same answer.
//
// This module only reads and checks the format. core/recipes/steps.mjs carries the steps out.
import { join } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { parseJson, readFileWithStat } from '../fs/json.mjs';
import { ARTIFACT_NAME, MAX_ARTIFACT_NAME } from '../spec/ids.mjs';
import { unsafeKey } from '../security/safe-keys.mjs';
import { isInsideReal, realPathOf, relativeProblem } from '../security/real-path.mjs';

export const RECIPE_SCHEMA = 'cairn.recipe/1';
export const LIMITS = Object.freeze({ fileBytes: 64 * 1024, recipes: 50, steps: 30, inputs: 12, examples: 20, pattern: 300, outputRows: 500 });
export const INPUT_TYPES = Object.freeze(['text', 'number', 'date', 'boolean', 'choice', 'file']);
export const READ_FORMATS = Object.freeze(['csv', 'json', 'jsonl', 'lines']);
export const CONDITIONS = Object.freeze(['=', '!=', '>', '>=', '<', '<=', 'contains', 'starts with', 'ends with', 'matches', 'in', 'empty', 'not empty']);
export const CALCULATIONS = Object.freeze(['add', 'subtract', 'multiply', 'divide', 'days between']);
export const OUTPUTS = Object.freeze(['table', 'csv', 'json', 'text']);

// Kinds of file that hold keys or settings: a recipe can never ask for one (core/recipes/run.mjs refuses them by name too).
export const CLOSED_EXTENSIONS = Object.freeze(['.env', '.envrc', '.pem', '.key', '.p12', '.pfx', '.kdbx', '.age']);

const NAME = /^[a-z][a-z0-9_]{0,31}$/;
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const isText = (value, max = 200) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
const isField = (value) => isText(value, 100) && !unsafeKey(value);
const isFields = (value) => Array.isArray(value) && value.length > 0 && value.length <= 50 && value.every(isField);
const isCount = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;
const isPlaces = (value) => Number.isInteger(value) && value >= 0 && value <= 12;

/** Why `pattern` cannot be used, or null. */
export function patternProblem(pattern) {
  if (!isText(pattern, LIMITS.pattern)) return `a pattern is a text of at most ${LIMITS.pattern} characters`;
  try { new RegExp(pattern, 'u'); return null; } catch (error) { return `the pattern is not valid: ${String(error.message).slice(0, 120)}`; }
}
export const groupsOf = (pattern) => [...pattern.matchAll(/\(\?<([A-Za-z_$][\w$]*)>/g)].map((match) => match[1]);

/** A list of the problems of one recipe, each a plain sentence (empty when it is valid). */
export function recipeProblems(value, { fileExists = () => true } = {}) {
  if (!isObject(value)) return ['it must be a JSON object'];
  const problems = [];
  const say = (message) => { problems.push(message); };
  const only = (object, allowed, where) => { for (const key of Object.keys(object)) if (!allowed.includes(key) && !key.startsWith('x-')) say(`${where} has an unknown field "${key}"`); };

  if (value.schema !== RECIPE_SCHEMA) say(`"schema" must be "${RECIPE_SCHEMA}"`);
  if (typeof value.name !== 'string' || !ARTIFACT_NAME.test(value.name) || value.name.length > MAX_ARTIFACT_NAME) say('"name" must be lower case words joined by dashes');
  if (!isText(value.description, 300)) say('"description" must say in at most 300 characters what the recipe answers and when to use it');
  // These words stand in the description of an MCP tool, so a character nobody sees could speak to the model alone.
  if (/[\p{Cf}\p{Co}\p{Cn}]/u.test(JSON.stringify([value.description, value.input, value.output]) ?? '')) say('a text holds hidden characters');
  only(value, ['schema', 'name', 'description', 'input', 'steps', 'output', 'examples'], 'the recipe');

  // Inputs
  const inputs = value.input ?? {};
  if (!isObject(inputs)) { say('"input" must be an object'); return problems; }
  if (Object.keys(inputs).length > LIMITS.inputs) say(`at most ${LIMITS.inputs} inputs`);
  for (const [name, input] of Object.entries(inputs)) {
    const where = `input "${name}"`;
    if (!NAME.test(name)) say(`${where}: a name is lower case letters, digits and "_"`);
    if (!isObject(input)) { say(`${where} must be an object`); continue; }
    only(input, ['type', 'description', 'optional', 'default', 'min', 'max', 'choices', 'extensions'], where);
    if (!INPUT_TYPES.includes(input.type)) { say(`${where}: "type" must be one of ${INPUT_TYPES.join(', ')}`); continue; }
    if (!isText(input.description)) say(`${where} needs a "description"`);
    if (input.optional !== undefined && typeof input.optional !== 'boolean') say(`${where}: "optional" is true or false`);
    if (input.type === 'choice' && !(Array.isArray(input.choices) && input.choices.length > 0 && input.choices.length <= 50 && input.choices.every((item) => isText(item, 100)))) say(`${where}: "choices" must list its values`);
    if (input.type === 'file' && !(Array.isArray(input.extensions) && input.extensions.length > 0 && input.extensions.every((item) => typeof item === 'string' && /^\.[a-z0-9]{1,12}$/.test(item)))) say(`${where}: "extensions" must list the kinds of file it takes, such as [".csv"]`);
    else if (input.type === 'file') for (const item of input.extensions) if (CLOSED_EXTENSIONS.includes(item)) say(`${where}: ${item} files hold keys or settings, so a recipe cannot read them`);
    for (const bound of ['min', 'max']) if (input[bound] !== undefined && (input.type !== 'number' || typeof input[bound] !== 'number')) say(`${where}: "${bound}" is a number, for a number input`);
    if (input.default !== undefined) {
      if (input.type === 'file') say(`${where}: a file has no default`);
      else { const problem = inputProblem(input, input.default); if (problem) say(`${where}: the default ${problem}`); }
    }
  }

  const known = (name, types, where) => {
    if (typeof name !== 'string' || !Object.hasOwn(inputs, name)) { say(`${where} names the input "${name}", which does not exist`); return false; }
    if (types && !types.includes(inputs[name]?.type)) { say(`${where} needs an input of type ${types.join(' or ')}, but "${name}" is ${inputs[name]?.type}`); return false; }
    return true;
  };
  // A setting is a plain value or { "input": "<name>" }. Never a text with holes: nothing the caller types can change a step.
  const setting = (item, where, types) => {
    if (isObject(item)) { if (Object.keys(item).length !== 1 || !('input' in item)) say(`${where} must be a value or {"input": "<name>"}`); else known(item.input, types, where); return; }
    if (!['string', 'number', 'boolean'].includes(typeof item)) say(`${where} must be a text, a number or {"input": "<name>"}`);
  };

  // Steps
  const saved = new Set();
  if (!Array.isArray(value.steps) || value.steps.length === 0) { say('"steps" must list at least one step'); return problems; }
  if (value.steps.length > LIMITS.steps) say(`at most ${LIMITS.steps} steps`);
  value.steps.slice(0, LIMITS.steps).forEach((step, index) => {
    const where = `step ${index + 1}`;
    if (!isObject(step)) { say(`${where} must be an object`); return; }
    const check = Object.hasOwn(STEP_CHECKS, String(step.do)) ? STEP_CHECKS[step.do] : null;
    if (!check) { say(`${where}: "do" must be one of ${STEPS.join(', ')}`); return; }
    if (index === 0 && step.do !== 'read') say('the first step must be "read"');
    const allowed = check(step, `${where} (${step.do})`, { say, setting, known, saved, fileExists });
    only(step, ['do', 'use', 'save', ...allowed], where);
    if (step.use !== undefined && (step.do === 'read' || !saved.has(step.use))) say(`${where}: "use" must name a result saved by an earlier step`);
    if (step.save !== undefined) { if (typeof step.save === 'string' && NAME.test(step.save)) saved.add(step.save); else say(`${where}: "save" is a short lower case name`); }
  });

  // Output
  const output = value.output ?? {};
  if (!isObject(output)) say('"output" must be an object');
  else {
    only(output, ['as', 'text', 'empty', 'limit'], '"output"');
    if (output.as !== undefined && !OUTPUTS.includes(output.as)) say(`output "as" must be one of ${OUTPUTS.join(', ')}`);
    for (const key of ['text', 'empty']) {
      if (output[key] === undefined) continue;
      if (!isText(output[key], 1000)) { say(`output "${key}" must be a text`); continue; }
      for (const [, hole] of output[key].matchAll(/\{([^{}]*)\}/g)) {
        if (hole.startsWith('input.')) known(hole.slice(6), null, `output "${key}"`);
        else if (hole !== 'count' && !/^row\..+/.test(hole)) say(`output "${key}": {${hole}} is not one of {count}, {input.<name>} and {row.<column>}`);
      }
    }
    if (output.as === 'text' && !output.text) say('output "as": "text" needs a "text"');
    if (output.limit !== undefined && !isCount(output.limit, LIMITS.outputRows)) say(`output "limit" is from 1 to ${LIMITS.outputRows}`);
  }

  // Examples
  if (value.examples !== undefined) {
    if (!Array.isArray(value.examples) || value.examples.length > LIMITS.examples) say(`"examples" must be a list of at most ${LIMITS.examples}`);
    else value.examples.forEach((example, index) => {
      const where = `example ${index + 1}`;
      if (!isObject(example)) { say(`${where} must be an object`); return; }
      only(example, ['title', 'input', 'expect'], where);
      if (example.input !== undefined && !isObject(example.input)) say(`${where}: "input" must be an object`);
      for (const [name, item] of Object.entries(isObject(example.input) ? example.input : {})) {
        if (inputs[name]?.type === 'file' && (relativeProblem(item) || !fileExists(item))) say(`${where}: the file "${String(item).slice(0, 80)}" is not in the recipes folder`);
      }
      const expect = example.expect;
      if (!isObject(expect) || !['text', 'rows', 'count', 'fails'].some((key) => expect[key] !== undefined)) say(`${where}: "expect" must give "text", "rows", "count" or "fails"`);
      else only(expect, ['text', 'rows', 'count', 'fails'], `${where} "expect"`);
    });
  }
  return problems;
}

const conditions = (step, where, { say, setting }) => {
  if (!Array.isArray(step.where) || step.where.length === 0 || step.where.length > 10) { say(`${where}: "where" must list 1 to 10 conditions`); return; }
  for (const item of step.where) {
    if (!isObject(item) || !isField(item.field)) { say(`${where}: each condition needs a "field"`); continue; }
    if (!CONDITIONS.includes(item.is)) { say(`${where}: "is" must be one of ${CONDITIONS.join(', ')}`); continue; }
    for (const key of Object.keys(item)) if (!['field', 'is', 'value'].includes(key)) say(`${where}: a condition has an unknown field "${key}"`);
    if (item.is.endsWith('empty')) { if (item.value !== undefined) say(`${where}: "${item.is}" takes no value`); }
    else if (item.is === 'in') { if (!Array.isArray(item.value) || !item.value.length || item.value.length > 100 || !item.value.every((entry) => ['string', 'number'].includes(typeof entry))) say(`${where}: "in" needs a list of values`); }
    // A pattern is always written in the recipe: one typed by the caller could make the step hang or match anything.
    else if (item.is === 'matches') { const problem = patternProblem(item.value); if (problem) say(`${where}: ${problem}`); }
    else setting(item.value, `${where}: "value"`);
  }
};

// One check per step. Each returns the settings the step takes.
const STEP_CHECKS = {
  read(step, where, { say, known, fileExists }) {
    if ((step.from === undefined) === (step.data === undefined)) say(`${where} needs "from" (an input) or "data" (a file of the recipes folder)`);
    else if (step.from !== undefined) known(step.from, ['file', 'text'], where);
    else if (relativeProblem(step.data)) say(`${where}: "data" ${relativeProblem(step.data)}`);
    else if (!fileExists(step.data)) say(`${where}: the file "${step.data}" is not in the recipes folder`);
    if (!READ_FORMATS.includes(step.as)) say(`${where}: "as" must be one of ${READ_FORMATS.join(', ')}`);
    if (step.delimiter !== undefined && (step.as !== 'csv' || typeof step.delimiter !== 'string' || !/^[,;|\t]$/.test(step.delimiter))) say(`${where}: "delimiter" is , ; | or a tab, for csv`);
    if (step.decimal !== undefined && (step.as !== 'csv' || ![',', '.'].includes(step.decimal))) say(`${where}: "decimal" is "." or ",", for csv`);
    if (step.at !== undefined && (step.as !== 'json' || !isText(step.at))) say(`${where}: "at" is a path such as "data.items", for json`);
    return ['from', 'data', 'as', 'delimiter', 'decimal', 'at'];
  },
  match(step, where, { say }) {
    const problem = patternProblem(step.pattern);
    if (problem) say(`${where}: ${problem}`);
    else if (!groupsOf(step.pattern).length) say(`${where}: the pattern must name what it takes, such as (?<code>\\d+)`);
    else if (groupsOf(step.pattern).some(unsafeKey)) say(`${where}: a group name is refused`);
    if (step.field !== undefined && !isField(step.field)) say(`${where}: "field" is a column name`);
    return ['pattern', 'field'];
  },
  keep(step, where, tools) { conditions(step, where, tools); return ['where']; },
  drop(step, where, tools) { conditions(step, where, tools); return ['where']; },
  calculate(step, where, { say, setting }) {
    if (!isField(step.field)) say(`${where}: "field" names the new column`);
    if (!CALCULATIONS.includes(step.op)) say(`${where}: "op" must be one of ${CALCULATIONS.join(', ')}`);
    const least = 2;
    if (!Array.isArray(step.of) || step.of.length < least || step.of.length > (['add', 'multiply'].includes(step.op) ? 20 : 2)) say(`${where}: "of" must list ${['add', 'multiply'].includes(step.op) ? '2 to 20' : '2'} columns or numbers`);
    else for (const item of step.of) if (typeof item === 'string') { if (!isField(item)) say(`${where}: "of" has an empty name`); } else setting(item, `${where}: "of"`, step.op === 'days between' ? ['date'] : ['number']);
    if (step.round !== undefined && !isPlaces(step.round)) say(`${where}: "round" is from 0 to 12`);
    return ['field', 'op', 'of', 'round'];
  },
  lookup(step, where, { say, saved }) {
    if (!saved.has(step.in)) say(`${where}: "in" must name a result saved by an earlier step`);
    if (!isFields(step.on)) say(`${where}: "on" must list the columns that both sides share`);
    if (!isFields(step.take)) say(`${where}: "take" must list the columns to bring`);
    if (step.missing !== undefined && !['fail', 'keep', 'drop'].includes(step.missing)) say(`${where}: "missing" is fail, keep or drop`);
    return ['in', 'on', 'take', 'missing'];
  },
  group(step, where, { say }) {
    if (step.by !== undefined && !isFields(step.by)) say(`${where}: "by" must list columns (leave it out for one total)`);
    if (step.count !== undefined && !isField(step.count)) say(`${where}: "count" names the column that holds the count`);
    const kinds = ['sum', 'average', 'min', 'max'];
    for (const kind of kinds) if (step[kind] !== undefined && !(isObject(step[kind]) && Object.keys(step[kind]).length > 0 && Object.entries(step[kind]).every(([name, field]) => isField(name) && isField(field)))) say(`${where}: "${kind}" gives new columns their source, such as {"total": "amount"}`);
    if (step.count === undefined && kinds.every((kind) => step[kind] === undefined)) say(`${where} needs "count", "sum", "average", "min" or "max"`);
    if (step.round !== undefined && !isPlaces(step.round)) say(`${where}: "round" is from 0 to 12`);
    const names = [...(Array.isArray(step.by) ? step.by : []), ...(step.count === undefined ? [] : [step.count]), ...kinds.flatMap((kind) => (isObject(step[kind]) ? Object.keys(step[kind]) : []))];
    if (new Set(names).size !== names.length) say(`${where} makes two columns with the same name`);
    return ['by', 'count', ...kinds, 'round'];
  },
  compare(step, where, { say, saved }) {
    if (!saved.has(step.with)) say(`${where}: "with" must name a result saved by an earlier step (the older one)`);
    if (!isFields(step.on)) say(`${where}: "on" must list the columns that identify a row`);
    if (step.fields !== undefined && !isFields(step.fields)) say(`${where}: "fields" must list the columns to compare`);
    return ['with', 'on', 'fields'];
  },
  unique(step, where, { say }) { if (step.by !== undefined && !isFields(step.by)) say(`${where}: "by" must list columns`); return ['by']; },
  sort(step, where, { say }) {
    if (!isFields(step.by)) say(`${where}: "by" must list columns`);
    if (step.order !== undefined && !['up', 'down'].includes(step.order)) say(`${where}: "order" is up or down`);
    return ['by', 'order'];
  },
  first(step, where, { say, setting }) { if (isObject(step.count)) setting(step.count, `${where}: "count"`, ['number']); else if (!isCount(step.count, 100_000)) say(`${where}: "count" is a whole number from 1`); return ['count']; },
  columns(step, where, { say }) {
    if (!isFields(step.keep)) say(`${where}: "keep" must list the columns to show`);
    if (step.rename !== undefined && !(isObject(step.rename) && Object.entries(step.rename).every(([from, to]) => Array.isArray(step.keep) && step.keep.includes(from) && isField(to)))) say(`${where}: "rename" gives kept columns a new name`);
    return ['keep', 'rename'];
  },
};
export const STEPS = Object.freeze(Object.keys(STEP_CHECKS));

/** What is wrong with `value` for `input`, as the end of a sentence, or null. */
export function inputProblem(input, value) {
  if (input.type === 'number') {
    const number = typeof value === 'number' ? value : typeof value === 'string' && /^[+-]?\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
    if (!Number.isFinite(number)) return 'must be a number';
    if (input.min !== undefined && number < input.min) return `must be at least ${input.min}`;
    if (input.max !== undefined && number > input.max) return `must be at most ${input.max}`;
    return null;
  }
  if (input.type === 'boolean') return typeof value === 'boolean' || value === 'true' || value === 'false' ? null : 'must be true or false';
  if (typeof value !== 'string' || !value.trim()) return 'must be a text';
  if (input.type === 'choice') return input.choices.includes(value) ? null : `must be one of ${input.choices.join(', ')}`;
  if (input.type === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? null : 'must be a date such as 2026-01-31';
  if (input.type === 'text' && value.length > 200_000) return 'is too long: 200,000 characters at most';
  return null;
}

/** `late-orders(file, days?)`: how a recipe is called, in a few words. */
export const signatureOf = (recipe) => `${recipe.name}(${Object.entries(recipe.input ?? {}).map(([name, input]) => `${name}${input.optional || input.default !== undefined ? '?' : ''}`).join(', ')})`;

/** The real path of `name`, a file of the recipes folder `folder`, or null when it is missing or a link leads out of it. */
export function recipeFile(folder, name) {
  if (relativeProblem(name) || !existsSync(join(folder, name)) || !isInsideReal(folder, join(folder, name))) return null;
  return realPathOf(join(folder, name));
}

/** Whether a recipe reads files the caller names. */
export const readsFiles = (recipe) => Object.values(recipe.input ?? {}).some((input) => input.type === 'file');

/**
 * The recipes of a pack folder (`contributes.recipes`, a folder of `*.json`; data files go in subfolders).
 * @returns {{recipes: object[], problems: string[]}} a recipe with a problem is left out and named
 */
export function readPackRecipes(dir, path) {
  if (typeof path !== 'string') return { recipes: [], problems: [] };
  const root = join(dir, path);
  const problems = [];
  const recipes = [];
  if (existsSync(root) && !isInsideReal(dir, root, { allowEqual: true })) return { recipes, problems: [`recipes folder ${path} is a link that leads outside the pack`] };
  let names;
  try { names = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.json')).map(({ name }) => name).sort(); } catch { return { recipes, problems: [`recipes folder ${path} cannot be read`] }; }
  if (names.length > LIMITS.recipes) problems.push(`${path} holds ${names.length} recipes; the limit is ${LIMITS.recipes}`);
  for (const file of names.slice(0, LIMITS.recipes)) {
    const label = `recipe ${path}${file}`;
    let value;
    try {
      const { text } = readFileWithStat(join(root, file), { maxBytes: LIMITS.fileBytes });
      if (text === null) { problems.push(`${label} is over ${LIMITS.fileBytes / 1024} KB`); continue; }
      value = parseJson(text);
    } catch (error) { problems.push(`${label} cannot be read: ${String(error.message).slice(0, 120)}`); continue; }
    const found = recipeProblems(value, { fileExists: (item) => recipeFile(root, item) !== null });
    if (found.length) { problems.push(`${label}: ${found.join('; ')}`); continue; }
    if (`${value.name}.json` !== file) { problems.push(`${label}: its name is "${value.name}", so the file must be ${value.name}.json`); continue; }
    recipes.push({ ...value, input: value.input ?? {}, output: value.output ?? {}, examples: value.examples ?? [], folder: root, file: `${path}${file}` });
  }
  return { recipes, problems };
}
