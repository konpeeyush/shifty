import type { ChildLayout, NodeInfo } from '../shared/types'
import { childLayout, parentSelector } from './bridge'

/** Tags that can't hold child layers. */
const LEAF = /^(img|svg|input|textarea|select|br|hr|video|canvas|iframe)$/

export const isContainer = (n: NodeInfo) => !n.isText && !LEAF.test(n.tag)

/** Insertion index for a point: how many children lie before it along the layout axis. */
export function indexFromPoint(layout: ChildLayout, x: number, y: number, skip?: string): number {
  let i = 0
  for (const it of layout.items) {
    if (it.selector === skip) continue
    const c = layout.direction === 'row' ? it.rect.x + it.rect.width / 2 : it.rect.y + it.rect.height / 2
    if ((layout.direction === 'row' ? x : y) > c) i++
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
  if (node && isContainer(node)) parent = node.selector
  else if (node) parent = parentSelector(node.selector) ?? 'body'
  else {
    const body = await childLayout(file, 'body')
    parent = body && body.items.length === 1 ? body.items[0].selector : 'body'
  }
  const layout = await childLayout(file, parent)
  return { parent, index: layout ? indexFromPoint(layout, x, y) : 0, layout }
}
