// The behaviour checks (replay scenarios) as a readable list: plain title, what it proves, pass-rate bar,
// matched cases, status; each row expands to the failing sessions (ids and tool names only, never message text)
// and links a failing check to Improvements.
import { html, useState } from '../vendor/preact-htm.mjs';
import { sortScenarios } from '../lib/model-quality.mjs';
import { harnessLabel } from '../lib/model-usage.mjs';
import { navigate } from '../lib/router.mjs';
import { fmtInt, plural } from '../lib/format.mjs';
import { Button, Segmented, CommandHint } from './controls.mjs';
import { Icon } from './icons.mjs';

const STATUS_ICON = { pass: 'check', fail: 'cross', invalid: 'alert', 'no-evidence': 'minus', manual: 'eye' };
const FILTERS = [
  { value: 'all', label: 'All', test: () => true },
  { value: 'look', label: 'Needs a look', test: (s) => s.status === 'fail' || s.status === 'invalid' },
  { value: 'pass', label: 'Followed', test: (s) => s.status === 'pass' },
  { value: 'none', label: 'Not measured', test: (s) => s.status === 'no-evidence' || s.status === 'manual' },
];

function RateBar({ s }) {
  if (!s.matched) {
    return html`<span class="rate is-empty"><span class="rate-track" aria-hidden="true"></span>
      <span class="rate-text faint small">${s.status === 'manual' ? 'Checked by hand' : 'No such request yet'}</span></span>`;
  }
  const pass = (s.pass / s.matched) * 100;
  return html`<span class="rate">
    <svg class="rate-track" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
      <rect class="rate-bg" x="0" y="0" width="100" height="8" rx="4" />
      ${s.fail ? html`<rect class="rate-fail" x="0" y="0" width="100" height="8" rx="4" />` : null}
      <rect class="rate-pass" x="0" y="0" width=${Math.max(pass, 1.5)} height="8" rx="4" />
    </svg>
    <span class="rate-text small"><span class="num">${fmtInt(s.pass)}</span> of <span class="num">${fmtInt(s.matched)}</span> times · <span class="num">${Math.round(pass)}%</span></span>
  </span>`;
}

function FailingSessions({ s }) {
  return html`<div class="failing">
    <h4 class="failing-head">${s.failing.length ? `Where it slipped: ${plural(s.failing.length + s.failingOmitted, 'session')}` : 'Where it slipped'}</h4>
    ${s.failing.length ? html`<ul class="failing-list">
      ${s.failing.map((f) => html`<li class="failing-item">
        <span class="failing-id num" title=${f.session}>${f.session}</span>
        <span class="failing-meta faint small">${f.harness ? harnessLabel(f.harness) : ''}${f.turns.length ? `${f.harness ? ' · ' : ''}${f.turns.length === 1 ? 'request' : 'requests'} ${f.turns.join(', ')}` : ''}</span>
        ${f.rules.length ? html`<span class="failing-rules">${f.rules.join('; ')}</span>` : null}
        ${f.tools.length ? html`<span class="failing-tools" aria-label="Tools called">${f.tools.map((t) => html`<code class="tool-chip">${t}</code>`)}</span>` : null}
      </li>`)}
    </ul>
    ${s.failingOmitted ? html`<p class="faint small">and ${plural(s.failingOmitted, 'more session')}.</p>` : null}
    ${s.failingSource === 'audit' ? html`<p class="faint small">Session ids and rules come from the latest audit. Tool names appear when Cairn passes the replay details through.</p>` : null}`
      : html`<p class="faint small">The session list is not in this result. Run an audit to list the sessions, or run <code>cairn eval replay --scenario ${s.id}</code> in a terminal.</p>`}
    <p class="faint small">Only session ids, request numbers and tool names are shown. Message text is never read into the results.</p>
  </div>`;
}

