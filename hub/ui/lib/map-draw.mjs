// Draws the brain map on its canvas (components/brain-map.mjs owns the canvas, the pointer and the keyboard).
// Made for thousands of notes: what is outside the frame is skipped, links that look the same are drawn together
// instead of one by one, and the number of names follows the room there is, most linked notes first.

const TAU = Math.PI * 2;
const BATCH = 400; // links per path: one endless path is slower to fill in than a few
const NAME_ROOM = 36000; // square pixels of map per name, zoomed out
const ARROWS = 1.1; // zoom from which links show their direction
const DENSE = 1500; // links on screen from which the far view quiets them, so the clusters show through

export const noteRadius = (n) => (n.wanted ? 4 : Math.min(18, 3.5 + Math.sqrt(n.degree) * 1.7));
/** Notes grow with the zoom, within limits. Seen from far, thousands of them get smaller stones than a few dozen, or they would hide each other. */
export const noteScale = (k, count = 0) => Math.min(1.6, Math.max(count > 600 ? Math.max(0.3, 0.7 * Math.sqrt(600 / count)) : 0.7, k));

/** How many names fit, by zoom: all of them once close, else by the size of the canvas. */
export function nameBudget({ w, h, k, labels }) {
  if (labels === 'none') return 0;
  if (labels === 'all' || k > 1.6) return 600;
  return Math.max(8, Math.round(((w * h) / NAME_ROOM) * Math.max(1, k * 2)));
}

/**
 * The map is two layers. What is quiet (zone titles, every link, every note) is painted once and kept as a picture;
 * what is lit (the note under the pointer, its links, a path, search results, names) goes on top. Moving the pointer
 * over thousands of notes then repaints only the few that light up.
 * @param {CanvasRenderingContext2D} ctx @param {object} s the map state (lib/map-state.mjs) @param {object} p what to draw
 */
