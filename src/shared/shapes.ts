/**
 * Shapes drawn with the shape tools (#29). Rectangles and ellipses are plain divs (CSS radius), so
 * they stay light and lay out like any layer. A line is a thin div turned with `rotate`, so the usual
 * resize and rotation handles edit it. Arrows, polygons and stars are inline SVG (`data-shape`
 * marks every shape: it never receives dropped children, and the inspector shows its own controls).
 */

export type ShapeKind = 'rect' | 'ellipse' | 'line' | 'arrow' | 'polygon' | 'star'

export const SHAPES: { kind: ShapeKind; label: string; key: string }[] = [
  { kind: 'rect', label: 'Rectangle', key: 'R' },
  { kind: 'ellipse', label: 'Ellipse', key: 'O' },
  { kind: 'line', label: 'Line', key: 'L' },
  { kind: 'arrow', label: 'Arrow', key: '⇧L' },
  { kind: 'polygon', label: 'Polygon', key: '' },
  { kind: 'star', label: 'Star', key: '' }
]

/** A click without a drag draws this size (lines: this length). */
export const DEFAULT_SIZE = 100
/** What a new polygon / star starts with (the draw preview uses them too, so it matches). */
export const POLYGON_SIDES = 3
export const STAR_POINTS = 5
export const STAR_RATIO = 0.38
const DEFAULT_FILL = '#d9d9d9'
const DEFAULT_STROKE = '#1e1e1e'

/** Overrides for a shape's markup (the `canvas shape` command uses them; the tools use the defaults). */
export interface ShapeOptions {
  fill?: string
  stroke?: string
  /** Rectangle corner radius, px */
  radius?: number
  sides?: number
  points?: number
  /** Star inner radius / outer radius */
  ratio?: number
}

const r1 = (n: number) => Math.round(n * 10) / 10

/** Stretches corners to fill the 100 × 100 box, so the layer's box hugs the shape (a triangle's
 * corners alone would leave its bottom quarter empty). */
const fill = (pts: [number, number][]) => {
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  return pts.map(([x, y]) => `${r1(((x - x0) / (x1 - x0)) * 100)},${r1(((y - y0) / (y1 - y0)) * 100)}`).join(' ')
}

/** Corners of a regular polygon filling a 100 × 100 box (first corner at the top). */
export function polygonPoints(sides: number): string {
  const n = Math.max(3, Math.min(60, Math.round(sides)))
  return fill(
    Array.from({ length: n }, (_, i) => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / n
      return [Math.cos(a), Math.sin(a)] as [number, number]
    })
  )
}

/** Points of a star filling a 100 × 100 box; ratio = inner radius / outer radius. */
export function starPoints(points: number, ratio: number): string {
  const n = Math.max(3, Math.min(60, Math.round(points)))
  const k = Math.max(0.05, Math.min(1, ratio))
  return fill(
    Array.from({ length: n * 2 }, (_, i) => {
      const a = -Math.PI / 2 + (i * Math.PI) / n
      const r = i % 2 ? k : 1
      return [r * Math.cos(a), r * Math.sin(a)] as [number, number]
    })
  )
}

const uid = () => Math.random().toString(36).slice(2, 8)

/**
 * The markup of a shape `w` × `h` (lines and arrows: length `w`, turned by `angle`), with `place`
 * holding its position styles (absolute left / top, or flex-shrink in auto layout).
 */
export function shapeHtml(kind: ShapeKind, w: number, h: number, place: string, angle = 0, opts: ShapeOptions = {}): string {
  const W = Math.max(1, Math.round(w))
  const H = Math.max(1, Math.round(h))
  const turn = angle ? ` rotate: ${Math.round(angle * 10) / 10}deg;` : ''
  const FILL = opts.fill ?? DEFAULT_FILL
  const STROKE = opts.stroke ?? DEFAULT_STROKE
  const radius = opts.radius ? ` border-radius: ${Math.max(0, opts.radius)}px;` : ''
  const sides = Math.max(3, Math.min(60, Math.round(opts.sides ?? POLYGON_SIDES)))
  const points = Math.max(3, Math.min(60, Math.round(opts.points ?? STAR_POINTS)))
  const ratio = Math.max(0.05, Math.min(1, opts.ratio ?? STAR_RATIO))
  switch (kind) {
    case 'rect':
      return `<div layer-name="Rectangle" data-shape="rect" style="${place}width: ${W}px; height: ${H}px; background: ${FILL};${radius}"></div>`
    case 'ellipse':
      return `<div layer-name="Ellipse" data-shape="ellipse" style="${place}width: ${W}px; height: ${H}px; border-radius: 50%; background: ${FILL};"></div>`
    case 'line':
      return `<div layer-name="Line" data-shape="line" style="${place}width: ${W}px; height: 2px; background: ${STROKE};${turn}"></div>`
    case 'arrow': {
      // The shaft runs the full width (x2="100%"), so resizing keeps the head the same size.
      const id = `arrow-${uid()}`
      return (
        `<svg layer-name="Arrow" data-shape="arrow" style="${place}width: ${W}px; height: 12px; overflow: visible; color: ${STROKE};${turn}">` +
        `<defs><marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L10 5L0 10z" fill="currentColor"/></marker></defs>` +
        `<line x1="0" y1="6" x2="100%" y2="6" stroke="currentColor" stroke-width="2" stroke-linecap="round" marker-end="url(#${id})"/></svg>`
      )
    }
    case 'polygon':
      return (
        `<svg layer-name="Polygon" data-shape="polygon" data-sides="${sides}" viewBox="0 0 100 100" preserveAspectRatio="none" style="${place}width: ${W}px; height: ${H}px; fill: ${FILL};">` +
        `<polygon points="${polygonPoints(sides)}"/></svg>`
      )
    case 'star':
      return (
        `<svg layer-name="Star" data-shape="star" data-points="${points}" data-ratio="${r1(ratio * 100) / 100}" viewBox="0 0 100 100" preserveAspectRatio="none" style="${place}width: ${W}px; height: ${H}px; fill: ${FILL};">` +
        `<polygon points="${starPoints(points, ratio)}"/></svg>`
      )
  }
}

/**
 * The markup of a path drawn with the pen (#28): an SVG the size of the path's box, with the path
 * in its own units (0 0 at the box's corner). Strokes may reach past the box, so it doesn't clip.
 */
export function pathHtml(d: string, w: number, h: number, place: string): string {
  const W = Math.max(1, Math.round(w * 100) / 100)
  const H = Math.max(1, Math.round(h * 100) / 100)
  return (
    `<svg layer-name="Vector" xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none" style="${place}width: ${W}px; height: ${H}px; overflow: visible;">` +
    `<path d="${d}" stroke="${DEFAULT_STROKE}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  )
}
