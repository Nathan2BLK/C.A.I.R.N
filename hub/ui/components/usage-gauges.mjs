// The Usage signature: one "fuel gauge" per AI tool, each in its own unit and against its own budget.
// Units are never added: the gauges are compared by how full each tool's own tank is, not by totals.
// A row: tool and sessions, the figure in the tool's unit, the meter (used, dashed projection at reset,
// 80% mark), days to reset, a per-day trace, and the cost per session against a goal you set.
// Data: lib/model-usage.mjs toolGauges(). The goal per session is a local preference (localStorage).
import { html, useState } from '../vendor/preact-htm.mjs';
import { fmtUnit, fmtInt, fmtPct, plural } from '../lib/format.mjs';
import { Slider } from './controls.mjs';
import { Waymark } from './icons.mjs';
import { viewHref } from './subnav.mjs';

const LEVEL = {
  ok: { kind: 'ok', word: 'On pace' },
  orange: { kind: 'needs', word: 'Heading past 80%' },
  red: { kind: 'problem', word: 'Heading over the limit' },
  over: { kind: 'problem', word: 'Over the limit' },
  early: { kind: 'pending', word: 'Too early to tell' },
  unknown: { kind: 'pending', word: 'No limit known' },
};

const GOAL_KEY = (source) => `cairn.usage.goal.${source}`;
export function readGoal(source) {
  try { const v = Number(localStorage.getItem(GOAL_KEY(source))); return Number.isFinite(v) && v > 0 ? v : null; } catch { return null; }
}
function writeGoal(source, v) {
  try { if (v) localStorage.setItem(GOAL_KEY(source), String(v)); else localStorage.removeItem(GOAL_KEY(source)); } catch { /* private mode */ }
}
// The unit a person types a goal in: AIU (not nano), credits, thousands of tokens.
const GOAL_SCALE = { nano_aiu: 1e9, token: 1e3 };
const goalUnitWord = (g) => (g.unit === 'token' ? 'k tokens' : g.meta ? g.meta.label : '');

// The cycle figure in the same unit word as the Budgets tab (one word per tool, lib/model-tools.mjs).
const fmtCycle = (v) => (v < 10 ? String(Math.round((v || 0) * 100) / 100) : fmtInt(v || 0));

function Meter({ g }) {
  const q = g.quota;
  const label = q && q.limited
    ? `${g.label}: ${fmtPct(q.pct)} of its limit used${q.projectionPct !== null ? `, ${fmtPct(q.projectionPct)} projected at reset` : ''}`
    : `${g.label}: no limit known`;
  if (!q || !q.limited) {
    return html`<svg class=${`meter-bar series-${g.series} fuel-meter is-open`} viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label=${label}>
      <rect class="meter-track" width="100" height="8" />
      <path class="meter-tick" d="M25 0v8M50 0v8M75 0v8" />
    </svg>`;
  }
  const b = q.bar;
  return html`<svg class=${`meter-bar series-${g.series} fuel-meter level-${q.level}`} viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label=${label}>
    <rect class="meter-track" width=${b.limit} height="8" />
    ${b.projection !== null ? html`<rect class="meter-proj" x="0.3" y="0.6" width=${Math.max(0.5, b.projection - 0.6)} height="6.8" />` : null}
    <rect class="meter-fill grow-x" width=${Math.max(0.8, b.used)} height="8" />
    <path class="meter-tick" d=${`M${b.limit * 0.25} 0v8M${b.limit * 0.5} 0v8M${b.limit * 0.75} 0v8`} />
    <line class="fuel-warn" x1=${b.warn} x2=${b.warn} y1="-2" y2="10" />
    <line class="fuel-limit" x1=${b.limit} x2=${b.limit} y1="-3" y2="11" />
  </svg>`;
}

function Trace({ g }) {
  const vals = g.daily.map((d) => d.value);
  const max = Math.max(...vals, 0);
  if (!g.daily.length) return null;
  const n = g.daily.length;
  const w = 100 / n;
  return html`<svg class=${`fuel-trace series-${g.series}`} viewBox="0 0 100 24" preserveAspectRatio="none" role="img"
    aria-label=${`${g.label} per day: busiest ${fmtUnit(g.unit, max)} ${g.meta ? g.meta.label : ''}`}>
    <title>${g.label}, ${g.meta ? g.meta.label : ''} per day</title>
    <line class="fuel-trace-ground" x1="0" x2="100" y1="23.5" y2="23.5" />
    ${g.daily.map((d, i) => {
      const h = max > 0 ? Math.max(d.value > 0 ? 1.5 : 0, (d.value / max) * 22) : 0;
      return html`<rect class=${`fuel-trace-bar ${d.weekend ? 'is-weekend' : ''} ${i === n - 1 ? 'is-today' : ''}`} x=${i * w + w * 0.18} width=${w * 0.64} y=${23.5 - h} height=${h} />`;
    })}
  </svg>`;
}

