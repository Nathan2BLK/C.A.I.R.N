// Sessions table for the Usage screen: sortable columns (buttons in the headers, aria-sort), a tool filter,
// native units with exact/estimated, and zero-usage sessions labelled instead of hidden.
import { html, useState, useMemo } from '../vendor/preact-htm.mjs';
import { sortSessions, unitMeta } from '../lib/model-usage.mjs';
import { fmtUnit, fmtInt, relTime, fmtDate } from '../lib/format.mjs';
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

function sessionDrawer(s) {
  openDrawer({
    title: `${s.agentLabel || 'Session'} · ${s.harnessLabel}`,
    subtitle: `Session ${s.id}`,
    render: () => html`<div class="stack">
      <dl class="facts">
        <div><dt>Started</dt><dd class="num">${when(s.start)}</dd></div>
        ${s.last ? html`<div><dt>Last activity</dt><dd class="num">${when(s.last)}</dd></div>` : null}
        <div><dt>Credits</dt><dd>${s.unit ? html`<span class="num">${fmtUnit(s.unit, s.value)}</span> ${unitMeta(s.unit).label} <${Precision} exact=${unitMeta(s.unit).exact} />` : '–'}</dd></div>
        ${s.others.map((o) => html`<div><dt>Also</dt><dd><span class="num">${fmtUnit(o.unit, o.value)}</span> ${unitMeta(o.unit).label} <${Precision} exact=${unitMeta(o.unit).exact} /></dd></div>`)}
        <div><dt>Agent</dt><dd>${s.agentLabel || html`<span class="faint">Unknown: no session summary yet</span>`}</dd></div>
        <div><dt>Hand-offs</dt><dd class="num">${s.dispatches ?? '–'}</dd></div>
        <div><dt>Turns</dt><dd class="num">${s.turns ?? '–'}</dd></div>
        <div><dt>Models</dt><dd>${s.models.length ? s.models.map((m) => html`<code>${m}</code>`) : '–'}</dd></div>
        <div><dt>Ledger rows</dt><dd class="num">${s.rows ?? '–'}</dd></div>
      </dl>
      ${s.zero ? html`<p class="muted">Zero usage: this session recorded no credits, so it cost nothing. It is listed so nothing is hidden.</p>` : null}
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
  const harnesses = [...new Set(sessions.map((s) => s.harness))];
  const filtered = tool === 'all' ? sessions : sessions.filter((s) => s.harness === tool);
  const sorted = useMemo(() => sortSessions(filtered, sort.key, sort.dir, unitOrder), [filtered, sort.key, sort.dir]);
  const shown = all ? sorted : sorted.slice(0, PAGE);
  const zero = sessions.filter((s) => s.zero).length;

  const by = (c) => setSort((s) => (s.key === c.key ? { key: c.key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: c.first }));

  return html`<div class="sessions">
    <div class="sessions-tools">
      ${harnesses.length > 1 ? html`<${Segmented} size="sm" label="Show sessions from" value=${tool} onChange=${(v) => { setTool(v); setAll(false); }}
        options=${[{ value: 'all', label: `All · ${sessions.length}` }, ...harnesses.map((h) => ({ value: h, label: `${sessions.find((s) => s.harness === h).harnessLabel} · ${sessions.filter((s) => s.harness === h).length}` }))]} />` : null}
      <p class="faint small">${sort.key === 'credits' ? 'Credits sort within each unit, exact AIU first: units are never compared. ' : ''}${zero ? `${zero === 1 ? '1 session has' : `${zero} sessions have`} zero usage: no credits recorded, listed so nothing is hidden.` : ''}</p>
    </div>
    <div class="table-scroll">
      <table class="data-table sessions-table">
        <caption class="sr-only">Sessions, sorted by ${COLS.find((c) => c.key === sort.key).label.toLowerCase()} ${sort.dir === 'asc' ? 'ascending' : 'descending'}</caption>
        <thead><tr>
          ${COLS.map((c) => html`<th scope="col" class=${c.num ? 'is-num' : ''} aria-sort=${sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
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
                : html`<span class="credit"><span class="num">${fmtUnit(s.unit, s.value)}</span> <span class="credit-unit">${unitMeta(s.unit).label}</span> <${Precision} exact=${s.exact} compact /></span>
                  ${s.others.length ? html`<span class="cell-sub num faint">+ ${s.others.map((o) => `${fmtUnit(o.unit, o.value)} ${unitMeta(o.unit).label}`).join(', ')}</span>` : null}`}
            </td>
            <td class="is-action"><button type="button" class="row-more" onClick=${() => sessionDrawer(s)} aria-label=${`Details of session ${s.id}`} title="Details"><${Icon} name="chevronRight" size=${16} /></button></td>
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
