// The before/after tab: one reading per tool, in words first, then the evidence behind it (sizes compared,
// week by week, other measures). Data: lib/model-compare.mjs.
import { html } from '../vendor/preact-htm.mjs';
import { fmtUnit, fmtDate, fmtPct, plural } from '../lib/format.mjs';
import { Icon } from './icons.mjs';

const day = (s, options = { day: 'numeric', month: 'short' }) => (s ? fmtDate(`${s}T12:00:00Z`, { ...options, timeZone: 'UTC' }) : '?');
const LONG = { day: 'numeric', month: 'short', year: 'numeric' };

// Cost ratios read evenly on a log scale: half and double sit at the same distance from "the same".
const EDGE = Math.log(4);
const place = (ratio) => 50 + (Math.max(-EDGE, Math.min(EDGE, Math.log(Math.max(1 + ratio, 0.01)))) / EDGE) * 50;

/** <RangeBar low high pct target tone /> where the real change probably is, from a quarter of the cost to four times it. */
export function RangeBar({ low, high, pct, target = -0.3, tone = 'neutral', label }) {
  const [x1, x2] = [place(low), place(high)];
  return html`<div class=${`range tone-${tone}`} role="img" aria-label=${label}>
    <div class="range-track" aria-hidden="true">
      <span class="range-zero"></span>
      <span class="range-goal" style=${`left:${place(target)}%`}></span>
      <span class="range-band" style=${`left:${x1}%;width:${Math.max(x2 - x1, 1)}%`}></span>
      <span class="range-point" style=${`left:${place(pct)}%`}></span>
    </div>
    <div class="range-scale faint" aria-hidden="true">
      <span style="left:0%">4× less</span><span style=${`left:${place(target)}%`}>goal</span><span style="left:50%">same</span><span style="left:75%">2× more</span><span style="left:100%">4× more</span>
    </div>
  </div>`;
}

function Weeks({ tool }) {
  if (!tool.weeks.length) return null;
  const words = (w) => (w.value === null ? 'no session' : `${fmtUnit(tool.unit, w.value)} ${tool.meta.label} per request, ${plural(w.sessions, 'session')}`);
  return html`<section class="weeks">
    <h4 class="cmp-head">Week by week: a typical request</h4>
    <ol class="weeks-bars">
      ${tool.weeks.map((w) => html`<li class=${`week is-${w.side} ${w.thin ? 'is-thin' : ''}`} key=${w.week} title=${`Week of ${day(w.week)}: ${words(w)}`}>
        <span class="week-value num" aria-hidden="true">${w.value === null ? '' : fmtUnit(tool.unit, w.value)}</span>
        <span class="week-bar" aria-hidden="true" style=${`height:${Math.max(w.share * 72, w.value === null ? 0 : 3)}px`}></span>
        <span class="week-label faint" aria-hidden="true">${day(w.week)}</span>
        <span class="sr-only">Week of ${day(w.week)}: ${words(w)}</span>
      </li>`)}
    </ol>
    <p class="faint small">Grey is before the start day, colour after; pale bars hold fewer than 3 sessions. This view does not depend on the day you pick.</p>
  </section>`;
}

function Sizes({ tool }) {
  const cell = (x) => (x.sessions ? html`<span class="num">${fmtUnit(tool.unit, x.typical)}</span> <span class="faint small num">${plural(x.sessions, 'session')}</span>` : html`<span class="faint small">none</span>`);
  return html`<div class="table-scroll"><table class="data-table ba-table">
    <caption class="cmp-head">Sessions of the same size, side by side (${tool.meta.label}, typical session)</caption>
    <thead><tr><th scope="col">Size</th><th scope="col" class="is-num">Before</th><th scope="col" class="is-num">After</th></tr></thead>
    <tbody>${tool.bands.map((b) => html`<tr class=${b.used ? '' : 'is-unused'} key=${b.id}>
      <th scope="row"><span class="cell-main">${b.label}</span><span class="cell-sub faint">${b.hint}${b.used ? '' : ' · too few on one side, left out'}</span></th>
      <td class="is-num">${cell(b.before)}</td><td class="is-num">${cell(b.after)}</td>
    </tr>`)}</tbody>
  </table></div>`;
}

