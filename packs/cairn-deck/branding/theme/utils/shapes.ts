// Waymark shapes, shared by the layouts: worn stones, contour rings, smooth ground lines and the
// trail of sections. Everything is seeded, so a slide draws the same stones on every render, in the
// editor, the presenter view and the export alike.

export type Point = [number, number]

/** A small seeded random (Park-Miller), stable between renders. */
export function seeded(seed = 7) {
  let state = Math.max(1, Math.floor(Math.abs(seed)) % 2147483646)
  return () => (state = (state * 16807) % 2147483647) / 2147483647
}

// One worn slab, as the Cairn Hub draws it (hub/ui/lib/stones.mjs): a squashed superellipse with jittered,
// rounded edges, flatter underneath where it rests on the stone below. Points in a unit box (0..1).
function slabPoints(seed: number, count = 14): Point[] {
  const r = seeded(seed * 97 + 13)
  const j = () => r() - 0.5
  const e = 2.6 + r() * 0.9
  const lean = j() * 0.18
  const raw: Point[] = []
  for (let i = 0; i < count; i += 1) {
    const t = (i / count) * Math.PI * 2
    const c = Math.cos(t)
    const s = Math.sin(t)
    let x = Math.sign(c) * Math.abs(c) ** (2 / e)
    let y = Math.sign(s) * Math.abs(s) ** (2 / e)
    const k = 1 + j() * 0.12
    x *= k
    y *= k * (1 + lean * x)
    if (y > 0) y *= 0.82
    raw.push([x, y])
  }
  const xs = raw.map((p) => p[0])
  const ys = raw.map((p) => p[1])
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  return raw.map(([x, y]) => [(x - x0) / (x1 - x0), (y - y0) / (y1 - y0)])
}

// A closed Catmull-Rom curve through the points, as cubic Bézier segments (no corners).
function closedSmooth(points: Point[]): string {
  const n = points.length
  const f = (v: number) => v.toFixed(1)
  let d = `M${f(points[0][0])} ${f(points[0][1])}`
  for (let i = 0; i < n; i += 1) {
    const p0 = points[(i - 1 + n) % n]
    const p1 = points[i]
    const p2 = points[(i + 1) % n]
    const p3 = points[(i + 2) % n]
    d += ` C${f(p1[0] + (p2[0] - p0[0]) / 6)} ${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)} ${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])} ${f(p2[1])}`
  }
  return `${d}Z`
}

/** One stone's outline in a unit box (0..1): a rounded worn slab, 28 points for a smooth polygon. */
export function stoneOutline(seed: number): Point[] {
  const pts = slabPoints(seed)
  const n = pts.length
  const out: Point[] = []
  for (let i = 0; i < n; i += 1) {
    const p0 = pts[(i - 1 + n) % n]
    const p1 = pts[i]
    const p2 = pts[(i + 1) % n]
    const p3 = pts[(i + 2) % n]
    out.push(p1)
    // The curve's midpoint between p1 and p2 (Catmull-Rom at t = 0.5).
    out.push([0, 1].map((a) => (-p0[a] + 9 * p1[a] + 9 * p2[a] - p3[a]) / 16) as Point)
  }
  return out
}

/** The stone as a CSS clip-path, for an HTML block that holds text. */
export function stoneClip(seed: number): string {
  return `polygon(${stoneOutline(seed).map(([x, y]) => `${(x * 100).toFixed(1)}% ${(y * 100).toFixed(1)}%`).join(', ')})`
}

/** The stone as an SVG path in a box (x, y, w, h): rounded, the same family as the Hub's stones. */
export function stonePath(x: number, y: number, w: number, h: number, seed: number): string {
  return closedSmooth(slabPoints(seed).map(([px, py]) => [x + px * w, y + py * h]))
}

/**
 * A cairn of `count` stones standing on (cx, ground), widest at the bottom; each stone is set a
 * little off the one below, like a cairn built by hand. Returns the stones bottom-up.
 */
