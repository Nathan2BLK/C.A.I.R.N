import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { withFileLock, writeFileAtomic } from '../fs/atomic.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import { HubError, keepBrokenCopy } from './util.mjs';
import { UNSAFE_KEYS } from '../security/safe-keys.mjs';
import { parseJson } from '../fs/json.mjs';
import { normalizeWorkspacePrefs } from '../../hub/ui/lib/workspace-prefs.mjs';
import { normalizeRules, rulesProblem } from '../../hub/ui/lib/autonomy-rules.mjs';
import { lookProblems } from '../../hub/ui/lib/look.mjs';
import { GUIDE_IDS, GUIDE_STATES } from '../../hub/ui/lib/guide-steps.mjs';
import { MAX_TERMS, termProblem } from '../../hub/ui/lib/feedback.mjs';

export const SETTINGS_SCHEMA = 'hub-settings/1';
export const MAX_LAYOUT_CARDS = 50;
export const MAX_ENTITLEMENT = 10_000_000;
export const MAX_DISPLAY_NAME = 80;

// Quota inputs for the Usage screen. `copilot.github` (opt-in to read the quota from GitHub) is
// written only by the usage-quota-access action, never by PUT /api/settings.
export const DEFAULT_USAGE = Object.freeze({
  copilot: Object.freeze({ entitlement: null, resetDay: null, rate: null, github: Object.freeze({ enabled: false, grantedAt: null }) }),
  kiro: Object.freeze({ rate: null }),
  // Days left out of the usage forecast: weekdays (0 Sunday to 6 Saturday) and date ranges (holidays).
  calendar: Object.freeze({ skipWeekdays: Object.freeze([]), skipDates: Object.freeze([]) }),
});
export const MAX_SKIP_DATES = 60;
export const MAX_SKIP_LABEL = 60;

const defaultUsage = () => ({ copilot: { entitlement: null, resetDay: null, rate: null, github: { enabled: false, grantedAt: null } }, kiro: { rate: null }, calendar: { skipWeekdays: [], skipDates: [] } });

export const DEFAULT_SETTINGS = Object.freeze({
  schema: SETTINGS_SCHEMA,
  theme: 'system',
  density: 'comfortable',
  accent: null,
  // Motion, text size, corners and rail labels (hub/ui/lib/look.mjs); null until the person changes one.
  look: null,
  layoutPreset: 'overview',
  layout: [],
  showRestricted: false,
  showCommands: false,
  displayName: null,
  // The first-run tour: null (never offered), 'offered' (Home offered it once), 'done' (taken or dismissed).
  tour: null,
  // The guided setup (#/welcome): null (never opened) or { state: started | later | done, step: the step to come back to }.
  guide: null,
  usage: DEFAULT_USAGE,
  // How the person set up their Workspace screen (hub/ui/lib/workspace-prefs.mjs); null until they change it.
  workspace: null,
  // What agents may do in Workspace sessions (hub/ui/lib/autonomy-rules.mjs). Saved by PUT /api/workspace/rules only,
  // so a window opened earlier never puts older rules back.
  autonomy: null,
  // Words the Feedback screen always takes out of a report (an employer, a client, a project). They stay in this file.
  feedbackTerms: Object.freeze([]),
});

const ENUMS = {
  theme: ['dark', 'light', 'system'],
  density: ['comfortable', 'compact'],
  layoutPreset: ['focus', 'overview', 'ops', 'custom'],
};
export const TOUR_STATES = ['offered', 'done'];
const CARD = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SIZES = ['S', 'M', 'L'];

export const settingsPath = (home) => join(resolve(home), 'hub', 'settings.json');

const invalid = (message) => { throw new HubError(400, 'invalid_settings', message); };

const plainObject = (value) => value && typeof value === 'object' && !Array.isArray(value);

function onlyKeys(value, name, allowed) {
  if (!plainObject(value)) invalid(`${name} must be an object`);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) invalid(`${name} has an unknown key: ${key}`);
}

