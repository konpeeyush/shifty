import { parse } from 'parse5'
import type { DefaultTreeAdapterMap } from 'parse5'

/**
 * Deterministic source edits for design files. Elements are addressed by the same selector
 * the in-frame inspector produces ("body > div:nth-child(1) > p:nth-child(2)"). Only the
 * touched attribute / text range is rewritten; the rest of the file keeps its formatting.
 */

type Element = DefaultTreeAdapterMap['element']
type Node = DefaultTreeAdapterMap['node']

const isElement = (n: Node): n is Element => 'tagName' in n

function findBody(root: Node): Element | null {
  if (isElement(root) && root.tagName === 'body') return root
  for (const c of ('childNodes' in root ? root.childNodes : []) as Node[]) {
    const b = findBody(c)
    if (b) return b
  }
  return null
}

/** Resolves our nth-child selector against the parsed source. */
export function locate(html: string, selector: string): Element {
  const doc = parse(html, { sourceCodeLocationInfo: true })
  let el = findBody(doc as unknown as Node)
  if (!el) throw new Error('No <body> in file')
  const steps = selector.split('>').map((s) => s.trim()).filter(Boolean)
  if (steps[0] !== 'body') throw new Error(`Unsupported selector: ${selector}`)
  for (const step of steps.slice(1)) {
    const m = /^([a-z0-9-]+):nth-child\((\d+)\)$/i.exec(step)
    if (!m) throw new Error(`Unsupported selector step: ${step}`)
    const kids: Element[] = el.childNodes.filter(isElement)
    const next = kids[Number(m[2]) - 1]
    if (!next || next.tagName.toLowerCase() !== m[1].toLowerCase()) {
      throw new Error(`Element not found in source (${step}); the file may have changed`)
    }
    el = next
  }
  if (!el.sourceCodeLocation?.startTag) throw new Error('Element has no source location (implied by the parser)')
  return el
}

// ---------- inline style ----------

/** Splits "a: b; c: url(x;y)" into ordered [prop, value] pairs, respecting () and quotes. */
export function parseStyle(style: string): [string, string][] {
  const out: [string, string][] = []
  let depth = 0
  let quote = ''
  let cur = ''
  const flush = () => {
    const i = cur.indexOf(':')
    if (i > 0) {
      const prop = cur.slice(0, i).trim().toLowerCase()
      const value = cur.slice(i + 1).trim()
      if (prop && value) out.push([prop, value])
    }
    cur = ''
  }
  for (const ch of style) {
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    else if (ch === ';' && depth === 0) {
      flush()
      continue
    }
    cur += ch
  }
  flush()
  return out
}

export const serializeStyle = (decls: [string, string][]) => decls.map(([p, v]) => `${p}: ${v};`).join(' ')

/** Applies {prop: value | null}; null removes. Existing props keep their position. */
export function mergeStyle(style: string, changes: Record<string, string | null>): string {
  const decls = parseStyle(style)
  for (const [prop, value] of Object.entries(changes)) {
    const p = prop.trim().toLowerCase()
    const i = decls.findIndex(([k]) => k === p)
    if (value === null || value === '') {
      if (i !== -1) decls.splice(i, 1)
    } else if (i !== -1) decls[i] = [p, value.trim()]
    else decls.push([p, value.trim()])
  }
  return serializeStyle(decls)
}

const escapeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

/** Sets (or removes, with null) one attribute, rewriting only that attribute's source. */
export function setAttribute(html: string, selector: string, name: string, value: string | null): string {
  const el = locate(html, selector)
  const loc = el.sourceCodeLocation!
  // The parser keys attributes by their lowercased source name (SVG's viewBox is "viewbox").
  const attrLoc = loc.attrs?.[name] ?? loc.attrs?.[name.toLowerCase()]
  if (attrLoc) {
    if (value === null) {
      // also eat the whitespace before the attribute
      let start = attrLoc.startOffset
      while (start > 0 && /\s/.test(html[start - 1])) start--
      return html.slice(0, start) + html.slice(attrLoc.endOffset)
    }
    return html.slice(0, attrLoc.startOffset) + `${name}="${escapeAttr(value)}"` + html.slice(attrLoc.endOffset)
  }
  if (value === null) return html
  // Insert right after the tag name.
  const tagStart = loc.startTag!.startOffset
  const at = tagStart + 1 + el.tagName.length
  return html.slice(0, at) + ` ${name}="${escapeAttr(value)}"` + html.slice(at)
}

