// Team: the agents and skills Cairn installs in the AI tools found on this laptop. The coordinator first (the one you talk to),
// then the specialists it dispatches and the agents packs add, each with tier, tools, who starts it and its use;
// a drawer shows the full contract. Reads /api/agents (and /api/audit for the window) through lib/model-team.mjs.
import { html, useEffect } from '../vendor/preact-htm.mjs';
import { useResource, useToolFacts } from '../lib/hooks.mjs';
import { openDrawer, runAction } from '../lib/ui.mjs';
import { href } from '../lib/router.mjs';
import { teamModel, harnessLabel, teamTools } from '../lib/model-team.mjs';
import { toolNames } from '../lib/model-tools.mjs';
import { fmtInt, plural, plainNote } from '../lib/format.mjs';
import { Card } from '../components/card.mjs';
import { PageHeader, StatStrip } from '../components/page.mjs';
import { Term } from '../components/term.mjs';
import { Badge } from '../components/badge.mjs';
import { Button, IconButton, Segmented, CommandHint } from '../components/controls.mjs';
import { EmptyState, ErrorState, Skeleton, StaleNotice } from '../components/states.mjs';
import { Icon } from '../components/icons.mjs';
import { TierBadge, StartedBy } from '../components/team-tier.mjs';
import { TeamModelCard } from '../components/team-model.mjs';
import { AgentDetail } from '../components/team-agent.mjs';
import { SkillsDeck } from '../components/team-skills.mjs';
import { TeamGraph } from '../components/team-graph.mjs';
import { SubNav } from '../components/subnav.mjs';
import { WorkView } from '../components/team-work.mjs';
import { thing } from '../lib/things.mjs';
import { agentThing } from '../components/thing-kinds.mjs';

const VIEWS = ['team', 'work', 'models', 'skills'];

const AUDIT_STALE_MIN = 7 * 1440; // the audit is stale after 7 days (docs/hub/API.md, Freshness)
const INVALIDATES = ['/api/agents', '/api/audit', '/api/overview', '/api/proposals'];
const runAudit = () => runAction('audit', { label: 'Audit', invalidates: INVALIDATES });

function openAgent(a, days, harness, tools = []) {
  openDrawer({
    title: a.label,
    subtitle: html`<code>${a.name}</code> · ${a.pack || 'unknown'} pack`,
    render: () => html`<${AgentDetail} a=${a} days=${days} harness=${harness} tools=${tools} />`,
  });
}

function UseCell({ a, measured, kind }) {
  if (!measured || !a.usage.measured) return html`<span class="faint" title="Not measured: run an audit to count uses">–</span>`;
  const v = kind === 'sessions' ? a.usage.sessions : a.usage.dispatches;
  return html`<span class=${v ? '' : 'faint'}>${fmtInt(v)}</span>`;
}

function RosterRow({ a, m, days, harness, tools }) {
  const team = [...m.specialists, ...m.packAgents];
  const open = () => openAgent(a, days, harness, tools);
  return html`<tr class=${`tm-row ${a.unused ? 'is-unused' : ''}`} ...${thing('agent', a.name, () => agentThing(a, { days, open, team }))} onClick=${(e) => { if (!e.target.closest('button, a')) open(); }}>
    <th scope="row" class="tm-col-role">
      <button type="button" class="tm-role" onClick=${open} aria-label=${`${a.label}: open its details and contract`}>
        <span class="tm-role-name">${a.label}${a.unused ? html` <${Badge} tone="neutral" icon="info" title=${`No session used it in the last ${days} days`}>Not used in ${fmtInt(days)} days</${Badge}>` : null}</span>
        <span class="tm-role-line">${a.line}</span>
      </button>
    </th>
    <td><${TierBadge} tier=${a.tier} info=${a.tierInfo} /></td>
    <td class="tm-col-tools">${a.tools.length ? html`<span class="tm-tool-list">${a.tools.map((t) => t.label).join(' · ')}</span>` : html`<span class="faint">Default tools</span>`}</td>
    <td class="tm-col-start"><${StartedBy} you=${a.userInvocable} /></td>
    <td class="is-num num"><${UseCell} a=${a} measured=${m.measured} kind="sessions" /></td>
    <td class="is-num num"><${UseCell} a=${a} measured=${m.measured} kind="dispatches" /></td>
  </tr>`;
}

