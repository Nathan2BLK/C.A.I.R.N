// Shared hooks and a tiny store. No framework beyond Preact hooks.
import { useState, useEffect, useCallback, useRef } from '../vendor/preact-htm.mjs';
import { get } from './api.mjs';

// A minimal observable store: store.get(), store.set(patch|fn), store.subscribe(fn).
export function createStore(initial) {
  let value = initial;
  const subs = new Set();
  return {
    get: () => value,
    set(next) {
      value = typeof next === 'function' ? next(value) : { ...value, ...next };
      subs.forEach((fn) => fn(value));
    },
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
}

export function useStore(store, select = (v) => v) {
  const [val, setVal] = useState(() => select(store.get()));
  const selRef = useRef(select);
  selRef.current = select;
  useEffect(() => store.subscribe((v) => setVal(selRef.current(v))), [store]);
  return val;
}

// Cache across screens so navigating back is instant; a reload revalidates.
const cache = new Map();
const resourceSubs = new Map();
export function invalidate(prefix) {
  for (const key of [...cache.keys()]) if (key.startsWith(prefix)) cache.delete(key);
  for (const [key, fns] of resourceSubs) if (key.startsWith(prefix)) fns.forEach((fn) => fn());
}

/**
 * useResource('/api/overview') -> { status: 'loading'|'ready'|'error', env, data, error, reload, refreshing }
 * env is the full cairn.hub/1 envelope; data is env.data.
 */
export function useResource(path, { skip = false } = {}) {
  const cached = path ? cache.get(path) : null;
  const [st, setSt] = useState(() => (cached ? { status: 'ready', env: cached, error: null, refreshing: false } : { status: skip ? 'idle' : 'loading', env: null, error: null, refreshing: false }));
  const seq = useRef(0);

  const load = useCallback(async (soft) => {
    if (!path || skip) return;
    const id = ++seq.current;
    setSt((s) => (soft && s.env ? { ...s, refreshing: true } : { status: 'loading', env: s.env, error: null, refreshing: false }));
    try {
      const env = await get(path);
      cache.set(path, env);
      if (id === seq.current) setSt({ status: 'ready', env, error: null, refreshing: false });
    } catch (error) {
      if (id === seq.current) setSt((s) => ({ status: s.env ? 'ready' : 'error', env: s.env, error, refreshing: false }));
    }
  }, [path, skip]);

  useEffect(() => {
    if (!path || skip) return undefined;
    if (cache.has(path)) setSt({ status: 'ready', env: cache.get(path), error: null, refreshing: false });
    load(cache.has(path));
    const fns = resourceSubs.get(path) || new Set();
    const fn = () => load(true);
    fns.add(fn); resourceSubs.set(path, fns);
    return () => fns.delete(fn);
  }, [path, skip, load]);

  return { ...st, data: st.env ? st.env.data : null, reload: () => load(true) };
}

// Ticking clock; one interval shared by every subscriber.
const clockSubs = new Set();
let clockTimer = null;
export function useNow(intervalMs = 15000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const fn = () => setNow(new Date());
    clockSubs.add(fn);
    if (!clockTimer) clockTimer = setInterval(() => clockSubs.forEach((f) => f()), intervalMs);
    return () => { clockSubs.delete(fn); if (!clockSubs.size) { clearInterval(clockTimer); clockTimer = null; } };
  }, [intervalMs]);
  return now;
}

export function useMediaQuery(query) {
  const [match, setMatch] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const fn = () => setMatch(mq.matches);
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, [query]);
  return match;
}
