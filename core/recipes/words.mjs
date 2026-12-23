// What a recipe does, step by step, in plain sentences: read by `cairn recipe show` and the pack's page, so a person
// can check a recipe without knowing its format.
import { signatureOf } from './model.mjs';

const list = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items.join(''));
const plain = (value) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? `the "${value.input}" you give` : Array.isArray(value) ? `one of ${value.join(', ')}` : String(value));
const IS = { '=': 'is', '!=': 'is not', '>': 'is above', '>=': 'is at least', '<': 'is below', '<=': 'is at most', in: 'is', matches: 'matches', empty: 'is empty', 'not empty': 'is not empty' };
const condition = ({ field, is, value }) => [field, IS[is] ?? is, ...(value === undefined ? [] : [plain(value)])].join(' ');
const FORMAT = { csv: 'a CSV table', json: 'JSON', jsonl: 'one JSON object per line', lines: 'lines of text' };

const WORDS = {
  read: (step) => `Read ${step.from ? `the "${step.from}" you give` : `${step.data}, a file of the pack`}, as ${FORMAT[step.as]}${step.at ? `, at ${step.at}` : ''}`,
  match: (step) => `In ${step.field ?? 'text'}, keep what matches ${step.pattern} and take its named parts`,
  keep: (step) => `Keep the rows where ${step.where.map(condition).join(' and ')}`,
  drop: (step) => `Leave out the rows where ${step.where.map(condition).join(' and ')}`,
  calculate: (step) => `Work out ${step.field}: ${{ add: 'the sum of', subtract: 'the first minus the second of', multiply: 'the product of', divide: 'the first divided by the second of', 'days between': 'the days between' }[step.op]} ${list(step.of.map(plain))}${step.round === undefined ? '' : `, rounded to ${step.round} decimals`}`,
  lookup: (step) => `Find ${list(step.take)} in "${step.in}" by ${list(step.on)}${{ keep: ' (left empty when missing)', drop: ' (rows not found are left out)' }[step.missing] ?? ' (stop when one is missing)'}`,
  group: (step) => {
    const parts = [...(step.count === undefined ? [] : [`count the rows (${step.count})`]),
      ...[['sum', 'add up'], ['average', 'average'], ['min', 'take the lowest'], ['max', 'take the highest']].flatMap(([kind, word]) => Object.entries(step[kind] ?? {}).map(([name, field]) => `${word} ${field} (${name})`))];
    return `${step.by ? `For each ${list(step.by)}` : 'Over all rows'}, ${list(parts)}`;
  },
  compare: (step) => `Compare with "${step.with}", row by row on ${list(step.on)}: what was added, removed or changed${step.fields ? ` in ${list(step.fields)}` : ''}`,
  unique: (step) => `Keep one row for each ${step.by ? list(step.by) : 'different row'}`,
  sort: (step) => `Sort by ${list(step.by)}, ${step.order === 'down' ? 'highest first' : 'lowest first'}`,
  first: (step) => `Keep the first ${plain(step.count)} rows`,
  columns: (step) => `Show ${list(step.keep.map((name) => (step.rename?.[name] ? `${name} as ${step.rename[name]}` : name)))}`,
};

/** The steps of a recipe, one sentence each. */
export const stepsInWords = (recipe) => recipe.steps.map((step) => `${step.use === undefined ? '' : `From "${step.use}": `}${WORDS[step.do](step)}${step.save === undefined ? '' : ` (kept as "${step.save}")`}`);

/** A recipe as data for the screens and `--json`. */
export const describeRecipe = (recipe) => ({
  name: recipe.name, ...(recipe.pack ? { pack: recipe.pack } : {}), description: recipe.description, call: signatureOf(recipe),
  inputs: Object.entries(recipe.input).map(([name, input]) => ({
    name, type: input.type, description: input.description, optional: Boolean(input.optional || input.default !== undefined),
    ...(input.default === undefined ? {} : { default: input.default }), ...(input.choices ? { choices: input.choices } : {}), ...(input.extensions ? { extensions: input.extensions } : {}),
  })),
  steps: stepsInWords(recipe), examples: recipe.examples.length,
});
