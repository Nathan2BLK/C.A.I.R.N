// First-run journey on Setup: the onboarding steps from lib/model.mjs in full form (Home shows the same steps
// in short form). The hub sees most steps itself; "start a session" happens in the tool, so the person ticks it
// (saved in this browser, shared with Home).
import { html } from '../vendor/preact-htm.mjs';
import { createStore, useStore } from '../lib/hooks.mjs';
import { onboarding, onboardingFacts } from '../lib/model.mjs';
import { runAction } from '../lib/ui.mjs';
import { Card } from './card.mjs';
import { Button } from './controls.mjs';
import { Icon } from './icons.mjs';
import { toolDrawer } from './setup-sections.mjs';
import { VaultConnect } from './vault-connect.mjs';

const KEY = 'cairn.hub.setup-journey/1';
function read() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } }
export const journey = createStore(read());
journey.subscribe((v) => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private mode: keep in memory */ } });

/** Show while it is a first run, or until a started journey is finished or hidden. */
export function useJourney(m, overview) {
  const j = useStore(journey);
  const model = m ? onboarding(onboardingFacts({ overview, install: m }), j) : null;
  const show = !!model && !j.dismissed && (m.firstRun || (j.started && !model.complete));
  if (show && !j.started) queueMicrotask(() => journey.set({ started: true }));
  return { j, model, show };
}

export function Journey({ m, model, onDoctor, doctorBusy, onInstall }) {
  const { steps, next, doneCount, total, complete } = model;
  const firstTool = m.tools.find((t) => t.detected) || m.tools[0];
  const tick = (id, value = true) => journey.set({ [id]: value });
  const variant = (isNext) => (isNext ? 'primary' : 'secondary');
  const actions = {
    check: (s, isNext) => html`<${Button} size="sm" variant=${variant(isNext)} icon="refresh" busy=${doctorBusy} onClick=${onDoctor}>${s.status === 'done' ? 'Check again' : 'Check now'}</${Button}>`,
    install: (s, isNext) => html`<${Button} size="sm" variant=${variant(isNext)} icon="pack" onClick=${onInstall}>${s.status === 'done' ? 'Preview again…' : 'Preview install…'}</${Button}>`,
    brain: (s) => (s.status === 'done' ? null : s.status === 'skipped'
      ? html`<${Button} size="sm" variant="ghost" onClick=${() => tick('brainSkip', false)}>Undo skip</${Button}>`
      : html`<${Button} size="sm" variant="ghost" onClick=${() => tick('brainSkip')}>Skip for now</${Button}>`),
    open: (s, isNext) => html`<div class="row">
      ${firstTool ? html`<${Button} size="sm" variant="ghost" iconRight="arrowRight" onClick=${() => toolDrawer(firstTool)} aria-label=${`How to start with ${firstTool.name}`}>How to start</${Button}>` : null}
      <${Button} size="sm" variant=${variant(isNext)} icon=${s.status === 'done' ? 'undo' : 'check'} onClick=${() => tick('open', s.status !== 'done')}>${s.status === 'done' ? 'Not yet' : 'I did this'}</${Button}>
    </div>`,
    collect: (s, isNext) => html`<${Button} size="sm" variant=${variant(isNext)} icon="usage" onClick=${() => runAction('collect')}>${s.status === 'done' ? 'Collect again…' : 'Collect…'}</${Button}>`,
    replay: (s, isNext) => html`<${Button} size="sm" variant=${variant(isNext)} icon="quality" onClick=${() => runAction('replay', { label: 'Behaviour checks' })}>${s.status === 'done' ? 'Run again' : 'Run the checks'}</${Button}>`,
  };
  const vaultDetail = m.checks.find((c) => c.id === 'vault');
  return html`<${Card} id="setup-journey" title=${complete ? 'You are set' : 'Get started'} count=${`${doneCount} of ${total}`} className="journey-card"
    actions=${m.installed ? html`<${Button} size="sm" variant="ghost" icon="eyeOff" onClick=${() => journey.set({ dismissed: true })}>Hide checklist</${Button}>` : null}>
    <p class="card-lede muted">${complete
      ? 'Cairn is installed, your tool knows the coordinator and the first results are in. Hide this checklist when you are ready.'
      : `${total} short steps, the same as on Home. Every change shows its files first and keeps a backup, so you can undo it.`}</p>
    <ol class="preflight journey">
      ${steps.map((s, i) => {
        const shown = s.status === 'skipped' ? 'done' : s.status;
        return html`<li class=${`preflight-step is-${shown} ${i === next ? 'is-next' : ''}`} id=${s.id === 'brain' ? 'step-brain' : undefined}>
          <span class="preflight-node" aria-hidden="true">${shown === 'done' ? html`<${Icon} name="check" size=${14} />` : html`<span class="num">${i + 1}</span>`}</span>
          <div class="preflight-text">
            <h3>${s.title}${s.optional ? html` <span class="faint small">optional</span>` : null}
              <span class="sr-only"> (${s.status === 'done' ? 'done' : s.status === 'skipped' ? 'skipped' : i === next ? 'next step' : 'to do'})</span></h3>
            <p class="muted">${s.status === 'done' && s.id === 'brain' && vaultDetail ? vaultDetail.detail : s.body}</p>
            ${s.status === 'skipped' ? html`<p class="faint small">Skipped. The agents work without a brain; connect one any time.</p>` : null}
            ${s.id === 'brain' && s.status === 'todo' ? html`<${VaultConnect} id="journey-vault" />` : null}
          </div>
          <div class="journey-act">${actions[s.id](s, i === next)}</div>
        </li>`;
      })}
    </ol>
  </${Card}>`;
}
