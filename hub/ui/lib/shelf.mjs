// The shelf: preview cards a person keeps aside, across screens, to look at them again or compare them.
// Kept in memory only: a card is what was true when it was kept, so nothing old comes back after a restart.
import { createStore } from './hooks.mjs';
import { thingKind } from './things.mjs';
import { keptInfo } from './shelf-model.mjs';

export const SHELF_MAX = 4;
export const shelf = createStore({ items: [], comparing: null, catching: false });

/** -> 'kept' | 'already' | 'full' */
export function keep(info) {
  const { items } = shelf.get();
  const key = info.key.replace(/^kept:/, '');
  if (items.some((i) => i.key === key)) return 'already';
  if (items.length >= SHELF_MAX) return 'full';
  shelf.set({ items: [...items, keptInfo({ ...info, key })] });
  return 'kept';
}
export const letGo = (key) => shelf.set((s) => ({ ...s, items: s.items.filter((i) => i.key !== key), comparing: null }));
export const clearShelf = () => shelf.set({ items: [], comparing: null });
export const canKeep = (key) => thingKind(key) !== 'screen' && thingKind(key) !== 'kept';
