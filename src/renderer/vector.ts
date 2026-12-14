/**
 * Point editing of SVG shapes (#28): paths, polygons, polylines and lines. A shape is read into
 * absolute points, edited, and written back as the same element's attribute (d / points /
 * x1 y1 x2 y2), so the file stays plain SVG.
 */
import type { VectorGeom } from '../shared/types'
import { fitCurve } from './fit'

export interface Pt {
  x: number
  y: number
}

/** A path segment with absolute points (H / V become L, S / T become C / Q). */
export type Seg =
  | { c: 'M' | 'L'; p: Pt }
  | { c: 'C'; c1: Pt; c2: Pt; p: Pt }
  | { c: 'Q'; c1: Pt; p: Pt }
  | { c: 'A'; rx: number; ry: number; rot: number; large: number; sweep: number; p: Pt }
  | { c: 'Z' }

export type VShape =
  | { kind: 'path'; segs: Seg[] }
  | { kind: 'points'; pts: Pt[]; closed: boolean }
  | { kind: 'line'; a: Pt; b: Pt }

/** A point the canvas shows: an anchor, or a bézier handle that belongs to one. */
export interface VPoint {
  key: string
  x: number
  y: number
  control: boolean
  /** A handle's anchor (the line between them is drawn) */
  anchor?: Pt
}

const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }

/** Splits path data into commands and numbers (arc flags may be written without separators). */
function tokens(d: string): (string | number)[] {
  const out: (string | number)[] = []
  const re = /([MLHVCSQTAZmlhvcsqtaz])|([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)/g
  let cmd = ''
  let argIndex = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(d))) {
    if (m[1]) {
      cmd = m[1].toUpperCase()
      argIndex = 0
      out.push(m[1])
      continue
    }
    // Arc flags (the 4th and 5th arguments) are single digits: "a1 1 0 01 10 10" packs two flags.
    const i = argIndex % (ARGS[cmd] || 1)
    if (cmd === 'A' && (i === 3 || i === 4) && /^[01]/.test(m[2]) && m[2].length > 1 && !/[.eE]/.test(m[2].slice(0, 2))) {
      out.push(Number(m[2][0]))
      re.lastIndex = m.index + 1
      argIndex++
      continue
    }
    out.push(Number(m[2]))
    argIndex++
  }
  return out
}

export function parsePath(d: string): Seg[] {
  const t = tokens(d)
  const segs: Seg[] = []
  let i = 0
  let cur: Pt = { x: 0, y: 0 }
  let start: Pt = { x: 0, y: 0 }
  let cmd = ''
  let lastCtrl: Pt | null = null
  let lastKind = ''
  const n = () => t[i++] as number
  while (i < t.length) {
    if (typeof t[i] === 'string') cmd = t[i++] as string
    else if (!cmd) {
      i++
      continue
    }
    const rel = cmd === cmd.toLowerCase()
    const C = cmd.toUpperCase()
    const at = (x: number, y: number): Pt => (rel ? { x: cur.x + x, y: cur.y + y } : { x, y })
    if (C === 'Z') {
      segs.push({ c: 'Z' })
      cur = { ...start }
      lastCtrl = null
      lastKind = 'Z'
      continue
    }
    if (i >= t.length || typeof t[i] === 'string') continue
    if (C === 'M') {
      const p = at(n(), n())
      segs.push({ c: 'M', p })
      cur = start = p
      // Pairs after a moveto are linetos.
      cmd = rel ? 'l' : 'L'
      lastCtrl = null
      lastKind = 'M'
    } else if (C === 'L') {
      const p = at(n(), n())
      segs.push({ c: 'L', p })
      cur = p
      lastCtrl = null
      lastKind = 'L'
    } else if (C === 'H') {
      const x = n()
      const p = { x: rel ? cur.x + x : x, y: cur.y }
      segs.push({ c: 'L', p })
      cur = p
      lastCtrl = null
      lastKind = 'L'
    } else if (C === 'V') {
      const y = n()
      const p = { x: cur.x, y: rel ? cur.y + y : y }
      segs.push({ c: 'L', p })
      cur = p
      lastCtrl = null
      lastKind = 'L'
    } else if (C === 'C' || C === 'S') {
      const c1: Pt = C === 'C' ? at(n(), n()) : lastKind === 'C' && lastCtrl ? { x: 2 * cur.x - lastCtrl.x, y: 2 * cur.y - lastCtrl.y } : { ...cur }
      const c2 = at(n(), n())
      const p = at(n(), n())
      segs.push({ c: 'C', c1, c2, p })
      cur = p
      lastCtrl = c2
      lastKind = 'C'
    } else if (C === 'Q' || C === 'T') {
      const c1: Pt = C === 'Q' ? at(n(), n()) : lastKind === 'Q' && lastCtrl ? { x: 2 * cur.x - lastCtrl.x, y: 2 * cur.y - lastCtrl.y } : { ...cur }
      const p = at(n(), n())
      segs.push({ c: 'Q', c1, p })
      cur = p
      lastCtrl = c1
      lastKind = 'Q'
    } else if (C === 'A') {
      const rx = n(), ry = n(), rot = n(), large = n(), sweep = n()
      const p = at(n(), n())
      segs.push({ c: 'A', rx, ry, rot, large, sweep, p })
      cur = p
      lastCtrl = null
      lastKind = 'A'
    } else i++
  }
  return segs
}

const f = (v: number) => String(Math.round(v * 100) / 100)
const pt = (p: Pt) => `${f(p.x)} ${f(p.y)}`

export function serializePath(segs: Seg[]): string {
  return segs
    .map((s) => {
      switch (s.c) {
        case 'M':
        case 'L':
          return `${s.c}${pt(s.p)}`
        case 'C':
          return `C${pt(s.c1)} ${pt(s.c2)} ${pt(s.p)}`
        case 'Q':
          return `Q${pt(s.c1)} ${pt(s.p)}`
        case 'A':
          return `A${f(s.rx)} ${f(s.ry)} ${f(s.rot)} ${s.large ? 1 : 0} ${s.sweep ? 1 : 0} ${pt(s.p)}`
        case 'Z':
          return 'Z'
      }
    })
    .join('')
}

export function parsePoints(points: string): Pt[] {
  const n = (points.match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? []).map(Number)
  const out: Pt[] = []
  for (let i = 0; i + 1 < n.length; i += 2) out.push({ x: n[i], y: n[i + 1] })
  return out
}

