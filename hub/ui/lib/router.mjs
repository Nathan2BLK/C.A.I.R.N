// Hash router: "#/improvements/<id>" -> { name: 'improvements', params: { id } }.
import { useState, useEffect } from '../vendor/preact-htm.mjs';

// Order is the rail order. group: null = main, 'observe', 'system'. `short` is the rail label (12 px, fits 64 px).
export const ROUTES = [
  { name: 'home', path: '/', label: 'Home', icon: 'home', group: null, key: 'h' },
  { name: 'improvements', path: '/improvements', label: 'Improvements', short: 'Improve', icon: 'improve', group: null, key: 'i' },
  { name: 'brain', path: '/brain', label: 'Brain', icon: 'brain', group: null, key: 'b' },
  { name: 'team', path: '/team', label: 'Team', icon: 'team', group: null, key: 't' },
  { name: 'workspace', path: '/workspace', label: 'Workspace', short: 'Sessions', icon: 'terminal', group: null, key: 'w' },
  { name: 'usage', path: '/usage', label: 'Usage', icon: 'usage', group: 'observe', key: 'u' },
  { name: 'quality', path: '/quality', label: 'Quality', icon: 'quality', group: 'observe', key: 'q' },
  { name: 'setup', path: '/setup', label: 'Setup', icon: 'setup', group: 'system', key: 's' },
  { name: 'settings', path: '/settings', label: 'Settings', icon: 'settings', group: 'system', key: ',' },
];

export function parseHash(hash = location.hash) {
  const raw = decodeURIComponent(hash.replace(/^#/, '')) || '/';
  const [pathPart, queryPart = ''] = raw.split('?');
  const segs = pathPart.split('/').filter(Boolean);
  const route = ROUTES.find((r) => r.path === `/${segs[0] || ''}`) || (segs.length ? null : ROUTES[0]);
  return {
    name: route ? route.name : 'not-found',
    route,
    params: { id: segs[1] || null, rest: segs.slice(2) },
    query: Object.fromEntries(new URLSearchParams(queryPart)),
    raw,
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
