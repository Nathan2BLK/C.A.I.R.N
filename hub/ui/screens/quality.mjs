// Quality: the cost and quality goals, the behaviour checks, before and after Cairn, and the audit.
// Reads GET /api/quality, /api/audit and /api/proposals through lib/model-quality.mjs. Replay and audit run as
// jobs at once (they only read sessions and write result files); the baseline needs a split date and a preview.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useResource, useConfiguredTools } from '../lib/hooks.mjs';
import { navigate, href } from '../lib/router.mjs';
import { goalsModel, scenariosModel, baselineModel, auditModel, defaultSplit, unreadTools, STALE } from '../lib/model-quality.mjs';
import { freshness, fmtPct, plural, relTime, plainNote } from '../lib/format.mjs';
import { Card } from '../components/card.mjs';
import { Notice, PageHeader } from '../components/page.mjs';
import { Button } from '../components/controls.mjs';
import { EmptyState, ErrorState, Skeleton, StaleNotice } from '../components/states.mjs';
import { Icon } from '../components/icons.mjs';
import { Term } from '../components/term.mjs';
import { Goals, BeforeAfter, SplitForm } from '../components/quality-goals.mjs';
import { ScenarioList } from '../components/quality-scenarios.mjs';
import { AuditGroups, auditCounts } from '../components/quality-audit.mjs';
import { Compare } from '../components/quality-compare.mjs';
import { compareModel } from '../lib/model-compare.mjs';
import { QualityTrail } from '../components/quality-trail.mjs';
import { SubNav, replaceQuery } from '../components/subnav.mjs';
import { useToolFacts } from '../lib/hooks.mjs';
import { usageToolsPhrase, toolNames } from '../lib/model-tools.mjs';
import { JobProgress, JobConfirm, startJob, useJob } from '../components/quality-job.mjs';

const ServerNotes = ({ notes }) => (notes.length ? html`<details class="server-notes"><summary>${plural(notes.length, 'note')} from Cairn</summary><ul>${notes.map((n) => html`<li>${plainNote(n)}</li>`)}</ul></details>` : null);
const realNotes = (env) => ((env && env.notes) || []).filter((n) => !/^sample data/i.test(n));

function ChecksSummary({ model }) {
  const c = model.counts;
  const often = model.items.filter((s) => s.status === 'fail' && s.tone === 'error').length;
  const seen = c.pass + c.fail;
  return html`<div class="checks-summary">
    <p class="checks-line">
      ${seen ? html`<span class="num checks-big">${c.pass} of ${seen}</span>
      <span class="muted">rules always followed</span>` : html`<span class="muted">None of the rules has come up in your sessions yet.</span>`}
    </p>
    <p class="checks-counts small">
      ${c.fail - often ? html`<span class="tone-warn"><${Icon} name="alert" size=${12} /> ${c.fail - often} mostly followed</span>` : null}
      ${often ? html`<span class="tone-error"><${Icon} name="cross" size=${12} /> ${often} often missed</span>` : null}
      ${c.invalid ? html`<span class="tone-warn"><${Icon} name="alert" size=${12} /> ${c.invalid} invalid</span>` : null}
      <span class="faint">${c.noEvidence} not seen yet, ${c.manual} checked by hand</span>
      <span class="faint">${model.passRate === null ? '' : html`<span class="num">${fmtPct(model.passRate, 1)}</span> of <span class="num">${model.units ?? 0}</span> cases overall`}</span>
    </p>
  </div>`;
}

// A tool on this laptop that the latest checks or comparison did not read: say so, and how to add it.
function UnreadTools({ items, onChecks, onCompare }) {
  if (!items.length) return null;
  const checks = items.filter((i) => i.in.includes('checks')).map((i) => i.tool);
  const comparison = items.filter((i) => i.in.includes('comparison')).map((i) => i.tool);
  const parts = [checks.length ? `the behaviour checks did not read ${toolNames(checks)}` : null, comparison.length ? `the before and after comparison did not read ${toolNames(comparison)}` : null].filter(Boolean);
  const action = checks.length ? { label: 'Run the checks again', onClick: onChecks } : { label: 'Compare again…', onClick: onCompare };
  return html`<${Notice} tone="info" className="quality-unread" action=${action}>
    Not counted yet: ${parts.join(', and ')}. These results were made before Cairn could read ${toolNames(items.map((i) => i.tool))} or before it was set up, so its sessions are missing and its goals say “Not enough data”.
  </${Notice}>`;
}

