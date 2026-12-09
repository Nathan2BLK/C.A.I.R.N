import { readUserConfig, writeUserConfig } from './user-config.mjs';

// Per-agent model tier and per-tool tier->model mapping, stored at the `models` key of the
// user-level ~/.cairn/config.json (the same file core/packs.mjs extends with `packs`; see
// core/config/user-config.mjs). Reused everywhere a tier matters: packs/*/agents.json ships the
// default tier of each agent (hub/ui/lib/model-team.mjs TIER_INFO is the display of the same three
// tiers); this module only adds a user override on top, plus what each tool should call that tier.
//
// A model id is free text the user types: Copilot and Kiro do not publish a name->id catalogue, so
// Cairn never invents one. An unset tier for a tool means "inherit the tool's own default"; the
// rendered file then omits the `model` key entirely (adapters/copilot, adapters/kiro).
export const TIERS = Object.freeze(['light', 'standard', 'deep']);

// Tools whose rendered agent files carry a `model` key (adapters/<tool>/index.mjs).
export const MODEL_TOOLS = Object.freeze(['copilot', 'kiro']);

const NAME = /^[a-z][a-z0-9-]{0,63}$/;
const MAX_MODEL_LEN = 200;

// Economic presets: a tier per core role. Values are deliberately conservative (never pushed above
// what the pack ships by default); a user can add their own presets, which are kept alongside these.
// "balanced" is the shipped default (no overrides at all).
export const BUILTIN_PRESETS = Object.freeze({
  balanced: Object.freeze({}),
  economy: Object.freeze({
    coordinator: 'standard', planner: 'standard', developer: 'light', qa: 'light',
    committer: 'light', 'docs-keeper': 'light', 'brain-keeper': 'light', coach: 'light',
  }),
  'max-quality': Object.freeze({
    coordinator: 'deep', planner: 'deep', developer: 'deep', qa: 'deep',
    committer: 'standard', 'docs-keeper': 'standard', 'brain-keeper': 'standard', coach: 'deep',
  }),
});

export function defaultModelsConfig() {
  return { tierOverrides: {}, modelMappings: {}, presets: {}, activePreset: null };
}

const isPlainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const invalid = (message) => { throw new Error(`models: ${message}`); };

function validTierMap(value, label) {
  if (!isPlainObject(value)) invalid(`${label} must be an object`);
  const out = {};
  for (const [agent, tier] of Object.entries(value)) {
    if (!NAME.test(agent)) invalid(`${label}: "${agent}" is not a valid agent name`);
    if (!TIERS.includes(tier)) invalid(`${label}.${agent} must be one of ${TIERS.join(', ')}`);
    out[agent] = tier;
  }
  return out;
}

function validModelMappings(value) {
  if (!isPlainObject(value)) invalid('modelMappings must be an object');
  const out = {};
  for (const [tool, byTier] of Object.entries(value)) {
    if (!NAME.test(tool)) invalid(`modelMappings: "${tool}" is not a valid tool name`);
    if (!isPlainObject(byTier)) invalid(`modelMappings.${tool} must be an object`);
    const tiers = {};
    for (const [tier, model] of Object.entries(byTier)) {
      if (!TIERS.includes(tier)) invalid(`modelMappings.${tool}.${tier}: tier must be one of ${TIERS.join(', ')}`);
      if (model === null) continue; // unset: inherit the tool's own default (key omitted on render)
      if (typeof model !== 'string' || !model.trim() || model.length > MAX_MODEL_LEN || /[\u0000-\u001f\u2028\u2029]/.test(model)) {
        invalid(`modelMappings.${tool}.${tier} must be a non-empty string of at most ${MAX_MODEL_LEN} characters (no control or line/paragraph separator characters), or null to inherit the tool default`);
      }
      tiers[tier] = model.trim();
    }
    if (Object.keys(tiers).length > 0) out[tool] = tiers;
  }
  return out;
}

function validPresets(value) {
  if (!isPlainObject(value)) invalid('presets must be an object');
  const out = {};
  for (const [name, overrides] of Object.entries(value)) {
    if (!NAME.test(name)) invalid(`presets: "${name}" is not a valid preset name`);
    out[name] = validTierMap(overrides, `presets.${name}`);
  }
  return out;
}

/** Validate and normalize a `models` config object; throws a plain Error on a bad shape. */
export function validateModelsConfig(value) {
  if (value === undefined || value === null) return defaultModelsConfig();
  if (!isPlainObject(value)) invalid('must be an object');
  for (const key of Object.keys(value)) {
    if (!['tierOverrides', 'modelMappings', 'presets', 'activePreset'].includes(key)) invalid(`unknown key "${key}"`);
  }
  const tierOverrides = validTierMap(value.tierOverrides ?? {}, 'models.tierOverrides');
  const modelMappings = validModelMappings(value.modelMappings ?? {});
  const presets = validPresets(value.presets ?? {});
  const activePreset = value.activePreset ?? null;
  if (activePreset !== null) {
    if (typeof activePreset !== 'string' || (!(activePreset in BUILTIN_PRESETS) && !(activePreset in presets))) {
      invalid(`activePreset "${activePreset}" is neither a built-in nor a saved preset`);
    }
  }
  return { tierOverrides, modelMappings, presets, activePreset };
}