function validRate(value, name) {
  if (value === null || value === undefined) return null;
  onlyKeys(value, name, ['amount', 'currency']);
  if (typeof value.amount !== 'number' || !Number.isFinite(value.amount) || value.amount <= 0 || value.amount > 1000) invalid(`${name}.amount must be a number above 0 and at most 1000 (money per credit)`);
  if (typeof value.currency !== 'string' || !/^[A-Za-z]{3}$/.test(value.currency)) invalid(`${name}.currency must be a three-letter code such as EUR or USD`);
  return { amount: value.amount, currency: value.currency.toUpperCase() };
}

// A reset date (YYYY-MM-DD) is stored as its day of the month: the quota resets on that day every month.
function validResetDay(copilot) {
  if (copilot.resetDate !== undefined && copilot.resetDate !== null) {
    if (typeof copilot.resetDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(copilot.resetDate) || !Number.isFinite(new Date(`${copilot.resetDate}T00:00:00Z`).getTime())) {
      invalid('usage.copilot.resetDate must be a date YYYY-MM-DD');
    }
    return Number(copilot.resetDate.slice(8, 10));
  }
  const day = copilot.resetDay;
  if (day === undefined || day === null) return null;
  if (!Number.isInteger(day) || day < 1 || day > 31) invalid('usage.copilot.resetDay must be an integer from 1 to 31');
  return day;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const realDate = (value) => typeof value === 'string' && ISO_DATE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/** usage.calendar: weekdays and date ranges left out of the forecast. At least one weekday stays a working day. */
export function validateCalendar(value) {
  if (value === undefined || value === null) return { skipWeekdays: [], skipDates: [] };
  onlyKeys(value, 'usage.calendar', ['skipWeekdays', 'skipDates']);
  const weekdays = value.skipWeekdays ?? [];
  if (!Array.isArray(weekdays) || weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) invalid('usage.calendar.skipWeekdays must be a list of weekdays from 0 (Sunday) to 6 (Saturday)');
  const skipWeekdays = [...new Set(weekdays)].sort((a, b) => a - b);
  if (skipWeekdays.length > 6) invalid('usage.calendar.skipWeekdays must leave at least one working day in the week');
  const ranges = value.skipDates ?? [];
  if (!Array.isArray(ranges)) invalid('usage.calendar.skipDates must be a list of { from, to, label }');
  if (ranges.length > MAX_SKIP_DATES) invalid(`usage.calendar.skipDates has at most ${MAX_SKIP_DATES} entries`);
  const skipDates = ranges.map((range, index) => {
    const name = `usage.calendar.skipDates[${index}]`;
    onlyKeys(range, name, ['from', 'to', 'label']);
    if (!realDate(range.from)) invalid(`${name}.from must be a date YYYY-MM-DD`);
    const to = range.to === undefined || range.to === null || range.to === '' ? range.from : range.to;
    if (!realDate(to)) invalid(`${name}.to must be a date YYYY-MM-DD`);
    if (to < range.from) invalid(`${name}.to must be on or after from`);
    if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / 86400000 > 366) invalid(`${name} spans more than a year`);
    let label = null;
    if (range.label !== undefined && range.label !== null) {
      if (typeof range.label !== 'string') invalid(`${name}.label must be text`);
      label = range.label.trim().slice(0, MAX_SKIP_LABEL) || null;
    }
    return { from: range.from, to, label };
  }).sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  return { skipWeekdays, skipDates };
}

