// Control: one place to see what the agents do, what they may do, which models they ask for and what it
// costs, and to go and set each of them. The tiles of other parts of Cairn come from panels/index.mjs; a panel
// with a page of its own opens at #/control/<id>.
import { html, useEffect, useRef } from '../vendor/preact-htm.mjs';
import { useResource, useStore } from '../lib/hooks.mjs';
import { href } from '../lib/router.mjs';
import { nowModel, rightsModel, modelsModel, haltTargets, glanceModel } from '../lib/model-control.mjs';
import { useFeatures } from '../lib/features.mjs';
import { settings, workspacePrefs } from '../lib/settings.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { plural } from '../lib/format.mjs';
import { PANELS } from '../panels/index.mjs';
import { PageHeader } from '../components/page.mjs';
import { ControlTile, Glance, Readout, ReadoutRow, SignalList } from '../components/control-panel.mjs';
import { AgentFace } from '../components/agent-face.mjs';
import { Badge } from '../components/badge.mjs';
import { Skeleton, EmptyState } from '../components/states.mjs';
import { Boundary } from '../components/boundary.mjs';
import { useWorkspace } from '../components/ws-live.mjs';
import { Questions } from '../components/ws-overview.mjs';
import { HoldButton } from '../components/controls.mjs';
import { useControlSignals, haltAll } from '../components/control-live.mjs';

function NowTile({ ws, onHoldStart }) {
  const n = nowModel(ws.data);
  const inTurn = haltTargets(ws.data).length;
  return html`<${ControlTile} id="now" title="Now" icon="pulse" href=${href('workspace')} open="Open the Workspace"
    lede="The sessions that run on this computer, and what each one does."
    foot=${inTurn ? html`<span class="ctl-halt-text">${plural(inTurn, 'session')} ${inTurn === 1 ? 'is' : 'are'} in a turn. Stopping keeps the session and its work; it waits for your next message.</span>
      <span class="ctl-halt-hold" onPointerDown=${onHoldStart}><${HoldButton} label=${inTurn === 1 ? 'Stop it' : `Stop all ${inTurn}`} icon="close" hint="Press and hold to stop the turn of every running session"
        onConfirm=${() => haltAll(ws.data, { onDone: ws.reload })} /></span>` : null}>
    ${ws.status === 'loading' && !ws.data ? html`<${Skeleton} lines=${3} />` : html`
      <${ReadoutRow} label="Sessions now">
        <${Readout} label="Running" value=${String(n.active)} hint=${n.limit ? `of ${n.limit} at once` : null} />
        <${Readout} label="Waiting for you" value=${String(n.needs)} tone=${n.needs ? 'attention' : null} />
        <${Readout} label="Working" value=${String(n.working)} />
      </${ReadoutRow}>
      ${n.rows.length ? html`<ul class="ctl-rows">
        ${n.rows.map((r) => html`<li key=${r.id}><a class="ctl-row" href=${href('workspace', r.id)}>
          <${AgentFace} name=${r.agent} status=${r.status === 'needs-you' ? 'working' : r.status} asking=${r.status === 'needs-you'} lead size=${26} quiet />
          <span class="ctl-row-main"><span class="ctl-row-name">${r.name}</span><span class="ctl-row-line">${r.line}</span></span>
          <span class="ctl-row-side"><${Badge} tone=${r.tone}>${r.word}</${Badge}><span class="ctl-row-meta">${r.tool}, ${r.level}</span></span>
        </a></li>`)}
      </ul>` : html`<p class="ctl-quiet">No session runs right now. Start one from the Workspace.</p>`}
      ${n.more ? html`<p class="ctl-more"><a class="card-link" href=${href('workspace')}>${n.more} more in the Workspace</a></p>` : null}`}
  </${ControlTile}>`;
}

function RightsTile({ ws }) {
  const r = rightsModel(ws.data);
  return html`<${ControlTile} id="rights" order=${1} title="Rights" icon="shield" href=${href('workspace')} open="Set them in a session"
    lede="How much each running session may do without asking you.">
    ${ws.status === 'loading' && !ws.data ? html`<${Skeleton} lines=${3} />` : html`<ul class="ctl-levels">
      ${r.levels.map((l) => html`<li key=${l.value} class=${`ctl-level ${l.count ? 'is-used' : ''}`}>
        <span class="ctl-level-count num">${l.count}</span>
        <span class="ctl-level-text"><span class="ctl-level-name">${l.label}</span><span class="ctl-level-hint">${l.hint}</span></span>
      </li>`)}
    </ul>
    ${r.trusted.map((t) => html`<p key=${t.id} class="ctl-trusted"><${Badge} tone="warn">Full trust</${Badge}> <a href=${href('workspace', t.id)}>${t.name}</a> acts alone for ${t.minutes} more min.</p>`)}`}
  </${ControlTile}>`;
}

