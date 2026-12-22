// Personal settings: theme, density, accent, look (motion, text size, corners, rail), Home layout. Applied to <html> as data attributes;
// stored by the server as hub-settings/1 (GET/PUT /api/settings, docs/hub/API.md).
import { createStore } from './hooks.mjs';
import { normalizeCalendar } from './forecast-days.mjs';
import { get, putSettings } from './api.mjs';
import { normalizeWorkspacePrefs } from './workspace-prefs.mjs';
import { normalizeGuide } from './guide-steps.mjs';
import { normalizeTerms } from './feedback.mjs';
import { DEFAULT_LOOK, lookAttributes, lookToSave, normalizeLook } from './look.mjs';

export const SETTINGS_SCHEMA = 'hub-settings/1';

// The approved accent set. Stored as null (brand default) or the hex value.
// The stored values (sky, lagoon, twilight, sunrise and their hex) are kept so saved settings keep working;
// since the Waymark identity they mean the mineral colours named in `label`.
export const ACCENTS = [
  { value: 'sky', label: 'Lichen', hex: null, title: 'Lichen (Cairn default)' },
  { value: 'lagoon', label: 'Tarn', hex: '#1fb8b4', title: 'Tarn, a mountain lake blue' },
  { value: 'twilight', label: 'Heather', hex: '#8b78ff', title: 'Heather, a moorland mauve' },
  { value: 'sunrise', label: 'Ochre', hex: '#ff8a3d', title: 'Ochre, iron-stained sandstone' },
];

// Theme labels: the stored values stay dark, light and system.
export const THEMES = [
  { value: 'dark', label: 'Slate', title: 'Dark: wet slate with quartz-white ink' },
  { value: 'light', label: 'Paper', title: 'Light: survey-map paper with slate ink' },
  { value: 'system', label: 'System', title: 'Follow the system setting' },
];

/**
 * The theme choices as Settings shows them: "System" says what it resolves to now ("System (now dark)"), and
 * follows the OS live (the caller passes the current prefers-color-scheme).
 */
export function themeOptions(systemIsDark) {
  return THEMES.map((t) => (t.value === 'system'
    ? { ...t, label: `System (now ${systemIsDark ? 'dark' : 'light'})`, title: `Follows the system setting, which is ${systemIsDark ? 'dark (Slate)' : 'light (Paper)'} now` }
    : t));
}

// Home cards. size: s = 4 of 12 columns, m = 6, l = 8 (under 1280 px: s = 6, l = 12).
export const HOME_CARDS = {
  // A band, not a grid card: it always sits under the hero (band: true), one line per source of the day.
  brief: { title: 'Today’s brief', defaultSize: 'l', band: true },
  attention: { title: 'Needs you', defaultSize: 'm' },
  routines: { title: 'Routines', defaultSize: 'm' },
  proposals: { title: 'Improvements waiting', defaultSize: 's' },
  brain: { title: 'From your brain', defaultSize: 'l' },
  gates: { title: 'Goals: cost and quality', defaultSize: 'm' },
  sessions: { title: 'Heaviest sessions', defaultSize: 'm' },
  setup: { title: 'Setup health', defaultSize: 's' },
  // Off in every preset (Home's layout stays as it was); add it from Arrange home.
  activity: { title: 'Recent activity', defaultSize: 'm' },
};

export const PRESETS = {
  focus: { label: 'Focus', hint: 'What needs you and what runs today', cards: [['brief', 'l'], ['attention', 'l'], ['proposals', 's'], ['routines', 'l'], ['setup', 's']] },
  overview: { label: 'Overview', hint: 'The calm default: a bit of everything', cards: [['brief', 'l'], ['attention', 'm'], ['routines', 'm'], ['brain', 'l'], ['proposals', 's']] },
  ops: { label: 'Ops', hint: 'Cost, quality and the machinery', cards: [['gates', 'm'], ['sessions', 'm'], ['routines', 'l'], ['setup', 's'], ['attention', 'm'], ['proposals', 'm']] },
};

export const presetLayout = (name) => (PRESETS[name] || PRESETS.overview).cards.map(([id, size]) => ({ id, size }));

const DEFAULTS = { theme: 'system', density: 'comfortable', accent: 'sky', look: { ...DEFAULT_LOOK }, preset: 'overview', home: presetLayout('overview'), showRestricted: false, showCommands: false, displayName: null, tour: null, guide: null, feedbackTerms: [] };
export const settings = createStore({ ...DEFAULTS, loaded: false });

