import type { ChildLayout, NodeInfo } from '../shared/types'
import { childLayout, parentSelector, vectorRoot } from './bridge'

/** Tags that can't hold child layers. */
const LEAF = /^(img|svg|input|textarea|select|br|hr|video|canvas|iframe)$/

export const isContainer = (n: NodeInfo) => !n.isText && !LEAF.test(n.tag)

/**
 * Insertion index for a point: how many children lie before it along the layout axis. Wrapped
 * layouts count every item on earlier lines plus the items before the point on its own line.
 */
export function indexFromPoint(layout: ChildLayout, x: number, y: number, skip?: string): number {
  const row = layout.direction === 'row'
  const items = layout.items.filter((it) => it.selector !== skip)
  const p = row ? x : y
  const q = row ? y : x
  // Lines: an item starts a new one when it begins past the current line's far edge (cross axis).
  const lines: { end: number; from: number; to: number }[] = []
  items.forEach((it, k) => {
    const c0 = row ? it.rect.y : it.rect.x
    const c1 = c0 + (row ? it.rect.height : it.rect.width)
    const last = lines.at(-1)
    if (last && c0 < last.end - 0.5) {
      last.end = Math.max(last.end, c1)
      last.to = k + 1
    } else lines.push({ end: c1, from: k, to: k + 1 })
  })
  if (!lines.length) return 0
  const line = lines.find((l) => q < l.end) ?? lines[lines.length - 1]
  let i = line.from
  for (let k = line.from; k < line.to; k++) {
    const r = items[k].rect
    if (p > (row ? r.x + r.width / 2 : r.y + r.height / 2)) i++
  }
  return i
}

/**
 * Where a new or dropped layer should go for a point in a frame (artboard-local x, y):
 * inside the container under the pointer, or next to the leaf under it; on the frame's
 * background, inside its single root layer (or <body>).
 */
export async function placeAt(file: string, node: NodeInfo | null, x: number, y: number) {
  let parent: string
  // A shape inside an SVG: next to the whole SVG.
  if (node?.vectorPart) parent = parentSelector(vectorRoot(node.selector)) ?? 'body'
  else if (node && isContainer(node)) parent = node.selector
  else if (node) parent = parentSelector(node.selector) ?? 'body'
  else {
    const body = await childLayout(file, 'body')
    parent = body && body.items.length === 1 ? body.items[0].selector : 'body'
  }
  const layout = await childLayout(file, parent)
  return { parent, index: layout ? indexFromPoint(layout, x, y) : 0, layout }
}
