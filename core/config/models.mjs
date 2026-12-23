import { readUserConfig, updateUserConfig } from './user-config.mjs';
import { assertSafeKeys, ownValue, unsafeKey } from '../security/safe-keys.mjs';

// Per-agent model tier and per-tool tier->model mapping, stored at the `models` key of the
// user-level ~/.cairn/config.json (the same file core/packs.mjs extends with `packs`; see
// core/config/user-config.mjs). Reused everywhere a tier matters: packs/*/agents.json ships the
// default tier of each agent (hub/ui/lib/model-team.mjs TIER_INFO is the display of the same three
// tiers); this module only adds a user override on top, plus what each tool should call that tier.
//
// Three levels, most general first:
//   1. modelMappings: per tool, what each tier means, as an ordered list of model ids (first choice,
//      then fallbacks). One id is stored as a plain string, two or more as an array.
//   2. tierOverrides: per agent, which tier it uses (packs ship a default; presets set many at once).
//   3. agentModels: per agent and tool, one model id that bypasses the tier. The exception, not the rule.
// `available` lists the models a tool offers right now (declared by the user, optionally with a short
// cost note such as "1.3x"). When it is set for a tool, the first model of a tier's list that is in
// it wins, so a model the tool dropped is skipped at render time instead of failing the first prompt
// (Kiro does not fall back on its own; Copilot's agent file takes a single id). Without it, the first
// model of the list is used as is.
//
// A model id is free text the user types: Copilot and Kiro do not publish a name->id catalogue, so
// Cairn never invents one. An unset tier for a tool means "inherit the tool's own default"; the
// rendered file then omits the `model` key entirely (adapters/copilot, adapters/kiro).
export const TIERS = Object.freeze(['light', 'standard', 'deep']);

// Tools whose rendered agent files carry a `model` key (adapters/<tool>/index.mjs).
export const MODEL_TOOLS = Object.freeze(['copilot', 'kiro', 'claude-code', 'codex']);

const NAME = /^[a-z][a-z0-9-]{0,63}$/;
const MAX_MODEL_LEN = 200;
const MAX_FALLBACKS = 5;
const MAX_AVAILABLE = 100;
const MAX_COST_LEN = 24;
const BAD_CHARS = /[\u0000-\u001f\u2028\u2029]/;
const KEYS = ['tierOverrides', 'modelMappings', 'agentModels', 'available', 'presets', 'activePreset', 'tierSet'];
// In a tier map (a preset, tierOverrides), `*` is every agent the map does not name: it is how a
// preset reaches the agents a pack brings, whatever their names. An agent's own entry wins over it.
export const ALL_AGENTS = '*';
// A pack's tier set or preset is named `<pack>:<name>` (core/config/pack-models.mjs).
export const PACK_QUALIFIED = /^[a-z][a-z0-9-]{0,63}:[a-z][a-z0-9-]{0,63}$/;

// Economic presets: a tier per core role. Values are deliberately conservative (never pushed above
// what the pack ships by default); a user can add their own presets, which are kept alongside these.
// "balanced" is the shipped default (no overrides at all). `*` covers every other agent, so the
// agents of any enabled pack follow the preset too.
export const BUILTIN_PRESETS = Object.freeze({
  balanced: Object.freeze({}),
  economy: Object.freeze({
    coordinator: 'standard', planner: 'standard', developer: 'light', qa: 'light',
    committer: 'light', 'docs-keeper': 'light', 'brain-keeper': 'light', coach: 'light',
    researcher: 'light', presenter: 'light', designer: 'light', [ALL_AGENTS]: 'light',
  }),
  'max-quality': Object.freeze({
    coordinator: 'deep', planner: 'deep', developer: 'deep', qa: 'deep',
    committer: 'standard', 'docs-keeper': 'standard', 'brain-keeper': 'standard', coach: 'deep',
    researcher: 'deep', presenter: 'deep', designer: 'deep', [ALL_AGENTS]: 'deep',
  }),
});

export function defaultModelsConfig() {
  return { tierOverrides: {}, modelMappings: {}, agentModels: {}, available: {}, presets: {}, activePreset: null, tierSet: null };
}

const isPlainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const invalid = (message) => { throw new Error(`models: ${message}`); };

export function validTierMap(value, label) {
  if (!isPlainObject(value)) invalid(`${label} must be an object`);
  const out = {};
  for (const [agent, tier] of Object.entries(value)) {
    if (agent !== ALL_AGENTS && !NAME.test(agent)) invalid(`${label}: "${agent}" is not a valid agent name (or * for every other agent)`);
    if (!TIERS.includes(tier)) invalid(`${label}.${agent} must be one of ${TIERS.join(', ')}`);
    out[agent] = tier;
  }
  return out;
}

