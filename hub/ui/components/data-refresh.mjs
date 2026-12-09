// Whole-page refresh indicator with a manual refresh button ('r' key). Says only when this page last
// re-asked the server (soft, auto-refresh or manual) -- not whether a given card's own data is current;
// that is the per-card ".freshness" badge, driven by that resource's own generatedAt.
import { html } from '../vendor/preact-htm.mjs';
import { relTime } from '../lib/format.mjs';
import { Icon } from './icons.mjs';

export function DataRefresh({ lastUpdated, onRefresh, refreshing }) {
  const updated = lastUpdated ? relTime(lastUpdated) : 'never';
  return html`<div class="data-refresh" role="status" aria-live="polite" aria-atomic="false">
    <span class="refresh-time" title=${lastUpdated || 'No data yet'}>Page refreshed ${updated}</span>
    <button class="refresh-btn ${refreshing ? 'is-refreshing' : ''}" type="button" onClick=${onRefresh} 
      disabled=${refreshing} aria-label="Refresh data (press R)" title="Refresh now · press R">
      <${Icon} name="refresh" size=${14} />
      <span class="sr-only">${refreshing ? 'Refreshing…' : 'Refresh'}</span>
    </button>
  </div>`;
}
