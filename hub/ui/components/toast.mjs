// Toasts: short confirmations after an action, with an optional follow-up (for example Undo = revert).
import { html } from '../vendor/preact-htm.mjs';
import { createStore, useStore } from '../lib/hooks.mjs';
import { Icon } from './icons.mjs';

const store = createStore({ items: [] });
let seq = 0;

/** toast({tone:'ok'|'warn'|'error'|'info', title, body?, action?:{label,onClick}, timeout?:ms}) -> id */
export function toast({ tone = 'ok', title, body, action, timeout = 6000 }) {
  const id = ++seq;
  store.set((s) => ({ items: [...s.items.slice(-3), { id, tone, title, body, action }] }));
  if (timeout) setTimeout(() => dismiss(id), timeout);
  return id;
}
export function dismiss(id) { store.set((s) => ({ items: s.items.filter((t) => t.id !== id) })); }

const ICON = { ok: 'check', warn: 'alert', error: 'alert', info: 'info' };

export function Toaster() {
  const { items } = useStore(store);
  return html`<div class="toaster" role="region" aria-label="Notifications" aria-live="polite">
    ${items.map((t) => html`<div class=${`toast tone-${t.tone}`} key=${t.id} role=${t.tone === 'error' ? 'alert' : 'status'}>
      <span class="toast-icon"><${Icon} name=${ICON[t.tone] || 'info'} size=${16} /></span>
      <div class="toast-text"><p class="toast-title">${t.title}</p>${t.body ? html`<p class="toast-body">${t.body}</p>` : null}</div>
      ${t.action ? html`<button type="button" class="toast-action" onClick=${() => { t.action.onClick(); dismiss(t.id); }}>${t.action.label}</button>` : null}
      <button type="button" class="toast-close" aria-label="Dismiss" onClick=${() => dismiss(t.id)}><${Icon} name="close" size=${14} /></button>
    </div>`)}
  </div>`;
}