export function drawMap(ctx, s, p) {
  const { base: B, view: V, colors: C, slotOf, selected: sel, pathIdx: P, labels: L, zoneLabels: Z, missing } = p;
  const { sim, k, tx, ty, dpr, w, h } = s;
  const top = ctx;
  const focus = s.hover >= 0 ? s.hover : sel === null || sel === undefined ? -1 : sel;
  const near = new Set();
  if (focus >= 0) { near.add(focus); for (const { n } of B.adj[focus]) near.add(n); for (const { n } of B.unlinkedOf[focus]) near.add(n); }
  const onPath = new Map((P || []).map((i, at) => [i, at]));
  const searching = V.matches > 0;
  const dim = near.size > 0 || onPath.size > 0 || searching;
  const isLit = (i) => near.has(i) || onPath.has(i) || (searching && V.match[i] === 1);
  const X = (i) => sim.x[i] * k + tx;
  const Y = (i) => sim.y[i] * k + ty;
  const scale = noteScale(k, sim.active.length);
  const font = (weight, px) => `${weight} ${px}px Geologica, system-ui, sans-serif`;

  // The quiet layer is good for as long as nothing it shows has moved. Two are kept, as it looks with and without
  // something lit: a pointer crossing the map goes from one to the other all the time.
  const key = [k, tx, ty, w, h, dpr, sim.steps, Boolean(Z), s.zones, V, C, slotOf];
  const side = dim ? 1 : 0;
  let back = s.back[side];
  if (!back || back.key.some((v, i) => v !== key[i])) {
    const canvas = back ? back.canvas : document.createElement('canvas');
    if (canvas.width !== top.canvas.width || canvas.height !== top.canvas.height) { canvas.width = top.canvas.width; canvas.height = top.canvas.height; }
    back = { canvas, key };
    s.back[side] = back;
    ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    quiet();
  }
  ctx = top;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.drawImage(back.canvas, 0, 0);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  lights();
  s.dirty = false;

  function quiet() {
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
      ctx.font = font(600, Math.round(Math.max(15, Math.min(30, 13 / Math.max(k, 0.35)))));
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = C.zone;
      // Zones layout: the title sits above its zone, like a section's; otherwise at its centre.
      for (const [g, a] of sums) if (a.c >= 3) ctx.fillText(g, a.x / a.c, s.zones ? a.top - 22 : a.y / a.c);
    }

    // Links: by look (typed, across zones, to a wanted note).
    const looks = [[], [], [], [], [], [], [], []];
    let onScreen = 0;
    for (const ek of V.edges) {
      const e = B.edges[ek];
      const x0 = X(e.s); const y0 = Y(e.s); const x1 = X(e.t); const y1 = Y(e.t);
      if ((x0 < 0 && x1 < 0) || (y0 < 0 && y1 < 0) || (x0 > w && x1 > w) || (y0 > h && y1 > h)) continue;
      onScreen += 1;
      const across = s.zones && B.nodes[e.s].group !== B.nodes[e.t].group;
      looks[(e.typed ? 1 : 0) + (across ? 2 : 0) + (B.nodes[e.s].wanted || B.nodes[e.t].wanted ? 4 : 0)].push(e);
    }
    const far = onScreen > DENSE ? Math.max(0.4, Math.min(1, k * 2.4)) : 1;
    ctx.lineCap = 'butt';
    looks.forEach((edges, look) => {
      if (!edges.length) return;
      ctx.globalAlpha = (dim ? 0.18 : look & 2 ? 0.35 : 1) * far;
      ctx.strokeStyle = look & 1 ? C.lineStrong : C.line;
      ctx.lineWidth = look & 1 ? 1.2 : 0.8;
      ctx.setLineDash(look & 4 && k > 0.3 ? [3, 3] : []);
      for (let at = 0; at < edges.length; at += BATCH) {
        ctx.beginPath();
        for (let j = at; j < Math.min(edges.length, at + BATCH); j++) { ctx.moveTo(X(edges[j].s), Y(edges[j].s)); ctx.lineTo(X(edges[j].t), Y(edges[j].t)); }
        ctx.stroke();
      }
      if (k > ARROWS && !dim) { ctx.setLineDash([]); ctx.fillStyle = ctx.strokeStyle; for (const e of edges) arrow(e); }
    });

    // Notes, by colour. One disc at a time: a single path of thousands of discs takes the browser almost twice as long.
    const byColor = new Map();
    const wantedNotes = [];
    for (const i of inFrame()) {
      if (B.nodes[i].wanted) { wantedNotes.push(i); continue; }
      const slot = slotOf(B.nodes[i]);
      if (!byColor.has(slot)) byColor.set(slot, []);
      byColor.get(slot).push(i);
    }
    ctx.globalAlpha = dim ? 0.22 : 1;
    for (const [slot, list] of byColor) { ctx.fillStyle = colorOf(slot); for (const i of list) { ctx.beginPath(); disc(i); ctx.fill(); } }
    hollow(wantedNotes);
    ctx.globalAlpha = 1;
  }

  function colorOf(slot) { return slot >= 0 ? C.palette[slot] : C.muted; }
  function disc(i, extra = 0) { const r = noteRadius(B.nodes[i]) * scale + extra; ctx.moveTo(X(i) + r, Y(i)); ctx.arc(X(i), Y(i), r, 0, TAU); }
  function hollow(list) { // a note nobody wrote yet
    if (!list.length) return;
    ctx.setLineDash(k > 0.3 ? [2.5, 2.5] : []);
    ctx.strokeStyle = C.faint;
    ctx.lineWidth = k > 0.3 ? 1.4 : 0.8;
    ctx.beginPath();
    for (const i of list) disc(i);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  function inFrame() {
    return sim.active.filter((i) => { if (!V.visible[i]) return false; const x = X(i); const y = Y(i); return x > -30 && y > -50 && x < w + 30 && y < h + 30; });
  }
  function arrow(e) { // which note links to which (both ways: none)
    if (e.both) return;
    const [from, to] = e.fwd.length ? [e.s, e.t] : [e.t, e.s];
    const dx = X(to) - X(from); const dy = Y(to) - Y(from);
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const r = noteRadius(B.nodes[to]) * scale + 2;
    const ux = dx / len; const uy = dy / len;
    const ax = X(to) - ux * r; const ay = Y(to) - uy * r;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax - ux * 7 - uy * 3.5, ay - uy * 7 + ux * 3.5);
    ctx.lineTo(ax - ux * 7 + uy * 3.5, ay - uy * 7 - ux * 3.5);
    ctx.closePath();
    ctx.fill();
  }
  function lights() {
    const lit = [];
    if (focus >= 0) for (const { e } of B.adj[focus]) if (V.visible[B.edges[e].s] && V.visible[B.edges[e].t] && V.has(e)) lit.push(B.edges[e]);
    for (let at = 1; P && at < P.length; at++) { const step = B.adj[P[at]].find(({ n }) => n === P[at - 1]); if (step && !lit.includes(B.edges[step.e])) lit.push(B.edges[step.e]); }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = C.accent;
    ctx.fillStyle = C.accent;
    for (const e of lit) {
      ctx.lineWidth = 1.8;
      ctx.setLineDash(B.nodes[e.s].wanted || B.nodes[e.t].wanted ? [3, 3] : []);
      ctx.beginPath();
      ctx.moveTo(X(e.s), Y(e.s));
      ctx.lineTo(X(e.t), Y(e.t));
      ctx.stroke();
      if (k > ARROWS) { ctx.setLineDash([]); arrow(e); }
    }
    // Missing links: one note names the other without linking it. Dotted, for the note in focus or, on request, all.
    const gaps = missing ? B.unlinked : focus >= 0 ? B.unlinkedOf[focus].map(({ u }) => B.unlinked[u]) : [];
    if (gaps.length) {
      ctx.strokeStyle = C.gap;
      ctx.lineCap = 'round';
      ctx.lineWidth = 2;
      ctx.setLineDash([0.1, 5]);
      for (const own of [false, true]) {
        ctx.globalAlpha = own || !dim ? 0.95 : 0.25;
        ctx.beginPath();
        for (const g of gaps) {
          if (!V.visible[g.s] || !V.visible[g.t] || (g.s === focus || g.t === focus) !== own) continue;
          ctx.moveTo(X(g.s), Y(g.s));
          ctx.lineTo(X(g.t), Y(g.t));
        }
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // Notes that are lit, over their quiet selves.
    const shown = inFrame();
    if (dim) {
      const on = shown.filter(isLit);
      for (const i of on) if (!B.nodes[i].wanted) { ctx.fillStyle = colorOf(slotOf(B.nodes[i])); ctx.beginPath(); disc(i); ctx.fill(); }
      hollow(on.filter((i) => B.nodes[i].wanted));
    }
    const ring = (list, color, width) => {
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath();
      for (const i of list) disc(i, 3.5);
      ctx.stroke();
    };
    ring(shown.filter((i) => i !== sel && i !== s.mark && ((searching && V.match[i]) || onPath.has(i))), C.accent, 2);
    if (sel !== null && sel !== undefined && V.visible[sel]) ring([sel], C.text, 3);
    // The result under the arrow keys: a second, wider ring, so it is found at a glance among the others.
    if (s.mark >= 0 && V.visible[s.mark]) { ring([s.mark], C.accent, 3); ctx.globalAlpha = 0.5; ctx.beginPath(); disc(s.mark, 10); ctx.stroke(); ctx.globalAlpha = 1; }

    // Names: lit ones first, then the most linked, as many as there is room for; one that would cover another waits.
    let budget = nameBudget({ w, h, k, labels: L });
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    ctx.font = font(500, 12);
    const first = (i) => (i === sel || i === s.mark || i === s.hover ? 2 : isLit(i) ? 1 : 0);
    const names = shown.filter((i) => first(i) || (L === 'all' ? true : L !== 'none' && !dim));
    names.sort((a, b) => first(b) - first(a) || B.nodes[b].degree - B.nodes[a].degree || a - b);
    const boxes = [];
    for (const i of names) {
      const rank = first(i);
      if (rank < 2 && budget <= 0 && (L !== 'none' || boxes.length > 60)) break;
      const n = B.nodes[i];
      const text = n.title.length > 42 ? `${n.title.slice(0, 40)}…` : n.title;
      let width = s.names.get(i);
      if (width === undefined) { width = ctx.measureText(text).width; s.names.set(i, width); }
      const x = X(i); const y = Y(i) + noteRadius(n) * scale;
      const x0 = x - width / 2 - 2; const x1 = x + width / 2 + 2; const y0 = y + 3; const y1 = y + 19;
      if (x1 < 0 || x0 > w || y0 > h) continue;
      if (L !== 'all' && rank < 2 && boxes.some((o) => x0 < o.x1 && x1 > o.x0 && y0 < o.y1 && y1 > o.y0)) continue;
      boxes.push({ x0, y0, x1, y1 });
      budget -= 1;
      ctx.globalAlpha = rank || !dim ? 1 : 0.4;
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = C.halo;
      ctx.strokeText(text, x, y + 4);
      ctx.fillStyle = n.wanted && !rank ? C.faint : C.text;
      ctx.fillText(text, x, y + 4);
    }
    ctx.globalAlpha = 1;
  }
}
