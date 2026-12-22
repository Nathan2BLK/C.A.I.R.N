// Improve, above the inbox: what Cairn found that no one drafted yet, and the coach's chat that drafts it,
// on this page. Nothing is written until the person accepts a proposal in the inbox below.
import { html, useEffect, useMemo, useRef, useState } from '../vendor/preact-htm.mjs';
import { useStore, invalidate } from '../lib/hooks.mjs';
import { settings, workspacePrefs } from '../lib/settings.mjs';
import { href } from '../lib/router.mjs';
import { fmtPct, plural, relTime } from '../lib/format.mjs';
import { DRAFT_LIMIT, draftPrompt } from '../lib/model-improve.mjs';
import { useWorkspace } from './ws-live.mjs';
import { CoachChat, useCoachSession } from './create-coach.mjs';
import { DraftChips, useDraft } from './ws-draft.mjs';
import { MessageBox } from './ws-conversation.mjs';
import { Badge } from './badge.mjs';
import { Button, CopyButton } from './controls.mjs';
import { Card } from './card.mjs';
import { Icon } from './icons.mjs';
import { Notice } from './page.mjs';

const STATE = {
  waiting: ['attention', 'Draft waiting'],
  accepted: ['ok', 'Fix accepted'],
  rejected: ['neutral', 'You rejected a draft'],
  reverted: ['neutral', 'Draft reverted'],
};

function Check({ c, onDraft, onReview }) {
  const [tone, word] = STATE[c.state] || [];
  return html`<li class=${`im-check state-${c.state}`}>
    <span class="im-check-rate num">${c.rate === null ? '–' : fmtPct(c.rate)}</span>
    <div class="im-check-text">
      <p class="im-check-title">${c.title}</p>
      <p class="faint small">Followed ${c.pass} of ${plural(c.total, 'time')}${c.sessions !== null ? ` in ${plural(c.sessions, 'session')}` : ''}. ${c.proves}</p>
    </div>
    <div class="im-check-act">
      ${word ? html`<${Badge} tone=${tone}>${word}</${Badge}>` : null}
      ${c.state === 'waiting' ? html`<a class="btn btn-ghost btn-sm" href=${href('improvements', c.proposalId)} onClick=${onReview}><span>Review</span><${Icon} name="arrowRight" size=${14} /></a>`
        : html`<${Button} size="sm" variant=${c.state === 'new' ? 'secondary' : 'ghost'} icon="spark" onClick=${() => onDraft([c])}>${c.state === 'new' ? 'Draft a fix' : 'Draft again'}</${Button}>`}
    </div>
  </li>`;
}

function Composer({ checks, tools, prefs, onStarted, onCancel }) {
  const draft = useDraft({ tools, seed: { level: 'ask', text: 'Draft the smallest fix for each.' }, prefs, onStarted, fixed: { agent: true, compare: false },
    wrap: (text) => draftPrompt(checks, text) });
  return html`<div class="im-compose">
    <p class="small">The coach reads ${checks.length === 1 ? html`“${checks[0].title}”` : plural(checks.length, 'check')} and records a draft for you to accept or reject. This uses your AI tool's credits.</p>
    <${MessageBox} id="im-ask-text" label="Anything the coach should know?" value=${draft.text} onInput=${draft.setText} onSend=${draft.start}
      sendKey=${prefs.sendKey} placeholder="Anything the coach should know?" disabled=${!tools.length}
      primary=${{ label: 'Ask the coach', icon: 'spark', busy: draft.starting, disabled: !draft.can }}
      chips=${tools.length ? html`<${DraftChips} draft=${draft} prefs=${{ ...prefs, chips: ['tool', 'model'] }} />` : null} />
    ${!tools.length ? html`<${Notice} tone="info">The coach talks here once an AI tool has Cairn's agents (Setup installs them). Until then, copy the request for your AI tool.
      ${' '}<${CopyButton} text=${draftPrompt(checks, draft.text)} label="Copy for my AI tool" size="sm" /></${Notice}>` : null}
    ${draft.startErr ? html`<${Notice} tone="error">${draft.startErr}</${Notice}>` : null}
    ${tools.length && draft.missing ? html`<${Notice} tone="info">${draft.missing}</${Notice}>` : null}
    <div><${Button} size="sm" variant="ghost" onClick=${onCancel}>Not now</${Button}></div>
  </div>`;
}

/** <FoundPanel model={improveModel(audit, proposals)} onCheck={run the checks and the audit again} onReview={bring the open draft into view} /> */
export function FoundPanel({ model, onCheck, onReview }) {
  const ws = useWorkspace();
  const prefs = useStore(settings, workspacePrefs);
  const [coach, setCoach] = useCoachSession('cairn.improve.coach');
  const [asking, setAsking] = useState(null); // the checks to draft, while the request is open
  const tools = useMemo(() => (ws.data?.tools || []).filter((t) => t.found && !t.ignored && t.defaultAgent), [ws.data]);
  const refresh = () => invalidate('/api/proposals');
  // The chat opens under the list: bring it into view when a request starts it, not on a later visit.
  const chat = useRef(null);
  const started = useRef(false);
  useEffect(() => { if (coach && started.current) { started.current = false; chat.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } }, [coach]);
  const { checks, draftable } = model;
  const ask = (list) => { setCoach(null); setAsking(list.slice(0, DRAFT_LIMIT)); };
  return html`<div class="im-found">
    <${Card} title="What Cairn found" actions=${draftable.length > 1 && !asking && !coach
      ? html`<${Button} variant="primary" size="sm" icon="spark" onClick=${() => ask(draftable)}>Draft ${draftable.length > DRAFT_LIMIT ? `the ${DRAFT_LIMIT} weakest` : `all ${draftable.length}`}</${Button}>` : null}>
      <p class="faint small">Audit ${relTime(model.generated)}, over the last ${model.days} days. A fix is drafted only when you ask.</p>
      ${model.checksNotRun ? html`<${Notice} tone="info">The behaviour checks have no result yet. <button type="button" class="link-btn" onClick=${onCheck}>Run them now</button>: they read your recorded sessions and cost no credits.</${Notice}>` : null}
      ${checks.length ? html`<ul class="im-checks">${checks.map((c) => html`<${Check} c=${c} key=${c.findingId} onDraft=${ask} onReview=${onReview} />`)}</ul>`
        : model.checksNotRun ? null : html`<p class="im-clean"><${Icon} name="check" size=${14} /><span>No behaviour check is failing, so there is nothing for the coach to draft.</span></p>`}
      ${model.elsewhere.length ? html`<ul class="im-else" aria-label="Fixed elsewhere">
        ${model.elsewhere.map((x) => html`<li key=${x.id}><${Icon} name=${x.icon} size=${14} /><span>${x.text}</span><a class="card-link" href=${href(...x.to)}>${x.label}<${Icon} name="arrowRight" size=${12} /></a></li>`)}
      </ul>` : null}
      ${asking && !coach ? html`<${Composer} key=${asking.map((c) => c.findingId).join()} checks=${asking} tools=${tools} prefs=${prefs}
        onStarted=${(session) => { if (session?.id) { started.current = true; setCoach(session.id); setAsking(null); } }} onCancel=${() => setAsking(null)} />` : null}
    </${Card}>
    ${coach ? html`<div ref=${chat}><${CoachChat} id=${coach} tools=${ws.data?.tools || []} prefs=${prefs} onClose=${() => { setCoach(null); refresh(); }} onTurnEnd=${refresh} /></div>` : null}
  </div>`;
}
