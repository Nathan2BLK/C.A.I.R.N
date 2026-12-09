// Brain switcher: which registered brain (own vault, or one registered with `cairn brain brains add`)
// a search, get and context call reads by default. Reads GET /api/brain/brains; switches with the
// brain-use action (preview, then confirm, same as every other mutating action in the hub).
import { html, useState } from '../vendor/preact-htm.mjs';
import { useResource } from '../lib/hooks.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { Button } from './controls.mjs';
import { Badge } from './badge.mjs';
import { ErrorState } from './states.mjs';
import { Icon } from './icons.mjs';

const KIND_TONE = { own: 'ok', team: 'neutral', pod: 'neutral', provider: 'warn' };

/** <BrainSwitcher /> a compact list of brains with kind/access, and a Switch button on each. */
export function BrainSwitcher() {
  const res = useResource('/api/brain/brains');
  const [pending, setPending] = useState(null);

  if (res.status === 'loading' && !res.env) return html`<p class="muted small">Loading brains…</p>`;
  if (!res.env) return html`<${ErrorState} compact error=${res.error} onRetry=${res.reload} what="the brains list" />`;

  const { brains } = res.data;
  const switchTo = (brain) => {
    if (brain.active) return;
    setPending(brain.id);
    confirmAction({
      action: 'brain-use',
      params: { id: brain.id },
      title: 'Switch the active brain',
      verb: 'Switch',
      tone: 'primary',
      invalidates: ['/api/brain/'],
      done: () => setPending(null),
    });
  };

  return html`<ul class="brain-switcher" aria-label="Registered brains">
    ${brains.map((brain) => html`<li class=${`brain-switcher-row ${brain.active ? 'is-active' : ''}`} key=${brain.id}>
      <div class="brain-switcher-id">
        <${Icon} name="brain" size=${15} />
        <span>${brain.id}</span>
        <${Badge} tone=${KIND_TONE[brain.kind] || 'neutral'}>${brain.kind || 'unknown'}</${Badge}>
        <${Badge} tone=${brain.access === 'write' ? 'ok' : 'neutral'}>${brain.access || 'unknown access'}</${Badge}>
        ${brain.urlBacked ? html`<${Badge} tone="warn">url (unsupported)</${Badge}>` : null}
        ${brain.reachable === false ? html`<${Badge} tone="warn">unreachable</${Badge}>` : null}
      </div>
      ${brain.active
        ? html`<${Badge} tone="ok">Active</${Badge}>`
        : html`<${Button} size="sm" variant="secondary" busy=${pending === brain.id}
            disabled=${brain.urlBacked} onClick=${() => switchTo(brain)}>
            Switch
          </${Button}>`}
    </li>`)}
  </ul>`;
}
