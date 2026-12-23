// The words the parts of a pack add to every turn once they are on (core/pack-source/card.mjs, core/packs.mjs).
const words = (text) => String(text ?? '').split(/\s+/).filter(Boolean).length;

/** `{ rosterWords, modeWords, recipeWords, total }` of a pack's parts, or of the parts of one of its modules. */
export function loadedWords({ agents = [], modes = [], recipes = [] } = {}) {
  // What the coordinator carries every turn: one roster line per agent and each mode's route and rules.
  const rosterWords = agents.reduce((sum, agent) => sum + words(agent.roster), 0);
  const modeWords = modes.reduce((sum, mode) => sum + words(mode.route) + (Array.isArray(mode.rules) ? mode.rules.reduce((total, rule) => total + words(rule), 0) : 0), 0);
  // Recipes are listed in the description of one MCP tool, one line each (core/recipes/mcp.mjs).
  const recipeWords = recipes.reduce((sum, recipe) => sum + words(recipe.description), 0);
  return { rosterWords, modeWords, recipeWords, total: rosterWords + modeWords + recipeWords };
}