function validModelId(model, label) {
  if (typeof model !== 'string' || !model.trim() || model.length > MAX_MODEL_LEN || BAD_CHARS.test(model)) {
    invalid(`${label} must be a non-empty string of at most ${MAX_MODEL_LEN} characters (no control or line/paragraph separator characters), or null to inherit the tool default`);
  }
  return model.trim();
}

/** The ordered model list of a mapping value: a string is one model, an array is first choice then fallbacks. */
export function modelCandidates(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? [...value] : [value];
}

// One model stays a plain string (the shape every earlier config used); two or more stay a list.
function validModelList(value, label) {
  const list = modelCandidates(value).map((model, index) => validModelId(model, Array.isArray(value) ? `${label}[${index}]` : label));
  const unique = [...new Set(list)];
  if (unique.length > MAX_FALLBACKS) invalid(`${label} lists ${unique.length} models; at most ${MAX_FALLBACKS} (a first choice and its fallbacks)`);
  if (unique.length === 0) return null;
  return unique.length === 1 ? unique[0] : unique;
}

export function validModelMappings(value) {
  if (!isPlainObject(value)) invalid('modelMappings must be an object');
  const out = {};
  for (const [tool, byTier] of Object.entries(value)) {
    if (!NAME.test(tool)) invalid(`modelMappings: "${tool}" is not a valid tool name`);
    if (!isPlainObject(byTier)) invalid(`modelMappings.${tool} must be an object`);
    const tiers = {};
    for (const [tier, model] of Object.entries(byTier)) {
      if (!TIERS.includes(tier)) invalid(`modelMappings.${tool}.${tier}: tier must be one of ${TIERS.join(', ')}`);
      if (model === null) continue; // unset: inherit the tool's own default (key omitted on render)
      const list = validModelList(model, `modelMappings.${tool}.${tier}`);
      if (list !== null) tiers[tier] = list;
    }
    if (Object.keys(tiers).length > 0) out[tool] = tiers;
  }
  return out;
}

function validAgentModels(value) {
  if (!isPlainObject(value)) invalid('agentModels must be an object');
  const out = {};
  for (const [agent, byTool] of Object.entries(value)) {
    if (!NAME.test(agent)) invalid(`agentModels: "${agent}" is not a valid agent name`);
    if (!isPlainObject(byTool)) invalid(`agentModels.${agent} must be an object of tool -> model id`);
    const tools = {};
    for (const [tool, model] of Object.entries(byTool)) {
      if (!NAME.test(tool)) invalid(`agentModels.${agent}: "${tool}" is not a valid tool name`);
      if (model === null) continue;
      tools[tool] = validModelId(model, `agentModels.${agent}.${tool}`);
    }
    if (Object.keys(tools).length > 0) out[agent] = tools;
  }
  return out;
}

export const PRICE_KINDS = Object.freeze(['input', 'output', 'cacheRead', 'cacheWrite']);
const CURRENCY = /^[A-Z]{3}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * An optional price block of a declared model: what one million tokens of each kind cost, in one
 * currency, as published by the provider. { currency, input, output, cacheRead, cacheWrite, asOf? }.
 * Only `cairn usage whatif` reads it, to estimate; Cairn never ships prices of its own.
 */
export function validPrice(value, label) {
  if (!isPlainObject(value)) invalid(`${label} must be an object { currency, input, output, cacheRead, cacheWrite }`);
  for (const key of Object.keys(value)) if (!['currency', 'asOf', ...PRICE_KINDS].includes(key)) invalid(`${label}: unknown key "${key}"`);
  if (typeof value.currency !== 'string' || !CURRENCY.test(value.currency)) invalid(`${label}.currency must be a three-letter currency code such as USD or EUR`);
  for (const kind of PRICE_KINDS) {
    if (typeof value[kind] !== 'number' || !Number.isFinite(value[kind]) || value[kind] < 0) invalid(`${label}.${kind} must be a number of 0 or more (price per million tokens)`);
  }
  if (value.asOf !== undefined && !(typeof value.asOf === 'string' && DAY.test(value.asOf))) invalid(`${label}.asOf must be a date written YYYY-MM-DD`);
  return { currency: value.currency, ...Object.fromEntries(PRICE_KINDS.map((kind) => [kind, value[kind]])), ...(value.asOf ? { asOf: value.asOf } : {}) };
}

