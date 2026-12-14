/**
 * Booleans and outline stroke (#28) with Skia's PathKit (pathkit-wasm: the path operations of
 * Chrome's graphics engine, compiled to WebAssembly). It loads the first time it is needed; the
 * wasm comes inlined in the bundle (see electron.vite.config.ts).
 */
import PathKitInit, { type PathKit, type PkPath } from 'pathkit-wasm/bin/pathkit.js'
import wasm from 'virtual:pathkit-wasm'
import { simplifyPath, type Pt, type Seg } from './vector'

let kit: Promise<PathKit> | null = null
function pathKit(): Promise<PathKit> {
  if (!kit) {
    const bin = Uint8Array.from(atob(wasm), (c) => c.charCodeAt(0))
    kit = PathKitInit({ wasmBinary: bin })
  }
  return kit
}

export type BooleanOp = 'union' | 'subtract' | 'intersect' | 'exclude'

/** A path from our segments (full precision, so nothing moves). */
function toPk(pk: PathKit, segs: Seg[], evenodd = false): PkPath | null {
  const d = segs
    .map((g) => {
      switch (g.c) {
        case 'M':
        case 'L':
          return `${g.c}${g.p.x} ${g.p.y}`
        case 'C':
          return `C${g.c1.x} ${g.c1.y} ${g.c2.x} ${g.c2.y} ${g.p.x} ${g.p.y}`
        case 'Q':
          return `Q${g.c1.x} ${g.c1.y} ${g.p.x} ${g.p.y}`
        case 'A':
          return `A${g.rx} ${g.ry} ${g.rot} ${g.large ? 1 : 0} ${g.sweep ? 1 : 0} ${g.p.x} ${g.p.y}`
        case 'Z':
          return 'Z'
      }
    })
    .join('')
  const p = pk.FromSVGString(d || 'M0 0')
  if (p && evenodd) p.setFillType(pk.FillType.EVENODD)
  return p
}

/** Our segments from a path's commands (conics become cubics). */
function fromPk(p: PkPath): Seg[] {
  const out: Seg[] = []
  let cur: Pt = { x: 0, y: 0 }
  for (const c of p.toCmds()) {
    const P = (i: number): Pt => ({ x: c[i], y: c[i + 1] })
    switch (c[0]) {
      case 0:
        cur = P(1)
        out.push({ c: 'M', p: cur })
        break
      case 1:
        cur = P(1)
        out.push({ c: 'L', p: cur })
        break
      case 2:
        out.push({ c: 'Q', c1: P(1), p: P(3) })
        cur = P(3)
        break
      case 3: {
        // A conic (weight w) as a cubic: its control point pulled in by 4w / (3 (1 + w)).
        const k = (4 * c[5]) / (3 * (1 + c[5]))
        const m = P(1)
        const p2 = P(3)
        out.push({ c: 'C', c1: { x: cur.x + (m.x - cur.x) * k, y: cur.y + (m.y - cur.y) * k }, c2: { x: p2.x + (m.x - p2.x) * k, y: p2.y + (m.y - p2.y) * k }, p: p2 })
        cur = p2
        break
      }
      case 4:
        out.push({ c: 'C', c1: P(1), c2: P(3), p: P(5) })
        cur = P(5)
        break
      case 5:
        out.push({ c: 'Z' })
        break
    }
  }
  return out
}

/** An outline and how it fills: PathKit's results fill even-odd (their contours never overlap). */
export interface Outline {
  segs: Seg[]
  evenodd: boolean
}

/**
 * Union, subtract (the bottom-most shape minus all the others), intersect or exclude of filled
 * outlines, bottom-most first. Null when the result is empty.
 */
export async function booleanSegs(paths: Outline[], op: BooleanOp): Promise<Outline | null> {
  const pk = await pathKit()
  const kind = { union: pk.PathOp.UNION, subtract: pk.PathOp.DIFFERENCE, intersect: pk.PathOp.INTERSECT, exclude: pk.PathOp.XOR }[op]
  const made = paths.map((p) => toPk(pk, p.segs, p.evenodd))
  try {
    if (made.some((p) => !p) || !made.length) return null
    let acc = made[0]!.copy()
    for (const p of made.slice(1)) {
      const next = acc.op(p!, kind)
      if (!next) return null
      acc = next
    }
    acc.simplify()
    const segs = fromPk(acc)
    const evenodd = acc.getFillTypeString() === 'evenodd'
    acc.delete()
    return segs.some((g) => g.c !== 'M' && g.c !== 'Z') ? { segs, evenodd } : null
  } finally {
    for (const p of made) p?.delete()
  }
}

export interface StrokeStyle {
  width: number
  cap: string
  join: string
  /** CSS dash lengths (the first dash and gap are used) */
  dash: number[]
}

/**
 * The filled outline of a stroke drawn along `segs`, in the same units. The result is redrawn
 * with fewer points (the stroker writes many short curves), within `tolerance`.
 */
export async function outlineSegs(segs: Seg[], st: StrokeStyle, tolerance: number): Promise<Outline | null> {
  const pk = await pathKit()
  const p = toPk(pk, segs)
  if (!p) return null
  try {
    if (st.dash.length >= 2 && st.dash[0] + st.dash[1] > 0) p.dash(st.dash[0], st.dash[1], 0)
    const join = st.join === 'round' ? pk.StrokeJoin.ROUND : st.join === 'bevel' ? pk.StrokeJoin.BEVEL : pk.StrokeJoin.MITER
    const cap = st.cap === 'round' ? pk.StrokeCap.ROUND : st.cap === 'square' ? pk.StrokeCap.SQUARE : pk.StrokeCap.BUTT
    if (!p.stroke({ width: st.width, join, cap, miter_limit: 4 })) return null
    // The stroker overlaps itself at inner joins: one clean outline instead.
    p.simplify()
    const out = fromPk(p)
    if (!out.some((g) => g.c !== 'M' && g.c !== 'Z')) return null
    return { segs: simplifyPath(out, tolerance), evenodd: p.getFillTypeString() === 'evenodd' }
  } finally {
    p.delete()
  }
}