/** The editable shape of a geometry from the frame, or null when it has no points to edit. */
export function shapeOf(g: VectorGeom): VShape | null {
  if (g.tag === 'path' && g.d !== undefined) return { kind: 'path', segs: parsePath(g.d) }
  if ((g.tag === 'polygon' || g.tag === 'polyline') && g.points !== undefined) return { kind: 'points', pts: parsePoints(g.points), closed: g.tag === 'polygon' }
  if (g.tag === 'line' && g.line) return { kind: 'line', a: { x: g.line[0], y: g.line[1] }, b: { x: g.line[2], y: g.line[3] } }
  return null
}

/** The attributes that write a shape back. */
export function attrsOf(s: VShape): Record<string, string> {
  if (s.kind === 'path') return { d: serializePath(s.segs) }
  if (s.kind === 'points') return { points: s.pts.map((p) => `${f(p.x)},${f(p.y)}`).join(' ') }
  return { x1: f(s.a.x), y1: f(s.a.y), x2: f(s.b.x), y2: f(s.b.y) }
}

/** Anchors and bézier handles, in the shape's own units. */
export function pointsOf(s: VShape): VPoint[] {
  if (s.kind === 'points') return s.pts.map((p, i) => ({ key: `p${i}`, ...p, control: false }))
  if (s.kind === 'line') return [{ key: 'a', ...s.a, control: false }, { key: 'b', ...s.b, control: false }]
  const out: VPoint[] = []
  let prev: Pt | null = null
  s.segs.forEach((g, i) => {
    if (g.c === 'Z') return
    // A handle that sits on its anchor isn't shown (a corner point of a curve).
    if (g.c === 'C') {
      if (prev && !near(prev, g.c1)) out.push({ key: `${i}.c1`, ...g.c1, control: true, anchor: prev })
      if (!near(g.p, g.c2)) out.push({ key: `${i}.c2`, ...g.c2, control: true, anchor: g.p })
    } else if (g.c === 'Q') out.push({ key: `${i}.c1`, ...g.c1, control: true, anchor: g.p })
    // A closing point drawn on top of its subpath's start is shown once (the start).
    const next = s.segs[i + 1]
    const startOf = [...s.segs.slice(0, i + 1)].reverse().find((x) => x.c === 'M') as { p: Pt } | undefined
    const closesOnStart = next?.c === 'Z' && g.c !== 'M' && startOf && near(startOf.p, g.p)
    if (!closesOnStart) out.push({ key: `${i}.p`, ...g.p, control: false })
    prev = g.p
  })
  return out
}

const near = (a: Pt, b: Pt) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6
const ZERO = 1e-6

const add = (p: Pt, dx: number, dy: number): Pt => ({ x: p.x + dx, y: p.y + dy })

/**
 * Moves one point to (x, y); moving an anchor carries its handles with it. Moving a handle of a
 * smooth point turns the other handle with it (keeping its length) unless `mirror` is false.
 */
export function movePoint(s: VShape, key: string, x: number, y: number, mirror = true): VShape {
  if (s.kind === 'points') {
    const i = Number(key.slice(1))
    return { ...s, pts: s.pts.map((p, k) => (k === i ? { x, y } : p)) }
  }
  if (s.kind === 'line') return key === 'a' ? { ...s, a: { x, y } } : { ...s, b: { x, y } }
  const [iStr, part] = key.split('.')
  const i = Number(iStr)
  const segs = s.segs.map((g) => ({ ...g })) as Seg[]
  const g = segs[i] as Seg & { p: Pt; c1?: Pt; c2?: Pt }
  if (part === 'c1' || part === 'c2') {
    const other = mirror && g.c === 'C' ? oppositeHandle(segs, i, part) : null
    ;(g as Record<string, unknown>)[part] = { x, y }
    if (other) {
      // Keep the two handles on one line through the anchor.
      const len = Math.hypot(other.h.x - other.p.x, other.h.y - other.p.y)
      const dx = x - other.p.x
      const dy = y - other.p.y
      const d = Math.hypot(dx, dy)
      if (d > ZERO) {
        const o = segs[other.seg] as Seg & { c1: Pt; c2: Pt }
        o[other.prop] = { x: other.p.x - (dx / d) * len, y: other.p.y - (dy / d) * len }
      }
    }
    return { kind: 'path', segs }
  }
  const dx = x - g.p.x
  const dy = y - g.p.y
  g.p = { x, y }
  if (g.c === 'C') g.c2 = add(g.c2!, dx, dy)
  const next = segs[i + 1]
  if (next?.c === 'C') next.c1 = add(next.c1, dx, dy)
  // Moving a subpath's start also moves a closing point that sits on it.
  if (g.c === 'M') {
    for (let k = i + 1; k < segs.length && segs[k].c !== 'M'; k++) {
      const z = segs[k + 1]
      const last = segs[k] as Seg & { p?: Pt }
      if (z?.c === 'Z' && last.p && near(last.p, add({ x, y }, -dx, -dy))) {
        last.p = { x, y }
        if (last.c === 'C') last.c2 = add(last.c2, dx, dy)
      }
    }
  }
  return { kind: 'path', segs }
}

// ---------- corner / smooth points and their handles ----------

/** The point a segment starts from (the end of the one before it, or its subpath's start after Z). */
function startOf(segs: Seg[], i: number): Pt | null {
  for (let k = i - 1; k >= 0; k--) {
    const g = segs[k]
    if (g.c !== 'Z') return g.p
    // After a Z the pen is back at that subpath's start.
    for (let j = k - 1; j >= 0; j--) if (segs[j].c === 'M') return (segs[j] as { p: Pt }).p
    return null
  }
  return null
}

/** The subpath's last drawing segment, when the subpath is closed with Z. */
function closingOf(segs: Seg[], m: number): number | null {
  let k = m + 1
  while (k < segs.length && segs[k].c !== 'M' && segs[k].c !== 'Z') k++
  return segs[k]?.c === 'Z' && k - 1 > m ? k - 1 : null
}

/**
 * The segments around the anchor at segment i: the one ending on it (its c2 is the incoming
 * handle) and the one starting from it (its c1 is the outgoing handle), with the anchors before
 * and after. A closed subpath's start uses the segment that closes onto it.
 */
