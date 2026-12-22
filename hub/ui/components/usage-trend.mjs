// Credits per day as a column chart, in one native unit at a time (never stacked or summed across units).
// Pointer or arrow keys move a day cursor; the readout above the chart says the day, the value, the unit and
// whether it is exact. A table with every day is one click away (and always in the accessibility tree).
import { html, useState, useMemo, useRef } from '../vendor/preact-htm.mjs';
import { fmtUnit, fmtInt, shortDay, fmtDate } from '../lib/format.mjs';
import { unitMeta } from '../lib/model-usage.mjs';
import { Precision } from './badge.mjs';
import { Segmented } from './controls.mjs';
import { daySpan, spanStats } from '../lib/chart-range.mjs';

const dayLabel = (ymd) => fmtDate(`${ymd}T12:00:00Z`, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
export const dayName = dayLabel;
const tickLabel = (ymd, n) => (n <= 14 ? shortDay(ymd) : fmtDate(`${ymd}T12:00:00Z`, { day: 'numeric', month: 'short', timeZone: 'UTC' }));

// Nice upper bound for the axis: 1, 2 or 5 times a power of ten.
function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v) || 10 * p;
}

/** <UsageTrend series={[{day, weekend, rows, cost:{unit:value}}]} units={[{unit,label,exact}]} /> */
// `shared` = { cursor, setCursor, fallback, span, setSpan }: small multiples read the same day together (hover one, all follow).
export function UsageTrend({ series, units, only = null, tone = null, name = null, shared = null }) {
  // `only`: one unit, no unit switch (the small multiples, one chart per tool, each in its own unit).
  const withDaily = units.filter((u) => (only ? u.unit === only : true) && series.some((d) => d.cost[u.unit] !== undefined));
  const [unit, setUnit] = useState(withDaily[0] ? withDaily[0].unit : null);
  const active = withDaily.find((u) => u.unit === unit) || withDaily[0];
  const u = active ? active.unit : null;
  const values = series.map((d) => (u && typeof d.cost[u] === 'number' ? d.cost[u] : 0));
  const lastWithData = values.reduce((acc, v, i) => (v > 0 ? i : acc), series.length - 1);
  const [ownCursor, setOwnCursor] = useState(null);
  const [ownSpan, setOwnSpan] = useState(null);
  const span = shared ? shared.span : ownSpan;
  const setSpan = shared ? shared.setSpan : setOwnSpan;
  const anchor = useRef(null);
  const cursor = shared ? shared.cursor : ownCursor;
  const setCursor = shared ? shared.setCursor : setOwnCursor;
  const fallback = shared && Number.isInteger(shared.fallback) ? shared.fallback : lastWithData;
  const sel = cursor === null ? fallback : Math.min(cursor, series.length - 1);

  const stats = useMemo(() => {
    const total = values.reduce((s, v) => s + v, 0);
    const active = values.filter((v) => v > 0).length;
    const maxI = values.reduce((m, v, i) => (v > values[m] ? i : m), 0);
    return { total, active, avg: series.length ? total / series.length : 0, maxI, top: niceMax(Math.max(...values, 0)) };
  }, [series, u]);

  if (!active) return null;
  const meta = unitMeta(u, active.exact);
  const n = series.length;
  const slot = 100 / n;
  const bw = slot * (n > 45 ? 0.72 : n > 14 ? 0.66 : 0.52);
  const y = (v) => 100 - (v / stats.top) * 100;
  const fmt = (v) => fmtUnit(u, v);
  // Axis labels share one look: no lone ".0" next to a whole number ("100" and "50", not "50.0").
  const axis = (v) => String(fmt(v)).replace(/\.0(?=\D*$)/, '');
  const every = n <= 14 ? 1 : n <= 31 ? 5 : 15;
  const d = series[sel];
  const summary = `${meta.name} per day over ${n} days: ${fmt(stats.total)} ${meta.label} in total, ${active.exact ? 'exact' : 'estimated'}. Busiest day ${dayLabel(series[stats.maxI].day)} with ${fmt(values[stats.maxI])}. ${stats.active} of ${n} days had usage.`;

  const onKey = (e) => {
    const k = e.key;
    if (k === 'Escape' && span) { e.preventDefault(); setSpan(null); return; }
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(k)) return;
    e.preventDefault();
    const next = k === 'Home' ? 0 : k === 'End' ? n - 1 : Math.max(0, Math.min(n - 1, sel + (k === 'ArrowLeft' ? -1 : 1)));
    setCursor(next);
    // Shift stretches the span from the day it started on; a plain arrow leaves it.
    if (e.shiftKey) { if (!span || anchor.current === null) anchor.current = sel; setSpan(daySpan(anchor.current, next, n)); } else { anchor.current = null; if (span) setSpan(null); }
  };
  const dayAt = (e) => { const r = e.currentTarget.getBoundingClientRect(); return Math.floor(((e.clientX - r.left) / r.width) * n); };
  const onMove = (e) => {
    const i = dayAt(e);
    if (anchor.current !== null && e.buttons === 1) {
      const next = daySpan(anchor.current, i, n);
      if ((span || i !== anchor.current) && (!span || span.from !== next.from || span.to !== next.to)) setSpan(next);
      return;
    }
    if (i >= 0 && i < n && i !== sel) setCursor(i);
  };
  // Drag across days to add them up; a plain click clears.
  const onDown = (e) => {
    if (e.button !== 0) return;
    anchor.current = Math.max(0, Math.min(n - 1, dayAt(e)));
    e.currentTarget.setPointerCapture(e.pointerId);
    if (span) setSpan(null);
  };
  const onUp = () => { anchor.current = null; };
  const picked = span && span.to < n ? spanStats(values, span) : null;
  const change = picked && picked.change !== null ? `${picked.change > 0 ? '+' : ''}${Math.round(picked.change * 100)}% on the ${picked.days === 1 ? 'day' : `${picked.days} days`} before` : null;

  // The day's record count covers every tool: it shows only when this chart's unit is the day's only one.
  return html`<div class=${`trend ${tone ? `series-${tone}` : ''} ${only ? 'is-single' : ''} ${picked ? 'has-span' : ''}`}>
    ${name ? html`<p class="trend-name"><span class=${`swatch series-${tone}`} aria-hidden="true"></span>${name}</p>` : null}
    <div class="trend-top">
      <p class="trend-readout" aria-live="polite">
        ${picked ? html`<span class="trend-day">${dayLabel(series[span.from].day)}${picked.days > 1 ? ` to ${dayLabel(series[span.to].day)}` : ''}</span>
        <span class="trend-value num">${fmt(picked.total)}</span>
        <span class="trend-unit">${meta.label}</span>
        <${Precision} exact=${active.exact} compact />
        <span class="faint small num">${picked.days > 1 ? `${fmt(picked.perDay)} a day` : ''}${change ? `${picked.days > 1 ? ', ' : ''}${change}` : ''}</span>` : html`<span class="trend-day">${dayLabel(d.day)}${d.weekend ? html` <span class="faint">· weekend</span>` : null}</span>
        <span class="trend-value num">${fmt(values[sel])}</span>
        <span class="trend-unit">${meta.label}</span>
        <${Precision} exact=${active.exact} compact />
        <span class="faint small num">${!(values[sel] > 0) ? (d.recorded ? 'no usage' : 'no usage recorded') : d.rows && Object.keys(d.cost || {}).length <= 1 ? `${fmtInt(d.rows)} usage records` : null}</span>`}
      </p>
      ${stats.avg > 0 ? html`<span class="trend-avg-key small"><span class="trend-avg-swatch" aria-hidden="true"></span>Average <span class="num">${fmt(stats.avg)}</span> ${meta.label}/day</span>` : null}
      ${withDaily.length > 1 && !only ? html`<${Segmented} size="sm" label="Unit of the chart" value=${u} onChange=${(v) => { setUnit(v); setCursor(null); }}
        options=${withDaily.map((x) => ({ value: x.unit, label: `${x.label}${x.exact ? '' : ' (est.)'}` }))} />` : null}
    </div>
    <div class="trend-frame">
      <div class="trend-axis num" aria-hidden="true"><span>${axis(stats.top)}</span><span>${axis(stats.top / 2)}</span><span>0</span></div>
      <div class="trend-plot" tabindex="0" role="group" aria-label=${`${summary} Use the left and right arrow keys to read each day.`}
        onKeyDown=${onKey} onPointerMove=${onMove} onPointerLeave=${() => { if (anchor.current === null) setCursor(null); }} onPointerDown=${onDown} onPointerUp=${onUp} onPointerCancel=${onUp}>
        <svg class="trend-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <line class="trend-grid" x1="0" x2="100" y1="0.5" y2="0.5" vector-effect="non-scaling-stroke" />
          <line class="trend-grid" x1="0" x2="100" y1="50" y2="50" vector-effect="non-scaling-stroke" />
          <line class="trend-base" x1="0" x2="100" y1="99.6" y2="99.6" vector-effect="non-scaling-stroke" />
          ${picked ? html`<rect class="trend-span" x=${span.from * slot} y="0" width=${picked.days * slot} height="100" vector-effect="non-scaling-stroke" />` : null}
          <rect class="trend-cursor" x=${sel * slot} y="0" width=${slot} height="100" />
          ${values.map((v, i) => {
            const h = v > 0 ? Math.max(1.2, 100 - y(v)) : 0;
            const cls = `trend-bar ${series[i].weekend ? 'is-weekend' : ''} ${i === sel ? 'is-on' : ''} ${v > 0 ? '' : 'is-zero'} ${picked && i >= span.from && i <= span.to ? 'is-in' : ''}`;
            return v > 0
              ? html`<rect class=${cls} x=${i * slot + (slot - bw) / 2} y=${100 - h} width=${bw} height=${h} />`
              : html`<rect class=${cls} x=${i * slot + (slot - bw) / 2} y="98.4" width=${bw} height="1.2" />`;
          })}
          ${stats.avg > 0 ? html`<line class="trend-avg" x1="0" x2="100" y1=${y(stats.avg)} y2=${y(stats.avg)} vector-effect="non-scaling-stroke" />` : null}
        </svg>
      </div>
      <div class="trend-ticks num" aria-hidden="true">
        ${series.map((s, i) => html`<span class=${`${i === sel ? 'is-on' : ''} ${s.weekend ? 'is-weekend' : ''}`}>${(n - 1 - i) % every === 0 ? tickLabel(s.day, n) : ''}</span>`)}
      </div>
    </div>
    ${only ? null : html`<details class="trend-table">
      <summary>Show every day as a table</summary>
      <div class="table-scroll">
        <table class="data-table">
          <caption class="sr-only">Usage per day, ${n} days, native units kept apart</caption>
          <thead><tr><th scope="col">Day</th>${withDaily.map((x) => html`<th scope="col" class="is-num">${x.label} <${Precision} exact=${x.exact} compact /></th>`)}<th scope="col" class="is-num">Usage records</th></tr></thead>
          <tbody>
            ${[...series].reverse().map((s) => html`<tr>
              <th scope="row">${dayLabel(s.day)}</th>
              ${withDaily.map((x) => html`<td class="is-num num">${typeof s.cost[x.unit] === 'number' ? fmtUnit(x.unit, s.cost[x.unit]) : '–'}</td>`)}
              <td class="is-num num">${fmtInt(s.rows)}</td>
            </tr>`)}
          </tbody>
        </table>
      </div>
    </details>`}
  </div>`;
}
