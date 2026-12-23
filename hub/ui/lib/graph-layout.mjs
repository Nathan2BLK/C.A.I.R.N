// Force layout for the brain map: repulsion (Barnes-Hut quadtree, so a few thousand notes stay smooth),
// springs along links, a soft pull to the centre and, in the "Zones" layout, a pull towards each zone's
// place on a ring (Heptabase-like sections). Deterministic: the same graph lands in the same place.
// No DOM: `node --test` runs it.

const THETA2 = 0.81; // Barnes-Hut opening angle 0.9, squared
const MAX_DEPTH = 24;

/**
 * The quadtree in flat typed arrays, kept and refilled at every step: no object per square, so a map of thousands
 * of notes leaves nothing for the garbage collector to clean between two frames. `kid[4c+q]` is 0 (empty), a cell
 * (> 0) or a note (-1 - i); notes closer than the last level share a square through `next`.
 */
class QuadTree {
  constructor(n) { this.next = new Int32Array(n); this.stack = new Int32Array(4 * MAX_DEPTH + 64); this.grow(Math.max(64, n * 2)); }

  grow(cap) {
    const keep = (Type, old, len) => { const a = new Type(len); if (old) a.set(old); return a; };
    this.cap = cap;
    this.kid = keep(Int32Array, this.kid, cap * 4);
    this.size = keep(Float64Array, this.size, cap);
    this.mass = keep(Float64Array, this.mass, cap);
    this.cx = keep(Float64Array, this.cx, cap);
    this.cy = keep(Float64Array, this.cy, cap);
  }

  cell(size) {
    if (this.used === this.cap) this.grow(this.cap * 2);
    const c = this.used++;
    this.kid.fill(0, c * 4, c * 4 + 4);
    this.size[c] = size; this.mass[c] = 0; this.cx[c] = 0; this.cy[c] = 0;
    return c;
  }

  build(x, y, mass, act) {
    let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
    for (const i of act) {
      if (x[i] < minX) minX = x[i]; if (y[i] < minY) minY = y[i]; if (x[i] > maxX) maxX = x[i]; if (y[i] > maxY) maxY = y[i];
    }
    this.used = 0;
    const side = Math.max(maxX - minX, maxY - minY, 1) + 1;
    this.cell(side);
    for (const i of act) {
      this.next[i] = -1;
      let c = 0; let x0 = minX; let y0 = minY; let h = side / 2; let depth = 0;
      for (;;) {
        // Every square on the way down carries the note: mass and centre are sums, divided once at the end.
        this.mass[c] += mass[i]; this.cx[c] += x[i] * mass[i]; this.cy[c] += y[i] * mass[i];
        const right = x[i] >= x0 + h ? 1 : 0; const low = y[i] >= y0 + h ? 1 : 0;
        const slot = c * 4 + right + low * 2;
        const k = this.kid[slot];
        if (k === 0) { this.kid[slot] = -1 - i; break; }
        x0 += right * h; y0 += low * h; depth += 1;
        if (k > 0) { c = k; h /= 2; continue; }
        const j = -1 - k;
        if (depth >= MAX_DEPTH) { this.next[i] = j; this.kid[slot] = -1 - i; break; }
        // Two notes in one square: cut it, put the first one back one level down, go on with this one.
        const d = this.cell(h);
        this.kid[slot] = d;
        h /= 2;
        this.mass[d] = mass[j]; this.cx[d] = x[j] * mass[j]; this.cy[d] = y[j] * mass[j];
        this.kid[d * 4 + (x[j] >= x0 + h ? 1 : 0) + (y[j] >= y0 + h ? 2 : 0)] = k;
        c = d;
      }
    }
    for (let c = 0; c < this.used; c++) { this.cx[c] /= this.mass[c]; this.cy[c] /= this.mass[c]; }
  }
}

