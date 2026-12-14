import { parse } from 'parse5'
import type { DefaultTreeAdapterMap } from 'parse5'
import { lcs } from './diff3'
import { parseStyle } from './patch'
import type { LayerChange } from '../shared/types'

/**
 * Design files as trees of layers, for source control: matching the layers of two versions of a
 * file (by node id, else by structure), the per-layer diff in Changes and Compare, node ids on
 * Save version, and the merge by layer (layerMerge.ts). Layers follow the canvas's rules
 * (inspector.ts): a text layer or an SVG is one layer, script / style / br aren't layers.
 * Everything keeps source offsets, so a merge rewrites only what it has to.
 */

type Element = DefaultTreeAdapterMap['element']
type Node = DefaultTreeAdapterMap['node']

export const NODE_ATTR = 'data-node'

export interface Layer {
  /** Identity in a merge (set by the caller); defaults to a per-document index */
  key: string
  /** data-node, when it has one (unique in its file) */
  id: string | null
  /** Lower-case tag; '#text' / '#comment' for atoms that aren't elements */
  tag: string
  /** Not a layer (text between layers, a comment, script, style, br): kept whole; it can only be added or removed */
  atom: boolean
  /** A text layer or an SVG (and the like): its inside is compared whole */
  leaf: boolean
  /** Attributes without data-node and style */
  attrs: Map<string, string>
  style: Map<string, string>
  /** Leaf: its inner source; atom: its whole source */
  content: string
  children: Layer[]
  parent: Layer | null
  name: string
  /** nth-child selector, as the canvas addresses layers ('' for atoms that aren't elements) */
  selector: string
  start: number
  end: number
  /** End of the start tag */
  tagEnd: number
  /** Inside the element (between the tags); equal to tagEnd for void elements */
  innerStart: number
  innerEnd: number
  /** Source of the start tag's attributes, by lower-case name (for rewriting one attribute) */
  attrLoc: Record<string, { startOffset: number; endOffset: number }>
}

export interface LayerDoc {
  html: string
  /** null when the file has no <body> in its source (it is then merged as text) */
  body: Layer | null
  /** Everything else: <head> (title, artboard size, styles) and the <body> tag */
  head: string
  /** <title> and the artboard size, for "Frame › name" changes */
  title: string | null
  size: string | null
  layers: Layer[]
}

const INLINE = /^(br|span|strong|em|b|i|a|small|sup|sub|code|mark|u|s|wbr)$/
const ATOM_TAGS = /^(script|style|link|meta|br|template|noscript|base)$/
const LEAF_TAGS = /^(svg|math|textarea|select|pre|canvas|video|audio|picture|iframe|object)$/
const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/

const isElement = (n: Node): n is Element => 'tagName' in n
const attr = (el: Element, name: string) => el.attrs.find((a) => a.name === name)?.value ?? null
const elementKids = (n: Node): Element[] => ('childNodes' in n ? (n.childNodes as Node[]) : []).filter(isElement)
function textOf(n: Node): string {
  if (n.nodeName === '#text') return (n as { value: string }).value
  if (isElement(n) && n.tagName === 'template') return ''
  return ('childNodes' in n ? (n.childNodes as Node[]) : []).map(textOf).join('')
}
const isTextLayer = (el: Element) => el.tagName !== 'svg' && !!textOf(el).trim() && elementKids(el).every((k) => INLINE.test(k.tagName))

/** The layer name the canvas shows: layer-name, else a description of the element. */
export function nameOf(el: Element): string {
  const n = attr(el, 'layer-name')
  if (n) return n
  if (el.tagName === 'svg') return 'Icon'
  if (el.tagName === 'canvas' && attr(el, 'data-shader')) return 'Shader'
  if (el.tagName === 'img') return attr(el, 'alt') || 'Image'
  if (isTextLayer(el)) {
    const t = textOf(el).trim().replace(/\s+/g, ' ')
    return t.length > 32 ? t.slice(0, 32) + '…' : t
  }
  return el.tagName
}

