// Card and KPI. The card anatomy is fixed by the product: header (title, freshness, menu), body, footer (source command).
import { html } from '../vendor/preact-htm.mjs';
import { Freshness } from './badge.mjs';
import { CommandHint } from './controls.mjs';
import { Skeleton, ErrorState } from './states.mjs';

/**
 * <Card title="Needs attention" count={2} generatedAt staleAfter source="cairn doctor --json"
 *       actions={vnode} status="loading|ready|error" error onRetry className>children</Card>
 * - status drives the built-in loading and error states so screens do not repeat them.
 * - source is the CLI command behind the card (in the footer, copyable). It shows only when Settings >
 *   "Show commands" is on (html[data-commands="on"]); a footer holding nothing else is hidden with it.
 */
export function Card({ id, title, count, generatedAt, staleAfter, source, actions, status = 'ready', error, onRetry, children, className = '', flush = false, headingLevel = 2, footer }) {
  const H = `h${headingLevel}`;
  const headId = id ? `card-${id}-title` : undefined;
  return html`<section class=${`card ${flush ? 'card-flush' : ''} ${className}`} aria-labelledby=${headId} data-card=${id}>
    <header class="card-head">
      <${H} class="card-title" id=${headId}>${title}${count !== undefined && count !== null ? html`<span class="card-count num">${count}</span>` : null}</${H}>
      <div class="card-head-meta">
        ${generatedAt !== undefined ? html`<${Freshness} at=${generatedAt} staleAfter=${staleAfter} />` : null}
        ${actions}
      </div>
    </header>
    <div class="card-body">
      ${status === 'loading' ? html`<${Skeleton} lines=${4} />` : status === 'error' ? html`<${ErrorState} error=${error} onRetry=${onRetry} compact what=${title.toLowerCase()} />` : children}
    </div>
    ${source || footer ? html`<footer class=${`card-foot ${footer ? '' : 'is-source-only'}`}>${footer}${source ? html`<${CommandHint} cmd=${source} source />` : null}</footer>` : null}
  </section>`;
}

/**
 * KpiStrip and Kpi are the shared StatStrip and Stat (components/page.mjs), kept under their old names.
 * <KpiStrip items={[{id,label,value,unit,precision:true|false|null,delta:{text,tone},hint,href,visual}]} />
 */
export { StatStrip as KpiStrip, Stat as Kpi } from './page.mjs';