function ModelsTile() {
  const res = useResource('/api/agents');
  const m = modelsModel(res.data);
  return html`<${ControlTile} id="models" order=${2} title="Models" icon="spark" href=${`${href('team')}?view=models`} open="Change them in Team"
    lede="Each agent asks for a level of reasoning; each tool answers with one of its models.">
    ${res.status === 'loading' && !res.data ? html`<${Skeleton} lines=${3} />` : html`
      <table class="ctl-table">
        <thead><tr><th scope="col">Level</th><th scope="col" class="is-num">Agents</th>${(m.tiers[0] ? m.tiers[0].models : []).map((t) => html`<th scope="col" key=${t.tool}>${t.label}</th>`)}</tr></thead>
        <tbody>${m.tiers.map((t) => html`<tr key=${t.id}>
          <th scope="row" title=${t.hint}>${t.label}</th><td class="is-num num">${t.agents}</td>
          ${t.models.map((x) => html`<td key=${x.tool}>${x.model ? html`<code>${x.model}</code>` : html`<span class="faint">Its own default</span>`}</td>`)}
        </tr>`)}</tbody>
      </table>
      ${m.presets.length ? html`<div class="ctl-lever" role="group" aria-label="Ready-made choices of levels">
        <span class="ctl-lever-label">Give every agent its level in one go</span>
        <div class="ctl-lever-choices">${m.presets.map((p) => html`<button type="button" key=${p.id} class=${`btn btn-sm btn-secondary ${m.preset === p.id ? 'is-on' : ''}`} aria-pressed=${String(m.preset === p.id)} title=${p.hint}
          onClick=${() => confirmAction({ action: 'team-model', params: { preset: p.id }, title: `Use ${p.label} for every agent`, verb: 'Apply', tone: 'primary', invalidates: ['/api/agents', '/api/install'] })}>${p.label}</button>`)}</div>
        <span class="ctl-lever-hint">You see what changes before anything does.</span>
      </div>` : null}
      <p class="ctl-note">${m.set ? `Model list in use: ${m.set}. ` : ''}${m.own ? `${m.own} ${m.own === 1 ? 'agent has' : 'agents have'} a model of their own.` : ''}</p>`}
  </${ControlTile}>`;
}

function SpendTile({ meters, loading }) {
  return html`<${ControlTile} id="spend" order=${3} title="Spend" icon="usage" href=${href('usage')} open="Open Usage"
    lede="What each tool used of its plan, in its own unit.">
    ${loading && !meters.length ? html`<${Skeleton} lines=${3} />` : meters.length ? html`<ul class="ctl-meters">
      ${meters.map((t) => html`<li key=${t.source} class="ctl-meter">
        <span class="ctl-meter-head"><span class=${`swatch series-${t.series}`} aria-hidden="true"></span><span class="ctl-meter-name">${t.name}</span>
          <span class="ctl-meter-figure"><span class="num">${t.figure}</span> <span class="faint">${t.figureUnit}</span></span></span>
        ${t.pct !== null ? html`<svg class=${`meter-bar series-${t.series} ${t.tone ? `tone-${t.tone}` : ''}`} viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
          <rect class="meter-track" width="100" height="8" />
          ${t.projPct !== null ? html`<rect class="meter-proj" width=${Math.min(100, t.projPct * 100).toFixed(1)} height="8" />` : null}
          <rect class="meter-fill grow-x" width=${Math.min(100, t.pct * 100).toFixed(1)} height="8" />
        </svg>` : null}
        <span class="ctl-meter-foot">${t.foot}</span>
      </li>`)}
    </ul>` : html`<p class="ctl-quiet">No usage recorded yet. Collect it from Usage.</p>`}
  </${ControlTile}>`;
}

function PanelTile({ panel, order }) {
  const Tile = panel.Tile;
  return html`<${ControlTile} id=${panel.id} order=${order} title=${panel.title} icon=${panel.icon} lede=${panel.lede}
    href=${panel.Page ? `${href('control')}/${panel.id}` : null} open="Open"><${Tile} /></${ControlTile}>`;
}