const systemDark = matchMedia('(prefers-color-scheme: dark)');
const systemCalm = matchMedia('(prefers-reduced-motion: reduce)');
export function resolvedTheme(s = settings.get()) {
  if (s.theme === 'system') return systemDark.matches ? 'dark' : 'light';
  return s.theme === 'light' ? 'light' : 'dark';
}

function apply(s) {
  const root = document.documentElement;
  root.dataset.theme = resolvedTheme(s);
  root.dataset.density = s.density === 'compact' ? 'compact' : 'comfortable';
  root.dataset.accent = ACCENTS.some((a) => a.value === s.accent) ? s.accent : 'sky';
  // Motion, text size, corners and rail labels (lib/look.mjs): tokens.css reads them; motion follows the system too.
  const look = lookAttributes(s.look, systemCalm.matches);
  root.dataset.motion = look.motion;
  root.dataset.text = look.text;
  root.dataset.corners = look.corners;
  root.dataset.rail = look.rail;
  // Terminal commands behind cards (card footers) show only when asked for (components.css).
  root.dataset.commands = s.showCommands ? 'on' : 'off';
  if (s.loaded) shareLookWithDocs(s);
}

// The documentation (/docs, same origin) follows the look chosen here: the theme goes under Starlight's own
// key, the accent under ours (docs-site/public/cairn-look.js reads it). Nothing else is shared.
function shareLookWithDocs(s) {
  try {
    localStorage.setItem('starlight-theme', s.theme === 'light' || s.theme === 'dark' ? s.theme : '');
    localStorage.setItem('cairn-docs-accent', ACCENTS.some((a) => a.value === s.accent) ? s.accent : 'sky');
  } catch { /* storage is off: the documentation keeps its own look */ }
}
settings.subscribe(apply);
systemDark.addEventListener('change', () => apply(settings.get()));
systemCalm.addEventListener('change', () => apply(settings.get()));

// A hex chosen outside the hub snaps to the nearest approved accent by hue.
function accentFromHex(hex) {
  if (!hex) return 'sky';
  const exact = ACCENTS.find((a) => a.hex === hex.toLowerCase());
  if (exact) return exact.value;
  const hue = (h) => { const n = parseInt(h.slice(1), 16); const r = (n >> 16) / 255; const g = ((n >> 8) & 255) / 255; const b = (n & 255) / 255; const mx = Math.max(r, g, b); const mn = Math.min(r, g, b); const d = mx - mn || 1; const x = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return (x * 60 + 360) % 360; };
  const target = hue(hex);
  const ref = { sky: hue('#3a8bff'), lagoon: hue('#1fb8b4'), twilight: hue('#8b78ff'), sunrise: hue('#ff8a3d') };
  return Object.entries(ref).sort((a, b) => Math.min(Math.abs(a[1] - target), 360 - Math.abs(a[1] - target)) - Math.min(Math.abs(b[1] - target), 360 - Math.abs(b[1] - target)))[0][0];
}

/** hub-settings/1 -> hub state */
export function fromApi(raw = {}) {
  const preset = ['focus', 'overview', 'ops', 'custom'].includes(raw.layoutPreset) ? raw.layoutPreset : 'overview';
  const layout = Array.isArray(raw.layout) ? raw.layout.filter((c) => c && HOME_CARDS[c.card]).map((c) => ({ id: c.card, size: String(c.size || 'M').toLowerCase(), hidden: !!c.hidden })) : [];
  // Layouts saved before the Today brief existed get it once; hiding it keeps an entry with hidden: true.
  if (layout.length && !layout.some((c) => c.id === 'brief')) layout.unshift({ id: 'brief', size: 'l', hidden: false });
  return {
    theme: ['dark', 'light', 'system'].includes(raw.theme) ? raw.theme : DEFAULTS.theme,
    density: raw.density === 'compact' ? 'compact' : 'comfortable',
    accent: accentFromHex(raw.accent),
    look: normalizeLook(raw.look),
    preset,
    home: layout.length ? layout : presetLayout(preset === 'custom' ? 'overview' : preset),
    showRestricted: !!raw.showRestricted,
    showCommands: raw.showCommands === true,
    displayName: typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName.trim() : null,
    tour: raw.tour === 'offered' || raw.tour === 'done' ? raw.tour : null,
    guide: normalizeGuide(raw.guide),
    // The person's Workspace set-up (panels, detail, look, what a new chat starts with).
    workspace: normalizeWorkspacePrefs(raw.workspace),
    // Words the Feedback screen takes out of every report (kept in the settings file, never sent).
    feedbackTerms: normalizeTerms(raw.feedbackTerms),
    // Days left out of the usage forecast (usage.calendar). Absent until read from the server, so a
    // save made before then never sends (and wipes) them.
    ...(raw.usage && typeof raw.usage === 'object' ? { forecastDays: normalizeCalendar(raw.usage.calendar) } : {}),
  };
}

