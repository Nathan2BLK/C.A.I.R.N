// Feature switches: one list of the finished features a release does not show yet.
//
// main stays releasable: a feature merges when it is ready and ships switched off until the release that
// presents it (its `target`). The hub, the CLI and the docs read this list, nothing else decides.
//
// Rules (test/features.test.mjs checks them):
// - A new feature lands here, switched off, with the version that brings it (`target`).
// - The release that reaches `target` deletes the entry and every guard that names it: from that version the
//   feature is simply part of Cairn and cannot be turned off (the test refuses an entry whose target is at or
//   below package.json).
// - No permanent switches: this is not a settings system.
//
// A person can turn a feature on early: `preferences.earlyFeatures` in config.json (`cairn config set
// preferences.earlyFeatures brain-map,forecast-calendar`, or Settings > Early features in the app).
// `CAIRN_FEATURES` (a list, `all` or `none`) wins over the config: tests and CI use it.
import { loadConfig, updateConfig } from './config.mjs';

export const FEATURES = Object.freeze({
  'brain-map': Object.freeze({
    target: '1.2.0',
    title: 'Brain map',
    summary: 'The Map tab of each brain: notes as stones, the links between them, zones, paths and a time-lapse.',
  }),
  'brain-adaptation': Object.freeze({
    target: '1.2.0',
    title: 'Adaptation card for outside brains',
    summary: 'How Cairn reads a brain that does not follow its format: the tool it comes from, which of its fields hold the title, summary, type, tags and date, and what is not read (`cairn brain adaptation`).',
  }),
  'pack-recipes': Object.freeze({
    target: '1.2.0',
    title: 'Recipes in packs',
    summary: 'Tasks a pack writes as fixed steps and Cairn carries out itself, without a model: count, sum, compare and look up in your files, with the same answer every time (`cairn recipe`).',
  }),
  'pack-modules': Object.freeze({
    target: '1.3.0',
    title: 'Optional modules in packs',
    summary: 'Take only the parts of a pack you need: its author groups agents, skills and tools into modules, and you turn each one on or off, or pick a profile (`cairn pack modules`).',
  }),
  'forecast-calendar': Object.freeze({
    target: '1.2.0',
    title: 'Forecast without days off',
    summary: 'Leave weekends and holidays out of the usage forecast (Settings › Usage forecast).',
  }),
});

export const FEATURE_NAMES = Object.freeze(Object.keys(FEATURES));
export const EARLY_FEATURES_KEY = 'earlyFeatures';

/** A list of feature names from an array or a comma-separated string. Unknown names are dropped. */
export function parseFeatureList(value) {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const names = items.map((item) => String(item).trim()).filter(Boolean);
  if (names.includes('all')) return [...FEATURE_NAMES];
  return FEATURE_NAMES.filter((name) => names.includes(name));
}

function earlyFromConfig(options) {
  try {
    return parseFeatureList(loadConfig(options).preferences?.[EARLY_FEATURES_KEY]);
  } catch {
    // A config that cannot be read turns nothing on early; `cairn doctor` reports the file.
    return [];
  }
}

/**
 * Every switch with its state: `{ name, title, summary, target, early, on }`. Every listed feature is off
 * unless the person (or CAIRN_FEATURES) turned it on early; `early` and `on` say the same and both stay for readers.
 */
export function featureStates({ home, env = process.env } = {}) {
  const forced = typeof env.CAIRN_FEATURES === 'string' && env.CAIRN_FEATURES.trim() !== '';
  const early = forced
    ? (env.CAIRN_FEATURES.trim() === 'none' ? [] : parseFeatureList(env.CAIRN_FEATURES))
    : earlyFromConfig({ home, env });
  return FEATURE_NAMES.map((name) => {
    const feature = FEATURES[name];
    const on = early.includes(name);
    return { name, title: feature.title, summary: feature.summary, target: feature.target, early: on, on };
  });
}

/** Whether a feature shows. An unknown name is a programming error: a removed switch must lose its calls. */
export function featureOn(name, options = {}) {
  if (!Object.hasOwn(FEATURES, name)) throw new Error(`Unknown feature switch: ${name}`);
  return featureStates(options).find((state) => state.name === name).on;
}

/** One line for the place where a switched-off feature was asked for. */
export function featureOffMessage(name) {
  const feature = FEATURES[name];
  return `${feature.title} arrives in Cairn ${feature.target}. To try it now: cairn config set preferences.${EARLY_FEATURES_KEY} ${name} (or Settings › Early features in the app).`;
}

/** Turn a feature on or off early for this person. Returns the names now turned on early. */
export function setEarlyFeature(name, on, options = {}) {
  if (!Object.hasOwn(FEATURES, name)) throw new Error(`Unknown feature switch: ${name}`);
  let names = [];
  updateConfig((config) => {
    const current = parseFeatureList(config.preferences?.[EARLY_FEATURES_KEY]);
    names = FEATURE_NAMES.filter((item) => (item === name ? Boolean(on) : current.includes(item)));
    const preferences = { ...config.preferences };
    if (names.length) preferences[EARLY_FEATURES_KEY] = names.join(',');
    else delete preferences[EARLY_FEATURES_KEY];
    return { ...config, preferences };
  }, options);
  return names;
}