// One panel's own page: Control gives the title, the sentence and the line of parts, to go back to Control or
// across to another panel's page with what each one raised still in sight; the panel draws the rest.
function PanelPage({ panel, route, parts }) {
  const Page = panel.Page;
  useEffect(() => { document.title = `${panel.title} · Control · Cairn Hub`; }, [panel.id]);
  return html`<div class=${`page ctl-page ctl-page-${panel.id}`}>
    <${PageHeader} title=${panel.title} lede=${panel.lede} />
    <${Glance} parts=${[{ id: 'control', title: 'Control', icon: 'control' }, ...parts.filter((p) => p.page)]} current=${panel.id}
      hrefOf=${(p) => (p.id === 'control' ? href('control') : `${href('control')}/${p.id}`)} />
    <${Boundary} what=${panel.title.toLowerCase()} resetKey=${route.raw}><${Page} route=${route} /></${Boundary}>
  </div>`;
}

export function ControlScreen({ route }) {
  const shown = useFeatures();
  const ws = useWorkspace();
  const prefs = useStore(settings, workspacePrefs);
  const { signals, meters, loading, usageLoading } = useControlSignals(ws);
  const panels = PANELS.filter((panel) => shown(panel.feature));
  const id = route && route.params && route.params.id;
  const page = id ? panels.find((panel) => panel.id === id && panel.Page) : null;
  useEffect(() => { if (!page) document.title = 'Control · Cairn Hub'; }, [page]);
  const parts = glanceModel(signals, panels);
  if (page) return html`<${PanelPage} panel=${page} route=${route} parts=${parts} />`;
  if (id) {
    return html`<div class="page ctl-page"><${PageHeader} title="Control" sample=${false} />
      <${EmptyState} icon="route" title="This panel is not here" body="It may wait for a later version of Cairn, or its switch is off in Settings." action=${{ label: 'Back to Control', href: href('control') }} /></div>`;
  }
  const sessions = (ws.data && ws.data.sessions) || [];
  // While the stop button is held, the block above keeps its height: an answered question that folds away then
  // would move the button from under the pointer and cancel the hold.
  const needs = useRef(null);
  const steady = () => {
    const box = needs.current;
    if (!box) return;
    box.style.minHeight = `${box.offsetHeight}px`;
    const free = () => { box.style.minHeight = ''; removeEventListener('pointerup', free); removeEventListener('pointercancel', free); };
    addEventListener('pointerup', free);
    addEventListener('pointercancel', free);
  };
  // A part of the line above: its tile comes under the bar, and its title takes the focus so the keyboard goes on from there.
  const jump = (part) => {
    const tile = document.querySelector(`.ctl-tile[data-tile="${CSS.escape(part)}"]`);
    if (!tile) return;
    tile.scrollIntoView({ block: 'start' });
    const title = tile.querySelector('.card-title');
    if (title) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
  };
  return html`<div class="page ctl-page">
    <${PageHeader} title="Control" lede="What your agents do, what they may do, which models they use and what it costs. See it, answer it and set it from one place." />
    <${Glance} parts=${parts} onJump=${jump} />
    <section ref=${needs} class="ctl-needs" aria-labelledby="ctl-needs-title">
      <h2 id="ctl-needs-title" class="ctl-needs-title">${signals.length ? 'Needs you' : 'All clear'}${signals.length ? html`<span class="card-count num">${signals.length}</span>` : null}</h2>
      ${loading && !signals.length ? html`<${Skeleton} lines=${1} />` : html`<${SignalList} signals=${signals} />`}
      <${Boundary} what="the questions of your sessions" compact resetKey=${sessions.length}>
        <${Questions} sessions=${sessions} projects=${(ws.data && ws.data.projects) || []} faces=${prefs.faces} onChanged=${ws.reload} />
      </${Boundary}>
    </section>
    <div class="ctl-grid">
      <${NowTile} ws=${ws} onHoldStart=${steady} />
      <${RightsTile} ws=${ws} />
      <${ModelsTile} />
      <${SpendTile} meters=${meters} loading=${usageLoading} />
      ${panels.map((panel, i) => html`<${PanelTile} key=${panel.id} panel=${panel} order=${4 + i} />`)}
    </div>
  </div>`;
}
