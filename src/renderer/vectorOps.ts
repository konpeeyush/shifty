/**
 * Operations that turn selected layers into one path (#28): Flatten (⌘E), which also converts a
 * single shape (a polygon, a drawn rectangle) to a path, and the writing of any new outline in
 * place of the shapes it came from. Outlines are worked out on the page, then written back as
 * plain SVG: into the same <svg> when every shape is in one, else as a new vector layer.
 */
import type { EditOp, VectorItem, VectorItemPaint, VectorItems } from '../shared/types'
import { vectorItems } from './bridge'
import type { BooleanOp, Outline } from './pathOps'
import { invert, parsePath, pathBounds, serializePath, transformSegs, translateShape, type Seg } from './vector'

export type OutlineResult = { ops: EditOp[]; select: string } | { error: string }

/** Geometry attributes a shape's outline replaces (its transform is baked into the new outline). */
const GEOMETRY = /^(d|x|y|width|height|rx|ry|cx|cy|r|points|x1|y1|x2|y2|transform|pathlength)$/i
/** Attributes of a drawn polygon / star / arrow that would no longer describe it. */
const SHAPE_DATA = ['data-shape', 'data-sides', 'data-points', 'data-ratio']

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
const r2 = (n: number) => Math.round(n * 100) / 100
const scaleOf = (m: number[]) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1

/** Reads the selected layers' outlines; an error when any of them isn't a vector or drawn shape. */
export async function readOutlines(file: string, selectors: string[]): Promise<VectorItems[] | { error: string }> {
  const groups = await vectorItems(file, selectors)
  if (!groups || groups.some((g) => !g)) return { error: 'Only vectors and shapes can be combined into a path.' }
  const list = (groups as VectorItems[]).filter((g) => g.items.length)
  if (!list.length) return { error: 'There is no outline to work with.' }
  return list
}

/** Every shape of the groups, bottom-most (first in the document) first. */
export const itemsOf = (groups: VectorItems[]) => groups.flatMap((g) => g.items).sort((a, b) => a.order - b.order)

/** A shape's outline on the page. */
export const pageSegs = (it: VectorItem): Seg[] => transformSegs(parsePath(it.d), it.m)

/** The CSS that paints a new outline like `paint` (a stroke width scaled to the page by `k`). */
export function paintCss(paint: VectorItemPaint, k = 1): string {
  const out: string[] = []
  const has = (v: string) => !!v && v !== 'none'
  out.push(`fill: ${has(paint.fill) ? paint.fill : 'none'};`)
  if (has(paint.fill) && paint.fillOpacity !== '1') out.push(`fill-opacity: ${paint.fillOpacity};`)
  if (paint.fillRule === 'evenodd') out.push('fill-rule: evenodd;')
  // No stroke is written out: an SVG's own stroke="…" would otherwise reach the new outline.
  if (!(has(paint.stroke) && paint.strokeWidth > 0)) out.push('stroke: none;')
  else {
    out.push(`stroke: ${paint.stroke};`, `stroke-width: ${r2(paint.strokeWidth * (paint.nonScaling ? 1 : k))};`)
    if (paint.strokeOpacity !== '1') out.push(`stroke-opacity: ${paint.strokeOpacity};`)
    if (paint.linecap !== 'butt') out.push(`stroke-linecap: ${paint.linecap};`)
    if (paint.linejoin !== 'miter') out.push(`stroke-linejoin: ${paint.linejoin};`)
    if (paint.dasharray) out.push(`stroke-dasharray: ${paint.dasharray};`)
  }
  if (paint.opacity && paint.opacity !== '1') out.push(`opacity: ${paint.opacity};`)
  return out.join(' ')
}

/** Selector of the element after `selector` among its siblings. */
const nextSibling = (selector: string) => selector.replace(/:nth-child\((\d+)\)$/, (_, n) => `:nth-child(${Number(n) + 1})`)

/**
 * Writes an outline (page units) in place of the shapes it came from. Shapes all inside one SVG:
 * the bottom-most shape becomes a <path> with the outline (keeping its paint and attributes) and
 * the others go. Otherwise a new vector layer, painted like the bottom-most shape, takes the
 * bottom-most layer's place, and the selected layers or shapes go.
 */
