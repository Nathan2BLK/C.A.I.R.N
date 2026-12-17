// The Map tab of a brain's page (#/brain/<id>?tab=map): the brain explorer. Every note as a stone, the links
// between them, the notes nobody wrote yet (wanted), coloured by zone, type, cluster or age. Hover lights a
// note's neighbours, a click opens its panel (links here, links to it, as parents, children and friends),
// "Local graph" keeps only its neighbourhood (depth 1 to 3), "Path to…" finds the chain of links between two
// notes, the time-lapse replays how the brain grew. The canvas has a list twin for keyboards and screen
// readers. Reads GET /api/brain/graph?brain=<id> (lib/model-graph.mjs, lib/graph-layout.mjs). Read only:
// Obsidian stays the editor.
import { html, useEffect, useMemo, useRef, useState } from '../vendor/preact-htm.mjs';
import { useResource, useMediaQuery } from '../lib/hooks.mjs';
import {
  COLOR_BY, colorModel, filterGraph, foldText, graphBase, listRows, monthSteps, notePanel, shortestPath,
} from '../lib/model-graph.mjs';
import { ForceLayout } from '../lib/graph-layout.mjs';
import { adoptGraph, newMapState } from '../lib/map-state.mjs';
import { openDrawer } from '../lib/ui.mjs';
import { fmtInt, plural, plainNote, relDay } from '../lib/format.mjs';
import { Button, CommandHint, IconButton, Kbd, Segmented, Switch } from './controls.mjs';
import { BrainReader } from './brain-reader.mjs';
import { Icon } from './icons.mjs';
import { EmptyState, ErrorState, Skeleton } from './states.mjs';

const enc = encodeURIComponent;
const PALETTE_VARS = ['--map-1', '--map-2', '--map-3', '--map-4', '--map-5', '--map-6', '--map-7', '--map-8'];
const INSIGHT_SHOW = 6;

/* ---------- Address: #/brain/<id>?tab=map&note=…&local=1&depth=2&color=…&layout=…&q=… ---------- */
function readQuery() { return new URLSearchParams(location.hash.split('?')[1] || ''); }
function writeQuery(state) {
  const m = /^(#\/brain\/[^?]*)(\?|$)/.exec(location.hash || '');
  if (!m) return;
  const p = new URLSearchParams();
  p.set('tab', 'map');
  for (const [k, v] of Object.entries(state)) if (v !== null && v !== undefined && v !== '' && v !== false) p.set(k, v === true ? '1' : String(v));
  const next = `${m[1]}?${p.toString()}`;
  if (location.hash !== next) history.replaceState(history.state, '', next);
}

/* ---------- Colours from the stylesheet (tokens), read again when the theme changes ---------- */
function readColors(el) {
  const cs = getComputedStyle(el);
  const v = (name, fallback) => (cs.getPropertyValue(name) || '').trim() || fallback;
  return {
    palette: PALETTE_VARS.map((name, i) => v(name, ['#c9d66b', '#79b8cc', '#c9a0c4', '#d9a066', '#9fb7a0', '#b8a27a', '#8fa3c7', '#c98f8f'][i])),
    muted: v('--map-muted', '#7d8a86'),
    text: v('--text', '#e9e7e0'),
    faint: v('--text-3', '#8a9692'),
    line: v('--map-line', 'rgba(233,231,224,0.18)'),
    lineStrong: v('--map-line-strong', 'rgba(233,231,224,0.42)'),
    accent: v('--accent', '#c9d66b'),
    bg: v('--map-bg', '#141b1e'),
    halo: v('--map-halo', 'rgba(20,27,30,0.85)'),
    zone: v('--map-zone', 'rgba(233,231,224,0.10)'),
  };
}

function useThemeTick() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const mo = new MutationObserver(() => setTick((t) => t + 1));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent', 'class'] });
    return () => mo.disconnect();
  }, []);
  return tick;
}

const radiusOf = (n) => (n.wanted ? 4 : Math.min(18, 3.5 + Math.sqrt(n.degree) * 1.7));

