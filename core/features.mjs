// Feature switches: one list of the finished features a release does not show yet.
//
// main stays releasable: a feature merges when it is ready and ships switched off until the release that
// presents it (its `target`). The hub, the CLI and the docs read this list, nothing else decides.
//
// Rules (test/features.test.mjs checks them):
// - A new feature lands with `on: false` and the version that will turn it on.
// - The release that reaches `target` sets `on: true` (the test refuses a target at or below package.json
//   that is still off), and the release after it deletes the entry with its `featureOn` calls.
// - No permanent switches: this is not a settings system.
//
// A person can turn a feature on early: `preferences.earlyFeatures` in config.json (`cairn config set
// preferences.earlyFeatures create,brain-map`, or Settings > Early features in the app).
// `CAIRN_FEATURES` (a list, `all` or `none`) wins over the config: tests and CI use it.
import { loadConfig, updateConfig } from './config.mjs';

export const FEATURES = Object.freeze({
  create: Object.freeze({
    on: false,
    target: '1.1.0',
    title: 'Create',
    summary: 'Make your own agents, skills, modes, rules, brain templates and packs: `cairn new`, Team › Create and the coach.',
  }),
  'brain-map': Object.freeze({
    on: false,
    target: '1.2.0',
    title: 'Brain map',
    summary: 'The Map tab of each brain: notes as stones, the links between them, zones, paths and a time-lapse.',
  }),
  'forecast-calendar': Object.freeze({
    on: false,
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
 * Every switch with its state: `{ name, title, summary, target, default, early, on }`. `early` is true when
 * the person (or CAIRN_FEATURES) turned on a feature that is off by default.
 */
export function featureStates({ home, env = process.env } = {}) {
  const forced = typeof env.CAIRN_FEATURES === 'string' && env.CAIRN_FEATURES.trim() !== '';
  const early = forced
    ? (env.CAIRN_FEATURES.trim() === 'none' ? [] : parseFeatureList(env.CAIRN_FEATURES))
    : earlyFromConfig({ home, env });
  return FEATURE_NAMES.map((name) => {
    const feature = FEATURES[name];
    const chosen = !feature.on && early.includes(name);
    return { name, title: feature.title, summary: feature.summary, target: feature.target, default: feature.on, early: chosen, on: feature.on || chosen };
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
