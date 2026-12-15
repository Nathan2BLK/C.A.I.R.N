// The waylog (Home): today's routines as a vertical trail. Solid behind you, dashed ahead; a waymark per
// stop and a state word; "Next" is the blaze. Rows come from lib/model-home.mjs waylog(). It replaces the
// split-flap departures board (identity v2, "Waymark"): nothing flips, a changed row settles.
import { html } from '../vendor/preact-htm.mjs';
import { Waymark } from './icons.mjs';

/**
 * <Waylog rows={[{ id, time, name, runner, state, word, kind, remark, ahead }]} label="Today's routines" onSelect? />
 * An ordered list: the order is the trail. Each name is a button when onSelect is given (details in a drawer).
 */
export function Waylog({ rows = [], label = 'Routines', onSelect }) {
  return html`<ol class="waylog" aria-label=${label}>
    ${rows.map((r, i) => html`<li class=${`way way-${r.state} ${r.ahead ? 'is-ahead' : 'is-behind'} ${rows[i + 1] && rows[i + 1].ahead ? 'leads-ahead' : ''}`} key=${`${r.id}-${r.state}`}>
      <time class="way-time num">${r.time || '–'}</time>
      <span class="way-node"><${Waymark} kind=${r.kind} /></span>
      <span class="way-body">
        <span class="way-title">
          ${onSelect ? html`<button type="button" class="way-name" onClick=${() => onSelect(r)}>${r.name}</button>` : html`<span class="way-name">${r.name}</span>`}
          ${r.runner ? html`<span class="tag way-runner">${r.runner === 'CI' ? 'CI' : r.runner}</span>` : null}
        </span>
        ${r.remark ? html`<span class="way-remark">${r.remark}</span>` : null}
      </span>
      <span class="way-state">${r.word}</span>
    </li>`)}
  </ol>`;
}
