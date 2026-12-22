// Shared hooks and a tiny store. No framework beyond Preact hooks.
import { toolsFacts } from './model-tools.mjs';
import { useState, useEffect, useCallback, useRef, useMemo } from '../vendor/preact-htm.mjs';
import { get } from './api.mjs';
import { createWait } from './wait.mjs';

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
const cacheTimestamps = new Map(); // Track when each resource was fetched
const resourceSubs = new Map();

// Resource path prefixes that refresh on their own while a screen reads them. Matched against the
// request path with its query string stripped, so `/api/usage?days=30` matches `/api/usage`.
// Short but cheap: a plain GET, soft (no loading flash, see useResource's `soft` reload), paused while
// the tab is hidden, and always a true refetch (bypasses the cache, never serves a stale copy).
export const AUTO_REFRESH_INTERVALS = [
  ['/api/overview', 60 * 1000],
  ['/api/usage', 60 * 1000],
  ['/api/quality', 60 * 1000],
  ['/api/proposals', 60 * 1000],
  ['/api/schedules', 60 * 1000],
];

export const basePath = (path) => String(path || '').split('?')[0];

/** The auto-refresh interval (ms) for a request path, or null when it does not refresh on its own. */
export function autoRefreshInterval(path) {
  const base = basePath(path);
  const hit = AUTO_REFRESH_INTERVALS.find(([prefix]) => base === prefix || base.startsWith(`${prefix}/`));
  return hit ? hit[1] : null;
}

const isHidden = () => typeof document !== 'undefined' && document.hidden === true;

// path -> interval id, or null when the path auto-refreshes but is currently paused (tab hidden).
const autoRefreshTimers = new Map();

function tick(path) {
  const fns = resourceSubs.get(path);
  if (fns) fns.forEach((fn) => fn()); // soft reload: a real refetch, see useResource's load(true)
}

function startAutoRefresh(path) {
  if (!path || autoRefreshTimers.has(path)) return;
  const interval = autoRefreshInterval(path);
  if (!interval) return;
  autoRefreshTimers.set(path, isHidden() ? null : setInterval(() => tick(path), interval));
}

function stopAutoRefresh(path) {
  const timer = autoRefreshTimers.get(path);
  if (timer) clearInterval(timer);
  autoRefreshTimers.delete(path);
}

// Hidden tab: stop every timer (no point polling what nobody can see). Visible again: restart them
// and refetch at once, so the data is not stale from the time spent paused.
function pauseAutoRefresh() {
  for (const [path, timer] of autoRefreshTimers) {
    if (timer) clearInterval(timer);
    autoRefreshTimers.set(path, null);
  }
}
function resumeAutoRefresh() {
  for (const [path, timer] of autoRefreshTimers) {
    if (timer) continue;
    const interval = autoRefreshInterval(path);
    if (!interval) continue;
    autoRefreshTimers.set(path, setInterval(() => tick(path), interval));
    tick(path);
  }
}

/**
 * Wires one subscriber into the shared auto-refresh for `path`: starts the timer the first time
 * anyone subscribes (a no-op when `path` does not auto-refresh), stops it once the last subscriber
 * leaves. Returns an unsubscribe function. Factored out of useResource's effect so the pause-on-hidden
 * and resume-on-focus behaviour (see setupVisibilityHandlers below) can be exercised directly in a
 * test, without a Preact render or a DOM: test/hub-lot-fixes.test.mjs calls this and then fakes
 * document.hidden and a visibilitychange event.
 */
export function registerAutoRefresh(path, onTick) {
  const fns = resourceSubs.get(path) || new Set();
  fns.add(onTick);
  resourceSubs.set(path, fns);
  startAutoRefresh(path);
  return () => { fns.delete(onTick); if (!fns.size) stopAutoRefresh(path); };
}