function Lead({ a, m, days, harness, tools }) {
  return html`<section class="tm-lead is-solo" aria-labelledby="tm-lead-title">
    <div class="tm-lead-main">
      <div class="tm-lead-top">
        <span class="tm-lead-mark" aria-hidden="true"><${Icon} name="team" size=${22} /></span>
        <div class="grow">
          <h2 id="tm-lead-title" class="tm-lead-title">${a.label}</h2>
          <div class="tm-lead-tags"><${TierBadge} tier=${a.tier} info=${a.tierInfo} /><${StartedBy} you=${a.userInvocable} /></div>
        </div>
      </div>
      <p class="tm-lead-line">${a.line} It is the entry point: start every request here.</p>
      ${tools.length ? html`<dl class="tm-open">
        ${tools.map((t) => html`<div key=${t.id}><dt>${t.name}</dt><dd>${t.how} <code>${t.agentId}</code>.</dd></div>`)}
      </dl>` : html`<p class="faint small">Run the checks in Setup to see which of your tools have it.</p>`}
      <div class="tm-lead-foot">
        <${Button} icon="note" onClick=${() => openAgent(a, days, harness, tools)}>Read its contract</${Button}>
        ${m.measured && a.usage.measured ? html`<span class="muted small">Used in <span class="num">${fmtInt(a.usage.sessions)}</span> ${a.usage.sessions === 1 ? 'session' : 'sessions'}, last ${fmtInt(days)} days${harness !== 'all' ? `, ${harnessLabel(harness)}` : ''}</span>` : null}
      </div>
    </div>
  </section>`;
}

function teamStats(m, days) {
  const handOffs = m.dispatchBars.reduce((s, b) => s + b.value, 0);
  const unused = m.unused.agents.length + m.unused.skills.length;
  return [
    { id: 'roles', label: 'Roles', value: fmtInt(m.agents.length), hint: `The coordinator and ${plural(m.agents.length - 1, 'specialist')}` },
    { id: 'skills', label: 'Skills', value: fmtInt(m.skills.filter((x) => x.installed).length), hint: 'Load only when a task needs them' },
    { id: 'handoffs', label: `Hand-offs, ${fmtInt(days)} days`, value: m.measured ? fmtInt(handOffs) : '–', hint: m.measured ? 'Tasks the coordinator gave out' : 'Run an audit to count' },
    { id: 'unused', label: 'Not used lately', value: m.measured ? fmtInt(unused) : '–', tone: m.measured ? (unused ? 'neutral' : 'ok') : undefined, hint: m.measured ? (unused ? 'Still installed; see below' : 'Everything was used') : 'Run an audit to count' },
  ];
}

function Roster({ m, days, harness, env, tools }) {
  const rows = [...m.specialists, ...m.packAgents];
  const packs = [...new Set(m.packAgents.map((a) => a.pack))];
  return html`<${Card} id="tm-roster" title="Specialists" count=${rows.length} flush
    generatedAt=${m.auditGenerated || undefined} staleAfter=${AUDIT_STALE_MIN} source="cairn pack list">
    ${rows.length === 0 ? html`<div class="card-pad"><${EmptyState} compact icon="team" title="Only the coordinator is installed" body="Turn on the dev pack in Setup to add the planner, developer, qa and the other specialists." action=${{ label: 'Open Setup', href: href('setup') }} /></div>` : html`
    <div class="tm-table-wrap">
      <table class="tm-table">
        <caption class="sr-only">${`Specialists the coordinator dispatches, with tier, tools, who starts them and their use in the last ${days} days`}</caption>
        <thead><tr>
          <th scope="col" class="tm-col-role">Role</th>
          <th scope="col"><${Term} id="tier">Tier</${Term}></th>
          <th scope="col" class="tm-col-tools">May use</th>
          <th scope="col" class="tm-col-start">Started by</th>
          <th scope="col" class="is-num">Sessions<span class="tm-th-unit">${fmtInt(days)} days</span></th>
          <th scope="col" class="is-num"><${Term} id="dispatch">Hand-offs</${Term}><span class="tm-th-unit">${fmtInt(days)} days</span></th>
        </tr></thead>
        <tbody>${m.specialists.map((a) => html`<${RosterRow} key=${a.name} a=${a} m=${m} days=${days} harness=${harness} tools=${tools} />`)}</tbody>
        ${packs.map((p) => html`<tbody>
          <tr class="tm-group"><th scope="rowgroup" colspan="6">Added by the <span class="kind-tag">${p}</span> pack</th></tr>
          ${m.packAgents.filter((a) => a.pack === p).map((a) => html`<${RosterRow} key=${a.name} a=${a} m=${m} days=${days} harness=${harness} tools=${tools} />`)}
        </tbody>`)}
      </table>
    </div>`}
  </${Card}>`;
}