export function cairnStones(cx: number, ground: number, width: number, count: number, seed = 1) {
  const r = seeded(seed * 31 + 5)
  const stones: { d: string, x: number, y: number, w: number, h: number }[] = []
  let y = ground
  for (let k = 0; k < count; k += 1) {
    const w = width * (1 - (k / Math.max(count, 3)) * 0.55) * (0.94 + r() * 0.1)
    const h = Math.max(3, width * (0.23 - k * 0.012))
    const off = (r() - 0.5) * width * 0.14
    const x = cx - w / 2 + off
    y -= h
    stones.push({ d: stonePath(x, y, w, h, seed * 11 + k), x, y, w, h })
    y += h * 0.1 // each stone sits a little into the one below
  }
  return stones
}

/** Closed irregular rings around a summit (cx, cy), as on a survey map. Every fifth is an index contour. */
export function contourRings(options: { cx: number, cy: number, rings?: number, start?: number, step?: number, sx?: number, sy?: number, seed?: number }) {
  const { cx, cy, rings = 12, start = 30, step = 34, sx = 1.6, sy = 0.7, seed = 3 } = options
  const out: { d: string, index: boolean }[] = []
  for (let ring = 0; ring < rings; ring += 1) {
    const radius = start + ring * step
    let d = ''
    for (let a = 0; a <= 96; a += 1) {
      const t = (a / 96) * Math.PI * 2
      const wobble = 1 + 0.08 * Math.sin(3 * t + ring * 0.7 + seed) + 0.045 * Math.sin(5 * t - ring * 1.3 + seed * 2) + 0.02 * Math.sin(9 * t + ring)
      const x = cx + radius * wobble * sx * Math.cos(t)
      const y = cy + radius * wobble * sy * Math.sin(t)
      d += `${a ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`
    }
    out.push({ d: `${d}Z`, index: ring % 5 === 4 })
  }
  return out
}

/** A smooth line through points (Catmull-Rom as cubic Béziers). */
export function smoothLine(points: Point[]): string {
  if (points.length === 0) return ''
  let d = `M${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i - 1] || points[i]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[i + 2] || p2
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
    d += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`
  }
  return d
}

/** Horizontal strata lines every `gap` units, for inside a ground clip. */
export function strata(width: number, from: number, to: number, gap = 6): string {
  let d = ''
  for (let y = from; y < to; y += gap) d += `M0 ${y}H${width}`
  return d
}

export type Stop = { no: number, title: string, chapter: string, ideas: number }

/**
 * The sections of the deck from Slidev's routes: each `section` slide is a cairn, and the slides
 * until the next section are its stones (ideas). Section numbers are computed, never typed.
 */
export function sectionStops(routes: any[]): Stop[] {
  const all = routes.filter((route) => !route.meta?.slide?.frontmatter?.disabled && !route.meta?.slide?.frontmatter?.hide)
  const stops: Stop[] = []
  all.forEach((route, index) => {
    const fm = route.meta?.slide?.frontmatter || {}
    if (fm.layout !== 'section') return
    let ideas = 0
    for (let next = index + 1; next < all.length; next += 1) {
      const layout = all[next].meta?.slide?.frontmatter?.layout
      if (layout === 'section' || layout === 'closing') break
      ideas += 1
    }
    const title = route.meta?.slide?.title || fm.title || ''
    stops.push({ no: route.no, title, chapter: fm.chapter || title, ideas })
  })
  return stops
}

// ---------- Lit stones, as the Cairn Hub draws them (hub/ui/lib/stones.mjs, same maths) ----------
// A stone is a flat river slab seen a little from above: the outline (body), a lit top face and a dark
// underside lip (edge). A cairn of them is set a little off and tilted on the one below.

type Rnd = () => number

/** Seeded random from a string or number key (FNV-1a into Park-Miller), as the Hub's. */
export function seededKey(key: string | number): Rnd {
  let h = 2166136261
  for (const ch of String(key)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  let s = ((h >>> 0) % 2147483646) + 1
  return () => ((s = (s * 16807) % 2147483647) / 2147483647)
}

const f1 = (n: number) => (Math.round(n * 10) / 10).toString()

function openSmooth(pts: Point[]): string {
  let d = `${f1(pts[0][0])} ${f1(pts[0][1])}`
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i - 1] || pts[i]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[i + 2] || p2
    d += ` C${f1(p1[0] + (p2[0] - p0[0]) / 6)} ${f1(p1[1] + (p2[1] - p0[1]) / 6)} ${f1(p2[0] - (p3[0] - p1[0]) / 6)} ${f1(p2[1] - (p3[1] - p1[1]) / 6)} ${f1(p2[0])} ${f1(p2[1])}`
  }
  return d
}

