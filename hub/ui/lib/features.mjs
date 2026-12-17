// Feature switches as the hub sees them (GET /api/features, core/features.mjs): which finished features
// this version shows, and which wait for a later one unless the person turned them on early.
import { createStore, useStore } from './hooks.mjs';
import { action, get } from './api.mjs';

export const features = createStore({ loaded: false, list: [] });

export const featureIsOn = (state, name) => state.list.some((f) => f.name === name && f.on);

/** True when the feature shows. False until the list is loaded, and when it cannot be read. */
export function useFeature(name) {
  return useStore(features, (state) => featureIsOn(state, name));
}

export async function loadFeatures() {
  try {
    const res = await get('/api/features');
    features.set({ loaded: true, list: (res.data && res.data.features) || [] });
  } catch {
    features.set({ loaded: true, list: [] });
  }
}

/** Turn a feature on or off early. Returns the notes of the action; the store follows the answer. */
export async function setFeature(name, on) {
  const res = await action('feature-set', { feature: name, on });
  const list = res && res.data && res.data.result && res.data.result.features;
  if (list) features.set({ loaded: true, list });
  else features.set((state) => ({ ...state, list: state.list.map((f) => (f.name === name ? { ...f, early: on && !f.default, on: f.default || on } : f)) }));
  return res;
}
