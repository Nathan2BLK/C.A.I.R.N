// Team › Work: how the agents shared the work. The overview (routes the coordinator takes, each agent at
// work, hand-offs between agents) from GET /api/agents/work; then the sessions, each with its trace
// (components/work-trace.mjs) and, on request, what the agents said to each other (GET
// /api/agents/work/messages, read from the session file at that moment, secrets masked, never kept).
import { html, useEffect, useMemo, useRef, useState } from '../vendor/preact-htm.mjs';
import { useResource } from '../lib/hooks.mjs';
import { runAction } from '../lib/ui.mjs';
import { WORK_KINDS, workModel, sessionRowModel, shownMessages, parseSessionKey, kindsList, spanText, runWords, traceLayout, requestModel, passageOf } from '../lib/model-work.mjs';
import { fmtInt, fmtTokens, fmtDayTime, fmtTime, relTime, plural, plainNote } from '../lib/format.mjs';
import { harnessLabel } from '../lib/model-team.mjs';
import { replaceQuery } from './subnav.mjs';
import { Card } from './card.mjs';
import { StatStrip } from './page.mjs';
import { Badge } from './badge.mjs';
import { Button, Segmented, Switch } from './controls.mjs';
import { EmptyState, ErrorState, Skeleton } from './states.mjs';
import { Waymark } from './icons.mjs';
import { WorkTrace } from './work-trace.mjs';
import { thing } from '../lib/things.mjs';
import { askThing, runThing, workSessionThing } from './thing-kinds.mjs';

const DAYS = [7, 30, 90];
const SHOW_MESSAGES = 'cairn.work.messages';
const LONG = 480; // characters shown whole; longer texts open on request
const PREVIEW = 220;
const collect = () => runAction('collect', { label: 'Collect', invalidates: ['/api/agents/work', '/api/usage', '/api/overview'] });
const readPref = () => { try { return localStorage.getItem(SHOW_MESSAGES) === 'on'; } catch { return false; } };
const writePref = (on) => { try { localStorage.setItem(SHOW_MESSAGES, on ? 'on' : 'off'); } catch { /* private mode */ } };

function RouteSteps({ steps, compact = false }) {
  return html`<ol class=${`wk-route ${compact ? 'is-compact' : ''}`}>
    ${steps.map((s, i) => html`<li key=${i} class="wk-step"><span class="wk-step-stone" aria-hidden="true"></span><span class="wk-step-name">${s.label}</span>${s.times > 1 ? html`<span class="wk-step-times num">×${s.times}</span>` : null}</li>`)}
  </ol>`;
}

function KindsBar({ kinds, label }) {
  const list = kindsList(kinds);
  if (!list.length) return html`<span class="faint small">No tool calls recorded</span>`;
  return html`<span class="wk-kinds" role="img" aria-label=${`${label}: ${list.map((k) => `${k.label.toLowerCase()} ${k.count}`).join(', ')}`}>
    ${list.map((k) => html`<span key=${k.kind} class=${`wk-kind k-${k.kind}`} data-share=${String(Math.max(1, Math.round(k.share * 20)))} title=${`${k.label}: ${fmtInt(k.count)}`}></span>`)}
  </span>`;
}

function KindsLegend({ kinds }) {
  const list = kindsList(kinds);
  return list.length ? html`<ul class="wk-kinds-legend">${list.map((k) => html`<li key=${k.kind}><span class=${`wk-kind-dot k-${k.kind}`} aria-hidden="true"></span>${k.label}<span class="num">${fmtInt(k.count)}</span></li>`)}</ul>` : null;
}

