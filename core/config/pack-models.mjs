// Model catalogues, tier sets and tier presets a pack contributes (`contributes.models`, one JSON
// file, schema `cairn.models/1`; docs/SPEC.md, "Model catalogues"). Typical use: an organisation pack
// ships the models its tools are allowed to use, with cost notes, and one or more ready tier sets,
// so that list never has to live in Cairn itself. Nothing here reaches a model's context: it only
// decides the `model` key adapters render.
//
//   {
//     "schema": "cairn.models/1",
//     "catalogs": { "<tool>": ["model-id" | { "id", "cost", "price" }] },
//     "tierSets": { "<name>": { "title": "...", "mappings": { "<tool>": { "<tier>": "id" | ["id", ...] } } } },
//     "presets": { "<name>": { "title": "...", "tiers": { "<agent>": "<tier>" } } }
//   }
//
// `price` (optional) is { currency, input, output, cacheRead, cacheWrite, asOf? } per million tokens,
// read only by `cairn usage whatif`; Cairn ships no price.
//
// The user picks one tier set by its qualified name `<pack>:<name>` (`models.tierSet`); their own
// mappings, offered lists and agent models still win over the pack's, tool by tool and tier by tier.
// Pack presets are listed as `<pack>:<name>` next to the built-in and saved ones.
import { validAvailable, validModelMappings, validTierMap } from './models.mjs';

export const MODELS_SCHEMA = 'cairn.models/1';
const NAME = /^[a-z][a-z0-9-]{0,63}$/;
const MAX_SETS = 8;
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const isTitle = (value) => typeof value === 'string' && value.trim() !== '' && value.length <= 120 && !/[\u0000-\u001f\u2028\u2029]/.test(value);

/** Validates a parsed models.json: { models: { catalogs, tierSets, presets }, problems: string[] }. */
export function readModelsContribution(value) {
  const problems = [];
  const models = { catalogs: {}, tierSets: {}, presets: {} };
  if (!isObject(value)) return { models, problems: ['must be a JSON object'] };
  if (value.schema !== MODELS_SCHEMA) problems.push(`"schema" must be "${MODELS_SCHEMA}"`);
  for (const key of Object.keys(value)) {
    if (!['schema', 'catalogs', 'tierSets', 'presets'].includes(key) && !key.startsWith('x-')) problems.push(`unknown key "${key}"`);
  }
  const guard = (label, action) => { try { return action(); } catch (error) { problems.push(`${label}: ${error.message.replace(/^models: /, '')}`); return undefined; } };
  if (value.catalogs !== undefined) models.catalogs = guard('catalogs', () => validAvailable(value.catalogs)) ?? {};
  for (const [kind, max] of [['tierSets', MAX_SETS], ['presets', MAX_SETS]]) {
    const group = value[kind];
    if (group === undefined) continue;
    if (!isObject(group)) { problems.push(`"${kind}" must be an object of name -> definition`); continue; }
    if (Object.keys(group).length > max) problems.push(`"${kind}" has ${Object.keys(group).length} entries; at most ${max}`);
    for (const [name, definition] of Object.entries(group)) {
      if (!NAME.test(name)) { problems.push(`${kind}: "${name}" is not a kebab-case name`); continue; }
      if (!isObject(definition)) { problems.push(`${kind}.${name} must be an object`); continue; }
      const allowed = kind === 'tierSets' ? ['title', 'mappings'] : ['title', 'tiers'];
      for (const key of Object.keys(definition)) if (!allowed.includes(key)) problems.push(`${kind}.${name}: unknown key "${key}"`);
      if (!isTitle(definition.title)) problems.push(`${kind}.${name}.title must be one line of text (at most 120 characters)`);
      const body = kind === 'tierSets'
        ? guard(`${kind}.${name}.mappings`, () => validModelMappings(definition.mappings ?? {}))
        : guard(`${kind}.${name}.tiers`, () => validTierMap(definition.tiers ?? {}, `${kind}.${name}.tiers`));
      if (body === undefined) continue;
      models[kind][name] = kind === 'tierSets' ? { title: definition.title, mappings: body } : { title: definition.title, tiers: body };
    }
  }
  return { models, problems };
}

const empty = () => ({ catalogs: {}, tierSets: {}, presets: {} });

/**
 * The models every selected pack contributes, merged: `catalogs` (tool -> list, packs in load order,
 * the first entry of an id wins), `tierSets` and `presets` keyed by `<pack>:<name>`.
 * `contributions` is [{ pack, models }] as resolvePackSet returns them.
 */
export function mergePackModels(contributions = []) {
  const out = empty();
  for (const { pack, models } of contributions) {
    for (const [tool, list] of Object.entries(models?.catalogs ?? {})) {
      const current = out.catalogs[tool] ?? [];
      const ids = new Set(current.map((item) => (typeof item === 'string' ? item : item.id)));
      out.catalogs[tool] = [...current, ...list.filter((item) => !ids.has(typeof item === 'string' ? item : item.id))];
    }
    for (const [name, set] of Object.entries(models?.tierSets ?? {})) out.tierSets[`${pack}:${name}`] = { ...set, pack };
    for (const [name, preset] of Object.entries(models?.presets ?? {})) out.presets[`${pack}:${name}`] = { ...preset, pack };
  }
  return out;
}

/** Pack presets as allPresets() takes them: qualified name -> { agent: tier }. */
export const packPresetTiers = (packModels) => Object.fromEntries(Object.entries(packModels?.presets ?? {}).map(([name, { tiers }]) => [name, tiers]));

/**
 * The models config the adapters render from: the user's config layered on the chosen pack tier set
 * and the packs' catalogues. Per tool and tier, a mapping the user set wins over the tier set's; per
 * tool, an offered list the user set wins over the packs' catalogue. A tier set whose pack is not
 * enabled any more is ignored (`tierSetMissing` says so).
 */
export function withPackModels(models, packModels) {
  const packs = packModels ?? empty();
  const set = models?.tierSet ? packs.tierSets[models.tierSet] ?? null : null;
  const modelMappings = {};
  for (const [tool, byTier] of Object.entries(set?.mappings ?? {})) modelMappings[tool] = { ...byTier };
  for (const [tool, byTier] of Object.entries(models?.modelMappings ?? {})) modelMappings[tool] = { ...(modelMappings[tool] ?? {}), ...byTier };
  const available = { ...packs.catalogs, ...(models?.available ?? {}) };
  return { ...models, modelMappings, available, tierSetMissing: Boolean(models?.tierSet && !set) };
}
