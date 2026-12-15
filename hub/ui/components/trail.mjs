// The fortnight trail (Home hero): the last 14 days as a landscape. Each day is a cairn, each stone one
// session; the ground rises with the brain; contour lines of the hill behind. Pure SVG, attributes only.
// Arrival (once per page load): the ground line draws, the stones settle day by day, today's capstone last.
// Data comes from lib/model-home.mjs (trailDays, trailGround, trailSummary).
import { html, useState, useRef } from '../vendor/preact-htm.mjs';
import { plural, fmtInt, fmtDate } from '../lib/format.mjs';

const W = 1300;
const H = 400;
const X0 = 500;
const X1 = 1226;
const BASE = 352;
const RISE = 120;
const MAX_STONES = 8;
const STONE_W = 50;
const STONE_H = 12.5;
const SAFE_R = W - 44; // labels stay inside the page padding on the right
const CARD_W = 220;

let arrived = false; // one authored arrival per page load: later renders show the final state at once

// Seeded random from a string, so a day's stones keep their shape between renders.
function seeded(key) {
  let h = 2166136261;
  for (const ch of String(key)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  let s = (h >>> 0) % 2147483646 + 1;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647);
}

// One stone: an irregular split-slab hexagon centred on (cx, cy).
function stonePath(cx, cy, w, h, rnd) {
  const j = () => rnd() - 0.5;
  const pts = [
    [-0.5 + j() * 0.06, 0.15 + j() * 0.2], [-0.36 + j() * 0.08, -0.5], [0.12 + j() * 0.2, -0.56 + j() * 0.1],
    [0.5 + j() * 0.05, -0.12 + j() * 0.2], [0.42 + j() * 0.06, 0.5], [-0.2 + j() * 0.2, 0.55],
  ];
  return `M${pts.map(([x, y]) => `${(cx + x * w).toFixed(1)} ${(cy + y * h).toFixed(1)}`).join(' L')}Z`;
}

