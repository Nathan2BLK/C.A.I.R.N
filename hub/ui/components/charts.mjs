// Hand-written SVG charts. Colours come from CSS (currentColor and classes), so they follow theme and accent live.
import { html } from '../vendor/preact-htm.mjs';
import { fmtCredits, shortDay } from '../lib/format.mjs';

/** <Sparkline values={[n…]} width={120} height={32} label="…" /> trend line with soft area and last-point dot. */
export function Sparkline({ values = [], width = 120, height = 32, label }) {
  if (!values.length) return null;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const step = values.length > 1 ? (width - 4) / (values.length - 1) : 0;
  const pts = values.map((v, i) => [2 + i * step, height - 3 - ((v - min) / span) * (height - 6)]);
  const line = pts.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ');
  const area = `M${pts[0][0]},${height} L${line.replace(/ /g, ' L')} L${pts[pts.length - 1][0]},${height} Z`;
  const last = pts[pts.length - 1];
  return html`<svg class="chart sparkline" width=${width} height=${height} viewBox=${`0 0 ${width} ${height}`} role=${label ? 'img' : undefined} aria-label=${label} aria-hidden=${label ? undefined : 'true'}>
    <path class="spark-area" d=${area} />
    <polyline class="spark-line" points=${line} />
    <circle class="spark-dot" cx=${last[0]} cy=${last[1]} r="2.6" />
  </svg>`;
}

/**
 * <Bars items={[{label, value, display, tone?, title?}]} max? label />
 * Horizontal bars with labels and values in text, so the numbers never depend on the bar.
 */
export function Bars({ items = [], max, label }) {
  const top = max || Math.max(...items.map((i) => i.value), 1);
  return html`<ul class="bars" aria-label=${label}>
    ${items.map((it) => html`<li class="bar-row" title=${it.title}>
      <span class="bar-label truncate">${it.label}</span>
      <svg class="bar-track" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
        <rect class="bar-bg" x="0" y="0" width="100" height="8" rx="4" />
        <rect class=${`bar-fill tone-${it.tone || 'accent'}`} x="0" y="0" width=${Math.max(1.5, (it.value / top) * 100)} height="8" rx="4" />
      </svg>
      <span class="bar-value num">${it.display ?? it.value}</span>
    </li>`)}
  </ul>`;
}

/**
 * <ArcGauge value={62.8} min={0} max={100} target={30} targetLabel="goal" tone="ok|warn|accent" display="62.8%" caption="fewer credits" />
 * A 180° arc (the brand's arc shape). The target is a tick on the arc; the value is written in text.
 */
export function ArcGauge({ value, min = 0, max = 100, target, tone = 'accent', display, caption, label, size = 132 }) {
  const r = 50; const cx = 60; const cy = 58;
  const clamp = (v) => Math.min(1, Math.max(0, (v - min) / (max - min)));
  const pt = (f, rad = r) => { const a = Math.PI * (1 - f); return [cx + rad * Math.cos(a), cy - rad * Math.sin(a)]; };
  const arc = (f) => { const [x, y] = pt(f); return `M${cx - r},${cy} A${r},${r} 0 0 1 ${x.toFixed(2)},${y.toFixed(2)}`; };
  const f = value === null || value === undefined ? 0 : clamp(value);
  const tf = target === undefined ? null : clamp(target);
  const [t1x, t1y] = tf === null ? [0, 0] : pt(tf, r - 9);
  const [t2x, t2y] = tf === null ? [0, 0] : pt(tf, r + 9);
  // A figure may not take role="img" (axe aria-allowed-role): the drawing carries the label, the caption stays visible text.
  return html`<figure class=${`gauge tone-${tone}${value === null || value === undefined ? ' is-empty' : ''}`}>
    <svg width=${size} height=${size * 0.62} viewBox="0 0 120 74" role="img" aria-label=${label}>
      <path class="gauge-track" d=${`M${cx - r},${cy} A${r},${r} 0 0 1 ${cx + r},${cy}`} />
      ${f > 0 ? html`<path class="gauge-fill" d=${arc(f)} />` : null}
      ${tf !== null ? html`<line class="gauge-target" x1=${t1x} y1=${t1y} x2=${t2x} y2=${t2y} />` : null}
    </svg>
    <figcaption class="gauge-text" aria-hidden="true">${display !== undefined ? html`<span class="gauge-value num">${display}</span>` : null}${caption ? html`<span class="gauge-caption">${caption}</span>` : null}</figcaption>
  </figure>`;
}

