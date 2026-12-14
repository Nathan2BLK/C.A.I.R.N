// Home: the cockpit. Greeting and the week as a route, key numbers, then personal cards (Focus, Overview, Ops presets).
// Reads /api/overview (plus /api/proposals and /api/brain/context for card details) through lib/model.mjs.
// On a first run it shows the onboarding steps (the same list as Setup, in short form).
import { html, useState, useEffect } from '../vendor/preact-htm.mjs';
import { useResource, useStore, useNow, invalidate, useConfiguredTools } from '../lib/hooks.mjs';
import { settings, updateSettings, HOME_CARDS, PRESETS, presetLayout } from '../lib/settings.mjs';
import { ui, openDrawer, runAction } from '../lib/ui.mjs';
import { navigate, href } from '../lib/router.mjs';
import { overviewModel, proposalTitle, healthChips } from '../lib/model.mjs';
import { roleLabel } from '../lib/model-team.mjs';
import { typeLabel, brainNoteHash } from '../lib/model-brain.mjs';
import { fmtUnit, fmtInt, fmtPct, fmtSignedPct, fmtTime, greeting, longDate, relTime, relDay, plural, toolUnitLabel, VERDICT, KIND_LABEL } from '../lib/format.mjs';
import { Card } from '../components/card.mjs';
import { PageHeader, StatStrip } from '../components/page.mjs';
import { Badge, StatusBadge, Precision } from '../components/badge.mjs';
import { Button, IconButton, Segmented, CommandHint } from '../components/controls.mjs';
import { WeekRoute, ArcGauge, Bars } from '../components/charts.mjs';
import { DeparturesBoard, BOARD_STATUS } from '../components/board.mjs';
import { EmptyState, ErrorState, Skeleton } from '../components/states.mjs';
import { Icon } from '../components/icons.mjs';
import { Term } from '../components/term.mjs';
import { creditsKpi } from '../components/tool-credits.mjs';
import { BrainReader } from '../components/brain-reader.mjs';
import { DataRefresh } from '../components/data-refresh.mjs';
import { journey } from '../components/setup-journey.mjs';

const LEVEL = {
  attention: { icon: 'pulse', word: 'Needs you' },
  error: { icon: 'cross', word: 'Problem' },
  warn: { icon: 'alert', word: 'Check' },
  info: { icon: 'info', word: 'Note' },
};

export function doAction(a) {
  if (!a) return;
  if (a.route) { navigate(a.route, a.id); return; }
  if (a.action) runAction(a.action, { label: a.label, invalidates: ['/api/'] });
}

/* ---------- Hero: greeting and the week route ---------- */
function Hero({ m, now, onCustomize, editing, configured }) {
  const needs = m.alerts.filter((a) => a.level !== 'info').length;
  const status = needs === 0
    ? html`<strong>Everything is on time.</strong> Nothing needs you right now.`
    : html`<strong>${needs === 1 ? 'One thing needs you.' : `${fmtInt(needs)} things need you.`}</strong> The rest is on time.`;
  const w = m.week;
  return html`<section class="hero" aria-labelledby="hero-title">
    <${PageHeader} id="hero-title" className="hero-text" title=${`${greeting(now)}, ${m.owner}`}
      actions=${html`<${Button} variant=${editing ? 'primary' : 'secondary'} size="sm" icon=${editing ? 'check' : 'layout'} onClick=${onCustomize}>${editing ? 'Done' : 'Customize'}</${Button}>`}>
      <p class="hero-status">${longDate(now)}. ${status}</p>
    </${PageHeader}>
    <div class="hero-route">
      <div class="route-legend">
        <span class="route-legend-title">This week</span>
        <span class="num route-legend-total">${fmtUnit(w.unit, w.weekTotal)}</span><span class="route-legend-unit">${w.unit === 'nano_aiu' ? html`<${Term} id="aiu">AIU</${Term}>` : toolUnitLabel(w.unit, configured)} so far</span>
        <${Precision} exact=${w.exact} />
        ${w.others.map((o) => html`<span class="route-legend-sub">+ <span class="num">${fmtUnit(o.unit, o.total)}</span> ${toolUnitLabel(o.unit, configured)} (7 days) <${Precision} exact=${o.exact} compact /></span>`)}
      </div>
      <${WeekRoute} days=${w.days} now=${now} exact=${w.exact} unitLabel=${w.unitLabel} format=${(v) => fmtUnit(w.unit, v)} />
    </div>
  </section>`;
}

