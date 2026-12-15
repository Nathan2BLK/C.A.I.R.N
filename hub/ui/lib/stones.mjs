// Stones for every cairn Cairn draws (Home trail, Brains range, brain pages, the mark; the deck pack has a TypeScript port in utils/shapes.ts).
// A stone is a flat, worn river slab seen a little from above: an irregular rounded outline (a closed smooth
// curve through jittered points of a squashed superellipse, flatter underneath), a lit top face, and a dark
// lower edge where it sits on the stone below. Each stone is drawn from a seed, so a given day or brain keeps
// its stones between renders. Pure geometry: returns SVG path strings, never touches the DOM.

/** Seeded random (FNV-1a hash into Park-Miller): the same key always draws the same stones. */
export function seeded(key) {
  let h = 2166136261;
  for (const ch of String(key)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  let s = ((h >>> 0) % 2147483646) + 1;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647);
}

const f = (n) => (Math.round(n * 10) / 10).toString();

// A closed Catmull-Rom spline through points, as cubic Béziers: rounded, no corners.
function closedSmooth(pts) {
  const n = pts.length;
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n]; const p1 = pts[i]; const p2 = pts[(i + 1) % n]; const p3 = pts[(i + 2) % n];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(p2[0])} ${f(p2[1])}`;
  }
  return `${d}Z`;
}

// An open smooth curve (for the top face's lower edge).
function openSmooth(pts) {
  let d = `${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i]; const p1 = pts[i]; const p2 = pts[i + 1]; const p3 = pts[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(p2[0])} ${f(p2[1])}`;
  }
  return d;
}

/**
 * stone(rnd, { cx, cy, w, h, tilt }) -> { body, face, edge, top, bottom }
 * body: the whole outline. face: the lit upper surface (top edge down to a wavering line a little above the
 * middle). edge: the shaded underside lip. top / bottom: y of the highest and lowest point (for stacking).
 */
export function stone(rnd, { cx = 0, cy = 0, w = 48, h = 13, tilt = 0 } = {}) {
  const j = () => rnd() - 0.5;
  const N = 14;
  const rx = w / 2; const ry = h / 2;
  // Squashed superellipse: slab-like sides, rounded ends; the underside flatter than the top.
  const e = 2.6 + rnd() * 0.9;
  const lean = j() * 0.18; // one end a touch thicker than the other
  const pts = [];
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    const c = Math.cos(t); const s = Math.sin(t);
    let x = Math.sign(c) * Math.abs(c) ** (2 / e) * rx;
    let y = Math.sign(s) * Math.abs(s) ** (2 / e) * ry;
    const r = 1 + j() * 0.12;
    x *= r; y *= r * (1 + lean * (x / rx));
    if (y > 0) y *= 0.82; // flatter underneath: it rests on the stone below
    pts.push([x, y]);
  }
  const cos = Math.cos(tilt); const sin = Math.sin(tilt);
  const place = ([x, y]) => [cx + x * cos - y * sin, cy + x * sin + y * cos];
  const outline = pts.map(place);
  const ys = outline.map((p) => p[1]);
  // Top face: the upper half of the outline (right end to left end over the top) closed by a gentle curve.
  const upper = pts.filter(([, y]) => y <= 0.1 * ry).sort((a, b) => b[0] - a[0]);
  const lipY = -ry * (0.05 + rnd() * 0.12);
  const lip = [[-rx * 0.94, lipY + j() * ry * 0.12], [-rx * 0.35, lipY + ry * 0.1 + j() * ry * 0.12], [rx * 0.3, lipY + ry * 0.06 + j() * ry * 0.12], [rx * 0.94, lipY + j() * ry * 0.12]];
  const faceTop = upper.map(place);
  const face = `M${openSmooth([...faceTop, ...lip.map(place)])}Z`;
  // Underside lip: a crescent along the lower outline.
  const lower = pts.filter(([, y]) => y >= -0.05 * ry).sort((a, b) => a[0] - b[0]);
  const inner = lower.map(([x, y]) => [x * 0.9, y * 0.35 + ry * 0.2]).reverse();
  const edge = `M${openSmooth([...lower.map(place), ...inner.map(place)])}Z`;
  return { body: closedSmooth(outline), face, edge, top: Math.min(...ys), bottom: Math.max(...ys) };
}

/**
 * cairn(key, count, { cx, base, w, h, maxHeight }) -> [{ body, face, edge, index, top }]
 * `count` stones stacked on the ground at `base` (y grows downwards), base stone widest, each one narrower,
 * set a little off and tilted on the one below, like a cairn built by hand on a trail. When a tall pile would
 * pass `maxHeight`, stones get thinner rather than the pile taller.
 */
export function cairn(key, count, { cx = 40, base = 60, w = 48, h = 13, maxHeight = Infinity, taper, minW = 0.5 } = {}) {
  const rnd = seeded(key);
  const n = Math.max(0, count | 0);
  // Tall piles narrow more slowly, so eight stones still read as a cairn and not a column.
  const tp = taper ?? Math.min(0.14, 0.62 / Math.max(1, n));
  const fit = Number.isFinite(maxHeight) && n ? Math.min(1, maxHeight / (n * h * 0.86)) : 1;
  const out = [];
  let y = base;
  let x = cx;
  for (let k = 0; k < n; k++) {
    const width = w * Math.max(minW, 1 - tp * k ** 0.9) * (0.94 + rnd() * 0.12);
    const height = h * fit * (0.86 + rnd() * 0.24) * (k === n - 1 && n > 1 ? 0.92 : 1);
    x += (rnd() - 0.5) * w * 0.12;
    x = cx + Math.max(-w * 0.12, Math.min(w * 0.12, x - cx));
    const tilt = (rnd() - 0.5) * 0.12;
    const s = stone(rnd, { cx: x, cy: y - height * 0.45, w: width, h: height, tilt });
    out.push({ ...s, index: k });
    y = s.top + height * 0.16; // the next stone sits a little into this one's dome
  }
  return out;
}

/** The ground shadow under a cairn: a soft flat ellipse path. */
export function groundShadow(cx, base, w) {
  const rx = w * 0.62; const ry = Math.max(1.5, w * 0.06);
  return `M${f(cx - rx)} ${f(base)} a${f(rx)} ${f(ry)} 0 1 0 ${f(rx * 2)} 0 a${f(rx)} ${f(ry)} 0 1 0 ${f(-rx * 2)} 0Z`;
}
