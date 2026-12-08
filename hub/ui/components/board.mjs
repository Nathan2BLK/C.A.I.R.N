// Departures board: routines (automations) as a split-flap board. Time, routine, runner, status, remark.
import { html } from '../vendor/preact-htm.mjs';
import { useNow } from '../lib/hooks.mjs';
import { clock } from '../lib/format.mjs';

// status -> board word and tone. Words are what the board shows; tone is never the only signal.
export const BOARD_STATUS = {
  done: { word: 'DEPARTED', tone: 'ok' },
  ok: { word: 'DEPARTED', tone: 'ok' },
  running: { word: 'BOARDING', tone: 'accent' },
  next: { word: 'ON TIME', tone: 'neutral' },
  scheduled: { word: 'SCHEDULED', tone: 'neutral' },
  late: { word: 'DELAYED', tone: 'warn' },
  failed: { word: 'FAILED', tone: 'error' },
  skipped: { word: 'CANCELLED', tone: 'neutral' },
  paused: { word: 'PAUSED', tone: 'neutral' },
};

/** <Flap text="ON TIME" tone /> a split-flap tile. Animates once when text changes (not under reduced motion). */
export function Flap({ text, tone = 'neutral', wide = false }) {
  return html`<span class=${`flap tone-${tone} ${wide ? 'is-wide' : ''}`} key=${text}><span class="flap-text">${text}</span></span>`;
}

/**
 * <DeparturesBoard rows={[{id, time:'07:30'|ISO, name, runner:'laptop'|'CI', status, remark, onSelect?}]}
 *                  caption="Routines" summary="4 of 6 departed today" />
 * A real <table> for screen readers; the flap look is CSS only.
 */
export function DeparturesBoard({ rows = [], caption = 'Routines', summary, onSelect, compact = false }) {
  const now = useNow(30000);
  return html`<div class=${`board ${compact ? 'is-compact' : ''}`}>
    <div class="board-head">
      <span class="board-title">Departures</span>
      ${summary ? html`<span class="board-summary">${summary}</span>` : null}
      <span class="board-clock num" aria-label=${`Local time ${clock(now)}`}>${clock(now)}</span>
    </div>
    <table class="board-table">
      <caption class="sr-only">${caption}${summary ? `, ${summary}` : ''}</caption>
      <thead><tr><th scope="col">Time</th><th scope="col">Routine</th><th scope="col" class="col-runner">Runner</th><th scope="col">Status</th><th scope="col" class="col-remark">Remark</th></tr></thead>
      <tbody>
        ${rows.map((r) => {
          const st = BOARD_STATUS[r.status] || { word: String(r.status || '').toUpperCase(), tone: 'neutral' };
          const time = /T/.test(r.time || '') ? clock(new Date(r.time)) : r.time;
          return html`<tr class=${`tone-row-${st.tone} ${onSelect ? 'is-clickable' : ''}`} onClick=${onSelect ? () => onSelect(r) : undefined}>
            <td><${Flap} text=${time || '--:--'} /></td>
            <td class="board-name">${onSelect ? html`<button type="button" class="board-link" onClick=${(e) => { e.stopPropagation(); onSelect(r); }}>${r.name}</button>` : r.name}</td>
            <td class="col-runner"><span class="board-runner">${r.runner}</span></td>
            <td><${Flap} text=${st.word} tone=${st.tone} wide /></td>
            <td class="col-remark board-remark">${r.remark || ''}</td>
          </tr>`;
        })}
      </tbody>
    </table>
  </div>`;
}
