// Team › Create, with the coach, on the page: one box to say what you need, then the coach's chat right here
// (no folder to choose, no screen to leave). The chat is a Workspace session like any other: it shows in
// Workspace too, asks before it runs a command, and what it saves appears in "What you made" beside it.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { aiPrompt, coachAsk, improvePrompt, suggestKind, CREATE_EXAMPLES } from '../lib/model-author.mjs';
import { stateMeta, toolName } from '../lib/model-workspace.mjs';
import { DETAILS, nextDetail } from '../lib/workspace-prefs.mjs';
import { updateWorkspacePrefs } from '../lib/settings.mjs';
import { putBack } from '../lib/unsent.mjs';
import { Badge } from './badge.mjs';
import { Button, CopyButton, Segmented } from './controls.mjs';
import { ErrorState, Skeleton } from './states.mjs';
import { Icon } from './icons.mjs';
import { Notice } from './page.mjs';
import { Chip, Choices } from './ws-controls.mjs';
import { Conversation, MessageBox, PlanLine } from './ws-conversation.mjs';
import { DraftChips, SessionChips, useDraft } from './ws-draft.mjs';
import { useSession, useSessionActions } from './ws-live.mjs';

const KEY = 'cairn.create.coach';
const read = (key) => { try { return sessionStorage.getItem(key) || null; } catch { return null; } };

/** The coach's chat of this page, kept while the app stays open, so a visit to another screen does not lose it. */
export function useCoachSession(key = KEY) {
  const [id, setId] = useState(() => read(key));
  const set = (next) => {
    try { if (next) sessionStorage.setItem(key, next); else sessionStorage.removeItem(key); } catch { /* storage off: this visit only */ }
    setId(next || null);
  };
  return [id, set];
}

const ANY_KIND = { value: '', label: 'The coach decides', hint: 'It asks what it needs and picks with you.' };

/**
 * <AskBox kinds tools prefs about onStarted onForm onAbout />  `kinds`: what can be made, a new brain included.
 * The first thing on Team › Create. `about`: something the person made, to improve instead of creating.
 * `onForm(kind | null, text)`: the person prefers the form.
 */
export function AskBox({ kinds, tools, prefs, about = null, onStarted, onForm, onAbout }) {
  const [kind, setKind] = useState('');
  const input = useRef(null);
  const draft = useDraft({ tools, seed: { level: 'ask' }, prefs, onStarted, fixed: { agent: true, compare: false },
    wrap: (text) => (about ? improvePrompt(about, text) : aiPrompt(text, kind || null)) });
  useEffect(() => { if (about) input.current?.focus(); }, [about?.name]);
  const guess = kind || about ? null : suggestKind(draft.text, kinds);
  const formKind = kind || guess?.kind || null;
  const label = (id) => kinds.find((k) => k.id === id)?.label || id;
  const said = draft.text.trim();
  const kindOptions = [ANY_KIND, ...kinds.map((k) => ({ value: k.id, label: k.label, hint: k.what }))];
  const chips = html`
    ${about ? null : html`<${Chip} label="What to make" icon="pack" quiet value=${kind ? label(kind) : ANY_KIND.label} wide hint="Leave it to the coach when you are not sure.">
      ${(close) => html`<${Choices} value=${kind} options=${kindOptions} onPick=${(v) => { setKind(v); close(); }} />`}
    </${Chip}>`}
    ${tools.length ? html`<${DraftChips} draft=${draft} prefs=${{ ...prefs, chips: ['tool', 'model'] }} />` : null}`;
  return html`<section class="cr-ask" aria-labelledby="cr-ask-h">
    <h2 id="cr-ask-h" class="cr-ask-title">${about ? html`Improve <code>${about.name}</code> with the coach` : 'What do you need?'}</h2>
    <p class="cr-ask-lede">${about
      ? 'Say what should be better. The coach reads it, proposes the change and runs the same checks as the form. Nothing is saved before you say yes.'
      : 'Say it in your own words. The coach asks what it needs, picks what fits (a skill, an agent, a rule, a brain template, a pack…), writes it with you and runs Cairn\'s checks. Nothing is saved before you say yes.'}</p>
    <${MessageBox} large id="cr-ask-text" inputRef=${input} label=${about ? 'What should be better?' : 'What do you need?'} value=${draft.text} onInput=${draft.setText} onSend=${draft.start}
      sendKey=${prefs.sendKey} placeholder=${about ? 'For example: shorter, and it should also check the indexes' : 'For example: someone who reviews my SQL before I run it'}
      primary=${{ label: about ? 'Improve it with the coach' : 'Build it with the coach', icon: 'spark', busy: draft.starting, disabled: !draft.can || !tools.length }} chips=${chips} />
    ${!tools.length ? html`<${Notice} tone="info">The coach talks here once an AI tool has Cairn's agents (Setup installs them). Until then, copy the request for your AI tool, or use the form below.
      ${' '}<${CopyButton} text=${about ? improvePrompt(about, said) : aiPrompt(said, kind || null)} label="Copy for my AI tool" size="sm" /></${Notice}>` : null}
    ${draft.startErr ? html`<${Notice} tone="error">${draft.startErr}</${Notice}>` : null}
    ${tools.length && draft.missing ? html`<${Notice} tone="info">${draft.missing}</${Notice}>` : null}
    <div class="cr-ask-foot">
      ${about
        ? html`<${Button} variant="ghost" size="sm" icon="undo" onClick=${() => onAbout(null)}>Create something new instead</${Button}>`
        : html`${guess ? html`<p class="cr-ask-guess" aria-live="polite"><${Icon} name="info" size=${13} /><span>This reads like ${/^[aeiou]/i.test(label(guess.kind)) ? 'an' : 'a'} <strong>${label(guess.kind).toLowerCase()}</strong>: ${guess.why}. The coach will confirm with you.</span></p>` : null}
          ${!said ? html`<p class="cr-ask-examples">Try: ${CREATE_EXAMPLES.map((example) => html`<button key=${example} type="button" class="link-btn" onClick=${() => { draft.setText(example); input.current?.focus(); }}>${example}</button>`)}</p>` : null}
          <${Button} variant="ghost" size="sm" icon="edit" onClick=${() => onForm(formKind, said)}>${formKind === 'brain' ? 'Add a brain myself' : formKind ? `Fill in the ${label(formKind).toLowerCase()} form myself` : 'Fill in a form myself'}</${Button}>`}
    </div>
  </section>`;
}

