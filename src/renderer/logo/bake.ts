import type { LogoPointSet } from './engine'

type IconData = readonly (readonly [string, Record<string, unknown>])[]

/**
 * Bakes a Hugeicons stroke icon (24×24) into the same point format the playground produces:
 * xy in about [-0.85, 0.85] (y up), a thin extrusion in z, and an edge value that is high
 * on the stroke's core and low at its rim. Used for agents without pre-baked artwork.
 */
export function bakeIcon(icon: IconData, target = 700): LogoPointSet {
  const S = 160
  const draw = (lineWidth: number) => {
    const c = document.createElement('canvas')
    c.width = c.height = S
    const g = c.getContext('2d')!
    g.scale(S / 24, S / 24)
    g.lineWidth = lineWidth
    g.lineCap = 'round'
    g.lineJoin = 'round'
    g.strokeStyle = '#000'
    for (const [tag, a] of icon) {
      if (tag === 'path' && typeof a.d === 'string') g.stroke(new Path2D(a.d))
      else if (tag === 'circle') {
        g.beginPath()
        g.arc(Number(a.cx), Number(a.cy), Number(a.r), 0, Math.PI * 2)
        g.stroke()
      }
    }
    return g.getImageData(0, 0, S, S).data
  }
  const body = draw(2.6)
  const core = draw(1.1)
  const cells: number[] = []
  for (let i = 0; i < S * S; i++) if (body[i * 4 + 3] > 110) cells.push(i)
  // deterministic sub-sample to ~target points
  let seed = 11
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const keep = Math.min(1, target / Math.max(1, cells.length))
  const p: number[] = []
  const e: number[] = []
  for (const i of cells) {
    if (rnd() > keep) continue
    const x = i % S
    const y = Math.floor(i / S)
    p.push(((x + rnd()) / S - 0.5) * 1.75, -((y + rnd()) / S - 0.5) * 1.75, rnd() * 0.22)
    e.push(core[i * 4 + 3] > 110 ? 0.3 + rnd() * 0.3 : rnd() * 0.12)
  }
  return { n: e.length, p: Float32Array.from(p), e: Float32Array.from(e) }
}
