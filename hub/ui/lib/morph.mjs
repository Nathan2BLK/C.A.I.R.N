// Morph: the drawing of a thing travels from its card to its page (and back) instead of vanishing and coming back.
// Mark the same drawing on both sides with data-morph="pack:dev". A click on a link beside it moves with the
// browser's View Transitions; without them, with Motion below Full, or from the keyboard, the page simply changes.

const WAIT = 400; // ms at most for the next page to draw its side

const allowed = (e) => typeof document.startViewTransition === 'function' && document.documentElement.classList.contains('lively')
  && e.detail > 0 && e.button === 0 && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;

const find = (name) => [...document.querySelectorAll('[data-morph]')].find((el) => el.dataset.morph === name) || null;

async function appears(name, old) {
  const end = performance.now() + WAIT;
  while (performance.now() < end) {
    const el = find(name);
    if (el && el !== old) return el;
    await new Promise((done) => { setTimeout(done, 8); });
  }
  return null;
}

function onClick(e) {
  const link = e.target instanceof Element ? e.target.closest('a[href^="#/"]') : null;
  if (!link || !allowed(e) || link.getAttribute('href') === location.hash) return;
  const near = link.closest('[data-morph-group]');
  const old = near && near.querySelector('[data-morph]');
  if (!old) return;
  e.preventDefault();
  const name = old.dataset.morph;
  let next = null;
  old.style.setProperty('view-transition-name', 'cairn-morph');
  const t = document.startViewTransition(async () => {
    old.style.removeProperty('view-transition-name');
    location.hash = link.getAttribute('href').slice(1);
    next = await appears(name, old);
    if (next) next.style.setProperty('view-transition-name', 'cairn-morph');
  });
  t.finished.catch(() => {}).then(() => { if (next) next.style.removeProperty('view-transition-name'); });
  t.ready.catch(() => {}); // skipped (window hidden, another one started): the page has changed all the same
}

/** Turns morphs on; returns the way off. */
export function startMorph() {
  document.addEventListener('click', onClick);
  return () => document.removeEventListener('click', onClick);
}