function kpis(m, configured) {
  const w = m.week;
  const g2Tone = VERDICT[m.g2.status] ? VERDICT[m.g2.status].tone : 'neutral';
  return [
    // One tool or several, lead tool first (Claude Code when it is on this laptop): components/tool-credits.mjs.
    creditsKpi(m, { fallback: { id: 'credits', label: 'Credits, last 7 days', value: fmtUnit(w.unit, w.windowTotal), unit: toolUnitLabel(w.unit, configured, w.exact), precision: w.exact, href: href('usage'),
      hint: w.others.length ? w.others.map((o) => `+ ${fmtUnit(o.unit, o.total)} ${toolUnitLabel(o.unit, configured)} (${o.exact ? 'exact' : 'est.'})`).join(' · ') : 'Each tool counts its own credits' } }),
    { id: 'sessions', label: 'Sessions, last 7 days', value: fmtInt(m.sessions), href: href('usage'),
      hint: m.credits.length > 1 ? m.credits.filter((c) => c.sessions > 0).map((c) => `${fmtInt(c.sessions)} ${c.name}`).join(' · ') || `In ${m.usageTools}` : `In ${m.usageTools}` },
    { id: 'g1', label: 'Cost goal', value: m.g1.pct !== null ? fmtSignedPct(m.g1.pct, 1) : '–', unit: m.g1.pct !== null ? 'per session' : null, href: href('quality'),
      status: html`<${StatusBadge} status=${m.g1.status} />`, hint: `Goal ${fmtSignedPct(m.g1.target)} vs before` },
    // The reason, not only the verdict: "97.5% · 2 checks got worse".
    { id: 'g2', label: 'Quality goal', value: m.replay ? fmtPct(m.replay.passRate, 1) : '–', unit: m.replay ? 'checks passed' : null, href: href('quality'),
      status: html`<${Badge} tone=${g2Tone}>${m.g2.reason}</${Badge}>`, hint: null },
    { id: 'proposals', label: 'Improvements waiting', value: fmtInt(m.pending), href: href('improvements'),
      hint: m.pending ? 'Drafted from your audit' : 'All decided' },
  ];
}

/* ---------- Cards ---------- */
function AttentionCard({ m, env }) {
  const alerts = m.alerts;
  return html`<${Card} id="attention" title="Needs you" count=${alerts.length || null} generatedAt=${env.generatedAt} staleAfter=${60} source="cairn doctor · cairn audit">
    ${alerts.length === 0
      ? html`<${EmptyState} compact icon="check" title="Nothing needs you" body="Cairn checked setup, quality, usage and proposals. You will see anything new here first." />`
      : html`<ul class="attention-list">
        ${alerts.map((a) => {
          const lv = LEVEL[a.level] || LEVEL.info;
          return html`<li class=${`attention-item level-${a.level}`}>
            <span class="attention-glyph" aria-hidden="true"><${Icon} name=${lv.icon} size=${14} /></span>
            <div class="attention-text">
              <p class="attention-title"><span class="sr-only">${lv.word}: </span>${a.title}</p>
              ${a.message ? html`<p class="attention-msg">${a.message}</p>` : null}
            </div>
            ${a.action ? html`<${Button} size="sm" variant=${a.level === 'attention' ? 'primary' : 'secondary'} onClick=${() => doAction(a.action)} iconRight=${a.action.route ? 'arrowRight' : undefined}>${a.action.label}</${Button}>` : null}
          </li>`;
        })}
      </ul>`}
  </${Card}>`;
}

