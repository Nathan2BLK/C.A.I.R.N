// Usage: what your AI work costs, per day, per model, per tool and per agent, in each tool's own unit,
// and the quota of each tool for the current cycle (components/usage-quota.mjs).
// Reads GET /api/usage?days= (and GET /api/audit for ledger coverage) through lib/model-usage.mjs.
// Collect runs as a job: preview first, then progress on this page, then a result toast.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useResource, useToolFacts } from '../lib/hooks.mjs';
import { usageToolTiles, usageToolsPhrase } from '../lib/model-tools.mjs';
import { apiMode } from '../lib/api.mjs';
import { usageModel, RANGES, LEDGER_STALE_MIN, toolGauges, sessionFilters, withSessionTitles } from '../lib/model-usage.mjs';
import { fmtUnit, fmtInt, fmtPct, relTime, plural, plainNote } from '../lib/format.mjs';
import { Card } from '../components/card.mjs';
import { PageHeader } from '../components/page.mjs';
import { Badge, Precision } from '../components/badge.mjs';
import { Button, Segmented, CommandHint } from '../components/controls.mjs';
import { Bars } from '../components/charts.mjs';
import { EmptyState, ErrorState, Skeleton } from '../components/states.mjs';
import { Icon, Waymark } from '../components/icons.mjs';
import { Term } from '../components/term.mjs';
import { UsageTrend } from '../components/usage-trend.mjs';
import { SessionsTable } from '../components/usage-sessions.mjs';
import { UsageQuota } from '../components/usage-quota.mjs';
import { JobProgress, JobConfirm, useJob } from '../components/quality-job.mjs';
import { FuelGauges } from '../components/usage-gauges.mjs';
import { SubNav, replaceQuery } from '../components/subnav.mjs';
import { savingsModel, fmtRatio } from '../lib/model-brief.mjs';
import { fmtTokens } from '../lib/format.mjs';
import { href } from '../lib/router.mjs';

const VIEWS = ['overview', 'sessions', 'budgets'];

const LEVEL = { warn: { icon: 'alert', word: 'Check' }, info: { icon: 'info', word: 'Note' } };

function Alerts({ alerts }) {
  if (!alerts.length) return null;
  return html`<ul class="uq-alerts" aria-label="Things to check about the usage data">
    ${alerts.map((a) => {
      const lv = LEVEL[a.level] || LEVEL.info;
      return html`<li class=${`uq-alert level-${a.level}`} key=${a.id}>
        <span class="uq-alert-glyph" aria-hidden="true"><${Icon} name=${lv.icon} size=${14} /></span>
        <div class="uq-alert-text"><p class="uq-alert-title"><span class="sr-only">${lv.word}: </span>${a.title}</p><p class="uq-alert-body">${a.body}${a.action === 'collect' ? ' Use “Collect usage…” at the top.' : ''}</p></div>
      </li>`;
    })}
  </ul>`;
}

// One track for every bar (CSS grid columns in usage.css), each filled with its tool's colour. When a breakdown
// covers only part of the tool's total (sessions with an agent name, rows with a model), the head says "X of Y".
function UnitBars({ groups, label, empty, byUnit = {}, partWord }) {
  if (!groups.length) return html`<p class="faint small">${empty}</p>`;
  return html`<div class="unit-bars">
    ${groups.map((g) => {
      const tool = byUnit[g.unit] || null;
      const whole = tool && tool.total > g.total * 1.005 ? tool.total : null;
      return html`<div class="unit-group">
      <p class="unit-head"><span class=${`swatch series-${tool ? tool.series : 4}`} aria-hidden="true"></span><span>${tool ? tool.label : g.meta.tool || ''} · ${g.meta.label}</span><${Precision} exact=${g.meta.exact} compact />
        <span class="faint num" title=${whole ? `The rest has no ${partWord}` : ''}>${whole ? `${fmtUnit(g.unit, g.total)} of ${fmtUnit(g.unit, whole)}, ${partWord ? `sessions with ${partWord}` : 'part'}` : `${fmtUnit(g.unit, g.total)} total`}</span></p>
      <${Bars} label=${`${label}, ${g.meta.label}`} items=${g.items.slice(0, 6).map((i) => ({
        label: i.label, value: i.value, tone: `series-${tool ? tool.series : 4}`,
        display: `${fmtUnit(g.unit, i.value)} · ${fmtPct(i.share)}`,
        title: `${i.label}: ${fmtUnit(g.unit, i.value)} ${g.meta.label}${i.sessions ? `, ${plural(i.sessions, 'session')}` : ''}`,
      }))} />
      ${g.items.length > 6 ? html`<p class="faint small">and ${g.items.length - 6} more, ${fmtUnit(g.unit, g.items.slice(6).reduce((s, i) => s + i.value, 0))} ${g.meta.label} together</p>` : null}
    </div>`;
    })}
  </div>`;
}

