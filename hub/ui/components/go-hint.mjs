// <GoHint open current />: after "g", the keys that go somewhere, shown where the eyes already are (above the
// bottom edge), so nobody has to remember them. The same keys are in the shortcuts sheet ("?").
import { html } from '../vendor/preact-htm.mjs';
import { ROUTES } from '../lib/router.mjs';
import { useShownRoutes } from '../lib/features.mjs';
import { goKeys } from '../lib/model-control.mjs';
import { Kbd } from './controls.mjs';

export function GoHint({ open, current }) {
  const shown = useShownRoutes(ROUTES).split(' ');
  if (!open) return null;
  const keys = goKeys(ROUTES, (r) => shown.includes(r.name));
  return html`<div class="go-hint lift-in" role="status" aria-label="Go to: press the key of a screen">
    <span class="go-hint-lead"><${Kbd}>g</${Kbd}> then</span>
    <ul class="go-hint-keys">
      ${keys.map((k) => html`<li key=${k.key} class=${ROUTES.find((r) => r.key === k.key).name === current ? 'is-current' : ''}><${Kbd}>${k.key}</${Kbd}><span>${k.label}</span></li>`)}
    </ul>
    <span class="go-hint-end"><${Kbd}>Esc</${Kbd}> to stay</span>
  </div>`;
}
