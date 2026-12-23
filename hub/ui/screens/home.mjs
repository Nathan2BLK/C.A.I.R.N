// Home: the trailhead. A greeting with one plain line about the day, the last 14 days as a trail of cairns,
// one strip of readouts led by "Credits by tool", then personal cards (Needs you, the waylog, the brain...).
// Reads /api/overview through lib/model.mjs, plus /api/usage?days=14 (trail, meters), /api/maintenance (waylog
// when no routine is recorded) and /api/install (first run: what Cairn found) through lib/model-home.mjs.
// On a first run it shows the onboarding steps (the same list as Setup) as a cairn that grows.
import { Ticker } from '../components/ticker.mjs';
import { html, useState, useEffect } from '../vendor/preact-htm.mjs';
import { cairn } from '../lib/stones.mjs';
import { useResource, useStore, useNow, invalidate, useMediaQuery } from '../lib/hooks.mjs';
import { settings, updateSettings, HOME_CARDS, PRESETS, presetLayout } from '../lib/settings.mjs';
import { ui, openDrawer, runAction } from '../lib/ui.mjs';
import { navigate, href } from '../lib/router.mjs';
import { whatsNewOffer } from '../lib/model-whats-new.mjs';
import { overviewModel, proposalTitle, healthChips } from '../lib/model.mjs';
import { signalAlerts } from '../lib/model-control.mjs';
import { useControlSignals, useSessionsGlance } from '../components/control-live.mjs';
import { trailDays, trailGround, trailSummary, toolMeters, waylog, dayLine, sinceLastVisit, brainStrata } from '../lib/model-home.mjs';
import { listPhrase, USAGE_SOURCE } from '../lib/model-tools.mjs';
import { briefModel, savingsModel, savedReadout } from '../lib/model-brief.mjs';
import { roleLabel } from '../lib/model-team.mjs';
import { typeLabel, brainNoteHash } from '../lib/model-brain.mjs';
import { fmtUnit, fmtInt, fmtPct, fmtSignedPct, greeting, longDate, relTime, relDay, plural, toolUnitLabel, fmtDate, fmtDayTime, VERDICT, KIND_LABEL } from '../lib/format.mjs';
import { Card } from '../components/card.mjs';
import { PageHeader, Notice } from '../components/page.mjs';
import { TourOffer } from '../components/tour.mjs';
import { Badge, StatusBadge } from '../components/badge.mjs';
import { Button, IconButton, Segmented, CommandHint } from '../components/controls.mjs';
import { ArcGauge, Bars } from '../components/charts.mjs';
import { Trail } from '../components/trail.mjs';
import { Waylog } from '../components/board.mjs';
import { EmptyState, ErrorState, Skeleton } from '../components/states.mjs';
import { Icon, Waymark } from '../components/icons.mjs';
import { Term } from '../components/term.mjs';
import { BrainReader } from '../components/brain-reader.mjs';
import { DataRefresh } from '../components/data-refresh.mjs';
import { journey } from '../components/setup-journey.mjs';
import { ActivityCard } from '../components/activity.mjs';

const LEVEL = {
  attention: { kind: 'needs', word: 'Needs you' },
  error: { kind: 'problem', word: 'Problem' },
  warn: { kind: 'check', word: 'Check' },
  info: { kind: 'info', word: 'Note' },
};