export function writeOutline(groups: VectorItems[], outline: Seg[], paint?: VectorItemPaint, evenodd = false): OutlineResult {
  const items = itemsOf(groups)
  const first = items[0]
  if (!first || !outline.length) return { error: 'The result is empty.' }
  const oneSvg = groups.every((g) => g.kind === 'svg' && g.root === groups[0].root) && !!first.pm && !!first.attrs
  const ops: EditOp[] = []
  if (oneSvg) {
    const local = transformSegs(outline, invert(first.pm!))
    const attrs = Object.entries(first.attrs!).filter(([n]) => !GEOMETRY.test(n))
    let style = attrs.find(([n]) => n === 'style')?.[1] ?? ''
    // A new paint (outline stroke) replaces the shape's own fill and stroke.
    if (paint) {
      const kept = style.split(';').map((x) => x.trim()).filter((x) => x && !/^(fill|stroke)/i.test(x))
      style = [...kept.map((x) => `${x};`), paintCss(paint, scaleOf(first.m) / scaleOf(first.pm!))].join(' ')
    }
    // Outlines from the path operations fill even-odd (their holes are contours inside them).
    if (evenodd && !paint) style = [...style.split(';').map((x) => x.trim()).filter((x) => x && !/^fill-rule/i.test(x)).map((x) => `${x};`), 'fill-rule: evenodd;'].join(' ')
    const rest = attrs.filter(([n]) => n !== 'style' && n !== 'fill-rule' && !(paint && /^(fill|stroke)/.test(n)))
    const html = `<path${rest.map(([n, v]) => ` ${n}="${esc(v)}"`).join('')}${style ? ` style="${esc(style)}"` : ''} d="${serializePath(local)}"/>`
    const root = groups[0]
    if (root.rootData.shape) for (const n of SHAPE_DATA) ops.push({ kind: 'attr', selector: root.root, name: n, value: null })
    // Later shapes first, so the selectors of earlier ones stay right.
    for (const it of items.slice(1).reverse()) ops.push({ kind: 'remove', selector: it.selector })
    ops.push({ kind: 'replace', selector: first.selector, html })
    return { ops, select: root.whole || items.length > 1 ? root.root : first.selector.replace(/[a-z]+(:nth-child\(\d+\))$/i, 'path$1') }
  }
  const b = pathBounds(outline)
  const W = Math.max(1, r2(b.width))
  const H = Math.max(1, r2(b.height))
  const local = (translateShape({ kind: 'path', segs: outline }, -b.x, -b.y) as { segs: Seg[] }).segs
  const base = groups.find((g) => g.items.includes(first))!
  const place = base.layer.absolute && base.layer.origin ? `position: absolute; left: ${r2(b.x - base.layer.origin.x)}px; top: ${r2(b.y - base.layer.origin.y)}px; ` : 'flex-shrink: 0; '
  const base0 = paint ?? first.paint
  const css = paintCss(evenodd ? { ...base0, fillRule: 'evenodd' } : base0, paint ? 1 : scaleOf(first.m))
  const html =
    `<svg layer-name="Vector" xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="${place}width: ${W}px; height: ${H}px; overflow: visible;">` +
    `<path d="${serializePath(local)}" style="${esc(css)}"/></svg>`
  // What goes: whole layers, or the chosen shapes inside a layer; later ones first.
  const gone = groups
    .flatMap((g) => (g.whole ? [{ selector: g.root, order: g.layer.order, base: g === base }] : g.items.map((it) => ({ selector: it.selector, order: it.order, base: false }))))
    .sort((a, c) => c.order - a.order)
  for (const x of gone) if (!x.base) ops.push({ kind: 'remove', selector: x.selector })
  if (base.whole) {
    ops.push({ kind: 'replace', selector: base.root, html })
    return { ops, select: base.root }
  }
  ops.push({ kind: 'insertAfter', selector: base.root, html })
  return { ops, select: nextSibling(base.root) }
}

/** Flatten (⌘E): the selected shapes as one path, overlaps kept. One shape: converted to a path. */
export async function flattenOps(file: string, selectors: string[]): Promise<OutlineResult> {
  const groups = await readOutlines(file, selectors)
  if ('error' in groups) return groups
  const items = itemsOf(groups)
  if (items.length === 1 && items[0].tag === 'path' && !items[0].attrs?.transform) return { error: 'This is already a path.' }
  return writeOutline(groups, items.flatMap(pageSegs))
}

