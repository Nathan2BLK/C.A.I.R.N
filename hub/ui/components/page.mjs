// Page anatomy shared by every screen: PageHeader (title, plain lede, the screen's actions, the sample-data
// notice), StatStrip (one connected strip of numbers) and Notice (one inline message style for sample data,
// stale data and other facts about the page). Rendered from the first paint so nothing is pushed down later.
import { Ticker } from './ticker.mjs';
import { html } from '../vendor/preact-htm.mjs';
import { apiMode } from '../lib/api.mjs';
import { Precision } from './badge.mjs';
import { Button } from './controls.mjs';
import { Icon, Waymark } from './icons.mjs';

const NOTICE_ICON = { info: 'info', sample: 'info', warn: 'clock', ok: 'check', error: 'alert' };
// Status tones carry waymarks (shape = meaning); sample data keeps the dashed "not real yet" hollow bar.
const NOTICE_WAYMARK = { sample: 'pending', ok: 'ok', error: 'problem', info: 'info' };

/**
 * <Notice tone="info|sample|warn|ok|error" icon? action={{label, onClick, busy}}>text</Notice>
 * One line of context about the page; the sample-data notice uses tone="sample" everywhere.
 */
export function Notice({ tone = 'info', icon, action, children, className = '' }) {
  return html`<div class=${`notice notice-${tone} ${className}`} role="note">
    <span class="notice-glyph" aria-hidden="true">${icon ? html`<${Icon} name=${icon} size=${14} />` : NOTICE_WAYMARK[tone] ? html`<${Waymark} kind=${NOTICE_WAYMARK[tone]} size=${14} />` : html`<${Icon} name=${NOTICE_ICON[tone] || 'info'} size=${14} />`}</span>
    <span class="notice-text">${children}</span>
    ${action ? html`<${Button} size="sm" variant="ghost" busy=${action.busy} onClick=${action.onClick}>${action.label}</${Button}>` : null}
  </div>`;
}

export const SAMPLE_TEXT = 'Sample data: invented numbers in the real shapes. Actions show example previews; nothing on this laptop changes.';

/** The sample-data notice, only in sample-data mode. `text` adds what is specific to the screen. */
export function SampleNotice({ text }) {
  if (apiMode().mode !== 'mock') return null;
  return html`<${Notice} tone="sample">${text || SAMPLE_TEXT}</${Notice}>`;
}

/**
 * <PageHeader title lede actions sample? id? display?>extra</PageHeader>
 * Every screen starts with it: one h1, a plain lede, the screen's actions (one primary at most) and,
 * in sample-data mode, the sample notice under the lede.
 */
export function PageHeader({ title, lede, actions, sample, id = 'page-title', className = '', children }) {
  return html`<header class=${`page-head ${className}`}>
    <div class="page-head-text">
      <h1 id=${id}>${title}</h1>
      ${lede ? html`<p class="lede">${lede}</p>` : null}
      ${children}
      ${sample === false ? null : html`<${SampleNotice} text=${sample} />`}
    </div>
    ${actions ? html`<div class="page-head-actions">${actions}</div>` : null}
  </header>`;
}

/**
 * <StatStrip label items={[{id, label, value, unit?, precision?, tone?, status?, hint?, href?, onClick?}]} />
 * One connected strip of numbers (Home, Usage, Brain, Team). A stat is a link (href), a button (onClick) or text.
 */
export function StatStrip({ items, label = 'Key numbers', className = '' }) {
  return html`<section class=${`kpi-strip ${className}`} aria-label=${label} data-cells=${items.length}>
    ${items.map((k) => html`<${Stat} key=${k.id} ...${k} />`)}
  </section>`;
}


export function Stat({ label, value, unit, precision, delta, hint, href, onClick, visual, status, tone }) {
  const Tag = href ? 'a' : onClick ? 'button' : 'div';
  return html`<${Tag} class=${`kpi ${href || onClick ? 'is-link' : ''} ${tone ? `has-tone tone-box-${tone}` : ''}`} href=${href} type=${onClick ? 'button' : undefined} onClick=${onClick}>
    <span class="kpi-label">${label}${precision === true || precision === false ? html` <${Precision} exact=${precision} compact />` : null}</span>
    <span class="kpi-value-row">
      ${tone ? html`<span class=${`kpi-glyph tone-${tone}`} aria-hidden="true"><${Waymark} tone=${tone} size=${14} /></span>` : null}
      <span class="kpi-value num"><${Ticker} value=${value} /></span>${unit ? html`<span class="kpi-unit">${unit}</span>` : null}
      ${visual ? html`<span class="kpi-visual" aria-hidden="true">${visual}</span>` : null}
    </span>
    <span class="kpi-foot">
      ${status || null}
      ${delta ? html`<span class=${`kpi-delta tone-${delta.tone || 'neutral'}`}>${delta.icon ? html`<${Icon} name=${delta.icon} size=${12} />` : null}${delta.text}</span>` : null}
      ${hint ? html`<span class="kpi-hint">${hint}</span>` : null}
    </span>
  </${Tag}>`;
}