function routineDrawer(r) {
  const st = BOARD_STATUS[r.status] || { word: r.status };
  openDrawer({
    title: r.name,
    subtitle: `${st.word} · runs on ${r.runner}`,
    render: () => html`<div class="stack">
      <dl class="facts">
        <div><dt>Scheduled</dt><dd class="num">${/T/.test(r.time) ? fmtTime(r.time) : r.time}</dd></div>
        <div><dt>Runner</dt><dd>${r.runner === 'CI' ? 'CI pipeline' : 'This laptop'}</dd></div>
        <div><dt>Streak</dt><dd class="num">${r.streak ? `${plural(r.streak, 'run')} in a row` : 'No recent success'}</dd></div>
        ${r.remark ? html`<div><dt>Remark</dt><dd>${r.remark}</dd></div>` : null}
      </dl>
      <p class="muted">Routines run on their own; Cairn only shows their last result. ${r.status === 'paused' ? 'This one is paused until you sign in again.' : ''}</p>
      ${r.command ? html`<${CommandHint} cmd=${r.command} />` : null}
    </div>`,
  });
}

function RoutinesCard({ m, env }) {
  const rows = m.automations;
  const departed = rows.filter((r) => r.status === 'done' || r.status === 'ok').length;
  return html`<${Card} id="routines" title="Routines" generatedAt=${env.generatedAt} staleAfter=${60} flush className="card-board">
    ${rows.length === 0
      ? html`<div class="card-pad"><${EmptyState} compact icon="clock" title="No routines recorded yet" body="Routines are the checks Cairn runs on a schedule: the morning check, usage collection, behaviour checks. Once Cairn records them, they appear here as a departures board." /></div>`
      : html`<${DeparturesBoard} rows=${rows} summary=${`${departed} of ${rows.length} departed today`} onSelect=${routineDrawer} />`}
  </${Card}>`;
}