function Overview({ m }) {
  return html`<div class="wk-overview">
    <${Card} id="wk-routes" title="Routes the work takes" count=${m.routes.length || undefined}
      footer=${html`<span class="faint small">One route per request you made: the agents the main agent handed work to, in order. Repeats in a row are folded (×2).</span>`}>
      ${m.routes.length ? html`<ul class="wk-routes">
        ${m.routes.map((r, i) => html`<li key=${i} class="wk-route-row">
          <${RouteSteps} steps=${r.steps} />
          <span class="wk-route-count"><span class="num">${fmtInt(r.count)}</span> ${r.count === 1 ? 'time' : 'times'}</span>
        </li>`)}
      </ul>` : html`<p class="muted small">No request used more than one agent yet. When the coordinator hands one request to several agents, the route shows here.</p>`}
    </${Card}>
    <${Card} id="wk-agents" title="Agents at work" count=${m.agents.length} flush
      footer=${html`<ul class="wk-kinds-key" aria-label="What the colours in “What it did” mean">${WORK_KINDS.filter((k) => m.agents.some((a) => a.kinds[k.kind])).map((k) => html`<li key=${k.kind}><span class=${`wk-kind-dot k-${k.kind}`} aria-hidden="true"></span>${k.label}</li>`)}</ul>`}>
      <div class="table-scroll">
        <table class="data-table wk-agents">
          <caption class="sr-only">Each agent that got work: runs, how they came back, typical time and what it did</caption>
          <thead><tr><th scope="col">Agent</th><th scope="col" class="is-num">Runs</th><th scope="col" class="is-num">Came back</th><th scope="col" class="is-num">Typical run</th><th scope="col">What it did</th></tr></thead>
          <tbody>${m.agents.map((a) => html`<tr key=${a.agent}>
            <th scope="row"><span class="wk-agent-name">${a.label}</span><span class="wk-agent-meter" aria-hidden="true" data-w=${String(Math.max(1, Math.round(a.weight * 10)))}></span></th>
            <td class="is-num num">${fmtInt(a.runs)}</td>
            <td class="is-num">${a.failed ? html`<${Badge} tone="error">${fmtInt(a.failed)} failed</${Badge}>` : a.okRate === null ? html`<span class="faint small">not reported</span>` : html`<span class="wk-ok"><${Waymark} kind="ok" size=${12} /> all answered</span>`}</td>
            <td class="is-num num">${a.medianMs === null ? '–' : spanText(a.medianMs)}${a.medianTokens ? html`<span class="wk-sub">${fmtTokens(a.medianTokens)} tokens</span>` : null}</td>
            <td><${KindsBar} kinds=${a.kinds} label=${`What ${a.label} did`} /></td>
          </tr>`)}</tbody>
        </table>
      </div>
      ${m.nested.length ? html`<div class="wk-nested card-pad">
        <h3 class="sub-head">Agents that handed work on</h3>
        <ul>${m.nested.map((e) => html`<li key=${`${e.from}>${e.to}`}><span>${e.fromLabel}</span><span class="wk-arrow" aria-hidden="true">→</span><span>${e.toLabel}</span><span class="faint num">${plural(e.count, 'time')}${e.failed ? `, ${e.failed} failed` : ''}</span></li>`)}</ul>
      </div>` : null}
    </${Card}>
  </div>`;
}

function SessionList({ sessions, current, onPick, days }) {
  const ref = useRef(null);
  const move = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = sessions.findIndex((s) => s.key === current);
    const next = sessions[Math.min(sessions.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) { onPick(next.key); const el = ref.current && ref.current.querySelector(`[data-key="${CSS.escape(next.key)}"]`); if (el) el.focus(); }
  };
  return html`<ul class="wk-sessions" ref=${ref} aria-label="Sessions with hand-offs" onKeyDown=${move}>
    ${sessions.map((s) => html`<li key=${s.key}>
      <button type="button" class=${`wk-session ${s.key === current ? 'is-current' : ''}`} data-key=${s.key} aria-current=${s.key === current ? 'true' : undefined} onClick=${() => onPick(s.key)} ...${thing('trace', s.key, () => workSessionThing(s, { days, sessions }))}>
        <span class="wk-session-top">
          <span class="wk-session-when">${fmtDayTime(s.started)}</span>
          <span class="tag">${s.toolLabel}</span>
        </span>
        <${RouteSteps} steps=${s.routeSteps} compact=${true} />
        <span class="wk-session-meta small">
          <span>${plural(s.handoffs, 'hand-off')}</span>
          ${s.nested ? html`<span>${fmtInt(s.nested)} nested</span>` : null}
          <span>${s.spanText}</span>
          ${s.failed ? html`<span class="wk-failed"><${Waymark} kind="problem" size=${12} /> ${fmtInt(s.failed)} failed</span>` : null}
          ${s.open ? html`<span class="wk-open">${fmtInt(s.open)} without answer</span>` : null}
        </span>
      </button>
    </li>`)}
  </ul>`;
}

