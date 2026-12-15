// The fortnight trail (Home hero): the last 14 days as a landscape. Each day is a cairn, each stone one
// session; the ground rises with the brain; contour lines of the hill behind. Pure SVG, attributes only.
// Arrival (once per page load): the ground line draws, the stones settle day by day, today's capstone last.
// Data comes from lib/model-home.mjs (trailDays, trailGround, trailSummary).
import { html } from '../vendor/preact-htm.mjs';
import { plural, fmtInt, fmtDate } from '../lib/format.mjs';

const W = 1300;
const H = 300;
const X0 = 540;
const X1 = 1236;
const BASE = 262;
const RISE = 104;
const MAX_STONES = 8;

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
    d += `${a ? 'L' : 'M'}${(1120 + rr * 1.7 * Math.cos(t)).toFixed(1)} ${(30 + rr * 0.6 * Math.sin(t)).toFixed(1)}`;
  }
  return { d: `${d}Z`, index: r % 5 === 4 };
});
const STRATA = Array.from({ length: Math.ceil((H - 96) / 6) }, (_, i) => `M0 ${96 + i * 6}H${W}`).join('');

const dayWord = (d) => fmtDate(d.date, { weekday: 'short' });
const longDay = (d) => fmtDate(d.date, { weekday: 'long', day: 'numeric', month: 'long' });

/**
 * <Trail days ground summary toolNames loading? />
 * days: trailDays(); ground: trailGround(); summary: trailSummary(); toolNames: source -> name (for hover titles).
 * crop: narrow windows draw only the fortnight, without the trailhead under the greeting.
 * loading: draws the ground only (final height, no stones), so nothing moves when the data arrives.
 */
export function Trail({ days = [], ground = null, summary = null, toolNames = {}, loading = false, crop = false }) {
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

  const title = 'The last 14 days as a trail';
  const desc = loading ? 'Loading the last 14 days.'
    : quiet ? 'No session recorded in the last 14 days yet. Each stone will be one working session.'
      : `One cairn per day; each stone is one session. ${plural(summary.total, 'session')} in 14 days on ${plural(summary.activeDays, 'day')}${summary.busiestCount > 1 ? `, busiest ${summary.busiest.slice(0, 2).map(longDay).join(' and ')} with ${summary.busiestCount}` : ''}. ${plural(summary.today, 'session')} today.${ground && ground.end ? ` The ground rises with your brain, now ${fmtInt(ground.end)} notes.` : ''}`;

  return html`<svg class=${`trail ${first ? 'is-arriving' : ''} ${quiet && !loading ? 'is-quiet' : ''}`} viewBox=${crop ? `${X0 - 70} 0 ${W - X0 + 70} ${H}` : `0 0 ${W} ${H}`} preserveAspectRatio="xMaxYMax meet" role="img" aria-labelledby="trail-title trail-desc">
    <title id="trail-title">${title}</title>
    <desc id="trail-desc">${desc}</desc>
    <defs><clipPath id="trail-ground"><path d=${area} /></clipPath></defs>
    <g class="trail-contours" aria-hidden="true">${CONTOURS.map((c) => html`<path class=${c.index ? 'contour is-index' : 'contour'} d=${c.d} />`)}</g>
    <path class="trail-ground" d=${area} />
    <g class="trail-strata" clip-path="url(#trail-ground)"><path d=${STRATA} /></g>
    <path class="trail-line" d=${line} pathLength="1" />
    ${ground && ground.end && !loading ? html`
      ${ground.known ? html`<text class="trail-axis" x=${X0 - 30} y=${pts[0][1] + 30} text-anchor="end">${fmtInt(ground.start)} notes</text>` : null}
      <text class="trail-axis" x=${W - 6} y=${pts[n - 1][1] + 26} text-anchor="end">${fmtInt(ground.end)} notes</text>` : null}
    ${days.map((d, i) => {
      const x = xs[i]; let y = pts[i][1] + 2;
      const rnd = seeded(d.day);
      const shown = Math.min(d.sessions, MAX_STONES);
      const stones = [];
      for (let k = 0; k < shown; k++) {
        const w = 38 - Math.min(k, 5) * 4.4 + (rnd() - 0.5) * 4; const h = 8.6 - Math.min(k, 5) * 0.45;
        const off = (rnd() - 0.5) * 5;
        const cap = d.isToday && k === shown - 1;
        stones.push(html`<path class=${`trail-stone ${cap ? 'is-cap' : ''}`} data-k=${String(k)} d=${stonePath(x + off, y - h / 2, w, h, rnd)} />`);
        y -= h + 2;
      }
      const label = d.isToday ? 'Today' : (i === 0 || d.date.getDay() === 1) ? `${dayWord(d)} ${d.date.getDate()}` : String(d.date.getDate());
      const tools = Object.entries(d.bySource).map(([s, c]) => `${toolNames[s] || s} ${c}`).join(', ');
      const tip = `${longDay(d)}: ${d.sessions ? plural(d.sessions, 'session') : 'no session'}${tools && Object.keys(d.bySource).length > 1 ? ` (${tools})` : ''}`;
      return html`<g class=${`trail-cairn ${i < n - 7 ? 'is-past' : ''} ${d.isToday ? 'is-today' : ''}`} data-d=${String(i)} key=${d.day}>
        <title>${tip}</title>
        <rect class="trail-hit" x=${x - 22} y="40" width="44" height=${H - 40} />
        ${d.sessions === 0 && !loading ? html`<path class="trail-rest" d=${`M${x - 3} ${pts[i][1] + 0.5}h6`} />` : null}
        ${stones}
        <text class=${`trail-day ${d.isWeekend ? 'is-weekend' : ''} ${d.isToday ? 'is-today' : ''}`} x=${x} y=${H - 12} text-anchor="middle">${label}</text>
        ${!loading && d.isToday && d.sessions > 0 ? html`<text class="trail-val" x=${x} y=${y - 12} text-anchor="end" dx="22">${d.sessions === 1 ? '1 session today' : `${fmtInt(d.sessions)} sessions today`}</text>` : null}
        ${!loading && !d.isToday && d.sessions > MAX_STONES ? html`<text class="trail-val is-quiet" x=${x} y=${y - 9} text-anchor="middle">${fmtInt(d.sessions)}</text>` : null}
        ${!loading && i < n - 3 && summary && d.sessions === summary.busiestCount && d.sessions > 1 && d.sessions <= MAX_STONES ? html`<text class="trail-val is-quiet" x=${x} y=${y - 9} text-anchor="middle">${fmtInt(d.sessions)}</text>` : null}
      </g>`;
    })}
    ${!loading && days.length && days[n - 1].sessions === 0 ? html`<g class="trail-invite">
      <path class="trail-stone is-ghost" d=${stonePath(xs[n - 1], pts[n - 1][1] - 3, 38, 9, seeded('ghost'))} />
      <text class="trail-val is-invite" x=${xs[n - 1] + 22} y=${pts[n - 1][1] - 22} text-anchor="end">${quiet ? 'Your first session places the first stone' : 'Today’s first stone goes here'}</text>
    </g>` : null}
  </svg>`;
}