// A smooth line through points (Catmull-Rom as cubic Béziers).
function smooth(all) {
  let d = `M${all[0][0]} ${all[0][1].toFixed(1)}`;
  for (let i = 0; i < all.length - 1; i++) {
    const p0 = all[i - 1] || all[i]; const p1 = all[i]; const p2 = all[i + 1]; const p3 = all[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}

// Contour rings around an off-canvas summit, every fifth ring stronger (as on survey maps). Computed once.
const CONTOURS = Array.from({ length: 11 }, (_, r) => {
  const R = 40 + r * 30; let d = '';
  for (let a = 0; a <= 72; a++) {
    const t = (a / 72) * Math.PI * 2;
    const rr = R * (1 + 0.09 * Math.sin(3 * t + r * 0.7) + 0.05 * Math.sin(5 * t - r * 1.3));
    d += `${a ? 'L' : 'M'}${(1120 + rr * 1.7 * Math.cos(t)).toFixed(1)} ${(40 + rr * 0.75 * Math.sin(t)).toFixed(1)}`;
  }
  return { d: `${d}Z`, index: r % 5 === 4 };
});
const STRATA = Array.from({ length: Math.ceil((H - 120) / 6) }, (_, i) => `M0 ${120 + i * 6}H${W}`).join('');

const dayWord = (d) => fmtDate(d.date, { weekday: 'short' });
const longDay = (d) => fmtDate(d.date, { weekday: 'long', day: 'numeric', month: 'long' });

// The day card: drawn in the SVG (attributes only, CSP-safe), above the day's cairn, kept inside the view.
function DayCard({ d, x, top, changed, toolNames, toolSeries, left }) {
  const tools = Object.entries(d.bySource).sort((a, b) => (b[1] - a[1]) || String(toolNames[a[0]] || a[0]).localeCompare(String(toolNames[b[0]] || b[0])));
  const lines = 2 + Math.max(tools.length, d.sessions ? 0 : 1) + 1;
  const h = 22 + lines * 20;
  const cx = Math.max(left + 8, Math.min(SAFE_R - CARD_W, x - CARD_W / 2));
  const cy = Math.max(-40, top - h - 14);
  let ty = cy + 30;
  const row = () => { const y = ty; ty += 20; return y; };
  return html`<g class="trail-card" aria-hidden="true">
    <rect class="trail-card-box" x=${cx} y=${cy} width=${CARD_W} height=${h} rx="6" />
    <path class="trail-card-pin" d=${`M${x - 6} ${cy + h} L${x} ${cy + h + 7} L${x + 6} ${cy + h}Z`} />
    <text class="trail-card-title" x=${cx + 14} y=${row()}>${longDay(d)}${d.isToday ? ', today' : ''}</text>
    <text class="trail-card-sub" x=${cx + 14} y=${row()}>${d.sessions ? plural(d.sessions, 'session') : 'No session'}</text>
    ${tools.map(([src, c]) => { const y = row(); return html`<g key=${src}>
      <rect class=${`trail-card-sw series-${toolSeries[src] || 0}`} x=${cx + 14} y=${y - 9} width="9" height="9" rx="2" />
      <text class="trail-card-line" x=${cx + 30} y=${y}>${toolNames[src] || src}</text>
      <text class="trail-card-num" x=${cx + CARD_W - 14} y=${y} text-anchor="end">${fmtInt(c)}</text>
    </g>`; })}
    ${d.sessions ? null : html`<text class="trail-card-line is-quiet" x=${cx + 14} y=${row()}>A rest day on the trail</text>`}
    <text class="trail-card-line" x=${cx + 14} y=${row()}>Notes changed</text>
    <text class="trail-card-num" x=${cx + CARD_W - 14} y=${ty - 20} text-anchor="end">${changed === null ? '–' : fmtInt(changed)}</text>
  </g>`;
}

/**
 * <Trail days ground summary toolNames toolSeries loading? crop? />
 * days: trailDays(); ground: trailGround(); summary: trailSummary(); toolNames: source -> name;
 * toolSeries: source -> series number (the tool's colour, from the Credits by tool meters).
 * Hover a day, or focus the trail and use the arrow keys, to see that day's card: sessions per tool, notes changed.
 * crop: narrow windows draw only the fortnight, without the trailhead under the greeting.
 * loading: draws the ground only (final height, no stones), so nothing moves when the data arrives.
 */
export function Trail({ days = [], ground = null, summary = null, toolNames = {}, toolSeries = {}, loading = false, crop = false }) {
  const [active, setActive] = useState(null);
  const [focusDay, setFocusDay] = useState(null);
  const ref = useRef(null);
  const n = days.length || 14;
  const levels = ground ? ground.levels : days.map(() => 0);
  const lo = Math.min(...levels); const hi = Math.max(...levels);
  // A few notes must not look like a mountain: the full rise needs at least 40 notes of change.
  const span = Math.max(hi - lo, 40);
  const yOf = (v) => (hi > lo ? BASE - 26 - ((v - lo) / span) * RISE : BASE - 40);
  const xs = Array.from({ length: n }, (_, i) => X0 + i * ((X1 - X0) / (n - 1)));
  const pts = xs.map((x, i) => [x, yOf(levels[i] ?? lo)]);
  const line = smooth([[-10, BASE - 6], [190, BASE - 10], [390, BASE - 18], ...pts, [W + 10, pts[pts.length - 1][1] - 10]]);
  const area = `${line} L${W + 10} ${H} L-10 ${H} Z`;
  const first = !arrived && !loading;
  if (!loading) arrived = true;
  const quiet = !summary || summary.quiet;
  const left = crop ? X0 - 70 : 0;
  const top = crop ? 60 : 0;

  const title = 'The last 14 days as a trail';
  const desc = loading ? 'Loading the last 14 days.'
    : quiet ? 'No session recorded in the last 14 days yet. Each stone will be one working session.'
      : `One cairn per day; each stone is one session. ${plural(summary.total, 'session')} in 14 days on ${plural(summary.activeDays, 'day')}${summary.busiestCount > 1 ? `, busiest ${summary.busiest.slice(0, 2).map(longDay).join(' and ')} with ${summary.busiestCount}` : ''}. ${plural(summary.today, 'session')} today.${ground && ground.end ? ` The ground rises with your brain, now ${fmtInt(ground.end)} notes.` : ''}`;

  // Stones of one day, base first, grouped by tool (the busiest tool at the base), each in its tool's colour.
  const stacks = days.map((d, i) => {
    const x = xs[i]; let y = pts[i][1] + 2;
    const rnd = seeded(d.day);
    const order = Object.entries(d.bySource).sort((a, b) => (b[1] - a[1]) || String(a[0]).localeCompare(String(b[0]))).flatMap(([src, c]) => Array.from({ length: c }, () => src));
    const shown = Math.min(d.sessions, MAX_STONES);
    const stones = [];
    for (let k = 0; k < shown; k++) {
      const w = STONE_W - Math.min(k, 5) * 5 + (rnd() - 0.5) * 5; const h = STONE_H - Math.min(k, 5) * 0.6;
      const off = (rnd() - 0.5) * 6;
      const cap = d.isToday && k === shown - 1;
      const series = toolSeries[order[k]] || 0;
      stones.push({ cap, series, d: stonePath(x + off, y - h / 2, w, h, rnd), k });
      y -= h + 2.5;
    }
    return { x, top: y, stones };
  });
  const changedOf = (i) => (ground && Array.isArray(ground.changed) ? ground.changed[i] ?? 0 : null);
  const shownDay = active ?? focusDay;
  const move = (e) => {
    const cur = focusDay ?? n - 1;
    const next = e.key === 'ArrowLeft' ? cur - 1 : e.key === 'ArrowRight' ? cur + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
    if (next === null) return;
    e.preventDefault();
    setFocusDay(Math.max(0, Math.min(n - 1, next)));
  };
  const focusText = shownDay !== null && days[shownDay]
    ? `${longDay(days[shownDay])}: ${days[shownDay].sessions ? plural(days[shownDay].sessions, 'session') : 'no session'}${Object.keys(days[shownDay].bySource).length ? ` (${Object.entries(days[shownDay].bySource).map(([s, c]) => `${toolNames[s] || s} ${c}`).join(', ')})` : ''}${changedOf(shownDay) !== null ? `, ${plural(changedOf(shownDay), 'note')} changed` : ''}` : '';
  // The invite sits above the tallest of the last three cairns, so it never lands on a stack.
  const inviteY = Math.min(...stacks.slice(-3).map((s) => s.top)) - 14;

  return html`<div class="hm-trail-wrap">
  <svg ref=${ref} class=${`trail ${first ? 'is-arriving' : ''} ${quiet && !loading ? 'is-quiet' : ''} ${shownDay !== null ? 'has-active' : ''}`} viewBox=${`${left} ${top} ${W - left} ${H - top}`} preserveAspectRatio="xMaxYMax meet"
    role="img" aria-labelledby="trail-title trail-desc" tabindex=${loading || !days.length ? null : '0'}
    onKeyDown=${move} onFocus=${() => setFocusDay((v) => v ?? n - 1)} onBlur=${() => setFocusDay(null)}>
    <title id="trail-title">${title}</title>
    <desc id="trail-desc">${desc} Focus it and use the arrow keys to read one day.</desc>
    <defs><clipPath id="trail-ground"><path d=${area} /></clipPath></defs>
    <g class="trail-contours" aria-hidden="true">${CONTOURS.map((c) => html`<path class=${c.index ? 'contour is-index' : 'contour'} d=${c.d} />`)}</g>
    <path class="trail-ground" d=${area} />
    <g class="trail-strata" clip-path="url(#trail-ground)"><path d=${STRATA} /></g>
    <path class="trail-line" d=${line} pathLength="1" />
    ${ground && ground.end && !loading ? html`
      ${ground.known ? html`<text class="trail-axis" x=${X0 - 34} y=${pts[0][1] + 30} text-anchor="end">${fmtInt(ground.start)} notes</text>` : null}
      <text class="trail-axis" x=${SAFE_R} y=${Math.min(H - 40, pts[n - 1][1] + 30)} text-anchor="end">${fmtInt(ground.end)} notes</text>` : null}
    ${days.map((d, i) => {
      const { x, top: y, stones } = stacks[i];
      const label = d.isToday ? 'Today' : (i === 0 || d.date.getDay() === 1) ? `${dayWord(d)} ${d.date.getDate()}` : String(d.date.getDate());
      return html`<g class=${`trail-cairn ${i < n - 7 ? 'is-past' : ''} ${d.isToday ? 'is-today' : ''} ${shownDay === i ? 'is-active' : ''}`} data-d=${String(i)} key=${d.day}
        onMouseEnter=${() => setActive(i)} onMouseLeave=${() => setActive(null)}>
        <rect class="trail-hit" x=${x - 26} y="40" width="52" height=${H - 40} />
        ${d.sessions === 0 && !loading ? html`<path class="trail-rest" d=${`M${x - 4} ${pts[i][1] + 0.5}h8`} />` : null}
        ${stones.map((st) => html`<path class=${`trail-stone ${st.series ? `series-${st.series}` : ''} ${st.cap ? 'is-cap' : ''}`} data-k=${String(st.k)} d=${st.d} />`)}
        <text class=${`trail-day ${d.isWeekend ? 'is-weekend' : ''} ${d.isToday ? 'is-today' : ''}`} x=${x} y=${H - 12} text-anchor="middle">${label}</text>
        ${!loading && d.sessions > 1 && shownDay !== i && (d.sessions > MAX_STONES || (summary && d.sessions === summary.busiestCount)) ? html`<text class="trail-val is-quiet" x=${x} y=${y - 8} text-anchor="middle">${fmtInt(d.sessions)}</text>` : null}
      </g>`;
    })}
    ${!loading && days.length && days[n - 1].sessions === 0 && shownDay === null ? html`<g class="trail-invite">
      <path class="trail-stone is-ghost" d=${stonePath(xs[n - 1], pts[n - 1][1] - 4, STONE_W, STONE_H, seeded('ghost'))} />
      <text class="trail-val is-invite" x=${Math.min(SAFE_R, xs[n - 1] + 26)} y=${inviteY} text-anchor="end">${quiet ? 'Your first session places the first stone' : 'Today’s first stone goes here'}</text>
    </g>` : null}
    ${!loading && shownDay !== null && days[shownDay] ? html`<${DayCard} d=${days[shownDay]} x=${xs[shownDay]} top=${stacks[shownDay].top} changed=${changedOf(shownDay)} toolNames=${toolNames} toolSeries=${toolSeries} left=${left} />` : null}
  </svg>
  <p class="sr-only" aria-live="polite">${focusDay !== null ? focusText : ''}</p>
  </div>`;
}
