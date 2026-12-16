// Workspace: start, follow, steer and review agent sessions of the AI tools on this computer, each driven
// through the tool's own CLI (docs/workspace/DESIGN.md). Optional: nothing runs until you start a session.
// Left: sessions by what needs you. Middle: the session as a trail (your messages, the agents' words, every
// tool call as a stone, approvals in blaze). Right: the agents and the stones each one laid, usage, files.
import { html, useEffect, useMemo, useRef, useState } from '../vendor/preact-htm.mjs';
import { apiMode, workspaceRequest } from '../lib/api.mjs';
import { applyEvent, emptySession, sessionFlow } from '../lib/workspace-events.mjs';
import {
  agentLine, agentTokens, agentTree, compareModel, handoffText, workLog, workTraceDetail, folderName, groupSessions, KIND_ICON, KIND_WORD, LEVELS, levelLabel, outcomeWords, relPath, stateMeta, stonesFor, toolName, usageModel,
} from '../lib/model-workspace.mjs';
import { fmtDurationMs, fmtTime, plural, relTime } from '../lib/format.mjs';
import { useNow } from '../lib/hooks.mjs';
import { PageHeader, Notice } from '../components/page.mjs';
import { Button, Field, IconButton, Segmented } from '../components/controls.mjs';
import { Badge } from '../components/badge.mjs';
import { Dialog } from '../components/overlay.mjs';
import { EmptyState, ErrorState, Skeleton } from '../components/states.mjs';
import { Icon, Waymark } from '../components/icons.mjs';
import { Term } from '../components/term.mjs';
import { WorkLog, WorkTrace } from '../components/work-trace.mjs';
import { toast } from '../components/toast.mjs';

const LIST_REFRESH_MS = 2500;
const RECENT_KEY = 'cairn.workspace.recent/1';

function goSession(id) {
  const next = `#/workspace${id ? `/${encodeURIComponent(id)}` : ''}`;
  if (location.hash !== next) location.hash = next;
}

