// Feature switches as the hub sees them (GET /api/features, core/features.mjs): which finished features
// this version shows, and which wait for a later one unless the person turned them on early.
import { createStore, useStore } from './hooks.mjs';
import { action, apiMode, get } from './api.mjs';
import { routeShown } from './router.mjs';

export const features = createStore({ loaded: false, list: [] });

export const featureIsOn = (state, name) => state.list.some((f) => f.name === name && f.on);

/** True when the feature shows. False until the list is loaded, and when it cannot be read. */
export function useFeature(name) {
  return useStore(features, (state) => featureIsOn(state, name));
}

export async function loadFeatures() {
  try {
    const res = await get('/api/features');
    let list = (res.data && res.data.features) || [];
    // Sample data only: `?mock&features=packs,create` (or `all`) shows switched-off features, for screenshots and checks.
    const asked = apiMode().mode === 'mock' ? new URLSearchParams(location.search).get('features') : null;
    if (asked) {
      const names = asked.split(',').map((x) => x.trim());
      list = list.map((f) => (names.includes('all') || names.includes(f.name) ? { ...f, early: true, on: true } : f));
    }
    features.set({ loaded: true, list });
  } catch {
    features.set({ loaded: true, list: [] });
  }
}

/** Turn a feature on or off early. Returns the notes of the action; the store follows the answer. */
export async function setFeature(name, on) {
  const res = await action('feature-set', { feature: name, on });
  const list = res && res.data && res.data.result && res.data.result.features;
  if (list) features.set({ loaded: true, list });
  else features.set((state) => ({ ...state, list: state.list.map((f) => (f.name === name ? { ...f, early: on, on } : f)) }));
  return res;
}

/** `(name) => boolean` for a list of things that may each wait for a feature: no name always shows. */
export function useFeatures() {
  const state = useStore(features);
  return (name) => !name || featureIsOn(state, name);
}

/** True when a route shows now (lib/router.mjs `feature`): a route without one always does. */
export const routeShownNow = (route) => routeShown(route, features.get());

/** The routes the rail shows now, following the feature list as it loads or changes. */
export function useShownRoutes(routes) {
  return useStore(features, (state) => routes.filter((r) => routeShown(r, state)).map((r) => r.name).join(' '));
}
