// Waymark shapes, shared by the layouts: split stones, contour rings, smooth ground lines and the
// trail of sections. Everything is seeded, so a slide draws the same stones on every render, in the
// editor, the presenter view and the export alike.

export type Point = [number, number]

/** A small seeded random (Park-Miller), stable between renders. */
export function seeded(seed = 7) {
  let state = Math.max(1, Math.floor(Math.abs(seed)) % 2147483646)
  return () => (state = (state * 16807) % 2147483647) / 2147483647
}

/** One split-slab stone: an irregular hexagon in a unit box (0..1), flat top and bottom faces. */
export function stoneOutline(seed: number): Point[] {
  const r = seeded(seed * 97 + 13)
  const j = () => r() - 0.5
  return [
    [0.0 + r() * 0.04, 0.58 + j() * 0.22],
    [0.1 + j() * 0.08, 0.04 + r() * 0.08],
    [0.58 + j() * 0.24, 0.0],
    [0.95 + r() * 0.05, 0.3 + j() * 0.22],
    [0.92 - r() * 0.05, 1.0],
    [0.3 + j() * 0.24, 0.97 + r() * 0.03],
  ]
}

/** The stone as a CSS clip-path, for an HTML block that holds text. */
export function stoneClip(seed: number): string {
  return `polygon(${stoneOutline(seed).map(([x, y]) => `${(x * 100).toFixed(1)}% ${(y * 100).toFixed(1)}%`).join(', ')})`
}

/** The stone as an SVG path in a box (x, y, w, h). */
export function stonePath(x: number, y: number, w: number, h: number, seed: number): string {
  return `M${stoneOutline(seed).map(([px, py]) => `${(x + px * w).toFixed(1)} ${(y + py * h).toFixed(1)}`).join(' L')}Z`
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
    y -= Math.max(1.2, width * 0.035)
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
