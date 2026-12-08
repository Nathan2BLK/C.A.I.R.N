// Team building blocks: the tier badge (word + bar shape, never colour alone) and the "started by" mark.
import { html } from '../vendor/preact-htm.mjs';
import { Icon } from './icons.mjs';

/** <TierBadge tier="light|standard|deep" info={TIER_INFO[tier]} />: one, two or three filled bars plus the word. */
export function TierBadge({ tier, info }) {
  if (!info) return html`<span class="tm-tier is-none" title="This role does not set a tier">Not set</span>`;
  return html`<span class=${`tm-tier tier-${tier}`} title=${info.hint}>
    <svg class="tm-tier-bars" viewBox="0 0 14 12" width="14" height="12" aria-hidden="true">
      ${[0, 1, 2].map((i) => html`<rect x=${i * 5} y=${8 - i * 4} width="4" height=${4 + i * 4} rx="1" class=${i < info.level ? 'is-on' : 'is-off'} />`)}
    </svg>
    <span>${info.label}</span>
  </span>`;
}

/** <StartedBy you /> "You" (listed in the agent picker) or "Coordinator" (dispatched). */
export function StartedBy({ you }) {
  return you
    ? html`<span class="tm-starter is-you" title="Listed in the agent picker of Copilot, VS Code and Kiro: you start it"><${Icon} name="team" size=${14} /><span>You</span></span>`
    : html`<span class="tm-starter" title="Not listed in the agent picker: the coordinator dispatches it when a task needs it"><${Icon} name="arrowRight" size=${14} /><span>Coordinator</span></span>`;
}