/**
 * <WeekRoute days={[{day:'2026-12-07', value:nano}]} now={Date} unitLabel="AIU" />
 * The week as a flight route: Monday departs, Sunday arrives. Each station is a day; its size is that day's
 * credits. The travelled part is solid, the rest dashed; a small aircraft marks "now". A hidden table carries the data.
 */
export function WeekRoute({ days = [], now = new Date(), unitLabel = 'AIU', exact = true, format = fmtCredits }) {
  const W = 1000; const H = 236;
  const P0 = [40, 188]; const C = [500, -36]; const P2 = [960, 188];
  const B = (t) => [
    (1 - t) ** 2 * P0[0] + 2 * (1 - t) * t * C[0] + t ** 2 * P2[0],
    (1 - t) ** 2 * P0[1] + 2 * (1 - t) * t * C[1] + t ** 2 * P2[1],
  ];
  const D = (t) => [2 * (1 - t) * (C[0] - P0[0]) + 2 * t * (P2[0] - C[0]), 2 * (1 - t) * (C[1] - P0[1]) + 2 * t * (P2[1] - C[1])];
  const todayIso = now.toISOString().slice(0, 10);
  let idx = days.findIndex((d) => d.day === todayIso);
  if (idx < 0) idx = days.length - 1;
  const n = Math.max(days.length - 1, 1);
  const tNow = Math.min(1, (idx + now.getHours() / 24) / n);
  // split the quadratic at tNow (de Casteljau) for the travelled part
  const Q0 = [P0[0] + (C[0] - P0[0]) * tNow, P0[1] + (C[1] - P0[1]) * tNow];
  const S = B(tNow);
  const travelled = `M${P0[0]},${P0[1]} Q${Q0[0].toFixed(1)},${Q0[1].toFixed(1)} ${S[0].toFixed(1)},${S[1].toFixed(1)}`;
  const full = `M${P0[0]},${P0[1]} Q${C[0]},${C[1]} ${P2[0]},${P2[1]}`;
  const max = Math.max(...days.map((d) => d.value || 0), 1);
  const tan = D(tNow);
  const angle = (Math.atan2(tan[1], tan[0]) * 180) / Math.PI + 90;
  const total = days.reduce((s, d) => s + (d.value || 0), 0);
  const summary = `Credits this week by day: ${days.map((d) => `${shortDay(d.day)} ${d.value === null ? 'no data' : format(d.value)}`).join(', ')}. Total ${format(total)} ${unitLabel}, ${exact ? 'exact' : 'estimated'}.`;
  return html`<figure class="week-route">
    <svg viewBox=${`0 0 ${W} ${H}`} role="img" aria-label=${summary} preserveAspectRatio="xMidYMid meet">
      <path class="route-ground" d=${`M8,${H - 10} H${W - 8}`} />
      <path class="route-full" d=${full} />
      <path class="route-travelled" d=${travelled} pathLength="1" />
      ${days.map((d, i) => {
        const t = i / n; const [x, y] = B(t);
        const past = i < idx; const today = i === idx; const future = i > idx;
        const r = d.value ? 4 + 10 * Math.sqrt(d.value / max) : 3.5;
        return html`<g class=${`station ${past ? 'is-past' : ''} ${today ? 'is-today' : ''} ${future ? 'is-future' : ''}`}>
          ${today ? html`<circle class="station-halo" cx=${x} cy=${y} r=${r + 7} />` : null}
          <circle class="station-dot" cx=${x} cy=${y} r=${future ? 4 : r} />
          ${!future && d.value !== null ? html`<text class="station-value" x=${x} y=${y - r - 10} text-anchor="middle">${format(d.value)}</text>` : null}
          <text class="station-day" x=${x} y=${y + (future ? 4 : r) + 22} text-anchor="middle">${today ? 'Today' : shortDay(d.day)}</text>
        </g>`;
      })}
      <g class="route-plane" transform=${`translate(${S[0].toFixed(1)} ${S[1].toFixed(1)}) rotate(${angle.toFixed(1)}) translate(-11 -11) scale(0.92)`}>
        <path d="M10.5 20.5 12 17l-1-5-6.5 2v-1.5L11 8.5V4.8a1.2 1.2 0 0 1 2 0v3.7l6.5 4V14L13 12l-1 5 1.5 3.5L12 20l-1.5.5Z" />
      </g>
    </svg>
  </figure>`;
}
