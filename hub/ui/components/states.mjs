// Loading, empty, error and stale states. Every card and screen uses these; never a bare spinner.
import { html } from '../vendor/preact-htm.mjs';
import { Icon, Stones, Waymark } from './icons.mjs';
import { Button } from './controls.mjs';
import { Notice } from './page.mjs';

/** <Skeleton lines={3} /> or <Skeleton block height="120px" />: shimmer placeholders shaped like the content. */
export function Skeleton({ lines = 3, block = false, label = 'Loading' }) {
  if (block) return html`<div class="skeleton skeleton-block" role="status" aria-label=${label}></div>`;
  return html`<div class="skeleton-lines" role="status" aria-label=${label}>
    ${Array.from({ length: lines }, (_, i) => html`<span class="skeleton" data-w=${['90', '70', '80', '55', '65'][i % 5]}></span>`)}
  </div>`;
}

/**
 * <EmptyState icon? stones? title body action={{label, onClick|href}} compact? />: teaches what will appear and how to get it.
 * The full state shows the stacked-stone motif (`stones` placed, default 1: "your first stone"); the compact one a line icon.
 */
export function EmptyState({ icon = 'route', stones = 1, title, body, action, compact = false }) {
  return html`<div class=${`state state-empty ${compact ? 'is-compact' : ''}`}>
    <span class="state-glyph" aria-hidden="true">${compact ? html`<${Icon} name=${icon} size=${18} />` : html`<${Stones} placed=${stones} size=${44} />`}</span>
    <div class="state-text">
      <p class="state-title">${title}</p>
      ${body ? html`<p class="state-body">${body}</p>` : null}
    </div>
    ${action ? (action.href
      ? html`<a class="btn btn-secondary btn-sm" href=${action.href}>${action.label}</a>`
      : html`<${Button} size="sm" onClick=${action.onClick} icon=${action.icon}>${action.label}</${Button}>`) : null}
  </div>`;
}

/** <ErrorState error onRetry />: names the problem and the recovery. */
export function ErrorState({ error, onRetry, compact = false, what = 'this' }) {
  const unreachable = error && error.status === 0;
  return html`<div class=${`state state-error ${compact ? 'is-compact' : ''}`} role="alert">
    <span class="state-glyph" aria-hidden="true"><${Waymark} kind="problem" size=${compact ? 16 : 20} /></span>
    <div class="state-text">
      <p class="state-title">${unreachable ? 'Cairn stopped answering' : `Could not load ${what}`}</p>
      <p class="state-body">${unreachable ? 'Open Cairn again (or run "cairn hub" in a terminal), then retry.' : (error && error.message) || 'Unknown error.'}</p>
    </div>
    ${onRetry ? html`<${Button} size="sm" icon="refresh" onClick=${onRetry}>Retry</${Button}>` : null}
  </div>`;
}

/** <StaleNotice text onRefresh busy />: the shared Notice (warn tone) when a view's data is older than expected. */
export function StaleNotice({ text, onRefresh, busy }) {
  return html`<${Notice} tone="warn" className="stale-notice" action=${onRefresh ? { label: busy ? 'Refreshing…' : 'Refresh now', onClick: onRefresh, busy } : null}>${text}</${Notice}>`;
}