function around(segs: Seg[], i: number) {
  const g = segs[i] as Seg & { p: Pt }
  let inSeg: number | null = null
  let outSeg: number | null = null
  if (g.c === 'M') {
    const k = closingOf(segs, i)
    if (k !== null && near((segs[k] as { p: Pt }).p, g.p)) inSeg = k
  } else inSeg = i
  const n = segs[i + 1]
  if (n && n.c !== 'M' && n.c !== 'Z') outSeg = i + 1
  return { p: g.p, inSeg, outSeg }
}

/** The other handle of the smooth point a handle belongs to, or null when the point is a corner. */
function oppositeHandle(segs: Seg[], i: number, part: 'c1' | 'c2'): { seg: number; prop: 'c1' | 'c2'; p: Pt; h: Pt } | null {
  let anchor: number
  if (part === 'c2') anchor = i
  else {
    anchor = i - 1
    if (anchor < 0 || segs[anchor].c === 'Z') return null
    // c1 of the segment that closes a subpath onto its start belongs to the previous point; c1 of
    // the first segment belongs to the start, which also owns the closing segment's c2.
  }
  const a = around(segs, anchor)
  const mine = part === 'c2' ? a.inSeg : a.outSeg
  const otherSeg = part === 'c2' ? a.outSeg : a.inSeg
  if (mine !== i || otherSeg === null) return null
  const o = segs[otherSeg]
  if (o.c !== 'C') return null
  const prop = part === 'c2' ? 'c1' : 'c2'
  const h = o[prop]
  const cur = (segs[i] as { c1: Pt; c2: Pt })[part]
  if (near(h, a.p) || near(cur, a.p)) return null
  // Smooth: the two handles point away from each other (within about 3°).
  const u = { x: cur.x - a.p.x, y: cur.y - a.p.y }
  const v = { x: h.x - a.p.x, y: h.y - a.p.y }
  const cos = (u.x * v.x + u.y * v.y) / (Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y))
  return cos < -0.9986 ? { seg: otherSeg, prop, p: a.p, h } : null
}

/** A point is smooth when it has a handle that doesn't sit on it. Null for handles and shapes without curves. */
export function pointType(s: VShape, key: string): 'corner' | 'smooth' | null {
  if (s.kind !== 'path') return s.kind === 'points' ? 'corner' : null
  const [iStr, part] = key.split('.')
  if (part !== 'p') return null
  const segs = s.segs
  const a = around(segs, Number(iStr))
  const handle = (k: number | null, prop: 'c1' | 'c2') => k !== null && segs[k].c === 'C' && !near((segs[k] as { c1: Pt; c2: Pt })[prop], a.p)
  const q = (k: number | null) => k !== null && segs[k].c === 'Q'
  return handle(a.inSeg, 'c2') || handle(a.outSeg, 'c1') || q(a.inSeg) || q(a.outSeg) ? 'smooth' : 'corner'
}

/** A segment as cubic curves from `from` (lines and quadratics exactly, arcs in quarter turns). */
function toCubics(from: Pt, g: Seg): Seg[] {
  if (g.c === 'C') return [g]
  if (g.c === 'L') return [{ c: 'C', c1: { ...from }, c2: { ...g.p }, p: g.p }]
  if (g.c === 'Q') return [{ c: 'C', c1: lerp(from, g.c1, 2 / 3), c2: lerp(g.p, g.c1, 2 / 3), p: g.p }]
  if (g.c === 'A') {
    const a = arcOf(from, g)
    if (!a) return [{ c: 'C', c1: { ...from }, c2: { ...g.p }, p: g.p }]
    const n = Math.max(1, Math.ceil(Math.abs(a.dt) / (Math.PI / 2) - 1e-9))
    const step = a.dt / n
    const k = (4 / 3) * Math.tan(step / 4)
    const out: Seg[] = []
    for (let j = 0; j < n; j++) {
      const t1 = a.t1 + j * step
      const t2 = t1 + step
      const p1 = a.at(t1)
      const p2 = j === n - 1 ? g.p : a.at(t2)
      const d1 = a.d(t1)
      const d2 = a.d(t2)
      out.push({ c: 'C', c1: { x: p1.x + k * d1.x, y: p1.y + k * d1.y }, c2: { x: p2.x - k * d2.x, y: p2.y - k * d2.y }, p: p2 })
    }
    return out
  }
  return [g]
}

/** A C segment whose handles sit on its ends is a line again. */
function simplify(from: Pt | null, g: Seg): Seg {
  return g.c === 'C' && from && near(g.c1, from) && near(g.c2, g.p) ? { c: 'L', p: g.p } : g
}

/**
 * Switches an anchor between corner (no handles) and smooth (handles on one line, a third of the
 * way to the neighbouring points). Returns the new shape and the anchor's key (an arc next to it
 * becomes several curves, which moves the key). Null when the point can't change.
 */
export function togglePointType(s: VShape, key: string): { shape: VShape; key: string } | null {
  const type = pointType(s, key)
  if (s.kind !== 'path' || !type) return null
  let i = Number(key.split('.')[0])
  let segs = s.segs.map((g) => ({ ...g })) as Seg[]
  const p = (segs[i] as { p: Pt }).p
  // A closed subpath that ends with an implied line back to its start gets that line written out,
  // so the start has a segment ending on it.
  if (segs[i].c === 'M') {
    const k = closingOf(segs, i)
    if (k !== null && !near((segs[k] as { p: Pt }).p, p)) segs.splice(k + 1, 0, { c: 'L', p: { ...p } })
  } else if (segs[i + 1]?.c === 'Z') {
    const m = [...segs.slice(0, i)].reverse().find((x) => x.c === 'M') as { p: Pt } | undefined
    if (m && !near(m.p, p)) segs.splice(i + 1, 0, { c: 'L', p: { ...m.p } })
  }
  const a0 = around(segs, i)
  // Turn the neighbouring segments into cubics: the later one first, so i stays put while we can.
  const later = Math.max(a0.inSeg ?? -1, a0.outSeg ?? -1)
  const earlier = Math.min(a0.inSeg ?? Infinity, a0.outSeg ?? Infinity)
  for (const k of later === earlier ? [later] : [later, earlier]) {
    if (k < 0 || !isFinite(k)) continue
    const from = startOf(segs, k)
    if (!from) continue
    const cs = toCubics(from, segs[k])
    segs.splice(k, 1, ...cs)
    if (k <= i) i += cs.length - 1
  }
  const a = around(segs, i)
  const inC = a.inSeg !== null ? (segs[a.inSeg] as unknown as { c1: Pt; c2: Pt; p: Pt }) : null
  const outC = a.outSeg !== null ? (segs[a.outSeg] as unknown as { c1: Pt; c2: Pt; p: Pt }) : null
  if (type === 'smooth') {
    if (inC) inC.c2 = { ...a.p }
    if (outC) outC.c1 = { ...a.p }
  } else {
    const prev = a.inSeg !== null ? startOf(segs, a.inSeg) : null
    const next = outC ? outC.p : null
    const dir = prev && next ? { x: next.x - prev.x, y: next.y - prev.y } : next ? { x: next.x - a.p.x, y: next.y - a.p.y } : prev ? { x: a.p.x - prev.x, y: a.p.y - prev.y } : null
    const len = dir ? Math.hypot(dir.x, dir.y) : 0
    if (!dir || len < ZERO) return null
    const u = { x: dir.x / len, y: dir.y / len }
    if (inC && prev) {
      const l = Math.hypot(a.p.x - prev.x, a.p.y - prev.y) / 3
      inC.c2 = { x: a.p.x - u.x * l, y: a.p.y - u.y * l }
    }
    if (outC && next) {
      const l = Math.hypot(next.x - a.p.x, next.y - a.p.y) / 3
      outC.c1 = { x: a.p.x + u.x * l, y: a.p.y + u.y * l }
    }
  }
  // Curves that ended up with both handles on their ends are written as lines.
  segs = segs.map((g, k) => simplify(startOf(segs, k), g))
  return { shape: { kind: 'path', segs }, key: `${i}.p` }
}