function Coverage({ m, toolsWord = 'your AI tools' }) {
  const c = m.coverage.coverage;
  const pct = c && c.sessions ? c.withLedger / c.sessions : null;
  return html`<${Card} id="coverage" title="Usage records" generatedAt=${m.ledger.updated || undefined} staleAfter=${LEDGER_STALE_MIN} source="cairn usage collect">
    <div class="coverage">
      <p class="faint small"><${Term} id="ledger">Usage records</${Term}> are what “Collect usage” reads from your session files: one line per model call.</p>
      ${c && c.sessions ? html`<div class="coverage-meter">
        <p class="coverage-line"><span class="num coverage-big">${fmtInt(c.withLedger)}</span><span class="muted"> of <span class="num">${fmtInt(c.sessions)}</span> sessions with a transcript have usage records</span></p>
        <svg class="coverage-bar" viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label=${`${fmtPct(pct)} of sessions covered; the cost goal needs 80%`}>
          <rect class="bar-bg" x="0" y="0" width="100" height="8" rx="4" />
          <rect class=${`bar-fill ${pct >= 0.8 ? 'tone-ok' : 'tone-warn'}`} x="0" y="0" width=${Math.max(1.5, pct * 100)} height="8" rx="4" />
          <line class="coverage-target" x1="80" x2="80" y1="0" y2="8" vector-effect="non-scaling-stroke" />
        </svg>
        <p class="faint small">Last ${c.days || 30} days, from the audit ${relTime(c.at)}. The cost goal needs 80% or more (tick).${c.zeroUsage.length ? ` ${plural(c.zeroUsage.length, 'session')} without any credits left out.` : ''}</p>
      </div>` : c && c.complete ? html`<p class="coverage-ok"><${Icon} name="check" size=${16} /><span>Every session with a transcript has usage records <span class="faint">(audit ${relTime(c.at)})</span>.</span></p>`
        : html`<p class="faint small">After an audit (Improvements), this shows whether every session with a transcript has usage records.</p>`}
      <dl class="facts">
        <div><dt>Last collected</dt><dd>${m.ledger.updated ? html`<span class=${`num ${m.ledger.stale ? 'tone-warn' : ''}`}>${relTime(m.ledger.updated)}</span>` : 'never'}</dd></div>
        <div><dt>Records in range</dt><dd class="num">${fmtInt(m.ledger.rows)}${m.ledger.invalidRows ? html` <span class="tone-warn">· ${fmtInt(m.ledger.invalidRows)} unreadable</span>` : null}</dd></div>
        <div><dt>Agent counts</dt><dd>${m.sessions.length ? html`<span class="num">${m.coverage.withSummary} of ${m.sessions.length}</span> sessions` : '–'}</dd></div>
        <div><dt>File</dt><dd><code class="truncate" title=${m.ledger.path}>${m.ledger.path}</code></dd></div>
      </dl>
      <p class="faint small">Collecting reads the session files ${toolsWord} already write on this laptop. It keeps agent names and counts, never message text, and costs no credits.</p>
      ${m.unitsNote || m.notes.length ? html`<details class="server-notes"><summary>${plural(m.notes.length + (m.unitsNote ? 1 : 0), 'note')} from Cairn</summary>
        <ul>${m.unitsNote ? html`<li>${plainNote(m.unitsNote)}</li>` : null}${m.notes.map((n) => html`<li>${plainNote(n)}</li>`)}</ul></details>` : null}
    </div>
  </${Card}>`;
}