export function TeamScreen({ route }) {
  const res = useResource('/api/agents');
  const audit = useResource('/api/audit');
  // Install state comes from the same place as the top bar and Setup (GET /api/overview health.installed).
  const overview = useResource('/api/overview');
  const notInstalled = !!(overview.data && overview.data.health && overview.data.health.installed === false);
  const facts = useToolFacts();
  const tools = teamTools(facts);
  // The tab and the tool filter live in the address (#/team?view=models&tool=kiro).
  const query = (route && route.query) || {};
  const asked = query.tool || 'all';
  // Create waits for its release unless it was turned on early (lib/features.mjs).
  const view = VIEWS.includes(query.view) && query.view !== 'create' ? query.view : 'team';
  // Create has its own screen now: an older address (#/team?view=create&kind=…) lands there with its query.
  useEffect(() => {
    if (query.view !== 'create') return;
    const { view: _view, tool: _tool, ...rest } = query;
    const q = new URLSearchParams(rest).toString();
    history.replaceState(history.state, '', `#/create${q ? `?${q}` : ''}`);
    dispatchEvent(new HashChangeEvent('hashchange'));
  }, [query.view]);
  const setHarness = (v) => { const q = new URLSearchParams(); if (view !== 'team') q.set('view', view); if (v !== 'all') q.set('tool', v); const next = `#/team${q.toString() ? `?${q}` : ''}`; if (location.hash !== next) { history.replaceState(history.state, '', next); dispatchEvent(new HashChangeEvent('hashchange')); } };
  useEffect(() => { document.title = 'Team · Cairn'; }, []);

  const days = audit.data && audit.data.days ? audit.data.days : 30;
  const present = facts.known ? facts.present : null;
  const all = res.env ? teamModel(res.env, { harness: 'all', present }) : null;
  const harness = all && all.harnesses.includes(asked) ? asked : 'all';
  const m = all && harness !== 'all' ? teamModel(res.env, { harness, present }) : all;
  const options = m && m.harnesses.length > 1 ? [{ value: 'all', label: 'All tools' }, ...m.harnesses.map((h) => ({ value: h, label: harnessLabel(h) }))] : null;
  const where = tools.length ? toolNames(tools.map((t) => t.id), Object.fromEntries(tools.map((t) => [t.id, t.name]))) : 'your AI tools';
  const open = (a) => openAgent(a, days, harness, tools);

  return html`<div class="page page-team">
    <${PageHeader} title="Team"
      lede=${notInstalled
        ? `This is the team Cairn installs in ${where}: you talk to the coordinator, and it hands each part of the work to the right specialist.`
        : `Your Cairn team lives in ${where}: you talk to the coordinator, and it hands each part of the work to the right specialist.`}
      actions=${html`
        ${options && m.measured && view === 'team' ? html`<${Segmented} size="sm" label="Count use in" value=${harness} onChange=${setHarness} options=${options} />` : null}
        ${m && m.measured && view === 'team' ? html`<${IconButton} icon="refresh" label="Count the use again (runs an audit)" onClick=${runAudit} />` : null}
        <a class="btn btn-secondary btn-md" href="#/create"><${Icon} name="plus" size=${16} /><span>Create your own</span></a>`} />

    ${res.status === 'loading' && !res.env ? html`<div class="tm-loading" aria-busy="true">
      <div class="tm-lead"><div class="tm-lead-main"><${Skeleton} lines=${4} /></div><div class="tm-lead-side"><${Skeleton} lines=${5} /></div></div>
      <div class="card"><div class="card-pad tm-skel-pad"><${Skeleton} lines=${8} /></div></div>
    </div>` : null}
    ${res.status === 'error' && !res.env ? html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="the team" />` : null}
    ${res.error && res.env ? html`<div class="tm-stale"><${StaleNotice} text="Showing the team loaded earlier: Cairn did not answer the last refresh." onRefresh=${res.reload} /></div>` : null}

    ${m && m.empty ? html`<${EmptyState} icon="team" stones=${1} title="The team is not installed yet"
      body=${`Cairn adds a coordinator and its specialists to ${where}. Setup shows every file before anything is written, and you can roll back.`}
      action=${{ label: 'Install in Setup', href: href('setup') }} />` : null}

    ${m && !m.empty ? html`<${SubNav} label="Team sections" base="team" current=${view} query=${{ tool: harness }}
      tabs=${[{ id: 'team', label: 'Agents', count: m.agents.length }, { id: 'work', label: 'Work' }, { id: 'models', label: 'Models' }, { id: 'skills', label: 'Skills', count: m.skills.filter((x) => x.installed).length }]} />` : null}

    ${m && !m.empty && view === 'team' ? html`<div class="tm-stack">
      ${m.noAudit ? html`<div class="tm-notice"><${EmptyState} compact icon="usage" title="Use is not counted yet"
        body="The audit counts how often each role and skill was used. It reads your session files on this laptop (names and counts only, never message text) and costs no credits. Until then, the map shows no numbers."
        action=${{ label: 'Run an audit', icon: 'play', onClick: runAudit }} /></div>` : null}
      <${StatStrip} label="Team at a glance" items=${teamStats(m, days)} />
      <section class=${`tm-map card ${notInstalled ? 'is-planned' : ''}`} aria-label="Team map">
        <div class="tm-map-head">
          <h2 class="tm-map-title">Who hands work to whom</h2>
          <p class="faint small">${notInstalled
            ? html`<span class="tag is-dashed">Not installed yet</span><a class="tm-install-link" href=${href('setup')}>Preview install…</a>`
            : tools.length ? html`Installed in ${tools.map((t, i) => html`${i ? ' ' : ''}<span class="tag">${t.name}</span>`)}` : null}</p>
        </div>
        <${TeamGraph} lead=${m.lead} agents=${[...m.specialists, ...m.packAgents]} measured=${m.measured} days=${days} onOpen=${open} mark=${(a) => thing('agent', a.name, () => agentThing(a, { days, open: () => open(a), team: m.agents }))} />
      </section>
      ${m.lead ? html`<${Lead} a=${m.lead} m=${m} days=${days} harness=${harness} tools=${tools} />` : null}
      <${Roster} m=${m} days=${days} harness=${harness} env=${res.env} tools=${tools} />

      ${m.notes.length || m.turnedOff.length || m.unused.agents.length || m.unused.skills.length ? html`<section class="tm-notes" aria-labelledby="tm-notes-h">
        <h2 id="tm-notes-h" class="tm-notes-head"><${Icon} name="info" size=${16} />Also worth knowing</h2>
        <ul>
          ${m.turnedOff.length ? html`<li>You turned off ${m.turnedOff.map((a, i) => html`${i ? ', ' : ''}<a href=${href('packs', a.pack)}>${a.label}</a>`)}, so the coordinator does not call on ${m.turnedOff.length === 1 ? 'it' : 'them'}. Turn ${m.turnedOff.length === 1 ? 'it' : 'them'} back on in Packs.</li>` : null}
          ${m.unused.agents.length || m.unused.skills.length ? html`<li>${plural(m.unused.agents.length + m.unused.skills.length, 'part')} of the team went unused in the last ${fmtInt(days)} days (${[...m.unused.agents, ...m.unused.skills.map((x) => `/${x}`)].join(', ')}). Unused parts still take room; the coach may suggest a change in <a href=${href('improvements')}>Improvements</a>.</li>` : null}
          ${m.notes.map((n) => html`<li>${plainNote(n)}</li>`)}
        </ul>
      </section>` : null}
    </div>` : null}

    ${m && !m.empty && view === 'work' ? html`<${WorkView} query=${query} />` : null}

    ${m && !m.empty && view === 'models' ? html`<div class="tm-stack"><${TeamModelCard} m=${m} /></div>` : null}

    ${m && !m.empty && view === 'skills' ? html`<div class="tm-stack">
      <${Card} id="tm-skills" title="Skills" count=${m.skills.filter((x) => x.installed).length} source="cairn pack list"
        footer=${html`<span class="faint small">A skill loads only when a task needs it, so an unused skill costs nothing on other turns.</span>`}>
        <p class="muted small tm-skills-lede">Skills are ready-made procedures any role can follow. Type the command in ${where} chat to use one; Cairn cannot start a chat, so the button copies it.</p>
        ${m.skills.length ? html`<${SkillsDeck} skills=${m.skills} days=${days} harness=${harness} />` : html`<${EmptyState} compact icon="pack" title="No skills installed" body="Skills come with packs. Turn a pack on in Setup to add its skills." action=${{ label: 'Open Setup', href: href('setup') }} />`}
      </${Card}>
    </div>` : null}
  </div>`;
}
