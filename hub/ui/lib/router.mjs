// Hash router: "#/improvements/<id>" -> { name: 'improvements', params: { id } }.
import { useState, useEffect } from '../vendor/preact-htm.mjs';

// Order is the rail order. group: null = main, 'observe', 'system'; 'none' = a screen the rail does not show. `short` is the rail label (12 px, fits 64 px).
// `feature`: the screen waits for that feature switch (core/features.mjs); off, the rail, the palette and `g` keys leave it out.
export const ROUTES = [
  { name: 'home', path: '/', label: 'Home', icon: 'home', group: null, key: 'h' },
  // Control: what the agents do, what they may do, the models and the spend, on one screen (screens/control.mjs).
  { name: 'control', path: '/control', label: 'Control', icon: 'control', group: null, key: 'k' },
  { name: 'improvements', path: '/improvements', label: 'Improvements', short: 'Improve', icon: 'improve', group: null, key: 'i' },
  { name: 'brain', path: '/brain', label: 'Brain', icon: 'brain', group: null, key: 'b' },
  // Packs and Create are flagship screens: on the rail once their feature is on (`feature`, lib/features.mjs).
  { name: 'packs', path: '/packs', label: 'Packs', icon: 'pack', group: null, key: 'p' },
  { name: 'create', path: '/create', label: 'Create', icon: 'plus', group: null, key: 'c' },
  { name: 'team', path: '/team', label: 'Team', icon: 'team', group: null, key: 't' },
  { name: 'workspace', path: '/workspace', label: 'Workspace', short: 'Sessions', icon: 'terminal', group: null, key: 'w' },
  { name: 'scheduled', path: '/scheduled', label: 'Scheduled', short: 'Schedule', icon: 'clock', group: null, key: 'd' },
  { name: 'usage', path: '/usage', label: 'Usage', icon: 'usage', group: 'observe', key: 'u' },
  { name: 'quality', path: '/quality', label: 'Quality', icon: 'quality', group: 'observe', key: 'q' },
  // Feedback sits with Setup and Settings: it is about Cairn itself, not about your work.
  { name: 'feedback', path: '/feedback', label: 'Feedback', short: 'Feedback', icon: 'note', group: 'system', key: 'f' },
  { name: 'setup', path: '/setup', label: 'Setup', icon: 'setup', group: 'system', key: 's' },
  { name: 'settings', path: '/settings', label: 'Settings', icon: 'settings', group: 'system', key: ',' },
  // Not on the rail: the top bar's "What's new" button, the palette and `g n` open it.
  // Not on the rail either: the guided setup opens by itself on a first run, then from Home, Settings and the palette.
  { name: 'welcome', path: '/welcome', label: 'Guided setup', icon: 'route', group: 'none', key: 'o' },
  { name: 'whats-new', path: '/whats-new', label: "What's new", icon: 'spark', group: 'none', key: 'n' },
];

/** True when a route shows with this feature list (`{ list: [{ name, on }] }`): a route without `feature` always does. */
export const routeShown = (route, state = { list: [] }) => !route || !route.feature || (state.list || []).some((f) => f.name === route.feature && f.on);

// One path segment, decoded; a malformed "%" sequence (a hand-edited bookmark, "100% uptime" pasted raw)
// stays as typed instead of throwing, so the address ends on "This page does not exist", never a blank app.
function decodeSegment(seg) {
  try { return decodeURIComponent(seg); } catch { return seg; }
}

/**
 * "#/brain/note%20x?q=R%26D" -> { name, route, params: { id, rest }, query, raw }. Path and query are split
 * before decoding, so an encoded "&", "+", "?" or "#" inside a value stays part of that value.
 */
export function parseHash(hash = location.hash) {
  const text = String(hash || '').replace(/^#/, '');
  const cut = text.indexOf('?');
  const pathPart = cut === -1 ? text : text.slice(0, cut);
  const queryPart = cut === -1 ? '' : text.slice(cut + 1);
  const segs = pathPart.split('/').filter(Boolean).map(decodeSegment);
  const route = ROUTES.find((r) => r.path === `/${segs[0] || ''}`) || (segs.length ? null : ROUTES[0]);
  return {
    name: route ? route.name : 'not-found',
    route,
    params: { id: segs[1] || null, rest: segs.slice(2) },
    query: Object.fromEntries(new URLSearchParams(queryPart)),
    raw: `/${segs.join('/')}${queryPart ? `?${queryPart}` : ''}`,
  };
}

export function href(name, id) {
  const r = ROUTES.find((x) => x.name === name);
  if (!r) return '#/';
  return `#${r.path}${id ? `/${encodeURIComponent(id)}` : ''}`;
}

export function navigate(name, id) { location.hash = href(name, id).slice(1); }

export function useRoute() {
  const [route, setRoute] = useState(() => parseHash());
  useEffect(() => {
    const fn = () => setRoute(parseHash());
    addEventListener('hashchange', fn);
    return () => removeEventListener('hashchange', fn);
  }, []);
  return route;
}