function findBody(n: Node): Element | null {
  if (isElement(n) && n.tagName === 'body') return n
  for (const c of 'childNodes' in n ? (n.childNodes as Node[]) : []) {
    const b = findBody(c)
    if (b) return b
  }
  return null
}

export function parseLayers(html: string): LayerDoc {
  const doc = parse(html, { sourceCodeLocationInfo: true }) as unknown as Node
  const bodyEl = findBody(doc)
  const loc = bodyEl?.sourceCodeLocation
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() ?? null
  const size = /<meta\s+name=["']artboard["']\s+content=["']([^"']+)["']/i.exec(html)?.[1] ?? null
  const layers: Layer[] = []
  if (!bodyEl || !loc?.startTag) return { html, body: null, head: html, title, size, layers }
  let n = 0
  const make = (el: Element | null, node: Node, parent: Layer | null, selector: string): Layer => {
    const l = node.sourceCodeLocation!
    const start = l.startOffset
    const end = l.endOffset
    if (!el) {
      // Text or a comment between layers
      const src = html.slice(start, end)
      return { key: `k${n++}`, id: null, tag: node.nodeName, atom: true, leaf: true, attrs: new Map(), style: new Map(), content: src, children: [], parent, name: node.nodeName === '#comment' ? 'Comment' : 'Text', selector: '', start, end, tagEnd: end, innerStart: end, innerEnd: end, attrLoc: {} }
    }
    const el2 = el as Element & { sourceCodeLocation: NonNullable<Element['sourceCodeLocation']> }
    const sl = el2.sourceCodeLocation
    const tag = el.tagName.toLowerCase()
    const tagEnd = sl.startTag?.endOffset ?? start
    const innerStart = tagEnd
    const innerEnd = sl.endTag ? sl.endTag.startOffset : end
    const atom = ATOM_TAGS.test(tag) || el.attrs.some((a) => a.name === 'data-shifty')
    const attrs = new Map<string, string>()
    let style = new Map<string, string>()
    for (const a of el.attrs) {
      if (a.name === NODE_ATTR) continue
      if (a.name === 'style') style = new Map(parseStyle(a.value))
      else attrs.set(a.name, a.value)
    }
    // An empty container (or an image) stays a container with no children, so adding a child to
    // it merges like any other change to its children.
    const leaf = atom || LEAF_TAGS.test(tag) || isTextLayer(el)
    const layer: Layer = {
      key: `k${n++}`,
      id: atom ? null : attr(el, NODE_ATTR),
      tag,
      atom,
      leaf,
      attrs,
      style,
      content: atom ? html.slice(start, end) : leaf ? html.slice(innerStart, innerEnd) : '',
      children: [],
      parent,
      name: nameOf(el),
      selector,
      start,
      end,
      tagEnd,
      innerStart,
      innerEnd,
      attrLoc: (sl.attrs ?? {}) as Layer['attrLoc']
    }
    if (!leaf) {
      let i = 0
      for (const c of el.childNodes as Node[]) {
        if (!c.sourceCodeLocation) continue
        if (isElement(c)) {
          i++
          layer.children.push(make(c, c, layer, `${selector} > ${c.tagName.toLowerCase()}:nth-child(${i})`))
        } else if (c.nodeName === '#comment' || (c.nodeName === '#text' && (c as { value: string }).value.trim())) layer.children.push(make(null, c, layer, ''))
      }
    }
    if (!atom) layers.push(layer)
    return layer
  }
  const body = make(bodyEl, bodyEl, null, 'body')
  body.key = 'body'
  body.name = title || 'Frame'
  // <head> and the body tag, without what's inside the body
  const head = html.slice(0, body.innerStart) + html.slice(body.innerEnd)
  return { html, body, head, title, size, layers }
}

// ---------- matching ----------

/** What a layer looks like, to find it in another version when it has no node id. */
const sig = (l: Layer) => (l.atom ? `${l.tag}|${l.content}` : `${l.tag}|${l.attrs.get('layer-name') ?? ''}`)

/**
 * Pairs the layers of version `b` with those of version `a`: first by node id, then, inside
 * paired containers, by structure (same tag and layer name in the same order, then the same
 * tag in the same gap). Returns b-layer → a-layer.
 */
export function matchLayers(a: LayerDoc, b: LayerDoc): Map<Layer, Layer> {
  const out = new Map<Layer, Layer>()
  const taken = new Set<Layer>()
  if (!a.body || !b.body) return out
  const pair = (y: Layer, x: Layer) => (out.set(y, x), taken.add(x))
  pair(b.body, a.body)
  const byId = new Map<string, Layer>()
  const dup = new Set<string>()
  for (const l of a.layers) if (l.id) byId.has(l.id) ? dup.add(l.id) : byId.set(l.id, l)
  const seen = new Set<string>()
  for (const l of b.layers) {
    if (!l.id || dup.has(l.id) || seen.has(l.id)) continue
    seen.add(l.id)
    const x = byId.get(l.id)
    if (x && x.tag === l.tag && !taken.has(x)) pair(l, x)
  }
  const bIds = new Set(b.layers.map((l) => l.id).filter(Boolean))
  // Layers with different node ids are different layers, and a layer whose id is elsewhere in
  // the other version is that layer.
  const ok = (x: Layer, y: Layer) => !(x.id && y.id && x.id !== y.id) && !(x.id && bIds.has(x.id)) && !(y.id && byId.has(y.id))
  const queue: [Layer, Layer][] = [...out].map(([y, x]) => [x, y])
  while (queue.length) {
    const [pa, pb] = queue.shift()!
    const ca = pa.children.filter((c) => !taken.has(c))
    const cb = pb.children.filter((c) => !out.has(c))
    const anchors = lcs(ca, cb, (x, y) => sig(x) === sig(y) && ok(x, y))
    const fresh: [Layer, Layer][] = anchors.map(([i, j]) => [ca[i], cb[j]])
    // Gaps between anchors: same tag in order (a renamed layer, or one whose text changed).
    const bounds = [[-1, -1] as [number, number], ...anchors, [ca.length, cb.length] as [number, number]]
    for (let g = 0; g + 1 < bounds.length; g++) {
      const xs = ca.slice(bounds[g][0] + 1, bounds[g + 1][0]).filter((x) => !x.atom)
      const ys = cb.slice(bounds[g][1] + 1, bounds[g + 1][1]).filter((y) => !y.atom)
      for (const y of ys) {
        const i = xs.findIndex((x) => x.tag === y.tag && ok(x, y))
        if (i !== -1) fresh.push([xs.splice(i, 1)[0], y])
      }
    }
    for (const [x, y] of fresh) {
      pair(y, x)
      queue.push([x, y])
    }
    // Pairs found by id already are in the queue from the start.
  }
  return out
}

// ---------- diff ----------

const snippet = (s: string, max = 40) => {
  const t = s.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}

const pathTo = (l: Layer) => {
  const names: string[] = []
  for (let x: Layer | null = l; x && x.parent; x = x.parent) names.unshift(x.name)
  return names
}

/** What changed in one layer's own properties (not its children). */
/**
 * Layers whose change is only worth seeing, not reading: an SVG's markup, a shader fill's
 * settings, an image's source. Their attribute and content changes become one "shape / shader /
 * image changed" line (shown before and after on the canvas), never code.
 */
const visualKind = (x: Layer, y: Layer): 'shape' | 'shader' | 'image' | null =>
  x.tag === 'svg' || y.tag === 'svg' ? 'shape' : x.attrs.has('data-shader') || y.attrs.has('data-shader') ? 'shader' : x.tag === 'img' && y.tag === 'img' ? 'image' : null
const VISUAL_ATTR: Record<'shape' | 'shader' | 'image', (k: string) => boolean> = {
  shape: () => true,
  shader: (k) => k.startsWith('data-'),
  image: (k) => k === 'src' || k === 'srcset'
}

export function layerDetails(x: Layer, y: Layer): LayerChange['details'] {
  const out: LayerChange['details'] = []
  const visual = visualKind(x, y)
  let looks = false
  if (x.tag !== y.tag) out.push({ prop: 'tag', before: x.tag, after: y.tag })
  const ln = (l: Layer) => l.attrs.get('layer-name') ?? null
  if (ln(x) !== ln(y)) out.push({ prop: 'name', before: x.name, after: y.name })
  for (const k of new Set([...x.style.keys(), ...y.style.keys()])) {
    const a = x.style.get(k) ?? null
    const b = y.style.get(k) ?? null
    if (a !== b) out.push({ prop: k, before: a, after: b })
  }
  for (const k of new Set([...x.attrs.keys(), ...y.attrs.keys()])) {
    if (k === 'layer-name') continue
    const a = x.attrs.get(k) ?? null
    const b = y.attrs.get(k) ?? null
    if (a === b) continue
    if (visual && VISUAL_ATTR[visual](k)) looks = true
    else out.push({ prop: k, before: a, after: b })
  }
  if (x.leaf && y.leaf && x.content.trim() !== y.content.trim()) {
    if (visual === 'shape') looks = true
    else out.push({ prop: 'text', before: snippet(x.content), after: snippet(y.content) })
  } else if (!x.leaf && !y.leaf) {
    // Text that sits between child layers
    const loose = (l: Layer) => l.children.filter((c) => c.tag === '#text').map((c) => c.content).join(' ')
    if (snippet(loose(x)) !== snippet(loose(y))) out.push({ prop: 'text', before: snippet(loose(x)), after: snippet(loose(y)) })
  } else if (x.leaf !== y.leaf) out.push({ prop: 'content', before: null, after: null })
  if (looks && visual) out.push({ prop: visual, before: null, after: null })
  return out
}

/**
 * Per-layer changes between two versions of a design file: added, removed and changed layers
 * (with each changed property), and the frame's own name and size. `before` / `after` null =
 * the file is new / deleted.
 */
export function diffLayers(before: string | null, after: string | null): LayerChange[] {
  if (before === null || after === null) return []
  const a = parseLayers(before)
  const b = parseLayers(after)
  if (!a.body || !b.body) return before === after ? [] : [{ kind: 'changed', name: 'Frame', path: [], selector: 'body', side: 'after', id: null, details: [{ prop: 'content', before: null, after: null }] }]
  const out: LayerChange[] = []
  const frame: LayerChange['details'] = []
  if (a.title !== b.title) frame.push({ prop: 'name', before: a.title, after: b.title })
  if (a.size !== b.size) frame.push({ prop: 'size', before: a.size?.replace('x', ' × ') ?? null, after: b.size?.replace('x', ' × ') ?? null })
  const headless = (d: LayerDoc) => d.head.replace(/<title>[^<]*<\/title>/i, '').replace(/<meta\s+name=["']artboard["'][^>]*>/i, '')
  for (const d of layerDetails(a.body, b.body)) if (d.prop !== 'name' && d.prop !== 'tag') frame.push(d)
  if (headless(a).replace(/\s+/g, ' ') !== headless(b).replace(/\s+/g, ' ') && !frame.length) frame.push({ prop: 'settings', before: null, after: null })
  if (frame.length) out.push({ kind: 'changed', name: b.title ?? 'Frame', path: [], selector: 'body', side: 'after', id: null, details: frame })
  const m = matchLayers(a, b)
  const back = new Map<Layer, Layer>([...m].map(([y, x]) => [x, y]))
  const walk = (y: Layer) => {
    for (const c of y.children) {
      if (c.atom) continue
      const x = m.get(c)
      if (!x) {
        out.push({ kind: 'added', name: c.name, path: pathTo(c), selector: c.selector, side: 'after', id: c.id, details: [] })
        continue
      }
      const details = layerDetails(x, c)
      // Moved to another container, or to another place among the same layers
      const px = x.parent && back.get(x.parent)
      if (px !== c.parent) details.push({ prop: 'moved', before: x.parent?.name ?? null, after: c.parent?.name ?? null })
      if (details.length) out.push({ kind: 'changed', name: c.name, path: pathTo(c), selector: c.selector, side: 'after', from: x.selector, id: c.id, details })
      walk(c)
    }
    // Same container: layers whose order changed
    const x = m.get(y)
    if (x) {
      const xs = x.children.filter((c) => !c.atom && back.get(c)?.parent === y)
      const ys = y.children.filter((c) => !c.atom && m.get(c)?.parent === x)
      const keep = new Set(lcs(xs, ys, (p, q) => m.get(q) === p).map(([, j]) => ys[j]))
      for (const c of ys)
        if (!keep.has(c)) {
          const e = out.find((o) => o.selector === c.selector && o.side === 'after')
          const d = { prop: 'order', before: null, after: null }
          if (e) e.details.push(d)
          else out.push({ kind: 'changed', name: c.name, path: pathTo(c), selector: c.selector, side: 'after', from: m.get(c)?.selector, id: c.id, details: [d] })
        }
    }
  }
  walk(b.body)
  const removed = (x: Layer) => {
    for (const c of x.children) {
      if (c.atom) continue
      if (!back.has(c)) out.push({ kind: 'removed', name: c.name, path: pathTo(c), selector: c.selector, side: 'before', id: c.id, details: [] })
      else removed(c)
    }
  }
  removed(a.body)
  return out
}

// ---------- node ids ----------

/**
 * Gives every layer of a design file a node id (in GitHub projects, on Save version), and a new
 * one to a layer that repeats an id used earlier in the file. Layers inside a text layer or an
 * SVG are part of it and get none. `make` returns an id not used anywhere in the project.
 */
export function withNodeIds(html: string, make: () => string): string {
  const doc = parseLayers(html)
  if (!doc.body) return html
  const seen = new Set<string>()
  const edits: { at: number; end: number; text: string }[] = []
  for (const l of [...doc.layers].sort((p, q) => p.start - q.start)) {
    if (l === doc.body) continue
    if (l.id && !seen.has(l.id)) {
      seen.add(l.id)
      continue
    }
    const id = make()
    seen.add(id)
    const loc = l.attrLoc[NODE_ATTR]
    if (loc) edits.push({ at: loc.startOffset, end: loc.endOffset, text: `${NODE_ATTR}="${id}"` })
    else {
      const at = l.start + 1 + l.tag.length
      edits.push({ at, end: at, text: ` ${NODE_ATTR}="${id}"` })
    }
  }
  let out = html
  for (const e of edits.sort((p, q) => q.at - p.at)) out = out.slice(0, e.at) + e.text + out.slice(e.end)
  return out
}

/**
 * Copies node ids from `source` to the same layers in `target` (another version of the file,
 * e.g. an undo snapshot), where they have none and the id isn't used there yet.
 */
export function carryIds(target: string, source: string): string {
  const t = parseLayers(target)
  const s = parseLayers(source)
  if (!t.body || !s.body) return target
  const used = new Set(t.layers.map((l) => l.id).filter(Boolean))
  const edits: { at: number; text: string }[] = []
  for (const [x, y] of matchLayers(s, t)) {
    if (x === t.body || x.id || !y.id || used.has(y.id)) continue
    used.add(y.id)
    edits.push({ at: x.start + 1 + x.tag.length, text: ` ${NODE_ATTR}="${y.id}"` })
  }
  let out = target
  for (const e of edits.sort((p, q) => q.at - p.at)) out = out.slice(0, e.at) + e.text + out.slice(e.at)
  return out
}

/** Every node id in a file. */
export const idsIn = (html: string) => [...html.matchAll(/\sdata-node=["']([^"']+)["']/gi)].map((m) => m[1])
