// What fills this conversation, while it runs: a small gauge by the message box, one piece of advice above it when
// there is something to do, and the whole picture in the Usage tab. The rules are in lib/context-model.mjs; nothing
// changes until the person clicks, and a fresh start waits for their next message.
import { html, useState } from '../vendor/preact-htm.mjs';
import { contextAdvice, contextView } from '../lib/context-model.mjs';
import { toolName, usageModel } from '../lib/model-workspace.mjs';
import { fmtDurationMs, fmtTokens } from '../lib/format.mjs';
import { useNow } from '../lib/hooks.mjs';
import { Button } from './controls.mjs';
import { Icon } from './icons.mjs';

const pct = (value) => `${Math.round(value)}%`;
const usd = (n) => (n > 0 && n < 0.01 ? '< $0.01' : `$${n.toFixed(2)}`);
const toneOf = (view) => (view.percent === null ? '' : view.percent >= 92 ? 'tone-error' : view.percent >= 80 ? 'tone-warn' : '');
const leftWords = (left) => (left === 0 ? 'the next message may not fit' : `about ${left} more ${left === 1 ? 'message' : 'messages'} at this pace`);

/** The gauge next to the settings of the message box. Opens the Usage tab. */
export function ContextGauge({ state, onOpen }) {
  const view = contextView(state);
  if (view.percent === null) return null;
  const turn = 2 * Math.PI * 6;
  const hint = `${view.used ? `${fmtTokens(view.used)} tokens` : pct(view.percent)} of what this conversation can hold${view.left === null ? '' : `; ${leftWords(view.left)}`}. Open the details.`;
  return html`<button type="button" class=${`ws-gauge ${toneOf(view)}`} title=${hint} aria-label=${`Context ${pct(view.percent)} full. ${hint}`} onClick=${onOpen}>
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle class="ws-gauge-track" cx="8" cy="8" r="6" /><circle class="ws-gauge-fill" cx="8" cy="8" r="6" transform="rotate(-90 8 8)" stroke-dasharray=${`${(turn * view.percent) / 100} ${turn}`} /></svg>
    <span>${pct(view.percent)} full</span></button>`;
}

function Actions({ advice, onAction, busy }) {
  return advice.actions.map((action, i) => (action.id === 'packs'
    ? html`<a key=${action.id} class="btn btn-sm btn-ghost" href="#/packs">${action.label}</a>`
    : html`<${Button} key=${`${action.id}-${action.tool ?? action.value ?? ''}`} size="sm" variant=${i ? 'ghost' : 'secondary'} disabled=${Boolean(busy)} onClick=${() => onAction(action)}>${action.label}</${Button}>`));
}

/** One notice above the message box: the most urgent, until it is dismissed or no longer true. */
export function ContextNotice({ state, tool, others = [], onAction, busy }) {
  const now = useNow(30_000);
  const [hidden, setHidden] = useState([]);
  // Dismissed for this size: it comes back once the conversation has grown by a tenth of its room, or with its own key.
  const key = (advice) => advice.key ?? `${advice.id}:${Math.floor((contextView(state).percent ?? 0) / 10)}`;
  const advice = contextAdvice(state, { now: now.getTime(), toolName: tool?.name || toolName(state.tool), others }).find((a) => a.where === 'message' && !hidden.includes(key(a)));
  if (!advice) return null;
  return html`<div class=${`ws-advice tone-${advice.tone}`} role="status">
    <${Icon} name=${advice.id === 'cold' ? 'clock' : advice.id === 'stronger' ? 'improve' : advice.id === 'rounds' ? 'refresh' : 'usage'} size=${16} />
    <div class="ws-advice-text"><p class="ws-advice-title">${advice.title}</p><p>${advice.body}</p>
      <div class="ws-advice-actions"><${Actions} advice=${advice} onAction=${onAction} busy=${busy} />
        <${Button} size="sm" variant="ghost" onClick=${() => setHidden([...hidden, key(advice)])}>Not now</${Button}></div></div>
  </div>`;
}

/** The parts as one bar and a list; a part opens on its largest entries. */
function Parts({ view, name }) {
  if (!view.parts.length) return html`<p class="small ws-muted">${view.used ? `${name} gives the total only, and Cairn has not seen enough of the conversation to split it.` : `${name} gives a percentage only: no sizes, and no split.`}</p>`;
  let x = 0;
  const drawn = view.parts.map((part) => { const at = x; x += part.share * 100; return { ...part, at, width: Math.max(0, part.share * 100 - 0.6) }; });
  return html`<svg class="ws-parts-bar" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">
      ${drawn.map((part) => html`<rect key=${part.id} class=${`ws-part-${part.id}`} x=${part.at} width=${part.width} height="10" />`)}</svg>
    <ul class="ws-parts">${drawn.map((part) => html`<li key=${part.id}>
      ${part.items.length ? html`<details><summary title=${part.hint}><span class=${`ws-part-dot ws-part-${part.id}`} aria-hidden="true"></span><span class="ws-part-name">${part.label}</span><span class="ws-part-n">${fmtTokens(part.tokens)}</span></summary>
          <ul>${part.items.map((item) => html`<li key=${item.name}><span title=${item.name}>${item.name}</span><span class="ws-part-n">${fmtTokens(item.tokens)}</span></li>`)}
            ${part.more ? html`<li><span>${part.more.count} more</span><span class="ws-part-n">${fmtTokens(part.more.tokens)}</span></li>` : null}</ul></details>`
        : html`<div class="ws-part-row" title=${part.hint}><span class=${`ws-part-dot ws-part-${part.id}`} aria-hidden="true"></span><span class="ws-part-name">${part.label}</span><span class="ws-part-n">${fmtTokens(part.tokens)}</span></div>`}
    </li>`)}</ul>
    <p class="small ws-muted">${view.partsFrom === 'tool' ? view.exact ? `The total is counted; the split is ${name}'s own estimate.` : `The total and the split are ${name}'s own estimates, until its first answer.` : `The total is counted by ${name}. It does not say what fills it: the split is worked out by Cairn from the text it saw (about four characters a token).`}</p>`;
}