export function setStyles(html: string, selector: string, changes: Record<string, string | null>): string {
  const el = locate(html, selector)
  const current = el.attrs.find((a) => a.name === 'style')?.value ?? ''
  // parse5 already decoded entities; prefer single quotes inside the attribute.
  const next = mergeStyle(current, changes).replace(/"/g, "'")
  return setAttribute(html, selector, 'style', next || null)
}

/** Replaces an element's inner HTML (used for text editing). */
export function setInnerHTML(html: string, selector: string, inner: string): string {
  const el = locate(html, selector)
  const loc = el.sourceCodeLocation!
  if (!loc.startTag || !loc.endTag) throw new Error('Element has no closing tag in source')
  return html.slice(0, loc.startTag.endOffset) + inner + html.slice(loc.endTag.startOffset)
}

/** Removes an element and the whitespace/newline that led up to it. */
export function removeElement(html: string, selector: string): string {
  const el = locate(html, selector)
  const loc = el.sourceCodeLocation!
  let start = loc.startOffset
  while (start > 0 && /[ \t]/.test(html[start - 1])) start--
  if (start > 0 && html[start - 1] === '\n') start--
  return html.slice(0, start) + html.slice(loc.endOffset)
}

/** Node ids (data-node="…") name one element; copies must not carry them. */
export const stripNodeIds = (html: string) => html.replace(/\s+data-node=(["'])[^"']*\1/gi, '')

/** Inserts a copy of the element right after itself, on its own line with the same indent. */
export function duplicateElement(html: string, selector: string): string {
  const el = locate(html, selector)
  const loc = el.sourceCodeLocation!
  const src = stripNodeIds(html.slice(loc.startOffset, loc.endOffset))
  let lineStart = loc.startOffset
  while (lineStart > 0 && /[ \t]/.test(html[lineStart - 1])) lineStart--
  const indent = html.slice(lineStart, loc.startOffset)
  const sep = lineStart > 0 && html[lineStart - 1] === '\n' ? `\n${indent}` : ''
  return html.slice(0, loc.endOffset) + sep + src + html.slice(loc.endOffset)
}

/** Updates <meta name="artboard" content="WxH">, adding it to <head> if missing. */
export function setArtboardSize(html: string, width: number, height: number): string {
  const content = `${Math.round(width)}x${Math.round(height)}`
  const re = /(<meta\b[^>]*\bname=["']artboard["'][^>]*\bcontent=["'])[^"']*(["'])/i
  if (re.test(html)) return html.replace(re, `$1${content}$2`)
  const re2 = /(<meta\b[^>]*\bcontent=["'])[^"']*(["'][^>]*\bname=["']artboard["'])/i
  if (re2.test(html)) return html.replace(re2, `$1${content}$2`)
  return html.replace(/<head[^>]*>/i, (m) => `${m}\n    <meta name="artboard" content="${content}" />`)
}

/** Sets <meta name="…" content="…"> (added to <head> if missing); null removes the tag. */
export function setMeta(html: string, name: string, content: string | null): string {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const tag = new RegExp(`[ \\t]*<meta\\b(?=[^>]*\\bname=["']${esc}["'])[^>]*>\\n?`, 'i')
  const m = tag.exec(html)
  if (content === null) return m ? html.slice(0, m.index) + html.slice(m.index + m[0].length) : html
  const value = escapeAttr(content)
  if (m) {
    const updated = /\bcontent=["'][^"']*["']/i.test(m[0])
      ? m[0].replace(/\bcontent=["'][^"']*["']/i, `content="${value}"`)
      : m[0].replace(/\s*\/?>/, ` content="${value}" />`)
    return html.slice(0, m.index) + updated + html.slice(m.index + m[0].length)
  }
  // After the artboard meta when there is one, else at the top of <head>.
  const artboard = /<meta\b[^>]*\bname=["']artboard["'][^>]*>/i.exec(html)
  const indent = artboard ? /([ \t]*)$/.exec(html.slice(0, artboard.index))![1] : '    '
  const line = `<meta name="${name}" content="${value}" />`
  if (artboard) {
    const at = artboard.index + artboard[0].length
    return html.slice(0, at) + `\n${indent}${line}` + html.slice(at)
  }
  return html.replace(/<head[^>]*>/i, (h) => `${h}\n    ${line}`)
}

/** Adds `<script src="…" defer></script>` to <head> unless the file already loads that script. */
export function ensureScript(html: string, src: string): string {
  const name = src.split('/').pop()!
  if (new RegExp(`<script\\b[^>]*\\bsrc=["'][^"']*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`, 'i').test(html)) return html
  const tag = `<script src="${escapeAttr(src)}" defer></script>`
  const close = /([ \t]*)<\/head>/i.exec(html)
  if (!close) return html.replace(/<body[^>]*>/i, (b) => `${tag}\n${b}`)
  const indent = close[1] + '  '
  return html.slice(0, close.index) + `${indent}${tag}\n` + html.slice(close.index)
}

/** Updates <title> (the artboard's name on the canvas). */
export function setTitle(html: string, title: string): string {
  const safe = title.replace(/</g, '&lt;')
  if (/<title>[^<]*<\/title>/i.test(html)) return html.replace(/<title>[^<]*<\/title>/i, `<title>${safe}</title>`)
  return html.replace(/<head[^>]*>/i, (m) => `${m}\n    <title>${safe}</title>`)
}

// ---------- structure edits (context menu) ----------

/** Start of the element's line if only indentation precedes it, else the element start. */
function blockStart(html: string, start: number): number {
  let i = start
  while (i > 0 && /[ \t]/.test(html[i - 1])) i--
  return i > 0 && html[i - 1] !== '\n' ? start : i
}

export const indentAt = (html: string, start: number) => html.slice(blockStart(html, start), start)

export function reindent(src: string, from: string, to: string): string {
  return src
    .split('\n')
    .map((line, i) => (i === 0 ? line : line.startsWith(from) ? to + line.slice(from.length) : to + line.trimStart()))
    .join('\n')
}

/** Exact source of an element. */
export function getOuterHTML(html: string, selector: string): string {
  const loc = locate(html, selector).sourceCodeLocation!
  return html.slice(loc.startOffset, loc.endOffset)
}

/** Inserts `fragment` as the next sibling of the element, on its own line. */
export function insertAfter(html: string, selector: string, fragment: string): string {
  const loc = locate(html, selector).sourceCodeLocation!
  const indent = indentAt(html, loc.startOffset)
  const frag = reindent(fragment.trim(), indentAt(fragment, fragment.indexOf('<')), indent)
  return html.slice(0, loc.endOffset) + `\n${indent}${frag}` + html.slice(loc.endOffset)
}

/** Appends `fragment` as the last child of the element (e.g. "body"). */
export function appendChild(html: string, selector: string, fragment: string): string {
  const loc = locate(html, selector).sourceCodeLocation!
  if (!loc.endTag) throw new Error('Element has no closing tag in source')
  const outer = indentAt(html, loc.startOffset)
  const inner = outer + '  '
  const frag = reindent(fragment.trim(), '', inner)
  let at = loc.endTag.startOffset
  while (at > loc.startTag!.endOffset && /[ \t]/.test(html[at - 1])) at--
  const before = html.slice(0, at).replace(/\s*$/, '')
  return `${before}\n${inner}${frag}\n${outer}` + html.slice(loc.endTag.startOffset)
}

/** Replaces the whole element with `fragment`. */
export function replaceElement(html: string, selector: string, fragment: string): string {
  const loc = locate(html, selector).sourceCodeLocation!
  const indent = indentAt(html, loc.startOffset)
  const frag = reindent(fragment.trim(), indentAt(fragment, fragment.indexOf('<')), indent)
  return html.slice(0, loc.startOffset) + frag + html.slice(loc.endOffset)
}

/** Wraps the element in a new flex frame (Figma "Frame selection"). */
export function wrapElement(html: string, selector: string, name = 'Frame'): string {
  const loc = locate(html, selector).sourceCodeLocation!
  const indent = indentAt(html, loc.startOffset)
  const src = html.slice(loc.startOffset, loc.endOffset)
  const inner = reindent(src, indent, indent + '  ')
  const wrapped =
    `<div layer-name="${name}" style="display: flex; flex-direction: column;">\n` +
    `${indent}  ${inner}\n${indent}</div>`
  return html.slice(0, loc.startOffset) + wrapped + html.slice(loc.endOffset)
}

/** Replaces the element with its children (Figma "Ungroup"). */
export function unwrapElement(html: string, selector: string): string {
  const el = locate(html, selector)
  const loc = el.sourceCodeLocation!
  if (!loc.startTag || !loc.endTag) throw new Error('Element has no closing tag in source')
  const indent = indentAt(html, loc.startOffset)
  const inner = html.slice(loc.startTag.endOffset, loc.endTag.startOffset).trim()
  const firstChildIndent = /\n([ \t]*)\S/.exec(html.slice(loc.startTag.endOffset, loc.endTag.startOffset))?.[1] ?? indent
  return html.slice(0, loc.startOffset) + reindent(inner, firstChildIndent, indent) + html.slice(loc.endOffset)
}

/** Changes the element's tag name (div → button, …), keeping its attributes and contents. */
export function retagElement(html: string, selector: string, tag: string): string {
  const t = tag.trim().toLowerCase()
  if (!/^[a-z][a-z0-9-]*$/.test(t)) throw new Error(`Not a tag name: ${tag}`)
  const el = locate(html, selector)
  const loc = el.sourceCodeLocation!
  if (el.tagName === t) return html
  const start = loc.startTag!
  let out = html
  // The end tag first: renaming the start tag would shift its offsets.
  if (loc.endTag) {
    const end = loc.endTag
    out = out.slice(0, end.startOffset + 2) + t + out.slice(end.startOffset + 2 + el.tagName.length)
  }
  return out.slice(0, start.startOffset + 1) + t + out.slice(start.startOffset + 1 + el.tagName.length)
}

export type MoveTo = 'front' | 'back' | 'forward' | 'backward'

/**
 * Reorders the element among its element siblings (DOM order = paint order; "front" = last).
 * Returns the new html and the element's new 1-based index.
 */
export function moveElement(html: string, selector: string, to: MoveTo): { html: string; index: number } {
  const el = locate(html, selector)
  const parent = el.parentNode as Element
  const sibs: Element[] = parent.childNodes.filter(isElement).filter((c: Element) => c.sourceCodeLocation)
  const i = sibs.indexOf(el)
  const target = to === 'front' ? sibs.length - 1 : to === 'back' ? 0 : to === 'forward' ? Math.min(sibs.length - 1, i + 1) : Math.max(0, i - 1)
  if (target === i) return { html, index: i + 1 }
  // Each sibling is a "block" (its line incl. indentation); gaps between blocks stay put.
  const ranges = sibs.map((s) => {
    const l = s.sourceCodeLocation!
    return [blockStart(html, l.startOffset), l.endOffset] as const
  })
  const blocks = ranges.map(([a, b]) => html.slice(a, b))
  const order = blocks.map((_, k) => k)
  order.splice(i, 1)
  order.splice(target, 0, i)
  let out = html.slice(0, ranges[0][0])
  order.forEach((k, pos) => {
    out += blocks[k]
    if (pos < ranges.length - 1) out += html.slice(ranges[pos][1], ranges[pos + 1][0])
  })
  out += html.slice(ranges[ranges.length - 1][1])
  return { html: out, index: target + 1 }
}

// ---------- move anywhere / insert at a position (drag & drop, insert tools) ----------

const elementKids = (parent: Element): Element[] =>
  parent.childNodes.filter(isElement).filter((c: Element) => c.sourceCodeLocation)

const lastStepIndex = (selector: string) => Number(/:nth-child\((\d+)\)$/.exec(selector)?.[1] ?? 0)

/**
 * Where to insert a new child of `parent` so it becomes child number `index` (0-based,
 * counting element children except `skip`). Returns the offset, its indentation, and
 * whether it starts its own line.
 */
function insertionPoint(html: string, parent: Element, index: number, skip?: Element) {
  const kids = elementKids(parent).filter((k) => k !== skip)
  const ploc = parent.sourceCodeLocation!
  if (index < kids.length) {
    const start = kids[index].sourceCodeLocation!.startOffset
    const bs = blockStart(html, start)
    return { offset: bs, indent: html.slice(bs, start), ownLine: bs < start || html[bs - 1] === '\n' }
  }
  if (!ploc.endTag) throw new Error('Container has no closing tag in source')
  const last = kids[kids.length - 1]
  const indent = last ? indentAt(html, last.sourceCodeLocation!.startOffset) : indentAt(html, ploc.startOffset) + '  '
  return { offset: ploc.endTag.startOffset, indent, ownLine: false, append: true }
}

function insertFragment(html: string, at: ReturnType<typeof insertionPoint>, fragment: string, fromIndent: string) {
  const frag = reindent(fragment.trim(), fromIndent, at.indent)
  if ('append' in at && at.append) {
    // Before the closing tag: keep the tag on its own line.
    let end = at.offset
    while (end > 0 && /[ \t]/.test(html[end - 1])) end--
    const closeIndent = html.slice(end, at.offset)
    const before = html.slice(0, end).replace(/\s*$/, '')
    return { html: `${before}\n${at.indent}${frag}\n${closeIndent}` + html.slice(at.offset), start: before.length + 1 + at.indent.length }
  }
  if (at.ownLine) return { html: html.slice(0, at.offset) + `${at.indent}${frag}\n` + html.slice(at.offset), start: at.offset + at.indent.length }
  return { html: html.slice(0, at.offset) + frag + html.slice(at.offset), start: at.offset }
}

/** Inserts `fragment` as child number `index` (0-based) of `parentSelector`. Returns its selector. */
export function insertAt(html: string, parentSelector: string, index: number, fragment: string): { html: string; selector: string } {
  const parent = locate(html, parentSelector)
  const at = insertionPoint(html, parent, Math.max(0, index))
  const out = insertFragment(html, at, fragment, indentAt(fragment, fragment.indexOf('<')))
  const kids = elementKids(parent).length
  const tag = /^<([a-z0-9-]+)/i.exec(fragment.trim())![1].toLowerCase()
  return { html: out.html, selector: `${parentSelector} > ${tag}:nth-child(${Math.min(index, kids) + 1})` }
}

/**
 * Moves an element to child number `index` (0-based, not counting itself) of another (or the
 * same) parent. Returns the new html and the element's new selector.
 */
export function moveElementTo(html: string, selector: string, parentSelector: string, index: number): { html: string; selector: string } {
  const el = locate(html, selector)
  const parent = locate(html, parentSelector)
  const eloc = el.sourceCodeLocation!
  const ploc = parent.sourceCodeLocation!
  if (ploc.startOffset >= eloc.startOffset && ploc.endOffset <= eloc.endOffset) {
    throw new Error("Can't move a layer into itself")
  }
  const kids = elementKids(parent).filter((k) => k.sourceCodeLocation!.startOffset !== eloc.startOffset)
  index = Math.max(0, Math.min(index, kids.length))
  const at = insertionPoint(html, parent, index, kids.length === elementKids(parent).length ? undefined : elementKids(parent).find((k) => k.sourceCodeLocation!.startOffset === eloc.startOffset))
  const fragment = html.slice(eloc.startOffset, eloc.endOffset)
  const fromIndent = indentAt(html, eloc.startOffset)
  // Removal range: the element's own line(s), including the newline before it.
  let rs = blockStart(html, eloc.startOffset)
  if (rs < eloc.startOffset || (rs > 0 && html[rs - 1] === '\n')) rs = rs > 0 && html[rs - 1] === '\n' ? rs - 1 : rs
  const re = eloc.endOffset
  if (at.offset > rs && at.offset < re) throw new Error("Can't move a layer into itself")
  // Insert first (if it is after the removal range the removal offsets stay valid).
  let out: string
  if (at.offset >= re) {
    out = insertFragment(html, at, fragment, fromIndent).html
    out = out.slice(0, rs) + out.slice(re)
  } else {
    const removed = html.slice(0, rs) + html.slice(re)
    out = insertFragment(removed, at, fragment, fromIndent).html
  }
  // New selector: the parent path shifts if the element was an earlier sibling of one of its steps.
  const elSteps = selector.split(' > ')
  const pSteps = parentSelector.split(' > ')
  const depth = elSteps.length - 1
  if (pSteps.length > depth && elSteps.slice(0, depth).join(' > ') === pSteps.slice(0, depth).join(' > ')) {
    const own = lastStepIndex(selector)
    const step = pSteps[depth]
    const n = Number(/:nth-child\((\d+)\)$/.exec(step)?.[1] ?? 0)
    if (n > own) pSteps[depth] = step.replace(/:nth-child\(\d+\)$/, `:nth-child(${n - 1})`)
  }
  return { html: out, selector: `${pSteps.join(' > ')} > ${el.tagName}:nth-child(${index + 1})` }
}
