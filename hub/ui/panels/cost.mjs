// Control panel slot "cost": how full the open conversations are, what they cost, and what goes with every
// message. The numbers are those of the Workspace (lib/context-model.mjs); a decision is taken in the session itself.
import { html } from '../vendor/preact-htm.mjs';
import { costModel, costSignal } from '../lib/model-cost.mjs';
import { modelRecord } from '../lib/model-advice.mjs';
import { fmtTokens } from '../lib/format.mjs';
import { useNow } from '../lib/hooks.mjs';
import { Readout, ReadoutRow } from '../components/control-panel.mjs';
import { Card } from '../components/card.mjs';
import { Skeleton, EmptyState } from '../components/states.mjs';
import { useWorkspace } from '../components/ws-live.mjs';

const usd = (n) => (n > 0 && n < 0.01 ? '< $0.01' : `$${n.toFixed(2)}`);
const pct = (n) => `${Math.round(n)}%`;
const messages = (n) => (n === 0 ? 'less than one more message' : `about ${n} more ${n === 1 ? 'message' : 'messages'}`);

function useCost() {
  const ws = useWorkspace();
  const now = useNow(30_000).getTime();
  return { record: modelRecord(ws.data?.sessions), model: costModel(ws.data, { now }), signal: costSignal(ws.data, { now }), loading: ws.status === 'loading' && !ws.data };
}

function Bar({ row }) {
  return html`<svg class=${`meter-bar ${row.tone ? `tone-${row.tone}` : ''}`} viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
    <rect class="meter-track" width="100" height="8" /><rect class="meter-fill grow-x" width=${Math.max(1, Math.round(row.percent ?? 0))} height="8" /><path class="meter-tick" d="M25 0v8M50 0v8M75 0v8" /></svg>`;
}

function Tile() {
  const { model: m, loading } = useCost();
  if (loading) return html`<${Skeleton} lines=${3} />`;
  if (!m.open) return html`<p class="cp-cost-quiet">No conversation is open. The gauge of each one shows here and under its message box.</p>`;
  return html`<${ReadoutRow} label="Open conversations">
      <${Readout} label="Fullest conversation" value=${m.fullest ? pct(m.fullest.percent) : '–'} tone=${m.fullest?.tone} hint=${m.fullest ? m.fullest.name : 'No tool has said it yet'} />
      ${m.costUsd !== null ? html`<${Readout} label="Spent in open sessions" value=${usd(m.costUsd)} hint="Claude Code's own estimate" />` : null}
      ${m.load ? html`<${Readout} label="Sent with every message" value=${fmtTokens(m.load.tokens)} unit="tokens" hint="Before you write a word" />` : null}
    </${ReadoutRow}>
    <ul class="cp-cost-short">${m.rows.slice(0, 3).map((r) => html`<li key=${r.id}><a href=${`#/workspace/${encodeURIComponent(r.id)}`}>
      <span class="cp-cost-name">${r.name}</span><span class="cp-cost-n num">${r.percent === null ? 'not told' : pct(r.percent)}</span><${Bar} row=${r} /></a></li>`)}</ul>`;
}

