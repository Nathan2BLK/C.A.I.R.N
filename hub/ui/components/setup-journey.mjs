// First-run journey on Setup: the onboarding steps from lib/model.mjs in full form (Home shows the same steps
// in short form). The hub sees most steps itself; "start a session" happens in the tool, so the person ticks it
// (saved in this browser, shared with Home).
import { html, useState } from '../vendor/preact-htm.mjs';
import { href } from '../lib/router.mjs';
import { createStore, useStore } from '../lib/hooks.mjs';
import { onboarding, onboardingFacts } from '../lib/model.mjs';
import { runAction } from '../lib/ui.mjs';
import { Card } from './card.mjs';
import { Button } from './controls.mjs';
import { Icon, Stones } from './icons.mjs';
import { toolDrawer } from './setup-sections.mjs';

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
  const { steps, next, doneCount, total, complete, noTool } = model;
  const [picked, setPicked] = useState(null);
  const sel = picked !== null && steps[picked] ? picked : (next >= 0 ? next : steps.length - 1);
  const s = steps[sel];
  const firstTool = (m.shownTools || []).find((t) => t.detected) || null;
  const tick = (id, value = true) => journey.set({ [id]: value });
  const isNext = sel === next;
  const variant = isNext ? 'primary' : 'secondary';
  const actions = {
    check: () => html`<${Button} size="sm" variant=${variant} icon="refresh" busy=${doctorBusy} onClick=${onDoctor}>${s.status === 'done' || noTool ? 'Check again' : 'Check now'}</${Button}>`,
    install: () => (noTool ? null : html`<${Button} size="sm" variant=${variant} icon="pack" onClick=${onInstall}>${s.status === 'done' ? 'Preview again…' : 'Preview install…'}</${Button}>`),
    brain: () => (s.status === 'done' ? html`<a class="btn btn-sm btn-secondary" href=${href('setup', 'brain')}>See your brain</a>`
      : html`<a class=${`btn btn-sm btn-${variant}`} href=${href('setup', 'brain')}>Connect a brain…</a>
        ${s.status === 'skipped'
          ? html`<${Button} size="sm" variant="ghost" onClick=${() => tick('brainSkip', false)}>Undo skip</${Button}>`
          : html`<${Button} size="sm" variant="ghost" onClick=${() => tick('brainSkip')}>Skip for now</${Button}>`}`),
    open: () => html`${firstTool ? html`<${Button} size="sm" variant="ghost" iconRight="arrowRight" onClick=${() => toolDrawer(firstTool)} aria-label=${`How to start with ${firstTool.name}`}>How to start</${Button}>` : null}
      <${Button} size="sm" variant=${variant} icon=${s.status === 'done' ? 'undo' : 'check'} onClick=${() => tick('open', s.status !== 'done')}>${s.status === 'done' ? 'Not yet' : 'I did this'}</${Button}>`,
    collect: () => html`<${Button} size="sm" variant=${variant} icon="usage" onClick=${() => runAction('collect')}>${s.status === 'done' ? 'Collect again…' : 'Collect…'}</${Button}>`,
    replay: () => html`<${Button} size="sm" variant=${variant} icon="quality" onClick=${() => runAction('replay', { label: 'Behaviour checks' })}>${s.status === 'done' ? 'Run again' : 'Run the checks'}</${Button}>`,
  };
  const vaultDetail = m.checks.find((c) => c.id === 'vault');
  const onKey = (e) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const i = (sel + d + steps.length) % steps.length;
    setPicked(i);
    e.currentTarget.querySelectorAll('button.trail-step')[i]?.focus();
  };
  return html`<${Card} id="setup-journey" title=${complete ? 'You are set' : 'Get started'} count=${`${doneCount} of ${total}`} className="journey-card"
    actions=${m.installed ? html`<${Button} size="sm" variant="ghost" icon="eyeOff" onClick=${() => journey.set({ dismissed: true })}>Hide checklist</${Button}>` : null}>
    <div class="trail-wrap">
      <${Stones} placed=${Math.min(4, Math.round((doneCount / total) * 4))} size=${56} className="trail-stones" />
      <ol class="trail" role="tablist" aria-label="Steps" onKeyDown=${onKey}>
        ${steps.map((st, i) => {
          const shown = st.status === 'skipped' ? 'done' : st.status;
          return html`<li class=${`trail-item is-${shown} ${i === next ? 'is-next' : ''}`} key=${st.id}>
            <button type="button" role="tab" class=${`trail-step ${i === sel ? 'is-sel' : ''}`} aria-selected=${String(i === sel)} tabindex=${i === sel ? '0' : '-1'}
              aria-controls="journey-detail" onClick=${() => setPicked(i)}>
              <span class="trail-node" aria-hidden="true">${shown === 'done' ? html`<${Icon} name="check" size=${13} />` : html`<span class="num">${i + 1}</span>`}</span>
              <span class="trail-title">${st.title}</span>
              <span class="sr-only"> (${st.status === 'done' ? 'done' : st.status === 'skipped' ? 'skipped' : i === next ? 'next step' : 'to do'})</span>
            </button>
          </li>`;
        })}
      </ol>
    </div>
    <div class="trail-detail" id="journey-detail" role="tabpanel" key=${s.id}>
      <div class="trail-detail-text lift-in">
        <p class="trail-kicker small">Step ${sel + 1} of ${total}${s.optional ? ' · optional' : ''}${s.status === 'done' ? ' · done' : s.status === 'skipped' ? ' · skipped' : isNext ? ' · next' : ''}</p>
        <h3>${s.title}</h3>
        <p class="muted">${s.status === 'done' && s.id === 'brain' && vaultDetail ? vaultDetail.detail : s.body}</p>
        ${s.status === 'skipped' ? html`<p class="faint small">Skipped. The agents work without a brain; connect one any time.</p>` : null}
      </div>
      <div class="trail-act">${actions[s.id]()}</div>
    </div>
    <p class="faint small trail-foot">Every change shows its files first and keeps a backup, so you can undo it. Home shows the same steps.</p>
  </${Card}>`;
}