/** A shape (or an SVG's single shape) given new path data in its own units, as a <path>. */
export async function replaceWithPathOps(file: string, selector: string, segs: Seg[]): Promise<OutlineResult> {
  const groups = await readOutlines(file, [selector])
  if ('error' in groups) return groups
  const items = itemsOf(groups)
  if (items.length !== 1) return { error: 'Select a single shape.' }
  return writeOutline(groups, transformSegs(segs, items[0].m))
}

/** Union / subtract / intersect / exclude of the selected vectors and shapes (two or more). */
export async function booleanOps(file: string, selectors: string[], op: BooleanOp): Promise<OutlineResult> {
  const groups = await readOutlines(file, selectors)
  if ('error' in groups) return groups
  const items = itemsOf(groups)
  if (items.length < 2) return { error: 'Select two or more shapes to combine.' }
  const { booleanSegs } = await import('./pathOps')
  const out = await booleanSegs(items.map((it) => ({ segs: pageSegs(it), evenodd: it.paint.fillRule === 'evenodd' })), op)
  if (!out) return { error: op === 'intersect' ? 'These shapes don’t overlap.' : 'The result is empty.' }
  return writeOutline(groups, out.segs, undefined, out.evenodd)
}

/**
 * Outline stroke (⌥⌘O): each stroked shape's stroke as a filled outline (dashes and caps
 * included), all in one path painted with the stroke's colour. A shape with a fill keeps it: its
 * stroke goes and the outline is added above it.
 */
export async function outlineStrokeOps(file: string, selectors: string[]): Promise<OutlineResult> {
  const groups = await readOutlines(file, selectors)
  if ('error' in groups) return groups
  const stroked = itemsOf(groups).filter((it) => it.tag !== 'div' && it.paint.stroke !== 'none' && it.paint.strokeWidth > 0)
  if (!stroked.length) return { error: 'There is no stroke to outline.' }
  const { booleanSegs, outlineSegs } = await import('./pathOps')
  const parts: Outline[] = []
  for (const it of stroked) {
    // On the page: the stroke width scales with the shape (unless it doesn't scale).
    const k = scaleOf(it.m)
    const width = it.paint.strokeWidth * (it.paint.nonScaling ? 1 : k)
    const dash = (it.paint.dasharray.match(/[\d.]+/g) ?? []).map((v) => Number(v) * (it.paint.nonScaling ? 1 : k))
    const segs = await outlineSegs(pageSegs(it), { width, cap: it.paint.linecap, join: it.paint.linejoin, dash }, 0.25)
    if (segs) parts.push(segs)
  }
  // Several outlines (an icon's lines and circle) become one shape, so where they cross stays filled.
  const whole = parts.length > 1 ? await booleanSegs(parts, 'union') : parts[0]
  if (!whole) return { error: 'The stroke is too thin to outline.' }
  const first = stroked[0]
  const paint = { ...first.paint, fill: first.paint.stroke, fillOpacity: first.paint.strokeOpacity, fillRule: whole.evenodd ? 'evenodd' : 'nonzero', stroke: 'none', strokeWidth: 0 }
  const filled = stroked.filter((it) => it.paint.fill !== 'none' && !/^rgba\(.*,\s*0\)$/.test(it.paint.fill))
  if (!filled.length) {
    // Only strokes: the outline takes their place.
    const only = groups.map((g) => ({ ...g, items: g.items.filter((it) => stroked.includes(it)) })).filter((g) => g.items.length)
    return writeOutline(only, whole.segs, paint)
  }
  // Filled shapes keep their fill: their strokes go, and the outline goes above the last of them.
  const oneSvg = groups.every((g) => g.kind === 'svg' && g.root === groups[0].root)
  if (!oneSvg) return { error: 'Outline the strokes of filled shapes one SVG at a time.' }
  const last = stroked[stroked.length - 1]
  const local = transformSegs(whole.segs, invert(last.pm!))
  const ops: EditOp[] = []
  for (const it of stroked) {
    ops.push({ kind: 'attr', selector: it.selector, name: 'stroke', value: null })
    ops.push({ kind: 'style', selector: it.selector, changes: { stroke: 'none' } })
  }
  // Inserted last: nothing before it moves.
  ops.push({ kind: 'insertAfter', selector: last.selector, html: `<path style="${esc(paintCss(paint))}" d="${serializePath(local)}"/>` })
  return { ops, select: groups[0].root }
}
