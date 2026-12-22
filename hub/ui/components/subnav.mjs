// Local tabs for long screens (Usage, Team, Quality): links that keep the view in the address, so a
// reload or a shared link opens the same tab. <SubNav label base current tabs=[{id,label,count?}] query? />
import { html, useRef } from '../vendor/preact-htm.mjs';
import { useGlide } from './controls.mjs';

/** "#/usage?view=sessions&tool=kiro" from a base route and query (empty and default values dropped). */
export function viewHref(base, query = {}) {
  const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== 'all'));
  const s = q.toString();
  return `#/${base}${s ? `?${s}` : ''}`;
}

/** Replace the address without a history entry, then let the router re-render. */
export function replaceQuery(base, query) {
  const next = viewHref(base, query);
  if (location.hash !== next) { history.replaceState(history.state, '', next); dispatchEvent(new HashChangeEvent('hashchange')); }
}

export function SubNav({ label, base, current, tabs, query = {} }) {
  const ref = useRef(null);
  useGlide(ref, '.subnav-tab.is-current', `${current}|${tabs.map((t) => `${t.label}${t.count ?? ''}`).join('|')}`);
  return html`<nav ref=${ref} class="subnav" aria-label=${label}>
    ${tabs.map((t, i) => html`<a class=${`subnav-tab ${t.id === current ? 'is-current' : ''}`} key=${t.id}
      href=${viewHref(base, { ...query, view: i === 0 ? undefined : t.id })} aria-current=${t.id === current ? 'page' : undefined}>
      <span>${t.label}</span>${t.count !== undefined && t.count !== null ? html`<span class="subnav-count num">${t.count}</span>` : null}
    </a>`)}
  </nav>`;
}