function Goal({ g }) {
  const [goal, setGoal] = useState(() => readGoal(g.source));
  const [editing, setEditing] = useState(false);
  const scale = GOAL_SCALE[g.unit] || 1;
  const per = g.perSession;
  if (per === null) return html`<div class="fuel-goal"><span class="faint small">No session yet</span></div>`;
  const shown = fmtUnit(g.unit, per);
  const target = goal !== null ? goal * scale : null;
  const ratio = target ? per / target : null;
  // The slider runs around what a session costs today; its stops are today's cost, Cairn's own cost goal and half.
  const now = per / scale;
  const digits = now >= 10 ? 1 : 2;
  const step = 10 ** -digits;
  const round = (v) => Number(v.toFixed(digits));
  const [draft, setDraft] = useState(null);
  const value = draft ?? goal ?? round(now * 0.7);
  const stops = now > 0 ? [{ value: round(now * 0.5), label: 'half of today' }, { value: round(now * 0.7), label: '30% less than today' }, { value: round(now), label: 'same as today' }] : null;
  const save = (e) => {
    e.preventDefault();
    const next = value > 0 ? value : null;
    writeGoal(g.source, next); setGoal(next); setDraft(null); setEditing(false);
  };
  const typed = (e) => { const v = Number(String(e.currentTarget.value).replace(',', '.')); if (Number.isFinite(v)) setDraft(v); };
  return html`<div class="fuel-goal">
    <p class="fuel-per"><span class="num">${shown}</span> <span class="faint">${g.meta ? g.meta.label : ''} per session</span></p>
    ${editing ? html`<form class="fuel-goal-form" onSubmit=${save}>
        <label class="sr-only" for=${`goal-${g.source}`}>Goal per session for ${g.label}, in ${goalUnitWord(g)}</label>
        ${stops ? html`<${Slider} className="fuel-goal-slider" label=${`Goal per session for ${g.label}`} min=${round(now * 0.2)} max=${round(Math.max(now * 1.4, goal || 0))} step=${step} value=${value} stops=${stops} onChange=${(v) => setDraft(round(v))} />` : null}
        <input id=${`goal-${g.source}`} name="goal" class="input input-sm num" inputmode="decimal" autocomplete="off" value=${value} onChange=${typed} />
        <span class="faint small">${goalUnitWord(g)}</span>
        <button type="submit" class="btn btn-sm btn-secondary">Set</button>
        <button type="button" class="btn btn-sm btn-ghost" onClick=${() => { setDraft(null); setEditing(false); }}>Cancel</button>
      </form>`
      : html`<button type="button" class=${`fuel-goal-btn ${ratio === null ? '' : ratio <= 1 ? 'is-under' : 'is-over'}`} onClick=${() => setEditing(true)}
          title="A goal per session is kept on this computer only">
          ${ratio === null ? 'Set a goal per session' : html`<${Waymark} kind=${ratio <= 1 ? 'ok' : 'check'} size=${12} /> ${ratio <= 1 ? 'Under' : 'Over'} your goal of <span class="num">${fmtUnit(g.unit, target)}</span>`}
        </button>`}
  </div>`;
}

/** <FuelGauges gauges days /> */
export function FuelGauges({ gauges, days }) {
  if (!gauges.length) return null;
  const several = gauges.length > 1;
  return html`<section class="fuel" aria-labelledby="fuel-title">
    <header class="fuel-head">
      <h2 id="fuel-title" class="fuel-title">${several ? 'Each tool against its own budget' : 'Your budget'}</h2>
      <p class="faint small">${several ? 'Each tool counts in its own unit, so they sit side by side and are never added up. ' : ''}Solid: used this cycle. Dashed: where this pace ends at reset. Mark: 80%.</p>
    </header>
    <ol class="fuel-rows">
      ${gauges.map((g, i) => {
        const q = g.quota;
        const lv = LEVEL[q ? q.level : 'unknown'] || LEVEL.unknown;
        return html`<li class="fuel-row settle-in" data-k=${i} key=${g.source}>
          <div class="fuel-who">
            <p class="fuel-name"><span class=${`swatch series-${g.series}`} aria-hidden="true"></span>${g.label}</p>
            <p class="faint small num">${g.sessions ? plural(g.sessions, 'session') : 'No session'} · ${days} days</p>
          </div>
          <div class="fuel-figure">
            ${g.note && !g.total ? html`<p class="faint small">${g.note}</p>` : html`<p><span class="figure num">${fmtUnit(g.unit, g.total)}</span> <span class="figure-unit">${g.meta ? g.meta.label : ''}</span></p>
            <p class="faint small">in ${days} days</p>
            ${q && q.limited ? html`<p class="faint small num">${fmtCycle(q.used)} of ${fmtCycle(q.limit)} ${g.meta ? g.meta.label : ''} this cycle</p>` : null}`}
          </div>
          <div class="fuel-gauge">
            <${Meter} g=${g} />
            <p class="fuel-legend small">
              <${Waymark} kind=${lv.kind} size=${14} /><span>${q && q.limited ? html`<span class="num">${fmtPct(q.pct)}</span> used${q.projectionPct !== null ? html` · <span class="num">${fmtPct(q.projectionPct)}</span> at reset` : ''} · ${lv.word}` : lv.word}</span>
              ${q && q.daysLeft !== null && q.daysLeft !== undefined ? html`<span class="faint num">resets in ${plural(q.daysLeft, 'day')}</span>` : null}
              ${!q || !q.limited ? html`<a class="faint small" href=${viewHref('usage', { view: 'budgets' })}>${g.source === 'copilot' ? 'Set a limit' : 'Why?'}</a>` : null}
            </p>
            ${q && q.limited && q.skipped ? html`<p class="faint small num">${q.skipped}${q.everyDayPct !== null ? ` · ${fmtPct(q.everyDayPct)} at reset counting every day` : ''} · <a href="#/settings/forecast">Change</a></p>` : null}
          </div>
          <div class="fuel-trend"><${Trace} g=${g} /><p class="faint small">per day</p></div>
          <${Goal} g=${g} />
        </li>`;
      })}
    </ol>
  </section>`;
}
