// The conversation of a Workspace session, at the level of detail the person chose (lib/model-workspace.mjs,
// conversationBlocks): your messages, the agent's answers as formatted text, the work in between as one line you
// can open (or every step, or every step with what it returned), a question for you as the one blaze card.
// And the message box under it. Shared by the Workspace screen and Team › Create.
import { html, useEffect, useLayoutEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { askedInput, conversationBlocks, KIND_ICON, KIND_WORD, outcomeWords, relPath, toolName, workTime } from '../lib/model-workspace.mjs';
import { fmtDurationMs, fmtTime, plural } from '../lib/format.mjs';
import { useNow } from '../lib/hooks.mjs';
import { messageStart, sendGate, tooLongNote } from '../lib/unsent.mjs';
import { Button } from './controls.mjs';
import { Notice } from './page.mjs';
import { Icon, Waymark } from './icons.mjs';
import { Markdown } from './brain-markdown.mjs';
import { AgentFace } from './agent-face.mjs';
import { RiskLine } from './ws-autonomy.mjs';
import { friendlyAgentName } from '../lib/agent-face.mjs';
import { ProofCard, useProofs, withProofs } from './ws-proof.mjs';

const STATUS_WAYMARK = { completed: 'ok', failed: 'problem', in_progress: 'info', pending: 'pending', cancelled: 'pending' };

function agentName(state, id) {
  return id ? state.agents.find((a) => a.id === id)?.name ?? null : null;
}

/** One step inside a work block: a line; open, it shows what the step ran and what came back. */
function Step({ item, state, open, onToggle, faces = 'faces', again = false }) {
  const by = agentName(state, item.agent);
  const agent = by ? state.agents.find((a) => a.id === item.agent) : null;
  const who = by ? html`<span class=${again && faces !== 'none' ? 'wsc-by is-again' : 'wsc-by'} title=${by}>${again ? null : html`<${AgentFace} name=${by} status=${agent?.status} look=${faces} size=${16} quiet />`}${faces === 'none' ? by : friendlyAgentName(by)}</span>` : null;
  if (item.kind === 'tool') {
    const running = item.status === 'pending' || item.status === 'in_progress';
    return html`<li class=${`wsc-step is-tool is-${item.status} ${by ? 'is-sub' : ''}`}>
      <button type="button" class="wsc-step-line" aria-expanded=${String(open)} onClick=${onToggle}>
        <span class="wsc-stone" data-kind=${item.toolKind} aria-hidden="true"></span>
        <${Icon} name=${KIND_ICON[item.toolKind] || 'dot'} size=${14} />
        ${who}<span class="wsc-step-title">${item.title}</span>
        ${item.spawns ? html`<span class="tag">${item.spawns}</span>` : null}
        <span class="wsc-step-state">${running ? html`<span class="wsc-pulse" aria-hidden="true"></span>running` : item.status === 'failed' ? html`<${Waymark} kind="problem" size=${12} />failed` : item.status === 'cancelled' ? 'stopped' : KIND_WORD[item.toolKind] || 'Tool'}</span>
      </button>
      ${open ? html`<div class="wsc-step-body">
        ${item.detail ? html`<p class="wsc-step-detail">${item.detail}</p>` : null}
        ${item.locations?.length ? html`<p class="wsc-step-detail code">${item.locations.map((p) => relPath(state.cwd, p)).join(', ')}</p>` : null}
        ${item.output ? html`<pre class="ws-output">${item.output}</pre>` : html`<p class="wsc-step-detail">${item.status === 'completed' ? 'No output.' : 'No result yet.'}</p>`}
      </div>` : null}
    </li>`;
  }
  if (item.kind === 'thought') {
    return html`<li class=${`wsc-step is-thought ${by ? 'is-sub' : ''}`}>
      <button type="button" class="wsc-step-line" aria-expanded=${String(open)} onClick=${onToggle}>
        <span class="wsc-stone is-soft" aria-hidden="true"></span><${Icon} name="spark" size=${14} />
        ${who}<span class="wsc-step-title">Thinking${item.streaming ? '…' : ''}</span>
      </button>
      ${open ? html`<div class="wsc-step-body"><p class="wsc-thought">${item.text}</p></div>` : null}
    </li>`;
  }
  if (item.kind === 'assistant') {
    const first = String(item.text || '').trim().split('\n')[0].slice(0, 140);
    return html`<li class="wsc-step is-said is-sub">
      <button type="button" class="wsc-step-line" aria-expanded=${String(open)} onClick=${onToggle}>
        <span class="wsc-stone is-soft" aria-hidden="true"></span><${Icon} name="team" size=${14} />
        ${who}<span class="wsc-step-title">${open ? 'reported back' : first || 'reported back'}</span>
      </button>
      ${open ? html`<div class="wsc-step-body"><${Markdown} text=${item.text} topLevel=${4} className="wsc-md" /></div>` : null}
    </li>`;
  }
  if (item.kind === 'permission') {
    return html`<li class="wsc-step is-asked">
      <div class="wsc-step-line is-static">
        <span class="wsc-stone is-soft" aria-hidden="true"></span><${Waymark} kind=${item.outcome === 'allowed' ? 'ok' : 'pending'} size=${12} />
        <span class="wsc-step-title">${item.title}</span>
        <span class="wsc-step-state">${outcomeWords(item, state.tool)}${item.resolvedAt ? `, ${fmtTime(item.resolvedAt)}` : ''}</span>
      </div>
    </li>`;
  }
  return html`<li class="wsc-step is-note"><div class="wsc-step-line is-static"><span class="wsc-stone is-soft" aria-hidden="true"></span><${Icon} name="info" size=${14} /><span class="wsc-step-title">${item.text}</span></div></li>`;
}

/** A run of steps: one line that says what was done, open or closed. */
function WorkBlock({ block, state, detail, open, onToggle, now, faces = 'faces' }) {
  const [openSteps, setOpenSteps] = useState(() => new Set());
  const allOpen = detail === 'everything';
  const toggleStep = (id) => setOpenSteps((set) => { const next = new Set(set); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const { summary } = block;
  const started = block.items[0]?.at ? Date.parse(block.items[0].at) : null;
  const time = block.running && started ? fmtDurationMs(Math.max(0, now.getTime() - started)) : workTime(summary.ms);
  return html`<li class=${`wsc-work ${open ? 'is-open' : ''} ${block.running ? 'is-running' : ''}`}>
    <button type="button" class="wsc-work-line" aria-expanded=${String(open)} onClick=${onToggle}>
      <${Icon} name=${open ? 'chevronDown' : 'chevronRight'} size=${14} />
      <span class="wsc-work-text">${block.running ? html`<span class="wsc-pulse" aria-hidden="true"></span>` : null}${block.running && block.now && !open ? block.now : summary.text}</span>
      ${summary.failed ? html`<span class="wsc-work-failed"><${Waymark} kind="problem" size=${12} />${summary.failed} failed</span>` : null}
      ${time ? html`<span class="wsc-work-time">${time}</span>` : null}
    </button>
    ${open ? html`<ol class="wsc-steps">
      ${block.items.map((item, i) => html`<${Step} faces=${faces} again=${i > 0 && !!item.agent && block.items[i - 1].agent === item.agent} key=${item.id} item=${item} state=${state} open=${allOpen ? !openSteps.has(item.id) : openSteps.has(item.id)} onToggle=${() => toggleStep(item.id)} />`)}
    </ol>` : null}
  </li>`;
}

/** A question from the tool: the one blaze card of the screen, with the tool's own answers. */
export function AskCard({ item, state, onAnswer, busy, faces = 'faces' }) {
  const asker = agentName(state, item.agent) || state.agents[0]?.name || toolName(state.tool);
  return html`<li class="wsc-ask" role="alert">
    <div class="wsc-ask-head">
      ${faces === 'none' ? html`<${Waymark} kind="needs" size=${14} />` : html`<${AgentFace} name=${asker} asking look=${faces} size=${24} lead=${!item.agent} />`}
      <span><strong>${item.agent && faces !== 'none' ? `${friendlyAgentName(asker)} asks` : `${toolName(state.tool)} asks`}:</strong> ${item.title}</span>
    </div>
    <${RiskLine} item=${item} />
    ${item.command ? html`<pre class="ws-output">${askedInput(item.command)}</pre>` : null}
    ${item.detail ? html`<pre class="ws-output">${item.detail}</pre>` : null}
    ${item.agentNote ? html`<p class="wsc-step-detail">Written by the agent: “${item.agentNote}”</p>` : null}
    <div class="wsc-ask-options">
      ${item.options.map((o) => html`<${Button} key=${o.id} size="sm" variant=${o.kind.startsWith('allow') ? (o.kind === 'allow_once' ? 'primary' : 'secondary') : 'ghost'}
        busy=${busy === 'answer'} onClick=${() => onAnswer(item.requestId, o.id, o.label)}>${o.label}</${Button}>`)}
    </div>
  </li>`;
}

/**
 * <Conversation state live prefs onAnswer busy />: the session as blocks. `prefs` gives the detail level, the
 * look (chat or trail), the width and the density. Work blocks follow the detail level until the person opens or
 * closes one by hand; changing the level resets that.
 */
export function Conversation({ state, live, prefs, onAnswer, busy, empty = null, userText = (text) => text }) {
  // After the last block of a finished turn: what the agent said, set against what the session shows.
  const blocks = withProofs(conversationBlocks(state, { detail: prefs.detail, thinking: prefs.thinking }), useProofs(state));
  const [byHand, setByHand] = useState(() => new Map());
  useEffect(() => { setByHand(new Map()); }, [prefs.detail]);
  const now = useNow(state.status === 'working' ? 1000 : 60000);
  const box = useRef(null);
  const stick = useRef(true);
  const [away, setAway] = useState(false);
  const count = state.items.length;
  const lastText = state.items[count - 1]?.text?.length ?? 0;
  // Following the newest line jumps, never glides, and before the page is painted: the scroll events of a glide
  // (or of a longer list) read as the person having scrolled away, and the conversation stopped following.
  const follow = () => { const el = box.current; if (el && stick.current) el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }); };
  useLayoutEffect(follow, [count, lastText, state.status, prefs.detail]);
  // The box gets shorter when the message grows or the window does: the last line stays in view.
  useLayoutEffect(() => {
    if (!box.current || typeof ResizeObserver !== 'function') return undefined;
    const watch = new ResizeObserver(follow);
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);
  const onScroll = (e) => {
    const el = e.currentTarget;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (away === stick.current) setAway(!stick.current);
  };
  const toLatest = () => { stick.current = true; follow(); setAway(false); };
  const isOpen = (block) => (byHand.has(block.id) ? byHand.get(block.id) : prefs.detail !== 'essentials');
  const toggle = (block) => setByHand((map) => new Map(map).set(block.id, !isOpen(block)));
  const last = blocks[blocks.length - 1];
  const waiting = state.status === 'working' && !(last && last.type === 'work' && last.running) && !(last && last.type === 'answer' && last.item.streaming);
  const turnStart = state.turnStartedAt ? Date.parse(state.turnStartedAt) : null;

  return html`<div class="wsc" data-look=${prefs.look} data-width=${prefs.width} data-density=${prefs.density}>
    <div class="wsc-scroll" ref=${box} onScroll=${onScroll}>
      <ol class="wsc-list" aria-live="polite" aria-relevant="additions">
        ${!blocks.length && empty ? html`<li class="wsc-empty">${empty}</li>` : null}
        ${blocks.map((block) => {
          if (block.type === 'user') return html`<li key=${block.id} class="wsc-user"><${YourMessage} text=${userText(block.item.text)} /></li>`;
          if (block.type === 'answer') return html`<li key=${block.id} class=${`wsc-answer ${block.item.streaming ? 'is-streaming' : ''}`}><${Markdown} text=${block.item.text} topLevel=${3} className="wsc-md" /></li>`;
          if (block.type === 'work') return html`<${WorkBlock} faces=${prefs.faces} key=${block.id} block=${block} state=${state} detail=${prefs.detail} open=${isOpen(block)} onToggle=${() => toggle(block)} now=${now} />`;
          if (block.type === 'proof') return html`<${ProofCard} key=${block.id} proof=${block.proof} openAll=${prefs.detail === 'everything'} />`;
          if (block.type === 'ask') return html`<${AskCard} faces=${prefs.faces} key=${block.id} item=${block.item} state=${state} onAnswer=${onAnswer} busy=${busy} />`;
          const tone = block.item.level === 'error' ? 'error' : 'warn';
          return html`<li key=${block.id} class="wsc-notice"><${Notice} tone=${tone}>${block.item.text}</${Notice}></li>`;
        })}
        ${waiting ? html`<li class="wsc-waiting" aria-label="The agent is working">${prefs.faces === 'faces' ? html`<${AgentFace} name=${state.agents[0]?.name} status="working" lead look="faces" size=${20} />` : html`<span class="wsc-pulse" aria-hidden="true"></span>`}
          <span>Working${turnStart ? html`, ${fmtDurationMs(Math.max(0, now.getTime() - turnStart))}` : '…'}</span></li>` : null}
      </ol>
    </div>
    ${away ? html`<button type="button" class="wsc-latest" onClick=${toLatest}><${Icon} name="arrowDown" size=${14} /><span>Latest</span></button>` : null}
  </div>`;
}

/** The plan as one line above the message box: where it is, and the whole list on request. */
export function PlanLine({ plan = [] }) {
  if (!plan.length) return null;
  const done = plan.filter((p) => p.status === 'completed').length;
  const current = plan.find((p) => p.status === 'in_progress') || plan.find((p) => p.status !== 'completed');
  return html`<details class="ws-planline">
    <summary><${Icon} name="layout" size=${14} /><span class="ws-planline-count">Plan, ${done} of ${plan.length} done</span>
      ${current ? html`<span class="ws-planline-now">${current.text}</span>` : html`<span class="ws-planline-now">All done</span>`}
      <${Icon} name="chevronDown" size=${12} /></summary>
    <${PlanList} plan=${plan} />
  </details>`;
}

export function PlanList({ plan = [] }) {
  return html`<ol class="ws-plan-list">
    ${plan.map((entry, i) => html`<li key=${i} class=${`is-${entry.status}`}>
      <${Waymark} kind=${entry.status === 'completed' ? 'ok' : entry.status === 'in_progress' ? 'info' : 'pending'} size=${12} />
      <span>${entry.text}</span>
    </li>`)}
  </ol>`;
}

/** What you wrote. A pasted log shows its beginning, and all of it when asked. */
function YourMessage({ text }) {
  const [all, setAll] = useState(false);
  const start = messageStart(text);
  return html`<div class="wsc-bubble"><span class="sr-only">You: </span>${all || start === null ? text : start}
    ${start === null ? null : html`<button type="button" class="link-btn wsc-bubble-more" aria-expanded=${all} onClick=${() => setAll(!all)}>${all ? 'Show less' : `Show all (${plural(String(text).split('\n').length, 'line')})`}</button>`}</div>`;
}

/**
 * The message box. Enter sends (or Ctrl Enter, the person's choice); Shift Enter is always a new line.
 * While the agent works the button stops it; text typed meanwhile is sent when the turn ends.
 * `chips`: the settings under the text. `primary`: { label, icon, disabled, busy } for the send button.
 */
export function MessageBox({ value, onInput, onSend, onStop = null, sendKey = 'enter', placeholder, disabled = false, working = false, queued = 0, chips = null, primary = {}, inputRef = null, large = false, note = null, id = 'ws-input', label = 'Message' }) {
  const hasText = Boolean(String(value).trim());
  const gate = useRef(null);
  if (!gate.current) gate.current = sendGate();
  const tooLong = tooLongNote(value);
  const send = () => (tooLong ? false : gate.current(value, onSend));
  const onKey = (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (sendKey === 'enter' ? (!e.shiftKey && !e.altKey) : mod) { e.preventDefault(); if (!e.repeat) send(); }
  };
  const rows = Math.min(12, Math.max(large ? 3 : 1, String(value).split('\n').length));
  const stopNow = working && !hasText && onStop;
  return html`<form class=${`ws-box ${large ? 'is-large' : ''} ${disabled ? 'is-disabled' : ''}`} onSubmit=${(e) => { e.preventDefault(); if (stopNow) onStop(); else send(); }}>
    <label class="sr-only" for=${id}>${label}</label>
    <textarea id=${id} ref=${inputRef} class="ws-box-input" rows=${rows} value=${value} placeholder=${placeholder} disabled=${disabled}
      onInput=${(e) => onInput(e.currentTarget.value)} onKeyDown=${onKey}></textarea>
    <div class="ws-box-bar">
      <div class="ws-chips" aria-label="Settings">${chips}</div>
      <span class=${`ws-box-note ${tooLong ? 'is-long' : ''}`} role=${tooLong ? 'alert' : undefined}>${tooLong ?? note ?? html`${queued ? `${plural(queued, 'message')} waiting for this turn to end. ` : ''}${sendKey === 'enter' ? '' : 'Ctrl Enter sends'}`}</span>
      ${stopNow
        ? html`<${Button} type="submit" variant="secondary" icon="close" busy=${primary.stopping}>Stop</${Button}>`
        : html`<${Button} type="submit" variant="primary" icon=${primary.icon || 'arrowUp'} busy=${primary.busy} disabled=${disabled || primary.disabled || !hasText || Boolean(tooLong)}>${primary.label || (working ? 'Queue' : 'Send')}</${Button}>`}
    </div>
  </form>`;
}