/**
 * <CoachChat id tools prefs onClose onTurnEnd />
 * The coach's chat on the page. `onTurnEnd` runs each time the coach hands the turn back (the list of what you
 * made is read again then). `onClose` leaves the chat (it stays in Workspace).
 */
export function CoachChat({ id, tools, prefs, onClose, onTurnEnd }) {
  const { state, summary, status, error, live, reload } = useSession(id);
  const { act, busy } = useSessionActions(id, { reload, onForgotten: onClose });
  const [text, setText] = useState('');
  const turn = state ? `${state.turn}:${state.turnOpen}:${state.status}` : '';
  useEffect(() => { if (state && !state.turnOpen) onTurnEnd && onTurnEnd(); }, [turn]);
  if (status === 'loading') return html`<section class="cr-chat card"><div class="cr-chat-pad"><${Skeleton} lines=${6} block /></div></section>`;
  if (status === 'error' || !state) {
    return html`<section class="cr-chat card"><div class="cr-chat-pad">
      <${ErrorState} error=${error} onRetry=${reload} what="the chat with the coach" />
      <${Button} icon="plus" onClick=${onClose}>Start again</${Button}>
    </div></section>`;
  }
  const meta = stateMeta(state.status);
  const tool = tools.find((t) => t.id === state.tool);
  const working = state.status === 'working' || state.status === 'needs-you';
  const can = live || summary?.canContinue;
  const send = async () => {
    const value = text.trim();
    if (!value || !can) return;
    setText('');
    if (!(await act(live ? 'prompt' : 'continue', { text: value }, 'Send'))) setText((now) => putBack(value, now));
  };
  return html`<section class="cr-chat card" aria-labelledby="cr-chat-h">
    <header class="cr-chat-head">
      <span class="cr-chat-mark" aria-hidden="true"><${Icon} name="spark" size=${16} /></span>
      <div class="cr-chat-text">
        <h2 id="cr-chat-h" class="cr-title">With the coach</h2>
        <p class="ws-bar-meta"><${Badge} tone=${meta.tone}>${meta.word}</${Badge}><span>${toolName(state.tool)}</span><span>No folder</span></p>
      </div>
      <${Segmented} size="sm" label="How much of the coach's work you see (Ctrl O)" value=${prefs.detail}
        options=${DETAILS.map((d) => ({ value: d.value, label: d.label, title: d.hint }))} onChange=${(detail) => updateWorkspacePrefs({ detail })} />
      <a class="btn btn-ghost btn-sm" href=${`#/workspace/${encodeURIComponent(id)}`} title="The same chat, with the agents, files and usage beside it"><${Icon} name="terminal" size=${14} /><span>Open in Workspace</span></a>
      <${Button} variant="ghost" size="sm" icon="plus" onClick=${onClose} title="This chat stays in Workspace">New request</${Button}>
    </header>
    <div class="cr-chat-body" onKeyDown=${(e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); updateWorkspacePrefs((p) => ({ ...p, detail: nextDetail(p.detail) })); } }}>
      <${Conversation} state=${state} live=${live} prefs=${{ ...prefs, width: 'full' }} busy=${busy} userText=${coachAsk}
        onAnswer=${(request, option, label) => act('answer', { request, option }, label)} />
      <div class="ws-foot" data-width="full">
        <${PlanLine} plan=${state.plan} />
        <${MessageBox} id="cr-chat-text" value=${text} onInput=${setText} onSend=${send} onStop=${() => act('interrupt', {}, 'Stop')} sendKey=${prefs.sendKey}
          placeholder=${!can ? 'This chat has ended. Start a new request.' : working ? 'Write the next message; it is sent when the coach finishes this turn.' : 'Answer the coach…'}
          disabled=${!can} working=${working} queued=${summary?.queued ?? 0}
          primary=${{ busy: busy === 'prompt' || busy === 'continue', stopping: busy === 'interrupt', label: live ? null : 'Continue' }}
          chips=${html`<${SessionChips} state=${state} tool=${tool} live=${live} prefs=${{ ...prefs, chips: ['model', 'approvals'] }} onChange=${(change, label) => act('settings', change, label)} />`} />
      </div>
    </div>
  </section>`;
}
