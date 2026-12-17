// Install offers: for the engines that are missing, what Cairn could PROPOSE to install on this platform.
// Pure and inert: it reads recipes (data), validates them again, and returns a list. It starts no process,
// downloads nothing and writes nothing. A later release shows each step to the person, who confirms it
// (one confirmation per step, never silent), before anything runs.
import { engineFor, isCustomEngine } from './registry.mjs';
import { describeStep, recipeStepsFor, validateRecipes } from './recipes.mjs';

/**
 * Validates the recipes a PACK declares for an engine. A pack may declare recipes only for its own `x-`
 * engines: a core engine's recipes (slidev, python-pptx, libreoffice, playwright...) live in Cairn's
 * registry, so a pack cannot make Cairn propose an installer for a tool it does not own.
 * @returns {{ recipes: Record<string, object[]>, problems: string[] }}
 */
export function validatePackRecipes(engineId, value) {
  if (!isCustomEngine(engineId)) {
    const known = engineFor(engineId) !== null;
    return {
      recipes: {},
      problems: [`A pack may declare install recipes only for its own "x-" engines, not for ${known ? 'the core engine ' : ''}${JSON.stringify(String(engineId).slice(0, 60))}.`],
    };
  }
  return validateRecipes(value, { engine: engineId });
}

/**
 * @param {string[]} missing engine ids that are missing or too old
 * @param {{ platform?: string, packRecipes?: Record<string, unknown> }} [options]
 *   `packRecipes`: the raw recipes packs declare for their `x-` engines, by engine id.
 * @returns {{
 *   platform: string,
 *   offers: Array<{ engine: string, title: string, platform: string, steps: Array<object & { index: number, summary: string, confirm: 'each' }> }>,
 *   unavailable: Array<{ engine: string, reason: string }>,
 *   problems: string[] }}
 * Every missing engine ends up in `offers` or in `unavailable` with a reason: none is dropped silently.
 * An engine without a recipe for the platform stays with its install guidance (`installGuidance`).
 */
export function installOffers(missing, { platform = process.platform, packRecipes = {} } = {}) {
  const offers = [];
  const unavailable = [];
  const problems = [];
  const seen = new Set();
  for (const id of Array.isArray(missing) ? missing : []) {
    if (typeof id !== 'string' || seen.has(id)) continue;
    seen.add(id);
    const engine = engineFor(id);
    const custom = isCustomEngine(id);
    if (!engine && !custom) {
      unavailable.push({ engine: id.slice(0, 60), reason: 'not a known engine' });
      continue;
    }
    // Core recipes come from the registry only; a pack's own `x-` engine from what the pack declares.
    const raw = engine ? engine.recipes : packRecipes[id];
    if (raw === undefined) {
      unavailable.push({ engine: id, reason: 'no install recipe: follow its install guidance' });
      continue;
    }
    const { recipes, problems: found } = engine ? validateRecipes(raw, { engine: id }) : validatePackRecipes(id, raw);
    problems.push(...found);
    const steps = recipeStepsFor(recipes, platform);
    if (steps.length === 0) {
      unavailable.push({ engine: id, reason: found.length > 0 ? 'its install recipe is invalid' : `no install recipe for ${platform}: follow its install guidance` });
      continue;
    }
    offers.push({
      engine: id,
      title: engine ? engine.title : id,
      platform,
      steps: steps.map((step, index) => ({ ...step, index, summary: describeStep(step), confirm: 'each' })),
    });
  }
  return { platform, offers, unavailable, problems };
}