/** What each message cost, as bars: a jump is easier to see than a total. */
function TurnCosts({ cost }) {
  const rows = cost.turns.slice(-24);
  if (rows.length < 2) return null;
  const top = Math.max(...rows.map((row) => row.costUsd), 0.0001);
  return html`<div class="ws-turns"><h3 class="ws-side-head">Each message</h3>
    <svg viewBox=${`0 0 ${rows.length * 10} 32`} preserveAspectRatio="none" role="img" aria-label=${`Cost of the last ${rows.length} messages, from ${usd(Math.min(...rows.map((row) => row.costUsd)))} to ${usd(top)}`}>
      ${rows.map((row, i) => { const h = Math.max(1, (row.costUsd / top) * 32); return html`<rect key=${row.turn} x=${i * 10 + 1} y=${32 - h} width="8" height=${h}><title>${`Message ${row.turn}: ${usd(row.costUsd)}${row.used ? `, ${fmtTokens(row.used)} tokens in the context` : ''}`}</title></rect>`; })}</svg>
    <p class="small ws-muted">The last one: ${usd(cost.last)}. Highest: ${usd(top)}.</p></div>`;
}

/** The Usage tab. */
export function ContextPanel({ state, tool, others = [], onAction = null, busy = null }) {
  const now = useNow(30_000).getTime();
  const name = tool?.name || toolName(state.tool);
  const view = contextView(state, { now });
  const usage = usageModel(state.tool, state.usage, state.live);
  const advice = contextAdvice(state, { now, toolName: name, others });
  const minutes = view.cache && !view.cache.cold ? Math.max(1, Math.round((view.cache.coldAt - now) / 60_000)) : null;
  return html`<div class="ws-side-pad ws-ctx">
    <section aria-label="Context">
      ${view.percent !== null ? html`<p class="ws-ctx-big"><strong>${pct(view.percent)}</strong> full${view.used ? html`<span>${fmtTokens(view.used)} of ${fmtTokens(view.room)} tokens</span>` : null}</p>
        <svg class=${`meter-bar ${toneOf(view)}`} viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="meter-track" width="100" height="8" /><rect class="meter-fill grow-x" width=${Math.max(1, Math.round(view.percent))} height="8" /><path class="meter-tick" d="M25 0v8M50 0v8M75 0v8" /></svg>
        <p class="small ws-muted">${view.room && view.size && view.room < view.size ? `At 100%, ${name} summarises the conversation by itself${view.documented ? ' (from its documentation: near 80% of the window)' : ''}. ` : ''}${view.left === null ? '' : `Room for ${leftWords(view.left).replace('the next message may not fit', 'less than one more message')}.`}${view.summaries ? ` Already summarised ${view.summaries === 1 ? 'once' : `${view.summaries} times`}.` : ''}</p>`
        : view.used ? html`<p class="ws-ctx-big"><strong>${fmtTokens(view.used)}</strong> tokens<span>${name} did not say how many it can hold</span></p>`
          : html`<p class="small ws-muted">${view.why}</p>`}
      ${view.known ? html`<${Parts} view=${view} name=${name} />` : null}
    </section>
    ${advice.length ? html`<section class="ws-ctx-advice" aria-label="What you can do">
      ${advice.map((a) => html`<div key=${a.id} class=${`tone-${a.tone}`}><p class="ws-advice-title">${a.title}</p>${a.where === 'panel' ? html`<p class="small">${a.body}</p>` : null}${onAction ? html`<div class="ws-advice-actions"><${Actions} advice=${a} onAction=${onAction} busy=${busy} /></div>` : null}</div>`)}
    </section>` : null}
    <section aria-label="Cost">
      ${usage.lines.length ? html`<dl class="ws-usage">${usage.lines.map((l) => html`<div key=${l.id} title=${l.hint || null}><dt>${l.label}</dt><dd>${l.value}${l.exact ? '' : html` <span class="precision precision-est">estimated</span>`}</dd></div>`)}
        ${view.cache ? html`<div title="The provider keeps a copy of the conversation for a while after each message; reading it costs a tenth of the price or less"><dt>Low-price copy</dt><dd>${view.cache.cold ? 'expired' : `${minutes} min left`}</dd></div>` : null}</dl>` : null}
      ${view.cost ? html`<${TurnCosts} cost=${view.cost} />` : null}
      ${usage.note ? html`<p class="small ws-muted">${usage.note}</p>` : null}
      ${state.lastTurnMs ? html`<p class="small ws-muted">Last turn took ${fmtDurationMs(state.lastTurnMs)}.</p>` : null}
    </section>
  </div>`;
}