// ---------- adding points on a segment ----------

const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

/** An arc's centre form (SVG spec F.6.5), with radii scaled up when they are too small. */
function arcOf(from: Pt, g: Extract<Seg, { c: 'A' }>) {
  let rx = Math.abs(g.rx)
  let ry = Math.abs(g.ry)
  if (rx < ZERO || ry < ZERO || near(from, g.p)) return null
  const phi = (g.rot * Math.PI) / 180
  const cos = Math.cos(phi)
  const sin = Math.sin(phi)
  const hx = (from.x - g.p.x) / 2
  const hy = (from.y - g.p.y) / 2
  const x1 = cos * hx + sin * hy
  const y1 = -sin * hx + cos * hy
  const l = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
  if (l > 1) {
    rx *= Math.sqrt(l)
    ry *= Math.sqrt(l)
  }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1
  const co = (g.large === g.sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den))
  const cx1 = (co * rx * y1) / ry
  const cy1 = (-co * ry * x1) / rx
  const cx = cos * cx1 - sin * cy1 + (from.x + g.p.x) / 2
  const cy = sin * cx1 + cos * cy1 + (from.y + g.p.y) / 2
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
  const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry)
  let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry)
  if (!g.sweep && dt > 0) dt -= 2 * Math.PI
  if (g.sweep && dt < 0) dt += 2 * Math.PI
  return {
    rx,
    ry,
    t1,
    dt,
    at: (t: number): Pt => ({ x: cx + rx * cos * Math.cos(t) - ry * sin * Math.sin(t), y: cy + rx * sin * Math.cos(t) + ry * cos * Math.sin(t) }),
    /** The derivative at t */
    d: (t: number): Pt => ({ x: -rx * cos * Math.sin(t) - ry * sin * Math.cos(t), y: -rx * sin * Math.sin(t) + ry * cos * Math.cos(t) })
  }
}

/** A drawn piece of the outline a point can be added on: a segment, or a polygon's edge. */
interface Piece {
  key: string
  at: (t: number) => Pt
}

function piecesOf(s: VShape): Piece[] {
  if (s.kind === 'line') return []
  if (s.kind === 'points') {
    const n = s.pts.length
    const edges = s.closed ? n : n - 1
    return Array.from({ length: Math.max(0, edges) }, (_, i) => ({ key: `e${i}`, at: (t: number) => lerp(s.pts[i], s.pts[(i + 1) % n], t) }))
  }
  const out: Piece[] = []
  s.segs.forEach((g, i) => {
    const from = startOf(s.segs, i)
    if (!from || g.c === 'M') return
    if (g.c === 'Z') {
      const m = [...s.segs.slice(0, i)].reverse().find((x) => x.c === 'M') as { p: Pt } | undefined
      if (m && !near(from, m.p)) out.push({ key: `${i}`, at: (t) => lerp(from, m.p, t) })
      return
    }
    if (g.c === 'L') out.push({ key: `${i}`, at: (t) => lerp(from, g.p, t) })
    else if (g.c === 'C') out.push({ key: `${i}`, at: (t) => cubicAt(from, g.c1, g.c2, g.p, t) })
    else if (g.c === 'Q') out.push({ key: `${i}`, at: (t) => lerp(lerp(from, g.c1, t), lerp(g.c1, g.p, t), t) })
    else if (g.c === 'A') {
      const a = arcOf(from, g)
      out.push({ key: `${i}`, at: a ? (t) => a.at(a.t1 + a.dt * t) : (t) => lerp(from, g.p, t) })
    }
  })
  return out
}

function cubicAt(p0: Pt, c1: Pt, c2: Pt, p: Pt, t: number): Pt {
  const a = lerp(p0, c1, t), b = lerp(c1, c2, t), c = lerp(c2, p, t)
  const d = lerp(a, b, t), e = lerp(b, c, t)
  return lerp(d, e, t)
}

/**
 * The spot on the outline nearest to `target` (page units), with the outline mapped to the page
 * by `m`: which piece, where along it (t) and how far away. Null when the shape has no outline.
 */
export function nearestOnShape(s: VShape, m: number[], target: Pt): { key: string; t: number; dist: number; page: Pt } | null {
  let best: { key: string; t: number; dist: number; page: Pt } | null = null
  const STEPS = 48
  for (const piece of piecesOf(s)) {
    const dist = (t: number) => {
      const q = apply(m, piece.at(t))
      return Math.hypot(q.x - target.x, q.y - target.y)
    }
    let bt = 0
    let bd = Infinity
    for (let j = 0; j <= STEPS; j++) {
      const d = dist(j / STEPS)
      if (d < bd) (bd = d), (bt = j / STEPS)
    }
    // Narrow down around the best sample.
    let lo = Math.max(0, bt - 1 / STEPS)
    let hi = Math.min(1, bt + 1 / STEPS)
    for (let j = 0; j < 30; j++) {
      const a = lo + (hi - lo) / 3
      const b = hi - (hi - lo) / 3
      if (dist(a) < dist(b)) hi = b
      else lo = a
    }
    const t = (lo + hi) / 2
    const d = dist(t)
    if (!best || d < best.dist) best = { key: piece.key, t, dist: d, page: apply(m, piece.at(t)) }
  }
  return best
}

