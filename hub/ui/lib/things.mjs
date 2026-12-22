// "Things": what the hub shows and a person acts on (an agent, a pack, a brain, an improvement, a session, a
// screen). A screen marks the element of each one with thing(kind, id, info); the one ThingLayer
// (components/thing-layer.mjs) then gives all of them the same three gestures:
//
// - rest the pointer on it: a preview card (nothing opens or changes on hover);
// - press Space on it: the same card at once, then ↑ ↓ to walk through its neighbours;
// - right-click (or Shift F10, or the Menu key): its actions, each with its shortcut.
//
// None of them is the only way to anything: every action also has a visible control on its screen.
// This file is pure and DOM-free, so the timing, the geometry and the menu rules are tested in Node.

/**
 * info: { icon, kindLabel, title, line?, facts?: [{ label, value }], links?: [{ label, href }], art?: vnode,
 *         actions: [{ id, label, icon?, keys?, href?, run?, tone?: 'danger', group? }] }
 * The first action is what a click on the thing does.
 */
const known = new Map(); // 'agent:coach' -> info, as last drawn
const KEEP = 600;

export const thingKey = (kind, id) => `${kind}:${id}`;

/** Spread on the element: <li ...${thing('agent', a.name, { … })}>. `info` may be a function (built when asked for). */
export function thing(kind, id, info) {
  const key = thingKey(kind, id);
  known.delete(key); // re-insert last, so the oldest entries are the ones dropped
  known.set(key, info);
  if (known.size > KEEP) known.delete(known.keys().next().value);
  return { 'data-thing': key };
}

/** The info of a key, or null when nothing was drawn under it. */
export function thingInfo(key) {
  const info = known.get(key);
  const value = typeof info === 'function' ? info() : info;
  return value ? { ...value, key, actions: (value.actions || []).filter(Boolean) } : null;
}

export const thingKind = (key) => String(key || '').split(':')[0];

/** Timing of the preview card (ms). REST: the pointer must be still this long (nngroup: 300 to 500 ms). */
export const TIMING = Object.freeze({ rest: 380, still: 6, warm: 90, warmFor: 500, leave: 260 });

/** How long to wait before showing: at once-ish while a card is open or has just closed, else the full rest. */
export const restDelay = ({ open = false, closedAt = 0, now = 0 } = {}) => (open || (closedAt && now - closedAt < TIMING.warmFor) ? TIMING.warm : TIMING.rest);

const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/**
 * Safe triangle: true when `p` is on its way from `from` to the card (`box`): inside the triangle made by the
 * point the pointer left from and the card's near edge. Things crossed on that way must not take over.
 */
export function headingTo(from, p, box) {
  if (!from || !p || !box) return false;
  const right = box.left >= from.x; const left = box.right <= from.x;
  const [a, b] = right || left
    ? [{ x: right ? box.left : box.right, y: box.top }, { x: right ? box.left : box.right, y: box.bottom }]
    : [{ x: box.left, y: box.top >= from.y ? box.top : box.bottom }, { x: box.right, y: box.top >= from.y ? box.top : box.bottom }];
  const d = [cross(from, a, p), cross(a, b, p), cross(b, from, p)];
  return !(d.some((v) => v < 0) && d.some((v) => v > 0));
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * Where a card goes: beside a narrow thing (right, else left), under a wide one near the pointer (else above).
 * Always inside the window. -> { x, y, side }
 */
export function placeCard({ rect, size, view, pointer = null, gap = 10, pad = 8 }) {
  const maxX = view.width - size.width - pad; const maxY = view.height - size.height - pad;
  if (rect.right - rect.left < view.width * 0.4) {
    const y = clamp(rect.top, pad, Math.max(pad, maxY));
    if (rect.right + gap <= maxX) return { x: rect.right + gap, y, side: 'right' };
    if (rect.left - gap - size.width >= pad) return { x: rect.left - gap - size.width, y, side: 'left' };
  }
  const x = clamp((pointer ? pointer.x : rect.left) + 12, pad, Math.max(pad, maxX));
  if (rect.bottom + gap <= maxY) return { x, y: rect.bottom + gap, side: 'below' };
  return { x, y: clamp(rect.top - gap - size.height, pad, Math.max(pad, maxY)), side: 'above' };
}

/** Where a menu opens: at the pointer, flipped when it would leave the window. */
export function placeMenu({ point, size, view, pad = 8 }) {
  const x = point.x + size.width + pad > view.width ? point.x - size.width : point.x;
  const y = point.y + size.height + pad > view.height ? point.y - size.height : point.y;
  return { x: clamp(x, pad, Math.max(pad, view.width - size.width - pad)), y: clamp(y, pad, Math.max(pad, view.height - size.height - pad)) };
}

/** The next row of a menu for a key: arrows wrap, Home and End jump, a letter goes to the next label starting with it. */
export function menuMove(labels, index, key) {
  const n = labels.length;
  if (!n) return -1;
  if (key === 'ArrowDown') return (index + 1) % n;
  if (key === 'ArrowUp') return (index - 1 + n) % n;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  if (key.length === 1) {
    const k = key.toLowerCase();
    for (let i = 1; i <= n; i += 1) { const j = (Math.max(index, -1) + i + n) % n; if (labels[j].toLowerCase().startsWith(k)) return j; }
  }
  return index;
}

/** A dragged slider value, pulled onto the nearest stop when it is within `reach` (share of the range). */
export function snapToStop(value, stops = [], { min = 0, max = 100, reach = 0.03 } = {}) {
  let best = null;
  for (const s of stops) if (Math.abs(s.value - value) <= (max - min) * reach && (!best || Math.abs(s.value - value) < Math.abs(best.value - value))) best = s;
  return best ? best.value : value;
}
