// Control › Portability: what your team keeps in each AI tool of this computer (GET /api/portability, the same
// answer as `cairn portability --json`). It reads the saved checks and starts nothing: the check runs the real
// tools, so it stays a command the person types.
import { html } from '../vendor/preact-htm.mjs';
import { useResource } from '../lib/hooks.mjs';
import { CHECK_COMMAND, LEVEL_WORDS, portabilityModel } from '../lib/model-portability.mjs';
import { Badge } from '../components/badge.mjs';
import { CommandHint } from '../components/controls.mjs';
import { Readout, ReadoutRow } from '../components/control-panel.mjs';
import { Notice } from '../components/page.mjs';
import { ErrorState, Skeleton } from '../components/states.mjs';

function usePortability() {
  const { status, env, error, reload, refreshing } = useResource('/api/portability');
  return { status, error, reload, refreshing, model: env ? portabilityModel(env.data) : null };
}

function Tile() {
  const { status, model } = usePortability();
  if (!model) return status === 'error' ? html`<p class="cp-portability-line">This could not be read just now.</p>` : html`<${Skeleton} lines=${2} />`;
  return html`
    <${ReadoutRow} label="Your team in each tool">
      <${Readout} label="Tools with your team" value=${String(model.ready)} hint=${`of ${model.tools.length} on this computer`} />
      <${Readout} label="Checked for real" value=${String(model.checked)} hint="the others: from their documentation" />
    </${ReadoutRow}>
    <p class="cp-portability-line">${model.detail}</p>`;
}

// The sentences of the report name commands between backquotes.
const sentence = (text) => String(text).split('`').map((part, i) => (i % 2 ? html`<code>${part}</code>` : part));

function Matrix({ model }) {
  return html`<div class="cp-portability-scroll" tabindex="0" role="region" aria-label="What holds in each tool">
    <table class="cp-portability-table">
      <thead><tr><th scope="col">What your team counts on</th>${model.tools.map((tool) => html`<th scope="col" key=${tool.id}>${tool.title}<span class="cp-portability-from">${tool.check.short}</span></th>`)}</tr></thead>
      <tbody>${model.rows.map((row) => html`<tr key=${row.id}>
        <th scope="row">${row.title}</th>
        ${row.cells.map((cell) => html`<td key=${cell.tool} title=${cell.note}><span class=${`cp-portability-cell is-${cell.level}`}><${Badge} tone=${cell.tone}>${cell.word}</${Badge}></span></td>`)}
      </tr>`)}</tbody>
    </table>
  </div>`;
}

function Tool({ tool }) {
  return html`<li class=${`cp-portability-tool ${tool.broken.length ? 'is-broken' : ''}`}>
    <div class="cp-portability-head"><h3>${tool.title}</h3><${Badge} tone=${tool.check.tone}>${tool.check.word}</${Badge}></div>
    <p class="cp-portability-check">${sentence(tool.check.text)} ${tool.check.command ? html`<${CommandHint} cmd=${tool.check.command} />` : null}</p>
    ${tool.warnings.map((text) => html`<p key=${text} class="cp-portability-warning"><${Badge} tone="warn">To do</${Badge}> <span>${sentence(text)}</span></p>`)}
    ${tool.gaps.length ? html`<dl class="cp-portability-gaps">${tool.gaps.map((gap) => html`<div key=${gap.id}>
      <dt><span class="cp-portability-gap-word">${gap.broken ? 'Broken' : gap.word}</span>${gap.title}</dt><dd>${sentence(gap.note)}</dd>
    </div>`)}</dl>` : html`<p class="cp-portability-check">Everything holds here.</p>`}
    <p class="cp-portability-start"><span>Start it with your team:</span> ${tool.id === 'vscode' ? tool.start : html`<code>${tool.start}</code>`}</p>
  </li>`;
}

function Page() {
  const { status, error, reload, refreshing, model } = usePortability();
  if (!model) return status === 'error' ? html`<${ErrorState} error=${error} onRetry=${reload} what="the tools" />` : html`<${Skeleton} lines=${8} />`;
  return html`<div class="cp-portability">
    <${Notice} tone=${model.tone === 'attention' ? 'warn' : model.tone} action=${{ label: 'Read again', busy: refreshing, onClick: () => reload() }}>
      <strong>${model.headline}.</strong> ${model.detail}
    </${Notice}>
    ${model.tools.length ? html`
      <${Matrix} model=${model} />
      <dl class="cp-portability-legend">${Object.values(LEVEL_WORDS).map(({ word, text }) => html`<div key=${word}><dt>${word}</dt><dd>${text}</dd></div>`)}
        <div><dt>Green or plain</dt><dd>A green Yes was seen in the real program on this computer. A plain one was read in its documentation.</dd></div></dl>
      <section aria-labelledby="cp-portability-tools"><h2 id="cp-portability-tools">Tool by tool</h2>
        <ul class="cp-portability-tools">${model.tools.map((tool) => html`<${Tool} key=${tool.id} tool=${tool} />`)}</ul>
      </section>
      <section class="cp-portability-run" aria-labelledby="cp-portability-run"><h2 id="cp-portability-run">Check the real programs</h2>
        <p>After a tool updates, type this in a terminal. It starts each program once, in a temporary folder, on a stand-in model: no account, no credits, a few seconds. Cairn never starts it by itself.</p>
        <${CommandHint} cmd=${CHECK_COMMAND} />
      </section>` : null}
    ${model.leftAlone.length ? html`<p class="cp-portability-line">Left alone, as you asked in Setup: ${model.leftAlone.join(', ')}.</p>` : null}
    ${model.absent.length ? html`<p class="cp-portability-line">Not on this computer: ${model.absent.join(', ')}.</p>` : null}
  </div>`;
}

const useSignal = () => { const { model } = usePortability(); return model ? model.signal : null; };

export default {
  id: 'portability',
  title: 'Portability',
  lede: 'What your team keeps in each AI tool: applied by the tool, only asked of the model, or not there.',
  icon: 'route',
  Tile,
  Page,
  useSignal,
};