export function QualityScreen({ route }) {
  const facts = useToolFacts();
  const toolsWord = usageToolsPhrase(facts);
  const q = useResource('/api/quality');
  const audit = useResource('/api/audit');
  const proposals = useResource('/api/proposals');
  const configured = useConfiguredTools();
  const replayJob = useJob('replay');
  const baselineJob = useJob('baseline');
  const [splitOpen, setSplitOpen] = useState(false);
  const [confirm, setConfirm] = useState(null);
  // The check filter lives in the address (#/quality?show=look).
  const show = ['all', 'look', 'pass', 'none'].includes(route && route.query && route.query.show) ? route.query.show : 'all';
  const view = ['checks', 'compare', 'audit'].includes(route && route.query && route.query.view) ? route.query.view : 'checks';
  const setShow = (v) => replaceQuery('quality', { show: v, view: view === 'checks' ? undefined : view });
  useEffect(() => { document.title = 'Quality · Cairn'; }, []);
  useEffect(() => {
    if (!splitOpen) return;
    const el = document.getElementById('split-date');
    if (el) { el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); el.focus({ preventScroll: true }); }
  }, [splitOpen]);

  const runChecks = () => startJob('replay');
  // Open a behaviour check from the goals (a button, not a #link: the hash is the router).
  const jump = (id) => {
    const li = document.getElementById(`scenario-${id}`);
    if (!li) return;
    const btn = li.querySelector('.scenario-row');
    if (btn.getAttribute('aria-expanded') !== 'true') btn.click();
    li.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    btn.focus({ preventScroll: true });
  };
  const compare = () => { setSplitOpen(true); replaceQuery('quality', { view: 'compare' }); };
  const submitSplit = (split) => setConfirm({ key: Date.now(), kind: 'baseline', params: { split }, title: 'Compare before and after Cairn', verb: 'Compare' });

  // One primary action (run the checks). The audit runs on Improvements, where its proposals are decided.
  const head = html`<${PageHeader} title="Quality"
    lede=${html`Is Cairn worth it? The <${Term} id="g1">cost goal</${Term}> asks whether sessions got cheaper, the <${Term} id="g2">quality goal</${Term}> whether the team still follows its rules. Everything is read on this laptop and costs no credits.`}
    actions=${html`
      <${Button} variant="primary" icon="play" busy=${!!replayJob} onClick=${runChecks}>Run the checks</${Button}>
      <${Button} icon="route" busy=${!!baselineJob} onClick=${compare}>Compare before and after…</${Button}>`} />`;

  if (q.status === 'error') {
    return html`<div class="page page-quality">${head}<${ErrorState} error=${q.error} onRetry=${q.reload} what="quality results" /></div>`;
  }
  if (!q.data) {
    return html`<div class="page page-quality" aria-busy="true">${head}
      <div class="quality-grid" key="loading"><div class="span-12 uq-skel"><${Skeleton} block /></div><div class="span-12 uq-skel"><${Skeleton} lines=${8} /></div></div>
    </div>`;
  }

  const plist = (proposals.data && proposals.data.proposals) || [];
  const goals = goalsModel(q.data);
  const checks = scenariosModel(q.data, audit.data || null, plist);
  const base = baselineModel(q.data);
  const cmp = compareModel(q.data);
  const am = auditModel(audit.data || null, plist);
  const ac = am ? auditCounts(am) : null;
  const replayFresh = checks ? freshness(checks.generatedAt, STALE.replay) : null;
  const baseFresh = base ? freshness(base.generatedAt, STALE.baseline) : null;
  const notes = realNotes(q.env);
  const unread = unreadTools(q.data, facts.present);

  return html`<div class="page page-quality">
    ${head}
    <${SubNav} label="Quality sections" base="quality" current=${view}
      tabs=${[{ id: 'checks', label: 'Goals and checks', count: checks ? checks.counts.total : null }, { id: 'compare', label: 'Before and after' }, { id: 'audit', label: 'Audit findings', count: ac ? ac.warn || null : null }]} />
    <${JobProgress} kinds=${['replay', 'baseline', 'audit']} />
    <div class="quality-grid" key="ready">
      ${unread.length ? html`<div class="span-12"><${UnreadTools} items=${unread} onChecks=${runChecks} onCompare=${compare} /></div>` : null}
      ${view === 'checks' ? html`<div class="span-12">
        <${Card} id="goals" title="Goals" generatedAt=${base ? base.generatedAt : undefined} staleAfter=${STALE.baseline} source="cairn eval baseline --split <date> --json"
          footer=${goals.hasBaseline ? html`<span class="faint small">Cost is alert-only: missing the cost goal never blocks anything.</span>` : null}>
          <${Goals} goals=${goals} onCompare=${base ? () => replaceQuery('quality', { view: 'compare' }) : compare} onUsage=${() => navigate('usage')} onJump=${jump} configured=${configured} />
        </${Card}>
      </div>

      <div class="span-12">
        <${Card} id="checks" title="Behaviour checks" count=${checks ? checks.counts.total : null} generatedAt=${checks ? checks.generatedAt : undefined} staleAfter=${STALE.replay} source="cairn eval replay --json">
          ${checks ? html`
            ${replayFresh && replayFresh.stale ? html`<${StaleNotice} text=${`These results are from ${relTime(checks.generatedAt)}. Run the checks again to include your recent sessions.`} />` : null}
            <div class="qt-wrap"><h3 class="qt-head">Share of cases passed, run by run</h3><${QualityTrail} history=${checks.history} /></div>
            <${ChecksSummary} model=${checks} />
            <${ScenarioList} model=${checks} filter=${show} onFilter=${setShow} />
            <p class="faint small uq-foot-note">Each check replays your recorded sessions from ${toolsWord} against one rule of good teamwork. No model is called. “Not seen yet” means no session asked for that kind of work; it is not a failure.</p>
            <${ServerNotes} notes=${notes.filter((n) => /replay/i.test(n))} />`
            : html`<${EmptyState} icon="quality" title="No behaviour checks yet"
              body=${`The checks replay your recorded sessions from ${toolsWord} against 12 rules of good teamwork, such as “commits only when you ask” or “stop means stop”. They run on this laptop, call no model and cost no credits. Use “Run the checks” at the top.`} />`}
        </${Card}>
      </div>` : null}

      ${view === 'compare' ? html`<div class="span-12">
        <${Card} id="before-after" title="Before and after Cairn" generatedAt=${base ? base.generatedAt : undefined} staleAfter=${STALE.baseline} source="cairn eval baseline --split <date> --json">
          ${splitOpen ? html`<${SplitForm} initial=${defaultSplit(q.data)} starts=${q.data.starts} onSubmit=${submitSplit} busy=${!!baselineJob} onCancel=${() => setSplitOpen(false)} />` : null}
          ${base ? html`
            ${baseFresh && baseFresh.stale ? html`<${StaleNotice} text=${`This comparison is from ${relTime(base.generatedAt)}. Compare again to include recent weeks.`} />` : null}
            ${cmp ? html`<${Compare} model=${cmp} onPick=${() => setSplitOpen(true)} />` : html`
              <${Notice} tone="info" action=${{ label: 'Compare again…', onClick: compare }}>This comparison was made by an older Cairn: it averages all sessions together, whatever their length. Compare again to read each tool on sessions of the same size.</${Notice}>
              <${BeforeAfter} model=${base} configured=${configured} />`}` : null}
          ${!base && !splitOpen ? html`<${EmptyState} compact icon="route" title="No comparison yet"
            body="Pick the day you started using Cairn with “Compare before and after…” at the top. Cairn compares the 30 days before with the days since, from your usage records and recorded sessions, and fills in both goals." />` : null}
          <${ServerNotes} notes=${notes.filter((n) => /baseline/i.test(n))} />
        </${Card}>
      </div>` : null}

      ${view === 'audit' ? html`<div class="span-12">
        <${Card} id="audit" title="Audit findings" count=${ac ? ac.warn || null : null} generatedAt=${am ? am.generated : undefined} staleAfter=${STALE.audit} source="cairn audit --json"
          status=${audit.status === 'error' && !audit.data ? 'error' : audit.status === 'loading' && !audit.data ? 'loading' : 'ready'} error=${audit.error} onRetry=${audit.reload}
          footer=${html`<a class="card-link" href=${href('improvements')}>${am ? 'Run the audit again on Improvements' : 'Run an audit on Improvements'}<${Icon} name="arrowRight" size=${14} /></a>`}>
          ${am ? html`
            ${freshness(am.generated, STALE.audit).stale ? html`<${StaleNotice} text=${`This audit is from ${relTime(am.generated)}. Run it again on Improvements.`} />` : null}
            <p class="faint small audit-window">Last ${am.days || 30} days · ${plural(ac.warn, 'warning')}, ${plural(ac.info, 'note')} · <a href="#/quality">rules the team missed are under Goals and checks</a></p>
            <${AuditGroups} model=${am} />
            <${ServerNotes} notes=${realNotes(audit.env).filter((n) => !/^audit check .* not run:/i.test(n))} />`
            : html`<${EmptyState} compact icon="search" title="No audit yet"
              body="The audit looks for heavy, unused or duplicated parts of your install and for sessions missing from the usage records. It reads counts and names only, costs no credits, and the coach turns its findings into improvements you review." />`}
        </${Card}>
      </div>` : null}
    </div>
    <${JobConfirm} request=${confirm} onClose=${(applied) => { setConfirm(null); if (applied) setSplitOpen(false); }} />
  </div>`;
}
