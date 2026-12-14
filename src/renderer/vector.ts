/**
 * Point editing of SVG shapes (#28): paths, polygons, polylines and lines. A shape is read into
 * absolute points, edited, and written back as the same element's attribute (d / points /
 * x1 y1 x2 y2), so the file stays plain SVG.
 */
import type { VectorGeom } from '../shared/types'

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
    if (g.c === 'C') {
      if (prev) out.push({ key: `${i}.c1`, ...g.c1, control: true, anchor: prev })
      out.push({ key: `${i}.c2`, ...g.c2, control: true, anchor: g.p })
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

const add = (p: Pt, dx: number, dy: number): Pt => ({ x: p.x + dx, y: p.y + dy })

/** Moves one point to (x, y); moving an anchor carries its handles with it. */
export function movePoint(s: VShape, key: string, x: number, y: number): VShape {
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
    ;(g as Record<string, unknown>)[part] = { x, y }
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