function ProposalsCard({ m, env }) {
  const res = useResource('/api/proposals');
  const items = res.data ? res.data.proposals.filter((p) => p.status === 'proposed').slice(0, 3) : [];
  return html`<${Card} id="proposals" title="Improvements waiting" count=${m.pending || null} generatedAt=${res.env ? res.env.generatedAt : env.generatedAt} staleAfter=${240}
    footer=${m.pending ? html`<a class="card-link" href=${href('improvements')}>Review all<${Icon} name="arrowRight" size=${14} /></a>` : null}>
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
    subtitle: `${typeLabel(n.type)} · ${n.path}`,
    render: () => html`<${BrainReader} key=${n.path} note=${{ ...n, typeLabel: typeLabel(n.type) }} inDrawer onOpenNote=${(target) => { location.hash = brainNoteHash(target); }} />`,
  });
}

function BrainCard({ m, env }) {
  const ctx = useResource('/api/brain/context');
  const b = m.brain;
  const counts = ctx.data && ctx.data.counts ? Object.entries(ctx.data.counts).sort((a, c) => c[1] - a[1]).slice(0, 5) : [];
  const noVault = ctx.error && ctx.error.code === 'no_vault';
  return html`<${Card} id="brain" title="From your brain" generatedAt=${m.sources.brain || env.generatedAt} staleAfter=${1440} source="cairn brain context --json"
    footer=${html`<a class="card-link" href=${href('brain')}>Open the brain<${Icon} name="arrowRight" size=${14} /></a>`}>
    ${b.notes === 0 || noVault
      ? html`<${EmptyState} compact icon="brain" title="No brain connected yet" body="Connect your Obsidian vault, or an empty folder, in Setup: paste its path, see what changes, done." action=${{ label: 'Connect a brain', href: href('setup', 'brain') }} />`
      : html`<div class="brain-card">
        <ul class="note-cards">
          ${b.recent.slice(0, 4).map((n) => html`<li><button type="button" class="note-card" onClick=${() => noteDrawer(n)}>
            <span class=${`note-type type-${n.type}`}>${typeLabel(n.type)}</span>
            <span class="note-title">${n.title}</span>
            <span class="note-sum">${n.summary}</span>
            <span class="note-meta faint">Updated ${relDay(n.updated)}</span>
          </button></li>`)}
        </ul>
        <aside class="brain-side" aria-label="Brain at a glance">
          <p class="brain-total"><span class="num">${fmtInt(b.notes)}</span> notes</p>
          <div class="brain-bars">${counts.length ? html`<${Bars} label="Notes by type" items=${counts.map(([k, v]) => ({ label: typeLabel(k), value: v, display: fmtInt(v), tone: 'muted' }))} />` : html`<${Skeleton} lines=${5} label="Loading notes by type" />`}</div>
          <p class="brain-health">
            <span class="faint small"><${Term} id="lint">Note checks</${Term}></span>
            ${b.lint.errors ? html`<${Badge} tone="error">${plural(b.lint.errors, 'error')}</${Badge}>` : null}
            ${b.lint.warnings ? html`<${Badge} tone="warn">${plural(b.lint.warnings, 'warning')}</${Badge}>` : null}
            ${!b.lint.errors && !b.lint.warnings ? html`<${Badge} tone="ok">All clear</${Badge}>` : null}
          </p>
        </aside>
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

function SessionsCard({ m, env, configured }) {
  const s = m.topSessions;
  return html`<${Card} id="sessions" title="Heaviest sessions" generatedAt=${m.sources.ledger || env.generatedAt} staleAfter=${1440} source="cairn usage report --json"
    footer=${html`<a class="card-link" href=${href('usage')}>All usage<${Icon} name="arrowRight" size=${14} /></a>`}>
    ${s.length === 0 ? html`<${EmptyState} compact icon="usage" title="No sessions yet" body="Collect usage on the Usage screen to see which sessions cost the most." action=${{ label: 'Open Usage', href: href('usage') }} />`
      : html`<${Bars} label="Credits per session" items=${s.map((x) => ({ label: `${x.agent ? roleLabel(x.agent) : 'Session'} · ${x.harness} · ${relTime(x.start)}`, value: x.unit === 'nano_aiu' ? x.cost : 0, display: `${fmtUnit(x.unit, x.cost)} ${toolUnitLabel(x.unit, configured)}${x.exact ? '' : ' est.'}`, title: x.dispatches === null || x.dispatches === undefined ? 'Hand-offs unknown' : plural(x.dispatches, 'hand-off') }))} />
        <p class="faint small">Each tool in its own unit (Copilot in <${Term} id="aiu">AIU</${Term}>, Kiro in Kiro credits), read exactly. Units are never added together.</p>`}
  </${Card}>`;
}

function SetupCard({ m, env }) {
  const { chips } = healthChips(m.health);
  return html`<${Card} id="setup" title="Setup health" generatedAt=${m.sources.doctor || env.generatedAt} staleAfter=${1440} source="cairn doctor --json"
    footer=${html`<a class="card-link" href=${href('setup')}>Open Setup<${Icon} name="arrowRight" size=${14} /></a>`}>
    <ul class="check-list">
      ${chips.map((c) => html`<li><${Badge} tone=${c.tone === 'attention' ? 'attention' : c.tone}>${c.value}</${Badge}><span>${c.title}</span></li>`)}
      ${m.harnesses.map((t) => html`<li><${StatusBadge} status=${t.counts && t.counts.agents ? 'ok' : 'info'} label=${t.counts && t.counts.agents ? 'Ready' : 'Not set up'} /><span>${{ copilot: 'Copilot', kiro: 'Kiro', vscode: 'VS Code' }[t.harness] || t.harness}</span></li>`)}
    </ul>
  </${Card}>`;
}

const CARD_RENDER = { attention: AttentionCard, routines: RoutinesCard, proposals: ProposalsCard, brain: BrainCard, gates: GatesCard, sessions: SessionsCard, setup: SetupCard };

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
  return html`<div class="layout-bar" role="region" aria-label="Customize Home">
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

/* ---------- First run: the onboarding steps in short form (Setup shows the same steps in full) ---------- */
const STEP_ACTION = {
  check: (s) => ({ action: 'doctor', label: s.status === 'done' ? 'Check again' : 'Check now' }),
  install: () => ({ action: 'install', label: 'Preview install…' }),
  brain: () => ({ route: 'setup', id: 'brain', label: 'Connect…' }),
  open: (s) => ({ tick: 'open', label: s.status === 'done' ? 'Not yet' : 'I did this' }),
  collect: () => ({ action: 'collect', label: 'Collect…' }),
  replay: () => ({ action: 'replay', label: 'Run the checks' }),
};

function FirstRun({ m, now }) {
  const { steps, next, doneCount, total } = m.journey;
  const act = (a) => (a.tick ? journey.set({ [a.tick]: !journey.get()[a.tick] }) : doAction(a));
  return html`<div class="first-run">
    <section class="hero hero-first" aria-labelledby="hero-title">
      <${PageHeader} id="hero-title" className="hero-text" title=${`Welcome to Cairn, ${m.owner}`}
        actions=${html`<${Button} size="sm" variant="ghost" onClick=${() => journey.set({ homeSkip: true })}>Skip for now</${Button}>`}>
        <p class="hero-status">${longDate(now)}. <strong>Let’s get your team ready.</strong> ${plural(total, 'short step')}; every change shows a preview first. The same steps, with more detail, are on <a href=${href('setup')}>Setup</a>.</p>
      </${PageHeader}>
      <${ArcGauge} value=${doneCount} max=${total} display=${`${doneCount} of ${total}`} caption="steps done" tone="accent" size=${150} label=${`${doneCount} of ${total} setup steps done`} />
    </section>
    <div class="first-grid">
      <${Card} id="preflight" title="Get started" count=${`${doneCount} of ${total}`}>
        <ol class="preflight">
          ${steps.map((s, i) => {
            const a = STEP_ACTION[s.id](s);
            const shown = s.status === 'skipped' ? 'done' : s.status;
            return html`<li class=${`preflight-step is-${shown} ${i === next ? 'is-next' : ''}`}>
              <span class="preflight-node" aria-hidden="true">${shown === 'done' ? html`<${Icon} name="check" size=${14} />` : html`<span class="num">${i + 1}</span>`}</span>
              <div class="preflight-text">
                <h3>${s.title}${s.optional ? html` <span class="faint small">optional</span>` : null} <span class="sr-only">(${s.status === 'done' ? 'done' : s.status === 'skipped' ? 'skipped' : i === next ? 'next step' : 'to do'})</span></h3>
                <p class="muted">${s.status === 'skipped' ? 'Skipped. Connect a brain any time in Setup.' : s.short}</p>
              </div>
              <${Button} size="sm" variant=${i === next ? 'primary' : 'secondary'} onClick=${() => act(a)}>${a.label}</${Button}>
            </li>`;
          })}
        </ol>
      </${Card}>
      <${Card} id="tour" title="Where things live">
        <ul class="tour">
          <li><${Icon} name="improve" /><div><h3>Improvements</h3><p class="muted">Small changes the coach suggests from evidence. You accept or reject; you can always revert.</p></div></li>
          <li><${Icon} name="brain" /><div><h3>Brain</h3><p class="muted">Your notes: decisions, gotchas, procedures. Search them here, edit them in Obsidian.</p></div></li>
          <li><${Icon} name="team" /><div><h3>Team</h3><p class="muted">The agents and skills installed in your tools, and how often each is used.</p></div></li>
          <li><${Icon} name="quality" /><div><h3>Usage and Quality</h3><p class="muted">What your AI work costs, and whether the team behaves well. Opening Cairn costs nothing.</p></div></li>
        </ul>
      </${Card}>
    </div>
  </div>`;
}

/* ---------- Loading: placeholders at the final heights, so nothing moves when the data arrives ---------- */
function HomeSkeleton() {
  return html`<div class="page page-home" aria-busy="true">
    <section class="hero" aria-label="Loading">
      <div class="hero-text home-skel-text"><${Skeleton} lines=${3} label="Loading Home" /></div>
      <div class="hero-route"><div class="route-legend"><${Skeleton} lines=${1} /></div><div class="route-skel skeleton" aria-hidden="true"></div></div>
    </section>
    <section class="kpi-strip" aria-hidden="true">${[1, 2, 3, 4, 5].map(() => html`<div class="kpi"><${Skeleton} lines=${3} /></div>`)}</section>
    <div class="home-grid" aria-hidden="true">${['m', 'm', 'l', 's'].map((size) => html`<div class=${`slot size-${size}`}><div class="card home-skel-card"><div class="card-pad"><${Skeleton} lines=${5} /></div></div></div>`)}</div>
  </div>`;
}

/* ---------- Screen ---------- */
export function HomeScreen() {
  const res = useResource('/api/overview');
  const s = useStore(settings);
  const ticks = useStore(journey);
  const editing = useStore(ui, (u) => u.editHome);
  const now = useNow(30000);
  const [dragging, setDragging] = useState(null);
  const configured = useConfiguredTools();

  useEffect(() => { document.title = 'Home · Cairn'; }, []);

  if (res.status === 'loading' || res.status === 'idle') return html`<${HomeSkeleton} />`;
  if (res.status === 'error') return html`<div class="page"><${PageHeader} title="Home" /><${ErrorState} error=${res.error} onRetry=${res.reload} what="the overview" /></div>`;

  const m = overviewModel(res.data, { now, ticks, displayNameOverride: s.displayName });
  if (m.firstRun && !ticks.homeSkip) return html`<div class="page page-home"><${FirstRun} m=${m} now=${now} /></div>`;

  const layout = s.home;
  const visible = layout.filter((c) => !c.hidden && HOME_CARDS[c.id]);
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
    <${Hero} m=${m} now=${now} editing=${editing} onCustomize=${toggleEdit} configured=${configured} />
    <${StatStrip} items=${kpis(m, configured)} />
    <${DataRefresh} lastUpdated=${res.lastUpdated} onRefresh=${res.reload} refreshing=${res.refreshing} />
    ${editing ? html`<${LayoutBar} preset=${s.preset} layout=${layout} onPreset=${(p) => updateSettings({ preset: p, home: presetLayout(p) })} onAdd=${add} onReset=${() => updateSettings({ preset: 'overview', home: presetLayout('overview') })} />` : null}
    <div class=${`home-grid ${editing ? 'is-editing' : ''}`}>
      ${visible.map((item, i) => {
        const C = CARD_RENDER[item.id];
        const body = html`<${C} m=${m} env=${res.env} configured=${configured} />`;
        return editing
          ? html`<${EditFrame} key=${item.id} item=${item} index=${i} count=${visible.length} onMove=${move} onSize=${size} onHide=${hide} onDragStart=${setDragging} onDrop=${drop} dragging=${dragging}>${body}</${EditFrame}>`
          : html`<div class=${`slot size-${item.size}`} key=${item.id}>${body}</div>`;
      })}
      ${visible.length === 0 ? html`<div class="slot size-l"><${EmptyState} icon="layout" title="Home is empty" body="All cards are hidden. Add one back from Customize, or reset the layout." action=${{ label: 'Customize', onClick: () => ui.set({ editHome: true }) }} /></div>` : null}
    </div>
  </div>`;
}

export function refreshHome() { invalidate('/api/overview'); }
