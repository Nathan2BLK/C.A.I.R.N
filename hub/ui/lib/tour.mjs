// The first-run tour: five coach marks on the shell (rail, palette, status chips, Setup, Settings).
// Pure parts (steps, the offer rule, the step labels) are tested in node; the coach mark itself is
// components/tour.mjs. Whether it was offered or taken is the `tour` key of the hub settings
// (null, 'offered', 'done'), so it follows the person's Cairn profile, not one browser.
import { createStore } from './hooks.mjs';
import { href } from './router.mjs';
import { IS_MAC } from './shortcuts.mjs';
import { settings, updateSettings } from './settings.mjs';

const ctrl = IS_MAC ? '⌘ K' : 'Ctrl K';

/**
 * The steps, in order. `target`: CSS selectors tried in turn (the first one on the page wins); `place`: where
 * the card sits next to it (right of the rail, under the top bar).
 */
export const TOUR_STEPS = [
  { id: 'rail', target: ['.rail'], place: 'right', title: 'Every screen, one click away',
    body: 'Home, Improvements, Brain and Team at the top; Usage and Quality below; Setup and Settings at the bottom. From the keyboard: g, then the screen’s letter (g s opens Setup).' },
  { id: 'palette', target: ['.palette-trigger'], place: 'bottom', title: 'Search or jump to anything',
    body: `Screens, notes in every brain, agents and actions. ${ctrl} or / opens it; type > first to run an action. Anything that changes a file shows a preview first.` },
  { id: 'chips', target: ['.topbar-chips'], place: 'bottom', title: 'How things are, at a glance',
    body: 'Each status says how one part is doing, with a mark and a word, never a colour alone. Click one to see the details and what to do.' },
  { id: 'setup', target: [`.rail a[href="${href('setup')}"]`], place: 'right', title: 'Setup: tools, brain and health',
    body: 'Install the agent team in your AI tools, connect a brain, check that everything is healthy. You see every file before anything is written.' },
  { id: 'settings', target: [`.rail a[href="${href('settings')}"]`], place: 'right', title: 'Settings: make it yours',
    body: 'Theme, density, accent, the Home layout and how Cairn starts. This tour waits there too, under Help and support.' },
];

/** Home offers the tour only while it was never offered, and never over a settings file that could not be read. */
export const shouldOfferTour = (s, { invalidSettings = false } = {}) => !!(s && s.loaded !== false && s.tour == null && !invalidSettings);

/** "Step 2 of 5" and which buttons a step has. */
export function tourStep(index, steps = TOUR_STEPS) {
  const i = Math.max(0, Math.min(steps.length - 1, Number(index) || 0));
  return { index: i, step: steps[i], label: `Step ${i + 1} of ${steps.length}`, first: i === 0, last: i === steps.length - 1 };
}

/** The tour's state while it runs (this window only): open, which step, and the element to give the focus back to. */
export const tour = createStore({ open: false, step: 0 });
let opener = null;

/** Start (or restart) the tour at the first step; `from` gets the focus back at the end (default: what has it now). */
export function startTour({ from = null } = {}) {
  opener = from || (typeof document !== 'undefined' ? document.activeElement : null);
  tour.set({ open: true, step: 0 });
}

export function moveTour(delta) {
  const { step } = tour.get();
  tour.set({ step: tourStep(step + delta).index });
}

/** End the tour (finished, skipped or Escape): it is never offered again; the focus goes back where it was. */
export function endTour() {
  if (!tour.get().open) return;
  tour.set({ open: false, step: 0 });
  const back = opener;
  opener = null;
  if (settings.get().tour !== 'done') updateSettings({ tour: 'done' });
  if (back && back.isConnected && typeof back.focus === 'function') back.focus({ preventScroll: true });
}
