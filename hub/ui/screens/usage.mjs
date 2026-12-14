// Usage: what your AI work costs, per day, per model, per tool and per agent, in each tool's own unit,
// and the quota of each tool for the current cycle (components/usage-quota.mjs).
// Reads GET /api/usage?days= (and GET /api/audit for ledger coverage) through lib/model-usage.mjs.
// Collect runs as a job: preview first, then progress on this page, then a result toast.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useResource, useToolFacts } from '../lib/hooks.mjs';
import { usageToolTiles, usageToolsPhrase } from '../lib/model-tools.mjs';
import { apiMode } from '../lib/api.mjs';
import { usageModel, RANGES, LEDGER_STALE_MIN } from '../lib/model-usage.mjs';
import { fmtUnit, fmtInt, fmtPct, relTime, plural, plainNote } from '../lib/format.mjs';
import { Card } from '../components/card.mjs';
import { PageHeader, StatStrip } from '../components/page.mjs';
import { Badge, Precision } from '../components/badge.mjs';
import { Button, Segmented, CommandHint } from '../components/controls.mjs';
import { Bars } from '../components/charts.mjs';
import { EmptyState, ErrorState, Skeleton } from '../components/states.mjs';
import { Icon } from '../components/icons.mjs';
import { Term } from '../components/term.mjs';
import { UsageTrend } from '../components/usage-trend.mjs';
import { SessionsTable } from '../components/usage-sessions.mjs';
import { UsageQuota } from '../components/usage-quota.mjs';
import { JobProgress, JobConfirm, useJob } from '../components/quality-job.mjs';

const LEVEL = { warn: { icon: 'alert', word: 'Check' }, info: { icon: 'info', word: 'Note' } };

function kpis(m) {
  const items = m.units.map((u) => ({
    id: `u-${u.unit}`, label: `${u.name}, ${m.days} days`, value: fmtUnit(u.unit, u.total), unit: u.label, precision: u.exact,
    hint: u.unit === 'nano_aiu' ? 'Reported by Copilot itself' : u.unit === 'credit' ? 'Reported by Kiro itself' : u.exact ? 'Reported by the tool itself' : 'Estimated from tokens',
  }));
  const harnesses = [...new Set(m.sessions.map((s) => s.harness))];
  const byHarness = harnesses.map((h) => `${m.sessions.filter((s) => s.harness === h).length} ${m.sessions.find((s) => s.harness === h).harnessLabel}`);
  items.push({ id: 'sessions', label: `Sessions, ${m.days} days`, value: fmtInt(m.sessionCount), hint: m.truncated ? `${fmtInt(m.sessions.length)} most recent listed below` : byHarness.join(' · ') || 'None yet' });
  const main = m.units[0];
  if (main) {
    const others = m.units.slice(1).filter((u) => u.perSession !== null).map((u) => `+ ${fmtUnit(u.unit, u.perSession)} ${u.label}${u.exact ? '' : ' (est.)'}`);
    items.push({
      id: 'per-session', label: 'Credits per session', value: main.perSession === null ? '–' : fmtUnit(main.unit, main.perSession), unit: `${main.label} / session`, precision: main.exact,
      hint: [...others, main.perSessionBasis === 'recent' ? `average of the ${m.sessions.length} most recent` : `over ${plural(main.sessions, 'session')} with ${main.label}`].join(' · '),
    });
  }
  items.push({
    id: 'dispatches', label: 'Hand-offs to specialists', value: m.dispatches.known ? fmtInt(m.dispatches.total) : '–',
    hint: m.dispatches.known ? `${(m.dispatches.total / m.dispatches.known).toFixed(1)} per session${m.dispatches.unknown ? ` · ${m.dispatches.unknown} without a count` : ''}` : 'Needs a session summary: collect usage',
  });
  return items;
}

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

