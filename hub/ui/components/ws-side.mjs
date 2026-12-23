// The side of a Workspace session, as tabs: the agents and the stones each one laid, the plan, the files
// changed, usage in the tool's own unit, and the session's details (folder, command, how to open it in the tool).
import { html } from '../vendor/preact-htm.mjs';
import { sessionFlow } from '../lib/workspace-events.mjs';
import { agentLine, agentTokens, agentTree, KIND_WORD, relPath, stonesFor, teamState, toolName, usageModel } from '../lib/model-workspace.mjs';
import { fmtDateTime, fmtDurationMs } from '../lib/format.mjs';
import { CopyButton } from './controls.mjs';
import { PlanList } from './ws-conversation.mjs';
import { Creations } from './ws-creations.mjs';
import { Icon } from './icons.mjs';
import { AgentFace } from './agent-face.mjs';
import { friendlyAgentName } from '../lib/agent-face.mjs';

function Agents({ state, tool, faces = 'faces' }) {
  const team = teamState(state, tool);
  const tree = agentTree(state.agents);
  const flow = sessionFlow(state);
  const liveTotal = state.live ? (state.live.inputTokens || 0) + (state.live.cacheWriteTokens || 0) + (state.live.outputTokens || 0) : 0;
  return html`<p class=${`ws-team ${team.used ? 'is-used' : ''}`}><${Icon} name="team" size=${14} /><span><strong>${team.label}.</strong> ${team.text}</span></p><ol class="ws-lanes">
    ${tree.map((agent) => {
      const { stones, more } = stonesFor(state, agent.id);
      const run = flow.runs.find((r) => r.id === agent.id);
      const span = run?.start && run?.end ? fmtDurationMs(new Date(run.end) - new Date(run.start)) : null;
      const spent = agentTokens(agent, liveTotal);
      return html`<li key=${agent.id} class=${`ws-lane depth-${Math.min(agent.depth, 3)} is-${agent.status}`}>
        <div class="ws-lane-head">
          <span class="ws-lane-who"><${AgentFace} name=${agent.name} status=${agent.status} lead=${agent.id === 'main'} look=${faces} size=${26}
            asking=${state.status === 'needs-you' && agent.status === 'working'} />
            <span class="ws-lane-name" title=${agent.name}>${faces === 'none' ? agent.name : friendlyAgentName(agent.name)}</span></span>
          <span class="ws-lane-state">${agent.status === 'working' ? 'working' : agent.status === 'failed' ? 'failed' : agent.status === 'done' ? `done${span ? `, ${span}` : ''}` : agent.status === 'stopped' ? 'stopped' : 'waiting'}</span>
        </div>
        ${agent.description && agent.depth ? html`<p class="ws-lane-brief">${agent.description}</p>` : null}
        <div class="ws-stones" role="img" aria-label=${agentLine(agent)}>
          ${stones.map((s) => html`<span key=${s.id} class=${`ws-pebble is-${s.status}`} data-kind=${s.kind} title=${`${KIND_WORD[s.kind] || 'Tool'}: ${s.title}`}></span>`)}
          ${more ? html`<span class="ws-more">+${more}</span>` : null}
        </div>
        <p class="ws-lane-line">${agentLine(agent)}</p>
        ${spent ? html`<div class="ws-lane-spend" title="Tokens this agent used so far: input, cache writes and output">
          <svg class="meter-bar" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect class="meter-track" width="100" height="4" /><rect class="meter-fill" width=${Math.max(1, Math.round(spent.share * 100))} height="4" /></svg>
          <span class="small">${spent.label}</span>
        </div>` : null}
      </li>`;
    })}
  </ol>`;
}

function Usage({ state }) {
  const usage = usageModel(state.tool, state.usage, state.live);
  return html`<div class="ws-side-pad">
    ${usage.lines.length ? html`<dl class="ws-usage">${usage.lines.map((l) => html`<div key=${l.id} title=${l.hint || null}><dt>${l.label}</dt><dd>${l.value}${l.exact ? '' : html` <span class="precision precision-est">estimated</span>`}</dd></div>`)}</dl>` : null}
    ${usage.context ? html`<div class="ws-context">
      <svg class="meter-bar" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="meter-track" width="100" height="8" /><rect class="meter-fill grow-x" width=${Math.max(1, Math.round(usage.context.ratio * 100))} height="8" /><path class="meter-tick" d="M25 0v8M50 0v8M75 0v8" /></svg>
      <p class="small">${Math.round(usage.context.ratio * 100)} % of the context window used</p>
    </div>` : null}
    ${usage.note ? html`<p class="small ws-muted">${usage.note}</p>` : null}
    ${state.lastTurnMs ? html`<p class="small ws-muted">Last turn took ${fmtDurationMs(state.lastTurnMs)}.</p>` : null}
  </div>`;
}

