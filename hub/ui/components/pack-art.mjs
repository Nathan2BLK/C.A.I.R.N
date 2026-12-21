// A pack's own cairn: one stone per agent (a skill-only pack gets one stone per skill), drawn from the pack's
// name so the same pack always looks the same, tinted by its layer. A stone for an agent the person turned off
// is dashed ("not here"), the same rule as the rest of the hub. Decorative: the card says the same in words.
import { html } from '../vendor/preact-htm.mjs';
import { cairn, groundShadow } from '../lib/stones.mjs';

const MAX = 6;

/** <PackArt name layer stones={[{ off }]} size? /> */
export function PackArt({ name, layer = '', stones = [], size = 72 }) {
  const list = stones.length ? stones.slice(0, MAX) : [{ off: false }];
  const pile = cairn(`pack:${name}`, list.length, { cx: 40, base: 66, w: 60, h: 17, maxHeight: 60, taper: 0.17, minW: 0.4 });
  const tint = `tint-${String(layer).toLowerCase() || 'core'}`;
  return html`<svg class=${`pack-art ${tint}`} viewBox="0 0 80 72" width=${size} height=${size * 0.9} aria-hidden="true" focusable="false">
    <path class="pack-art-shadow" d=${groundShadow(40, 66, 54)} />
    ${pile.map((st, i) => html`<g key=${i} class=${`pack-art-stone ${list[i].off ? 'is-off' : ''}`} data-k=${String(i)}>
      <path class="stone-body" d=${st.body} />${list[i].off ? null : html`<path class="stone-face" d=${st.face} /><path class="stone-edge" d=${st.edge} />`}
    </g>`)}
  </svg>`;
}
