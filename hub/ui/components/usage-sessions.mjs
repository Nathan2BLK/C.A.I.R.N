// Sessions table for the Usage screen: sortable columns (buttons in the headers, aria-sort), a tool filter,
// native units with exact/estimated, and zero-usage sessions labelled instead of hidden.
import { dayName } from './usage-trend.mjs';
import { html, useState, useMemo } from '../vendor/preact-htm.mjs';
import { sortSessions, unitMeta, toolUnitLabel, sourceOf, filterSessions, toolSeries } from '../lib/model-usage.mjs';
import { fmtUnit, fmtInt, relTime, fmtDate, fmtDurationMs, fmtTime, plural } from '../lib/format.mjs';
import { useConfiguredTools } from '../lib/hooks.mjs';
import { openDrawer } from '../lib/ui.mjs';
import { Precision, Badge } from './badge.mjs';
import { Segmented, Button, CommandHint, Switch } from './controls.mjs';
import { thing } from '../lib/things.mjs';
import { sessionThing } from './thing-kinds.mjs';
import { Icon } from './icons.mjs';

const COLS = [
  { key: 'start', label: 'Started', num: false, first: 'desc' },
  { key: 'harness', label: 'Tool', num: false, first: 'asc' },
  { key: 'agent', label: 'Agent', num: false, first: 'asc' },
  { key: 'dispatches', label: 'Hand-offs', num: true, first: 'desc' },
  { key: 'credits', label: 'Cost', num: true, first: 'desc' },
];
const PAGE = 12;
const when = (iso) => (iso ? fmtDate(iso, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'unknown');

function sessionDrawer(s, configured) {
  openDrawer({
    title: s.title || `${s.agentLabel || 'Session'} · ${s.harnessLabel}`,
    subtitle: s.title ? `${s.harnessLabel}, session ${s.id}` : `Session ${s.id}`,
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
        <p class="faint small">AIU and tokens are exact: the tool's own per-call accounting, summed only over the calls it recorded them for; "not recorded" means the tool never wrote that data for this call, not zero cost. A duration marked * is read from this transcript's own start and completion timestamps, and can include time the call spent queued. Tools and older sessions without these events show outcome and timing only.</p>
      </div>` : s.dispatches ? html`<p class="faint small">This session has ${plural(s.dispatches, 'hand-off')}, but no per-call detail: collect usage again to refresh the session summary.</p>` : null}
      <p class="faint small">Cairn keeps session ids, agent names and counts only. Message text is never read into the usage records.${s.title ? ' The name above is read from the tool\'s own files each time this list opens and shown only here: it is never stored, exported or logged.' : ''}</p>
      <${CommandHint} cmd="cairn usage report --by tool --json" />
    </div>`,
  });
}

/**
 * <SessionsTable sessions unitOrder total truncated filters onFilter toolNames />
 * `filters` ({tool, agent, zero}) live in the address (lib/model-usage.mjs sessionFilters); onFilter(patch) writes them.
 */
export function SessionsTable({ sessions, unitOrder, total, truncated, filters = { tool: 'all', agent: 'all', zero: 'show' }, onFilter = () => {}, toolNames = {}, titleNotes = [] }) {
  const [sort, setSort] = useState({ key: 'start', dir: 'desc' });
  const [all, setAll] = useState(false);
  const configured = useConfiguredTools();
  const tool = filters.tool;
  const sources = [...new Set(sessions.map((s) => sourceOf(s.harness)))].sort((a, b) => (toolNames[a] || a).localeCompare(toolNames[b] || b));
  const agents = [...new Set(sessions.map((s) => s.agent || '(unknown)'))];
  const agentLabel = (a) => (a === '(unknown)' ? 'Unknown' : (sessions.find((s) => s.agent === a) || {}).agentLabel || a);
  const filtered = filterSessions(sessions, filters);
  const sorted = useMemo(() => sortSessions(filtered, sort.key, sort.dir, unitOrder), [filtered, sort.key, sort.dir]);
  const shown = all ? sorted : sorted.slice(0, PAGE);
  const zero = sessions.filter((s) => s.zero).length;
  // The credits column is one column for every unit (units are never summed); when every row shown is
  // the same tool its header can say so ("Credits (Copilot · AIU)"), otherwise it stays unit-neutral.
  const soleUnit = filtered.length && filtered.every((s) => s.unit === filtered[0].unit) ? filtered[0].unit : null;
  const cols = COLS.map((c) => (c.key === 'credits' && soleUnit ? { ...c, label: `Cost (${toolUnitLabel(soleUnit, configured)})` } : c));

  const by = (c) => setSort((s) => (s.key === c.key ? { key: c.key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: c.first }));

  return html`<div class="sessions">
    <div class="sessions-tools" role="group" aria-label="Filter the sessions">
      ${sources.length > 1 ? html`<${Segmented} size="sm" label="Tool" value=${tool} onChange=${(v) => { onFilter({ tool: v }); setAll(false); }}
        options=${[{ value: 'all', label: `All tools · ${sessions.length}` }, ...sources.map((h) => ({ value: h, label: `${toolNames[h] || sessions.find((s) => sourceOf(s.harness) === h).harnessLabel} · ${sessions.filter((s) => sourceOf(s.harness) === h).length}` }))]} />` : null}
      ${agents.length > 1 ? html`<label class="sessions-agent"><span class="small faint">Agent</span>
        <select class="input input-sm" value=${filters.agent} onChange=${(e) => { onFilter({ agent: e.currentTarget.value }); setAll(false); }}>
          <option value="all">Every agent</option>
          ${agents.map((a) => html`<option value=${a}>${agentLabel(a)} · ${sessions.filter((s) => (s.agent || '(unknown)') === a).length}</option>`)}
        </select></label>` : null}
      ${filters.from ? html`<button type="button" class="btn btn-sm btn-secondary sessions-span" aria-label="Show every day again" onClick=${() => onFilter({ from: undefined, to: undefined })}>Started ${dayName(filters.from)}${filters.to === filters.from ? '' : ` to ${dayName(filters.to)}`} <${Icon} name="close" size=${12} /></button>` : null}
      ${zero ? html`<span class="sessions-zero"><${Switch} size="sm" checked=${filters.zero === 'hide'} onChange=${(v) => onFilter({ zero: v ? 'hide' : undefined })} label=${`Hide ${plural(zero, 'session')} with zero usage`} word=${false} /><span class="small" aria-hidden="true">Hide zero usage (${zero})</span></span>` : null}
      <p class="faint small sessions-hint">${sort.key === 'credits' && !soleUnit ? 'Cost sorts within each tool’s unit: units are never compared.' : ''}</p>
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
          ${shown.map((s) => html`<tr key=${`${s.harness}:${s.id}`} class=${s.zero ? 'is-zero' : ''} ...${thing('session', s.id, () => sessionThing(s, { when, cost: s.unit ? `${s.exact ? '' : '~'}${fmtUnit(s.unit, s.value)} ${toolUnitLabel(s.unit, configured)}` : null, open: () => sessionDrawer(s, configured), onlyAgent: () => onFilter({ agent: s.agent || '(unknown)' }), sessions: shown }))}>
            ${s.title
              // The tool's own name for the session leads; the time and the short id (full id on hover, selectable to copy) stay beneath it.
              ? html`<td><span class="cell-main sessions-title truncate" title=${s.title}>${s.title}</span><span class="sessions-sub faint"><span class="num" title=${when(s.start)}>${relTime(s.start)}</span><code class="truncate" title=${s.id}>${s.id}</code></span></td>`
              : html`<td><span class="cell-main num" title=${when(s.start)}>${relTime(s.start)}</span><code class="cell-sub faint truncate" title=${s.id}>${s.id}</code></td>`}
            <td><span class="sessions-tool"><span class=${`swatch series-${toolSeries(s.harness)}`} aria-hidden="true"></span>${s.harnessLabel}</span></td>
            <td>${s.agentLabel || html`<span class="faint" title="No session summary yet: collect usage to add it">unknown</span>`}${s.subagent ? html`<span class="cell-sub faint" title="A sub-agent's own session; the session that started it was not found">sub-agent</span>` : null}</td>
            <td class="is-num num">${s.dispatches ?? html`<span class="faint">–</span>`}</td>
            <td class="is-num">
              ${s.zero
                ? html`<${Badge} tone="neutral" icon="info" title="Zero usage: the session recorded no credits, so it cost nothing.">Zero usage</${Badge}>`
                : html`<span class="credit" title=${s.exact ? 'Exact: reported by the tool' : 'Estimated'}><span class="num">${s.exact ? '' : '~'}${fmtUnit(s.unit, s.value)}</span>${soleUnit ? '' : html` <span class="credit-unit">${unitMeta(s.unit).label}</span>`}</span>
                  ${s.others.length ? html`<span class="cell-sub num faint">+ ${s.others.map((o) => `${fmtUnit(o.unit, o.value)} ${toolUnitLabel(o.unit, configured)}`).join(', ')}</span>` : null}`}
            </td>
            <td class="is-action"><button type="button" class="row-more" onClick=${() => sessionDrawer(s, configured)} aria-label=${`Details of session ${s.title || s.id}`} title="Details"><${Icon} name="chevronRight" size=${16} /></button></td>
          </tr>`)}
        </tbody>
      </table>
    </div>
    <div class="sessions-foot">
      <span class="faint small num">Exact unless marked ~. Showing ${fmtInt(shown.length)} of ${fmtInt(filtered.length)}${truncated ? ` (the ${fmtInt(sessions.length)} most recent of ${fmtInt(total)} sessions)` : ''}</span>
      ${sorted.length > PAGE ? html`<${Button} size="sm" variant="ghost" icon=${all ? 'minus' : 'plus'} onClick=${() => setAll(!all)}>${all ? 'Show fewer' : `Show all ${sorted.length}`}</${Button}>` : null}
    </div>
    ${titleNotes.length ? html`<p class="faint small sessions-names">Session names come from each tool's own files. ${titleNotes.map((note) => note.replace(/\.$/, '')).join('. ')}. A session without a name shows its id.</p>` : null}
  </div>`;
}