/** The tools and sessions; refreshed every few seconds while the screen is open (local, cheap). */
function useWorkspace() {
  const [res, setRes] = useState({ status: 'loading', data: null, error: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer = null;
    const load = async () => {
      try {
        const env = await workspaceRequest('/api/workspace');
        if (alive) setRes({ status: 'ready', data: env.data, error: null, at: env.generatedAt });
      } catch (error) {
        if (alive) setRes((r) => ({ status: r.data ? 'ready' : 'error', data: r.data, error }));
      }
      if (alive && apiMode().mode !== 'mock' && !document.hidden) timer = setTimeout(load, LIST_REFRESH_MS);
    };
    load();
    const onVisible = () => { if (!document.hidden) { clearTimeout(timer); load(); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [tick]);
  return { ...res, reload: () => setTick((n) => n + 1) };
}

/** One session, live: the folded state, then every new event through a long poll. */
function useSession(id) {
  const stateRef = useRef(null);
  const [, setVersion] = useState(0);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [summary, setSummary] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    if (!id) return undefined;
    let alive = true;
    stateRef.current = null;
    setStatus('loading');
    const run = async () => {
      try {
        const env = await workspaceRequest(`/api/workspace/sessions/${encodeURIComponent(id)}`);
        if (!alive) return;
        stateRef.current = env.data.state;
        setSummary(env.data.summary);
        setStatus('ready');
        setVersion((v) => v + 1);
        if (apiMode().mode === 'mock') return;
        let live = env.data.summary.live;
        while (alive && live) {
          const page = await workspaceRequest(`/api/workspace/sessions/${encodeURIComponent(id)}/events?after=${stateRef.current.lastSeq}&wait=20000`);
          if (!alive) return;
          if (page.data.reset) { setReloadKey((k) => k + 1); return; }
          for (const event of page.data.events) applyEvent(stateRef.current, event);
          if (page.data.events.length) setVersion((v) => v + 1);
          live = page.data.live || page.data.events.length > 0;
        }
        if (alive) {
          const after = await workspaceRequest(`/api/workspace/sessions/${encodeURIComponent(id)}`);
          if (alive) { stateRef.current = after.data.state; setSummary(after.data.summary); setVersion((v) => v + 1); }
        }
      } catch (err) {
        if (alive) { setError(err); setStatus(stateRef.current ? 'ready' : 'error'); }
      }
    };
    run();
    return () => { alive = false; };
  }, [id, reloadKey]);
  return { state: stateRef.current, summary, status, error, reload: () => setReloadKey((k) => k + 1) };
}

export function WorkspaceScreen({ route }) {
  const ws = useWorkspace();
  const [dialog, setDialog] = useState(null);
  const selected = route?.params?.id || null;
  useEffect(() => { document.title = 'Workspace · Cairn Hub'; }, []);
  const tools = ws.data?.tools ?? [];
  const found = tools.filter((t) => t.found);
  const sessions = ws.data?.sessions ?? [];
  const current = selected || null;
  const openNew = (seed = {}) => setDialog({ ...seed, key: Date.now() });

  return html`<div class="page ws-page">
    <${PageHeader} title="Workspace"
      lede="Run your AI tools' agents from here: start a session in a folder, follow every step, answer what they ask. Optional: each tool works on its own as before."
      sample="Sample data: three made-up sessions. Nothing starts on this laptop."
      actions=${html`<${Button} variant="secondary" icon="plus" onClick=${() => openNew()} disabled=${ws.status === 'ready' && !found.length}>New session</${Button}>`} />
    ${ws.status === 'error' ? html`<${ErrorState} error=${ws.error} onRetry=${ws.reload} what="the workspace" />` : null}
    ${ws.status === 'loading' ? html`<div class="ws-grid"><div class="ws-list"><${Skeleton} lines=${5} /></div><div class="ws-main"><${Skeleton} lines=${8} block /></div></div>` : null}
    ${ws.status === 'ready' && !found.length ? html`<${NoTools} tools=${tools} />` : null}
    ${ws.status === 'ready' && found.length ? html`<div class=${`ws-grid ${current ? 'has-session' : ''}`}>
      <${SessionList} sessions=${sessions} current=${current} tools=${found} onNew=${openNew} />
      ${current
        ? html`<${SessionView} key=${current} id=${current} tools=${tools} sessions=${sessions} onChanged=${ws.reload} onNew=${openNew} />`
        : html`<${Welcome} tools=${found} sessions=${sessions} onNew=${openNew} />`}
    </div>` : null}
    ${dialog ? html`<${NewSessionDialog} key=${dialog.key} seed=${dialog} tools=${found} onClose=${() => setDialog(null)}
      onStarted=${(session) => { setDialog(null); ws.reload(); goSession(session.id); }} />` : null}
  </div>`;
}

function NoTools({ tools }) {
  return html`<div class="ws-empty">
    <${EmptyState} icon="terminal" stones=${2} title="No agent tool found on this computer"
      body="The workspace drives the command-line tools you already use. Install one of them, sign in once in a terminal, then come back." />
    <ul class="ws-install">
      ${tools.map((t) => html`<li key=${t.id}><strong>${t.name}</strong><span>${t.install}</span></li>`)}
    </ul>
  </div>`;
}

function Welcome({ tools, sessions, onNew }) {
  return html`<section class="ws-main ws-welcome" aria-label="Start">
    <div class="ws-welcome-inner">
      <h2>Start where you work</h2>
      <p class="ws-welcome-lede">Pick a tool and a project folder, say what you want. Cairn starts the tool's own agent there, with your Cairn team and brain when they are installed in it, and asks you before anything needs approval.</p>
      <div class="ws-tool-row">
        ${tools.map((t) => html`<button key=${t.id} type="button" class="ws-tool-pick" onClick=${() => onNew({ tool: t.id })}>
          <span class="ws-tool-name">${t.name}</span>
          <span class="ws-tool-meta">${t.version ? `Version ${t.version}` : 'Version not read'}${t.defaultAgent ? ', Cairn team installed' : ''}</span>
        </button>`)}
      </div>
      ${sessions.length ? html`<p class="ws-welcome-hint">Or open a session on the left to continue it.</p>` : null}
    </div>
  </section>`;
}

function SessionList({ sessions, current, tools, onNew }) {
  const groups = groupSessions(sessions);
  const now = useNow(30000);
  return html`<nav class="ws-list" aria-label="Sessions">
    ${!groups.length ? html`<p class="ws-list-empty">No session yet. <button type="button" class="link-btn" onClick=${() => onNew()}>Start one</button>.</p>` : null}
    ${groups.map((group) => html`<section key=${group.id} class=${`ws-group ws-group-${group.id}`}>
      <h2 class="ws-group-head">${group.label}<span class="ws-count">${group.rows.length}</span></h2>
      <ul>
        ${group.rows.map((s) => {
          const meta = stateMeta(s.status);
          return html`<li key=${s.id}>
            <a href=${`#/workspace/${encodeURIComponent(s.id)}`} class=${`ws-row ${s.id === current ? 'is-current' : ''} is-${s.status}`} aria-current=${s.id === current ? 'page' : undefined}>
              <${Waymark} kind=${meta.waymark} size=${14} label=${meta.word} />
              <span class="ws-row-text">
                <span class="ws-row-title">${s.title || 'New session'}</span>
                <span class="ws-row-meta">${toolName(s.tool)}, ${folderName(s.cwd)}, ${relTime(s.updatedAt || s.startedAt, now)}${s.group ? html` <span class="ws-tag" title="The same task runs on several tools">compared</span>` : null}</span>
                ${s.status === 'needs-you' && s.question ? html`<span class="ws-row-ask">${s.question}</span>` : null}
              </span>
            </a>
          </li>`;
        })}
      </ul>
    </section>`)}
  </nav>`;
}

function SessionView({ id, tools, sessions = [], onChanged, onNew }) {
  const { state, summary, status, error, reload } = useSession(id);
  const [busy, setBusy] = useState(null);
  const [view, setView] = useState('steps');
  const timelineRef = useRef(null);
  const stick = useRef(true);
  const count = state?.items.length ?? 0;
  const lastText = state?.items[count - 1]?.text?.length ?? 0;
  useEffect(() => {
    const el = timelineRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [count, lastText, state?.status]);
  if (status === 'loading') return html`<section class="ws-main"><${Skeleton} lines=${8} block /></section>`;
  if (status === 'error' || !state) return html`<section class="ws-main"><${ErrorState} error=${error} onRetry=${reload} what="this session" /></section>`;

  const live = summary?.live || ['working', 'needs-you', 'ready', 'starting'].includes(state.status) && !state.endReason;
  const act = async (verb, body = {}, label) => {
    setBusy(verb);
    try {
      await workspaceRequest(`/api/workspace/sessions/${encodeURIComponent(id)}/${verb}`, body);
      onChanged();
      if (verb === 'continue' || verb === 'forget') reload();
      if (verb === 'forget') goSession(null);
    } catch (err) {
      toast({ tone: 'error', title: `${label} did not work`, body: err.message });
    } finally {
      setBusy(null);
    }
  };
  const onScroll = (e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; };
  const meta = stateMeta(state.status);
  const tool = tools.find((t) => t.id === state.tool);

  return html`<section class="ws-main" aria-labelledby="ws-session-title">
    <header class="ws-head">
      <div class="ws-head-text">
        <h2 id="ws-session-title" class="ws-title">${state.title || 'New session'}</h2>
        <p class="ws-head-meta">
          <${Badge} tone=${meta.tone}>${meta.word}</${Badge}>
          <span>${toolName(state.tool)}${state.model ? `, ${state.model}` : ''}</span>
          <span class="code" title=${state.cwd}>${folderName(state.cwd)}</span>
          <span>${state.agentName ? `as ${state.agentName}` : 'tool default agent'}</span>
          <span><${Term} id="workspace-level">${levelLabel(state.mode)}</${Term}></span>
        </p>
      </div>
      <div class="ws-head-actions">
        ${state.status === 'working' || state.status === 'needs-you' ? html`<${Button} size="sm" variant="secondary" icon="pulse" busy=${busy === 'interrupt'} onClick=${() => act('interrupt', {}, 'Interrupt')}>Interrupt</${Button}>` : null}
        ${live ? html`<${Button} size="sm" variant="ghost" icon="close" busy=${busy === 'stop'} onClick=${() => act('stop', {}, 'Stop')}>Stop</${Button}>` : null}
        ${!live && summary?.canContinue ? html`<${Button} size="sm" variant="secondary" icon="play" busy=${busy === 'continue'} onClick=${() => act('continue', {}, 'Continue')}>Continue</${Button}>` : null}
        ${!live ? html`<${Button} size="sm" variant="ghost" onClick=${() => onNew({ tool: state.tool, cwd: state.cwd, agent: state.agentName, level: state.mode })}>New session here</${Button}>` : null}
        ${(() => {
          const handoff = state.status !== 'working' && state.status !== 'needs-you' ? handoffText(state) : null;
          const other = tools.find((t) => t.found && t.id !== state.tool && !t.ignored);
          return handoff && other ? html`<${Button} size="sm" variant="ghost" icon="route" title="Start a session in another tool with this session's last answer as its brief"
            onClick=${() => onNew({ tool: other.id, cwd: state.cwd, text: handoff, level: 'ask' })}>Hand to another tool</${Button}>` : null;
        })()}
        ${!live ? html`<${IconButton} icon="minus" size="sm" label="Delete this session's history from this computer" onClick=${() => act('forget', {}, 'Delete')} />` : null}
      </div>
    </header>
    ${state.group ? html`<${CompareStrip} current=${id} rows=${sessions.filter((s) => s.group === state.group)} />` : null}
    ${state.plan.length ? html`<${PlanStrip} plan=${state.plan} />` : null}
    ${state.agents.length > 1 ? html`<div class="ws-viewbar">
      <${Segmented} size="sm" label="Show the session as" value=${view} onChange=${setView}
        options=${[{ value: 'steps', label: 'Steps', title: 'Every step in order' }, { value: 'trace', label: 'Trace', title: 'Who worked when: one lane per agent, live' }]} />
    </div>` : null}
    <div class="ws-body">
      ${view === 'trace' && state.agents.length > 1 ? html`<${LiveTrace} state=${state} live=${live} />` : html`<ol class="ws-trail" ref=${timelineRef} onScroll=${onScroll} aria-live="polite" aria-relevant="additions">
        ${state.items.map((item) => html`<${TrailItem} key=${item.id} item=${item} state=${state} onAnswer=${(request, option, label) => act('answer', { request, option }, label)} busy=${busy} />`)}
        ${state.status === 'working' ? html`<li class="ws-step is-ahead" aria-label="The agent is working"><span class="ws-dot" aria-hidden="true"></span><span class="ws-ahead">Working…</span></li>` : null}
      </ol>`}
      <${SidePanel} state=${state} tool=${tool} />
    </div>
    <${Composer} state=${state} live=${live} canContinue=${summary?.canContinue} queued=${summary?.queued ?? 0}
      onSend=${(text) => act(live ? 'prompt' : 'continue', { text }, 'Send')} busy=${busy === 'prompt' || busy === 'continue'} />
  </section>`;
}

/** The same task on several tools: one card per tool, how far it got and what it used, in its own unit. */
function CompareStrip({ current, rows }) {
  const cards = compareModel(rows);
  if (cards.length < 2) return null;
  return html`<nav class="ws-compare" aria-label="The same task on other tools">
    <span class="ws-compare-label small">Same task on</span>
    <ol>${cards.map((c) => html`<li key=${c.id}>
      <a href=${`#/workspace/${encodeURIComponent(c.id)}`} class=${`ws-compare-card is-${c.status} ${c.id === current ? 'is-current' : ''}`} aria-current=${c.id === current ? 'page' : undefined}>
        <span class="ws-compare-tool">${c.tool}</span>
        <span class="small">${c.state}</span>
        <span class="small ws-muted">${c.figures}</span>
      </a>
    </li>`)}</ol>
  </nav>`;
}

/** The Team › Work trace drawn from the live session; the clock ticks every second while a turn runs. */
function LiveTrace({ state, live }) {
  const now = useNow(live ? 1000 : 60000);
  const detail = workTraceDetail(state, { now: now.getTime() });
  const [selected, setSelected] = useState(null);
  const box = useRef(null);
  const [width, setWidth] = useState(720);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => setWidth(Math.max(480, Math.floor(el.clientWidth) - 8)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const run = selected !== null ? detail.calls.find((c) => c.order === selected) : null;
  const log = workLog(state).filter((entry) => !run || entry.agent === run.agent);
  return html`<div class="ws-trace">
    <div class="ws-trace-fit" ref=${box}><${WorkTrace} detail=${detail} selected=${selected} onSelect=${(n) => setSelected(selected === n ? null : n)} width=${width} /></div>
    <div class="ws-log">
      ${run ? html`<p class="small">Steps of ${run.agent} <button type="button" class="link-btn" onClick=${() => setSelected(null)}>Show all</button></p>` : null}
      <${WorkLog} entries=${log} label=${run ? `Steps of ${run.agent}` : 'What is happening, step by step'} />
    </div>
  </div>`;
}

function PlanStrip({ plan }) {
  const done = plan.filter((p) => p.status === 'completed').length;
  return html`<details class="ws-plan" open>
    <summary><span>Plan</span><span class="ws-count">${done} of ${plan.length} done</span></summary>
    <ol>
      ${plan.map((entry, i) => html`<li key=${i} class=${`is-${entry.status}`}>
        <${Waymark} kind=${entry.status === 'completed' ? 'ok' : entry.status === 'in_progress' ? 'info' : 'pending'} size=${12} />
        <span>${entry.text}</span>
      </li>`)}
    </ol>
  </details>`;
}

const STATUS_WAYMARK = { completed: 'ok', failed: 'problem', in_progress: 'info', pending: 'pending', cancelled: 'pending' };

function TrailItem({ item, state, onAnswer, busy }) {
  const agent = item.agent ? state.agents.find((a) => a.id === item.agent) : null;
  const by = agent ? html`<span class="ws-by">${agent.name}</span>` : null;
  if (item.kind === 'user') {
    return html`<li class="ws-step is-you"><span class="ws-dot" aria-hidden="true"></span>
      <div class="ws-you"><span class="ws-who">You</span><p class="ws-text">${item.text}</p></div></li>`;
  }
  if (item.kind === 'assistant') {
    return html`<li class=${`ws-step is-say ${agent ? 'is-sub' : ''}`}><span class="ws-dot" aria-hidden="true"></span>
      <div class="ws-say">${by}<p class=${`ws-text ${item.streaming ? 'is-streaming' : ''}`}>${item.text}</p></div></li>`;
  }
  if (item.kind === 'thought') {
    return html`<li class=${`ws-step is-thought ${agent ? 'is-sub' : ''}`}><span class="ws-dot" aria-hidden="true"></span>
      <details class="ws-fold"><summary>${by}Thinking${item.streaming ? '…' : ''}</summary><p class="ws-text">${item.text}</p></details></li>`;
  }
  if (item.kind === 'tool') {
    const wm = STATUS_WAYMARK[item.status] || 'pending';
    return html`<li class=${`ws-step is-tool is-${item.status} ${agent ? 'is-sub' : ''}`}><span class="ws-stone" data-kind=${item.toolKind} aria-hidden="true"></span>
      <details class="ws-fold ws-call">
        <summary>
          <${Icon} name=${KIND_ICON[item.toolKind] || 'dot'} size=${14} />
          ${by}<span class="ws-call-title">${item.title}</span>
          ${item.spawns ? html`<${Badge} tone="accent" icon="team">${item.spawns}</${Badge}>` : null}
          <span class="ws-call-state"><${Waymark} kind=${wm} size=${12} label=${item.status} /><span>${KIND_WORD[item.toolKind] || 'Tool'}</span></span>
        </summary>
        ${item.detail ? html`<p class="ws-call-detail">${item.detail}</p>` : null}
        ${item.locations?.length ? html`<p class="ws-call-detail code">${item.locations.map((p) => relPath(state.cwd, p)).join(', ')}</p>` : null}
        ${item.output ? html`<pre class="ws-output">${item.output}</pre>` : html`<p class="ws-call-detail">${item.status === 'completed' ? 'No output.' : 'No result yet.'}</p>`}
      </details></li>`;
  }
  if (item.kind === 'permission') {
    const open = !item.outcome;
    return html`<li class=${`ws-step is-ask ${open ? 'is-open' : 'is-closed'}`}><span class="ws-dot" aria-hidden="true"></span>
      <div class="ws-ask" role=${open ? 'alert' : undefined}>
        <div class="ws-ask-head">
          <${Waymark} kind=${open ? 'needs' : item.outcome === 'allowed' ? 'ok' : 'pending'} size=${14} />
          <span><strong>${open ? `${toolName(state.tool)} asks:` : ''}</strong> ${item.title}</span>
        </div>
        ${item.command ? html`<pre class="ws-output">${item.command}</pre>` : null}
        ${item.detail ? html`<pre class="ws-output">${item.detail}</pre>` : null}
        ${item.agentNote ? html`<p class="ws-call-detail">Written by the agent: “${item.agentNote}”</p>` : null}
        ${open
          ? html`<div class="ws-ask-options">
            ${item.options.map((o) => html`<${Button} key=${o.id} size="sm" variant=${o.kind.startsWith('allow') ? (o.kind === 'allow_once' ? 'secondary' : 'ghost') : 'danger'}
              busy=${busy === 'answer'} onClick=${() => onAnswer(item.requestId, o.id, o.label)}>${o.label}</${Button}>`)}
          </div>`
          : html`<p class="ws-ask-done">${outcomeWords(item, state.tool)}${item.resolvedAt ? `, ${fmtTime(item.resolvedAt)}` : ''}</p>`}
      </div></li>`;
  }
  const tone = item.level === 'error' ? 'error' : item.level === 'warn' ? 'warn' : 'info';
  return html`<li class=${`ws-step is-notice is-${item.level}`}><span class="ws-dot" aria-hidden="true"></span><${Notice} tone=${tone}>${item.text}</${Notice}></li>`;
}

function SidePanel({ state, tool }) {
  const tree = agentTree(state.agents);
  const usage = usageModel(state.tool, state.usage, state.live);
  const flow = sessionFlow(state);
  const liveTotal = state.live ? (state.live.inputTokens || 0) + (state.live.cacheWriteTokens || 0) + (state.live.outputTokens || 0) : 0;
  return html`<aside class="ws-side" aria-label="Agents, usage and files">
    <section class="ws-side-block">
      <h3>Agents <span class="ws-count">${tree.length}</span></h3>
      <ol class="ws-lanes">
        ${tree.map((agent) => {
          const { stones, more } = stonesFor(state, agent.id);
          const run = flow.runs.find((r) => r.id === agent.id);
          const span = run?.start && run?.end ? fmtDurationMs(new Date(run.end) - new Date(run.start)) : null;
          return html`<li key=${agent.id} class=${`ws-lane depth-${Math.min(agent.depth, 3)} is-${agent.status}`}>
            <div class="ws-lane-head">
              <span class="ws-lane-name">${agent.name}</span>
              <span class="ws-lane-state">${agent.status === 'working' ? 'working' : agent.status === 'failed' ? 'failed' : agent.status === 'done' ? `done${span ? `, ${span}` : ''}` : agent.status === 'stopped' ? 'stopped' : 'waiting'}</span>
            </div>
            ${agent.description && agent.depth ? html`<p class="ws-lane-brief">${agent.description}</p>` : null}
            <div class="ws-stones" role="img" aria-label=${agentLine(agent)}>
              ${stones.map((s) => html`<span key=${s.id} class=${`ws-pebble is-${s.status}`} data-kind=${s.kind} title=${`${KIND_WORD[s.kind] || 'Tool'}: ${s.title}`}></span>`)}
              ${more ? html`<span class="ws-more">+${more}</span>` : null}
            </div>
            <p class="ws-lane-line">${agentLine(agent)}</p>
            ${(() => {
              const spent = agentTokens(agent, liveTotal);
              return spent ? html`<div class="ws-lane-spend" title="Tokens this agent used so far: input, cache writes and output">
                <svg class="meter-bar" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect class="meter-track" width="100" height="4" /><rect class="meter-fill" width=${Math.max(1, Math.round(spent.share * 100))} height="4" /></svg>
                <span class="small">${spent.label}</span>
              </div>` : null;
            })()}
          </li>`;
        })}
      </ol>
    </section>
    <section class="ws-side-block">
      <h3>Usage</h3>
      ${usage.lines.length ? html`<dl class="ws-usage">${usage.lines.map((l) => html`<div key=${l.id} title=${l.hint || null}><dt>${l.label}</dt><dd>${l.value}${l.exact ? '' : html` <span class="precision precision-est">estimated</span>`}</dd></div>`)}</dl>` : null}
      ${usage.context ? html`<div class="ws-context">
        <svg class="meter-bar" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="meter-track" width="100" height="8" /><rect class="meter-fill grow-x" width=${Math.max(1, Math.round(usage.context.ratio * 100))} height="8" /><path class="meter-tick" d="M25 0v8M50 0v8M75 0v8" /></svg>
        <p class="small">${Math.round(usage.context.ratio * 100)} % of the context window used</p>
      </div>` : null}
      ${usage.note ? html`<p class="small ws-muted">${usage.note}</p>` : null}
      ${state.lastTurnMs ? html`<p class="small ws-muted">Last turn took ${fmtDurationMs(state.lastTurnMs)}.</p>` : null}
    </section>
    <section class="ws-side-block">
      <h3>Files changed <span class="ws-count">${state.files.length}</span></h3>
      ${state.files.length
        ? html`<ul class="ws-files">${state.files.slice(0, 40).map((p) => html`<li key=${p} class="code" title=${p}>${relPath(state.cwd, p)}</li>`)}</ul>`
        : html`<p class="small ws-muted">None yet.</p>`}
    </section>
    <section class="ws-side-block ws-continue">
      <h3>In the tool itself</h3>
      <p class="small ws-muted">${continueHint(state, tool)}</p>
    </section>
  </aside>`;
}

function continueHint(state, tool) {
  const sid = state.toolSessionId;
  if (state.tool === 'claude-code' && sid) return html`Open this session in a terminal in its folder: <code>claude --resume ${sid}</code>`;
  if (state.tool === 'kiro' && sid) return html`Kiro keeps it too: <code>kiro-cli chat --resume</code> in the same folder, or /sessions.`;
  return `${tool?.name || toolName(state.tool)} keeps its own history of this session.`;
}

function Composer({ state, live, canContinue, queued, onSend, busy }) {
  const [text, setText] = useState('');
  const can = live || canContinue;
  const send = () => { const value = text.trim(); if (!value || !can) return; onSend(value); setText(''); };
  const onKey = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } };
  const placeholder = !can ? 'This session has ended and its tool cannot reopen it. Start a new session here.'
    : live ? (state.status === 'working' ? 'Write the next message; it is sent when the agent finishes this turn.' : 'Reply to the agent…')
      : 'Write a message to continue this session…';
  return html`<form class="ws-composer" onSubmit=${(e) => { e.preventDefault(); send(); }}>
    <label class="sr-only" for="ws-input">Message</label>
    <textarea id="ws-input" class="input" rows="2" value=${text} placeholder=${placeholder} disabled=${!can}
      onInput=${(e) => setText(e.currentTarget.value)} onKeyDown=${onKey}></textarea>
    <div class="ws-composer-foot">
      <span class="small ws-muted">${queued ? `${plural(queued, 'message')} waiting for this turn to end. ` : ''}Ctrl Enter sends.</span>
      <${Button} type="submit" variant="primary" icon="play" busy=${busy} disabled=${!can || !text.trim()}>${live ? 'Send' : 'Continue'}</${Button}>
    </div>
  </form>`;
}

function readRecent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '{}'); } catch { return {}; }
}
function saveRecent(values) {
  const recent = readRecent();
  const folders = [values.cwd, ...(recent.folders || []).filter((f) => f !== values.cwd)].slice(0, 6);
  localStorage.setItem(RECENT_KEY, JSON.stringify({ tool: values.tool, level: values.level, folders }));
}