/** Reads everything under `prefix` again. The promise ends when what is on screen shows the new data (or failed to load). */
export function invalidate(prefix) {
  for (const key of [...cache.keys()]) if (key.startsWith(prefix)) cache.delete(key);
  const reads = [];
  for (const [key, fns] of resourceSubs) if (key.startsWith(prefix)) fns.forEach((fn) => reads.push(fn()));
  return Promise.allSettled(reads);
}

export function getResourceTimestamp(path) {
  return cacheTimestamps.get(path) || null;
}

/**
 * useResource('/api/overview') -> { status: 'loading'|'ready'|'error', env, data, error, reload, refreshing, lastUpdated }
 * env is the full cairn.hub/1 envelope; data is env.data. lastUpdated is the ISO timestamp when data was fetched.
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
      cacheTimestamps.set(path, new Date().toISOString());
      if (id === seq.current) setSt({ status: 'ready', env, error: null, refreshing: false });
    } catch (error) {
      if (id === seq.current) setSt((s) => ({ status: s.env ? 'ready' : 'error', env: s.env, error, refreshing: false }));
    }
  }, [path, skip]);

  useEffect(() => {
    if (!path || skip) return undefined;
    if (cache.has(path)) setSt({ status: 'ready', env: cache.get(path), error: null, refreshing: false });
    load(cache.has(path));
    return registerAutoRefresh(path, () => load(true));
  }, [path, skip, load]);

  return { ...st, data: st.env ? st.env.data : null, reload: () => load(true), lastUpdated: cacheTimestamps.get(path) };
}

/**
 * useConfiguredTools() -> Set of tool ids ('copilot', 'kiro', 'vscode', 'claude-code') that are on this
 * laptop (the tool itself was found, core/tools/presence.mjs) and have Cairn's files: the same facts the
 * Setup screen's "Your AI tools" check reads (GET /api/install, doctor.tools[]; lib/model-setup.mjs).
 * Used to decide whether a unit label may say "Copilot" or "Kiro" by name, instead of naming a tool
 * nobody has.
 */
export function useConfiguredTools() {
  const { data } = useResource('/api/install');
  return useMemo(() => new Set(toolsFacts(data && data.doctor).configured), [data]);
}

/** useToolFacts() -> lib/model-tools.mjs toolsFacts(): present tools (lead first), lead, names. */
export function useToolFacts() {
  const { data } = useResource('/api/install');
  return useMemo(() => toolsFacts(data && data.doctor), [data]);
}

/**
 * useAsk() -> { request, ask(request), close(), finish(shown) } for a screen that owns a preview dialog
 * (SetupPreviewDialog, PackSourceDialog). Return ask()'s promise from the click handler: the control stays busy
 * from the confirmation until `shown` ends (what invalidate() returns), or lets go at once on close().
 */
export function useAsk() {
  const [request, setRequest] = useState(null);
  const current = useRef(null);
  const take = () => { const r = current.current; current.current = null; setRequest(null); return r; };
  const close = () => { const r = take(); if (r) r.wait.end(); };
  const ask = (next) => {
    close();
    const wait = createWait();
    current.current = { key: Date.now(), ...next, wait };
    setRequest(current.current);
    return wait.promise;
  };
  const finish = (shown) => { const r = take(); if (r) Promise.resolve(shown).then(r.wait.end, r.wait.end); };
  return { request, ask, close, finish };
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

// Detect window focus/visibility: pause polling in a hidden tab (no point refreshing what nobody can
// see) and resume it, with an immediate refetch, the moment the tab comes back or the window regains
// focus. One set of listeners for the whole app.
let visibilityWired = false;
function setupVisibilityHandlers() {
  if (visibilityWired) return; // only set up once
  visibilityWired = true;

  const refreshOnFocus = () => {
    if (isHidden()) return;
    resumeAutoRefresh();
  };

  window.addEventListener('focus', refreshOnFocus);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pauseAutoRefresh();
    else refreshOnFocus();
  });
}

// Call this once when the app initializes
export function initVisibilityRefresh() {
  setupVisibilityHandlers();
}