/** The usage block of hub-settings/1 (quota inputs); missing means the defaults. */
export function validateUsage(value) {
  if (value === undefined || value === null) return defaultUsage();
  onlyKeys(value, 'usage', ['copilot', 'kiro', 'calendar']);
  const copilot = value.copilot ?? {};
  onlyKeys(copilot, 'usage.copilot', ['entitlement', 'resetDay', 'resetDate', 'rate', 'github']);
  if (copilot.entitlement !== undefined && copilot.entitlement !== null
    && (typeof copilot.entitlement !== 'number' || !Number.isFinite(copilot.entitlement) || copilot.entitlement <= 0 || copilot.entitlement > MAX_ENTITLEMENT)) {
    invalid(`usage.copilot.entitlement must be null or a number of credits above 0 and at most ${MAX_ENTITLEMENT}`);
  }
  let github = { ...DEFAULT_USAGE.copilot.github };
  if (copilot.github !== undefined) {
    onlyKeys(copilot.github, 'usage.copilot.github', ['enabled', 'grantedAt']);
    if (typeof copilot.github.enabled !== 'boolean') invalid('usage.copilot.github.enabled must be true or false');
    if (copilot.github.grantedAt !== null && !(typeof copilot.github.grantedAt === 'string' && Number.isFinite(new Date(copilot.github.grantedAt).getTime()))) {
      invalid('usage.copilot.github.grantedAt must be null or a date');
    }
    github = { enabled: copilot.github.enabled, grantedAt: copilot.github.enabled ? copilot.github.grantedAt : null };
  }
  const kiro = value.kiro ?? {};
  onlyKeys(kiro, 'usage.kiro', ['rate']);
  return {
    copilot: {
      entitlement: copilot.entitlement ?? null,
      resetDay: validResetDay(copilot),
      rate: validRate(copilot.rate, 'usage.copilot.rate'),
      github,
    },
    kiro: { rate: validRate(kiro.rate, 'usage.kiro.rate') },
    calendar: validateCalendar(value.calendar),
  };
}

/** The hub greeting override: trimmed, capped, and null/empty always allowed (clears the override). */
function validateDisplayName(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') invalid('displayName must be null or a string');
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_DISPLAY_NAME) invalid(`displayName must be at most ${MAX_DISPLAY_NAME} characters`);
  return trimmed;
}

/** Workspace preferences: an object or null. Kept in their normal form (unknown keys dropped, bad values reset). */
function validateWorkspace(value) {
  if (value === undefined || value === null) return null;
  if (!plainObject(value)) invalid('workspace must be null or an object');
  if (JSON.stringify(value).length > 20_000) invalid('workspace is too large');
  return normalizeWorkspacePrefs(value);
}

/** The Feedback screen's own words: a list of up to MAX_TERMS short words, no repeats; missing means none. */
function validateFeedbackTerms(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) invalid('feedbackTerms must be a list of words');
  if (value.length > MAX_TERMS) invalid(`feedbackTerms holds at most ${MAX_TERMS} words`);
  const kept = [];
  value.forEach((item, index) => {
    if (typeof item !== 'string') invalid(`feedbackTerms[${index}] must be text`);
    const problem = termProblem(item, kept);
    if (problem) invalid(`feedbackTerms[${index}]: ${problem}`);
    kept.push(item.replace(/\s+/g, ' ').trim());
  });
  return kept;
}

/** The guided setup's state: null, or { state, step } with known values only. */
function validateGuide(value) {
  if (value === undefined || value === null) return null;
  onlyKeys(value, 'guide', ['state', 'step']);
  if (!GUIDE_STATES.includes(value.state)) invalid(`guide.state must be one of ${GUIDE_STATES.join(', ')}`);
  if (!GUIDE_IDS.includes(value.step)) invalid(`guide.step must be one of ${GUIDE_IDS.join(', ')}`);
  return { state: value.state, step: value.step };
}

function validateRules(value) {
  const problem = rulesProblem(value);
  if (problem) invalid(problem);
  return value ? normalizeRules(value) : null;
}