// What the brain saved: tokens agents did not read because the brain answered with a part of a note.
// Brain tokens, an estimate: it sits apart from the tools' units and is never added to them.
function Savings({ res, days }) {
  const sm = res.data ? savingsModel(res.data, { requestedDays: days }) : null;
  const body = res.status === 'error' && !res.data
    ? html`<p class="faint small">Could not read the brain’s retrieval records${res.error && res.error.message ? `: ${res.error.message}` : ''}. <button type="button" class="link-btn" onClick=${res.reload}>Try again</button></p>`
    : !sm ? html`<${Skeleton} lines=${3} label="Loading what your brain saved" />`
      : sm.state !== 'ok' ? html`<div class="us-saved-empty"><${Waymark} kind="pending" size=${14} /><p>${sm.line}${sm.state === 'none' ? html` <a href=${href('brain')}>Open the brain</a>` : null}</p></div>`
        : html`<div class="us-saved">
          <div class="us-saved-fig">
            <p><span class="figure figure-lg num">≈${fmtTokens(sm.avoided)}</span><span class="figure-unit">tokens not read</span></p>
            <p class="faint small">in ${plural(sm.days, 'day')}, over ${plural(sm.measured, 'measured question')} · estimate</p>
          </div>
          <div class="us-saved-bars" role="img" aria-label=${`Full source notes ${fmtTokens(sm.sources)} tokens; answers returned ${fmtTokens(sm.served)} tokens`}>
            <p class="us-saved-row"><span>Whole notes</span><svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="us-saved-track" width="100" height="8" /><rect class="us-saved-full grow-x" width="100" height="8" /></svg><span class="num">${fmtTokens(sm.sources)}</span></p>
            <p class="us-saved-row"><span>Brain answers</span><svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="us-saved-track" width="100" height="8" /><rect class="us-saved-part grow-x" width=${Math.max(1.5, (sm.share || 0) * 100)} height="8" /></svg><span class="num">${fmtTokens(sm.served)}</span></p>
            <p class="faint small">${sm.ratio ? html`Answers are <b class="num">${fmtRatio(sm.ratio)}</b> smaller than the notes they came from. ` : null}${plural(sm.answered, 'question')} of ${fmtInt(sm.questions)} found something.${sm.notMeasurable ? ` ${plural(sm.notMeasurable, 'older question')} not measured, so the figure is low.` : ''}</p>
          </div>
        </div>`;
  return html`<${Card} id="savings" title="What your brain saved" generatedAt=${res.env ? res.env.generatedAt : undefined} source=${`cairn usage savings --days ${days} --json`}
    actions=${html`<span class="tag is-dashed">brain tokens, not credits</span>`}>
    ${body}
    ${sm ? html`<details class="server-notes us-saved-method"><summary>How this is estimated</summary><p class="small">${sm.method}</p>
      <p class="small faint">Counted in brain tokens, apart from each tool’s own unit: never added to credits or usage tokens.</p></details>` : null}
  </${Card}>`;
}

function Loading() {
  return html`<div aria-busy="true">
    <div class="kpi-strip is-loading"><${Skeleton} lines=${2} /></div>
    <div class="usage-grid">
      <div class="span-8 uq-skel"><${Skeleton} block /></div>
      <div class="span-4 uq-skel"><${Skeleton} lines=${6} /></div>
    </div>
  </div>`;
}

function DataNotes({ alerts }) {
  if (!alerts.length) return null;
  return html`<details class="uq-notes" open=${alerts.some((a) => a.level === 'warn')}>
    <summary><${Waymark} kind=${alerts.some((a) => a.level === 'warn') ? 'check' : 'info'} size=${14} /> ${plural(alerts.length, 'note')} about the data</summary>
    <${Alerts} alerts=${alerts} />
  </details>`;
}