function NewSessionDialog({ seed, tools, onClose, onStarted }) {
  const recent = useMemo(readRecent, []);
  const firstTool = tools.find((t) => t.id === seed.tool) || tools.find((t) => t.id === recent.tool) || tools[0];
  const [toolId, setToolId] = useState(firstTool?.id);
  const tool = tools.find((t) => t.id === toolId) || firstTool;
  const [cwd, setCwd] = useState(seed.cwd || recent.folders?.[0] || '');
  const [text, setText] = useState(seed.text || '');
  const [level, setLevel] = useState(seed.level || recent.level || 'ask');
  const [useCairn, setUseCairn] = useState(seed.agent !== null);
  const [model, setModel] = useState('default');
  const [preview, setPreview] = useState(null);
  const [phase, setPhase] = useState('form');
  const [err, setErr] = useState(null);
  const [mode, setMode] = useState(seed.compare ? 'compare' : 'one');
  const [picked, setPicked] = useState(() => tools.slice(0, 4).map((t) => t.id));
  const compare = mode === 'compare' && tools.length > 1;
  const agent = useCairn && tool?.defaultAgent ? tool.defaultAgent : null;
  const agents = Object.fromEntries(tools.filter((t) => picked.includes(t.id) && useCairn && t.defaultAgent).map((t) => [t.id, t.defaultAgent]));
  const body = compare
    ? { tools: tools.filter((t) => picked.includes(t.id)).map((t) => t.id), cwd: cwd.trim(), text, level: 'plan', agents }
    : { tool: tool?.id, cwd: cwd.trim(), text, level, agent, model: tool?.models && model !== 'default' ? model : null };
  const togglePick = (id) => { setPicked((list) => (list.includes(id) ? list.filter((x) => x !== id) : list.length >= 4 ? list : [...list, id])); setPreview(null); setErr(null); };
  const change = (fn) => (value) => { fn(value); setPreview(null); setErr(null); };

  const review = async () => {
    setPhase('checking'); setErr(null);
    try {
      const env = await workspaceRequest('/api/workspace/sessions', { ...body, preview: true });
      setPreview(env.data); setPhase('form');
    } catch (e) { setErr(e.message); setPhase('form'); }
  };
  const start = async () => {
    setPhase('starting'); setErr(null);
    try {
      const env = await workspaceRequest('/api/workspace/sessions', body);
      saveRecent(compare ? { ...body, tool: body.tools[0] } : body);
      onStarted(env.data.session ?? env.data.sessions?.[0]);
    } catch (e) { setErr(e.message); setPhase('form'); }
  };

  return html`<${Dialog} open title="New session" size="lg" onClose=${onClose}
    description="Cairn starts the tool's own agent in the folder you choose. Check the command, then start."
    footer=${html`
      <${Button} variant="ghost" onClick=${onClose}>Cancel</${Button}>
      ${preview
        ? html`<${Button} variant="primary" icon="play" busy=${phase === 'starting'} disabled=${!text.trim()} onClick=${start}>${compare ? `Start ${body.tools.length} sessions` : 'Start session'}</${Button}>`
        : html`<${Button} variant="primary" busy=${phase === 'checking'} disabled=${!cwd.trim() || (compare && picked.length < 2)} onClick=${review}>Review</${Button}>`}`}>
    <div class="ws-form">
      ${tools.length > 1 ? html`<${Field} label="Run on" id="ws-mode" hint=${compare ? 'The same task on each tool, side by side, to see how each one works it out and what it uses. Plan only: in one folder, agents that edit would overwrite each other.' : 'One tool. Pick Compare tools to give the same task to several.'}>
        <${Segmented} label="Run on" value=${compare ? 'compare' : 'one'} options=${[{ value: 'one', label: 'One tool' }, { value: 'compare', label: 'Compare tools' }]} onChange=${change(setMode)} />
      </${Field}>` : null}
      ${compare
        ? html`<fieldset class="ws-picks"><legend class="field-label">Tools</legend>
            ${tools.map((t) => html`<label key=${t.id} class="ws-pick"><input type="checkbox" checked=${picked.includes(t.id)} disabled=${!picked.includes(t.id) && picked.length >= 4} onChange=${() => togglePick(t.id)} /> ${t.name}</label>`)}
          </fieldset>`
        : html`<${Field} label="Tool" id="ws-tool">
            <${Segmented} label="Tool" value=${tool?.id} options=${tools.map((t) => ({ value: t.id, label: t.name }))} onChange=${change(setToolId)} />
          </${Field}>`}
      ${!compare && tool?.note ? html`<p class="field-hint">${tool.note}</p>` : null}
      <${Field} label="Folder" id="ws-cwd" hint="The project folder the agent works in, as a full path. Only folders you trust.">
        <input id="ws-cwd" class="input" list="ws-recent-folders" value=${cwd} placeholder="C:\\Users\\you\\code\\project" onInput=${(e) => change(setCwd)(e.currentTarget.value)} />
        <datalist id="ws-recent-folders">${(recent.folders || []).map((f) => html`<option key=${f} value=${f} />`)}</datalist>
      </${Field}>
      <${Field} label="What should it do?" id="ws-text">
        <textarea id="ws-text" class="input" rows="4" value=${text} placeholder="Describe the task, as you would in the tool." onInput=${(e) => setText(e.currentTarget.value)}></textarea>
      </${Field}>
      ${compare ? null : html`<${Field} label="Approvals" id="ws-level" hint=${LEVELS.find((l) => l.value === level)?.hint}>
        <${Segmented} label="Approvals" value=${level} options=${LEVELS.map((l) => ({ value: l.value, label: l.label }))} onChange=${change(setLevel)} />
      </${Field}>`}
      ${compare && tools.some((t) => picked.includes(t.id) && t.defaultAgent) ? html`<${Field} label="Agent" id="ws-agent" hint=${useCairn ? 'The Cairn coordinator in each tool where Cairn is installed; the tool’s own agent elsewhere.' : 'Each tool’s own default agent.'}>
        <${Segmented} label="Agent" value=${useCairn ? 'cairn' : 'tool'} options=${[{ value: 'cairn', label: 'Cairn coordinator' }, { value: 'tool', label: 'Tool default' }]} onChange=${change((v) => setUseCairn(v === 'cairn'))} />
      </${Field}>` : null}
      ${!compare && tool?.defaultAgent ? html`<${Field} label="Agent" id="ws-agent" hint=${useCairn ? `Starts as ${tool.defaultAgent}, which hands work to the other Cairn roles.` : `${tool.name}'s own default agent, without Cairn's team.`}>
        <${Segmented} label="Agent" value=${useCairn ? 'cairn' : 'tool'} options=${[{ value: 'cairn', label: 'Cairn coordinator' }, { value: 'tool', label: 'Tool default' }]} onChange=${change((v) => setUseCairn(v === 'cairn'))} />
      </${Field}>` : null}
      ${!compare && tool?.models ? html`<${Field} label="Model" id="ws-model">
        <select id="ws-model" class="field-select" value=${model} onChange=${(e) => change(setModel)(e.currentTarget.value)}>
          ${tool.models.map((m) => html`<option key=${m} value=${m}>${m === 'default' ? 'The tool’s default' : m}</option>`)}
        </select>
      </${Field}>` : null}
      ${preview ? html`<div class="ws-preview" aria-live="polite">
        <p class="small">Cairn will run, in <span class="code">${preview.cwd}</span>:</p>
        ${preview.compare
          ? preview.runs.map((r) => html`<div key=${r.tool}><p class="small"><strong>${r.name}</strong>${r.agent ? `, as ${r.agent}` : ''}</p><pre class="ws-output">${r.command}</pre></div>`)
          : html`<pre class="ws-output">${preview.command}</pre>`}
        ${[...new Set(preview.compare ? preview.runs.flatMap((r) => r.warnings || []) : preview.warnings || [])].map((w, i) => html`<${Notice} key=${i} tone="warn">${w}</${Notice}>`)}
        ${!text.trim() ? html`<p class="field-hint">Write what the agent should do to start.</p>` : null}
      </div>` : null}
      ${err ? html`<${Notice} tone="error">${err}</${Notice}>` : null}
    </div>
  </${Dialog}>`;
}
