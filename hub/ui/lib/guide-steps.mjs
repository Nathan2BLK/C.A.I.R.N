// The guided setup's steps and saved state, with no import: the hub server validates the `guide` settings
// key with the same lists (core/hub/settings.mjs). The rest of the model is lib/model-guide.mjs.

/** In order. `optional`: can be skipped without leaving anything undone; `info`: nothing to do, only to read. */
export const GUIDE_STEPS = [
  { id: 'welcome', nav: 'Welcome', title: 'Welcome to Cairn', info: true },
  { id: 'tools', nav: 'Your AI tools', title: 'The AI tools on this laptop' },
  { id: 'install', nav: 'Install the team', title: 'Install the team in your tools' },
  { id: 'brain', nav: 'Your brain', title: 'Give the team a brain', optional: true },
  { id: 'session', nav: 'First session', title: 'Say hello to your coordinator' },
  { id: 'measure', nav: 'Usage and checks', title: 'See what your AI work costs, and how well it goes', optional: true },
  { id: 'done', nav: 'You are set', title: 'You are set', info: true },
];
export const GUIDE_IDS = GUIDE_STEPS.map((s) => s.id);
export const GUIDE_STATES = ['started', 'later', 'done'];

/** The saved guide state in its normal form: null (never opened) or { state, step }. Anything else reads as null. */
export function normalizeGuide(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !GUIDE_STATES.includes(raw.state)) return null;
  return { state: raw.state, step: GUIDE_IDS.includes(raw.step) ? raw.step : GUIDE_IDS[0] };
}
