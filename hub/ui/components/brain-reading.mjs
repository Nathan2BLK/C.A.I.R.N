// "How it is read": the adaptation card of a brain that does not follow Cairn's format (GET /api/brain/adaptation).
// For each thing Cairn looks for on a page, how often it finds it and in which field, with a choice of another
// field; then what is not read. Saving goes through the brain-adaptation preview; the brain itself is never written.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useResource } from '../lib/hooks.mjs';
import { adaptationChanges, adaptationModel } from '../lib/model-brain.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { Button, CommandHint } from './controls.mjs';
import { Waymark } from './icons.mjs';
import { ErrorState, Skeleton } from './states.mjs';

export function BrainReading({ b }) {
  const res = useResource(b.reachable ? `/api/brain/adaptation?brain=${encodeURIComponent(b.id)}` : null);
  const [picked, setPicked] = useState({});
  const kept = JSON.stringify(res && res.env && res.env.data ? res.env.data.fields : null);
  useEffect(() => setPicked({}), [b.id, kept]);
  if (!b.reachable) return html`<div class="brain-ov-empty sunk"><p class="muted">This brain is not on this computer, so Cairn cannot measure it.</p></div>`;
  if (!res.env && res.status === 'error') return html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="how this brain is read" />`;
  if (!res.env) return html`<${Skeleton} lines=${6} />`;
  const m = adaptationModel(res.env);
  const map = adaptationChanges(m, picked);
  const n = Object.keys(map).length;
  const save = () => confirmAction({ action: 'brain-adaptation', params: { id: b.id, map }, title: `Choose the fields Cairn reads in ${b.displayName}`, verb: 'Use them', tone: 'primary', invalidates: ['/api/brain/'] });
  return html`<form class="brain-reading" onSubmit=${(e) => { e.preventDefault(); if (n || !m.inUse) save(); }}>
    <p class=${`br-state wm-word wm-${m.level.kind}`}><${Waymark} kind=${m.level.kind} size=${18} /> <span><strong>${m.level.text}.</strong> <span class="muted">It looks like ${m.format}${m.evidence ? ` (${m.evidence})` : ''}. ${m.pages}.</span></span></p>
    ${m.empty ? null : html`<section aria-labelledby="br-fields">
      <h2 id="br-fields" class="brain-h2">What Cairn finds on its pages</h2>
      <p class="small muted">Each tool names its fields its own way. Pick another field when Cairn looks in the wrong one.</p>
      <ul class="br-list">
        ${m.roles.map((r) => html`<li class="br-row">
          <label class="bs-label" for=${`br-${r.role}`}>${r.label}</label>
          <span class="br-found">
            <svg class="meter-bar" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect class="meter-track" width="100" height="4" /><rect class="meter-fill" width=${r.percent} height="4" /></svg>
            <span class="small num">${r.percent}% of pages</span>
          </span>
          <select id=${`br-${r.role}`} class="input" value=${picked[r.role] ?? r.value} onChange=${(e) => setPicked({ ...picked, [r.role]: e.currentTarget.value })}>
            <option value="" selected=${(picked[r.role] ?? r.value) === ''}>${r.auto}</option>
            ${r.options.map((o) => html`<option value=${o.value} selected=${(picked[r.role] ?? r.value) === o.value}>${o.label}</option>`)}
          </select>
        </li>`)}
      </ul>
    </section>`}
    <section aria-labelledby="br-limits">
      <h2 id="br-limits" class="brain-h2">What Cairn does not read</h2>
      ${m.limits.length ? html`<ul class="br-limits small">${m.limits.map((text) => html`<li><${Waymark} kind="check" size=${14} /> <span>${text}</span></li>`)}</ul>`
        : html`<p class="small muted">Nothing left out that Cairn can see.</p>`}
    </section>
    ${m.empty ? null : html`<div class=${`bs-bar ${n || !m.inUse ? 'is-dirty' : ''}`}>
      <span class="small">${n ? html`<${Waymark} kind="needs" size=${12} /> ${n} ${n === 1 ? 'choice' : 'choices'} not saved` : m.inUse ? html`<span class="faint">In use</span>` : html`<${Waymark} kind="needs" size=${12} /> Found by Cairn, not in use yet`}</span>
      <${Button} variant="ghost" disabled=${!n} onClick=${() => setPicked({})}>Undo</${Button}>
      <${Button} type="submit" variant="primary" disabled=${!n && m.inUse}>${n || m.inUse ? 'Save…' : 'Use these fields…'}</${Button}>
    </div>`}
    <p class="small faint">Nothing is written into the brain. Same in a terminal: <${CommandHint} cmd=${`cairn brain adaptation ${b.id}`} /></p>
  </form>`;
}