function UnitBars({ groups, label, empty }) {
  if (!groups.length) return html`<p class="faint small">${empty}</p>`;
  return html`<div class="unit-bars">
    ${groups.map((g) => html`<div class="unit-group">
      <p class="unit-head"><span>${g.meta.label}</span><${Precision} exact=${g.meta.exact} compact /><span class="faint num">${fmtUnit(g.unit, g.total)} total</span></p>
      <${Bars} label=${`${label}, ${g.meta.label}`} items=${g.items.slice(0, 6).map((i) => ({
        label: i.label, value: i.value, tone: 'accent',
        display: `${fmtUnit(g.unit, i.value)} · ${fmtPct(i.share)}`,
        title: `${i.label}: ${fmtUnit(g.unit, i.value)} ${g.meta.label}${i.sessions ? `, ${plural(i.sessions, 'session')}` : ''}`,
      }))} />
      ${g.items.length > 6 ? html`<p class="faint small">and ${g.items.length - 6} more, ${fmtUnit(g.unit, g.items.slice(6).reduce((s, i) => s + i.value, 0))} ${g.meta.label} together</p>` : null}
    </div>`)}
  </div>`;
}

function ToolTiles({ tools }) {
  if (!tools.length) return html`<p class="faint small">No tool recorded usage in this window.</p>`;
  return html`<ul class="tool-tiles">
    ${tools.map((t) => html`<li class=${`tool-tile ${t.lead ? 'is-lead' : ''}`}>
      <p class="tool-name">${t.label}${t.lead ? html` <${Badge} tone="info" title="The tool with the most sessions in this range">Most used</${Badge}>` : null}</p>
      ${t.values.map((v) => html`<p class="tool-value"><span class="num">${fmtUnit(v.unit, v.value)}</span> <span class="tool-unit">${v.meta.label}</span> <${Precision} exact=${v.meta.exact} compact /></p>`)}
      ${t.note ? html`<p class="faint small">${t.note}</p>` : html`<p class="faint small num">${plural(t.sessions, 'session')} listed · ${fmtInt(t.rows)} rows</p>`}
    </li>`)}
  </ul>`;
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

function Loading() {
  return html`<div aria-busy="true">
    <div class="kpi-strip is-loading"><${Skeleton} lines=${2} /></div>
    <div class="usage-grid">
      <div class="span-8 uq-skel"><${Skeleton} block /></div>
      <div class="span-4 uq-skel"><${Skeleton} lines=${6} /></div>
    </div>
  </div>`;
}

export function UsageScreen({ route }) {
  // The range lives in the address (#/usage?days=30), so a link or a reload keeps it.
  const asked = Number(route && route.query && route.query.days);
  const days = RANGES.includes(asked) ? asked : 7;
  const res = useResource(`/api/usage?days=${days}`);
  const audit = useResource('/api/audit');
  const job = useJob('collect');
  const toolFacts = useToolFacts();
  const toolsWord = usageToolsPhrase(toolFacts);
  const [confirm, setConfirm] = useState(null);
  useEffect(() => { document.title = 'Usage · Cairn'; }, []);

  const pick = (v) => { const n = Number(v); const next = n === 7 ? '#/usage' : `#/usage?days=${n}`; if (location.hash !== next) history.replaceState(history.state, '', next); dispatchEvent(new HashChangeEvent('hashchange')); };
  const collect = () => setConfirm({ key: Date.now(), kind: 'collect', params: {}, title: 'Collect usage from your sessions', verb: 'Collect' });
  const collecting = !!job;
  const mock = apiMode().mode === 'mock';
  const m = res.data ? usageModel(res.data, { requestedDays: days, audit: audit.data || null, notes: (res.env && res.env.notes) || [], mock }) : null;
  const empty = m && m.empty === 'no-ledger';

  // One primary action: "Collect usage…" in the header (the empty state carries it when there is nothing yet).
  const head = html`<${PageHeader} title="Usage"
    lede=${html`What your AI work costs in ${toolsWord}, in each tool’s own unit (Copilot <${Term} id="aiu">AIU</${Term}>, Kiro credits), each with its own <${Term} id="quota">quota</${Term}>. Units are never added together.`}
    actions=${html`
      <${Segmented} label="Range" value=${String(days)} onChange=${pick} options=${RANGES.map((r) => ({ value: String(r), label: `${r} days` }))} />
      <${Button} className=${empty ? 'is-reserved' : ''} variant=${m && (m.ledger.stale || m.alerts.some((a) => a.action === 'collect')) ? 'primary' : 'secondary'} icon="refresh" busy=${collecting} onClick=${collect}>Collect usage…</${Button}>`} />`;

  let body;
  if (res.status === 'error') body = html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="usage" />`;
  else if (!m || (audit.status === 'loading' && !audit.data)) body = html`<${Loading} />`;
  else {
    if (m.empty === 'no-ledger') {
      body = html`<${EmptyState} icon="usage" title="No usage collected yet"
        body=${`Cairn counts credits from the session files ${toolsWord} already write on this laptop. Collecting reads them locally, keeps agent names and counts only, and costs no credits. Afterwards this page shows your credits per day, per model, per tool and per agent.`}
        action=${{ label: 'Collect usage…', icon: 'refresh', onClick: collect }} />
        <div class="uq-cli"><${CommandHint} cmd="cairn usage collect" /></div>
        <${UsageQuota} quota=${res.data.quota} onChanged=${res.reload} />`;
    } else if (m.empty === 'no-rows') {
      body = html`<${EmptyState} icon="usage" title=${`No sessions in the last ${m.days} days`}
        body=${`The usage records have nothing in this range. Pick a longer range, or collect usage if you worked with ${toolsWord} since ${m.ledger.updated ? relTime(m.ledger.updated) : 'the last collection'}.`}
        action=${m.days < 90 ? { label: 'Show 90 days', onClick: () => pick(90) } : null} />
        <${UsageQuota} quota=${res.data.quota} onChanged=${res.reload} />`;
    } else {
      body = html`
        <${Alerts} alerts=${m.alerts} />
        <div class="usage-kpis" data-cells=${Math.min(6, m.units.length + 3)}><${StatStrip} label="Usage numbers" items=${kpis(m)} /></div>
        <${UsageQuota} quota=${res.data.quota} onChanged=${res.reload} />
        <div class="usage-grid">
          <div class="span-8">
            <${Card} id="trend" title="Credits per day" generatedAt=${m.ledger.updated || undefined} staleAfter=${LEDGER_STALE_MIN} source=${`cairn usage report --by day --since ${m.days}d --json`}>
              ${m.units.length ? html`<${UsageTrend} series=${m.series} units=${m.units} />` : html`<p class="faint">No credits recorded in this range.</p>`}
            </${Card}>
          </div>
          <div class="span-4"><${Coverage} m=${m} toolsWord=${toolsWord} /></div>
          <div class="span-4">
            <${Card} id="by-tool" title="By tool" source="cairn usage report --by tool --json">
              <${ToolTiles} tools=${usageToolTiles(m.byTool, toolFacts)} />
              <p class="faint small uq-foot-note">Each tool has its own unit, so they sit side by side, never in one total.</p>
            </${Card}>
          </div>
          <div class="span-4">
            <${Card} id="by-model" title="By model" count=${m.byModel.reduce((s, g) => s + g.items.length, 0) || null} source="cairn usage report --by model --json">
              <${UnitBars} groups=${m.byModel} label="Credits by model" empty="No model recorded usage in this window." />
            </${Card}>
          </div>
          <div class="span-4">
            <${Card} id="by-agent" title="By agent" count=${m.coverage.withSummary ? m.agentCount : null}>
              <${UnitBars} groups=${m.coverage.withSummary ? m.byAgent : []} label="Credits by agent" empty="No session in this window has an agent name yet. Agent names come from the session summary that collecting writes: collect usage to add it." />
              <p class="faint small uq-foot-note">The first agent of each session, over the ${plural(m.sessions.length, 'session')} listed below.</p>
            </${Card}>
          </div>
          <div class="span-12">
            <${Card} id="sessions" title="Sessions" count=${fmtInt(m.sessionCount)} generatedAt=${m.ledger.updated || undefined} staleAfter=${LEDGER_STALE_MIN} source="cairn usage report --json">
              ${m.sessions.length
                ? html`<${SessionsTable} sessions=${m.sessions} unitOrder=${m.unitOrder} total=${m.sessionCount} truncated=${m.truncated} />`
                : html`<${EmptyState} compact icon="usage" title="No sessions listed" body="The usage records have rows but no session ids in this range." />`}
            </${Card}>
          </div>
        </div>`;
    }
  }

  return html`<div class="page page-usage">
    ${head}
    <${JobProgress} kinds=${['collect']} />
    ${body}
    <${JobConfirm} request=${confirm} onClose=${() => setConfirm(null)} />
  </div>`;
}
