// "This computer", at the foot of the sessions list: what the open sessions weigh, which ones wait for you and
// can sleep, and the two limits that keep a small computer comfortable. Measured only while the panel is open.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { workspaceRequest } from '../lib/api.mjs';
import { machineModel } from '../lib/model-workspace.mjs';
import { OPEN_LIMITS, SLEEP_AFTER } from '../lib/workspace-prefs.mjs';
import { toast } from './toast.mjs';
import { Button, Segmented } from './controls.mjs';
import { Skeleton } from './states.mjs';
import { Chip } from './ws-controls.mjs';

const EVERY = 8000;

function Bar({ bar, label }) {
  return html`<svg class="ws-machine-bar" viewBox="0 0 100 6" preserveAspectRatio="none" role="img" aria-label=${label}>
    <rect class="ws-machine-free" width="100" height="6" />
    <rect class="ws-machine-mine" width=${bar.mine} height="6" />
    <rect class="ws-machine-other" x=${bar.mine} width=${bar.other} height="6" />
  </svg>`;
}

function Panel({ prefs, onPrefs, onChanged }) {
  const [st, setSt] = useState({ data: null, error: null });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer = null;
    const read = async () => {
      try { const env = await workspaceRequest('/api/workspace/machine'); if (alive) setSt({ data: env.data, error: null }); } catch (error) { if (alive) setSt((s) => ({ ...s, error: error.message })); }
      if (alive) timer = setTimeout(read, EVERY);
    };
    read();
    return () => { alive = false; clearTimeout(timer); };
  }, [again]);
  const sleep = async (rows) => {
    for (const row of rows) {
      try { await workspaceRequest(`/api/workspace/sessions/${encodeURIComponent(row.id)}/sleep`, {}); } catch (error) { toast({ tone: 'error', title: `${row.name} stays open`, body: error.message }); }
    }
    onChanged && onChanged();
    // The tool takes a moment to close: measure once it is gone.
    await new Promise((done) => { setTimeout(done, 1200); });
    setAgain((n) => n + 1);
  };
  if (!st.data) return html`<div class="ws-machine">${st.error ? html`<p class="ws-chip-note is-error" role="alert">Could not measure: ${st.error}</p>` : html`<${Skeleton} lines=${4} />`}</div>`;
  const m = machineModel(st.data);
  return html`<div class="ws-machine">
    <${Bar} bar=${m.bar} label=${`Memory: ${m.free} free of ${m.total}`} />
    <p class="ws-machine-sum"><strong>${m.free}</strong> free of ${m.total}${m.measured && m.open ? html`. Open sessions use about <strong>${m.agents}</strong>.` : '.'}</p>
    ${m.tight ? html`<p class="ws-chip-note is-warn">Little memory is left: putting a session to sleep frees what it uses.</p>` : null}
    ${m.rows.length ? html`<ul class="ws-machine-rows">
      ${m.rows.map((row) => html`<li key=${row.id}>
        <a href=${`#/workspace/${encodeURIComponent(row.id)}`} class="ws-machine-name"><span>${row.name}</span><span class="ws-choice-hint">${row.tool}, ${row.state.toLowerCase()}</span></a>
        <span class="ws-machine-size">${row.memory ?? 'not measured'}</span>
        ${row.canSleep ? html`<${Button} size="sm" variant="ghost" onClick=${() => sleep([row])} aria-label=${`Put ${row.name} to sleep`}>Sleep</${Button}>` : html`<span></span>`}
      </li>`)}
    </ul>` : html`<p class="ws-chip-note">No session is open. Past conversations use no memory.</p>`}
    ${m.sleepable.length > 1 ? html`<${Button} size="sm" variant="secondary" onClick=${() => sleep(m.sleepable)}>Put the ${m.sleepable.length} waiting sessions to sleep</${Button}>` : null}
    <p class="ws-chip-note">A session asleep keeps its whole conversation and opens again with your next message. A program its agent left running, such as a local server, stops.</p>
    <div class="ws-machine-set"><span>Sleep by itself after</span>
      <${Segmented} size="sm" label="Sleep by itself after" value=${String(prefs.sleepAfter)} options=${SLEEP_AFTER.map((n) => ({ value: String(n), label: n ? `${n} min` : 'Never' }))} onChange=${(v) => onPrefs({ sleepAfter: Number(v) })} /></div>
    <div class="ws-machine-set"><span>Open at once, at most</span>
      <${Segmented} size="sm" label="Open at once, at most" value=${String(prefs.openLimit)} options=${OPEN_LIMITS.map((n) => ({ value: String(n), label: String(n) }))} onChange=${(v) => onPrefs({ openLimit: Number(v) })} /></div>
  </div>`;
}

/** <ThisComputer open prefs onPrefs onChanged />: `open`, how many sessions run a tool now. */
export function ThisComputer({ open, prefs, onPrefs, onChanged }) {
  return html`<div class="ws-list-foot">
    <${Chip} label="This computer" value=${open ? `${open} open` : 'nothing open'} name="machine" icon="pulse" up wide hint="Memory the open sessions use, and which ones can sleep">
      ${() => html`<${Panel} prefs=${prefs} onPrefs=${onPrefs} onChanged=${onChanged} />`}
    </${Chip}>
  </div>`;
}