export function doAction(a) {
  if (!a) return undefined;
  if (a.href) { location.hash = a.href.replace(/^#/, ''); return undefined; }
  if (a.route) { navigate(a.route, a.id); return undefined; }
  return a.action ? runAction(a.action, { label: a.label, invalidates: ['/api/'] }) : undefined;
}

/* ---------- "Since your last visit": kept in this browser only ---------- */
const VISIT_KEY = 'cairn.home.lastVisit';
function useLastVisit() {
  const [last, setLast] = useState(() => { try { return localStorage.getItem(VISIT_KEY); } catch { return null; } });
  useEffect(() => { try { localStorage.setItem(VISIT_KEY, new Date().toISOString()); } catch { /* private mode: no digest */ } }, []);
  return [last, () => setLast(null)];
}

/* ---------- Hero: greeting, the day in one line, the fortnight trail ---------- */
function Hero({ m, now, days, ground, summary, loadingTrail, digest, onSeen, onArrange, editing, refresh }) {
  const needs = m.alerts.filter((a) => a.level !== 'info');
  const notes = m.alerts.length - needs.length;
  const status = needs.length === 0
    ? notes ? html`<strong>Nothing urgent.</strong> ${notes === 1 ? 'One thing to start with' : `${fmtInt(notes)} things to start with`}, below.` : html`<strong>Nothing needs you.</strong> Everything is on track.`
    // One thing: name it, so the hero line and its button say the same thing ("…: Cairn is not installed…").
    : needs.length === 1 && needs[0].title
      ? html`<strong>One thing needs you:</strong> ${String(needs[0].title).replace(/[.\s]+$/, '')}.`
      : html`<strong>${needs.length === 1 ? 'One thing needs you.' : `${fmtInt(needs.length)} things need you.`}</strong> Everything else is on track.`;
  const top = m.alerts.find((a) => a.action && a.level !== 'info');
  const narrow = useMediaQuery('(max-width: 1100px)');
  const line = days.length ? dayLine({ days, toolNames: m.toolNames, brainTouchedToday: m.brainToday, now }) : '';
  const name = m.owner && m.owner !== 'there' ? `, ${m.owner}` : '';
  return html`<section class="hm-hero" aria-labelledby="hero-title">
    <div class="hm-hero-text">
      <${PageHeader} id="hero-title" className="hm-head" title=${`${greeting(now)}${name}`} sample=${false}>
        <p class="hm-status">${longDate(now)}. ${status}</p>
        ${line ? html`<p class="hm-dayline">${line}</p>` : null}
      </${PageHeader}>
      ${digest ? html`<p class="hm-digest fade-in">
        <span class="hm-digest-lead">Since your last visit, ${relTime(digest.since.toISOString(), now)}:</span>
        ${digest.items.map((it, i) => html`${i ? ', ' : ' '}<a href=${href(it.route)}><span class="num">${fmtInt(it.n)}</span> ${it.label}</a>`)}.
        <button type="button" class="hm-digest-seen" onClick=${onSeen}>Mark as seen</button>
      </p>` : null}
      <div class="hm-actions">
        ${top ? html`<${Button} variant="primary" onClick=${() => doAction(top.action)}>${top.id === 'proposals-waiting' ? `Review ${plural(m.pending, 'improvement')}` : top.action.hero || top.action.label}</${Button}>` : null}
        <a class="btn btn-ghost btn-sm" href=${href('control')}><${Icon} name="control" size=${16} /><span>Control</span></a>
        <${Button} variant="ghost" size="sm" icon=${editing ? 'check' : 'layout'} onClick=${onArrange}>${editing ? 'Done arranging' : 'Arrange home'}</${Button}>
        <${DataRefresh} lastUpdated=${refresh.lastUpdated} onRefresh=${refresh.reload} refreshing=${refresh.refreshing} />
      </div>
      <p class="hm-note">Each stone is one working session. The ground rises as your brain grows.</p>
    </div>
    <div class="hm-trail">
      <${Trail} days=${days} ground=${ground} summary=${summary} toolNames=${m.toolNames} toolSeries=${m.toolSeries || {}} loading=${loadingTrail} crop=${narrow} />
    </div>
  </section>`;
}

/* ---------- Readouts: one instrument, led by Credits by tool ---------- */
function Meter({ t }) {
  const fill = t.pct === null ? 0 : Math.max(0, Math.min(1, t.pct)) * 100;
  const proj = t.projPct === null || t.projPct === undefined ? null : Math.max(fill, Math.min(100, t.projPct * 100));
  // The fill keeps the tool's series colour; past 80% a small warning notch marks the threshold instead.
  const warn = t.pct !== null && t.pct > 0.8;
  return html`<svg class=${`meter-bar series-${t.series}`} viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
    <rect class="meter-track" width="100" height="8" />
    ${proj !== null ? html`<rect class="meter-proj" width=${proj} height="8" />` : null}
    ${t.pct !== null ? html`<rect class="meter-fill grow-x" width=${fill} height="8" />` : null}
    ${t.mark ? html`<path class="hm-meter-mark" d=${`M${(t.mark * 100).toFixed(1)} -2v12`} />` : null}
    <path class="meter-tick" d="M25 0v8M50 0v8M75 0v8" />
    ${warn ? html`<path class=${`hm-meter-warn tone-${t.tone === 'error' ? 'error' : 'warn'}`} d="M80 -3v14" />` : null}
  </svg>`;
}

function CreditsCell({ m, meters, loading }) {
  return html`<div class="hm-readout hm-credits" data-tools=${String(Math.min(meters.length, 4))}>
    <a class="hm-readout-label" href=${href('usage')}>Credits by tool</a>
    ${meters.length === 0
      ? html`<p class="hm-credits-empty">${m.toolFacts.known ? 'No AI tool found on this laptop yet.' : 'No usage counted yet.'} Cairn reads Claude Code, the Copilot app, Kiro and VS Code with Copilot. <a href=${m.toolFacts.known ? href('setup') : href('usage')}>${m.toolFacts.known ? 'Check this laptop' : 'Collect usage'}</a></p>`
      : html`<ul class="hm-meters">${meters.map((t) => html`<li class="hm-meter" key=${t.source}>
        <span class="hm-tool"><span class=${`swatch series-${t.series}`} aria-hidden="true"></span>${t.name}${t.pct !== null && t.pct > 0.8 ? html`<${Waymark} tone=${t.tone === 'error' ? 'error' : 'warn'} size=${12} className=${`hm-tool-warn tone-${t.tone === 'error' ? 'error' : 'warn'}`} label="Past 80% of the limit" />` : null}</span>
        <span class="hm-tool-figure"><b class="num">${t.figure}</b> ${t.figureUnit}</span>
        ${loading && t.kind !== 'quota' ? html`<span class="hm-meter-skel skeleton" aria-hidden="true"></span>` : html`<${Meter} t=${t} />`}
        <span class="hm-tool-foot">${t.foot}</span>
      </li>`)}</ul>`}
  </div>`;
}

function Readout({ label, to, figure, unit, verdict, foot }) {
  return html`<a class="hm-readout" href=${to}>
    <span class="hm-readout-label">${label}</span>
    <span class="figure num"><${Ticker} value=${figure} />${unit ? html`<span class="figure-unit">${unit}</span>` : null}</span>
    ${verdict ? html`<span class=${`hm-verdict tone-${verdict.tone}`}><${Waymark} tone=${verdict.tone} />${verdict.word}</span>` : null}
    <span class="hm-readout-foot">${foot}</span>
  </a>`;
}

// Claude Code counts tokens, the others credits: name the unit of the tools actually counted.
function costWord(m) {
  const ids = (m.credits || []).map((c) => c.source);
  if (ids.length && ids.every((id) => id === 'claude-code')) return 'tokens';
  if (ids.includes('claude-code')) return 'credits or tokens';
  return 'credits';
}

function Readouts({ m, meters, summary, loadingUsage, saved }) {
  const g1Tone = VERDICT[m.g1.status] ? VERDICT[m.g1.status].tone : 'neutral';
  const g2Tone = VERDICT[m.g2.status] ? VERDICT[m.g2.status].tone : 'neutral';
  const sessions = summary ? summary.total : m.sessions;
  return html`<section class="hm-readouts" aria-label="Key numbers" data-tools=${String(Math.min(meters.length, 4))}>
    <${CreditsCell} m=${m} meters=${meters} loading=${loadingUsage} />
    <${Readout} label="Sessions" to=${href('usage')} figure=${fmtInt(sessions)}
      foot=${sessions ? `in ${summary ? '14' : '7'} days, in ${m.usageTools}` : `None recorded yet. Sessions in ${m.usageTools} appear after Collect usage.`} />
    <${Readout} label="Cost goal" to=${href('quality')} figure=${m.g1.pct !== null ? `${m.g1.pct <= 0 ? '\u2212' : '+'}${fmtPct(Math.abs(m.g1.pct) / 100, 1)}` : '–'}
      verdict=${m.g1.pct !== null ? { tone: g1Tone, word: (VERDICT[m.g1.status] || VERDICT['insufficient data']).word } : null}
      foot=${m.g1.pct !== null ? `${costWord(m)} per session vs before Cairn \u00b7 goal \u2212${fmtPct(Math.abs(m.g1.target) / 100, 0)}` : 'Compare before and after on Quality to measure it.'} />
    <${Readout} label="Quality goal" to=${href('quality')} figure=${m.replay ? fmtPct(m.replay.passRate, 1) : '–'}
      verdict=${m.replay ? { tone: g2Tone, word: m.g2.reason } : null}
      foot=${m.replay ? `behaviour checks passed, ${relTime(m.replay.generatedAt || m.sources.replay)}` : 'The behaviour checks have not run yet.'} />
    <${Readout} label="Brain" to=${href('brain')} figure=${m.brain.notes ? fmtInt(m.brain.notes) : '–'}
      foot=${m.brain.notes ? html`notes, ${plural(m.brainTouched, 'note')} changed lately${saved ? html`<span class="hm-saved"><span class="num">${saved}</span>, estimated</span>` : null}` : 'No brain connected yet.'} />
  </section>`;
}

/* ---------- Today's brief: nine sources, one glyph and one line each, under the hero ---------- */
function BriefRow({ r, showCommands }) {
  return html`<li class=${`hm-brief-row is-${r.status}`} key=${r.id}>
    <a class="hm-brief-link" href=${href(r.route, r.routeId)} title=${`${r.title}: ${r.text} Open ${r.where}.`}>
      <${Waymark} kind=${r.kind} size=${14} label=${r.word} />
      <span class="hm-brief-title">${r.short}</span>
      <span class="hm-brief-text">${r.text}</span>
    </a>
    ${showCommands && r.command ? html`<code class="hm-brief-cmd">${r.command}</code>` : null}
  </li>`;
}

function TodayBrief({ res, showCommands, editing, onHide }) {
  const b = res.data ? briefModel(res.data) : null;
  if (res.status === 'error' && !res.data) {
    return html`<section class="hm-brief is-error" data-card="brief" aria-label="Today’s brief">
      <p class="hm-brief-lead"><span class="hm-brief-h">Today</span></p>
      <p class="faint small">The brief could not be read${res.error && res.error.message ? `: ${res.error.message}` : ''}. <button type="button" class="link-btn" onClick=${res.reload}>Try again</button></p>
    </section>`;
  }
  return html`<section class=${`hm-brief ${editing ? 'is-editing' : ''}`} data-card="brief" aria-labelledby="brief-h" aria-busy=${!b}>
    <div class="hm-brief-lead">
      <h2 class="hm-brief-h" id="brief-h">Today</h2>
      ${b ? html`<p class="hm-brief-headline">${b.headline}</p>
        <p class="hm-brief-counts" aria-label=${`${b.counts.attention} need you, ${b.counts.ok} on track, ${b.counts.none} without data`}>
          ${b.counts.attention ? html`<span><${Waymark} kind="needs" size=${12} /><span class="num">${b.counts.attention}</span></span>` : null}
          <span><${Waymark} kind="ok" size=${12} /><span class="num">${b.counts.ok}</span></span>
          ${b.counts.none ? html`<span><${Waymark} kind="pending" size=${12} /><span class="num">${b.counts.none}</span></span>` : null}
        </p>` : null}
      ${editing ? html`<${IconButton} size="sm" icon="eyeOff" label="Hide the brief" onClick=${onHide} />` : null}
    </div>
    ${b ? html`<ol class="hm-brief-list">${b.rows.map((r) => html`<${BriefRow} r=${r} showCommands=${showCommands} />`)}</ol>`
      : html`<div class="hm-brief-list is-loading"><${Skeleton} lines=${3} label="Loading today’s brief" /></div>`}
  </section>`;
}

/* ---------- Cards ---------- */
function NeedRow({ a, top }) {
  const lv = LEVEL[a.level] || LEVEL.info;
  return html`<li class=${`hm-need level-${a.level} ${top ? 'is-top' : ''}`} key=${a.id}>
    <${Waymark} kind=${lv.kind} />
    <div class="hm-need-text">
      <p class="hm-need-title"><span class="sr-only">${lv.word}: </span>${a.title}</p>
      ${a.message ? html`<p class="hm-need-msg">${a.message}</p>` : null}
    </div>
    ${a.action ? html`<${Button} size="sm" variant=${top ? 'primary' : 'secondary'} onClick=${() => doAction(a.action)}>${a.action.label}</${Button}>` : null}
  </li>`;
}

// The count is what needs you (the same number as the hero line); notes sit under "Also", uncounted.
function AttentionCard({ m, env }) {
  const needs = m.alerts.filter((a) => a.level !== 'info');
  const also = m.alerts.filter((a) => a.level === 'info');
  return html`<${Card} id="attention" title="Needs you" count=${needs.length || null} generatedAt=${env.generatedAt} staleAfter=${60} source="cairn doctor, cairn audit">
    ${needs.length === 0 && also.length === 0
      ? html`<${EmptyState} icon="check" stones=${4} title="Nothing needs you" body="Cairn checked setup, quality, usage and improvements. Anything new shows up here first." />`
      : html`${needs.length ? html`<ul class="hm-needs">${needs.map((a, i) => html`<${NeedRow} a=${a} top=${i === 0 && a.level === 'attention'} />`)}</ul>`
        : html`<p class="hm-needs-clear"><${Waymark} kind="ok" />Nothing needs you right now.</p>`}
        ${also.length ? html`<h3 class="hm-also">Also</h3><ul class="hm-needs is-also">${also.map((a) => html`<${NeedRow} a=${a} top=${false} />`)}</ul>` : null}`}
  </${Card}>`;
}

const everyWords = (h) => (!h ? null : h < 24 ? `Every ${h} hours` : h === 24 ? 'Every day' : `Every ${h / 24} days`);
const RUN_WORD = { done: ['ok', 'Done'], failed: ['problem', 'Failed'], interrupted: ['needs', 'Interrupted'], running: ['pending', 'Running now'] };

function routineDrawer(r) {
  const a = r.about || null;
  const last = a && a.lastRun ? RUN_WORD[a.lastStatus] || ['info', a.lastStatus || 'Ran'] : null;
  openDrawer({
    title: r.name,
    subtitle: `${a ? (a.enabled ? 'On' : 'Off') : r.word}, runs on ${r.runner === 'CI' ? 'CI' : 'this laptop'}`,
    render: () => html`<div class="stack hm-routine">
      ${a && a.detail ? html`<p class="hm-routine-what">${a.detail}</p>` : null}
      ${a ? html`<ol class="hm-routine-runs" aria-label="Last and next run">
        <li class=${`is-${a.lastRun ? 'past' : 'none'}`}><${Waymark} kind=${last ? last[0] : 'pending'} />
          <span><b>Last run</b> <span class="num">${a.lastRun ? fmtDayTime(a.lastRun) : 'not yet'}</span>${last ? html` · ${last[1]}` : null}
          ${a.error || a.summary ? html`<span class="faint small hm-routine-res">${a.error || a.summary}</span>` : null}</span></li>
        <li class="is-next"><${Waymark} kind=${a.nextRun ? 'needs' : 'pending'} />
          <span><b>Next run</b> <span class="num">${a.nextRun ? fmtDayTime(a.nextRun) : a.enabled ? 'after the hub starts' : 'off, none planned'}</span>
          ${everyWords(a.everyHours) ? html`<span class="faint small hm-routine-res">${everyWords(a.everyHours)}, while the hub or the app is open.</span>` : null}</span></li>
      </ol>` : html`<dl class="facts">
        <div><dt>When</dt><dd class="num">${r.time || '–'}</dd></div>
        <div><dt>Runs on</dt><dd>${r.runner === 'CI' ? 'CI pipeline' : 'This laptop'}</dd></div>
        ${r.streak !== null && r.streak !== undefined ? html`<div><dt>Streak</dt><dd class="num">${r.streak ? `${plural(r.streak, 'run')} in a row` : 'No recent success'}</dd></div>` : null}
        ${r.remark ? html`<div><dt>${r.ahead ? 'Note' : 'Last result'}</dt><dd>${r.remark}</dd></div>` : null}
      </dl>`}
      <div class="hm-routine-switch">
        <h3 class="hm-routine-h">Turn it on or off</h3>
        <p class="muted small">${r.state === 'paused' ? 'This one is paused until you sign in again. ' : ''}${r.job || a
          ? 'Each of these jobs has a switch and a schedule in Scheduled. Turning one off stops it after the current run.'
          : 'This routine runs outside Cairn; change it where it is scheduled.'}</p>
        ${r.job || a ? html`<a class="btn btn-secondary" href=${href('scheduled')}>Open Scheduled</a>` : null}
      </div>
      ${r.command ? html`<${CommandHint} cmd=${r.command} />` : null}
    </div>`,
  });
}

function RoutinesCard({ m, env }) {
  const fromServer = m.automations.length > 0;
  const maint = useResource('/api/maintenance', { skip: fromServer });
  const now = useNow(60000);
  const log = waylog({ automations: m.automations, maintenance: maint.data, now });
  const title = log.source === 'maintenance' ? 'Routines and maintenance' : 'Today’s routines';
  return html`<${Card} id="routines" title=${title} generatedAt=${env.generatedAt} staleAfter=${60} className="hm-routines"
    actions=${log.total ? html`<span class="hm-card-meta">${log.done} of ${log.total} done</span>` : null}
    footer=${log.source === 'maintenance' && log.off ? html`<a class="card-link" href=${href('scheduled')}>${plural(log.off, 'more job')} ${log.off === 1 ? 'is' : 'are'} off. Turn them on in Scheduled</a>` : null}>
    ${!fromServer && maint.status === 'loading' ? html`<${Skeleton} lines=${4} label="Loading routines" />`
      : log.rows.length === 0
        ? html`<div class="hm-routines-empty">
          <${EmptyState} icon="clock" stones=${0} title="No routine runs yet"
            body="Routines are the jobs Cairn runs for you on a schedule: pull your brains, reindex them, collect usage, check the setup. Each one is off until you turn it on. Once one runs, it appears here as a trail: done behind you, next ahead."
            action=${{ label: 'Choose routines in Scheduled', href: href('scheduled') }} />
        </div>`
        : html`<${Waylog} rows=${log.rows} label=${title} onSelect=${routineDrawer} />`}
  </${Card}>`;
}

function ProposalsCard({ m, env }) {
  const res = useResource('/api/proposals');
  const items = res.data ? res.data.proposals.filter((p) => p.status === 'proposed').slice(0, 3) : [];
  return html`<${Card} id="proposals" title="Improvements waiting" count=${m.pending || null} generatedAt=${res.env ? res.env.generatedAt : env.generatedAt} staleAfter=${240}
    footer=${m.pending ? html`<a class="card-link" href=${href('improvements')}>Review all</a>` : null}>
    ${!res.data && m.pending ? html`<ol class="mini-proposals" aria-busy="true">${Array.from({ length: Math.min(3, m.pending) }, () => html`<li class="mini-proposal is-skel"><${Skeleton} lines=${2} /></li>`)}</ol>`
      : items.length === 0
        ? html`<${EmptyState} compact icon="improve" title="All decided" body="When the coach drafts a change from an audit finding, it waits here for you." />`
        : html`<ol class="mini-proposals">
          ${items.map((it) => html`<li><a class="mini-proposal" href=${href('improvements', it.id)}>
            <span class="mini-proposal-kind">${KIND_LABEL[it.kind] || it.kind}</span>
            <span class="mini-proposal-title">${proposalTitle(it)}</span>
            <span class="mini-proposal-age faint">${relTime(it.created)}</span>
          </a></li>`)}
        </ol>`}
  </${Card}>`;
}

// One note reader everywhere: the Brain screen's reader, in the drawer, with "Open in Obsidian".
function noteDrawer(n) {
  openDrawer({
    title: n.title,
    subtitle: `${typeLabel(n.type)}, ${n.path}`,
    render: () => html`<${BrainReader} key=${n.path} note=${{ ...n, typeLabel: typeLabel(n.type) }} inDrawer onOpenNote=${(target) => { location.hash = brainNoteHash(target); }} />`,
  });
}

function BrainCard({ m, env }) {
  const ctx = useResource('/api/brain/context');
  const b = m.brain;
  const strata = ctx.data ? brainStrata(ctx.data.counts, typeLabel) : [];
  const noVault = ctx.error && ctx.error.code === 'no_vault';
  return html`<${Card} id="brain" title="What your brain knows" generatedAt=${m.sources.brain || env.generatedAt} staleAfter=${1440} source="cairn brain context --json"
    footer=${b.notes && !noVault ? html`<a class="card-link" href=${href('brain')}>Open the brain</a>` : null}>
    ${b.notes === 0 || noVault
      ? html`<${EmptyState} icon="brain" stones=${1} title="No brain connected yet" body="A brain is a folder of notes the team searches and keeps: an Obsidian vault, an empty folder, or a GitHub repository Cairn clones for you." action=${{ label: 'Connect a brain', href: href('setup', 'brain') }} />`
      : html`<div class="hm-brain">
        <div class="hm-strata" role="list" aria-label="Notes by type">
          <p class="hm-brain-total"><span class="figure num">${fmtInt(b.notes)}</span><span class="figure-unit">notes</span></p>
          ${strata.length ? strata.map((s) => html`<div class=${`hm-stratum s${s.series}`} role="listitem" data-w=${String(Math.round(s.share * 10) * 10)} key=${s.key}>
            <span>${s.label}</span><span class="num hm-stratum-val">${fmtInt(s.value)}</span>
          </div>`) : html`<${Skeleton} lines=${5} label="Loading notes by type" />`}
          <p class="hm-brain-health">
            <span class="faint small"><${Term} id="lint">Note checks</${Term}></span>
            ${b.lint.errors ? html`<${Badge} tone="error">${plural(b.lint.errors, 'error')}</${Badge}>` : null}
            ${b.lint.warnings ? html`<${Badge} tone="warn">${plural(b.lint.warnings, 'warning')}</${Badge}>` : null}
            ${!b.lint.errors && !b.lint.warnings ? html`<${Badge} tone="ok">All clear</${Badge}>` : null}
          </p>
        </div>
        <div class="hm-recent">
          <h3 class="hm-sub">Changed lately</h3>
          <ul class="hm-notes">
            ${b.recent.slice(0, 5).map((n) => html`<li><button type="button" class="hm-note-row" onClick=${() => noteDrawer(n)}>
              <span class=${`hm-note-type type-${n.type}`}>${typeLabel(n.type)}</span>
              <span class="hm-note-title">${n.title}</span>
              <span class="hm-note-sum">${n.summary}</span>
              <span class="hm-note-age faint">${relDay(n.updated)}</span>
            </button></li>`)}
          </ul>
        </div>
      </div>`}
  </${Card}>`;
}

function GatesCard({ m, env }) {
  const { g1, g2, replay: r } = m;
  return html`<${Card} id="gates" title="Goals: cost and quality" generatedAt=${m.sources.baseline || m.sources.replay || env.generatedAt} staleAfter=${2880} source="cairn eval baseline --json">
    <div class="gates">
      <div class="gate">
        <${ArcGauge} value=${g1.pct !== null ? -g1.pct : null} max=${100} target=${-g1.target}
          tone=${VERDICT[g1.status]?.tone || 'accent'} display=${g1.pct !== null ? `${Math.abs(g1.pct).toFixed(1)}%` : '–'} caption=${g1.pct !== null ? (g1.pct <= 0 ? 'fewer credits per session' : 'more credits per session') : 'not measured yet'}
          label=${`Cost goal ${g1.status}${g1.pct !== null ? `: credits per session changed ${g1.pct.toFixed(1)} percent` : ''}, goal 30 percent fewer`} />
        <div><h3><${Term} id="g1">Cost goal</${Term}> <${StatusBadge} status=${g1.status} /></h3><p class="muted">Sessions should use at least 30% fewer credits than before Cairn.${g1.pct === null ? ' Compare before and after on the Quality screen to measure it.' : ''}</p></div>
      </div>
      <div class="gate">
        <${ArcGauge} value=${r ? r.passRate * 100 : null} min=${80} max=${100}
          tone=${VERDICT[g2.status]?.tone || 'accent'} display=${r ? fmtPct(r.passRate, 1) : '–'} caption="behaviour checks passed"
          label=${`Quality goal ${g2.status}: pass rate ${r ? fmtPct(r.passRate, 1) : 'unknown'}. ${g2.reason}`} />
        <div><h3><${Term} id="g2">Quality goal</${Term}> <${StatusBadge} status=${g2.status} /></h3><p class="muted">The team should behave at least as well as before. ${g2.reason}.</p></div>
      </div>
    </div>
  </${Card}>`;
}

function SessionsCard({ m, env }) {
  const s = m.topSessions;
  return html`<${Card} id="sessions" title="Heaviest sessions" generatedAt=${m.sources.ledger || env.generatedAt} staleAfter=${1440} source="cairn usage report --json"
    footer=${html`<a class="card-link" href=${href('usage')}>All usage</a>`}>
    ${s.length === 0 ? html`<${EmptyState} compact icon="usage" title="No sessions yet" body="Collect usage on the Usage screen to see which sessions cost the most." action=${{ label: 'Open Usage', href: href('usage') }} />`
      : html`<ul class="hm-heavy">${s.map((x) => html`<li>
          <span class="hm-heavy-who">${x.agent ? roleLabel(x.agent) : 'Session'}</span>
          <span class="hm-heavy-meta faint">${m.toolNames[USAGE_SOURCE[x.harness] || x.harness] || x.harness}, ${relTime(x.start)}${x.dispatches ? `, ${plural(x.dispatches, 'hand-off')}` : ''}</span>
          <span class="hm-heavy-cost"><span class="num">${fmtUnit(x.unit, x.cost)}</span> ${toolUnitLabel(x.unit, null)}${x.exact ? '' : ' est.'}</span>
        </li>`)}</ul>
        <p class="faint small">Each tool in its own unit, read from its own files. Units are never added together.</p>`}
  </${Card}>`;
}

function SetupCard({ m, env }) {
  const { chips } = healthChips(m.health);
  return html`<${Card} id="setup" title="Setup health" generatedAt=${m.sources.doctor || env.generatedAt} staleAfter=${1440} source="cairn doctor --json"
    footer=${html`<a class="card-link" href=${href('setup')}>Open Setup</a>`}>
    <ul class="check-list">
      ${chips.map((c) => html`<li><${Badge} tone=${c.tone === 'attention' ? 'attention' : c.tone}>${c.value}</${Badge}><span>${c.title}</span></li>`)}
      ${m.toolFacts.present.map((id) => {
        const ready = m.toolFacts.configured.includes(id);
        return html`<li><${StatusBadge} status=${ready ? 'ok' : 'info'} label=${ready ? 'Ready' : 'Not set up'} /><span>${m.toolFacts.names[id] || id}</span></li>`;
      })}
    </ul>
  </${Card}>`;
}

const CARD_RENDER = { attention: AttentionCard, routines: RoutinesCard, proposals: ProposalsCard, brain: BrainCard, gates: GatesCard, sessions: SessionsCard, setup: SetupCard, activity: ActivityCard };

/* ---------- Layout and edit mode ---------- */
const SIZES = [{ value: 's', label: 'S', title: 'Small: a third' }, { value: 'm', label: 'M', title: 'Medium: half' }, { value: 'l', label: 'L', title: 'Large: two thirds' }];

function EditFrame({ item, index, count, onMove, onSize, onHide, onDragStart, onDrop, dragging, children }) {
  return html`<div class=${`slot size-${item.size} is-editing ${dragging === item.id ? 'is-dragging' : ''}`} draggable="true"
    onDragStart=${(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', item.id); onDragStart(item.id); }}
    onDragOver=${(e) => e.preventDefault()} onDrop=${(e) => { e.preventDefault(); onDrop(item.id); }} onDragEnd=${() => onDragStart(null)}>
    <div class="edit-bar" role="toolbar" aria-label=${`Arrange ${HOME_CARDS[item.id].title}`}>
      <span class="edit-grip" aria-hidden="true"><${Icon} name="grip" size=${16} /></span>
      <span class="edit-name">${HOME_CARDS[item.id].title}</span>
      <${IconButton} size="sm" icon="arrowLeft" label="Move earlier" disabled=${index === 0} onClick=${() => onMove(item.id, -1)} />
      <${IconButton} size="sm" icon="arrowRight" label="Move later" disabled=${index === count - 1} onClick=${() => onMove(item.id, 1)} />
      <${Segmented} size="sm" label="Card size" value=${item.size} options=${SIZES} onChange=${(v) => onSize(item.id, v)} />
      <${IconButton} size="sm" icon="eyeOff" label="Hide card" onClick=${() => onHide(item.id)} />
    </div>
    <div class="slot-inert" inert>${children}</div>
  </div>`;
}

function LayoutBar({ preset, layout, onPreset, onAdd, onReset }) {
  const shown = new Set(layout.filter((c) => !c.hidden).map((c) => c.id));
  const hidden = Object.keys(HOME_CARDS).filter((id) => !shown.has(id));
  return html`<div class="layout-bar lift-in" role="region" aria-label="Arrange Home">
    <div class="layout-bar-row">
      <span class="layout-bar-label">Start from</span>
      <${Segmented} label="Layout preset" value=${preset} options=${Object.entries(PRESETS).map(([value, p]) => ({ value, label: p.label, title: p.hint }))} onChange=${onPreset} />
      <span class="faint small">${PRESETS[preset] ? PRESETS[preset].hint : 'Your own arrangement'}</span>
      <span class="grow"></span>
      <${Button} size="sm" variant="ghost" icon="undo" onClick=${onReset}>Reset layout</${Button}>
    </div>
    <div class="layout-bar-row">
      <span class="layout-bar-label">Hidden cards</span>
      ${hidden.length ? hidden.map((id) => html`<${Button} size="sm" icon="plus" onClick=${() => onAdd(id)}>${HOME_CARDS[id].title}</${Button}>`) : html`<span class="faint small">None. Hide a card with its eye button.</span>`}
    </div>
    <p class="faint small">Drag a card by its bar, or use the arrow buttons. Changes are saved for you automatically.</p>
  </div>`;
}

/* ---------- First run: lead with what Cairn found, then the steps as a cairn that grows ---------- */
const STEP_ACTION = {
  check: (s) => ({ action: 'doctor', label: s.status === 'done' ? 'Check again' : 'Check now' }),
  install: () => ({ action: 'install', label: 'Install…' }),
  brain: () => ({ route: 'setup', id: 'brain', label: 'Connect…' }),
  open: (s) => (s.seen ? { route: 'workspace', label: 'Open it' } : { tick: 'open', label: s.status === 'done' ? 'Not yet' : 'I did this' }),
  collect: () => ({ action: 'collect', label: 'Collect…' }),
  replay: () => ({ action: 'replay', label: 'Run the checks' }),
};

// The setup cairn: one stone per step, the base first. Placed stones are solid, the next one is outlined in
// the accent, the rest are dashed ("not yet"). It is the one progress indicator of the first run.
const CAIRN_STONES = cairn('setup-cairn', 6, { cx: 65, base: 192, w: 104, h: 22, taper: 0.11 }).map((st) => st.body);
function SetupCairn({ steps }) {
  const done = steps.filter((s) => s.status !== 'todo').length;
  const next = steps.findIndex((s) => s.status === 'todo');
  return html`<svg class="hm-cairn" viewBox="0 0 130 200" role="img" aria-label=${`${done} of ${steps.length} setup steps done`}>
    <path class="hm-cairn-ground" d="M2 194h126" />
    ${steps.slice(0, CAIRN_STONES.length).map((s, i) => html`<path d=${CAIRN_STONES[i]} data-k=${String(i)}
      class=${s.status !== 'todo' ? `hm-cairn-stone is-placed settle-in ${i === done - 1 ? 'is-top' : ''}` : i === next ? 'hm-cairn-stone is-next' : 'hm-cairn-stone is-ghost'} />`)}
  </svg>`;
}

function FirstRun({ m, now, install }) {
  const { steps, next, doneCount, total } = m.journey;
  const tools = [...(m.foundTools || [])].sort((a, b) => a.name.localeCompare(b.name));
  const toolWords = listPhrase(tools.map((t) => t.name));
  const act = (a) => (a.tick ? journey.set({ [a.tick]: !journey.get()[a.tick] }) : doAction(a));
  const nextStep = steps[next];
  const name = m.owner && m.owner !== 'there' ? `, ${m.owner}` : '';
  const lead = install.status === 'loading' ? html`Looking at this laptop for your AI tools…`
    : tools.length ? html`<strong>Found ${toolWords} on this laptop.</strong> Let’s set Cairn up for ${tools.length === 1 ? 'it' : 'them'}.`
      : install.status === 'error' ? html`<strong>Let’s get your team ready.</strong> Start with a quick check of this laptop.`
        : html`<strong>No AI tool found yet.</strong> Cairn works with Claude Code, VS Code with Copilot, the Copilot app and Kiro: install one, then check again.`;
  const titleOf = (s) => (s.id === 'install' && tools.length ? `Install the team in ${toolWords}` : s.title);
  const shortOf = (s) => (s.status === 'skipped' ? 'Skipped. Connect a brain any time in Setup.'
    : s.id === 'check' && tools.length ? `Found ${toolWords}. Reads only; nothing changes.`
      : s.id === 'brain' ? 'A folder on this laptop, or a GitHub repository Cairn clones for you.'
        : s.short);
  const primary = nextStep ? STEP_ACTION[nextStep.id](nextStep) : null;
  const see = [
    { id: 'tools', kind: tools.length ? 'ok' : install.status === 'loading' ? 'pending' : 'check', title: 'AI tools', word: tools.length ? toolWords : install.status === 'loading' ? 'Looking…' : 'None found yet', to: href('setup'), where: 'Setup' },
    { id: 'brain', kind: m.brain.notes ? 'ok' : 'pending', title: 'Brain', word: m.brain.notes ? `${fmtInt(m.brain.notes)} notes` : 'Not connected', to: href('brain'), where: 'Brain' },
    { id: 'usage', kind: m.sources.ledger ? 'ok' : 'pending', title: 'Usage', word: m.sources.ledger ? `Read ${relTime(m.sources.ledger)}` : 'Nothing counted yet', to: href('usage'), where: 'Usage' },
    { id: 'quality', kind: m.replay ? 'ok' : 'pending', title: 'Behaviour checks', word: m.replay ? fmtPct(m.replay.passRate, 0) : 'Not run yet', to: href('quality'), where: 'Quality' },
    { id: 'improve', kind: m.pending ? 'needs' : 'pending', title: 'Improvements', word: m.pending ? `${fmtInt(m.pending)} waiting` : 'None yet', to: href('improvements'), where: 'Improve' },
  ];
  return html`<div class="hm-first">
    <section class="hm-first-hero" aria-labelledby="hero-title">
      <${PageHeader} id="hero-title" className="hm-head" title=${`Welcome to Cairn${name}`} sample=${false}>
        <p class="hm-status">${longDate(now)}. ${lead}</p>
        <p class="hm-dayline">${plural(total, 'short step')}, each shown as a preview before anything changes. The guided setup takes you through them one at a time.</p>
      </${PageHeader}>
      ${m.alerts.filter((a) => a.level === 'error').map((a) => html`<${Notice} key=${a.id} tone="error" className="hm-first-block"
        action=${a.action ? { label: a.action.label, onClick: () => doAction(a.action) } : null}>${a.title}</${Notice}>`)}
      ${tools.length ? html`<ul class="hm-found" aria-label="Found on this laptop">${tools.map((t, i) => html`<li class="hm-found-tool settle-in" data-k=${String(i)}>
        <${Icon} name=${/claude|cli/i.test(t.name) ? 'terminal' : 'editor'} size=${20} />
        <span><b>${t.name}</b><span class="hm-found-word"><${Waymark} kind="ok" />Found</span></span>
      </li>`)}</ul>` : null}
      ${primary ? html`<div class="hm-actions">
        <a class="btn btn-primary" href=${href('welcome')}>${doneCount > 1 ? 'Continue the guided setup' : 'Start the guided setup'}</a>
        <${Button} variant="ghost" onClick=${() => act(primary)}>${nextStep.id === 'install' && tools.length ? `Set up ${toolWords}…` : `${titleOf(nextStep)}`}</${Button}>
      </div>` : null}
    </section>
    <${TourOffer} />
    <div class="hm-first-grid">
      <${Card} id="preflight" title="Your setup cairn"
        footer=${html`<div class="hm-skip"><${Button} size="sm" variant="ghost" onClick=${() => journey.set({ homeSkip: true })}>Skip for now, show my dashboard</${Button}><span class="faint small">The steps stay on <a href=${href('setup')}>Setup</a>.</span></div>`}>
        <div class="hm-preflight">
          <div class="hm-cairn-col">
            <${SetupCairn} steps=${steps} />
            <p class="hm-cairn-caption"><span class="num">${fmtInt(doneCount)}</span> of <span class="num">${fmtInt(total)}</span> stones placed</p>
          </div>
          <ol class="hm-steps">
            ${steps.map((s, i) => {
              const a = STEP_ACTION[s.id](s);
              const shown = s.status === 'skipped' ? 'done' : s.status;
              return html`<li class=${`hm-step is-${shown} ${i === next ? 'is-next' : ''}`} key=${s.id}>
                <span class="hm-step-mark">${shown === 'done' ? html`<${Waymark} kind="ok" label="Done" />` : i === next ? html`<${Waymark} kind="needs" label="Next" />` : html`<${Waymark} kind="pending" label="To do" />`}</span>
                <div class="hm-step-text">
                  <h3>${titleOf(s)}${s.optional ? html` <span class="tag is-dashed">optional</span>` : null}</h3>
                  <p class="muted">${shortOf(s)}</p>
                </div>
                ${i === next ? null : html`<${Button} size="sm" variant="ghost" onClick=${() => act(a)}>${a.label}</${Button}>`}
              </li>`;
            })}
          </ol>
        </div>
      </${Card}>
      <${Card} id="tour" title="What Cairn sees">
        <ul class="hm-sees">
          ${see.map((x) => html`<li key=${x.id}>
            <${Waymark} kind=${x.kind} />
            <span class="hm-sees-title">${x.title}</span>
            <span class="hm-sees-word">${x.word}</span>
            <a class="hm-sees-where" href=${x.to}>${x.where}</a>
          </li>`)}
        </ul>
        <p class="faint small hm-sees-note">Each line lives on the screen named at its right. Opening Cairn costs nothing: it only reads files on this laptop.</p>
      </${Card}>
    </div>
  </div>`;
}

/* ---------- Loading: placeholders at the final heights, so nothing moves when the data arrives ---------- */
function HomeSkeleton() {
  return html`<div class="page page-home" aria-busy="true">
    <section class="hm-hero" aria-label="Loading">
      <div class="hm-hero-text"><${Skeleton} lines=${3} label="Loading Home" /></div>
      <div class="hm-trail"><${Trail} loading days=${trailDays([], new Date())} /></div>
    </section>
    <section class="hm-readouts" aria-hidden="true" data-tools="2">${[1, 2, 3, 4, 5].map(() => html`<div class="hm-readout"><${Skeleton} lines=${3} /></div>`)}</section>
    <div class="home-grid" aria-hidden="true">${['m', 'm'].map((size) => html`<div class=${`slot size-${size}`}><div class="card home-skel-card"><div class="card-pad"><${Skeleton} lines=${5} /></div></div></div>`)}</div>
  </div>`;
}

/* ---------- Screen ---------- */
export function HomeScreen() {
  const res = useResource('/api/overview');
  const usage = useResource('/api/usage?days=14');
  const s = useStore(settings);
  const ticks = useStore(journey);
  const editing = useStore(ui, (u) => u.editHome);
  const now = useNow(30000);
  const [dragging, setDragging] = useState(null);
  const [lastVisit, markSeen] = useLastVisit();
  const firstRunMaybe = res.data && !(ticks.homeSkip) && (!res.data.health || res.data.health.installed !== true || (res.data.onboarding && res.data.onboarding.complete === false));
  const install = useResource('/api/install', { skip: !firstRunMaybe });
  const proposals = useResource('/api/proposals');
  const briefShown = s.home.some((c) => c.id === 'brief' && !c.hidden);
  const brief = useResource('/api/brief', { skip: !briefShown });
  const savings = useResource('/api/usage/savings?days=30');
  // What Control knows and the overview does not: a session waiting for an answer, a session acting alone, what the panels raise.
  const { signals } = useControlSignals(useSessionsGlance());

  useEffect(() => { document.title = 'Home · Cairn'; }, []);

  if (res.status === 'loading' || res.status === 'idle') return html`<${HomeSkeleton} />`;
  if (res.status === 'error') return html`<div class="page"><${PageHeader} title="Home" /><${ErrorState} error=${res.error} onRetry=${res.reload} what="the overview" /></div>`;

  const m = overviewModel(res.data, { now, ticks, displayNameOverride: s.displayName, install: install.data || null });
  m.toolNames = { copilot: 'Copilot', kiro: 'Kiro', 'claude-code': 'Claude Code', ...Object.fromEntries(m.credits.map((c) => [c.source, c.name])) };
  m.alerts = [...signalAlerts(signals), ...m.alerts];
  if (m.firstRun && !ticks.homeSkip) return html`<div class="page page-home"><${FirstRun} m=${m} now=${now} install=${install} /></div>`;

  const sessions = usage.data ? usage.data.sessions || [] : [];
  const days = trailDays(sessions, now);
  const ground = trailGround(days, m.brain);
  const summary = usage.data ? trailSummary(days) : null;
  m.brainTouched = ground.touched;
  m.brainToday = (m.brain.recent || []).filter((n) => String(n.updated || '').slice(0, 10) === days[days.length - 1].day).length;
  const meters = toolMeters(m.credits, usage.data, now);
  m.toolSeries = Object.fromEntries(meters.map((t) => [t.source, t.series]));
  const digest = sinceLastVisit({ last: lastVisit, now, sessions, notes: m.brain.recent, proposals: proposals.data ? proposals.data.proposals : [] });

  const layout = s.home;
  const visible = layout.filter((c) => !c.hidden && HOME_CARDS[c.id] && !HOME_CARDS[c.id].band);
  const save = (home) => updateSettings({ home, preset: 'custom' });
  const move = (id, d) => {
    const vis = visible.map((c) => c.id); const i = vis.indexOf(id); const j = i + d;
    if (j < 0 || j >= vis.length) return;
    const a = layout.findIndex((c) => c.id === id); const b = layout.findIndex((c) => c.id === vis[j]);
    const next = [...layout]; [next[a], next[b]] = [next[b], next[a]]; save(next);
  };
  const size = (id, v) => save(layout.map((c) => (c.id === id ? { ...c, size: v } : c)));
  const hide = (id) => save(layout.map((c) => (c.id === id ? { ...c, hidden: true } : c)));
  const add = (id) => save(layout.some((c) => c.id === id) ? layout.map((c) => (c.id === id ? { ...c, hidden: false } : c)) : [...layout, { id, size: HOME_CARDS[id].defaultSize }]);
  const drop = (targetId) => {
    if (!dragging || dragging === targetId) return;
    const from = layout.findIndex((c) => c.id === dragging); const to = layout.findIndex((c) => c.id === targetId);
    const next = [...layout]; const [it] = next.splice(from, 1); next.splice(to, 0, it); save(next); setDragging(null);
  };
  const toggleEdit = () => ui.set({ editHome: !editing });

  return html`<div class="page page-home">
    <${Hero} m=${m} now=${now} days=${days} ground=${ground} summary=${summary} loadingTrail=${!usage.data && usage.status === 'loading'}
      digest=${digest} onSeen=${markSeen} onArrange=${toggleEdit} editing=${editing} refresh=${res} />
    <${TourOffer} />
    <${WhatsNewOffer} />
    ${briefShown ? html`<${TodayBrief} res=${brief} showCommands=${s.showCommands} editing=${editing} onHide=${() => hide('brief')} />` : null}
    <${Readouts} m=${m} meters=${meters} summary=${summary} loadingUsage=${!usage.data && usage.status === 'loading'} saved=${savings.data ? savedReadout(savingsModel(savings.data, { requestedDays: 30 })) : null} />
    ${editing ? html`<${LayoutBar} preset=${s.preset} layout=${layout} onPreset=${(p) => updateSettings({ preset: p, home: presetLayout(p) })} onAdd=${add} onReset=${() => updateSettings({ preset: 'overview', home: presetLayout('overview') })} />` : null}
    <div class=${`home-grid ${editing ? 'is-editing' : ''}`}>
      ${visible.map((item, i) => {
        const C = CARD_RENDER[item.id];
        const body = html`<${C} m=${m} env=${res.env} />`;
        return editing
          ? html`<${EditFrame} key=${item.id} item=${item} index=${i} count=${visible.length} onMove=${move} onSize=${size} onHide=${hide} onDragStart=${setDragging} onDrop=${drop} dragging=${dragging}>${body}</${EditFrame}>`
          : html`<div class=${`slot size-${item.size}`} key=${item.id}>${body}</div>`;
      })}
      ${visible.length === 0 ? html`<div class="slot size-l"><${EmptyState} icon="layout" title="Home is empty" body="All cards are hidden. Add one back from Arrange home, or reset the layout." action=${{ label: 'Arrange home', onClick: () => ui.set({ editHome: true }) }} /></div>` : null}
    </div>
    ${usage.status === 'error' && !usage.data ? html`<p class="faint small hm-foot-note">The trail and the meters need usage records: ${usage.error && usage.error.message ? usage.error.message : 'they could not be read'}. <button type="button" class="link-btn" onClick=${usage.reload}>Try again</button></p>` : null}
  </div>`;
}

// After an update: one line pointing to What's new, until its notes are read (opening the page reads them).
function WhatsNewOffer() {
  const res = useResource('/api/changelog');
  const offer = whatsNewOffer(res.data);
  if (!offer) return null;
  return html`<${Notice} tone="info" icon="spark" className="hm-whats-new" action=${{ label: offer.action, onClick: () => navigate('whats-new') }}>${offer.text}</${Notice}>`;
}

export function refreshHome() { invalidate('/api/overview'); }
