// Control: one place to see what the agents do, what they may do, which models they ask for and what it
// costs, and to go and set each of them. The tiles of other parts of Cairn come from panels/index.mjs; a panel
// with a page of its own opens at #/control/<id>.
import { html, useEffect } from '../vendor/preact-htm.mjs';
import { useResource } from '../lib/hooks.mjs';
import { href } from '../lib/router.mjs';
import { overviewModel } from '../lib/model.mjs';
import { toolMeters } from '../lib/model-home.mjs';
import { nowModel, rightsModel, modelsModel, ownSignals } from '../lib/model-control.mjs';
import { useFeatures } from '../lib/features.mjs';
import { PANELS, cleanSignal } from '../panels/index.mjs';
import { PageHeader } from '../components/page.mjs';
import { ControlTile, Readout, ReadoutRow, SignalList } from '../components/control-panel.mjs';
import { AgentFace } from '../components/agent-face.mjs';
import { Badge } from '../components/badge.mjs';
import { Icon } from '../components/icons.mjs';
import { Skeleton, EmptyState } from '../components/states.mjs';
import { Boundary } from '../components/boundary.mjs';
import { useWorkspace } from '../components/ws-live.mjs';

// Every panel's signal hook runs at each draw, in the same order (the list never changes while the page is open).
function usePanelSignals() {
  return PANELS.map((panel) => (panel.useSignal ? cleanSignal(panel.useSignal(), panel.id) : null));
}

/** What needs the person, from Cairn's own facts and from every shown panel. Also read by Home. */
export function useControlSignals() {
  const ws = useWorkspace();
  const overview = useResource('/api/overview');
  const usage = useResource('/api/usage?days=14');
  const shown = useFeatures();
  const fromPanels = usePanelSignals();
  const m = overview.data ? overviewModel(overview.data) : null;
  const meters = m ? toolMeters(m.credits, usage.data) : [];
  const own = ownSignals({ workspace: ws.data, pending: m ? m.pending : 0, meters });
  const panels = fromPanels.filter((signal, i) => signal && shown(PANELS[i].feature));
  return { signals: [...own, ...panels], ws, overview, usage, meters, loading: ws.status === 'loading' || overview.status === 'loading' };
}

function NowTile({ ws }) {
  const n = nowModel(ws.data);
  return html`<${ControlTile} id="now" title="Now" icon="pulse" href=${href('workspace')} open="Open the Workspace"
    lede="The sessions that run on this computer, and what each one does.">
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
  return html`<${ControlTile} id="rights" title="Rights" icon="shield" href=${href('workspace')} open="Set them in a session"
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
  return html`<${ControlTile} id="models" title="Models" icon="spark" href=${`${href('team')}?view=models`} open="Change them in Team"
    lede="Each agent asks for a level of reasoning; each tool answers with one of its models.">
    ${res.status === 'loading' && !res.data ? html`<${Skeleton} lines=${3} />` : html`
      <table class="ctl-table">
        <thead><tr><th scope="col">Level</th><th scope="col" class="is-num">Agents</th>${(m.tiers[0] ? m.tiers[0].models : []).map((t) => html`<th scope="col" key=${t.tool}>${t.label}</th>`)}</tr></thead>
        <tbody>${m.tiers.map((t) => html`<tr key=${t.id}>
          <th scope="row" title=${t.hint}>${t.label}</th><td class="is-num num">${t.agents}</td>
          ${t.models.map((x) => html`<td key=${x.tool}>${x.model ? html`<code>${x.model}</code>` : html`<span class="faint">Its own default</span>`}</td>`)}
        </tr>`)}</tbody>
      </table>
      <p class="ctl-note">${m.set ? `Model list in use: ${m.set}. ` : ''}${m.own ? `${m.own} ${m.own === 1 ? 'agent has' : 'agents have'} a model of their own.` : ''}</p>`}
  </${ControlTile}>`;
}

function SpendTile({ meters, loading }) {
  return html`<${ControlTile} id="spend" title="Spend" icon="usage" href=${href('usage')} open="Open Usage"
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

function PanelTile({ panel }) {
  const Tile = panel.Tile;
  return html`<${ControlTile} id=${panel.id} title=${panel.title} icon=${panel.icon} lede=${panel.lede}
    href=${panel.Page ? `${href('control')}/${panel.id}` : null} open=${`Open ${panel.title}`}><${Tile} /></${ControlTile}>`;
}

// One panel's own page: Control gives the title, the sentence and the way back; the panel draws the rest.
function PanelPage({ panel, route }) {
  const Page = panel.Page;
  useEffect(() => { document.title = `${panel.title} · Control · Cairn Hub`; }, [panel.id]);
  return html`<div class=${`page ctl-page ctl-page-${panel.id}`}>
    <${PageHeader} title=${panel.title} lede=${panel.lede}>
      <p class="ctl-crumb"><a class="card-link" href=${href('control')}><${Icon} name="arrowLeft" size=${14} />Control</a></p>
    </${PageHeader}>
    <${Boundary} what=${panel.title.toLowerCase()} resetKey=${route.raw}><${Page} route=${route} /></${Boundary}>
  </div>`;
}

export function ControlScreen({ route }) {
  const shown = useFeatures();
  const { signals, ws, usage, meters, loading } = useControlSignals();
  const panels = PANELS.filter((panel) => shown(panel.feature));
  const id = route && route.params && route.params.id;
  const page = id ? panels.find((panel) => panel.id === id && panel.Page) : null;
  useEffect(() => { if (!page) document.title = 'Control · Cairn Hub'; }, [page]);
  if (page) return html`<${PanelPage} panel=${page} route=${route} />`;
  if (id) {
    return html`<div class="page ctl-page"><${PageHeader} title="Control" sample=${false} />
      <${EmptyState} icon="route" title="This panel is not here" body="It may wait for a later version of Cairn, or its switch is off in Settings." action=${{ label: 'Back to Control', href: href('control') }} /></div>`;
  }
  return html`<div class="page ctl-page">
    <${PageHeader} title="Control" lede="What your agents do, what they may do, which models they use and what it costs. See it here, then set it where it lives." />
    <section class="ctl-needs" aria-labelledby="ctl-needs-title">
      <h2 id="ctl-needs-title" class="ctl-needs-title">${signals.length ? 'Needs you' : 'All clear'}${signals.length ? html`<span class="card-count num">${signals.length}</span>` : null}</h2>
      ${loading && !signals.length ? html`<${Skeleton} lines=${1} />` : html`<${SignalList} signals=${signals} />`}
    </section>
    <div class="ctl-grid">
      <${NowTile} ws=${ws} />
      <${RightsTile} ws=${ws} />
      <${ModelsTile} />
      <${SpendTile} meters=${meters} loading=${usage.status === 'loading'} />
      ${panels.map((panel) => html`<${PanelTile} key=${panel.id} panel=${panel} />`)}
    </div>
  </div>`;
}