function RequestDetail({ request, messages, onZoom }) {
  return html`<div class="wk-run">
    <h3 class="wk-run-title">${request.origin === 'user' ? 'Your request' : 'Request'} ${request.n}</h3>
    <dl class="facts">
      <div><dt>Asked at</dt><dd class="num">${fmtTime(request.ts)}</dd></div>
      <div><dt>Handed out</dt><dd>${request.agents.length ? request.agents.map((a) => (a.n > 1 ? `${a.label} ×${a.n}` : a.label)).join(', ') : html`<span class="faint">Nothing: the main agent answered itself</span>`}</dd></div>
      ${request.ms !== null ? html`<div><dt>Agents took</dt><dd class="num">${spanText(request.ms)}</dd></div>` : null}
      ${request.failed ? html`<div><dt>Outcome</dt><dd><span class="wk-failed"><${Waymark} kind="problem" size=${12} /> ${fmtInt(request.failed)} came back failed</span></dd></div>` : null}
    </dl>
    ${messages ? html`<p class="faint small">To read what you asked, turn on “What they said”.</p>` : null}
    <${Button} size="sm" onClick=${onZoom}>Zoom on this request</${Button}>
  </div>`;
}

function RunDetail({ run, onZoom }) {
  if (!run) return html`<p class="muted small">Pick a run or one of your requests on the trace (or Tab to it and press Enter) to see who handed what out, how long it took and what the agent did.</p>`;
  return html`<div class="wk-run">
    <h3 class="wk-run-title">${run.n}. ${run.label}</h3>
    <p class="small muted">${runWords(run)}</p>
    <dl class="facts">
      <div><dt>Handed out by</dt><dd>${run.fromLabel}${run.nested ? html` <span class="faint">(nested)</span>` : null}</dd></div>
      <div><dt>Started</dt><dd class="num">${run.ts ? fmtTime(run.ts) : '–'}</dd></div>
      <div><dt>Took</dt><dd class="num">${typeof run.ms === 'number' ? spanText(run.ms) : '–'}</dd></div>
      <div><dt>Outcome</dt><dd>${run.open ? html`<span class="faint">No answer recorded</span>` : run.ok === false ? html`<span class="wk-failed"><${Waymark} kind="problem" size=${12} /> Came back failed</span>` : run.ok === true ? html`<span class="wk-ok"><${Waymark} kind="ok" size=${12} /> Answered</span>` : html`<span class="faint">Not reported</span>`}</dd></div>
      ${run.model ? html`<div><dt>Model</dt><dd><code>${run.model}</code></dd></div>` : null}
      ${run.tokens ? html`<div><dt>Tokens</dt><dd class="num">${fmtTokens(run.tokens)}</dd></div>` : null}
      ${run.toolCalls ? html`<div><dt>Tool calls</dt><dd class="num">${fmtInt(run.toolCalls)}</dd></div>` : null}
    </dl>
    <${KindsLegend} kinds=${run.kinds} />
    <${Button} size="sm" onClick=${onZoom}>Zoom on this run</${Button}>
  </div>`;
}