/**
 * Adds an anchor on a piece of the outline at t (from `nearestOnShape`), keeping the outline's
 * shape: curves are split where the point goes. Returns the new shape and the new anchor's key.
 */
export function insertPoint(s: VShape, piece: string, t: number): { shape: VShape; key: string } | null {
  t = Math.min(1 - 1e-4, Math.max(1e-4, t))
  if (s.kind === 'line') return null
  if (s.kind === 'points') {
    const i = Number(piece.slice(1))
    const n = s.pts.length
    if (!(i >= 0 && i < n)) return null
    const p = lerp(s.pts[i], s.pts[(i + 1) % n], t)
    const pts = [...s.pts]
    pts.splice(i + 1, 0, p)
    return { shape: { ...s, pts }, key: `p${i + 1}` }
  }
  const i = Number(piece)
  const segs = [...s.segs]
  const g = segs[i]
  const from = g ? startOf(segs, i) : null
  if (!g || !from) return null
  let parts: Seg[]
  if (g.c === 'Z') {
    const m = [...segs.slice(0, i)].reverse().find((x) => x.c === 'M') as { p: Pt } | undefined
    if (!m) return null
    // The implied closing line gets a point on it: write the point before the Z.
    segs.splice(i, 0, { c: 'L', p: lerp(from, m.p, t) })
    return { shape: { kind: 'path', segs }, key: `${i}.p` }
  }
  if (g.c === 'L') parts = [{ c: 'L', p: lerp(from, g.p, t) }, g]
  else if (g.c === 'C') {
    // de Casteljau
    const a = lerp(from, g.c1, t), b = lerp(g.c1, g.c2, t), c = lerp(g.c2, g.p, t)
    const d = lerp(a, b, t), e = lerp(b, c, t)
    const mid = lerp(d, e, t)
    parts = [{ c: 'C', c1: a, c2: d, p: mid }, { c: 'C', c1: e, c2: c, p: g.p }]
  } else if (g.c === 'Q') {
    const a = lerp(from, g.c1, t), b = lerp(g.c1, g.p, t)
    parts = [{ c: 'Q', c1: a, p: lerp(a, b, t) }, { c: 'Q', c1: b, p: g.p }]
  } else if (g.c === 'A') {
    const a = arcOf(from, g)
    if (!a) parts = [{ c: 'L', p: lerp(from, g.p, t) }, { c: 'L', p: g.p }]
    else {
      const d1 = a.dt * t
      const d2 = a.dt - d1
      const arc = (dt: number, p: Pt): Seg => ({ c: 'A', rx: a.rx, ry: a.ry, rot: g.rot, large: Math.abs(dt) > Math.PI ? 1 : 0, sweep: g.sweep, p })
      parts = [arc(d1, a.at(a.t1 + d1)), arc(d2, g.p)]
    }
  } else return null
  segs.splice(i, 1, ...parts)
  return { shape: { kind: 'path', segs }, key: `${i}.p` }
}

// ---------- joining the ends of an open path ----------

/** The subpath around segment i: its M and its last drawing segment, and whether Z closes it. */
function subpathOf(segs: Seg[], i: number): { m: number; last: number; closed: boolean } | null {
  let m = i
  while (m > 0 && segs[m].c !== 'M') m--
  if (segs[m]?.c !== 'M') return null
  let k = m + 1
  while (k < segs.length && segs[k].c !== 'M' && segs[k].c !== 'Z') k++
  return { m, last: k - 1, closed: segs[k]?.c === 'Z' }
}

/** When `key` is an end of an open path, its other end. */
export function otherEnd(s: VShape, key: string): { key: string; p: Pt } | null {
  if (s.kind !== 'path') return null
  const [iStr, part] = key.split('.')
  if (part !== 'p') return null
  const i = Number(iStr)
  const sp = subpathOf(s.segs, i)
  if (!sp || sp.closed || sp.last <= sp.m) return null
  const at = (k: number) => (s.segs[k] as { p: Pt }).p
  if (i === sp.m) return { key: `${sp.last}.p`, p: at(sp.last) }
  if (i === sp.last) return { key: `${sp.m}.p`, p: at(sp.m) }
  return null
}

/** The first open subpath's start, or null when every subpath is closed. */
export function openPathKey(s: VShape): string | null {
  if (s.kind !== 'path') return null
  for (let i = 0; i < s.segs.length; i++) if (s.segs[i].c === 'M' && otherEnd(s, `${i}.p`)) return `${i}.p`
  return null
}

/**
 * Closes the open subpath that `key` belongs to. When its two ends sit on one spot they become
 * one point; otherwise a straight line closes it. Returns the shape and its start's key.
 */
export function closeSubpath(s: VShape, key: string): { shape: VShape; key: string } | null {
  if (s.kind !== 'path') return null
  const sp = subpathOf(s.segs, Number(key.split('.')[0]))
  if (!sp || sp.closed || sp.last <= sp.m) return null
  const segs = [...s.segs]
  segs.splice(sp.last + 1, 0, { c: 'Z' })
  return { shape: { kind: 'path', segs }, key: `${sp.m}.p` }
}

/**
 * Turns an open subpath around, so its start becomes its last point (the pen continues from the
 * last point). Returns the shape and the key of the point that was `key`.
 */
export function reverseSubpath(s: VShape, key: string): { shape: VShape; key: string } | null {
  if (s.kind !== 'path') return null
  const sp = subpathOf(s.segs, Number(key.split('.')[0]))
  if (!sp || sp.closed || sp.last <= sp.m) return null
  const at = (k: number) => (s.segs[k] as { p: Pt }).p
  const out: Seg[] = [{ c: 'M', p: at(sp.last) }]
  for (let k = sp.last; k > sp.m; k--) {
    const g = s.segs[k]
    const to = at(k - 1)
    if (g.c === 'C') out.push({ c: 'C', c1: g.c2, c2: g.c1, p: to })
    else if (g.c === 'Q') out.push({ c: 'Q', c1: g.c1, p: to })
    else if (g.c === 'A') out.push({ ...g, sweep: g.sweep ? 0 : 1, p: to })
    else out.push({ c: 'L', p: to })
  }
  const segs = [...s.segs]
  segs.splice(sp.m, sp.last - sp.m + 1, ...out)
  // The point at segment i is now at m + (last - i).
  const i = Number(key.split('.')[0])
  return { shape: { kind: 'path', segs }, key: `${sp.m + (sp.last - i)}.p` }
}