function continueHint(state, tool) {
  const sid = state.toolSessionId;
  if (state.tool === 'claude-code' && sid) return html`Open this session in a terminal in its folder: <code>claude --resume ${sid}</code>`;
  if (state.tool === 'kiro' && sid) return html`Kiro keeps it too: <code>kiro-cli chat --resume</code> in the same folder, or /sessions.`;
  return `${tool?.name || toolName(state.tool)} keeps its own history of this session.`;
}

function Details({ state, tool }) {
  return html`<dl class="ws-details">
    <div><dt>Tool</dt><dd>${tool?.name || toolName(state.tool)}${state.version ? html` <span class="ws-muted">${state.version}</span>` : null}</dd></div>
    <div><dt>${state.scratch ? 'Folder' : 'Project folder'}</dt><dd>
      ${state.scratch ? html`<span>None: this chat has an empty folder of its own, kept by Cairn.</span>` : null}
      <span class="code ws-break">${state.cwd}</span>
      ${state.cwd ? html`<${CopyButton} text=${state.cwd} label="Copy the path" variant="ghost" />` : null}
    </dd></div>
    <div><dt>Agent</dt><dd>${state.agentName && state.agentActive !== false ? state.agentName : 'The tool’s own'}</dd></div>
    ${state.startedAt ? html`<div><dt>Started</dt><dd>${fmtDateTime(state.startedAt)}</dd></div>` : null}
    ${state.command ? html`<div><dt>Command Cairn ran</dt><dd><pre class="ws-output">${state.command}</pre></dd></div>` : null}
    <div><dt>In the tool itself</dt><dd class="ws-break">${continueHint(state, tool)}</dd></div>
  </dl>`;
}

export const SIDE_TAB_LABELS = { agents: 'Agents', plan: 'Plan', files: 'Creations', usage: 'Usage', details: 'Details' };

/** <SidePanel state tool tab onTab />: one tab at a time; counts on the tabs say where there is something. */
export function SidePanel({ state, tool, tab, onTab, shown = null, faces = 'faces' }) {
  const counts = { agents: state.agents.length, plan: state.plan.length || null, files: state.files.length || null };
  const all = ['agents', 'plan', 'files', 'usage', 'details'];
  const tabs = shown && shown.length ? all.filter((t) => shown.includes(t)) : all;
  if (!tabs.includes(tab)) tab = tabs[0];
  return html`<aside class="ws-side" aria-label=${`Session ${SIDE_TAB_LABELS[tab].toLowerCase()}`}>
    <div class="ws-side-tabs" role="tablist" aria-label="About this session">
      ${tabs.map((t) => html`<button key=${t} type="button" role="tab" id=${`ws-tab-${t}`} aria-selected=${String(t === tab)} aria-controls="ws-side-body" class=${t === tab ? 'is-on' : ''} onClick=${() => onTab(t)}>
        ${SIDE_TAB_LABELS[t]}${counts[t] ? html`<span class="ws-count">${counts[t]}</span>` : null}</button>`)}
    </div>
    <div class="ws-side-body" id="ws-side-body" role="tabpanel" aria-labelledby=${`ws-tab-${tab}`}>
      ${tab === 'agents' ? html`<${Agents} state=${state} tool=${tool} faces=${faces} />` : null}
      ${tab === 'plan' ? (state.plan.length ? html`<${PlanList} plan=${state.plan} />` : html`<p class="small ws-muted ws-side-pad">No plan yet. It appears when the agent writes one.</p>`) : null}
      ${tab === 'files' ? html`<div class="ws-side-pad"><${Creations} key=${state.id} session=${state.id} refresh=${`${state.files.length}:${state.status}`} compact hint=${false} />
          ${state.files.length ? html`<h3 class="ws-side-head">Files changed</h3>` : null}</div>
          ${state.files.length ? html`<ul class="ws-files">${state.files.slice(0, 80).map((p) => html`<li key=${p} class="code" title=${p}>${relPath(state.cwd, p)}</li>`)}</ul>` : null}` : null}
      ${tab === 'usage' ? html`<${Usage} state=${state} />` : null}
      ${tab === 'details' ? html`<${Details} state=${state} tool=${tool} />` : null}
    </div>
  </aside>`;
}