/** Full validation of a settings object; returns a normalized copy. Unknown keys are refused. */
export function validateSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('settings must be a JSON object');
  // Own keys only: inherited names (toString, constructor, __proto__) are unknown keys too.
  for (const key of Object.keys(value)) if (!Object.hasOwn(DEFAULT_SETTINGS, key)) invalid(`unknown settings key: ${key}`);
  if (value.schema !== SETTINGS_SCHEMA) invalid(`schema must be ${SETTINGS_SCHEMA}`);
  for (const [key, allowed] of Object.entries(ENUMS)) {
    if (!allowed.includes(value[key])) invalid(`${key} must be one of ${allowed.join(', ')}`);
  }
  if (value.accent !== null && !(typeof value.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.accent))) {
    invalid('accent must be null or a #rrggbb colour');
  }
  const lookIssues = lookProblems(value.look);
  if (lookIssues.length) invalid(lookIssues[0]);
  if (typeof value.showRestricted !== 'boolean') invalid('showRestricted must be true or false');
  if (value.showCommands !== undefined && typeof value.showCommands !== 'boolean') invalid('showCommands must be true or false');
  const displayName = validateDisplayName(value.displayName);
  if (value.tour !== undefined && value.tour !== null && !TOUR_STATES.includes(value.tour)) invalid(`tour must be null or one of ${TOUR_STATES.join(', ')}`);
  const guide = validateGuide(value.guide);
  if (!Array.isArray(value.layout) || value.layout.length > MAX_LAYOUT_CARDS) invalid(`layout must be an array of at most ${MAX_LAYOUT_CARDS} cards`);
  const seen = new Set();
  const layout = value.layout.map((card, index) => {
    if (!card || typeof card !== 'object' || Array.isArray(card)) invalid(`layout[${index}] must be an object`);
    for (const key of Object.keys(card)) if (!['card', 'size', 'hidden'].includes(key)) invalid(`layout[${index}] has an unknown key: ${key}`);
    if (typeof card.card !== 'string' || !CARD.test(card.card)) invalid(`layout[${index}].card must be a kebab-case card id`);
    if (seen.has(card.card)) invalid(`layout lists card ${card.card} twice`);
    seen.add(card.card);
    if (!SIZES.includes(card.size)) invalid(`layout[${index}].size must be one of ${SIZES.join(', ')}`);
    if (card.hidden !== undefined && typeof card.hidden !== 'boolean') invalid(`layout[${index}].hidden must be true or false`);
    return { card: card.card, size: card.size, ...(card.hidden !== undefined ? { hidden: card.hidden } : {}) };
  });
  return {
    schema: SETTINGS_SCHEMA,
    theme: value.theme,
    density: value.density,
    accent: value.accent === null ? null : value.accent.toLowerCase(),
    look: value.look ? { ...value.look } : null,
    layoutPreset: value.layoutPreset,
    layout,
    showRestricted: value.showRestricted,
    showCommands: value.showCommands === true,
    displayName,
    tour: value.tour ?? null,
    guide,
    usage: validateUsage(value.usage),
    workspace: validateWorkspace(value.workspace),
    autonomy: validateRules(value.autonomy),
    feedbackTerms: validateFeedbackTerms(value.feedbackTerms),
  };
}

// Keys a newer Cairn may write next to the ones this version knows: top-level keys, and blocks of
// `usage` (another tool's quota). They are kept as they are on every save, never sent to the hub UI,
// and still refused when a client sends them (PUT /api/settings validates the patch on its own keys).
const FORBIDDEN = new Set(UNSAFE_KEYS);
function splitNewer(value) {
  if (!plainObject(value)) return { known: value, newer: null };
  const known = {};
  const newer = {};
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN.has(key)) continue;
    if (Object.hasOwn(DEFAULT_SETTINGS, key)) known[key] = item;
    else newer[key] = item;
  }
  if (plainObject(value.usage)) {
    const usage = {};
    const newerUsage = {};
    for (const [key, item] of Object.entries(value.usage)) {
      if (FORBIDDEN.has(key)) continue;
      if (Object.hasOwn(DEFAULT_USAGE, key)) usage[key] = item;
      else newerUsage[key] = item;
    }
    known.usage = usage;
    if (Object.keys(newerUsage).length > 0) newer.usage = newerUsage;
  }
  return { known, newer: Object.keys(newer).length > 0 ? newer : null };
}

const newerKeys = (newer) => [
  ...Object.keys(newer).filter((key) => key !== 'usage'),
  ...Object.keys(newer.usage ?? {}).map((key) => `usage.${key}`),
];