export function UsageScreen({ route }) {
  // Range, tab and session filters live in the address (#/usage?days=30&view=sessions&tool=kiro),
  // so a link or a reload keeps them.
  const query = (route && route.query) || {};
  const asked = Number(query.days);
  const days = RANGES.includes(asked) ? asked : 7;
  const view = VIEWS.includes(query.view) ? query.view : 'overview';
  const res = useResource(`/api/usage?days=${days}`);
  const audit = useResource('/api/audit');
  const savings = useResource(`/api/usage/savings?days=${days}`);
  // The tools' own session names, read from their files only when the Sessions list is open. Without them
  // (not loaded yet, or a tool that names nothing) every row keeps its id as before.
  const titles = useResource(`/api/usage/session-titles?days=${days}`, { skip: view !== 'sessions' });
  const [dayCursor, setDayCursor] = useState(null);
  const [span, setSpan] = useState(null); // days picked by dragging on a chart
  useEffect(() => { setSpan(null); setDayCursor(null); }, [days]);
  const job = useJob('collect');
  const toolFacts = useToolFacts();
  const toolsWord = usageToolsPhrase(toolFacts);
  const [confirm, setConfirm] = useState(null);
  useEffect(() => { document.title = 'Usage · Cairn'; }, []);

  const setQ = (patch) => replaceQuery('usage', { ...query, ...patch, days: (patch.days ?? days) === 7 ? undefined : (patch.days ?? days) });
  const pick = (v) => setQ({ days: Number(v) });
  const collect = () => setConfirm({ key: Date.now(), kind: 'collect', params: {}, title: 'Collect usage from your sessions', verb: 'Collect' });
  const collecting = !!job;
  const mock = apiMode().mode === 'mock';
  const m = res.data ? usageModel(res.data, { requestedDays: days, audit: audit.data || null, notes: (res.env && res.env.notes) || [], mock }) : null;
  const empty = m && m.empty === 'no-ledger';
  const tiles = m ? usageToolTiles(m.byTool, toolFacts) : [];
  const gauges = m ? toolGauges(m, { tiles, quota: res.data.quota }) : [];
  const sources = gauges.map((g) => g.source);
  const names = Object.fromEntries(gauges.map((g) => [g.source, g.label]));
  const filters = m ? sessionFilters(query, m.sessions) : null;

  // One primary action: "Collect usage…" in the header (the empty state carries it when there is nothing yet).
  const head = html`<${PageHeader} title="Usage"
    lede=${html`What your AI work costs in ${toolsWord}, each tool in its own unit and against its own <${Term} id="quota">quota</${Term}>. Units are never added together.`}
    actions=${html`
      <${Segmented} label="Range" value=${String(days)} onChange=${pick} options=${RANGES.map((r) => ({ value: String(r), label: `${r} days` }))} />
      <${Button} className=${empty ? 'is-reserved' : ''} variant=${m && (m.ledger.stale || m.alerts.some((a) => a.action === 'collect')) ? 'primary' : 'secondary'} icon="refresh" busy=${collecting} onClick=${collect}>Collect usage…</${Button}>`} />`;

  const nav = m && !m.empty ? html`<${SubNav} label="Usage sections" base="usage" current=${view} query=${{ days: days === 7 ? undefined : days }}
    tabs=${[{ id: 'overview', label: 'Overview' }, { id: 'sessions', label: 'Sessions', count: fmtInt(m.sessionCount) }, { id: 'budgets', label: 'Budgets and records', count: m.alerts.length ? m.alerts.length : null }]} />` : null;

  let body;
  if (res.status === 'error') body = html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="usage" />`;
  else if (!m || (audit.status === 'loading' && !audit.data)) body = html`<${Loading} />`;
  else if (m.empty === 'no-ledger') {
    body = html`<div class="usage-first">
      <${EmptyState} icon="usage" stones=${1} title="No usage collected yet"
        body=${`Cairn counts what ${toolsWord} spent from the session files they already write on this computer. Collecting reads them locally, keeps agent names and counts only, and costs nothing. Then this page shows one gauge per tool, each in its own unit.`}
        action=${{ label: 'Collect usage…', icon: 'refresh', onClick: collect }} />
      <div class="uq-cli"><${CommandHint} cmd="cairn usage collect" /></div>
      <${UsageQuota} quota=${res.data.quota} onChanged=${res.reload} sources=${sources.length ? sources : null} names=${names} />
    </div>`;
  } else if (m.empty === 'no-rows') {
    body = html`<${EmptyState} icon="usage" title=${`No sessions in the last ${m.days} days`}
      body=${`The usage records have nothing in this range. Pick a longer range, or collect usage if you worked with ${toolsWord} since ${m.ledger.updated ? relTime(m.ledger.updated) : 'the last collection'}.`}
      action=${m.days < 90 ? { label: 'Show 90 days', onClick: () => pick(90) } : null} />
      <${UsageQuota} quota=${res.data.quota} onChanged=${res.reload} sources=${sources.length ? sources : null} names=${names} />`;
  } else if (view === 'sessions') {
    body = html`<${Card} id="sessions" title="Sessions" count=${fmtInt(m.sessionCount)} generatedAt=${m.ledger.updated || undefined} staleAfter=${LEDGER_STALE_MIN} source="cairn usage report --json">
      ${m.sessions.length
        ? html`<${SessionsTable} sessions=${withSessionTitles(m.sessions, titles.data && titles.data.titles)} unitOrder=${m.unitOrder} total=${m.sessionCount} truncated=${m.truncated}
            filters=${filters} onFilter=${(patch) => setQ(patch)} toolNames=${names} titleNotes=${(titles.env && titles.env.notes) || []} />`
        : html`<${EmptyState} compact icon="usage" title="No sessions listed" body="The usage records have rows but no session ids in this range." />`}
    </${Card}>`;
  } else if (view === 'budgets') {
    body = html`
      <${DataNotes} alerts=${m.alerts} />
      <${UsageQuota} quota=${res.data.quota} onChanged=${res.reload} sources=${sources} names=${names} />
      <div class="usage-grid">
        <div class="span-12"><${Coverage} m=${m} toolsWord=${toolsWord} /></div>
      </div>`;
  } else {
    const multi = gauges.filter((g) => g.total > 0);
    // One day cursor for every per-day chart: by default the last day any tool recorded something.
    const lastAny = (m.series || []).reduce((acc, d, i) => (multi.some((g) => (d.cost[g.unit] || 0) > 0) ? i : acc), (m.series || []).length - 1);
    const shared = { cursor: dayCursor, setCursor: setDayCursor, fallback: lastAny, span, setSpan };
    const byUnit = Object.fromEntries(gauges.filter((g) => g.unit).map((g) => [g.unit, { label: g.label, series: g.series, total: g.total }]));
    body = html`
      <${FuelGauges} gauges=${gauges} days=${m.days} />
      ${m.alerts.length ? html`<p class="uq-notes-link small"><${Waymark} kind=${m.alerts.some((a) => a.level === 'warn') ? 'check' : 'info'} size=${14} />
        <a href=${`#/usage?${days === 7 ? '' : `days=${days}&`}view=budgets`}>${plural(m.alerts.length, 'note')} about the data</a></p>` : null}
      <div class="usage-grid">
        <div class="span-12">
          <${Card} id="trend" title=${multi.length > 1 ? 'Per day, one chart per tool' : 'Per day'} generatedAt=${m.ledger.updated || undefined} staleAfter=${LEDGER_STALE_MIN} source=${`cairn usage report --by day --since ${m.days}d --json`}>
            ${multi.length
              ? html`<div class=${`trend-multiples n-${multi.length}`}>${multi.map((g) => html`<${UsageTrend} key=${g.source} series=${m.series} units=${m.units} only=${g.unit} tone=${g.series} name=${multi.length > 1 ? g.label : null} shared=${shared} />`)}</div>
                <p class="trend-span-foot small">${span
                  ? html`<a class="btn btn-sm btn-secondary" href=${`#/usage?${days === 7 ? '' : `days=${days}&`}view=sessions&from=${m.series[span.from].day}&to=${m.series[span.to].day}`}>See the sessions of ${span.from === span.to ? 'that day' : 'those days'}</a>
                    <button type="button" class="btn btn-sm btn-ghost" onClick=${() => setSpan(null)}>Show every day</button>`
                  : html`<span class="faint">Drag across the days to add them up. With the keyboard: Shift and the arrows.</span>`}</p>`
              : html`<p class="faint">Nothing recorded in this range.</p>`}
          </${Card}>
        </div>
        <div class="span-12"><${Savings} res=${savings} days=${days} /></div>
        <div class="span-6">
          <${Card} id="by-agent" title="By agent" count=${m.coverage.withSummary ? m.agentCount : null}>
            <${UnitBars} groups=${m.coverage.withSummary ? m.byAgent : []} byUnit=${byUnit} partWord="an agent name" label="Cost by agent" empty="No session in this window has an agent name yet. Agent names come from the session summary that collecting writes: collect usage to add it." />
            ${m.unknownAgent && m.coverage.withSummary ? html`<p class="faint small uq-unknown-agent"><strong>${m.unknownAgent.label}.</strong> ${m.unknownAgent.help}</p>` : null}
            <p class="faint small uq-foot-note">A hand-off’s cost goes to the agent called when the tool recorded it (Copilot, Claude Code; Kiro, from the sub-agent's own session); the rest stays with the agent that started the session. Kiro runs each sub-agent in a session of its own: its credits and hand-off count under the session that started it. “Default chat” is a session where no agent was picked: to work with Cairn’s team, pick the coordinator in your tool. <a href=${`#/usage?${days === 7 ? '' : `days=${days}&`}view=sessions`}>See the sessions</a></p>
          </${Card}>
        </div>
        <div class="span-6">
          <${Card} id="by-model" title="By model" count=${m.byModel.reduce((s, g) => s + g.items.length, 0) || null} source="cairn usage report --by model --json">
            <${UnitBars} groups=${m.byModel} byUnit=${byUnit} partWord="a model name" label="Cost by model" empty="No model recorded usage in this window." />
            ${m.modelGaps ? html`<p class="faint small uq-foot-note">${m.modelGaps}</p>` : null}
          </${Card}>
        </div>
      </div>`;
  }

  return html`<div class="page page-usage">
    ${head}
    ${nav}
    <${JobProgress} kinds=${['collect']} />
    ${m && res.status === 'loading' ? html`<p class="uq-range-wait small muted" role="status"><span class="btn-spinner" aria-hidden="true"></span>Reading the last ${days} days…</p><div class="uq-old-range" aria-busy="true">${body}</div>` : body}
    <${JobConfirm} request=${confirm} onClose=${() => setConfirm(null)} />
  </div>`;
}