/** Built-in presets plus whatever the user saved, by name (a saved preset with a built-in name replaces it). */
export function allPresets(models) {
  return { ...BUILTIN_PRESETS, ...(models?.presets ?? {}) };
}

/** `models` as stored in ~/.cairn/config.json, merged with the defaults; never throws (a bad file falls back quietly, same as other user-config readers). */
export function readModelsConfig({ home, env } = {}) {
  try {
    return validateModelsConfig(readUserConfig({ home, env }).models);
  } catch {
    return defaultModelsConfig();
  }
}

/** Validate then write `models`, keeping every other top-level key of config.json untouched. */
export function writeModelsConfig(models, { home, env } = {}) {
  const validated = validateModelsConfig(models);
  const config = readUserConfig({ home, env });
  writeUserConfig({ ...config, models: validated }, { home, env });
  return validated;
}

/**
 * Merge a partial change onto a models config: `tierOverrides`/`modelMappings` entries set to
 * `null` clear that override (back to the pack default / the tool's own default); `preset`
 * replaces tierOverrides with that preset's and records it as active. When the same patch also
 * carries `tierOverrides`, those are layered on top of the preset's (the preset is applied first,
 * then the explicit edits), and the manual edit clears activePreset since it no longer matches
 * the preset exactly. `savePreset: { name, overrides? }` saves `overrides` (or, when omitted, the
 * tierOverrides this merge produces) under `presets[name]`. `deletePreset: name` removes a saved
 * preset; a built-in preset can only be "deleted" when the user had saved an override of the same
 * name (that override is removed, the built-in itself is never deletable).
 */
export function mergeModelsPatch(current, patch = {}) {
  let tierOverrides = { ...current.tierOverrides };
  let activePreset = current.activePreset;

  if (patch.preset !== undefined && patch.preset !== null) {
    const available = allPresets(current);
    if (!(patch.preset in available)) invalid(`unknown preset "${patch.preset}"`);
    tierOverrides = { ...available[patch.preset] };
    activePreset = patch.preset;
  }

  if (patch.tierOverrides) {
    for (const [agent, tier] of Object.entries(patch.tierOverrides)) {
      if (tier === null) delete tierOverrides[agent];
      else tierOverrides[agent] = tier;
    }
    activePreset = null; // a manual tier edit (even layered on a preset) no longer matches it exactly
  }

  const modelMappings = {};
  for (const [tool, byTier] of Object.entries(current.modelMappings ?? {})) modelMappings[tool] = { ...byTier };
  if (patch.modelMappings) {
    for (const [tool, byTier] of Object.entries(patch.modelMappings)) {
      modelMappings[tool] = { ...(modelMappings[tool] ?? {}) };
      for (const [tier, model] of Object.entries(byTier)) {
        if (model === null) delete modelMappings[tool][tier];
        else modelMappings[tool][tier] = model;
      }
      if (Object.keys(modelMappings[tool]).length === 0) delete modelMappings[tool];
    }
  }

  let presets = { ...current.presets };
  if (patch.savePreset !== undefined) {
    const { name, overrides } = patch.savePreset ?? {};
    if (typeof name !== 'string' || !name) invalid('savePreset.name must be a non-empty string');
    presets = { ...presets, [name]: validTierMap(overrides ?? tierOverrides, `savePreset.${name}`) };
  }
  if (patch.deletePreset !== undefined) {
    const name = patch.deletePreset;
    if (typeof name !== 'string' || !name) invalid('deletePreset must be a non-empty string');
    if (!(name in presets)) invalid(name in BUILTIN_PRESETS ? `"${name}" is a built-in preset and cannot be deleted` : `unknown preset "${name}"`);
    presets = { ...presets };
    delete presets[name];
    if (activePreset === name) activePreset = null;
  }

  return validateModelsConfig({ tierOverrides, modelMappings, presets, activePreset });
}

/** The tier an agent effectively uses: the user's override, else the pack default (may be null). */
export function effectiveTier(agentName, defaultTier, models) {
  return models?.tierOverrides?.[agentName] ?? defaultTier ?? null;
}

/** The model id a tool should use for a tier, or null (inherit that tool's own default; no key rendered). */
export function effectiveModel(tool, tier, models) {
  if (!tier) return null;
  return models?.modelMappings?.[tool]?.[tier] ?? null;
}
