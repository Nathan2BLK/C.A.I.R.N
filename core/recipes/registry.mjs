// Which recipes this person can run: those of the packs they enabled.
import { enabledPackNames, resolvePackSet } from '../packs.mjs';
import { RecipeError } from './values.mjs';
import { signatureOf } from './model.mjs';

/** The recipes of the enabled packs, each with its `pack`, in pack order. */
export function enabledRecipes({ home } = {}) {
  const resolved = resolvePackSet(enabledPackNames({ home }), { home });
  return resolved.loaded.flatMap((id) => (resolved.records.get(id)?.artifacts?.recipes ?? []).map((recipe) => ({ ...recipe, pack: id })));
}

/** The recipe called `name`, or `<pack>:<name>` when two packs use the same name. */
export function findRecipe(recipes, name) {
  const wanted = String(name ?? '');
  const found = recipes.filter((recipe) => (wanted.includes(':') ? `${recipe.pack}:${recipe.name}` : recipe.name) === wanted);
  if (found.length === 1) return found[0];
  if (found.length > 1) throw new RecipeError(`Several packs have a recipe "${wanted}": say which, ${found.map((recipe) => `${recipe.pack}:${recipe.name}`).join(' or ')}.`);
  throw new RecipeError(recipes.length ? `No recipe "${wanted.slice(0, 80)}". There is ${recipes.map(signatureOf).join(', ')}.` : 'No enabled pack has a recipe.');
}
