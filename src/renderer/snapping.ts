import type { Rect } from '../shared/types'

/**
 * Smart guides: snaps a moving box to the edges and centres of nearby boxes (and to extra
 * lines such as layout-grid columns or ruler guides), Figma-style. All values are in one
 * coordinate space (frame-local for layers, world for frames).
 */

export interface GuideLine {
  /** 'x' = vertical line at x = pos; 'y' = horizontal line at y = pos */
  axis: 'x' | 'y'
  pos: number
  from: number
  to: number
}

export interface Snap {
  dx: number
  dy: number
  lines: GuideLine[]
}

const xs = (r: Rect) => [r.x, r.x + r.width / 2, r.x + r.width]
const ys = (r: Rect) => [r.y, r.y + r.height / 2, r.y + r.height]

/**
 * Best offset (≤ threshold) on each axis that lines one of the box's edges/centre up with a
 * target's edge/centre or an extra line. `edges` limits which of the box's own lines may snap
 * (e.g. only the right/bottom edge while resizing).
 */
export function snapBox(
  box: Rect,
  targets: Rect[],
  threshold: number,
  extra: { x?: number[]; y?: number[] } = {},
  edges: { x?: number[]; y?: number[] } = {}
): Snap {
  const axis = (own: number[], cands: number[]) => {
    let best: number | null = null
    for (const o of own) for (const c of cands) {
      const d = c - o
      if (Math.abs(d) <= threshold && (best === null || Math.abs(d) < Math.abs(best))) best = d
    }
    return best
  }
  const ownX = (edges.x ?? [0, 1, 2]).map((i) => xs(box)[i])
  const ownY = (edges.y ?? [0, 1, 2]).map((i) => ys(box)[i])
  const dx = axis(ownX, [...targets.flatMap(xs), ...(extra.x ?? [])]) ?? 0
  const dy = axis(ownY, [...targets.flatMap(ys), ...(extra.y ?? [])]) ?? 0
  const moved = { ...box, x: box.x + dx, y: box.y + dy }
  return { dx, dy, lines: guideLines(moved, targets, extra, edges) }
}

/** Red guide lines for every edge/centre of `box` that lines up with a target or extra line. */
export function guideLines(box: Rect, targets: Rect[], extra: { x?: number[]; y?: number[] } = {}, edges: { x?: number[]; y?: number[] } = {}): GuideLine[] {
  const out: GuideLine[] = []
  const near = (a: number, b: number) => Math.abs(a - b) < 0.5
  for (const i of edges.x ?? [0, 1, 2]) {
    const v = xs(box)[i]
    const hits = targets.filter((t) => xs(t).some((c) => near(c, v)))
    if (hits.length) {
      const all = [box, ...hits]
      out.push({ axis: 'x', pos: v, from: Math.min(...all.map((r) => r.y)), to: Math.max(...all.map((r) => r.y + r.height)) })
    } else if ((extra.x ?? []).some((c) => near(c, v))) out.push({ axis: 'x', pos: v, from: box.y - 40, to: box.y + box.height + 40 })
  }
  for (const i of edges.y ?? [0, 1, 2]) {
    const v = ys(box)[i]
    const hits = targets.filter((t) => ys(t).some((c) => near(c, v)))
    if (hits.length) {
      const all = [box, ...hits]
      out.push({ axis: 'y', pos: v, from: Math.min(...all.map((r) => r.x)), to: Math.max(...all.map((r) => r.x + r.width)) })
    } else if ((extra.y ?? []).some((c) => near(c, v))) out.push({ axis: 'y', pos: v, from: box.x - 40, to: box.x + box.width + 40 })
  }
  return out
}

export interface Measure {
  x1: number
  y1: number
  x2: number
  y2: number
  label: number
}

const contains = (a: Rect, b: Rect) => a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height

/** ⌥-hover distances between the selection `a` and the hovered box `b` (same space). */
export function measure(a: Rect, b: Rect): Measure[] {
  const out: Measure[] = []
  const inner = contains(b, a) ? a : contains(a, b) ? b : null
  if (inner) {
    const outer = inner === a ? b : a
    const cx = inner.x + inner.width / 2
    const cy = inner.y + inner.height / 2
    const top = inner.y - outer.y
    const left = inner.x - outer.x
    const right = outer.x + outer.width - (inner.x + inner.width)
    const bottom = outer.y + outer.height - (inner.y + inner.height)
    if (top > 0) out.push({ x1: cx, y1: outer.y, x2: cx, y2: inner.y, label: top })
    if (bottom > 0) out.push({ x1: cx, y1: inner.y + inner.height, x2: cx, y2: outer.y + outer.height, label: bottom })
    if (left > 0) out.push({ x1: outer.x, y1: cy, x2: inner.x, y2: cy, label: left })
    if (right > 0) out.push({ x1: inner.x + inner.width, y1: cy, x2: outer.x + outer.width, y2: cy, label: right })
    return out
  }
  // Separate boxes: the gap on each axis where they don't overlap, drawn through the overlap
  // (or from the selection's centre when they don't overlap on the other axis either).
  const oy1 = Math.max(a.y, b.y)
  const oy2 = Math.min(a.y + a.height, b.y + b.height)
  const ox1 = Math.max(a.x, b.x)
  const ox2 = Math.min(a.x + a.width, b.x + b.width)
  const midY = oy2 > oy1 ? (oy1 + oy2) / 2 : a.y + a.height / 2
  const midX = ox2 > ox1 ? (ox1 + ox2) / 2 : a.x + a.width / 2
  if (b.x >= a.x + a.width) out.push({ x1: a.x + a.width, y1: midY, x2: b.x, y2: midY, label: b.x - (a.x + a.width) })
  else if (a.x >= b.x + b.width) out.push({ x1: b.x + b.width, y1: midY, x2: a.x, y2: midY, label: a.x - (b.x + b.width) })
  if (b.y >= a.y + a.height) out.push({ x1: midX, y1: a.y + a.height, x2: midX, y2: b.y, label: b.y - (a.y + a.height) })
  else if (a.y >= b.y + b.height) out.push({ x1: midX, y1: b.y + b.height, x2: midX, y2: a.y, label: a.y - (b.y + b.height) })
  return out
}

/** Bounding box of several rects. */
export function union(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  return { x, y, width: Math.max(...rects.map((r) => r.x + r.width)) - x, height: Math.max(...rects.map((r) => r.y + r.height)) - y }
}