// A declared model: a bare id, or { id, cost, price } where cost is a short free note ("1.3x",
// "0.06x <100K") and price the optional per-million-token price block above.
export function validAvailable(value) {
  if (!isPlainObject(value)) invalid('available must be an object of tool -> list of models');
  const out = {};
  for (const [tool, list] of Object.entries(value)) {
    if (!NAME.test(tool)) invalid(`available: "${tool}" is not a valid tool name`);
    if (list === null) continue;
    if (!Array.isArray(list)) invalid(`available.${tool} must be a list of model ids`);
    if (list.length > MAX_AVAILABLE) invalid(`available.${tool} lists ${list.length} models; at most ${MAX_AVAILABLE}`);
    const seen = new Set();
    const models = [];
    for (const [index, item] of list.entries()) {
      const entry = isPlainObject(item) ? item : { id: item };
      for (const key of Object.keys(entry)) if (!['id', 'cost', 'price'].includes(key)) invalid(`available.${tool}[${index}]: unknown key "${key}"`);
      const id = validModelId(entry.id, `available.${tool}[${index}].id`);
      if (seen.has(id)) continue;
      seen.add(id);
      const price = entry.price === undefined || entry.price === null ? null : validPrice(entry.price, `available.${tool}[${index}].price`);
      if (entry.cost === undefined || entry.cost === null || entry.cost === '') { models.push(price ? { id, price } : id); continue; }
      if (typeof entry.cost !== 'string' || entry.cost.length > MAX_COST_LEN || BAD_CHARS.test(entry.cost)) {
        invalid(`available.${tool}[${index}].cost must be a short note of at most ${MAX_COST_LEN} characters`);
      }
      models.push({ id, cost: entry.cost.trim(), ...(price ? { price } : {}) });
    }
    out[tool] = models;
  }
  return out;
}

/** The declared models of a tool as { id, cost } objects, or null when the user declared none (no filtering). */
export function availableModels(tool, models) {
  const list = models?.available?.[tool];
  if (!Array.isArray(list)) return null;
  return list.map((item) => (typeof item === 'string' ? { id: item, cost: null } : { id: item.id, cost: item.cost ?? null, ...(item.price ? { price: item.price } : {}) }));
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
    if (!KEYS.includes(key)) invalid(`unknown key "${key}"`);
  }
  const tierOverrides = validTierMap(value.tierOverrides ?? {}, 'models.tierOverrides');
  const modelMappings = validModelMappings(value.modelMappings ?? {});
  const agentModels = validAgentModels(value.agentModels ?? {});
  const available = validAvailable(value.available ?? {});
  const presets = validPresets(value.presets ?? {});
  const activePreset = value.activePreset ?? null;
  if (activePreset !== null) {
    // A pack preset (`pack:name`) is checked against the enabled packs where it is applied, not here.
    if (typeof activePreset !== 'string' || (!(activePreset in BUILTIN_PRESETS) && !(activePreset in presets) && !PACK_QUALIFIED.test(activePreset))) {
      invalid(`activePreset "${activePreset}" is neither a built-in nor a saved preset`);
    }
  }
  const tierSet = value.tierSet ?? null;
  if (tierSet !== null && (typeof tierSet !== 'string' || !PACK_QUALIFIED.test(tierSet))) {
    invalid(`tierSet "${tierSet}" must name a pack's tier set as <pack>:<name>, or be null`);
  }
  return { tierOverrides, modelMappings, agentModels, available, presets, activePreset, tierSet };
}

/** Built-in presets plus whatever the user saved, by name (a saved preset with a built-in name replaces it). */
export function allPresets(models, packPresets = {}) {
  return { ...BUILTIN_PRESETS, ...packPresets, ...(models?.presets ?? {}) };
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
  updateUserConfig((config) => ({ ...config, models: validated }), { home, env });
  return validated;
}

/**
 * Merge a partial change onto a models config: `tierSet` picks a pack's tier set (`pack:name`, null
 * for none; checked against `packTierSets` when given), `preset` may name a pack preset from `packPresets`. `tierOverrides`/`modelMappings`/`agentModels`
 * entries set to `null` clear that override (`agentModels: { agent: null }` clears all of that
 * agent's), `available: { tool: [...] | null }` replaces or removes a tool's declared list.
 * A cleared override falls back to the pack default / the tool's own default. `preset` replaces
 * tierOverrides with that preset's and records it as active. When the same patch also carries `tierOverrides`, those are layered on top of the preset's (the preset is applied first,
 * then the explicit edits), and the manual edit clears activePreset since it no longer matches
 * the preset exactly. `savePreset: { name, overrides? }` saves `overrides` (or, when omitted, the
 * tierOverrides this merge produces) under `presets[name]`. `deletePreset: name` removes a saved
 * preset; a built-in preset can only be "deleted" when the user had saved an override of the same
 * name (that override is removed, the built-in itself is never deletable).
 */
