// The first-run tour on screen: one coach mark at a time, next to the part of the shell it explains.
// The target gets the class `is-coached` (a ring, and the CSS anchor the card is placed against: no inline
// style, CSP-safe); without CSS anchor positioning the card sits at the bottom centre. Keyboard: the card
// takes the focus, Escape ends the tour from anywhere, the focus goes back where it was. Steps and state:
// lib/tour.mjs. Mounted once in app.mjs; offered by Home (TourOffer) and started from Settings › Help
// and the palette.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { useStore } from '../lib/hooks.mjs';
import { tour, tourStep, moveTour, endTour, startTour, shouldOfferTour } from '../lib/tour.mjs';
import { settings, updateSettings, settingsNotices } from '../lib/settings.mjs';
import { Button } from './controls.mjs';
import { Icon } from './icons.mjs';

const firstOf = (selectors) => selectors.map((s) => document.querySelector(s)).find(Boolean) || null;

/** <CoachMarks /> the running tour, or nothing. */
export function CoachMarks() {
  const t = useStore(tour);
  const card = useRef(null);
  const [missing, setMissing] = useState(false);
  const { step, label, first, last } = tourStep(t.step);

  // Mark the target (ring and anchor) while its step shows; a step whose target is not on the page shows centred.
  useEffect(() => {
    if (!t.open) return undefined;
    const el = firstOf(step.target);
    setMissing(!el);
    if (el) el.classList.add('is-coached');
    const next = card.current && card.current.querySelector('[data-tour-next]');
    if (next) next.focus({ preventScroll: true });
    return () => { if (el) el.classList.remove('is-coached'); };
  }, [t.open, t.step]);

  // Escape ends it from anywhere (captured first, so it does not also close something else).
  useEffect(() => {
    if (!t.open) return undefined;
    const onKey = (e) => {
      // A dialog over the tour (the palette, a preview) closes first; the next Escape ends the tour.
      if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      e.preventDefault(); e.stopPropagation();
      endTour();
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, [t.open]);

  if (!t.open) return null;
  // Arrow keys move between steps while the focus is in the card.
  const onKeyDown = (e) => {
    if (e.key === 'ArrowRight' && !last) { e.preventDefault(); moveTour(1); }
    if (e.key === 'ArrowLeft' && !first) { e.preventDefault(); moveTour(-1); }
  };
  return html`<section ref=${card} class="coach lift-in" key=${step.id} data-place=${missing ? 'center' : step.place} data-step=${step.id}
    role="dialog" aria-labelledby="coach-title" aria-describedby="coach-body" onKeyDown=${onKeyDown}>
    <p class="coach-count faint small" aria-live="polite">${label}</p>
    <h2 class="coach-title" id="coach-title">${step.title}</h2>
    <p class="coach-body" id="coach-body">${step.body}</p>
    <div class="coach-acts">
      <button type="button" class="link-btn coach-skip" onClick=${endTour}>${last ? 'Close' : 'Skip the tour'}</button>
      <span class="coach-nav">
        ${first ? null : html`<${Button} size="sm" variant="ghost" icon="arrowLeft" onClick=${() => moveTour(-1)}>Back</${Button}>`}
        <${Button} size="sm" variant="primary" data-tour-next="true" onClick=${() => (last ? endTour() : moveTour(1))}>${last ? 'Done' : 'Next'}</${Button}>
      </span>
    </div>
  </section>`;
}

/**
 * <TourOffer /> on Home, the first time only: "Take the 60-second tour" or "No thanks". It is marked as offered
 * at once (so it never comes back on its own), but stays for this visit; never over unreadable settings.
 */
export function TourOffer() {
  const s = useStore(settings);
  const invalid = settingsNotices(s.notes).invalid;
  const [shown, setShown] = useState(() => shouldOfferTour(s, { invalidSettings: invalid }));
  useEffect(() => { if (shown && settings.get().tour == null) updateSettings({ tour: 'offered' }); }, []);
  if (!shown) return null;
  // The offer leaves the page when the tour starts: the focus comes back to the page itself at the end.
  const take = () => { setShown(false); startTour({ from: document.getElementById('main') }); };
  const later = () => { setShown(false); updateSettings({ tour: 'done' }); };
  return html`<aside class="tour-offer fade-in" aria-label="Tour">
    <span class="tour-offer-glyph" aria-hidden="true"><${Icon} name="route" size=${18} /></span>
    <p class="tour-offer-text"><strong>New here?</strong> Five short stops show where everything is. You can take it later from Settings › Help and support.</p>
    <div class="tour-offer-acts">
      <${Button} size="sm" variant="secondary" onClick=${take}>Take the 60-second tour</${Button}>
      <${Button} size="sm" variant="ghost" onClick=${later}>No thanks</${Button}>
    </div>
  </aside>`;
}
