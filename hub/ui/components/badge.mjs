// Badges: status words, precision (exact or estimated), freshness. Never colour alone: every badge has a word and a glyph.
import { html } from '../vendor/preact-htm.mjs';
import { Icon, Waymark, TONE_WAYMARK } from './icons.mjs';
import { freshness, fmtDateTime } from '../lib/format.mjs';
import { useNow } from '../lib/hooks.mjs';

// The glyph of a badge is a waymark (shape = meaning): ok two bars, warn bent bar, error cross,
// attention filled blaze, info ring. Neutral and accent badges carry no glyph unless an icon is given.
const TONE_GLYPH = { ok: true, warn: true, error: true, attention: true, info: true, neutral: false, accent: false };

/** <Badge tone="ok|warn|error|attention|info|neutral|accent" icon? (line icon name, or null for none) title?>text</Badge> */
export function Badge({ tone = 'neutral', icon, title, children, className = '' }) {
  const glyph = icon === undefined
    ? (TONE_GLYPH[tone] ? html`<${Waymark} kind=${TONE_WAYMARK[tone]} size=${12} />` : null)
    : (icon ? html`<${Icon} name=${icon} size=${12} />` : null);
  return html`<span class=${`badge badge-${tone} ${className}`} title=${title}>${glyph}<span>${children}</span></span>`;
}

/** <Precision exact={true|false} /> renders "exact" or "estimated" with a definition in the title. */
export function Precision({ exact, compact = false }) {
  return exact
    ? html`<span class="precision precision-exact" title="Exact: read from the tool's own totals.">${compact ? 'exact' : 'exact'}</span>`
    : html`<span class="precision precision-est" title="Estimated: computed from tokens because the tool does not report credits.">${compact ? 'est.' : 'estimated'}</span>`;
}

/**
 * <Freshness at="ISO" staleAfter={minutes} label? />
 * Shows "updated 5 min ago"; turns into a warning chip when older than staleAfter.
 */
export function Freshness({ at, staleAfter = 1440, prefix = 'Updated' }) {
  const now = useNow(30000);
  const f = freshness(at, staleAfter, now);
  const abs = at ? fmtDateTime(at) : 'never';
  return html`<span class=${`freshness ${f.stale ? 'is-stale' : ''}`} title=${`${prefix} ${abs}`}>
    ${f.stale ? html`<${Icon} name="clock" size=${12} />` : html`<span class="freshness-dot" aria-hidden="true"></span>`}
    <span>${f.stale ? (at ? `Stale, ${f.label}` : 'No data yet') : f.label}</span>
  </span>`;
}

const STATUS = {
  ok: ['ok', 'OK'], installed: ['ok', 'Installed'], met: ['ok', 'Met'], pass: ['ok', 'Pass'], done: ['ok', 'Done'],
  warn: ['warn', 'Check'], 'not met': ['warn', 'Not met'], fail: ['error', 'Fail'], error: ['error', 'Error'], failed: ['error', 'Failed'],
  'insufficient data': ['neutral', 'Not enough data'], unclear: ['neutral', 'No clear change'], 'no-evidence': ['neutral', 'No evidence'], manual: ['neutral', 'Manual'],
  proposed: ['attention', 'Waiting for you'], accepted: ['ok', 'Accepted'], rejected: ['neutral', 'Rejected'], reverted: ['neutral', 'Reverted'],
  info: ['info', 'Info'], todo: ['neutral', 'To do'], blocked: ['warn', 'Blocked'],
};

/** <StatusBadge status="ok|warn|met|not met|proposed|…" label? /> maps product statuses to tone + word. */
export function StatusBadge({ status, label }) {
  const [tone, word] = STATUS[status] || ['neutral', status];
  return html`<${Badge} tone=${tone}>${label || word}</${Badge}>`;
}
