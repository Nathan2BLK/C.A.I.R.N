// ThingLayer: the preview card and the right-click menu of every "thing" (lib/things.mjs). Mounted once in app.mjs;
// one set of delegated listeners, nothing per element, nothing drawn until a gesture asks for it.
import { html, useEffect, useLayoutEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { createStore, useStore } from '../lib/hooks.mjs';
import { settings } from '../lib/settings.mjs';
import { normalizeLook } from '../lib/look.mjs';
import { thingInfo, thingKind, TIMING, restDelay, headingTo, placeCard, placeMenu, menuMove } from '../lib/things.mjs';
import { keyCaps } from '../lib/shortcuts.mjs';
import { shelf, keep, canKeep, SHELF_MAX } from '../lib/shelf.mjs';
import { toast } from './toast.mjs';
import { Icon } from './icons.mjs';
import { Kbd } from './controls.mjs';

/** card: { info, el, pointer, held } (held: opened with Space, stays until Space or Esc); menu: { info, el, point, byKey, back }. */
export const layer = createStore({ card: null, menu: null });

// Controls inside a thing keep their own meaning: resting on a switch is not asking about the pack.
const OWN = '[role="switch"], .btn, .icon-btn, .row-more, input, select, textarea';
const TYPING = 'input, textarea, select, [contenteditable="true"], dialog[open]';
const hoverOn = () => normalizeLook(settings.get().look).previews === 'hover';
const elOf = (t) => (t instanceof Element ? t.closest('[data-thing]') : null);
const boxOf = () => { const el = document.querySelector('.thing-card'); return el ? el.getBoundingClientRect() : null; };

let closedAt = 0;
export function closeCard() { if (layer.get().card) { closedAt = performance.now(); layer.set({ card: null }); } }
export function closeMenu({ refocus = true } = {}) {
  const m = layer.get().menu;
  if (!m) return;
  layer.set({ menu: null });
  if (refocus && m.back && m.back.isConnected) m.back.focus({ preventScroll: true });
}
function openCard(el, { pointer = null, held = false } = {}) {
  const info = el && el.isConnected ? thingInfo(el.dataset.thing) : null;
  if (info) layer.set({ card: { info, el, pointer, held }, menu: null });
}

function perform(a) {
  closeMenu({ refocus: !a.href });
  closeCard();
  if (a.href) location.hash = a.href.replace(/^#/, '');
  else if (a.run) a.run();
}

// Keep a card aside: it flies to the shelf (components/shelf.mjs), which stays from screen to screen.
export function keepCard(info, from = null) {
  const done = keep(info);
  if (done === 'full') { toast({ tone: 'info', title: `The shelf holds ${SHELF_MAX} cards`, body: 'Let one go first.', timeout: 4000 }); return false; }
  closeCard();
  if (from && document.documentElement.classList.contains('lively')) {
    requestAnimationFrame(() => {
      const chip = document.querySelector('.shelf-item:last-of-type');
      if (!chip) return;
      const to = chip.getBoundingClientRect();
      chip.animate([{ transform: `translate(${from.left + from.width / 2 - to.left - to.width / 2}px, ${from.top + 40 - to.top}px) scale(1.4)`, opacity: 0.4 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: 'cubic-bezier(.22,1,.36,1)' });
    });
  }
  return true;
}
const menuActions = (info) => (canKeep(info.key) ? [...info.actions, { id: 'keep', label: 'Keep aside to compare', icon: 'pin', keys: 'p', group: 'keep', run: () => keepCard(info) }] : info.actions);

// Up and Down walk through the neighbours of the same kind while a card is held open.
function walk(step) {
  const { card } = layer.get();
  const all = [...document.querySelectorAll(`[data-thing^="${CSS.escape(thingKind(card.info.key))}:"]`)].filter((e) => e.getClientRects().length);
  const next = all[all.indexOf(card.el) + step];
  if (!next) return;
  next.scrollIntoView({ block: 'nearest' });
  const link = next.matches('a, button') ? next : next.querySelector('a, button');
  if (link) link.focus({ preventScroll: true });
  openCard(next, { held: true });
}

function useGestures() {
  useEffect(() => {
    let lastG = 0;
    let rest = 0; let leave = 0; let over = null; let at = null; let from = null; let stillAt = null;
    const stopRest = () => { clearTimeout(rest); rest = 0; };
    const stopLeave = () => { clearTimeout(leave); leave = 0; };
    const arm = () => {
      stopRest();
      if (!over || !hoverOn() || layer.get().menu) return;
      stillAt = at;
      rest = setTimeout(() => {
        rest = 0;
        const { card } = layer.get();
        if (card && (card.held || card.el === over)) return;
        stopLeave();
        from = at;
        openCard(over, { pointer: at });
      }, restDelay({ open: !!layer.get().card, closedAt, now: performance.now() }));
    };
    const armLeave = () => {
      if (leave) return;
      leave = setTimeout(() => { leave = 0; const { card } = layer.get(); if (card && !card.held) closeCard(); }, TIMING.leave);
    };
    const onMove = (e) => {
      if (e.pointerType === 'touch') return;
      const last = at;
      at = { x: e.clientX, y: e.clientY };
      const { card } = layer.get();
      const inCard = e.target instanceof Element && e.target.closest('.thing-card');
      const el = inCard || e.buttons ? null : elOf(e.target);
      const own = el && e.target.closest(OWN);
      const now = own && el !== own && el.contains(own) ? null : el;
      if (inCard) { stopLeave(); stopRest(); over = null; return; }
      if (card && !card.held) {
        if (now === card.el) { stopLeave(); from = at; stopRest(); over = now; return; }
        // On the way to the card: whatever lies under the path waits.
        if (headingTo(from, at, boxOf()) && last && (last.x !== at.x || last.y !== at.y)) { stopRest(); over = null; stopLeave(); armLeave(); return; }
        armLeave();
      }
      if (now !== over) { over = now; arm(); return; }
      // Still travelling across it: only a pointer that rests is asking.
      if (rest && stillAt && Math.hypot(at.x - stillAt.x, at.y - stillAt.y) > TIMING.still) arm();
      else if (!rest && over && !layer.get().card) arm();
    };
    const onOut = (e) => { if (!e.relatedTarget) { stopRest(); over = null; armLeave(); } };
    const onDown = (e) => {
      stopRest();
      const inside = e.target instanceof Element && e.target.closest('.thing-menu, .thing-card');
      if (inside) return;
      over = null;
      closeMenu({ refocus: false });
      closeCard();
    };
    const onScroll = (e) => {
      if (e.target instanceof Element && e.target.closest('.thing-card, .thing-menu')) return;
      stopRest();
      closeMenu({ refocus: false });
      const { card } = layer.get();
      if (card && !card.held) closeCard();
    };
    const onKey = (e) => {
      const { card, menu } = layer.get();
      if (menu) return; // the menu handles its own keys
      if (e.key === 'g') lastG = performance.now();
      // P keeps the card aside; right after G it means Go to Packs, as everywhere.
      if (card && e.key === 'p' && !e.ctrlKey && !e.metaKey && !e.altKey && performance.now() - lastG > 1500 && canKeep(card.info.key) && !e.target.closest(TYPING)) { e.preventDefault(); e.stopPropagation(); stopRest(); keepCard(card.info, boxOf()); return; }
      if (e.key === 'Escape' && card) { e.preventDefault(); e.stopPropagation(); stopRest(); closeCard(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey || (e.target.closest && e.target.closest(TYPING))) return;
      if (card && card.held && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); walk(e.key === 'ArrowDown' ? 1 : -1); return; }
      if (e.key !== ' ' || e.repeat) return;
      if (card) { e.preventDefault(); if (card.held) closeCard(); else layer.set({ card: { ...card, held: true } }); return; }
      // Space on a button or a switch presses it, as everywhere; on a link or on the page it previews.
      const active = document.activeElement;
      if (active && active !== document.body && active.matches('button, summary, [role="button"], [role="switch"], [role="radio"], [role="tab"]')) return;
      const el = elOf(active) || over;
      if (!el) return;
      e.preventDefault();
      stopRest();
      openCard(el, { pointer: at, held: true });
    };
    const onMenu = (e) => {
      const el = elOf(e.target);
      // Shift keeps the browser's own menu; so do text fields and selected text (copy).
      if (!el || e.shiftKey && e.button === 2 || e.target.closest('input, textarea, [contenteditable="true"]') || String(getSelection())) return;
      const info = thingInfo(el.dataset.thing);
      if (!info || !info.actions.length) return;
      info.actions = menuActions(info);
      e.preventDefault();
      stopRest(); stopLeave();
      const byKey = e.button !== 2; // Menu key or Shift F10: no pointer, so it opens on the thing itself
      const r = (byKey && e.target instanceof Element ? e.target : el).getBoundingClientRect();
      const active = document.activeElement;
      layer.set({ card: null, menu: { info, el, byKey, point: byKey ? { x: r.left + 16, y: r.top + Math.min(r.height, 32) } : { x: e.clientX, y: e.clientY }, back: active && active !== document.body ? active : null } });
    };
    const onGone = () => { stopRest(); over = null; closeMenu({ refocus: false }); closeCard(); };
    const passive = { passive: true };
    document.addEventListener('pointermove', onMove, passive);
    document.addEventListener('pointerout', onOut, passive);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('scroll', onScroll, { passive: true, capture: true });
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('contextmenu', onMenu);
    addEventListener('hashchange', onGone);
    addEventListener('blur', onGone);
    return () => {
      stopRest(); stopLeave();
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerout', onOut);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('scroll', onScroll, { capture: true });
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('contextmenu', onMenu);
      removeEventListener('hashchange', onGone);
      removeEventListener('blur', onGone);
    };
  }, []);
}

const view = () => ({ width: document.documentElement.clientWidth, height: innerHeight });
function put(el, { x, y, side }) {
  el.style.setProperty('left', `${Math.round(x)}px`);
  el.style.setProperty('top', `${Math.round(y)}px`);
  if (side) el.dataset.side = side;
}

// The others this one goes with, on this screen, light up while its card is open.
function useKin(info) {
  const [lit, setLit] = useState(0);
  useLayoutEffect(() => {
    if (!info.kin) { setLit(0); return undefined; }
    const keys = new Set(info.kin.keys);
    const els = [...document.querySelectorAll('[data-thing]')].filter((e) => keys.has(e.dataset.thing));
    els.forEach((e) => e.classList.add('is-kin'));
    setLit(new Set(els.map((e) => e.dataset.thing)).size); // a thing drawn twice counts once
    return () => els.forEach((e) => e.classList.remove('is-kin'));
  }, [info.key]);
  return lit;
}

// Pull the card away and let go: it is kept. A short pull springs back.
const PULL = 90;
function usePull(ref, info) {
  return (e) => {
    if (e.button !== 0 || !canKeep(info.key) || e.target.closest('a, button')) return;
    const box = ref.current; const start = { x: e.clientX, y: e.clientY }; let far = 0; let pulling = false;
    const move = (ev) => {
      const dx = ev.clientX - start.x; const dy = ev.clientY - start.y; far = Math.hypot(dx, dy);
      if (!pulling && far < 6) return;
      if (!pulling) {
        pulling = true;
        box.setPointerCapture(ev.pointerId); box.classList.add('is-pulled'); getSelection().removeAllRanges();
        layer.set((l) => (l.card ? { ...l, card: { ...l.card, held: true } } : l));
      }
      box.style.setProperty('transform', `translate(${dx}px, ${dy}px) rotate(${Math.max(-3, Math.min(3, dx / 60))}deg)`);
      if (shelf.get().catching !== far > PULL) shelf.set({ catching: far > PULL });
    };
    const end = (ev) => {
      box.removeEventListener('pointermove', move); box.removeEventListener('pointerup', end); box.removeEventListener('pointercancel', end);
      shelf.set({ catching: false });
      if (!pulling) return;
      const rect = box.getBoundingClientRect();
      box.classList.remove('is-pulled');
      if (ev.type === 'pointerup' && far > PULL && keepCard(info, rect)) return;
      box.style.removeProperty('transform');
    };
    box.addEventListener('pointermove', move); box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end);
  };
}

function Card({ card }) {
  const ref = useRef(null);
  const { info, el, pointer, held } = card;
  const lit = useKin(info);
  const pull = usePull(ref, info);
  const keeps = canKeep(info.key);
  useLayoutEffect(() => {
    const box = ref.current;
    put(box, placeCard({ rect: el.getBoundingClientRect(), size: { width: box.offsetWidth, height: box.offsetHeight }, view: view(), pointer }));
    el.classList.add('is-previewed');
    return () => el.classList.remove('is-previewed');
  }, [el, info.key, lit]); // the "more on this screen" line comes after the first measure and makes the card taller
  return html`<aside ref=${ref} key=${info.key} class=${`thing-card ${held ? 'is-held' : ''} ${keeps ? 'can-pull' : ''}`} aria-label=${`Preview: ${info.title}`} onPointerDown=${pull}>
    <header class="thing-card-head">
      ${info.art || html`<span class="thing-card-icon" aria-hidden="true"><${Icon} name=${info.icon} size=${18} /></span>`}
      <div class="grow"><p class="thing-card-kind">${info.kindLabel}</p><h2 class="thing-card-title">${info.title}</h2></div>
      ${keeps ? html`<button type="button" class="icon-btn thing-card-keep" aria-label="Keep aside to compare" title="Keep aside to compare (P), or pull the card away" onClick=${() => keepCard(info, ref.current.getBoundingClientRect())}><${Icon} name="pin" size=${15} /></button>` : null}
    </header>
    ${info.line ? html`<p class="thing-card-line">${info.line}</p>` : null}
    ${info.facts && info.facts.length ? html`<dl class="thing-card-facts">${info.facts.map((f) => html`<div key=${f.label}><dt>${f.label}</dt><dd>${f.value}</dd></div>`)}</dl>` : null}
    ${info.links && info.links.length ? html`<ul class="thing-card-links">${info.links.map((l) => html`<li key=${l.label}><a href=${l.href} onClick=${() => closeCard()}>${l.label}</a></li>`)}</ul>` : null}
    ${lit ? html`<p class="thing-card-kin"><span aria-hidden="true"></span>${lit} more on this screen ${info.kin.word}</p>` : null}
    <footer class="thing-card-foot">${held
      ? html`<span><${Kbd}>↑</${Kbd}> <${Kbd}>↓</${Kbd}> next one</span><span><${Kbd}>Esc</${Kbd}> close</span>`
      : html`<span><${Kbd}>Space</${Kbd}> keep open</span>${info.actions.length ? html`<span>Right-click for actions</span>` : null}`}</footer>
  </aside>`;
}

function Menu({ menu }) {
  const ref = useRef(null);
  const [at, setAt] = useState(menu.byKey ? 0 : -1);
  const { info, point } = menu;
  const items = info.actions;
  useLayoutEffect(() => {
    const box = ref.current;
    put(box, placeMenu({ point, size: { width: box.offsetWidth, height: box.offsetHeight }, view: view() }));
    box.focus({ preventScroll: true });
  }, []);
  // The highlight is one stone that slides from row to row.
  useLayoutEffect(() => {
    const box = ref.current;
    const row = box.querySelectorAll('[role="menuitem"]')[at];
    box.classList.toggle('has-row', !!row);
    if (row) { box.style.setProperty('--row-y', `${row.offsetTop}px`); box.style.setProperty('--row-h', `${row.offsetHeight}px`); }
  }, [at]);
  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeMenu(); return; }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (items[at]) perform(items[at]); return; }
    const next = menuMove(items.map((a) => a.label), at, e.key);
    if (next !== at) { e.preventDefault(); setAt(next); }
  };
  return html`<div ref=${ref} class="thing-menu" role="menu" tabindex="-1" aria-label=${`Actions for ${info.title}`}
    aria-activedescendant=${items[at] ? `thing-act-${at}` : undefined} onKeyDown=${onKey} onContextMenu=${(e) => e.preventDefault()}>
    <p class="thing-menu-head" aria-hidden="true"><${Icon} name=${info.icon} size=${14} /><span class="truncate">${info.title}</span></p>
    ${items.map((a, i) => html`<div key=${a.id} id=${`thing-act-${i}`} role="menuitem"
      class=${`thing-act ${i === at ? 'is-on' : ''} ${a.tone === 'danger' ? 'is-danger' : ''} ${i && items[i - 1].group !== a.group ? 'has-line' : ''}`}
      onPointerMove=${() => { if (at !== i) setAt(i); }} onClick=${() => perform(a)}>
      <${Icon} name=${a.icon || 'arrowRight'} size=${15} /><span class="grow">${a.label}</span>
      ${a.keys ? html`<span class="thing-act-keys">${keyCaps(a.keys).map((k) => html`<${Kbd}>${k}</${Kbd}>`)}</span>` : null}
    </div>`)}
  </div>`;
}

export function ThingLayer() {
  useGestures();
  const { card, menu } = useStore(layer);
  return html`${card ? html`<${Card} key=${card.info.key} card=${card} />` : null}${menu ? html`<${Menu} key=${`${menu.info.key}@${menu.point.x},${menu.point.y}`} menu=${menu} />` : null}`;
}
