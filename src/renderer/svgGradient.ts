/**
 * Gradient fills of SVG shapes (#28): a <linearGradient> / <radialGradient> in the SVG's <defs>,
 * read into the Inspector's gradient model and written back. Gradients Shifty writes have ids
 * starting with "sg-" and use the shape's box (objectBoundingBox), so a direction is an angle.
 */
import type { SvgGradient } from '../shared/types'
import { stopAt, type GradientFill } from './fills'

const r2 = (n: number) => Math.round(n * 100) / 100

/** rgb(…) with an opacity → rgba(…) (other colours are kept as they are). */
function withOpacity(color: string, opacity: number): string {
  if (opacity >= 1) return color
  const m = /^rgba?\(([^)]+)\)$/.exec(color.trim())
  if (!m) return color
  const [r, g, b, a = '1'] = m[1].split(/[\s,/]+/).filter(Boolean)
  return `rgba(${r}, ${g}, ${b}, ${r2(Number(a) * opacity)})`
}

/** The Inspector's model of a gradient a shape is filled with. */
export function gradientFill(g: SvgGradient): GradientFill {
  // The angle of x1 y1 → x2 y2, as CSS counts it (0° points up, 90° right).
  const angle = Math.round(((Math.atan2(g.x2 - g.x1, -(g.y2 - g.y1)) * 180) / Math.PI + 360) % 360)
  return {
    type: 'gradient',
    kind: g.kind,
    angle: g.kind === 'linear' ? angle : 180,
    shape: '',
    repeating: false,
    stops: g.stops.length ? g.stops.map((s) => ({ color: withOpacity(s.color, s.opacity), at: s.at })) : [{ color: '#000000', at: 0 }, { color: '#ffffff', at: 100 }]
  }
}

/** The markup of a gradient with this id (stop colours as styles, so tokens and rgba work). */
export function gradientMarkup(id: string, f: GradientFill): string {
  const stops = f.stops.map((s, i) => `<stop offset="${r2(stopAt(f.stops, i))}%" style="stop-color: ${s.color.replace(/"/g, "'")}" />`).join('')
  if (f.kind === 'radial') return `<radialGradient id="${id}" cx="50%" cy="50%" r="50%">${stops}</radialGradient>`
  const a = (f.angle * Math.PI) / 180
  const sx = Math.sin(a) / 2
  const cy = Math.cos(a) / 2
  const pc = (n: number) => `${r2((0.5 + n) * 100)}%`
  return `<linearGradient id="${id}" x1="${pc(-sx)}" y1="${pc(cy)}" x2="${pc(sx)}" y2="${pc(-cy)}">${stops}</linearGradient>`
}

/** A gradient from one colour to the same colour faded out (what Solid → Gradient starts with). */
export function gradientFrom(color: string): GradientFill {
  return { type: 'gradient', kind: 'linear', angle: 180, shape: '', repeating: false, stops: [{ color, at: 0 }, { color: withOpacity(/^#/.test(color) ? hexToRgb(color) : color, 0), at: 100 }] }
}

function hexToRgb(hex: string): string {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6)
  const n = parseInt(full, 16)
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`
}

export const newGradientId = () => `sg-${Math.random().toString(36).slice(2, 8)}`
