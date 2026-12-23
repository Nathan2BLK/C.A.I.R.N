// Today's notes to look at, at the top of a brain's Overview: three at most, and nothing when there is nothing.
import { html } from '../vendor/preact-htm.mjs';
import { useResource } from '../lib/hooks.mjs';
import { tendModel } from '../lib/model-tend.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { Button, CommandHint } from './controls.mjs';
import { Waymark } from './icons.mjs';

export function BrainToday({ b }) {
  const res = useResource('/api/brain/tend', { skip: !b.active });
  const m = b.active && res.env ? tendModel(res.env) : null;
  if (!m) return null;
  const still = (r) => confirmAction({ action: 'brain-note-checked', params: { path: r.path }, title: 'Still true', verb: 'Record the check', tone: 'primary', invalidates: ['/api/brain/'] });
  return html`<section class="brain-today" aria-labelledby="brain-today-h">
    <h2 id="brain-today-h" class="brain-h2">Today</h2>
    <p class="small muted">${m.line}</p>
    <ul class="bhw-list">${m.rows.map((r) => html`<li class=${`bhw-row wm-word wm-${r.kind}`} key=${r.path}>
      <${Waymark} kind=${r.kind} size=${18} />
      <span class="bhw-text">
        <a href=${`#/brain/${encodeURIComponent(b.id)}?tab=notes&note=${encodeURIComponent(r.path)}`}><strong>${r.title}</strong></a>
        <span class="small muted">${r.why}${r.more ? ` (${r.more})` : ''}</span>
        <span class="small">${r.action}</span>
      </span>
      ${r.canCheck ? html`<${Button} size="sm" onClick=${() => still(r)}>Still true…</${Button}>` : null}
    </li>`)}</ul>
    <p class="small faint">Everything at once, in a terminal: <${CommandHint} cmd="cairn brain garden" /></p>
  </section>`;
}