/* ---------- The canvas ---------- */
function MapCanvas({ base, view, colors, slotOf, layout, selected, pathIdx, labels, onSelect, onOpen, onHoverChange, reduced, fitSignal, label, zoneLabels }) {
  const wrap = useRef(null);
  const canvas = useRef(null);
  const st = useRef(null);
  const props = useRef({});
  props.current = { base, view, colors, slotOf, selected, pathIdx, labels, onSelect, onOpen, onHoverChange, zoneLabels };

  // One layout per graph; kept across filters so notes do not jump. The state object itself lives as long as the
  // canvas: the effects below close over it, so a reloaded graph is adopted in place, never swapped for a new object.
  if (!st.current) st.current = newMapState(base, new ForceLayout(base));
  else if (st.current.base !== base) adoptGraph(st.current, base, new ForceLayout(base));
  const s = st.current;

  const fit = (only) => {
    const bx = s.sim.bounds(only);
    const pad = s.zones ? 60 : 40;
    const k = Math.min(2.2, Math.max(0.08, Math.min((s.w - pad * 2) / Math.max(1, bx.x1 - bx.x0), (s.h - pad * 2) / Math.max(1, bx.y1 - bx.y0))));
    s.k = k;
    s.tx = s.w / 2 - ((bx.x0 + bx.x1) / 2) * k;
    s.ty = s.h / 2 - ((bx.y0 + bx.y1) / 2) * k;
    s.dirty = true;
  };

  const draw = () => {
    const c = canvas.current;
    if (!c) return;
    const { base: B, view: V, colors: C, slotOf: SO, selected: sel, pathIdx: P, labels: L, zoneLabels: Z } = props.current;
    const ctx = c.getContext('2d');
    const { sim, k, tx, ty, dpr } = s;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, s.w, s.h);
    const focus = s.hover >= 0 ? s.hover : sel;
    const near = new Set();
    if (focus !== null && focus >= 0) { near.add(focus); for (const { n } of B.adj[focus]) near.add(n); }
    const onPath = new Set(P || []);
    const pathEdge = (e) => P && onPath.has(e.s) && onPath.has(e.t) && Math.abs(P.indexOf(e.s) - P.indexOf(e.t)) === 1;
    const dim = near.size > 0 || onPath.size > 0;
    const X = (i) => sim.x[i] * k + tx;
    const Y = (i) => sim.y[i] * k + ty;

    // Zone titles under everything, legible from far away (Heptabase sections).
    if (Z && k < 0.9) {
      const sums = new Map();
      for (const i of sim.active) {
        const n = B.nodes[i];
        if (n.wanted || !V.visible[i]) continue;
        const a = sums.get(n.group) || { x: 0, y: 0, c: 0, top: Infinity };
        a.x += X(i); a.y += Y(i); a.c += 1; a.top = Math.min(a.top, Y(i));
        sums.set(n.group, a);
      }
      ctx.font = `600 ${Math.round(Math.max(15, Math.min(30, 13 / Math.max(k, 0.35))))}px Geologica, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = C.zone;
      // Zones layout: the title sits above its zone, like a section's; otherwise at its centre.
      for (const [g, a] of sums) if (a.c >= 3) ctx.fillText(g, a.x / a.c, s.zones ? a.top - 22 : a.y / a.c);
    }

    // Links.
    ctx.lineCap = 'round';
    for (const ek of V.edges) {
      const e = B.edges[ek];
      const lit = pathEdge(e) || (focus !== null && focus >= 0 && (e.s === focus || e.t === focus));
      const across = s.zones && B.nodes[e.s].group !== B.nodes[e.t].group;
      ctx.globalAlpha = dim && !lit ? 0.18 : across && !lit ? 0.35 : 1;
      ctx.strokeStyle = lit ? C.accent : e.typed ? C.lineStrong : C.line;
      ctx.lineWidth = lit ? 1.8 : e.typed ? 1.2 : 0.8;
      ctx.setLineDash(B.nodes[e.s].wanted || B.nodes[e.t].wanted ? [3, 3] : []);
      ctx.beginPath();
      ctx.moveTo(X(e.s), Y(e.s));
      ctx.lineTo(X(e.t), Y(e.t));
      ctx.stroke();
      // Arrows once zoomed in: which note links to which (both ways: none).
      if (k > 1.1 && !e.both && (lit || !dim)) {
        const [from, to] = e.fwd.length ? [e.s, e.t] : [e.t, e.s];
        const dx = X(to) - X(from); const dy = Y(to) - Y(from);
        const len = Math.sqrt(dx * dx + dy * dy) || 1;
        const r = radiusOf(B.nodes[to]) * Math.min(1.6, Math.max(0.7, k)) + 2;
        const ax = X(to) - (dx / len) * r; const ay = Y(to) - (dy / len) * r;
        const ux = dx / len; const uy = dy / len;
        ctx.setLineDash([]);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax - ux * 7 - uy * 3.5, ay - uy * 7 + ux * 3.5);
        ctx.lineTo(ax - ux * 7 + uy * 3.5, ay - uy * 7 - ux * 3.5);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // Notes.
    const scale = Math.min(1.6, Math.max(0.7, k));
    const order = sim.active.filter((i) => V.visible[i]);
    for (const i of order) {
      const n = B.nodes[i];
      const r = radiusOf(n) * scale;
      const lit = near.has(i) || onPath.has(i);
      ctx.globalAlpha = dim && !lit && !V.match[i] ? 0.22 : 1;
      const slot = SO(n);
      const fill = slot >= 0 ? C.palette[slot] : C.muted;
      ctx.beginPath();
      ctx.arc(X(i), Y(i), r, 0, Math.PI * 2);
      if (n.wanted) {
        ctx.setLineDash([2.5, 2.5]);
        ctx.strokeStyle = C.faint;
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (V.match[i] || i === sel || onPath.has(i)) {
        ctx.lineWidth = i === sel ? 3 : 2;
        ctx.strokeStyle = i === sel ? C.text : C.accent;
        ctx.beginPath();
        ctx.arc(X(i), Y(i), r + 3.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // Labels: hubs and everything once zoomed in; always the lit ones.
    ctx.font = '500 12px Geologica, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    const minDegree = L === 'all' ? 0 : L === 'none' ? Infinity : k > 1.6 ? 0 : k > 1 ? 3 : k > 0.6 ? 6 : 12;
    // Lit names first, then the most linked; a name that would overlap one already drawn waits for more zoom.
    const lit = (i) => near.has(i) || onPath.has(i) || V.match[i] || i === sel;
    const candidates = order.filter((i) => lit(i) || (B.nodes[i].degree >= minDegree && !(dim && L !== 'all')));
    candidates.sort((a, b2) => Number(lit(b2)) - Number(lit(a)) || B.nodes[b2].degree - B.nodes[a].degree);
    const boxes = [];
    for (const i of candidates.slice(0, 600)) {
      const n = B.nodes[i];
      const r = radiusOf(n) * scale;
      const text = n.title.length > 42 ? `${n.title.slice(0, 40)}…` : n.title;
      const w = ctx.measureText(text).width;
      const bx = { x0: X(i) - w / 2 - 2, y0: Y(i) + r + 3, x1: X(i) + w / 2 + 2, y1: Y(i) + r + 19 };
      if (L !== 'all' && !(lit(i) && i === sel) && boxes.some((o) => bx.x0 < o.x1 && bx.x1 > o.x0 && bx.y0 < o.y1 && bx.y1 > o.y0)) continue;
      boxes.push(bx);
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = C.halo;
      ctx.strokeText(text, X(i), Y(i) + r + 4);
      ctx.fillStyle = n.wanted && !lit(i) ? C.faint : C.text;
      ctx.globalAlpha = lit(i) || !dim ? 1 : 0.4;
      ctx.fillText(text, X(i), Y(i) + r + 4);
      ctx.globalAlpha = 1;
    }
    s.dirty = false;
  };

  // Animation loop: runs while the layout moves or the view changed, then sleeps.
  const loop = () => {
    s.raf = 0;
    if (!s.sim.settled) {
      s.sim.tick();
      s.dirty = true;
      if (s.autoFit && s.sim.alpha > 0.05) fit();
    } else if (s.autoFit) { fit(); s.autoFit = false; }
    if (s.dirty) draw();
    if (!s.sim.settled || s.dirty) s.raf = requestAnimationFrame(loop);
  };
  const wake = () => { s.dirty = true; if (!s.raf) s.raf = requestAnimationFrame(loop); };

  // Filters, layout and local graph change who takes part (a search that only lights notes moves nothing).
  let sig = view.edges.length;
  for (let i = 0; i < view.visible.length; i++) if (view.visible[i]) sig = (sig * 31 + i + 1) % 2147483647;
  useEffect(() => {
    s.sim.setMode(layout);
    s.zones = layout === 'zones';
    s.sim.setActive(view.visible, view.edges);
    s.sim.reheat(reduced ? 1 : 0.5);
    if (reduced) { s.sim.run(500); fit(); s.autoFit = false; }
    wake();
  }, [sig, layout, s.sim]);
  useEffect(() => { wake(); }, [view]);
  useEffect(() => { s.autoFit = true; s.sim.reheat(0.25); if (reduced) { fit(); s.autoFit = false; } wake(); }, [fitSignal]);
  useEffect(() => { wake(); }, [colors, slotOf, selected, pathIdx, labels, zoneLabels]);

  // Size and pixel density.
  useEffect(() => {
    const el = wrap.current;
    const resize = () => {
      const r = el.getBoundingClientRect();
      s.w = Math.max(200, r.width);
      s.h = Math.max(240, r.height);
      s.dpr = Math.min(2.5, window.devicePixelRatio || 1);
      const c = canvas.current;
      c.width = Math.round(s.w * s.dpr);
      c.height = Math.round(s.h * s.dpr);
      c.classList.add('is-sized');
      wake();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    return () => { ro.disconnect(); if (s.raf) cancelAnimationFrame(s.raf); s.raf = 0; };
  }, []);

  // Pointer: drag a note (it follows, the others make room), drag the ground to pan, wheel to zoom.
  const world = (e) => {
    const r = canvas.current.getBoundingClientRect();
    const px = e.clientX - r.left; const py = e.clientY - r.top;
    return { px, py, x: (px - s.tx) / s.k, y: (py - s.ty) / s.k };
  };
  const hit = (p) => s.sim.nearest(p.x, p.y, Math.max(10, 14 / s.k), props.current.view.visible);
  const onPointerDown = (e) => {
    if (e.button !== 0) return;
    const p = world(e);
    const i = hit(p);
    canvas.current.setPointerCapture(e.pointerId);
    s.drag = { i, sx: p.px, sy: p.py, tx: s.tx, ty: s.ty, moved: false };
    s.autoFit = false;
  };
  const onPointerMove = (e) => {
    const p = world(e);
    if (s.drag) {
      const d = s.drag;
      if (Math.abs(p.px - d.sx) + Math.abs(p.py - d.sy) > 3) d.moved = true;
      if (!d.moved) return;
      if (d.i >= 0) { s.sim.pin(d.i, p.x, p.y); s.sim.reheat(0.25); } else { s.tx = d.tx + (p.px - d.sx); s.ty = d.ty + (p.py - d.sy); }
      wake();
      return;
    }
    const i = hit(p);
    if (i !== s.hover) {
      s.hover = i;
      canvas.current.classList.toggle('is-pointing', i >= 0);
      props.current.onHoverChange(i);
      wake();
    }
  };
  const onPointerUp = (e) => {
    const d = s.drag;
    s.drag = null;
    if (!d) return;
    if (d.i >= 0 && d.moved) { s.sim.unpin(d.i); return; }
    if (!d.moved) props.current.onSelect(d.i >= 0 ? d.i : null, { shift: e.shiftKey });
  };
  const onPointerLeave = () => { if (s.hover !== -1) { s.hover = -1; props.current.onHoverChange(-1); wake(); } };
  const onWheel = (e) => {
    e.preventDefault();
    const p = world(e);
    const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    zoomAt(p.px, p.py, f);
  };
  const zoomAt = (px, py, f) => {
    const k = Math.min(6, Math.max(0.05, s.k * f));
    s.tx = px - ((px - s.tx) / s.k) * k;
    s.ty = py - ((py - s.ty) / s.k) * k;
    s.k = k;
    s.autoFit = false;
    wake();
  };
  useEffect(() => {
    const c = canvas.current;
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  }, []);

  // Keyboard: + and - zoom, 0 fits, arrows walk to the neighbour in that direction (or pan), Enter reads it.
  const onKeyDown = (e) => {
    const { selected: sel, base: B, onSelect: pick, onOpen: open } = props.current;
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomAt(s.w / 2, s.h / 2, 1.25); return; }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomAt(s.w / 2, s.h / 2, 0.8); return; }
    if (e.key === '0') { e.preventDefault(); fit(); wake(); return; }
    if (e.key === 'Enter' && sel !== null) { e.preventDefault(); open(sel); return; }
    if (e.key === 'Escape' && sel !== null) { e.preventDefault(); pick(null, {}); return; }
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!dir) return;
    e.preventDefault();
    if (sel === null) {
      if (!e.shiftKey && B.insights.hubs.length) { pick(B.insights.hubs[0], {}); return; }
      s.tx -= dir[0] * 60; s.ty -= dir[1] * 60; wake();
      return;
    }
    let best = -1; let bestScore = -Infinity;
    for (const { n } of B.adj[sel]) {
      if (!props.current.view.visible[n]) continue;
      const dx = s.sim.x[n] - s.sim.x[sel]; const dy = s.sim.y[n] - s.sim.y[sel];
      const len = Math.sqrt(dx * dx + dy * dy) || 1;
      const score = (dx * dir[0] + dy * dir[1]) / len - len / 4000;
      if (score > 0.3 && score > bestScore) { bestScore = score; best = n; }
    }
    if (best >= 0) {
      pick(best, {});
      const sx = s.sim.x[best] * s.k + s.tx; const sy = s.sim.y[best] * s.k + s.ty;
      if (sx < 40 || sy < 40 || sx > s.w - 40 || sy > s.h - 40) { s.tx += s.w / 2 - sx; s.ty += s.h / 2 - sy; wake(); }
    }
  };

  // Exposed for the toolbar: fit, zoom and the picture.
  useEffect(() => {
    wrap.current.mapApi = {
      fit: () => { fit(); wake(); },
      zoom: (f) => zoomAt(s.w / 2, s.h / 2, f),
      picture: () => {
        const c = canvas.current;
        const out = document.createElement('canvas');
        out.width = c.width; out.height = c.height;
        const o = out.getContext('2d');
        o.fillStyle = props.current.colors.bg;
        o.fillRect(0, 0, out.width, out.height);
        o.drawImage(c, 0, 0);
        return out.toDataURL('image/png');
      },
      centerOn: (i) => {
        if (i === null || i < 0) return;
        const sx = s.sim.x[i] * s.k + s.tx; const sy = s.sim.y[i] * s.k + s.ty;
        if (sx < 60 || sy < 60 || sx > s.w - 60 || sy > s.h - 60) { s.tx += s.w / 2 - sx; s.ty += s.h / 2 - sy; wake(); }
      },
    };
  });

  return html`<div class="bm-canvas-wrap" ref=${wrap}>
    <canvas ref=${canvas} class="bm-canvas" tabindex="0" role="img" aria-label=${label}
      aria-describedby="bm-keys" onPointerDown=${onPointerDown} onPointerMove=${onPointerMove} onPointerUp=${onPointerUp}
      onPointerLeave=${onPointerLeave} onKeyDown=${onKeyDown} onDblClick=${() => { const sel = props.current.selected; if (sel !== null) props.current.onOpen(sel); }}></canvas>
  </div>`;
}

/* ---------- Side panel: one note ---------- */
function LinkList({ title, groups, onPick, empty }) {
  const count = groups.reduce((a, g) => a + g.items.length, 0);
  return html`<section class="bm-links">
    <h3 class="bm-h3">${title} <span class="bm-count num">${fmtInt(new Set(groups.flatMap((g) => g.items.map((x) => x.i))).size)}</span></h3>
    ${count === 0 ? html`<p class="small faint">${empty}</p>` : groups.map((g) => html`<div class="bm-rel">
      <p class="bm-rel-name small"><span class=${`tag ${g.rel === 'mentions' ? '' : 'tag-accent'}`}>${g.label}</span></p>
      <ul class="bm-rel-list">${g.items.slice(0, 30).map((x) => html`<li><button type="button" class=${`bm-link ${x.wanted ? 'is-wanted' : ''}`} onClick=${() => onPick(x.i)}>
        <span class="truncate">${x.title}</span><span class="faint small">${x.wanted ? 'not written' : x.type}</span>
      </button></li>`)}${g.items.length > 30 ? html`<li class="small faint">and ${g.items.length - 30} more</li>` : null}</ul>
    </div>`)}
  </section>`;
}

function NotePanel({ base, i, local, depth, onLocal, onDepth, onPick, onRead, onClose, pathFrom, onPathStart, path, onPathClear, brainArg }) {
  const p = notePanel(base, i);
  if (!p) return null;
  const n = p.node;
  const counts = `${plural(p.parents.length + p.friends.length, 'link')} here, ${plural(p.children.length + p.friends.length, 'link')} out`;
  return html`<aside class="bm-panel" aria-labelledby="bm-note-title">
    <header class="bm-panel-head">
      <div class="bm-panel-meta">
        <span class="kind-tag">${n.wanted ? 'Not written yet' : n.type}</span>
        ${!n.wanted && n.group ? html`<span class="faint small">${n.group}</span>` : null}
        ${n.updated ? html`<span class="faint small">Updated ${relDay(n.updated)}</span>` : null}
      </div>
      <h2 id="bm-note-title" class="bm-note-title">${n.title}</h2>
      <div class="bm-panel-close"><${IconButton} icon="close" size="sm" label="Close the note (Esc)" onClick=${onClose} /></div>
    </header>
    ${n.wanted
      ? html`<p class="small muted">${plural(n.refs || p.parents.length, 'link')} point${(n.refs || p.parents.length) === 1 ? 's' : ''} at a note nobody has written yet. Writing it joins those notes together.</p>
        <p class="small faint">Ask your agent: <${CommandHint} cmd=${`cairn brain capture --title "${n.title}"`} /></p>`
      : html`${n.summary ? html`<p class="bm-summary">${n.summary}</p>` : html`<p class="small faint">No summary yet.</p>`}
        <p class="small muted">${counts}${p.cluster && p.cluster.size > 1 && p.cluster.lead !== i ? html`, in the cluster around <button type="button" class="link-button" onClick=${() => onPick(p.cluster.lead)}>${p.cluster.name}</button>` : null}.</p>
        <div class="bm-panel-actions">
          <${Button} size="sm" variant="primary" icon="note" onClick=${() => onRead(i)}>Read</${Button}>
          <${Button} size="sm" variant=${local ? 'secondary' : 'ghost'} icon="route" aria-pressed=${String(local)} onClick=${() => onLocal(!local)}>${local ? 'Whole brain' : 'Local graph'}</${Button}>
          <${Button} size="sm" variant="ghost" icon="arrowRight" aria-pressed=${String(pathFrom === i)} onClick=${() => onPathStart(pathFrom === i ? null : i)}>${pathFrom === i ? 'Pick the other note…' : 'Path to…'}</${Button}>
        </div>
        ${local ? html`<div class="bm-depth"><${Segmented} size="sm" label="How far from this note" value=${String(depth)} onChange=${(v) => onDepth(Number(v))}
          options=${[{ value: '1', label: '1 link' }, { value: '2', label: '2 links' }, { value: '3', label: '3 links' }]} /></div>` : null}`}
    ${path ? html`<section class="bm-path" aria-label="Path between two notes">
      <h3 class="bm-h3">${path.length > 1 ? `${plural(path.length - 1, 'link')} apart` : 'No path'}</h3>
      ${path.length > 1 ? html`<ol class="bm-path-list">${path.map((k) => html`<li><button type="button" class="link-button" onClick=${() => onPick(k)}>${base.nodes[k].title}</button></li>`)}</ol>`
        : html`<p class="small muted">These two notes are not linked, even through other notes.</p>`}
      <${Button} size="sm" variant="ghost" icon="close" onClick=${onPathClear}>Clear the path</${Button}>
    </section>` : null}
    <${LinkList} title="Links here" groups=${p.linkedFrom} onPick=${onPick} empty="No note links here yet." />
    <${LinkList} title="Links to" groups=${p.linksTo} onPick=${onPick} empty=${n.wanted ? 'A note not written yet links nowhere.' : 'This note links to no other note.'} />
    ${!n.wanted ? html`<p class="small faint bm-panel-cli"><${CommandHint} cmd=${`cairn brain get "${n.title}" --summary${brainArg}`} /></p>` : null}
  </aside>`;
}

/* ---------- Side panel: the brain at a glance (garden insights) ---------- */
function InsightList({ title, hint, items, base, onPick, render }) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const shown = all ? items : items.slice(0, INSIGHT_SHOW);
  return html`<section class="bm-insight">
    <h3 class="bm-h3">${title} <span class="bm-count num">${fmtInt(items.length)}</span></h3>
    <p class="small faint">${hint}</p>
    <ul class="bm-rel-list">${shown.map((i) => html`<li><button type="button" class=${`bm-link ${base.nodes[i].wanted ? 'is-wanted' : ''}`} onClick=${() => onPick(i)}>
      <span class="truncate">${base.nodes[i].title}</span><span class="faint small num">${render(base.nodes[i], i)}</span>
    </button></li>`)}</ul>
    ${items.length > INSIGHT_SHOW ? html`<button type="button" class="link-button small" onClick=${() => setAll(!all)}>${all ? 'Show fewer' : `Show all ${fmtInt(items.length)}`}</button>` : null}
  </section>`;
}

function Insights({ base, onPick }) {
  const ins = base.insights;
  const notes = base.nodes.filter((n) => !n.wanted).length;
  return html`<aside class="bm-panel bm-glance" aria-labelledby="bm-glance-title">
    <h2 id="bm-glance-title" class="bm-note-title">At a glance</h2>
    <dl class="bm-stats">
      <div><dt>Notes</dt><dd class="num">${fmtInt(notes)}</dd></div>
      <div><dt>Links</dt><dd class="num">${fmtInt(base.edges.filter((e) => !base.nodes[e.s].wanted && !base.nodes[e.t].wanted).length)}</dd></div>
      <div><dt>Linked</dt><dd class="num">${Math.round(ins.linkedShare * 100)}%</dd></div>
      <div><dt>Clusters</dt><dd class="num">${fmtInt(ins.clusterCount)}</dd></div>
    </dl>
    <p class="small muted">Pick a note on the map or below. Hover lights its neighbours; a click opens its links.</p>
    <${InsightList} title="Hubs" hint="The most linked notes: good places to start." items=${ins.hubs} base=${base} onPick=${onPick} render=${(n) => plural(n.degree, 'link')} />
    <${InsightList} title="Bridges" hint="Notes that join three clusters or more." items=${ins.bridges} base=${base} onPick=${onPick} render=${(n, i) => `${new Set(base.adj[i].map(({ n: j }) => base.nodes[j].cluster)).size} clusters`} />
    <${InsightList} title="Wanted notes" hint="Linked to, but nobody wrote them yet." items=${ins.wanted} base=${base} onPick=${onPick} render=${(n) => plural(n.refs || n.degree, 'link')} />
    <${InsightList} title="Orphans" hint="Notes with no link in or out: link them, or let them go." items=${ins.orphans} base=${base} onPick=${onPick} render=${(n) => n.type} />
  </aside>`;
}

/* ---------- The list twin of the canvas ---------- */
function MapList({ base, view, selected, onPick }) {
  const { rows, more } = listRows(base, view);
  return html`<div class="bm-list-wrap">
    <table class="bm-table">
      <caption class="sr-only">Notes on the map, most linked first</caption>
      <thead><tr><th scope="col">Note</th><th scope="col">Type</th><th scope="col">Zone</th><th scope="col" class="num">Links here</th><th scope="col" class="num">Links out</th></tr></thead>
      <tbody>${rows.map((r) => html`<tr class=${r.i === selected ? 'is-current' : ''}>
        <td><button type="button" class=${`link-button ${r.wanted ? 'is-wanted' : ''}`} aria-current=${r.i === selected ? 'true' : undefined} onClick=${() => onPick(r.i)}>${r.title}</button></td>
        <td>${r.type}</td><td>${r.group}</td><td class="num">${fmtInt(r.inDeg)}</td><td class="num">${fmtInt(r.outDeg)}</td>
      </tr>`)}</tbody>
    </table>
    ${more ? html`<p class="small faint">And ${fmtInt(more)} more: search to narrow.</p>` : null}
  </div>`;
}

/* ---------- The tab ---------- */
export function BrainMap({ b }) {
  const brainArg = b.own ? 'own' : b.id;
  const res = useResource(`/api/brain/graph?brain=${enc(brainArg)}`);
  const init = useMemo(readQuery, []);
  const [q, setQ] = useState(init.get('q') || '');
  const [colorBy, setColorBy] = useState(COLOR_BY.some((c) => c.value === init.get('color')) ? init.get('color') : 'group');
  const [layout, setLayout] = useState(init.get('layout') === 'zones' ? 'zones' : 'free');
  const [mode, setMode] = useState(init.get('view') === 'list' ? 'list' : 'map');
  const [showWanted, setShowWanted] = useState(init.get('wanted') !== '0');
  const [showOrphans, setShowOrphans] = useState(init.get('orphans') !== '0');
  const [typedOnly, setTypedOnly] = useState(init.get('links') === 'typed');
  const [hiddenTypes, setHiddenTypes] = useState(init.get('hide') ? init.get('hide').split(',') : []);
  const [labels, setLabels] = useState(['all', 'none'].includes(init.get('labels')) ? init.get('labels') : 'auto');
  const [selPath, setSelPath] = useState(init.get('note') || null);
  const [local, setLocal] = useState(init.get('local') === '1');
  const [depth, setDepth] = useState(Math.max(1, Math.min(3, Number(init.get('depth')) || 1)));
  const [until, setUntil] = useState(null); // time-lapse step index, null = today
  const [playing, setPlaying] = useState(false);
  const [pathFrom, setPathFrom] = useState(null);
  const [path, setPath] = useState(null);
  const [hover, setHover] = useState(-1);
  const [fitSignal, setFitSignal] = useState(0);
  const [showFilters, setShowFilters] = useState(false);
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const narrow = useMediaQuery('(max-width: 1099px)');
  const themeTick = useThemeTick();
  const area = useRef(null);
  const searchBox = useRef(null);

  const base = useMemo(() => (res.env && res.env.data ? graphBase(res.env.data) : null), [res.env]);
  const selected = base && selPath && base.index.has(selPath) ? base.index.get(selPath) : null;
  const steps = useMemo(() => (base ? monthSteps(base.range) : []), [base]);
  const untilDate = until !== null && steps[until] ? steps[until] : null;
  const view = useMemo(() => (base ? filterGraph(base, {
    query: q, hiddenTypes, showOrphans, showWanted, links: typedOnly ? 'typed' : 'all', focus: local ? selected : null, depth, until: untilDate,
  }) : null), [base, q, hiddenTypes.join(','), showOrphans, showWanted, typedOnly, local, selected, depth, untilDate]);
  const color = useMemo(() => (base ? colorModel(base, colorBy) : null), [base, colorBy]);
  const [colors, setColors] = useState(null);
  useEffect(() => { if (area.current) setColors(readColors(area.current)); }, [themeTick, !!base]);

  useEffect(() => {
    writeQuery({ note: selPath, local: local && selPath ? true : null, depth: local && depth > 1 ? depth : null, color: colorBy !== 'group' ? colorBy : null, layout: layout !== 'free' ? layout : null,
      view: mode !== 'map' ? mode : null, q: q.trim() || null, wanted: showWanted ? null : '0', orphans: showOrphans ? null : '0', links: typedOnly ? 'typed' : null, hide: hiddenTypes.join(',') || null, labels: labels !== 'auto' ? labels : null });
  }, [selPath, local, depth, colorBy, layout, mode, q, showWanted, showOrphans, typedOnly, hiddenTypes.join(','), labels]);

  // Time-lapse: one month per step.
  useEffect(() => {
    if (!playing) return undefined;
    const t = setInterval(() => {
      setUntil((u) => {
        const next = u === null ? 0 : u + 1;
        if (next >= steps.length - 1) { setPlaying(false); return null; }
        return next;
      });
    }, reduced ? 1200 : 700);
    return () => clearInterval(t);
  }, [playing, steps.length]);

  // "/" searches the map, like the Notes tab.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"], dialog[open]')) return;
      e.preventDefault();
      if (searchBox.current) searchBox.current.focus();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  if (res.status === 'error' && !res.env) return html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="the map of this brain" />`;
  if (!base || !view) return html`<div class="bm" ref=${area}><div class="bm-skel sunk" aria-busy="true"><${Skeleton} lines=${8} label="Drawing the map" /></div></div>`;

  const realNotes = base.nodes.filter((n) => !n.wanted).length;
  if (realNotes === 0) {
    return html`<div class="bm" ref=${area}><${EmptyState} stones=${1} title="Nothing to map yet"
      body="The map draws every note and the [[links]] between them. This brain has no note the hub may show yet: the brain keeper writes notes as you work, or add Markdown notes in Obsidian." /></div>`;
  }

  const pick = (i, { shift } = {}) => {
    if (i === null || i === undefined) { setSelPath(null); setPath(null); setPathFrom(null); return; }
    if ((pathFrom !== null && pathFrom !== i) || (shift && selected !== null && selected !== i)) {
      const from = pathFrom !== null ? pathFrom : selected;
      setPath(shortestPath(base, from, i) || [from]);
      setPathFrom(null);
      return;
    }
    setSelPath(base.nodes[i].id);
    const api = area.current && area.current.querySelector('.bm-canvas-wrap');
    if (api && api.mapApi) setTimeout(() => api.mapApi.centerOn(i), 30);
  };
  const read = (i) => {
    const n = base.nodes[i];
    if (!n || n.wanted) return;
    openDrawer({
      title: n.title,
      subtitle: `${n.type}, ${n.id}`,
      render: () => html`<${BrainReader} key=${n.id} note=${{ path: n.id, title: n.title, type: n.type }} brain=${brainArg} inDrawer onOpenNote=${(target) => {
        const key = foldText(String(target).replace(/\.md$/i, ''));
        const j = base.nodes.findIndex((m) => !m.wanted && (foldText(m.title) === key || foldText(m.id.replace(/\.md$/i, '')) === key || foldText(m.id.split('/').pop().replace(/\.md$/i, '')) === key));
        if (j >= 0) { pick(j); read(j); }
      }} />`,
    });
  };
  const mapApi = () => { const el = area.current && area.current.querySelector('.bm-canvas-wrap'); return el ? el.mapApi : null; };
  const savePicture = () => {
    const api = mapApi();
    if (!api) return;
    const a = document.createElement('a');
    a.href = api.picture();
    a.download = `brain-map-${brainArg}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  const toggleType = (t) => setHiddenTypes((h) => (h.includes(t) ? h.filter((x) => x !== t) : [...h, t]));

  const hoverNode = hover >= 0 ? base.nodes[hover] : null;
  const notesShown = view.shown;
  const label = `Map of ${b.displayName}: ${plural(notesShown, 'note')} and ${plural(view.edges.length, 'link')} shown. ${selected !== null ? `${base.nodes[selected].title} is selected. ` : ''}Use the list view to read them as a table.`;
  const slotOf = color.slotOf;

  return html`<div class=${`bm ${narrow ? 'is-narrow' : ''}`} ref=${area}>
    <div class="bm-toolbar" role="toolbar" aria-label="Map controls">
      <div class="bm-search" role="search">
        <${Icon} name="search" size=${16} />
        <label class="sr-only" for="bm-q">Find notes on the map</label>
        <input id="bm-q" ref=${searchBox} type="search" autocomplete="off" spellcheck="false" maxlength="120" placeholder="Find on the map…" value=${q}
          onInput=${(e) => setQ(e.currentTarget.value)} onKeyDown=${(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              const first = base.nodes.findIndex((_, i) => view.match[i] && view.visible[i]);
              if (first >= 0) pick(first);
            } else if (e.key === 'Escape' && q) { e.preventDefault(); setQ(''); }
          }} />
        ${q ? html`<span class="small faint num bm-search-count">${fmtInt(view.matches)}</span>` : html`<span aria-hidden="true"><${Kbd}>/</${Kbd}></span>`}
      </div>
      <${Segmented} size="sm" label="Colour the notes by" value=${colorBy} onChange=${setColorBy} options=${COLOR_BY} />
      <${Segmented} size="sm" label="Layout" value=${layout} onChange=${(v) => { setLayout(v); setFitSignal((x) => x + 1); }}
        options=${[{ value: 'free', label: 'Links', title: 'Notes settle where their links pull them' }, { value: 'zones', label: 'Zones', title: 'Each zone gets its own place, like sections on a whiteboard' }]} />
      <${Button} size="sm" variant=${showFilters ? 'secondary' : 'ghost'} icon="layout" aria-expanded=${String(showFilters)} aria-controls="bm-filters" onClick=${() => setShowFilters(!showFilters)}>Filters${hiddenTypes.length || typedOnly || !showOrphans || !showWanted ? html` <span class="bm-dot" aria-label="some are on"></span>` : null}</${Button}>
      <span class="bm-spacer"></span>
      <${Segmented} size="sm" label="Show as" value=${mode} onChange=${setMode} options=${[{ value: 'map', label: 'Map', icon: 'brain' }, { value: 'list', label: 'List', icon: 'note' }]} />
      ${mode === 'map' ? html`<${IconButton} icon="minus" size="sm" label="Zoom out (-)" onClick=${() => mapApi() && mapApi().zoom(0.8)} />
        <${IconButton} icon="plus" size="sm" label="Zoom in (+)" onClick=${() => mapApi() && mapApi().zoom(1.25)} />
        <${IconButton} icon="eye" size="sm" label="Fit the map (0)" onClick=${() => mapApi() && mapApi().fit()} />
        <${IconButton} icon="copy" size="sm" label="Save the map as a picture" onClick=${savePicture} />` : null}
    </div>

    ${showFilters ? html`<div id="bm-filters" class="bm-filters sunk">
      <div class="bm-filter-row">
        <span class="small bm-filter-label">Types</span>
        <div class="bn-chips" role="group" aria-label="Note types shown">
          ${base.types.map((t) => html`<button type="button" class="bn-chip" aria-pressed=${String(!hiddenTypes.includes(t))} onClick=${() => toggleType(t)}><span>${t}</span><span class="bn-chip-count num">${fmtInt(base.nodes.filter((n) => n.type === t && !n.wanted).length)}</span></button>`)}
        </div>
      </div>
      <div class="bm-filter-row bm-switches">
        <label class="bm-switch"><${Switch} size="sm" checked=${showWanted} onChange=${setShowWanted} label="Show wanted notes" word=${false} /> <span class="small">Wanted notes</span></label>
        <label class="bm-switch"><${Switch} size="sm" checked=${showOrphans} onChange=${setShowOrphans} label="Show orphans" word=${false} /> <span class="small">Orphans</span></label>
        <label class="bm-switch"><${Switch} size="sm" checked=${typedOnly} onChange=${setTypedOnly} label="Typed links only" word=${false} /> <span class="small">Typed links only (up, related, topics…), not mentions</span></label>
        <${Segmented} size="sm" label="Note names" value=${labels} onChange=${setLabels} options=${[{ value: 'auto', label: 'Names: auto' }, { value: 'all', label: 'All' }, { value: 'none', label: 'None' }]} />
      </div>
    </div>` : null}

    <div class="bm-body">
      <div class="bm-stage">
        ${mode === 'map' ? html`
          ${colors ? html`<${MapCanvas} base=${base} view=${view} colors=${colors} slotOf=${slotOf} layout=${layout} selected=${selected} pathIdx=${path}
            labels=${labels} onSelect=${pick} onOpen=${read} onHoverChange=${setHover} reduced=${reduced} fitSignal=${`${fitSignal}:${local}:${selected !== null && local ? selected : ''}`} label=${label}
            zoneLabels=${!(local && selected !== null) && layout === 'zones'} />` : html`<div class="bm-canvas-wrap"></div>`}
          ${hoverNode ? html`<div class="bm-tip" role="status"><strong>${hoverNode.title}</strong><span class="faint small">${hoverNode.wanted ? 'Not written yet' : `${hoverNode.type}, ${plural(hoverNode.degree, 'link')}`}</span></div>` : null}
          ${pathFrom !== null ? html`<div class="bm-mode-note small" role="status"><${Icon} name="arrowRight" size=${14} /> Pick the note to reach from “${base.nodes[pathFrom].title}” (Esc to cancel).</div>` : null}
          <p id="bm-keys" class="sr-only">Arrow keys walk from the selected note to a linked note; Enter reads it; plus and minus zoom; zero fits the map; Escape clears the selection.</p>`
          : html`<${MapList} base=${base} view=${view} selected=${selected} onPick=${pick} />`}
        <div class="bm-foot">
          <ul class="bm-legend" aria-label="Colours">
            ${color.legend.map((l) => html`<li><span class=${`bm-swatch ${l.slot >= 0 ? `map-${l.slot + 1}` : 'map-muted'}`} aria-hidden="true"></span><span class="small">${l.label}</span>${l.count ? html`<span class="faint small num">${fmtInt(l.count)}</span>` : null}</li>`)}
            ${showWanted && base.insights.wanted.length ? html`<li><span class="bm-swatch is-wanted" aria-hidden="true"></span><span class="small">Not written yet</span></li>` : null}
          </ul>
          ${steps.length > 1 ? html`<div class="bm-lapse">
            <${IconButton} icon=${playing ? 'close' : 'play'} size="sm" label=${playing ? 'Stop the time-lapse' : 'Play how this brain grew'} pressed=${playing} onClick=${() => { if (!playing && until === null) setUntil(0); setPlaying(!playing); }} />
            <label class="sr-only" for="bm-until">Show the notes as they were at</label>
            <input id="bm-until" class="bm-range" type="range" min="0" max=${steps.length - 1} step="1" value=${until === null ? steps.length - 1 : until}
              onInput=${(e) => { setPlaying(false); const v = Number(e.currentTarget.value); setUntil(v >= steps.length - 1 ? null : v); }} />
            <span class="small num bm-lapse-date">${untilDate ? `Up to ${untilDate.slice(0, 7)}` : 'Today'}</span>
          </div>` : null}
          <p class="small faint bm-count-line">
            ${plural(notesShown, 'note')}, ${plural(view.edges.length, 'link')}${view.wantedShown ? `, ${plural(view.wantedShown, 'wanted note')}` : ''} on the map${local && selected !== null ? ` around “${base.nodes[selected].title}”` : ''}.
            ${(res.env.notes || []).map((n) => html` <span>${plainNote(n)}.</span>`)}
          </p>
        </div>
      </div>
      ${selected !== null
        ? html`<${NotePanel} base=${base} i=${selected} local=${local} depth=${depth} onLocal=${(v) => { setLocal(v); }} onDepth=${setDepth} onPick=${pick} onRead=${read}
            onClose=${() => pick(null)} pathFrom=${pathFrom} onPathStart=${setPathFrom} path=${path} onPathClear=${() => setPath(null)} brainArg=${b.own ? '' : ` --brain ${b.id}`} />`
        : html`<${Insights} base=${base} onPick=${pick} />`}
    </div>
  </div>`;
}