/**
 * Pen points (in the shape's units) added after the last point of the subpath ending at segment
 * `end`; `closed` closes it (the last pen point is then its start).
 */
export function appendPen(s: VShape, end: number, pts: PenPoint[], closed: boolean): VShape {
  if (s.kind !== 'path') return s
  const added = penSegs(pts, false).slice(1)
  // A straight way back to the start is the Z itself.
  if (closed && added[added.length - 1]?.c === 'L') added.pop()
  const segs = [...s.segs]
  segs.splice(end + 1, 0, ...added, ...(closed ? [{ c: 'Z' } as Seg] : []))
  return { kind: 'path', segs }
}

// ---------- the pen tool ----------

/** A point placed with the pen: the anchor and its handles (absent: a corner). */
export interface PenPoint {
  p: Pt
  hin?: Pt
  hout?: Pt
}

/** The segments through pen points (curves where a handle was pulled out, lines elsewhere). */
export function penSegs(pts: PenPoint[], closed: boolean): Seg[] {
  if (!pts.length) return []
  const seg = (a: PenPoint, b: PenPoint): Seg => (a.hout || b.hin ? { c: 'C', c1: a.hout ?? a.p, c2: b.hin ?? b.p, p: b.p } : { c: 'L', p: b.p })
  const segs: Seg[] = [{ c: 'M', p: pts[0].p }]
  for (let i = 1; i < pts.length; i++) segs.push(seg(pts[i - 1], pts[i]))
  if (closed && pts.length > 1) {
    const last = pts[pts.length - 1]
    // A curved way back gets written out; a straight one is the Z itself.
    if (last.hout || pts[0].hin) segs.push(seg(last, pts[0]))
    segs.push({ c: 'Z' })
  }
  return segs
}

/** The box of a path's outline (curves sampled, not their handles). */
export function pathBounds(segs: Seg[]): { x: number; y: number; width: number; height: number } {
  const xs: number[] = []
  const ys: number[] = []
  for (const g of segs) if (g.c !== 'Z') xs.push(g.p.x), ys.push(g.p.y)
  for (const piece of piecesOf({ kind: 'path', segs }))
    for (let j = 1; j < 32; j++) {
      const q = piece.at(j / 32)
      xs.push(q.x)
      ys.push(q.y)
    }
  if (!xs.length) return { x: 0, y: 0, width: 0, height: 0 }
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/** Every point moved by (dx, dy). */
export function translateShape(s: VShape, dx: number, dy: number): VShape {
  if (s.kind === 'points') return { ...s, pts: s.pts.map((p) => add(p, dx, dy)) }
  if (s.kind === 'line') return { ...s, a: add(s.a, dx, dy), b: add(s.b, dx, dy) }
  return {
    kind: 'path',
    segs: s.segs.map((g) => {
      if (g.c === 'Z') return g
      if (g.c === 'C') return { ...g, c1: add(g.c1, dx, dy), c2: add(g.c2, dx, dy), p: add(g.p, dx, dy) }
      if (g.c === 'Q') return { ...g, c1: add(g.c1, dx, dy), p: add(g.p, dx, dy) }
      return { ...g, p: add(g.p, dx, dy) }
    })
  }
}

/** Removes an anchor (a line keeps its two ends, a polygon three corners); null when it can't. */
export function deletePoint(s: VShape, key: string): VShape | null {
  if (s.kind === 'line') return null
  if (s.kind === 'points') {
    if (s.pts.length <= (s.closed ? 3 : 2)) return null
    const i = Number(key.slice(1))
    return { ...s, pts: s.pts.filter((_, k) => k !== i) }
  }
  const [iStr, part] = key.split('.')
  if (part !== 'p') return null
  const i = Number(iStr)
  const segs = [...s.segs]
  const g = segs[i]
  if (g.c === 'Z') return null
  const anchors = segs.filter((x) => x.c !== 'Z').length
  if (anchors <= 2) return null
  const next = segs[i + 1]
  if (g.c === 'M') {
    // The next point starts the subpath instead.
    if (!next || next.c === 'M' || next.c === 'Z') segs.splice(i, 1)
    else segs.splice(i, 2, { c: 'M', p: (next as { p: Pt }).p })
  } else segs.splice(i, 1)
  return { kind: 'path', segs }
}

// ---------- matrices ([a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f) ----------

export const apply = (m: number[], p: Pt): Pt => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] })

/** A movement on the page as a movement in the matrix's own units. */
export function unapplyDelta(m: number[], dx: number, dy: number): Pt {
  const det = m[0] * m[3] - m[1] * m[2] || 1
  return { x: (m[3] * dx - m[2] * dy) / det, y: (-m[1] * dx + m[0] * dy) / det }
}

/** A movement by (dx, dy) in the parent's units, in front of an element's own transform (merged
 * into a leading translate when there is one). */
export function translateTransform(transform: string, dx: number, dy: number): string {
  const m = /^\s*translate\(\s*([-\d.eE+]+)(?:[\s,]+([-\d.eE+]+))?\s*\)\s*/.exec(transform)
  const rest = m ? transform.slice(m[0].length) : transform.trim()
  const x = dx + (m ? Number(m[1]) : 0)
  const y = dy + (m && m[2] ? Number(m[2]) : 0)
  return `translate(${f(x)} ${f(y)})${rest ? ' ' + rest : ''}`
}

/** The inverse of a matrix. */
export function invert(m: number[]): number[] {
  const det = m[0] * m[3] - m[1] * m[2] || 1
  const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])]
}

/** m1 after m2 (apply m2 first). */
export function multiply(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ]
}

/** Every point (anchors and handles) through `fn`; arc radii scale by (kx, ky). */
export function mapShape(s: VShape, fn: (p: Pt) => Pt, kx = 1, ky = 1): VShape {
  if (s.kind === 'points') return { ...s, pts: s.pts.map(fn) }
  if (s.kind === 'line') return { ...s, a: fn(s.a), b: fn(s.b) }
  return {
    kind: 'path',
    segs: s.segs.map((g) => {
      if (g.c === 'Z') return g
      if (g.c === 'C') return { ...g, c1: fn(g.c1), c2: fn(g.c2), p: fn(g.p) }
      if (g.c === 'Q') return { ...g, c1: fn(g.c1), p: fn(g.p) }
      if (g.c === 'A') return { ...g, rx: Math.abs(g.rx * kx), ry: Math.abs(g.ry * ky), p: fn(g.p) }
      return { ...g, p: fn(g.p) }
    })
  }
}

