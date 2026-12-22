// Audit findings grouped by check, warnings first, each with severity in words and a link to its drafted
// improvement when the coach made one. Checks that did not run are listed with their reason.
import { html, useState } from '../vendor/preact-htm.mjs';
import { navigate } from '../lib/router.mjs';
import { plural, harnessLabel } from '../lib/format.mjs';
import { Badge } from './badge.mjs';
import { Button } from './controls.mjs';
import { Icon } from './icons.mjs';

function Finding({ f }) {
  return html`<li class=${`finding sev-${f.severity}`}>
    <${Badge} tone=${f.tone}>${f.word}</${Badge}>
    <div class="finding-text">
      <p class="finding-title">${f.title}</p>
      ${f.text ? html`<p class="finding-body">${f.text}</p>` : null}
      <p class="finding-meta faint small"><code>${f.subject}</code></p>
    </div>
    <div class="finding-act">
      ${f.proposal
        ? html`<${Button} size="sm" variant="ghost" iconRight="arrowRight" title=${f.proposal.status === 'proposed' ? 'An improvement waits for your decision' : 'See the improvement'} onClick=${() => navigate('improvements', f.proposal.id)}>Review</${Button}>`
        : null}
    </div>
  </li>`;
}

// The behaviour checks have their own tab with fresher figures: the audit copy is left out here.
const shownGroups = (model) => model.groups.filter((g) => g.check !== 'replay');

/** Warnings and notes this tab shows (the same part in two tools counts once). */
export function auditCounts(model) {
  const groups = shownGroups(model);
  return { warn: groups.reduce((s, g) => s + g.warn, 0), info: groups.reduce((s, g) => s + g.info, 0) };
}

/** <AuditGroups model={auditModel(...)} /> */
export function AuditGroups({ model }) {
  const all = shownGroups(model);
  const groups = all.filter((g) => g.findings.length || g.notRun.length || !g.ran).sort((a, b) => Number(b.warn > 0) - Number(a.warn > 0));
  const clean = all.filter((g) => g.ran && !g.findings.length && !g.notRun.length);
  return html`<div class="audit">
    ${groups.map((g) => html`<${Group} g=${g} key=${g.check} />`)}
    ${clean.length ? html`<p class="audit-clean"><${Icon} name="check" size=${14} /><span>Nothing found by ${clean.map((g) => g.label.toLowerCase()).join(', ')}.</span></p>` : null}
    <p class="faint small">The audit reads counts and names only, never message text. It is advisory: nothing changes until you accept an improvement.</p>
  </div>`;
}

const FIRST = 4;
function Group({ g }) {
  const [all, setAll] = useState(false);
  // Warnings first; notes wait behind "Show all" as long as there is a warning to read.
  const first = Math.min(FIRST, g.warn || FIRST);
  const shown = all ? g.findings : g.findings.slice(0, first);
  return html`<details class="audit-group" open=${g.warn > 0}>
      <summary class="audit-sum">
        <span class="audit-chevron" aria-hidden="true"><${Icon} name="chevronRight" size=${14} /></span>
        <span class="audit-label">${g.label}</span>
        <span class="audit-counts">
          ${g.warn ? html`<${Badge} tone="warn">${plural(g.warn, 'warning')}</${Badge}>` : null}
          ${g.info ? html`<${Badge} tone="info">${plural(g.info, 'note')}</${Badge}>` : null}
          ${!g.ran || g.notRun.length ? html`<${Badge} tone="neutral" icon="minus">${g.findings.length ? 'Partly run' : 'Not run'}</${Badge}>` : null}
        </span>
        <span class="audit-about faint small">${g.about}</span>
      </summary>
      ${g.notRun.length ? html`<ul class="not-run">${g.notRun.map((n) => html`<li class="faint small"><${Icon} name="info" size=${12} /> Not run${n.harness ? ` for ${harnessLabel(n.harness)}` : ''}: ${n.reason}</li>`)}</ul>` : null}
      ${g.findings.length ? html`<ul class="findings">${shown.map((f) => html`<${Finding} f=${f} key=${f.id} />`)}</ul>` : null}
      ${g.findings.length > first ? html`<div class="findings-more"><${Button} size="sm" variant="ghost" icon=${all ? 'minus' : 'plus'} onClick=${() => setAll(!all)}>${all ? 'Show fewer' : `Show all ${g.findings.length}`}</${Button}></div>` : null}
    </details>`;
}
