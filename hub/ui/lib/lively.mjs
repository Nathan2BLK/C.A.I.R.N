// Livelier controls (feature `lively`): small, physical responses to the pointer, added on top of the hub's own
// motion rules (DESIGN.md, Motion). Nothing moves on its own: every effect follows the pointer or a press, and
// settles back when it leaves. One set of delegated listeners on the document, no per-element setup.
//
// - Magnetic: primary buttons, `.magnetic` and the rail lean up to 4 px towards the pointer.
// - Light: cards (`.lively-card`, `.card`, `.kpi`) catch a soft light where the pointer is.
// - Sliders: the fill follows the thumb exactly while dragging (not in 5 % steps), the thumb grows a little.
//
// Off when the system asks for less motion, on touch screens (no hover) and when the feature is off: the
// `lively` class on <html> carries every style (styles/lively.css), so turning it off is one class away.
// Values reach CSS as custom properties through the CSSOM, which the hub's CSP allows (no style attributes).

const MAGNET = '.lively .btn-primary, .lively .magnetic, .lively .rail-item';
const LIGHT = '.lively .lively-card, .lively .card, .lively .kpi';
const PULL = 4; // px at most
const REACH = 0.35; // share of the element's size the pointer pulls with

let stop = null;

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches || !matchMedia('(hover: hover) and (pointer: fine)').matches;

function onMove(e) {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  const magnet = target.closest(MAGNET);
  if (magnet && !magnet.disabled) {
    const r = magnet.getBoundingClientRect();
    const dx = (e.clientX - (r.left + r.width / 2)) / r.width;
    const dy = (e.clientY - (r.top + r.height / 2)) / r.height;
    magnet.style.setProperty('--mag-x', `${Math.max(-PULL, Math.min(PULL, dx * PULL / REACH)).toFixed(2)}px`);
    magnet.style.setProperty('--mag-y', `${Math.max(-PULL, Math.min(PULL, dy * PULL / REACH)).toFixed(2)}px`);
    magnet.classList.add('is-pulled');
  }
  const card = target.closest(LIGHT);
  if (card) {
    const r = card.getBoundingClientRect();
    card.style.setProperty('--spot-x', `${Math.round(e.clientX - r.left)}px`);
    card.style.setProperty('--spot-y', `${Math.round(e.clientY - r.top)}px`);
    card.classList.add('is-lit');
  }
}

function onLeave(e) {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  const left = e.relatedTarget instanceof Element ? e.relatedTarget : null;
  for (const el of [target.closest(MAGNET), target.closest(LIGHT)]) {
    if (!el || (left && el.contains(left))) continue;
    el.classList.remove('is-pulled', 'is-lit');
    el.style.removeProperty('--mag-x');
    el.style.removeProperty('--mag-y');
  }
}

function onInput(e) {
  const range = e.target instanceof HTMLInputElement && e.target.type === 'range' ? e.target : null;
  if (!range) return;
  const min = Number(range.min || 0); const max = Number(range.max || 100);
  const pct = max > min ? ((Number(range.value) - min) / (max - min)) * 100 : 0;
  range.style.setProperty('--fill', `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`);
}

/** Turns the effects on (idempotent). Returns nothing; stopLively() undoes it. */
export function startLively() {
  if (stop || typeof document === 'undefined') return;
  const root = document.documentElement;
  const sync = () => root.classList.toggle('lively', !reduced());
  sync();
  const queries = [matchMedia('(prefers-reduced-motion: reduce)'), matchMedia('(hover: hover) and (pointer: fine)')];
  queries.forEach((q) => q.addEventListener('change', sync));
  document.addEventListener('pointermove', onMove, { passive: true });
  document.addEventListener('pointerout', onLeave, { passive: true });
  document.addEventListener('input', onInput, { passive: true });
  stop = () => {
    queries.forEach((q) => q.removeEventListener('change', sync));
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerout', onLeave);
    document.removeEventListener('input', onInput);
    root.classList.remove('lively');
  };
}

export function stopLively() {
  if (stop) stop();
  stop = null;
}
