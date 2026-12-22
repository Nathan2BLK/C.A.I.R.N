// The Quality signature: every run of the behaviour checks as a waymark on a trail. A run where every
// check held is a "carry on" blaze (two bars); a run with failing checks is an amber dot, and a "wrong way" X
// only when the pass rate also fell versus the run before (critique Q1).
// The trail climbs with the share of cases that passed. Data: scenariosModel().history plus the current run.
import { html } from '../vendor/preact-htm.mjs';
import { fmtPct, plural, fmtDate } from '../lib/format.mjs';

// A dip of a point or less from one run to the next is the usual wobble, not a wrong turn.
const FELL = 0.01;
const W = 900; const H = 120; const PADX = 40; const TOPY = 26; const BOTY = 84;

/** trailPoints(history) -> [{ at, passRate, fail, x, y, ok, last }] oldest first; y scale fits the range seen. Pure. */
export function trailPoints(history = []) {
  const runs = [...history].filter((h) => typeof h.passRate === 'number').sort((a, b) => String(a.at).localeCompare(String(b.at)));
  if (!runs.length) return [];
  const lo = Math.min(...runs.map((r) => r.passRate)); const hi = Math.max(...runs.map((r) => r.passRate));
  const min = Math.max(0, Math.min(lo, hi - 0.02)); const span = Math.max(0.02, hi - min);
  return runs.map((r, i) => ({
    ...r, ok: !(r.fail > 0), last: i === runs.length - 1,
    // ok: every check held. fell: some check failed AND the pass rate dropped by more than a point versus the run before (the only red cross).
    // turn: some check failed but the rate held, wobbled or rose: a plain amber dot, so a rising trail never reads as six failures.
    kind: !(r.fail > 0) ? 'ok' : i > 0 && runs[i - 1].passRate - r.passRate > FELL ? 'fell' : 'turn',
    x: runs.length === 1 ? W / 2 : PADX + ((W - PADX * 2) * i) / (runs.length - 1),
    y: BOTY - ((r.passRate - min) / span) * (BOTY - TOPY),
  }));
}

export function QualityTrail({ history = [] }) {
  const pts = trailPoints(history);
  if (pts.length < 2) return html`<p class="faint small qt-empty">The trail starts after two runs: each run of the checks leaves one mark here.</p>`;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const when = (at) => fmtDate(at, { day: 'numeric', month: 'short' });
  return html`<figure class="qt">
    <svg class="qt-svg" viewBox=${`0 0 ${W} ${H}`} role="img" aria-labelledby="qt-t qt-d">
      <title id="qt-t">Behaviour checks, last ${plural(pts.length, 'run')}</title>
      <desc id="qt-d">${pts.map((p) => `${when(p.at)}: ${fmtPct(p.passRate, 1)} of cases passed, ${p.ok ? 'no check failing' : plural(p.fail, 'check') + ' failing'}`).join('. ')}.</desc>
      <path class="qt-contour" d=${`M0 ${BOTY + 14} H${W}`} />
      <path class="qt-path trail-draw" pathLength="1" d=${d} />
      ${pts.map((p, i) => html`<g class=${`qt-mark is-${p.kind} ${p.last ? 'is-last' : ''}`} key=${i}>
        ${p.kind === 'turn'
          ? html`<circle class="qt-dot" cx=${p.x} cy=${p.y} r="6" />`
          : html`<rect class="qt-blaze" x=${p.x - 11} y=${p.y - 11} width="22" height="22" rx="3" />`}
        ${p.kind === 'ok'
          ? html`<path class="qt-glyph" d=${`M${p.x - 6} ${p.y - 3}h12M${p.x - 6} ${p.y + 3}h12`} />`
          : p.kind === 'fell' ? html`<path class="qt-glyph" d=${`M${p.x - 5} ${p.y - 5}l10 10M${p.x + 5} ${p.y - 5}l-10 10`} />` : null}
        <text class="qt-pct" x=${p.x} y=${p.y - 17}>${fmtPct(p.passRate, 1)}</text>
        <text class="qt-when" x=${p.x} y=${H - 4}>${p.last ? 'Latest' : when(p.at)}${p.ok ? '' : ` · ${p.fail} with slips`}</text>
        <title>${when(p.at)}: ${fmtPct(p.passRate, 1)} passed${p.ok ? ', every check held' : `, ${plural(p.fail, 'check')} failing${p.kind === 'fell' ? ', lower than the run before' : ''}`}</title>
      </g>`)}
    </svg>
  </figure>`;
}