function Detail({ s }) {
  if (s.status === 'fail') {
    return html`<div class="scenario-detail">
      <${FailingSessions} s=${s} />
      <div class="scenario-actions">
        ${s.proposal
          ? html`<${Button} size="sm" variant="primary" iconRight="arrowRight" onClick=${() => navigate('improvements', s.proposal.id)}>${s.proposal.status === 'proposed' ? 'Review the drafted improvement' : 'See the improvement'}</${Button}>`
          : html`<${Button} size="sm" variant="primary" icon="improve" onClick=${() => navigate('improvements')}>Draft an improvement</${Button}>
            <span class="faint small">The coach drafts a small rule from the next audit; you review it in Improvements.</span>`}
        <${CommandHint} cmd=${`cairn eval replay --scenario ${s.id}`} />
      </div>
      <p class="faint small">Matching is a heuristic: read a failing case as a lead to review, not a verdict.</p>
    </div>`;
  }
  if (s.status === 'pass') return html`<div class="scenario-detail"><p class="muted">Followed all <span class="num">${fmtInt(s.matched)}</span> times in ${plural(s.sessions, 'session')}. Nothing to do.</p><${CommandHint} cmd=${`cairn eval replay --scenario ${s.id}`} /></div>`;
  if (s.status === 'no-evidence') {
    return html`<div class="scenario-detail"><p class="muted"><strong>Not seen yet is not a failure.</strong> None of the recorded sessions in this window made the kind of request this check looks for, so there was nothing to judge. It runs again on new sessions.</p></div>`;
  }
  if (s.status === 'manual') {
    return html`<div class="scenario-detail"><p class="muted"><strong>Checked by hand.</strong> ${s.reason || 'This behaviour cannot be seen in tool calls alone, so the replay lists it instead of guessing.'} Look at it yourself from time to time.</p></div>`;
  }
  return html`<div class="scenario-detail"><p class="muted">The scenario file has errors, so it was not run.</p>${s.errors ? html`<ul class="faint small">${s.errors.map((e) => html`<li>${e}</li>`)}</ul>` : null}</div>`;
}

/** <ScenarioList model={scenariosModel(...)} /> */
/** <ScenarioList model filter? onFilter? /> the filter can live in the address (Quality passes it from the route). */
export function ScenarioList({ model, filter: given, onFilter }) {
  const [own, setOwn] = useState('all');
  const filter = given || own;
  const setFilter = onFilter || setOwn;
  const [open, setOpen] = useState(() => new Set());
  const items = sortScenarios(model.items);
  const f = FILTERS.find((x) => x.value === filter) || FILTERS[0];
  const shown = items.filter(f.test);
  const toggle = (id) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const count = (v) => items.filter(FILTERS.find((x) => x.value === v).test).length;

  return html`<div class="scenarios">
    <div class="scenarios-tools">
      <${Segmented} size="sm" label="Show checks" value=${filter} onChange=${setFilter} options=${FILTERS.map((x) => ({ value: x.value, label: `${x.label} · ${count(x.value)}` }))} />
    </div>
    ${shown.length === 0 ? html`<p class="faint small scenarios-empty">${filter === 'look' ? 'Nothing needs a look: every rule seen was followed.' : 'No check in this group.'}</p>` : null}
    <ol class="scenario-list">
      ${shown.map((s) => {
        const isOpen = open.has(s.id);
        return html`<li class=${`scenario status-${s.status} ${isOpen ? 'is-open' : ''}`} id=${`scenario-${s.id}`} key=${s.id}>
          <button type="button" class="scenario-row" aria-expanded=${String(isOpen)} aria-controls=${`scenario-${s.id}-detail`} onClick=${() => toggle(s.id)}>
            <span class=${`scenario-status tone-${s.tone}`}><${Icon} name=${s.status === 'fail' && s.tone === 'warn' ? 'alert' : STATUS_ICON[s.status] || 'dot'} size=${14} /><span>${s.word}</span></span>
            <span class="scenario-main">
              <span class="scenario-title">${s.title}</span>
              ${s.proves ? html`<span class="scenario-proves">${s.proves}</span>` : null}
            </span>
            <${RateBar} s=${s} />
            <span class="scenario-sessions faint small num">${s.sessions ? plural(s.sessions, 'session') : ''}</span>
            <span class="scenario-chevron" aria-hidden="true"><${Icon} name="chevronDown" size=${16} /></span>
          </button>
          <div class="scenario-body" id=${`scenario-${s.id}-detail`} hidden=${!isOpen}>
            <p class="scenario-id faint small"><span class="num">${s.id}</span>${s.apiTitle && s.apiTitle !== s.title ? ` · “${s.apiTitle}”` : ''}</p>
            ${isOpen ? html`<${Detail} s=${s} />` : null}
          </div>
        </li>`;
      })}
    </ol>
  </div>`;
}