export class ForceLayout {
  /**
   * @param {{nodes: Array<{group?: string, degree?: number}>, edges: Array<{s:number,t:number,typed?:boolean}>, groups?: string[]}} base
   */
  constructor(base, { seed = 1 } = {}) {
    const n = base.nodes.length;
    this.base = base;
    this.n = n;
    this.x = new Float64Array(n);
    this.y = new Float64Array(n);
    this.vx = new Float64Array(n);
    this.vy = new Float64Array(n);
    this.fx = new Float64Array(n).fill(NaN);
    this.fy = new Float64Array(n).fill(NaN);
    this.mass = new Float64Array(n);
    this.tree = new QuadTree(n);
    this.active = [];
    this.edges = [];
    this.mode = 'free';
    this.alpha = 1;
    this.steps = 0; // moves done so far: a drawing is good until this changes
    this.alphaMin = 0.002;
    this.alphaDecay = 1 - Math.pow(this.alphaMin, 1 / 320);
    this.velocityDecay = 0.42;
    this.repel = 150;
    this.linkDistance = 54;
    this.anchors = new Map();
    // Phyllotaxis start, like d3: evenly spread, the same every time.
    const turn = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const r = 12 * Math.sqrt(0.5 + i);
      const a = (i + seed) * turn;
      this.x[i] = r * Math.cos(a);
      this.y[i] = r * Math.sin(a);
      this.mass[i] = 1 + Math.sqrt(base.nodes[i].degree || 0) * 0.6;
    }
    this.setActive(null, null);
  }

  /** Which nodes and edges take part (the visible ones). `visible` a Uint8Array or null for all. */
  setActive(visible, edgeIdx) {
    this.steps += 1;
    this.active = [];
    for (let i = 0; i < this.n; i++) if (!visible || visible[i]) this.active.push(i);
    const list = edgeIdx || this.base.edges.map((_, k) => k);
    const deg = new Float64Array(this.n);
    for (const k of list) { const e = this.base.edges[k]; deg[e.s] += 1; deg[e.t] += 1; }
    this.linked = deg;
    this.edges = list.map((k) => {
      const e = this.base.edges[k];
      return { s: e.s, t: e.t, strength: (e.typed ? 1 : 0.7) / Math.min(deg[e.s] || 1, deg[e.t] || 1), bias: (deg[e.s] || 1) / ((deg[e.s] || 1) + (deg[e.t] || 1)) };
    });
    this.placeAnchors();
  }

  /** 'free' (links only) or 'zones' (each zone pulled to its own place on a ring). */
  setMode(mode) {
    this.mode = mode === 'zones' ? 'zones' : 'free';
    this.placeAnchors();
  }

  placeAnchors() {
    this.anchors = new Map();
    if (this.mode !== 'zones') return;
    const counts = new Map();
    for (const i of this.active) { const g = this.base.nodes[i].group || ''; counts.set(g, (counts.get(g) || 0) + 1); }
    const groups = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
    const total = this.active.length || 1;
    const ring = 120 + 42 * Math.sqrt(total);
    groups.forEach((g, k) => {
      if (k === 0 && groups.length > 2) { this.anchors.set(g, { x: 0, y: 0 }); return; }
      const slots = groups.length > 2 ? groups.length - 1 : groups.length;
      const j = groups.length > 2 ? k - 1 : k;
      const a = (j / slots) * Math.PI * 2 - Math.PI / 2;
      this.anchors.set(g, { x: ring * Math.cos(a), y: ring * Math.sin(a) });
    });
  }

  reheat(alpha = 0.6) { this.alpha = Math.max(this.alpha, alpha); }
  get settled() { return this.alpha < this.alphaMin; }

  pin(i, x, y) { this.steps += 1; this.fx[i] = x; this.fy[i] = y; this.x[i] = x; this.y[i] = y; this.vx[i] = 0; this.vy[i] = 0; }
  unpin(i) { this.fx[i] = NaN; this.fy[i] = NaN; }

  tick() {
    this.steps += 1;
    const { x, y, vx, vy, active } = this;
    const alpha = this.alpha;
    if (active.length === 0) { this.alpha *= 1 - this.alphaDecay; return; }
    // Springs.
    const zones = this.mode === 'zones';
    for (const e of this.edges) {
      // In zones, a link across two zones pulls gently: each zone keeps its own place.
      const across = zones && (this.base.nodes[e.s].group || '') !== (this.base.nodes[e.t].group || '') ? 0.15 : 1;
      let dx = x[e.t] + vx[e.t] - x[e.s] - vx[e.s];
      let dy = y[e.t] + vy[e.t] - y[e.s] - vy[e.s];
      if (dx === 0 && dy === 0) { dx = 0.01; dy = 0.01; }
      const l = Math.sqrt(dx * dx + dy * dy);
      const f = ((l - this.linkDistance) / l) * alpha * e.strength * across;
      dx *= f; dy *= f;
      vx[e.t] -= dx * e.bias; vy[e.t] -= dy * e.bias;
      vx[e.s] += dx * (1 - e.bias); vy[e.s] += dy * (1 - e.bias);
    }
    // Repulsion through the quadtree.
    const { tree, mass } = this;
    tree.build(x, y, mass, active);
    const { kid, size, cx, cy, next, stack } = tree;
    const k = this.repel * alpha;
    for (const i of active) {
      const xi = x[i]; const yi = y[i];
      let fx = 0; let fy = 0; let top = 0;
      stack[top++] = 0;
      while (top) {
        const c = stack[--top];
        for (let slot = c * 4; slot < c * 4 + 4; slot++) {
          const v = kid[slot];
          if (v === 0) continue;
          if (v > 0) {
            const dx = cx[v] - xi; const dy = cy[v] - yi;
            const d2 = dx * dx + dy * dy;
            if (size[v] * size[v] < THETA2 * d2) { const f = (k * tree.mass[v]) / Math.max(1, d2); fx += dx * f; fy += dy * f; } else stack[top++] = v;
            continue;
          }
          for (let j = -1 - v; j !== -1; j = next[j]) {
            if (j === i) continue;
            let dx = x[j] - xi; let dy = y[j] - yi;
            let d2 = dx * dx + dy * dy;
            // On top of each other: a fixed nudge of its own for each note parts them, the same every time.
            if (d2 < 1) { dx += 0.5 - ((i * 7919) % 100) / 100; dy += 0.5 - ((i * 104729) % 100) / 100; d2 = Math.max(1, dx * dx + dy * dy); }
            const f = (k * mass[j]) / d2;
            fx += dx * f; fy += dy * f;
          }
        }
      }
      vx[i] -= fx; vy[i] -= fy;
    }
    // Gravity: to the centre, or to the zone's place.
    const g = this.mode === 'zones' ? 0.3 : 0.035;
    for (const i of active) {
      const a = this.anchors.get(this.base.nodes[i].group || '') || null;
      // A note with no link on screen has nothing holding it: a firmer pull keeps it near the others.
      const gi = this.linked[i] ? g : g * 3;
      vx[i] += ((a ? a.x : 0) - x[i]) * gi * alpha;
      vy[i] += ((a ? a.y : 0) - y[i]) * gi * alpha;
    }
    for (const i of active) {
      if (!Number.isNaN(this.fx[i])) { x[i] = this.fx[i]; y[i] = this.fy[i]; vx[i] = 0; vy[i] = 0; continue; }
      vx[i] *= 1 - this.velocityDecay; vy[i] *= 1 - this.velocityDecay;
      x[i] += vx[i]; y[i] += vy[i];
    }
    this.alpha += (0 - this.alpha) * this.alphaDecay;
  }

  /** Run until settled (or `max` ticks): for reduced motion and for tests. */
  run(max = 400) {
    let t = 0;
    while (!this.settled && t < max) { this.tick(); t += 1; }
    return t;
  }

  /** The box around the active nodes: {x0, y0, x1, y1}. */
  bounds(only = null) {
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const i of only || this.active) {
      if (this.x[i] < x0) x0 = this.x[i]; if (this.y[i] < y0) y0 = this.y[i];
      if (this.x[i] > x1) x1 = this.x[i]; if (this.y[i] > y1) y1 = this.y[i];
    }
    if (x0 === Infinity) return { x0: -100, y0: -100, x1: 100, y1: 100 };
    return { x0, y0, x1, y1 };
  }

  /** The active node nearest to (px, py) within `radius`, or -1. */
  nearest(px, py, radius, visible = null) {
    let best = -1;
    let bestD = radius * radius;
    for (const i of this.active) {
      if (visible && !visible[i]) continue;
      const dx = this.x[i] - px; const dy = this.y[i] - py;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }
}