/**
 * Stored settings, or the defaults with a note when the file is missing or invalid (never dropped silently).
 * Keys a newer Cairn wrote are left out of `settings`, named in `notes` and returned as `newer`, so the
 * next save writes them back.
 */
export function readSettings(home) {
  const path = settingsPath(home);
  if (!existsSync(path)) return { settings: { ...DEFAULT_SETTINGS, layout: [], usage: defaultUsage() }, notes: [], stored: false };
  let raw;
  try {
    raw = parseJson(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    const { known, newer } = splitNewer(raw);
    const settings = validateSettings(known);
    const notes = newer ? [`hub settings at ${path} hold keys a newer Cairn wrote (${newerKeys(newer).join(', ')}); they are kept as they are and ignored by this version`] : [];
    return { settings, notes, stored: true, ...(newer ? { newer } : {}) };
  } catch (error) {
    const newerSchema = plainObject(raw) && typeof raw.schema === 'string' && raw.schema !== SETTINGS_SCHEMA;
    return {
      settings: { ...DEFAULT_SETTINGS, layout: [], usage: defaultUsage() },
      notes: [newerSchema
        ? `hub settings at ${path} are invalid for this Cairn: they use ${raw.schema} and it reads ${SETTINGS_SCHEMA} (probably written by a newer Cairn). Defaults are used; the file is kept as a copy before the next save replaces it`
        : `hub settings at ${path} are invalid (${error.message}); defaults are used until they are saved again`],
      stored: false,
    };
  }
}

// usage is merged one level deep, so a patch with only the Copilot quota keeps the Kiro rate.
// The GitHub opt-in is refused here unless `allowGithub` (the usage-quota-access action).
function mergeUsage(current, patch, allowGithub) {
  if (patch === undefined) return current;
  if (!plainObject(patch)) invalid('usage must be an object');
  for (const key of Object.keys(patch)) if (!Object.hasOwn(DEFAULT_USAGE, key)) invalid(`usage has an unknown key: ${key}`);
  const github = patch.copilot?.github;
  if (github !== undefined && !allowGithub && JSON.stringify(github) !== JSON.stringify(current.copilot.github)) {
    invalid('usage.copilot.github is set by the usage-quota-access action (grant or revoke), not by PUT /api/settings');
  }
  const copilot = { ...current.copilot, ...(patch.copilot ?? {}) };
  if (patch.copilot && 'resetDate' in patch.copilot) delete copilot.resetDay;
  return { copilot, kiro: { ...current.kiro, ...(patch.kiro ?? {}) }, calendar: patch.calendar === undefined ? current.calendar : patch.calendar };
}

/**
 * Merge `patch` onto the current settings, validate the result, write it inside the Cairn home only.
 * A settings file that exists but is invalid is copied to settings.json.broken-<date> before the first save
 * replaces it, so a hand edit gone wrong is never lost; `kept` (an array) receives that copy's path.
 */
export function writeSettings(home, patch, { allowGithub = false, kept = null } = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) invalid('settings must be a JSON object');
  const path = safeHomePath(home, settingsPath(home));
  return withFileLock(path, () => {
    const read = readSettings(home);
    const current = read.settings;
    const next = validateSettings({ ...current, ...patch, usage: mergeUsage(current.usage, patch.usage, allowGithub), schema: patch.schema ?? SETTINGS_SCHEMA });
    if (!read.stored && existsSync(path)) {
      const copy = keepBrokenCopy(path);
      if (Array.isArray(kept)) kept.push(copy);
    }
    // Keys a newer Cairn wrote go back as they were; the patch itself was checked on known keys only.
    const { usage: newerUsage, ...newerTop } = read.newer ?? {};
    const stored = { ...next, ...newerTop, ...(newerUsage ? { usage: { ...next.usage, ...newerUsage } } : {}) };
    writeFileAtomic(path, `${JSON.stringify(stored, null, 2)}\n`);
    return next;
  });
}
