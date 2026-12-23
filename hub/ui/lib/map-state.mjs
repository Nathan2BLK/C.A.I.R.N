// The brain map canvas keeps one mutable state object (size, zoom, pan, layout, animation handle) for as long as
// the canvas is on screen. The resize observer, the wheel listener and the animation loop all close over that
// object, so it must never be replaced: when a reload brings a new graph, `adoptGraph` swaps the graph and the
// layout inside the same object and keeps what belongs to the canvas itself (its size and its frame request).
// Replacing the object left the old closures drawing the old layout onto the same canvas, next to the new one:
// the same map twice. No DOM: `node --test` runs it.

/** The state of a fresh canvas for `base`, laid out by `sim`. */
export function newMapState(base, sim) {
  return { base, sim, k: 1, tx: 0, ty: 0, w: 300, h: 300, dpr: 1, hover: -1, mark: -1, drag: null, raf: 0, autoFit: true, fitted: false, dirty: true, zones: false, fly: null, names: new Map(), back: [null, null], drawn: 0 };
}

/**
 * Point `state` at a new graph and layout, in place. What the canvas owns (size, pixel density, the pending
 * animation frame) stays; what belonged to the old graph (hover, drag, zoom and pan) starts over.
 * @returns {boolean} true when the graph changed
 */
export function adoptGraph(state, base, sim) {
  if (state.base === base) return false;
  Object.assign(state, { base, sim, k: 1, tx: 0, ty: 0, hover: -1, mark: -1, drag: null, autoFit: true, fitted: false, dirty: true, fly: null, names: new Map(), back: [null, null], drawn: 0 });
  return true;
}