function Messages({ tool, id, selected, askedAt, onSelect }) {
  const [on, setOn] = useState(readPref);
  const supported = tool === 'claude-code' || tool === 'copilot';
  const res = useResource(on && supported ? `/api/agents/work/messages?tool=${encodeURIComponent(tool)}&id=${encodeURIComponent(id)}` : null);
  // Only what the switch allows: a switch turned off hides the messages already read, at once.
  const mm = shownMessages({ on, supported, env: res.env });
  const list = useRef(null);
  useEffect(() => {
    if (selected === null || !list.current) return;
    const el = list.current.querySelector(`[data-n="${selected}"]`);
    // Scroll the list only, never the page: the trace stays where the person is looking.
    if (el) list.current.scrollTo({ top: Math.max(0, el.offsetTop - 8), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [selected, mm && mm.messages.length]);
  // The message of the picked request: yours, sent at the moment the trace shows.
  const isAsk = (msg) => Boolean(askedAt && msg.from === 'you' && Math.abs(Date.parse(msg.ts) - Date.parse(askedAt)) < 2000);
  useEffect(() => {
    const el = list.current && list.current.querySelector('.is-asked');
    if (el) list.current.scrollTo({ top: Math.max(0, el.offsetTop - 8) });
  }, [askedAt, mm && mm.messages.length]);
  const toggle = (v) => { setOn(v); writePref(v); };
  return html`<section class="wk-msgs" aria-labelledby="wk-msgs-h">
    <div class="wk-msgs-head">
      <h3 id="wk-msgs-h" class="sub-head">What they said</h3>
      ${supported ? html`<${Switch} checked=${on} onChange=${toggle} label="Show the messages of this session" word=${['Shown', 'Hidden']} size="sm" />` : null}
    </div>
    ${!supported ? html`<p class="muted small">${harnessLabel(tool)} runs each agent in a session of its own, so the briefs and answers between agents are not in one place Cairn can read.</p>` : null}
    ${supported && !on ? html`<p class="muted small">Cairn can read the briefs each agent got and the answers it sent back from this session's file on this computer. They are read when you ask, shown here only, never saved or sent anywhere; anything that looks like a secret is masked.</p>` : null}
    ${on && res.status === 'loading' && !res.env ? html`<${Skeleton} lines=${5} />` : null}
    ${on && res.status === 'error' && !res.env ? html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="the messages" />` : null}
    ${mm && !mm.available ? html`<p class="muted small">${mm.reason}</p>` : null}
    ${mm && mm.available ? html`<ol class="wk-msg-list" ref=${list}>
      ${mm.messages.map((msg) => html`<li key=${msg.id} data-n=${msg.n ?? ''} class=${`wk-msg is-${msg.kind} ${msg.failed ? 'is-failed' : ''} ${msg.n && msg.n === selected ? 'is-selected' : ''} ${isAsk(msg) ? 'is-selected is-asked' : ''}`}>
        <div class="wk-msg-head">
          ${msg.n ? html`<button type="button" class="wk-msg-run num" onClick=${() => onSelect(msg.n)} aria-label=${`Show run ${msg.n} on the trace`}>${msg.n}</button>` : html`<span class="wk-msg-dot" aria-hidden="true"></span>`}
          <span class="wk-msg-who"><strong>${msg.fromLabel}</strong> ${msg.verb} <strong>${msg.toLabel}</strong></span>
          ${msg.failed ? html`<${Badge} tone="error" icon=${null}>failed</${Badge}>` : null}
          ${msg.masked ? html`<${Badge} tone="warn" icon=${null} title="Text that looked like a secret was replaced">${plural(msg.masked, 'secret')} masked</${Badge}>` : null}
          <span class="wk-msg-time faint num">${msg.ts ? fmtTime(msg.ts) : ''}</span>
        </div>
        ${msg.text.length <= LONG ? html`<p class="wk-msg-text">${msg.text}</p>` : html`<details class="wk-msg-body">
          <summary><span class="wk-msg-text is-preview">${msg.text.slice(0, PREVIEW).trimEnd()}…</span><span class="wk-msg-more small">Read all, ${fmtInt(msg.length)} characters${msg.cut ? ' (the first 4,000 shown)' : ''}</span></summary>
          <p class="wk-msg-text">${msg.text}</p>
        </details>`}
      </li>`)}
    </ol>` : null}
    ${mm && mm.omitted ? html`<p class="faint small">${plural(mm.omitted, 'later message')} not shown.</p>` : null}
  </section>`;
}

function SessionDetail({ sessionKey }) {
  const parsed = parseSessionKey(sessionKey);
  const res = useResource(parsed ? `/api/agents/work/session?tool=${encodeURIComponent(parsed.tool)}&id=${encodeURIComponent(parsed.id)}` : null);
  const [selected, setSelected] = useState(null);
  const [turn, setTurn] = useState(null);
  const [focusOn, setFocusOn] = useState(null);
  useEffect(() => { setSelected(null); setTurn(null); setFocusOn(null); }, [sessionKey]);
  const detail = res.data;
  const request = useMemo(() => (detail && turn !== null ? requestModel(detail, turn) : null), [detail, turn]);
  const highlight = request && selected === null ? request.runs : null;
  const pickRun = (n) => { setTurn(null); setSelected(n === selected ? null : n); };
  const pickTurn = (i) => { setSelected(null); setTurn(i === turn ? null : i); };
  const zoomOn = (what) => setFocusOn(passageOf(detail, what));
  const runMark = (r, runs) => thing('run', `${sessionKey}/${r.n}`, () => runThing(r, { session: sessionKey, runs, picked: r.n === selected, open: () => pickRun(r.n), zoom: () => { setTurn(null); setSelected(r.n); zoomOn({ run: r.n }); } }));
  const askMark = (i) => thing('ask', `${sessionKey}/${i}`, () => { const q = requestModel(detail, i); return q && askThing(q, { session: sessionKey, picked: i === turn, open: () => pickTurn(i), zoom: () => { setSelected(null); setTurn(i); zoomOn({ turn: i }); } }); });
  const row = detail ? sessionRowModel(detail) : null;
  const run = useMemo(() => {
    if (!detail || selected === null) return null;
    return traceLayout(detail).runs.find((r) => r.n === selected) || null;
  }, [detail, selected]);
  const notes = ((res.env && res.env.notes) || []).filter((n) => !/^Sample data/.test(n));
  if (!parsed) return null;
  if (res.status === 'loading' && !detail) return html`<div class="wk-detail"><${Skeleton} lines=${8} /></div>`;
  if (res.status === 'error' && !detail) return html`<div class="wk-detail"><${ErrorState} error=${res.error} onRetry=${res.reload} what="this session" /></div>`;
  if (!detail) return null;
  return html`<div class="wk-detail">
    <header class="wk-detail-head">
      <div>
        <h3 class="wk-detail-title">${row.leadLabel} <span class="faint">in</span> ${row.toolLabel}</h3>
        <p class="small muted">${fmtDayTime(detail.started)} · ${row.spanText} · ${plural(detail.turns || 0, 'request')} · ${plural(detail.handoffs, 'hand-off')}${detail.loops ? ` · ${plural(detail.loops, 'review loop')}` : ''}</p>
      </div>
      <code class="wk-detail-id faint" title="Session id">${detail.id}</code>
    </header>
    ${notes.length ? html`<ul class="wk-notes small muted">${notes.map((n) => html`<li key=${n}>${plainNote(n)}</li>`)}</ul>` : null}
    <${WorkTrace} key=${sessionKey} detail=${detail} zoomable=${true} selected=${selected} highlight=${highlight} onSelect=${pickRun} turn=${turn} onTurn=${pickTurn} focusOn=${focusOn} runMark=${runMark} askMark=${askMark} />
    <div class="wk-detail-grid">
      <section class="wk-run-panel" aria-label="What you picked">${request
        ? html`<${RequestDetail} request=${request} messages=${parsed.tool !== 'kiro'} onZoom=${() => zoomOn({ turn })} />`
        : html`<${RunDetail} run=${run} onZoom=${() => zoomOn({ run: selected })} />`}</section>
      <${Messages} key=${sessionKey} tool=${parsed.tool} id=${parsed.id} selected=${selected} askedAt=${request ? request.ts : null} onSelect=${pickRun} />
    </div>
  </div>`;
}
/** <WorkView query /> the Team › Work tab. Filters live in the address: days, src (tool), session. */
export function WorkView({ query = {} }) {
  const days = DAYS.includes(Number(query.days)) ? Number(query.days) : 30;
  const src = ['claude-code', 'copilot', 'kiro'].includes(query.src) ? query.src : 'all';
  const res = useResource(`/api/agents/work?days=${days}${src !== 'all' ? `&tool=${src}` : ''}`);
  const m = res.env ? workModel(res.env) : null;
  const set = (patch) => replaceQuery('team', { view: 'work', days: days === 30 ? undefined : days, src: src === 'all' ? undefined : src, session: query.session, ...patch });
  const current = m && (m.sessions.find((s) => s.key === query.session) ? query.session : (m.sessions[0] && m.sessions[0].key)) || null;
  const toolOptions = m && m.tools.length > 1 ? [{ value: 'all', label: 'All tools' }, ...m.tools.map((t) => ({ value: t, label: harnessLabel(t) }))] : null;

  if (res.status === 'loading' && !res.env) return html`<div class="tm-stack" aria-busy="true"><div class="card"><div class="card-pad"><${Skeleton} lines=${4} /></div></div><div class="card"><div class="card-pad"><${Skeleton} lines=${10} /></div></div></div>`;
  if (res.status === 'error' && !res.env) return html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="the agents' work" />`;
  if (!m) return null;
  return html`<div class="tm-stack wk">
    <div class="wk-bar">
      <p class="muted small wk-lede">How your agents shared the work: who handed what to whom, how long each took and how it came back. From your session files on this computer${m.generated ? `, read ${relTime(m.generated)}` : ''}.</p>
      <div class="wk-filters">
        ${toolOptions ? html`<${Segmented} size="sm" label="Tool" value=${src} onChange=${(v) => set({ src: v === 'all' ? undefined : v, session: undefined })} options=${toolOptions} />` : null}
        <${Segmented} size="sm" label="Period" value=${String(days)} onChange=${(v) => set({ days: v === '30' ? undefined : Number(v), session: undefined })} options=${DAYS.map((d) => ({ value: String(d), label: `${d} days` }))} />
        <${Button} size="sm" icon="refresh" onClick=${collect}>Read sessions again…</${Button}>
      </div>
    </div>
    ${m.empty ? html`<${EmptyState} icon="team" stones=${2} title=${m.noSummary ? 'Your sessions have not been read yet' : `No hand-offs in the last ${days} days`}
      body=${m.noSummary
        ? 'Cairn reads your Claude Code, Copilot and Kiro session files on this computer (names, times and counts) to show how the agents shared the work. It costs no credits.'
        : 'When the coordinator hands part of a request to a specialist, the run shows here with its trail. Ask for something that needs a plan, a change and a review to see it.'}
      action=${m.noSummary ? { label: 'Read my sessions…', icon: 'play', onClick: collect } : undefined} />` : html`
      <${StatStrip} label="The work at a glance" items=${m.items} />
      <${Overview} m=${m} />
      <${Card} id="wk-explorer" title="Sessions" count=${m.sessions.length} flush>
        <div class="wk-explorer">
          <${SessionList} sessions=${m.sessions} current=${current} days=${days} onPick=${(key) => set({ session: key })} />
          ${current ? html`<${SessionDetail} key=${current} sessionKey=${current} />` : null}
        </div>
      </${Card}>`}
  </div>`;
}
