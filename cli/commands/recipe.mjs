import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { readPackFolder } from '../../core/packs.mjs';
import { enabledRecipes, findRecipe, recipesOff } from '../../core/recipes/registry.mjs';
import { replayExamples, runRecipe } from '../../core/recipes/run.mjs';
import { RecipeError } from '../../core/recipes/values.mjs';
import { describeRecipe } from '../../core/recipes/words.mjs';

const USAGE = `Usage: cairn recipe list [--pack <folder>] [--json] [--home <dir>]
       cairn recipe show <name> [--pack <folder>] [--json] [--home <dir>]
       cairn recipe run <name> [<input>=<value>]... [--folder <dir>] [--pack <folder>] [--json] [--home <dir>]
       cairn recipe test [<name>] [--pack <folder>] [--json] [--home <dir>]`;

function options(args) {
  const values = {};
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') values.json = true;
    else if (['--home', '--folder', '--pack'].includes(argument)) {
      const value = args[index += 1];
      if (!value || value.startsWith('--')) throw new RecipeError(`${argument} requires a value`);
      values[argument.slice(2)] = value;
    } else if (argument.startsWith('--')) throw new RecipeError(`Unknown recipe option: ${argument}\n${USAGE}`);
    else positional.push(argument);
  }
  return { values, positional };
}

// The recipes of the packs you enabled, or those of a pack folder you are writing (`--pack`).
function recipesFor({ pack, home }) {
  if (!pack) return enabledRecipes({ home });
  const dir = resolve(pack);
  if (!existsSync(join(dir, 'pack.json'))) throw new RecipeError(`${pack} is not a pack folder (no pack.json).`);
  const record = readPackFolder(dir);
  const problems = [...record.findings.filter(({ severity }) => severity === 'error').map(({ message }) => message), ...(record.artifacts?.problems ?? [])];
  if (problems.length) throw new RecipeError(`The pack cannot be read:\n${problems.map((item) => `  ${item}`).join('\n')}`);
  return record.artifacts.recipes.map((recipe) => ({ ...recipe, pack: record.id }));
}

// `cairn recipe`: tasks packs write as fixed steps, carried out by Cairn without a model (core/recipes/).
export function runRecipeCommand(args) {
  try {
    const { values, positional } = options(args);
    const [command, name, ...rest] = positional;
    if (!['list', 'show', 'run', 'test'].includes(command)) throw new RecipeError(USAGE);
    const off = recipesOff({ home: values.home });
    if (off) throw new RecipeError(off);
    if (command !== 'run' && (rest.length || values.folder)) throw new RecipeError(USAGE);
    const print = (value) => console.log(JSON.stringify({ schema: `cairn.recipe-${command}/1`, ...value }, null, 2));
    const recipes = recipesFor(values);

    if (command === 'list') {
      if (name) throw new RecipeError(USAGE);
      if (values.json) { print({ recipes: recipes.map(describeRecipe) }); return 0; }
      if (!recipes.length) console.log('No enabled pack has a recipe. `cairn pack new <id> --kinds recipes` starts one.');
      for (const recipe of recipes.map(describeRecipe)) console.log(`${recipe.pack}:${recipe.call}\n  ${recipe.description}`);
      return 0;
    }
    if (command === 'test') {
      const chosen = name ? [findRecipe(recipes, name)] : recipes;
      const results = chosen.map((recipe) => ({ recipe: `${recipe.pack}:${recipe.name}`, examples: replayExamples(recipe) }));
      const failed = results.flatMap(({ examples }) => examples).filter(({ ok }) => !ok).length;
      if (values.json) { print({ ok: failed === 0, results }); return failed ? 1 : 0; }
      for (const { recipe, examples } of results) {
        console.log(`${recipe}: ${examples.length ? `${examples.filter(({ ok }) => ok).length} of ${examples.length} examples give the expected answer` : 'no example, so nothing proves it'}`);
        for (const { title, ok, problem } of examples) if (!ok) console.log(`  WRONG  ${title}: ${problem}`);
      }
      if (!results.length) console.log('No recipe to test.');
      return failed ? 1 : 0;
    }
    if (!name) throw new RecipeError(USAGE);
    const recipe = findRecipe(recipes, name);
    if (command === 'show') {
      const about = describeRecipe(recipe);
      if (values.json) { print({ ...about }); return 0; }
      console.log(`${about.pack}:${about.call}\n${about.description}`);
      if (about.inputs.length) console.log(`\nYou give:\n${about.inputs.map((input) => `  ${input.name}  ${input.description} (${[input.type, input.choices?.join(' | '), input.extensions?.join(' '), input.default === undefined ? input.optional && 'optional' : `${input.default} if you leave it out`].filter(Boolean).join(', ')})`).join('\n')}`);
      console.log(`\nCairn then:\n${about.steps.map((step, index) => `  ${index + 1}. ${step}`).join('\n')}\n\n${about.examples ? `${about.examples} example${about.examples > 1 ? 's' : ''} checked: cairn recipe test ${about.name}` : 'No example: nothing proves what it answers.'}`);
      return 0;
    }
    const input = Object.create(null);
    for (const item of rest) {
      const at = item.indexOf('=');
      if (at < 1) throw new RecipeError(`"${item}" must be <input>=<value>`);
      if (item.slice(0, at) in input) throw new RecipeError(`"${item.slice(0, at)}" is given twice`);
      input[item.slice(0, at)] = item.slice(at + 1);
    }
    const run = runRecipe(recipe, { input, folder: values.folder ?? process.cwd() });
    if (values.json) { console.log(JSON.stringify(run, null, 2)); return 0; }
    console.log(run.text);
    // The answer alone goes to stdout; what it comes from goes beside it.
    for (const note of run.notes) console.error(`Note: ${note}`);
    for (const { name: source, file, rows, sha256 } of run.sources) console.error(`From ${file ?? source}: ${rows ?? 0} rows, sha256 ${sha256.slice(0, 12)}`);
    return 0;
  } catch (error) {
    if (!(error instanceof RecipeError)) throw error;
    console.error(error.message);
    return 1;
  }
}
