// The list of what Cairn promises, each promise with what a look at this computer found.
// Details (why, what is not covered, what you may adjust, the tests) open on demand.
import { html } from '../vendor/preact-htm.mjs';
import { Badge } from './badge.mjs';
import { CopyButton } from './controls.mjs';

function Guarantee({ row }) {
  return html`<li class=${`cp-guarantees-row is-${row.status}`} id=${`guarantee-${row.id}`}>
    <div class="cp-guarantees-head">
      <h3 class="cp-guarantees-title">${row.title}</h3>
      <${Badge} tone=${row.tone}>${row.word}</${Badge}>
    </div>
    <p class="cp-guarantees-promise">${row.promise}</p>
    ${row.evidence.length ? html`<ul class="cp-guarantees-evidence" aria-label="What was found on this computer">
      ${row.evidence.map((line, index) => html`<li key=${index}>${line}</li>`)}
    </ul>` : null}
    ${row.fix ? html`<p class="cp-guarantees-fix"><strong>What to do.</strong> ${row.fix}</p>` : null}
    <details class="cp-guarantees-more" open=${row.open}>
      <summary>Why, limits and proof</summary>
      <dl class="cp-guarantees-facts">
        <dt>Why it exists</dt><dd>${row.why}</dd>
        <dt>How it is held</dt><dd>${row.basis}</dd>
        ${row.limits ? html`<dt>Not covered</dt><dd>${row.limits}</dd>` : null}
        ${row.adjust ? html`<dt>Yours to adjust</dt><dd>${row.adjust}</dd>` : null}
        ${row.proof.length ? html`<dt>Tests</dt><dd><ul class="cp-guarantees-tests">${row.proof.map((line) => html`<li key=${line}><code>${line}</code></li>`)}</ul></dd>` : null}
        <dt>In a terminal</dt><dd><code>${row.command}</code> <${CopyButton} text=${row.command} label="Copy the command" /></dd>
      </dl>
    </details>
  </li>`;
}

/** <GuaranteesList model=${guaranteesModel(data)} /> */
export function GuaranteesList({ model }) {
  return html`<ul class="cp-guarantees-list">${model.rows.map((row) => html`<${Guarantee} key=${row.id} row=${row} />`)}</ul>`;
}