/** hub state -> hub-settings/1 */
export function toApi(s) {
  return {
    schema: SETTINGS_SCHEMA,
    theme: s.theme,
    density: s.density,
    accent: (ACCENTS.find((a) => a.value === s.accent) || ACCENTS[0]).hex,
    look: lookToSave(s.look),
    layoutPreset: s.preset,
    layout: s.home.map((c) => ({ card: c.id, size: c.size.toUpperCase(), ...(c.hidden ? { hidden: true } : {}) })),
    showRestricted: !!s.showRestricted,
    showCommands: !!s.showCommands,
    displayName: s.displayName || null,
    tour: s.tour === 'offered' || s.tour === 'done' ? s.tour : null,
    guide: normalizeGuide(s.guide),
    feedbackTerms: normalizeTerms(s.feedbackTerms),
    ...(s.workspace ? { workspace: normalizeWorkspacePrefs(s.workspace) } : {}),
    // Only usage.calendar: the server merges usage one key deep, so the quotas entered elsewhere stay.
    ...(s.forecastDays ? { usage: { calendar: normalizeCalendar(s.forecastDays) } } : {}),
  };
}

/**
 * The server's notes on GET/PUT /api/settings -> what Settings shows. An invalid settings file is a warning
 * that names it (defaults are shown, the next save keeps a copy of the old file); a kept copy is a note.
 * -> { invalid: boolean, items: [{ tone, text, repair? }] } (`repair`: the file the Repair… action moves aside)
 */
export function settingsNotices(notes = []) {
  const items = [];
  let invalid = false;
  for (const raw of Array.isArray(notes) ? notes : []) {
    const note = String(raw || '');
    const bad = /^hub settings at (.+?) are invalid \(([\s\S]*)\); defaults are used/.exec(note);
    if (bad) {
      invalid = true;
      items.push({ tone: 'warn', repair: 'settings', text: `Your settings file ${bad[1]} could not be read (${bad[2].replace(/\s+/g, ' ').trim()}), so Cairn shows the defaults. Repair moves it aside and starts from the defaults; your next change does the same. Either way the old file is kept next to it as settings.json.broken-<date>.` });
    } else if (/kept as /.test(note)) {
      items.push({ tone: 'info', text: `${note.charAt(0).toUpperCase()}${note.slice(1)}.` });
    }
  }
  return { invalid, items };
}

export async function loadSettings() {
  apply(settings.get());
  try {
    const env = await get('/api/settings');
    settings.set({ ...fromApi(env.data), notes: Array.isArray(env.notes) ? env.notes : [], loaded: true });
  } catch {
    settings.set({ loaded: true });
  }
}

/** After a save lands: the file is valid again, so the "could not be read" note goes; a kept copy is said once. */
export function savedNotes(env) {
  settings.set({ notes: env && Array.isArray(env.notes) ? env.notes.filter((n) => /kept as /.test(String(n))) : [] });
}

let saveTimer = null;
let onSaved = null;
export function onSettingsSaved(fn) { onSaved = fn; }

/** updateSettings({theme:'light'}) applies at once and saves after 600 ms of quiet. */
export function updateSettings(patch) {
  settings.set(patch);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try { savedNotes(await putSettings(toApi(settings.get()))); onSaved && onSaved(null); } catch (err) { onSaved && onSaved(err); }
  }, 600);
}

/** The Workspace preferences, complete (defaults until the person changes something). */
export const workspacePrefs = (s = settings.get()) => s.workspace || normalizeWorkspacePrefs(null);

/** Change the Workspace preferences: an object to merge, or a function of the current ones. Saved like any setting. */
export function updateWorkspacePrefs(change) {
  const current = workspacePrefs();
  const next = normalizeWorkspacePrefs(typeof change === 'function' ? change(current) : { ...current, ...change });
  updateSettings({ workspace: next });
  return next;
}
