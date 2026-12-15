// Improvements: your cairn, one stone per accepted improvement (critique #7).
import { html } from '../vendor/preact-htm.mjs';
import { STONE_PATHS } from './icons.mjs';
import { plural } from '../lib/format.mjs';

/** How the accepted count reads as a cairn: up to four stones, the newest on top. Pure (tested). */
export function cairnTally(accepted) {
  const n = Math.max(0, accepted | 0);
  return { stones: Math.min(STONE_PATHS.length, n), label: n ? `${plural(n, 'improvement')} accepted` : 'None accepted yet' };
}

// Critique #7: each accepted improvement sets a stone on your cairn. When the count grows while you watch,
// the newest stone drops into place with the settle curve (no motion under prefers-reduced-motion).
const seen = { count: null, drops: 0, at: 0 }; // the accepted count last drawn, and how many stones dropped since load

export function ImCairn({ accepted }) {
  // Kept at module level: the inbox remounts while the list reloads after a decision, and the stone must still drop.
  if (seen.count !== null && accepted > seen.count) { seen.drops += 1; seen.at = Date.now(); }
  seen.count = accepted;
  const drops = { current: seen.drops };
  const dropping = seen.drops > 0 && Date.now() - seen.at < 1500; // only while the drop plays, never again on a later visit
  const t = cairnTally(accepted);
  return html`<div class="im-cairn" role="status" aria-live="polite">
    <svg class="im-cairn-svg" width="48" height="48" viewBox="0 0 48 48" aria-hidden="true">
      <path class="stones-ground" d="M2 45.5h44" />
      ${STONE_PATHS.map((d, i) => (i < t.stones
        ? html`<path key=${i === t.stones - 1 ? `top-${drops.current}` : `s-${i}`} class=${`im-stone ${i === t.stones - 1 ? 'is-top' : ''} ${i === t.stones - 1 && dropping ? 'is-dropping' : ''}`} d=${d} />`
        : html`<path key=${`g-${i}`} class="im-stone-ghost" d=${d} />`))}
    </svg>
    <span class="im-cairn-text"><span class="im-cairn-label">Your cairn</span><span class="faint small">${t.label}</span></span>
  </div>`;
}