function Measures({ tool }) {
  return html`<details class="cmp-more"><summary>Other measures for ${tool.tool}</summary>
    <div class="table-scroll"><table class="data-table ba-table">
      <caption class="sr-only">Other measures for ${tool.tool}, before and after</caption>
      <thead><tr><th scope="col">Measure</th><th scope="col" class="is-num">Before</th><th scope="col" class="is-num">After</th></tr></thead>
      <tbody>${tool.measures.map((m) => html`<tr key=${m.id}><th scope="row"><span class="cell-main">${m.label}</span><span class="cell-sub faint">${m.hint}</span></th><td class="is-num num">${m.before}</td><td class="is-num num">${m.after}</td></tr>`)}</tbody>
    </table></div>
  </details>`;
}

function Tool({ tool }) {
  const compared = tool.state !== 'few';
  return html`<section class="cmp-tool" aria-label=${tool.tool}>
    <header class="cmp-top">
      <h3 class="cmp-name">${tool.tool}</h3>
      <span class="faint small num">${tool.counts.before} → ${plural(tool.counts.after, 'session')}</span>
    </header>
    <p class=${`cmp-title tone-${tool.tone}`}>${tool.title}</p>
    <p class="cmp-text">${tool.text}</p>
    ${compared ? html`<${RangeBar} low=${tool.low} high=${tool.high} pct=${tool.pct} target=${tool.target} tone=${tool.tone} label=${`${tool.title}. ${tool.text}`} />` : null}
    ${tool.average ? html`<p class="cmp-note small"><${Icon} name="info" size=${13} /><span>${tool.average}</span></p>` : null}
    ${compared ? html`<${Sizes} tool=${tool} />` : null}
    <${Weeks} tool=${tool} />
    <${Measures} tool=${tool} />
  </section>`;
}

/** <Compare model={compareModel(quality)} onPick /> */
export function Compare({ model, onPick }) {
  const w = model.windows;
  return html`<div class="compare">
    ${w && w.before && w.after ? html`<p class="windows">
      <span class="window"><span class="window-name">Before</span> <span class="num">${day(w.before.from, LONG)} – ${day(w.before.to, LONG)}</span></span>
      <${Icon} name="arrowRight" size=${14} />
      <span class="window"><span class="window-name">After</span> <span class="num">${day(w.after.from, LONG)} – ${day(w.after.to, LONG)}</span></span>
      <button type="button" class="link-btn small" onClick=${onPick}>Pick another day</button>
    </p>` : null}
    ${model.early ? html`<p class="cmp-note is-warn small"><${Icon} name="alert" size=${13} /><span>${model.early.coordinator} of ${plural(model.early.sessions, 'session')} before that day were already led by the coordinator. If that was Cairn’s, this is not a real “before”: <button type="button" class="link-btn" onClick=${onPick}>pick an earlier day</button>.</span></p>` : null}
    ${model.tools.map((tool) => html`<${Tool} tool=${tool} key=${tool.unit} />`)}
    ${model.tools.length ? null : html`<p class="faint">No session with recorded usage in these two periods.</p>`}
    ${model.checks ? html`<p class="cmp-checks"><strong>Team behaviour.</strong> <span class="num">${fmtPct(model.checks.before, 1)}</span> of checked cases passed before, <span class="num">${fmtPct(model.checks.after, 1)}</span> after${model.checks.unclear ? ': a gap this small can be chance' : ''}.</p>` : null}
    <p class="faint small">Each tool is read on its own: units and tokens are never mixed. The kind of work still differs from one month to the next; for a real test of a change, <code>cairn eval run</code> plays the same tasks with and without it.</p>
  </div>`;
}
