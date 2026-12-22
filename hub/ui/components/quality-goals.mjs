// Quality screen panels: the two goals as arc gauges with plain sentences, and the before/after comparison
// with the split-date form that starts `cairn eval baseline --split <date>` (preview first).
import { html, useState } from '../vendor/preact-htm.mjs';
import { splitWindows, changeTone, VERDICT_META } from '../lib/model-quality.mjs';
import { unitMeta, toolUnitLabel } from '../lib/model-usage.mjs';
import { fmtUnit, fmtSignedPct, fmt1, fmtInt, plural, fmtDate, dateWords } from '../lib/format.mjs';
import { ArcGauge } from './charts.mjs';
import { StatusBadge, Precision } from './badge.mjs';
import { Button } from './controls.mjs';
import { Icon } from './icons.mjs';
import { Term } from './term.mjs';
import { RangeBar } from './quality-compare.mjs';
import { rangeWords, sideCounts, startHint } from '../lib/model-compare.mjs';

const pct1 = (r) => (r === null || r === undefined ? '–' : `${(r * 100).toFixed(1)}%`);
const shortYmd = (s) => (s ? fmtDate(`${s}T12:00:00Z`, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '?');

export const G1_SENTENCE = 'Does a session cost at least 30% less than before Cairn?';
export const G2_SENTENCE = 'Does the team follow its rules at least as often as before Cairn?';

function Reason({ verdict, text }) {
  if (!text) return null;
  const calm = verdict !== 'not met';
  return html`<p class=${`goal-reason ${calm ? 'is-calm' : 'is-warn'}`}><${Icon} name=${calm ? 'info' : 'alert'} size=${14} /><span>${text}</span></p>`;
}

function CostGoal({ g, onCompare, onUsage, configured }) {
  // An unclear change has no figure worth a big number: the range below says what is known.
  const unclear = g.verdict === 'unclear';
  const has = g.pct !== null && !unclear;
  const reduced = has ? -g.pct : null;
  const meta = g.unit ? unitMeta(g.unit) : null;
  const label = g.unit ? toolUnitLabel(g.unit, configured) : null;
  const tone = (VERDICT_META[g.verdict] || {}).tone || 'neutral';
  const headline = has
    ? (g.pct <= 0 ? `Sessions of the same size cost ${Math.abs(g.pct).toFixed(0)}% less than before.` : `Sessions of the same size cost ${g.pct.toFixed(0)}% more than before.`)
    : null;
  return html`<section class="goal" aria-labelledby="goal-g1">
    <${ArcGauge} size=${208} value=${has ? Math.max(0, reduced) : null} max=${100} target=${has ? -g.targetPct : undefined} tone=${tone}
      display=${has ? fmtSignedPct(g.pct, 0) : undefined} caption=${has ? `cost of a session${label ? `, ${label}` : ''}` : unclear ? 'No clear change yet' : 'Not measured yet'}
      label=${`Cost goal: ${(VERDICT_META[g.verdict] || { word: g.verdict }).word}.${has ? ` Credits per session changed ${fmtSignedPct(g.pct, 1)}${label ? ` in ${label}, ${meta.exact ? 'exact' : 'estimated'}` : ''}.` : ''} Goal: 30 percent fewer.`} />
    <div class="goal-text">
      <h3 id="goal-g1" class="goal-title"><${Term} id="g1">Cost goal</${Term}> <${StatusBadge} status=${g.verdict} /></h3>
      <p class="goal-sentence">${G1_SENTENCE}</p>
      ${headline ? html`<p class="goal-headline">${headline} ${meta ? html`<${Precision} exact=${meta.exact} compact />` : null}</p>` : null}
      <${Reason} verdict=${g.verdict} text=${g.reason} />
      ${g.range ? html`<${RangeBar} low=${g.range.low} high=${g.range.high} pct=${g.pct / 100} target=${g.targetPct / 100} tone=${tone} label=${`The real change is probably ${rangeWords(g.range.low, g.range.high)}; the goal is 30 percent lower.`} />` : null}
      ${g.units.length > 1 || (g.units.length === 1 && g.units[0].pctPercent === null) ? html`<ul class="goal-units">
        ${g.units.map((u) => html`<li><span>${toolUnitLabel(u.unit, configured)}</span> <${Precision} exact=${u.meta.exact} compact />
          ${u.pctPercent === null || u.unclear ? null : html`<span class="num">${fmtSignedPct(u.pctPercent, 0)}</span>`}
          <span class="faint num">${u.beforeSessions} → ${u.afterSessions} sessions</span>
          <${StatusBadge} status=${u.unclear ? 'unclear' : u.verdict} />${u.why && !(u.unclear && u.unit === g.unit) ? html`<span class="faint small goal-unit-why">${u.why}</span>` : null}</li>`)}
      </ul>` : null}
      <div class="row"><${Button} size="sm" variant="ghost" iconRight="arrowRight" onClick=${onCompare}>${g.pct !== null || g.units.length ? 'See the comparison' : 'Compare before and after'}</${Button}></div>
      ${has ? html`<p class="goal-scale faint small">The arc fills with the drop in cost; the tick marks the 30% goal.</p>` : null}
      ${g.verdict === 'insufficient data' && /usage/i.test(g.reason || '') ? html`<div class="row">
        <${Button} size="sm" variant="ghost" iconRight="arrowRight" onClick=${onUsage}>Open Usage</${Button}>
      </div>` : null}
    </div>
  </section>`;
}

function QualityGoal({ g, onCompare, onJump }) {
  const after = g.after !== null ? g.after : g.current;
  const lows = [g.before, after].filter((v) => v !== null);
  const min = lows.length ? Math.min(80, Math.max(0, Math.floor((Math.min(...lows) * 100 - 5) / 10) * 10)) : 0;
  const tone = (VERDICT_META[g.verdict] || {}).tone || 'neutral';
  const source = g.after !== null ? 'after Cairn' : 'latest run';
  return html`<section class="goal" aria-labelledby="goal-g2">
    <${ArcGauge} size=${208} value=${after !== null ? after * 100 : null} min=${min} max=${100} target=${g.before !== null && after !== null ? g.before * 100 : undefined} tone=${tone}
      display=${after !== null ? pct1(after) : undefined} caption=${after !== null ? `checked cases passed, ${source}` : 'Not measured yet'}
      label=${`Quality goal: ${(VERDICT_META[g.verdict] || { word: g.verdict }).word}. ${after !== null ? `${pct1(after)} of checked cases passed ${source}` : 'No pass rate yet'}${g.before !== null ? `, ${pct1(g.before)} before` : ''}.`} />
    <div class="goal-text">
      <h3 id="goal-g2" class="goal-title"><${Term} id="g2">Quality goal</${Term}> <${StatusBadge} status=${g.verdict} /></h3>
      <p class="goal-sentence">${G2_SENTENCE}</p>
      <${Reason} verdict=${g.verdict} text=${g.reason} />
      ${g.regressions.length ? html`<ul class="goal-units">
        ${g.regressions.map((r) => html`<li><button type="button" class="link-btn goal-link" onClick=${() => onJump && onJump(r.id)}>${r.title}</button>
          <span class="num faint">${pct1(r.before)} → ${pct1(r.after)}</span>${r.chance ? html` <span class="faint">can be chance</span>` : null}</li>`)}
      </ul>` : null}
      ${g.lostEvidence.length ? html`<p class="faint small">${g.lostEvidence.map((x) => `“${x.title}”`).join(', ')} had no matching case after Cairn: nothing to judge, not a failure.</p>` : null}
      ${after !== null ? html`<p class="goal-scale faint small">${g.before !== null ? `The arc runs from ${min}% to 100%; the tick marks the pass rate before Cairn.` : `The arc runs from ${min}% to 100%.`}</p>` : null}
    </div>
  </section>`;
}

/** <Goals goals={goalsModel(...)} onCompare onUsage onJump={(scenarioId) => …} configured /> two goals side by side (stacked under 1100 px). */
export function Goals({ goals, onCompare, onUsage, onJump, configured }) {
  return html`<div class="goals">
    <${CostGoal} g=${goals.g1} onCompare=${onCompare} onUsage=${onUsage} configured=${configured} />
    <${QualityGoal} g=${goals.g2} onCompare=${onCompare} onJump=${onJump} />
  </div>`;
}

function fmtRow(r, v) {
  if (v === null || v === undefined) return '–';
  if (r.kind === 'credits') return fmtUnit(r.unit, v);
  if (r.kind === 'ratio') return pct1(v);
  if (r.kind === 'count') return fmtInt(v);
  return v >= 1000 ? fmtInt(v) : fmt1(v);
}

/** <BeforeAfter model={baselineModel(...)} configured /> metrics table: before, after, change in words and arrows. */
export function BeforeAfter({ model, configured }) {
  const w = model.windows || {};
  return html`<div class="before-after">
    ${w.before && w.after ? html`<p class="windows">
      <span class="window"><span class="window-name">Before</span> <span class="num">${shortYmd(w.before.from)} – ${shortYmd(w.before.to)}</span></span>
      <${Icon} name="arrowRight" size=${14} />
      <span class="window"><span class="window-name">After</span> <span class="num">${shortYmd(w.after.from)} – ${shortYmd(w.after.to)}</span></span>
      <span class="faint small">${w.basis ? `by ${w.basis}` : ''}</span>
    </p>` : null}
    ${model.rows.length ? html`<div class="table-scroll"><table class="data-table ba-table">
      <caption class="sr-only">Before and after Cairn, per session</caption>
      <thead><tr><th scope="col">Measure</th><th scope="col" class="is-num">Before</th><th scope="col" class="is-num">After</th><th scope="col" class="is-num">Change</th></tr></thead>
      <tbody>
        ${model.rows.map((r) => {
          const t = changeTone(r);
          const unitLabel = r.unitLabel && r.unit ? toolUnitLabel(r.unit, configured) : r.unitLabel;
          return html`<tr>
            <th scope="row"><span class="cell-main">${r.label}${unitLabel ? html` <span class="faint">(${unitLabel})</span> <${Precision} exact=${r.exact} compact />` : null}</span>${r.hint ? html`<span class="cell-sub faint">${r.hint}</span>` : null}</th>
            <td class="is-num num">${fmtRow(r, r.before)}</td>
            <td class="is-num num">${fmtRow(r, r.after)}</td>
            <td class="is-num"><span class=${`change tone-${t.tone}`}>${t.icon ? html`<${Icon} name=${t.icon} size=${12} />` : null}<span class="num">${r.pct === null ? '–' : fmtSignedPct(r.pct * 100, 1)}</span><span class="change-word">${t.word}</span></span></td>
          </tr>`;
        })}
      </tbody>
    </table></div>` : html`<p class="faint small">This report has no per-session measures. Compare again to get them.</p>`}
  </div>`;
}

/** <SplitForm initial="YYYY-MM-DD" onSubmit={(split) => …} busy /> the date picker for a new comparison. */
export function SplitForm({ initial, onSubmit, busy, onCancel, starts }) {
  const [split, setSplit] = useState(initial);
  const w = splitWindows(split);
  const counts = sideCounts(starts, w);
  const hint = startHint(starts);
  return html`<form class="split-form" onSubmit=${(e) => { e.preventDefault(); if (w.valid) onSubmit(split); }}>
    <label class="field split-field">
      <span class="field-label">The day you started using Cairn</span>
      <input id="split-date" class="input split-input num" type="date" value=${split} max=${new Date().toISOString().slice(0, 10)} required
        lang="en-GB"
        aria-describedby="split-words split-help" onInput=${(e) => setSplit(e.currentTarget.value)} />
      <span class="field-hint date-words" id="split-words">${dateWords(split) || 'Pick a day.'}</span>
    </label>
    ${hint ? html`<p class="split-hint small"><${Icon} name="info" size=${13} /><span>${hint.text} ${hint.before && hint.day !== split ? html`<button type="button" class="link-btn" onClick=${() => setSplit(hint.day)}>Use ${shortYmd(hint.day)}</button>` : null}</span></p>` : null}
    <div id="split-help" class="split-help" aria-live="polite">
      ${w.valid ? html`<p><span class="window-name">Before</span> the 30 days up to <span class="num">${shortYmd(w.before.to)}</span> (from <span class="num">${shortYmd(w.before.from)}</span>). <span class="window-name">After</span> <span class="num">${shortYmd(w.after.from)}</span> to today, <span class="num">${plural(w.afterDays, 'day')}</span>.</p>
        ${counts && counts.length ? html`<ul class="split-counts">${counts.map((c) => html`<li key=${c.tool}><strong>${c.label}</strong> <span class="num">${c.before}</span> before, <span class="num">${c.after}</span> after <span class=${c.enough ? 'tone-ok' : 'faint'}>${c.enough ? 'enough to compare' : 'too few on one side (needs 5 each)'}</span></li>`)}</ul>`
          : counts ? html`<p class="faint small">No recorded session in these two periods.</p>` : w.hint ? html`<p class="faint small">${w.hint}</p>` : null}`
        : html`<p class="tone-warn">${w.error}</p>`}
      <p class="faint small">Reads your usage ledger and recorded sessions on this laptop, collects new usage first, and writes one report file. No model is called.</p>
    </div>
    <div class="row split-actions">
      <${Button} type="submit" variant="primary" icon="route" busy=${busy} disabled=${!w.valid}>Preview and compare…</${Button}>
      ${onCancel ? html`<${Button} variant="ghost" onClick=${onCancel}>Cancel</${Button}>` : null}
    </div>
  </form>`;
}