/** An element's transform with a matrix in front of it. */
export const prependMatrix = (transform: string, m: number[]) => `matrix(${m.map(f).join(' ')})${transform.trim() ? ' ' + transform.trim() : ''}`

// ---------- pencil, simplify, round corners, convert to path ----------

/** Any shape as path segments (a polygon's corners as lines, closed with Z). */
export function toPathSegs(s: VShape): Seg[] {
  if (s.kind === 'path') return s.segs
  if (s.kind === 'line') return [{ c: 'M', p: s.a }, { c: 'L', p: s.b }]
  if (!s.pts.length) return []
  const segs: Seg[] = [{ c: 'M', p: s.pts[0] }, ...s.pts.slice(1).map((p): Seg => ({ c: 'L', p }))]
  if (s.closed) segs.push({ c: 'Z' })
  return segs
}

/** Path segments as lines and cubics only (quadratics and arcs turned into cubics). */
export function cubicSegs(segs: Seg[]): Seg[] {
  const out: Seg[] = []
  segs.forEach((g, i) => {
    if (g.c === 'Q' || g.c === 'A') {
      const from = startOf(segs, i)
      if (from) return out.push(...toCubics(from, g))
    }
    out.push(g)
  })
  return out
}

/** Path segments through a matrix (curves stay exact: arcs become cubics first). */
export function transformSegs(segs: Seg[], m: number[]): Seg[] {
  return (mapShape({ kind: 'path', segs: cubicSegs(segs) }, (p) => apply(m, p)) as { segs: Seg[] }).segs
}

/** A freehand stroke as smooth curves within `error` of it; `closed` joins its ends. */
export function pencilSegs(pts: Pt[], error: number, closed: boolean): Seg[] {
  if (pts.length < 2) return []
  const run = closed ? [...pts, pts[0]] : pts
  // A closed stroke leaves and arrives in one direction, so the join is smooth.
  const tan = closed ? { x: run[1].x - run[run.length - 2].x, y: run[1].y - run[run.length - 2].y } : undefined
  const cubics = fitCurve(run, error, tan, tan && { x: -tan.x, y: -tan.y })
  const segs: Seg[] = [{ c: 'M', p: run[0] }, ...cubics.map((c): Seg => ({ c: 'C', ...c }))]
  if (closed) segs.push({ c: 'Z' })
  return segs
}

type Cub = { p0: Pt; c1: Pt; c2: Pt; p: Pt }

/** A subpath's drawing segments as cubics (a Z's straight way back written out). */
function subpathCubics(segs: Seg[], m: number): { cubics: Cub[]; closed: boolean; end: number } {
  const out: Cub[] = []
  const start = (segs[m] as { p: Pt }).p
  let k = m + 1
  let cur = start
  for (; k < segs.length && segs[k].c !== 'M' && segs[k].c !== 'Z'; k++) {
    const g = segs[k]
    for (const c of toCubics(cur, g)) {
      const cc = c as { c1: Pt; c2: Pt; p: Pt }
      out.push({ p0: cur, c1: cc.c1, c2: cc.c2, p: cc.p })
      cur = cc.p
    }
  }
  const closed = segs[k]?.c === 'Z'
  if (closed && !near(cur, start)) out.push({ p0: cur, c1: cur, c2: start, p: start })
  return { cubics: out, closed, end: closed ? k + 1 : k }
}

const unitV = (x: number, y: number): Pt => {
  const l = Math.hypot(x, y)
  return l > 1e-12 ? { x: x / l, y: y / l } : { x: 0, y: 0 }
}
/** The direction a cubic leaves its start, and the direction back from its end. */
const tanOut = (c: Cub) => (!near(c.c1, c.p0) ? unitV(c.c1.x - c.p0.x, c.c1.y - c.p0.y) : !near(c.c2, c.p0) ? unitV(c.c2.x - c.p0.x, c.c2.y - c.p0.y) : unitV(c.p.x - c.p0.x, c.p.y - c.p0.y))
const tanIn = (c: Cub) => (!near(c.c2, c.p) ? unitV(c.c2.x - c.p.x, c.c2.y - c.p.y) : !near(c.c1, c.p) ? unitV(c.c1.x - c.p.x, c.c1.y - c.p.y) : unitV(c.p0.x - c.p.x, c.p0.y - c.p.y))

/**
 * Redraws a path with fewer points, staying within `error` of its outline. Corners (where the
 * outline turns by more than about 20°) are kept; the points between them are fitted again, and a
 * run that is nearly straight becomes one line.
 */
export function simplifyPath(segs0: Seg[], error: number): Seg[] {
  const out: Seg[] = []
  const segs = segs0
  for (let m = 0; m < segs.length; m++) {
    if (segs[m].c !== 'M') continue
    const { cubics, closed, end } = subpathCubics(segs, m)
    if (!cubics.length) {
      out.push(segs[m])
      continue
    }
    // Breaks: corners, plus the start of an open subpath (and of a closed one without corners).
    const n = cubics.length
    const corner = (j: number) => {
      // Between cubics j - 1 and j.
      const a = cubics[(j - 1 + n) % n]
      const b = cubics[j]
      const u = tanIn(a)
      const v = tanOut(b)
      // Short pieces (a dense, shaky polyline) don't make corners: their turns are noise.
      const short = (c: Cub) => Math.hypot(c.p.x - c.p0.x, c.p.y - c.p0.y) < 3 * error
      if (short(a) && short(b)) return false
      return u.x * v.x + u.y * v.y > -Math.cos((20 * Math.PI) / 180)
    }
    const breaks: number[] = []
    for (let j = closed ? 0 : 1; j < n; j++) if (corner(j)) breaks.push(j)
    if (!closed || !breaks.length) breaks.unshift(0)
    const first = breaks[0]
    out.push({ c: 'M', p: cubics[first].p0 })
    const runs = breaks.map((b, i) => [b, i + 1 < breaks.length ? breaks[i + 1] : closed ? first + n : n] as const)
    for (const [from, to] of runs) {
      const run: Cub[] = []
      for (let j = from; j < to; j++) run.push(cubics[j % n])
      const pts: Pt[] = [run[0].p0]
      for (const c of run) {
        const l = Math.hypot(c.c1.x - c.p0.x, c.c1.y - c.p0.y) + Math.hypot(c.c2.x - c.c1.x, c.c2.y - c.c1.y) + Math.hypot(c.p.x - c.c2.x, c.p.y - c.c2.y)
        const steps = Math.min(64, Math.max(4, Math.ceil(l / Math.max(error, 1e-3))))
        for (let s = 1; s <= steps; s++) pts.push(cubicAt(c.p0, c.c1, c.c2, c.p, s / steps))
      }
      const a = pts[0]
      const b = pts[pts.length - 1]
      // A nearly straight run is a line.
      const chord = Math.hypot(b.x - a.x, b.y - a.y)
      const straight = chord > 1e-9 && pts.every((q) => Math.abs((b.x - a.x) * (a.y - q.y) - (a.x - q.x) * (b.y - a.y)) / chord <= error)
      if (straight) out.push({ c: 'L', p: b })
      else for (const c of fitCurve(pts, error, tanOut(run[0]), tanIn(run[run.length - 1]))) out.push({ c: 'C', ...c })
    }
    if (closed) {
      // The last segment ends on the start: a straight one is the Z itself.
      const last = out[out.length - 1]
      if (last.c === 'L') out.pop()
      out.push({ c: 'Z' })
    }
    m = end - 1
  }
  return out
}