export function mergeModelsPatch(current, patch = {}, { packPresets = {}, packTierSets = null } = {}) {
  assertSafeKeys(patch, 'models', { fail: invalid });
  let tierOverrides = { ...current.tierOverrides };
  let activePreset = current.activePreset;
  let tierSet = current.tierSet ?? null;
  if (patch.tierSet !== undefined) {
    if (patch.tierSet !== null && packTierSets && !packTierSets.includes(patch.tierSet)) invalid(`unknown tier set "${patch.tierSet}" (no enabled pack ships it)`);
    tierSet = patch.tierSet;
  }

  if (patch.preset !== undefined && patch.preset !== null) {
    const available = allPresets(current, packPresets);
    if (ownValue(available, patch.preset) === undefined) invalid(`unknown preset "${patch.preset}"`);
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
        if (model === null || (Array.isArray(model) && model.length === 0)) delete modelMappings[tool][tier];
        else modelMappings[tool][tier] = model;
      }
      if (Object.keys(modelMappings[tool]).length === 0) delete modelMappings[tool];
    }
  }

  const agentModels = {};
  for (const [agent, byTool] of Object.entries(current.agentModels ?? {})) agentModels[agent] = { ...byTool };
  if (patch.agentModels) {
    for (const [agent, byTool] of Object.entries(patch.agentModels)) {
      if (byTool === null) { delete agentModels[agent]; continue; }
      agentModels[agent] = { ...(agentModels[agent] ?? {}) };
      for (const [tool, model] of Object.entries(byTool ?? {})) {
        if (model === null || model === '') delete agentModels[agent][tool];
        else agentModels[agent][tool] = model;
      }
      if (Object.keys(agentModels[agent]).length === 0) delete agentModels[agent];
    }
  }

  const available = { ...(current.available ?? {}) };
  if (patch.available) {
    for (const [tool, list] of Object.entries(patch.available)) {
      if (list === null) delete available[tool];
      else available[tool] = list;
    }
  }

  let presets = { ...current.presets };
  if (patch.savePreset !== undefined) {
    const { name, overrides } = patch.savePreset ?? {};
    if (typeof name !== 'string' || !name || unsafeKey(name)) invalid('savePreset.name must be a non-empty string (not __proto__, constructor or prototype)');
    presets = { ...presets, [name]: validTierMap(overrides ?? tierOverrides, `savePreset.${name}`) };
  }
  if (patch.deletePreset !== undefined) {
    const name = patch.deletePreset;
    if (typeof name !== 'string' || !name) invalid('deletePreset must be a non-empty string');
    if (ownValue(presets, name) === undefined) invalid(ownValue(BUILTIN_PRESETS, name) !== undefined ? `"${name}" is a built-in preset and cannot be deleted` : `unknown preset "${name}"`);
    presets = { ...presets };
    delete presets[name];
    if (activePreset === name) activePreset = null;
  }

  return validateModelsConfig({ tierOverrides, modelMappings, agentModels, available, presets, activePreset, tierSet });
}

/** The tier an agent effectively uses: its own override, else the `*` override, else the pack default (may be null). */
export function effectiveTier(agentName, defaultTier, models) {
  const overrides = models?.tierOverrides ?? {};
  return (Object.hasOwn(overrides, agentName) ? overrides[agentName] : null) ?? overrides[ALL_AGENTS] ?? defaultTier ?? null;
}

/**
 * What a tool should run an agent on, and why:
 *   { model, source: 'agent' | 'tier' | null, tier, candidates, skipped }
 * `agent`: the agent's own model for this tool (the lowest-level exception, used as is).
 * `tier`: the first model of the tier's list that the tool offers (`available`), or simply the
 *   first one when the user declared no list for the tool; `skipped` names the earlier choices
 *   that are not offered. When none is offered, model is null and the tool's default applies.
 * `null`: nothing set, the rendered file carries no model key.
 */
export function resolveModel(tool, agentName, tier, models) {
  const own = models?.agentModels?.[agentName]?.[tool] ?? null;
  if (own) return { model: own, source: 'agent', tier: tier ?? null, candidates: [own], skipped: [] };
  const candidates = tier ? modelCandidates(models?.modelMappings?.[tool]?.[tier]) : [];
  const offered = availableModels(tool, models);
  if (!offered) return { model: candidates[0] ?? null, source: candidates.length ? 'tier' : null, tier: tier ?? null, candidates, skipped: [] };
  const ids = new Set(offered.map(({ id }) => id));
  const index = candidates.findIndex((candidate) => ids.has(candidate));
  return {
    model: index === -1 ? null : candidates[index],
    source: index === -1 ? null : 'tier',
    tier: tier ?? null,
    candidates,
    skipped: index === -1 ? candidates : candidates.slice(0, index),
  };
}

/** The model a tool renders for an agent: its own model, else the tier's first offered model, else null (tool default). */
export function agentModel(tool, agentName, tier, models) {
  return resolveModel(tool, agentName, tier, models).model;
}

/** The model id a tool should use for a tier, or null (inherit that tool's own default; no key rendered). */
export function effectiveModel(tool, tier, models) {
  if (!tier) return null;
  return resolveModel(tool, null, tier, models).model;
}
