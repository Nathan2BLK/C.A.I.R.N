// Force layout for the brain map: repulsion (Barnes-Hut quadtree, so a few thousand notes stay smooth),
// springs along links, a soft pull to the centre and, in the "Zones" layout, a pull towards each zone's
// place on a ring (Heptabase-like sections). Deterministic: the same graph lands in the same place.
// No DOM: `node --test` runs it.

const THETA2 = 0.81; // Barnes-Hut opening angle 0.9, squared
const MAX_DEPTH = 24;

function buildTree(sim, act) {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const i of act) {
    const x = sim.x[i]; const y = sim.y[i];
    if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  }
  const size = Math.max(maxX - minX, maxY - minY, 1) + 1;
  const build = (ids, x0, y0, s, depth) => {
    let mass = 0; let cx = 0; let cy = 0;
    for (const i of ids) { const m = sim.mass[i]; mass += m; cx += sim.x[i] * m; cy += sim.y[i] * m; }
    const node = { size: s, mass, cx: cx / mass, cy: cy / mass, kids: null, ids: null };
    if (ids.length <= 1 || depth >= MAX_DEPTH) { node.ids = ids; return node; }
    const h = s / 2;
    const parts = [[], [], [], []];
    for (const i of ids) parts[(sim.x[i] >= x0 + h ? 1 : 0) + (sim.y[i] >= y0 + h ? 2 : 0)].push(i);
    node.kids = [];
    parts.forEach((p, q) => { if (p.length) node.kids.push(build(p, x0 + (q & 1) * h, y0 + (q >> 1) * h, h, depth + 1)); });
    return node;
  };
  return build(act, minX, minY, size, 0);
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
    this.active = [];
    this.edges = [];
    this.mode = 'free';
    this.alpha = 1;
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

  pin(i, x, y) { this.fx[i] = x; this.fy[i] = y; this.x[i] = x; this.y[i] = y; this.vx[i] = 0; this.vy[i] = 0; }
  unpin(i) { this.fx[i] = NaN; this.fy[i] = NaN; }

  tick() {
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
    const tree = buildTree(this, active);
    const k = this.repel * alpha;
    const push = (i, dx, dy, m) => {
      let d2 = dx * dx + dy * dy;
      if (d2 < 1) { dx += 0.5 - ((i * 7919) % 100) / 100; dy += 0.5 - ((i * 104729) % 100) / 100; d2 = Math.max(1, dx * dx + dy * dy); }
      const f = (k * m) / d2;
      vx[i] -= dx * f;
      vy[i] -= dy * f;
    };
    for (const i of active) {
      const xi = x[i]; const yi = y[i];
      const stack = [tree];
      while (stack.length) {
        const node = stack.pop();
        if (node.ids) {
          for (const j of node.ids) if (j !== i) push(i, x[j] - xi, y[j] - yi, this.mass[j]);
          continue;
        }
        const dx = node.cx - xi; const dy = node.cy - yi;
        const d2 = dx * dx + dy * dy;
        if ((node.size * node.size) / (d2 || 1e-9) < THETA2) { push(i, dx, dy, node.mass); continue; }
        for (const kid of node.kids) stack.push(kid);
      }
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
