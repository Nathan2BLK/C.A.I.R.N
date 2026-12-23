// Which recipes this person can run: those of the packs they enabled, and only while the switch is on.
import { featureOffMessage, featureOn } from '../features.mjs';
import { enabledPackNames, resolvePackSet } from '../packs.mjs';
import { RecipeError } from './values.mjs';
import { signatureOf } from './model.mjs';

/** Why recipes cannot run here (the switch is off), or null. */
export const recipesOff = (options) => (featureOn('pack-recipes', options) ? null : featureOffMessage('pack-recipes'));

/** The recipes of the enabled packs, each with its `pack`, in pack order. Empty while the switch is off. */
export function enabledRecipes({ home, env } = {}) {
  if (recipesOff({ home, env })) return [];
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