export type LitStone = { body: string, face: string, edge: string, top: number, bottom: number, left: number, right: number, index: number }

/** One lit stone centred on (cx, cy), w wide and h tall, turned by `tilt` radians. */
export function litStone(rnd: Rnd, { cx = 0, cy = 0, w = 48, h = 13, tilt = 0 } = {}): Omit<LitStone, 'index'> {
  const j = () => rnd() - 0.5
  const N = 14
  const rx = w / 2
  const ry = h / 2
  const e = 2.6 + rnd() * 0.9
  const lean = j() * 0.18
  const pts: Point[] = []
  for (let i = 0; i < N; i += 1) {
    const t = (i / N) * Math.PI * 2
    const c = Math.cos(t)
    const s = Math.sin(t)
    let x = Math.sign(c) * Math.abs(c) ** (2 / e) * rx
    let y = Math.sign(s) * Math.abs(s) ** (2 / e) * ry
    const r = 1 + j() * 0.12
    x *= r
    y *= r * (1 + lean * (x / rx))
    if (y > 0) y *= 0.82
    pts.push([x, y])
  }
  const cos = Math.cos(tilt)
  const sin = Math.sin(tilt)
  const place = ([x, y]: Point): Point => [cx + x * cos - y * sin, cy + x * sin + y * cos]
  const outline = pts.map(place)
  const xs = outline.map((p) => p[0])
  const ys = outline.map((p) => p[1])
  const upper = pts.filter(([, y]) => y <= 0.1 * ry).sort((a, b) => b[0] - a[0])
  const lipY = -ry * (0.05 + rnd() * 0.12)
  const lip: Point[] = [[-rx * 0.94, lipY + j() * ry * 0.12], [-rx * 0.35, lipY + ry * 0.1 + j() * ry * 0.12], [rx * 0.3, lipY + ry * 0.06 + j() * ry * 0.12], [rx * 0.94, lipY + j() * ry * 0.12]]
  const face = `M${openSmooth([...upper.map(place), ...lip.map(place)])}Z`
  const lower = pts.filter(([, y]) => y >= -0.05 * ry).sort((a, b) => a[0] - b[0])
  const inner = lower.map(([x, y]): Point => [x * 0.9, y * 0.35 + ry * 0.2]).reverse()
  const edge = `M${openSmooth([...lower.map(place), ...inner.map(place)])}Z`
  return { body: closedSmooth(outline), face, edge, top: Math.min(...ys), bottom: Math.max(...ys), left: Math.min(...xs), right: Math.max(...xs) }
}

/** `count` lit stones stacked on the ground at `base` (y grows down), widest first: the Hub's cairn(). */
export function litCairn(key: string | number, count: number, { cx = 40, base = 60, w = 48, h = 13, taper, minW = 0.5 }: { cx?: number, base?: number, w?: number, h?: number, taper?: number, minW?: number } = {}): LitStone[] {
  const rnd = seededKey(key)
  const n = Math.max(0, count | 0)
  const tp = taper ?? Math.min(0.14, 0.62 / Math.max(1, n))
  const out: LitStone[] = []
  let y = base
  let x = cx
  for (let k = 0; k < n; k += 1) {
    const width = w * Math.max(minW, 1 - tp * k ** 0.9) * (0.94 + rnd() * 0.12)
    const height = h * (0.86 + rnd() * 0.24) * (k === n - 1 && n > 1 ? 0.92 : 1)
    x += (rnd() - 0.5) * w * 0.12
    x = cx + Math.max(-w * 0.12, Math.min(w * 0.12, x - cx))
    const tilt = (rnd() - 0.5) * 0.12
    const s = litStone(rnd, { cx: x, cy: y - height * 0.45, w: width, h: height, tilt })
    out.push({ ...s, index: k })
    y = s.top + height * 0.16
  }
  return out
}

/** The soft ground shadow under a cairn. */
export function groundShadow(cx: number, base: number, w: number): string {
  const rx = w * 0.62
  const ry = Math.max(1.5, w * 0.06)
  return `M${f1(cx - rx)} ${f1(base)} a${f1(rx)} ${f1(ry)} 0 1 0 ${f1(rx * 2)} 0 a${f1(rx)} ${f1(ry)} 0 1 0 ${f1(-rx * 2)} 0Z`
}
