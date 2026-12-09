// Sessions table for the Usage screen: sortable columns (buttons in the headers, aria-sort), a tool filter,
// native units with exact/estimated, and zero-usage sessions labelled instead of hidden.
import { html, useState, useMemo } from '../vendor/preact-htm.mjs';
import { sortSessions, unitMeta, toolUnitLabel } from '../lib/model-usage.mjs';
import { fmtUnit, fmtInt, relTime, fmtDate, fmtDurationMs, fmtTime, plural } from '../lib/format.mjs';
import { useConfiguredTools } from '../lib/hooks.mjs';
import { openDrawer } from '../lib/ui.mjs';
import { Precision, Badge } from './badge.mjs';
import { Segmented, Button, CommandHint } from './controls.mjs';
import { Icon } from './icons.mjs';

const COLS = [
  { key: 'start', label: 'Started', num: false, first: 'desc' },
  { key: 'harness', label: 'Tool', num: false, first: 'asc' },
  { key: 'agent', label: 'Agent', num: false, first: 'asc' },
  { key: 'dispatches', label: 'Hand-offs', num: true, first: 'desc' },
  { key: 'credits', label: 'Credits', num: true, first: 'desc' },
];
const PAGE = 12;
const when = (iso) => (iso ? fmtDate(iso, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'unknown');

function sessionDrawer(s, configured) {
  openDrawer({
    title: `${s.agentLabel || 'Session'} · ${s.harnessLabel}`,
    subtitle: `Session ${s.id}`,
    render: () => html`<div class="stack">
      <dl class="facts">
        <div><dt>Started</dt><dd class="num">${when(s.start)}</dd></div>
        ${s.last ? html`<div><dt>Last activity</dt><dd class="num">${when(s.last)}</dd></div>` : null}
        <div><dt>Credits</dt><dd>${s.unit ? html`<span class="num">${fmtUnit(s.unit, s.value)}</span> ${toolUnitLabel(s.unit, configured)} <${Precision} exact=${unitMeta(s.unit).exact} />` : '–'}</dd></div>
        ${s.others.map((o) => html`<div><dt>Also</dt><dd><span class="num">${fmtUnit(o.unit, o.value)}</span> ${toolUnitLabel(o.unit, configured)} <${Precision} exact=${unitMeta(o.unit).exact} /></dd></div>`)}
        <div><dt>Agent</dt><dd>${s.agentLabel || html`<span class="faint">Unknown: no session summary yet</span>`}</dd></div>
        <div><dt>Hand-offs</dt><dd class="num">${s.dispatches ?? '–'}</dd></div>
        <div><dt>Turns</dt><dd class="num">${s.turns ?? '–'}</dd></div>
        <div><dt>Models</dt><dd>${s.models.length ? s.models.map((m) => html`<code>${m}</code>`) : '–'}</dd></div>
        <div><dt>Ledger rows</dt><dd class="num">${s.rows ?? '–'}</dd></div>
      </dl>
      ${s.zero ? html`<p class="muted">Zero usage: this session recorded no credits, so it cost nothing. It is listed so nothing is hidden.</p>` : null}
      ${s.calls.length ? html`<div class="dispatch-detail">
        <h3 class="sub-head">Hand-offs by agent</h3>
        <table class="data-table">
          <thead><tr><th scope="col">Agent</th><th scope="col" class="is-num">Calls</th><th scope="col" class="is-num">Outcome</th><th scope="col" class="is-num">AIU</th><th scope="col" class="is-num">Tokens</th><th scope="col" class="is-num">Avg. duration</th></tr></thead>
          <tbody>
            ${s.callsAgg.map((a) => html`<tr key=${a.label}>
              <td>${a.label}</td>
              <td class="is-num num">${fmtInt(a.count)}</td>
              <td class="is-num num">${a.ok || a.failed ? `${a.ok} ok${a.failed ? `, ${a.failed} failed` : ''}` : html`<span class="faint">unreported</span>`}</td>
              <td class="is-num num">${a.aiuCalls ? html`${fmtUnit('nano_aiu', a.aiuNano)} <${Precision} exact=${true} compact />${a.aiuCalls < a.count ? ` (${a.aiuCalls} of ${a.count})` : ''}` : html`<span class="faint">not recorded</span>`}</td>
              <td class="is-num num">${a.tokenCalls ? `${fmtInt(a.tokens)}${a.tokenCalls < a.count ? ` (${a.tokenCalls} of ${a.count})` : ''}` : html`<span class="faint">–</span>`}</td>
              <td class="is-num num">${a.timed ? `${fmtDurationMs(a.durationMs / a.timed)}${a.timed < a.count ? ` (${a.timed} of ${a.count})` : ''}` : html`<span class="faint">–</span>`}</td>
            </tr>`)}
          </tbody>
        </table>
        <h3 class="sub-head">Hand-offs in order</h3>
        <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th scope="col" class="is-num">#</th><th scope="col">Agent</th><th scope="col">Time</th><th scope="col">Model</th><th scope="col" class="is-num">Outcome</th><th scope="col" class="is-num">AIU</th><th scope="col" class="is-num">Tokens</th><th scope="col" class="is-num">Duration</th></tr></thead>
          <tbody>
            ${s.calls.map((c) => html`<tr key=${c.order}>
              <td class="is-num num">${c.order}${c.sub ? html` <span class="faint" title="A nested hand-off, from another agent's own work">↳</span>` : ''}</td>
              <td>${c.agentLabel || html`<span class="faint">unknown</span>`}</td>
              <td class="num">${c.ts ? fmtTime(c.ts) : '–'}</td>
              <td>${c.model ? html`<code>${c.model}</code>` : html`<span class="faint">–</span>`}</td>
              <td class="is-num">${c.ok === true ? 'ok' : c.ok === false ? html`<span class="tone-warn">failed</span>` : html`<span class="faint">unreported</span>`}</td>
              <td class="is-num num">${typeof c.aiuNano === 'number' ? html`${fmtUnit('nano_aiu', c.aiuNano)} <${Precision} exact=${true} compact />` : html`<span class="faint">–</span>`}</td>
              <td class="is-num num">${typeof c.tokens === 'number' ? fmtInt(c.tokens) : html`<span class="faint">–</span>`}</td>
              <td class="is-num num">${fmtDurationMs(c.durationMs)}${c.durationMs !== null && !c.durationExact ? ' *' : ''}</td>
            </tr>`)}
          </tbody>
        </table>
        </div>
        ${s.callsOmitted ? html`<p class="faint small">${plural(s.callsOmitted, 'earlier hand-off')} not shown; the session total above still counts them.</p>` : null}
        <p class="faint small">AIU and tokens are exact: Copilot's own per-call accounting (<code>subagent.started</code>/<code>subagent.completed</code> and <code>session.usage_record</code>), summed only over the calls it recorded them for; "not recorded" means Copilot never wrote that data for this call, not zero cost. A duration marked * is read from this transcript's own start and completion timestamps rather than Copilot's own count, and can include time the call spent queued. Kiro hand-offs and older sessions without these events show outcome and timing only.</p>
      </div>` : s.dispatches ? html`<p class="faint small">This session has ${plural(s.dispatches, 'hand-off')}, but no per-call detail: collect usage again to refresh the session summary.</p>` : null}
      <p class="faint small">The hub keeps session ids, agent names and counts only. Message text is never read into the usage records.</p>
      <${CommandHint} cmd="cairn usage report --by tool --json" />
    </div>`,
  });
}

/** <SessionsTable sessions={[…]} unitOrder={[…]} total={n} truncated={bool} /> */
export function SessionsTable({ sessions, unitOrder, total, truncated }) {
  const [sort, setSort] = useState({ key: 'credits', dir: 'desc' });
  const [tool, setTool] = useState('all');
  const [all, setAll] = useState(false);
  const configured = useConfiguredTools();
  const harnesses = [...new Set(sessions.map((s) => s.harness))];
  const filtered = tool === 'all' ? sessions : sessions.filter((s) => s.harness === tool);
  const sorted = useMemo(() => sortSessions(filtered, sort.key, sort.dir, unitOrder), [filtered, sort.key, sort.dir]);
  const shown = all ? sorted : sorted.slice(0, PAGE);
  const zero = sessions.filter((s) => s.zero).length;
  // The credits column is one column for every unit (units are never summed); when every row shown is
  // the same tool its header can say so ("Credits (Copilot · AIU)"), otherwise it stays unit-neutral.
  const soleUnit = tool !== 'all' && filtered.length && filtered.every((s) => s.unit === filtered[0].unit) ? filtered[0].unit : null;
  const cols = COLS.map((c) => (c.key === 'credits' && soleUnit ? { ...c, label: `Credits (${toolUnitLabel(soleUnit, configured)})` } : c));

  const by = (c) => setSort((s) => (s.key === c.key ? { key: c.key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: c.first }));

  return html`<div class="sessions">
    <div class="sessions-tools">
      ${harnesses.length > 1 ? html`<${Segmented} size="sm" label="Show sessions from" value=${tool} onChange=${(v) => { setTool(v); setAll(false); }}
        options=${[{ value: 'all', label: `All · ${sessions.length}` }, ...harnesses.map((h) => ({ value: h, label: `${sessions.find((s) => s.harness === h).harnessLabel} · ${sessions.filter((s) => s.harness === h).length}` }))]} />` : null}
      <p class="faint small">${sort.key === 'credits' ? 'Credits sort within each unit, exact AIU first: units are never compared. ' : ''}${zero ? `${zero === 1 ? '1 session has' : `${zero} sessions have`} zero usage: no credits recorded, listed so nothing is hidden.` : ''}</p>
    </div>
    <div class="table-scroll">
      <table class="data-table sessions-table">
        <caption class="sr-only">Sessions, sorted by ${cols.find((c) => c.key === sort.key).label.toLowerCase()} ${sort.dir === 'asc' ? 'ascending' : 'descending'}</caption>
        <thead><tr>
          ${cols.map((c) => html`<th scope="col" class=${c.num ? 'is-num' : ''} aria-sort=${sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
            <button type="button" class=${`sort-btn ${sort.key === c.key ? 'is-on' : ''}`} onClick=${() => by(c)}>
              <span>${c.label}</span><${Icon} name=${sort.key === c.key ? (sort.dir === 'asc' ? 'arrowUp' : 'arrowDown') : 'chevronDown'} size=${12} />
            </button>
          </th>`)}
          <th scope="col"><span class="sr-only">Details</span></th>
        </tr></thead>
        <tbody>
          ${shown.map((s) => html`<tr key=${`${s.harness}:${s.id}`} class=${s.zero ? 'is-zero' : ''}>
            <td><span class="cell-main num" title=${when(s.start)}>${relTime(s.start)}</span><span class="cell-sub num faint truncate" title=${s.id}>${s.id}</span></td>
            <td>${s.harnessLabel}</td>
            <td>${s.agentLabel || html`<span class="faint" title="No session summary yet: collect usage to add it">unknown</span>`}</td>
            <td class="is-num num">${s.dispatches ?? html`<span class="faint">–</span>`}</td>
            <td class="is-num">
              ${s.zero
                ? html`<${Badge} tone="neutral" icon="info" title="Zero usage: the session recorded no credits, so it cost nothing.">Zero usage</${Badge}>`
                : html`<span class="credit"><span class="num">${fmtUnit(s.unit, s.value)}</span> <span class="credit-unit">${toolUnitLabel(s.unit, configured)}</span> <${Precision} exact=${s.exact} compact /></span>
                  ${s.others.length ? html`<span class="cell-sub num faint">+ ${s.others.map((o) => `${fmtUnit(o.unit, o.value)} ${toolUnitLabel(o.unit, configured)}`).join(', ')}</span>` : null}`}
            </td>
            <td class="is-action"><button type="button" class="row-more" onClick=${() => sessionDrawer(s, configured)} aria-label=${`Details of session ${s.id}`} title="Details"><${Icon} name="chevronRight" size=${16} /></button></td>
          </tr>`)}
        </tbody>
      </table>
    </div>
    <div class="sessions-foot">
      <span class="faint small num">Showing ${fmtInt(shown.length)} of ${fmtInt(filtered.length)}${truncated ? ` (the ${fmtInt(sessions.length)} most recent of ${fmtInt(total)} sessions)` : ''}</span>
      ${sorted.length > PAGE ? html`<${Button} size="sm" variant="ghost" icon=${all ? 'minus' : 'plus'} onClick=${() => setAll(!all)}>${all ? 'Show fewer' : `Show all ${sorted.length}`}</${Button}>` : null}
    </div>
  </div>`;
}
