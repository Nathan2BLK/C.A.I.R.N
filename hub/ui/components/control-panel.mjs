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
      ${href ? html`<a class="card-link ctl-tile-open" href=${href} aria-label=${open && open !== 'Open' ? open : `Open ${title}`}>${open || 'Open'}<${Icon} name="arrowRight" size=${14} /></a>` : null}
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

/**
 * <Glance parts current? onJump? hrefOf? /> The parts of Control on one line, each with the mark of what it raised:
 * the whole screen read in one look, and one press to reach a part. On Control a part goes to its tile (`onJump`);
 * on a panel's page the parts are links between the pages (`hrefOf`), the open one marked by `current`.
 */
export function Glance({ parts = [], current = null, onJump = null, hrefOf = null }) {
  const inside = (p) => html`${p.icon ? html`<${Icon} name=${p.icon} size=${14} />` : null}<span>${p.title}</span>
    ${p.tone ? html`<span class=${`ctl-glance-mark tone-${p.tone}`}><${Waymark} tone=${p.tone} size=${12} />${p.count > 1 ? html`<span class="num" aria-hidden="true">${p.count}</span>` : null}<span class="sr-only">: ${p.why}${p.count > 1 ? `, and ${p.count - 1} more` : ''}</span></span>` : null}`;
  return html`<nav class="ctl-glance" aria-label="Parts of Control"><ul>
    ${parts.map((p) => html`<li key=${p.id}>${hrefOf
      ? html`<a class=${`ctl-glance-part ${p.tone ? 'is-raised' : ''}`} href=${hrefOf(p)} aria-current=${p.id === current ? 'page' : undefined} title=${p.why || undefined}>${inside(p)}</a>`
      : html`<button type="button" class=${`ctl-glance-part ${p.tone ? 'is-raised' : ''}`} onClick=${() => onJump && onJump(p.id)} title=${p.why || undefined}>${inside(p)}</button>`}</li>`)}
  </ul></nav>`;
}
