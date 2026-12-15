// Agent detail for the Team drawer: what the role does, who starts it, what it may use, its use per tool,
// and its contract rendered as readable text (headings, lists, code).
import { html } from '../vendor/preact-htm.mjs';
import { fmtInt } from '../lib/format.mjs';
import { harnessLabel } from '../lib/model-team.mjs';
import { CommandHint } from './controls.mjs';
import { Markdown } from './brain-markdown.mjs';
import { TierBadge, StartedBy } from './team-tier.mjs';

/** <AgentDetail a={agent view model} days={30} harness="all|copilot|kiro" /> */
export function AgentDetail({ a, days = 30, harness = 'all', tools = [] }) {
  const rows = a.usage.byHarness.filter((h) => harness === 'all' || h.harness === harness);
  // The plain one-line description first (the same words as the Team list), then the precise one from the pack.
  return html`<div class="tm-detail">
    <p class="tm-detail-desc">${a.line}</p>
    ${a.description && a.description.trim() !== a.line.trim() ? html`<p class="muted small">${a.description}</p>` : null}

    <dl class="facts tm-facts">
      <div><dt>Tier</dt><dd><${TierBadge} tier=${a.tier} info=${a.tierInfo} />${a.tierInfo ? html`<span class="faint small">${a.tierInfo.hint.replace(/^\w+: /, '')}</span>` : null}</dd></div>
      <div><dt>Started by</dt><dd><${StartedBy} you=${a.userInvocable} /><span class="faint small">${a.userInvocable
        ? 'You start it: see how in each tool below.'
        : 'The coordinator dispatches it when a task needs it.'}</span></dd></div>
      <div><dt>Installed in</dt><dd>${tools.length
        ? html`<ul class="tm-installed">${tools.map((t) => html`<li><span class="tag">${t.name}</span>${a.userInvocable ? html`<span class="faint small">${t.how} <code>${t.agentId}</code></span>` : null}</li>`)}</ul>`
        : html`<span class="faint">Run the checks in Setup to see which tools have it.</span>`}</dd></div>
      <div><dt>May use</dt><dd>${a.tools.length
        ? html`<ul class="tm-tools">${a.tools.map((t) => html`<li title=${t.id}>${t.label}</li>`)}</ul>`
        : html`<span class="faint">The tool’s default tools (none listed)</span>`}</dd></div>
      <div><dt>Pack</dt><dd><span class="kind-tag">${a.pack || 'unknown'}</span></dd></div>
      <div><dt>Contract size</dt><dd><span class="num">${fmtInt(a.words)}</span> words, read each time it runs</dd></div>
    </dl>

    <section class="tm-detail-part" aria-labelledby="tm-use-h">
      <h3 id="tm-use-h" class="tm-detail-head">Use, last ${fmtInt(days)} days</h3>
      ${!a.usage.measured || !rows.length
        ? html`<p class="faint">Not measured${harness !== 'all' ? ` for ${harnessLabel(harness)}` : ''}. Counts come from the audit, which reads your session files locally (names and counts only).</p>`
        : html`<table class="tm-mini">
          <caption class="sr-only">${`Use of ${a.label} per tool, last ${days} days`}</caption>
          <thead><tr><th scope="col">Tool</th><th scope="col" class="is-num">Sessions</th><th scope="col" class="is-num">Hand-offs</th></tr></thead>
          <tbody>${rows.map((h) => html`<tr><th scope="row">${h.label}</th><td class="is-num num">${fmtInt(h.sessions)}</td><td class="is-num num">${fmtInt(h.dispatches)}</td></tr>`)}</tbody>
        </table>
        <p class="faint small">A session counts once, however often the role worked in it. A hand-off is one task the coordinator gives it.</p>`}
    </section>

    <section class="tm-detail-part" aria-labelledby="tm-contract-h">
      <h3 id="tm-contract-h" class="tm-detail-head">Contract</h3>
      <p class="faint small">What this role is told to do, word for word. To change it, accept an improvement from the coach; packs are never edited here.</p>
      ${a.contract.trim()
        ? html`<div class="tm-contract"><${Markdown} text=${a.contract} topLevel=${4} /></div>`
        : html`<p class="faint">This role ships no contract text.</p>`}
    </section>
    <${CommandHint} cmd="cairn lint definitions" />
  </div>`;
}
