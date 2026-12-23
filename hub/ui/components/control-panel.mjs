// Building blocks of the Control screen and of the panels other parts of Cairn bring to it (panels/index.mjs):
// a tile, the readouts inside it, and the lines that say what needs the person.
import { html } from '../vendor/preact-htm.mjs';
import { Icon, Waymark } from './icons.mjs';
import { Ticker } from './ticker.mjs';
import { Boundary } from './boundary.mjs';

/**
 * <Readout label value unit? hint? tone? /> One figure with its label above and a plain line under it.
 * `tone` (ok, warn, error, attention) adds the waymark; the hint then says why in words.
 */
export function Readout({ label, value, unit, hint, tone }) {
  return html`<div class="ctl-readout">
    <span class="ctl-readout-label">${label}</span>
    <span class="ctl-readout-value">
      ${tone ? html`<span class=${`ctl-readout-glyph tone-${tone}`} aria-hidden="true"><${Waymark} tone=${tone} size=${14} /></span>` : null}
      <span class="figure num"><${Ticker} value=${value} /></span>${unit ? html`<span class="figure-unit">${unit}</span>` : null}
    </span>
    ${hint ? html`<span class="ctl-readout-hint">${hint}</span>` : null}
  </div>`;
}

/** <ReadoutRow label>…Readouts…</ReadoutRow> Two or three readouts side by side, on one baseline. */
export function ReadoutRow({ label, children }) {
  return html`<div class="ctl-readouts" role="group" aria-label=${label}>${children}</div>`;
}

/**
 * <ControlTile id title lede? icon? href? open? foot?>body</ControlTile> One tile of Control: what it is about, the
 * body, one way further (`href`, named by `open`: "Open Usage") and, in `foot`, what can be done from here.
 * `order`: its place on the page, so the tiles are set down one after the other.
 */
export function ControlTile({ id, title, lede, icon, href, open, foot, order = 0, children }) {
  const headId = `ctl-${id}-title`;
  return html`<section class="card ctl-tile settle-in" data-k=${String(Math.min(order, 7))} aria-labelledby=${headId} data-tile=${id}>
    <header class="card-head ctl-tile-head">
      <h2 class="card-title" id=${headId}>${icon ? html`<span class="ctl-tile-icon" aria-hidden="true"><${Icon} name=${icon} size=${16} /></span>` : null}${title}</h2>
      ${href ? html`<a class="card-link ctl-tile-open" href=${href} aria-label=${open || `Open ${title}`}>${open || 'Open'}<${Icon} name="arrowRight" size=${14} /></a>` : null}
    </header>
    <div class="card-body ctl-tile-body">
      ${lede ? html`<p class="ctl-tile-lede">${lede}</p>` : null}
      <${Boundary} what=${title.toLowerCase()} compact resetKey=${id}>${children}</${Boundary}>
    </div>
    ${foot ? html`<footer class="card-foot ctl-tile-foot">${foot}</footer>` : null}
  </section>`;
}

/**
 * <SignalList signals /> What needs the person, one line each: the waymark, the words, and the way there.
 * `signals`: [{ from, tone, text, href }] (panels/index.mjs cleanSignal). Empty: one calm line.
 */
export function SignalList({ signals = [] }) {
  if (!signals.length) return html`<p class="ctl-signals is-clear"><${Waymark} tone="ok" size=${14} /><span>Nothing needs you right now.</span></p>`;
  return html`<ul class="ctl-signals" aria-label="What needs you">
    ${signals.map((s) => html`<li key=${`${s.from}:${s.text}`}><a class=${`ctl-signal tone-${s.tone}`} href=${s.href}>
      <span class="ctl-signal-glyph" aria-hidden="true"><${Waymark} tone=${s.tone} size=${14} /></span>
      <span class="ctl-signal-text">${s.text}</span>
      <${Icon} name="arrowRight" size=${14} />
    </a></li>`)}
  </ul>`;
}
