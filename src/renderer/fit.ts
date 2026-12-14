/**
 * Fitting bézier curves to a run of points (#28): the pencil turns a freehand stroke into a few
 * smooth curves, and Simplify redraws a path with fewer points. Philip J. Schneider's method
 * ("An Algorithm for Automatically Fitting Digitized Curves", Graphics Gems, 1990): fit one cubic
 * by least squares, and split the run where it misses most until every piece is within `error`.
 */
import type { Pt } from './vector'

export interface Cubic {
  c1: Pt
  c2: Pt
  p: Pt
}

const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y })
const addP = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y })
const scale = (a: Pt, k: number): Pt => ({ x: a.x * k, y: a.y * k })
const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y
const len = (a: Pt) => Math.hypot(a.x, a.y)
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y)
const unit = (a: Pt): Pt => {
  const l = len(a)
  return l > 1e-12 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 }
}

/** Point on a cubic (p0, c1, c2, p3) at t. */
function bez(b: Pt[], t: number): Pt {
  const u = 1 - t
  return {
    x: u * u * u * b[0].x + 3 * u * u * t * b[1].x + 3 * u * t * t * b[2].x + t * t * t * b[3].x,
    y: u * u * u * b[0].y + 3 * u * u * t * b[1].y + 3 * u * t * t * b[2].y + t * t * t * b[3].y
  }
}
function bezD1(b: Pt[], t: number): Pt {
  const u = 1 - t
  return {
    x: 3 * (u * u * (b[1].x - b[0].x) + 2 * u * t * (b[2].x - b[1].x) + t * t * (b[3].x - b[2].x)),
    y: 3 * (u * u * (b[1].y - b[0].y) + 2 * u * t * (b[2].y - b[1].y) + t * t * (b[3].y - b[2].y))
  }
}
function bezD2(b: Pt[], t: number): Pt {
  const u = 1 - t
  return {
    x: 6 * (u * (b[2].x - 2 * b[1].x + b[0].x) + t * (b[3].x - 2 * b[2].x + b[1].x)),
    y: 6 * (u * (b[2].y - 2 * b[1].y + b[0].y) + t * (b[3].y - 2 * b[2].y + b[1].y))
  }
}

/** Removes points that repeat the one before them. */
function dedupe(pts: Pt[]): Pt[] {
  const out: Pt[] = []
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > 1e-9) out.push(p)
  return out
}

/**
 * Cubics through `pts` (the first point is where they start), each within `error` of the points.
 * `startTan` / `endTan` fix the direction the curve leaves the first point and arrives at the last.
 */
export function fitCurve(input: Pt[], error: number, startTan?: Pt, endTan?: Pt): Cubic[] {
  const pts = dedupe(input)
  if (pts.length < 2) return []
  const t1 = startTan ? unit(startTan) : unit(sub(pts[1], pts[0]))
  const t2 = endTan ? unit(endTan) : unit(sub(pts[pts.length - 2], pts[pts.length - 1]))
  return fitRun(pts, 0, pts.length - 1, t1, t2, Math.max(error, 1e-6))
}

function fitRun(pts: Pt[], first: number, last: number, t1: Pt, t2: Pt, error: number): Cubic[] {
  if (last - first === 1) {
    const d = dist(pts[first], pts[last]) / 3
    return [{ c1: addP(pts[first], scale(t1, d)), c2: addP(pts[last], scale(t2, d)), p: pts[last] }]
  }
  let u = chordParams(pts, first, last)
  let b = generate(pts, first, last, u, t1, t2)
  let [maxErr, split] = maxError(pts, first, last, b, u)
  if (maxErr < error) return [toCubic(b)]
  // Close: try improving the parameters before splitting.
  if (maxErr < error * 4) {
    for (let k = 0; k < 20; k++) {
      u = reparameterize(pts, first, last, u, b)
      b = generate(pts, first, last, u, t1, t2)
      ;[maxErr, split] = maxError(pts, first, last, b, u)
      if (maxErr < error) return [toCubic(b)]
    }
  }
  // Split where it misses most, with a shared direction there so the curves join smoothly.
  let tc = unit(sub(pts[split - 1], pts[split + 1]))
  if (len(tc) < 1e-12) tc = unit({ x: -(pts[split].y - pts[split - 1].y), y: pts[split].x - pts[split - 1].x })
  return [...fitRun(pts, first, split, t1, tc, error), ...fitRun(pts, split, last, scale(tc, -1), t2, error)]
}

const toCubic = (b: Pt[]): Cubic => ({ c1: b[1], c2: b[2], p: b[3] })

function chordParams(pts: Pt[], first: number, last: number): number[] {
  const u = [0]
  for (let i = first + 1; i <= last; i++) u.push(u[u.length - 1] + dist(pts[i], pts[i - 1]))
  const total = u[u.length - 1]
  return u.map((v) => (total > 0 ? v / total : 0))
}

/** Least-squares handles along the fixed directions t1 / t2. */
function generate(pts: Pt[], first: number, last: number, u: number[], t1: Pt, t2: Pt): Pt[] {
  const p0 = pts[first]
  const p3 = pts[last]
  const c = [
    [0, 0],
    [0, 0]
  ]
  const x = [0, 0]
  for (let i = 0; i < u.length; i++) {
    const t = u[i]
    const s = 1 - t
    const a1 = scale(t1, 3 * s * s * t)
    const a2 = scale(t2, 3 * s * t * t)
    c[0][0] += dot(a1, a1)
    c[0][1] += dot(a1, a2)
    c[1][1] += dot(a2, a2)
    const tmp = sub(pts[first + i], bez([p0, p0, p3, p3], t))
    x[0] += dot(a1, tmp)
    x[1] += dot(a2, tmp)
  }
  c[1][0] = c[0][1]
  const det = c[0][0] * c[1][1] - c[1][0] * c[0][1]
  let al = 0
  let ar = 0
  if (Math.abs(det) > 1e-12) {
    al = (x[0] * c[1][1] - x[1] * c[0][1]) / det
    ar = (c[0][0] * x[1] - c[1][0] * x[0]) / det
  }
  const seg = dist(p0, p3)
  const eps = 1e-6 * seg
  // Handles that come out backwards or vanishingly short: a third of the way instead.
  if (al < eps || ar < eps) {
    al = ar = seg / 3
  }
  return [p0, addP(p0, scale(t1, al)), addP(p3, scale(t2, ar)), p3]
}

function maxError(pts: Pt[], first: number, last: number, b: Pt[], u: number[]): [number, number] {
  let max = 0
  let split = Math.floor((last - first + 1) / 2) + first
  for (let i = first + 1; i < last; i++) {
    const d = dist(bez(b, u[i - first]), pts[i])
    if (d > max) {
      max = d
      split = i
    }
  }
  return [max, Math.min(Math.max(split, first + 1), last - 1)]
}

/** Newton–Raphson: each parameter moved to where the curve is nearest its point. */
function reparameterize(pts: Pt[], first: number, last: number, u: number[], b: Pt[]): number[] {
  return u.map((t, i) => {
    const p = pts[first + i]
    const d = sub(bez(b, t), p)
    const d1 = bezD1(b, t)
    const d2 = bezD2(b, t)
    const num = dot(d, d1)
    const den = dot(d1, d1) + dot(d, d2)
    if (Math.abs(den) < 1e-12) return t
    return Math.min(1, Math.max(0, t - num / den))
  })
}