function Conversations({ m }) {
  return html`<${Card} title="Open conversations" count=${m.open}>
    <ul class="cp-cost-rows">${m.rows.map((r) => html`<li key=${r.id}>
      <div class="cp-cost-head"><a class="cp-cost-name" href=${`#/workspace/${encodeURIComponent(r.id)}`}>${r.name}</a><span class="cp-cost-tool">${r.tool}</span>
        <span class="cp-cost-n num">${r.percent === null ? '–' : `${pct(r.percent)} full`}</span></div>
      <${Bar} row=${r} />
      <p class="cp-cost-line">${r.percent === null ? r.why ?? `${fmtTokens(r.used)} tokens; ${r.tool} did not say how many it can hold.`
        : [r.used ? `${fmtTokens(r.used)} of ${fmtTokens(r.room)} tokens` : `${r.tool} gives a percentage only`, r.left !== null ? `room for ${messages(r.left)}` : null, r.costUsd !== null ? `${usd(r.costUsd)} so far${r.lastUsd ? `, ${usd(r.lastUsd)} for the last message` : ''} (estimated)` : null].filter(Boolean).join(' · ')}</p>
      ${r.advice ? html`<p class="cp-cost-advice"><strong>${r.advice.title}.</strong> <a href=${`#/workspace/${encodeURIComponent(r.id)}`}>Decide in the conversation</a></p>` : null}
    </li>`)}</ul>
    ${m.more ? html`<p class="cp-cost-quiet">${m.more} more in the <a href="#/workspace">Workspace</a>.</p>` : null}
  </${Card}>`;
}

function Load({ load }) {
  const top = Math.max(...load.parts.map((part) => part.tokens));
  return html`<${Card} title="Sent with every message">
    <p class="cp-cost-quiet">${fmtTokens(load.tokens)} tokens before you write a word, in "${load.session}" (${load.tool}'s own estimate).</p>
    <ul class="cp-cost-load">${load.parts.map((part) => html`<li key=${part.id} title=${part.hint}><span>${part.label}</span>
      <svg class="meter-bar" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="meter-track" width="100" height="8" /><rect class=${part.yours ? 'meter-fill' : 'cp-cost-fixed'} width=${Math.max(1, (100 * part.tokens) / top)} height="8" /></svg>
      <span class="num">${fmtTokens(part.tokens)}</span></li>`)}</ul>
    <p class="cp-cost-quiet">The highlighted parts are yours to change: turn packs and agents off in <a href="#/packs">Packs</a>, other plugins and services in the tool itself. The Usage tab of a conversation names the largest ones.</p>
  </${Card}>`;
}

const SAYS = { does: 'Does it', fails: 'Often wrong', early: 'Too early to say' };

function Record({ rows }) {
  return html`<${Card} title="How each model did on your tasks">
    <p class="cp-cost-quiet">Finished Workspace tasks whose result a check can show, by the model that led them. Hard tasks tend to go to stronger models, so do not rank two models from here: compare them on the same task for that.</p>
    ${rows.length ? html`<div class="table-scroll"><table class="data-table cp-cost-record"><thead><tr><th scope="col">Task</th><th scope="col">Model</th><th scope="col" class="num">Proved</th><th scope="col" class="num">Contradicted</th><th scope="col" class="num">Not verified</th><th scope="col" class="num">Typical cost</th><th scope="col">What it says</th></tr></thead>
      <tbody>${rows.map((r) => html`<tr key=${`${r.kind}${r.tool}${r.family}`}><td>${r.label}</td><td>${r.name}<span class="cp-cost-tool"> ${r.toolLabel}</span></td><td class="num">${r.proved}</td><td class="num">${r.contradicted}</td><td class="num">${r.unverified}</td><td class="num">${r.cost === null ? '–' : usd(r.cost)}</td><td>${SAYS[r.says]}</td></tr>`)}</tbody></table></div>`
      : html`<p class="cp-cost-quiet">No finished task with a proof yet. It fills as you work, and Cairn then says before the first message when a lighter or a stronger model fits.</p>`}
  </${Card}>`;
}

const HABITS = [
  ['Start fresh when the subject changes', 'Every message sends the whole conversation again. More › Start fresh keeps a summary, which costs nothing.'],
  ['Come back within the hour, or start fresh', 'The provider keeps a low-price copy of the conversation for five minutes to one hour. After that, the next message pays for all of it again.'],
  ['Change model at a fresh start', 'In the middle, the new model reads everything once at full price. A stronger model for hard work, a lighter one for questions.'],
  ['Ask for the part, not the whole file', 'What agents read and what commands print stays in the conversation until it is summarised.'],
];

function Page() {
  const { model: m, record, loading } = useCost();
  if (loading) return html`<${Skeleton} lines=${8} block />`;
  return html`<div class="cp-cost-page">
    ${m.open ? html`<${Conversations} m=${m} />` : html`<${EmptyState} icon="usage" title="No conversation is open" body="Start one in the Workspace: its gauge, its cost and what fills it show here while it runs." action=${{ label: 'Open the Workspace', href: '#/workspace' }} />`}
    ${m.load ? html`<${Load} load=${m.load} />` : null}
    <${Record} rows=${record} />
    <${Card} title="What makes a conversation cost less"><dl class="cp-cost-habits">${HABITS.map(([title, body]) => html`<div key=${title}><dt>${title}</dt><dd>${body}</dd></div>`)}</dl></${Card}>
  </div>`;
}

export default {
  id: 'cost',
  title: 'Conversations and cost',
  lede: 'How full each open conversation is, what it costs, and when it is better to start fresh.',
  icon: 'refresh',
  Tile,
  Page,
  useSignal: () => useCost().signal,
};
