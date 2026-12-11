// Fill layers of an element's background (#36): gradients and images in `background-image`,
// each with its own size / position / repeat, over one `background-color`. Parsed from the
// authored inline CSS when there is some (so tokens in gradient stops survive), else computed.
import { splitTop } from './cssBox'

export type GradientKind = 'linear' | 'radial' | 'conic'
export interface Stop {
  color: string
  /** 0–100 (%), or null when the author left it out */
  at: number | null
}
export interface GradientFill {
  type: 'gradient'
  kind: GradientKind
  /** Degrees (linear / conic) */
  angle: number
  /** Radial shape and position as written ("circle at center"), kept as is */
  shape: string
  stops: Stop[]
  repeating: boolean
}
export type ImageFit = 'cover' | 'contain' | 'tile' | 'stretch'
export interface ImageFill {
  type: 'image'
  url: string
  fit: ImageFit
  position: string
}
export type Fill = GradientFill | ImageFill

const DIRECTIONS: Record<string, number> = {
  'to top': 0, 'to top right': 45, 'to right top': 45, 'to right': 90, 'to bottom right': 135, 'to right bottom': 135,
  'to bottom': 180, 'to bottom left': 225, 'to left bottom': 225, 'to left': 270, 'to top left': 315, 'to left top': 315
}

const angleOf = (s: string): number | null => {
  const t = s.trim().toLowerCase()
  if (t in DIRECTIONS) return DIRECTIONS[t]
  const m = /^(-?[\d.]+)(deg|turn|rad|grad)$/.exec(t)
  if (!m) return null
  const n = parseFloat(m[1])
  return m[2] === 'turn' ? n * 360 : m[2] === 'rad' ? (n * 180) / Math.PI : m[2] === 'grad' ? n * 0.9 : n
}

/** The image layers of a background value (gradient and url() functions, top layer first). */
export function backgroundLayers(value: string): string[] {
  if (!value || value === 'none') return []
  return splitTop(value, /,/)
    .map((layer) => /(?:repeating-)?(?:linear|radial|conic)-gradient\(.*\)|url\([^)]*\)/i.exec(layer)?.[0] ?? '')
    .filter(Boolean)
}

function parseStop(s: string): Stop {
  const parts = splitTop(s)
  const pos = parts.length > 1 ? parts[parts.length - 1] : ''
  const at = /^-?[\d.]+%$/.test(pos) ? parseFloat(pos) : null
  return { color: (at === null ? parts : parts.slice(0, -1)).join(' '), at }
}

export function parseFill(layer: string, size = 'auto', position = '0% 0%', repeat = 'repeat'): Fill | null {
  const url = /^url\(\s*['"]?([^'")]*)['"]?\s*\)$/i.exec(layer.trim())
  if (url) {
    const fit: ImageFit = /cover/.test(size) ? 'cover' : /contain/.test(size) ? 'contain' : /100%\s+100%/.test(size) ? 'stretch' : /no-repeat/.test(repeat) ? 'cover' : 'tile'
    return { type: 'image', url: url[1], fit, position: position === '0% 0%' ? 'center' : position }
  }
  const g = /^(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/is.exec(layer.trim())
  if (!g) return null
  const kind = g[2].toLowerCase() as GradientKind
  const args = splitTop(g[3], /,/)
  let angle = kind === 'linear' ? 180 : 0
  let shape = ''
  if (args.length) {
    const first = args[0].trim()
    if (kind === 'linear') {
      const a = angleOf(first)
      if (a !== null) {
        angle = a
        args.shift()
      }
    } else if (kind === 'conic' && /^from\s/i.test(first)) {
      angle = angleOf(first.replace(/^from\s+/i, '').split(/\s+at\s+/i)[0]) ?? 0
      shape = /\sat\s.*$/i.exec(first)?.[0]?.trim() ?? ''
      args.shift()
    } else if (kind === 'radial' && /^(circle|ellipse|closest|farthest|at\s)|\sat\s/i.test(first)) {
      shape = first
      args.shift()
    }
  }
  return { type: 'gradient', kind, angle: Math.round(angle), shape, stops: args.map(parseStop), repeating: !!g[1] }
}

export function gradientCss(f: GradientFill): string {
  const stops = f.stops.map((s) => (s.at === null ? s.color : `${s.color} ${Math.round(s.at * 10) / 10}%`)).join(', ')
  const head =
    f.kind === 'linear' ? `${f.angle}deg, ` : f.kind === 'conic' ? `from ${f.angle}deg${f.shape ? ` ${f.shape}` : ''}, ` : f.shape ? `${f.shape}, ` : ''
  return `${f.repeating ? 'repeating-' : ''}${f.kind}-gradient(${head}${stops})`
}

const FIT: Record<ImageFit, { size: string; repeat: string }> = {
  cover: { size: 'cover', repeat: 'no-repeat' },
  contain: { size: 'contain', repeat: 'no-repeat' },
  tile: { size: 'auto', repeat: 'repeat' },
  stretch: { size: '100% 100%', repeat: 'no-repeat' }
}

/** Inline changes that write `fills` (top first); clears the `background` shorthand. */
export function fillsChanges(fills: Fill[], color: string | null): Record<string, string | null> {
  const clear = { background: null, 'background-image': null, 'background-size': null, 'background-position': null, 'background-repeat': null }
  if (!fills.length) return { ...clear, 'background-color': color }
  const allPlain = fills.every((f) => f.type === 'gradient')
  return {
    ...clear,
    'background-color': color,
    'background-image': fills.map((f) => (f.type === 'gradient' ? gradientCss(f) : `url("${f.url}")`)).join(', '),
    // Gradients alone need no size / position / repeat; with an image every layer gets one.
    ...(allPlain
      ? {}
      : {
          'background-size': fills.map((f) => (f.type === 'image' ? FIT[f.fit].size : 'auto')).join(', '),
          'background-position': fills.map((f) => (f.type === 'image' ? f.position : 'center')).join(', '),
          'background-repeat': fills.map((f) => (f.type === 'image' ? FIT[f.fit].repeat : 'no-repeat')).join(', ')
        })
  }
}

/** Reads the fill layers from authored inline CSS (keeps tokens) or the computed values. */
export function readFills(inline: Record<string, string>, computed: Record<string, string>): Fill[] {
  const authored = inline['background-image'] ?? (inline.background && /gradient|url\(/i.test(inline.background) ? inline.background : null)
  const layers = backgroundLayers(authored ?? computed['background-image'] ?? '')
  const list = (v: string | undefined) => (v ? splitTop(v, /,/) : [])
  const sizes = list(inline['background-size'] ?? computed['background-size'])
  const positions = list(inline['background-position'] ?? computed['background-position'])
  const repeats = list(inline['background-repeat'] ?? computed['background-repeat'])
  const at = <T,>(a: T[], i: number, d: T) => (a.length ? a[i % a.length] : d)
  return layers.map((l, i) => parseFill(l, at(sizes, i, 'auto'), at(positions, i, '0% 0%'), at(repeats, i, 'repeat'))).filter((f): f is Fill => !!f)
}

export const DEFAULT_GRADIENT: GradientFill = {
  type: 'gradient',
  kind: 'linear',
  angle: 180,
  shape: '',
  stops: [
    { color: '#ffffff', at: 0 },
    { color: '#000000', at: 100 }
  ],
  repeating: false
}

/** A stop's position for display: evenly spread when the author left positions out. */
export const stopAt = (stops: Stop[], i: number) => stops[i].at ?? (stops.length > 1 ? (i / (stops.length - 1)) * 100 : 0)