/** A segment that is drawn straight (a line, or a curve whose handles sit on its ends). */
const straightSeg = (from: Pt, g: Seg) => g.c === 'L' || (g.c === 'C' && near(g.c1, from) && near(g.c2, g.p))

/**
 * Rounds corners between two straight segments with radius `r`: the point `key` only, or every
 * such corner. A corner becomes a quarter-circle-like curve (two points); the radius is cut down so
 * a curve takes at most half of each side. Null when no corner could be rounded.
 */
export function roundCorners(s: VShape, r: number, key?: string): VShape | null {
  if (r <= 0) return null
  const segs = toPathSegs(s).map((g) => ({ ...g })) as Seg[]
  // Write out each closed subpath's straight way back, so its start is a corner like the others.
  for (let i = segs.length - 1; i >= 0; i--) {
    if (segs[i].c !== 'Z') continue
    const m = [...segs.slice(0, i)].reverse().find((x) => x.c === 'M') as { p: Pt } | undefined
    const last = segs[i - 1] as { p?: Pt } | undefined
    if (m && last?.p && !near(last.p, m.p)) segs.splice(i, 0, { c: 'L', p: { ...m.p } })
  }
  const want = key && s.kind === 'path' ? Number(key.split('.')[0]) : null
  // A polygon's point p3 is the anchor of segment 3 once it is a path.
  const wantPts = key && s.kind === 'points' ? Number(key.slice(1)) : null
  type Job = { i: number; inSeg: number; isM: boolean; p1: Pt; p2: Pt; c1: Pt; c2: Pt }
  const jobs: Job[] = []
  segs.forEach((g, i) => {
    if (g.c === 'Z') return
    if (want !== null && want !== i) return
    if (wantPts !== null && wantPts !== i) return
    const a = around(segs, i)
    if (a.inSeg === null || a.outSeg === null) return
    const prev = startOf(segs, a.inSeg)
    const out = segs[a.outSeg] as Seg & { p: Pt }
    if (!prev || !straightSeg(prev, segs[a.inSeg]) || !straightSeg(a.p, out)) return
    const P = a.p
    const lin = Math.hypot(prev.x - P.x, prev.y - P.y)
    const lout = Math.hypot(out.p.x - P.x, out.p.y - P.y)
    if (lin < ZERO || lout < ZERO) return
    const u = { x: (prev.x - P.x) / lin, y: (prev.y - P.y) / lin }
    const v = { x: (out.p.x - P.x) / lout, y: (out.p.y - P.y) / lout }
    const theta = Math.acos(Math.max(-1, Math.min(1, u.x * v.x + u.y * v.y)))
    if (theta < 1e-3 || theta > Math.PI - 1e-3) return
    const t = Math.min(r / Math.tan(theta / 2), Math.min(lin, lout) / 2)
    const R = t * Math.tan(theta / 2)
    const k = (4 / 3) * Math.tan((Math.PI - theta) / 4) * R
    const p1 = { x: P.x + u.x * t, y: P.y + u.y * t }
    const p2 = { x: P.x + v.x * t, y: P.y + v.y * t }
    jobs.push({ i, inSeg: a.inSeg, isM: g.c === 'M', p1, p2, c1: { x: p1.x - u.x * k, y: p1.y - u.y * k }, c2: { x: p2.x - v.x * k, y: p2.y - v.y * k } })
  })
  if (!jobs.length) return null
  // Latest insertion first, so the indices of the ones still to do stay put.
  jobs.sort((a, b) => b.inSeg - a.inSeg)
  for (const j of jobs) {
    const g = segs[j.inSeg] as Seg & { p: Pt; c2?: Pt }
    const corner = g.p
    g.p = j.p1
    if (g.c === 'C') g.c2 = j.p1
    segs.splice(j.inSeg + 1, 0, { c: 'C', c1: j.c1, c2: j.c2, p: j.p2 })
    if (j.isM) (segs[j.i] as { p: Pt }).p = j.p2
    // A straight curve leaving the corner had its first handle on it: move it with its start.
    const o = segs[j.isM ? j.i + 1 : j.inSeg + 2]
    if (o?.c === 'C' && near(o.c1, corner)) o.c1 = j.p2
  }
  // Corners rounded as far as they go meet: drop the empty lines between them.
  for (let k = segs.length - 1; k > 0; k--) {
    const g = segs[k]
    const from = startOf(segs, k)
    if (g.c === 'L' && from && near(from, g.p)) segs.splice(k, 1)
  }
  // A straight way back to the start is the Z itself again.
  for (let k = segs.length - 1; k > 0; k--) {
    if (segs[k].c !== 'Z' || segs[k - 1].c !== 'L') continue
    const m = [...segs.slice(0, k)].reverse().find((x) => x.c === 'M') as { p: Pt } | undefined
    if (m && near(m.p, (segs[k - 1] as { p: Pt }).p)) segs.splice(k - 1, 1)
  }
  return { kind: 'path', segs }
}
