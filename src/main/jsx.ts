import { stripNodeIds } from './patch'
import { parseFragment } from 'parse5'
import type { DefaultTreeAdapterMap } from 'parse5'
import { parseStyle } from './patch'

/**
 * Design HTML → a React component, deterministically (no agent): inline styles become style
 * objects (or Tailwind classes), attributes get their JSX names, tokens stay CSS variables.
 */

type Node = DefaultTreeAdapterMap['node']
type Element = DefaultTreeAdapterMap['element']
type TextNode = DefaultTreeAdapterMap['textNode']

const isElement = (n: Node): n is Element => 'tagName' in n
const isText = (n: Node): n is TextNode => n.nodeName === '#text'

const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/
const SKIP_TAGS = /^(script|style|template|noscript)$/
/** App-only attributes that don't belong in code. */
const SKIP_ATTRS = /^(layer-name|data-locked|data-display|contenteditable)$|^on/i
const ATTR_NAMES: Record<string, string> = {
  class: 'className',
  for: 'htmlFor',
  tabindex: 'tabIndex',
  readonly: 'readOnly',
  maxlength: 'maxLength',
  minlength: 'minLength',
  colspan: 'colSpan',
  rowspan: 'rowSpan',
  srcset: 'srcSet',
  crossorigin: 'crossOrigin',
  autoplay: 'autoPlay',
  playsinline: 'playsInline',
  autocomplete: 'autoComplete',
  autofocus: 'autoFocus',
  enterkeyhint: 'enterKeyHint',
  referrerpolicy: 'referrerPolicy',
  'xlink:href': 'xlinkHref',
  'xml:space': 'xmlSpace',
  'xmlns:xlink': 'xmlnsXlink'
}

const camel = (s: string) => s.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())
const attrName = (name: string) =>
  ATTR_NAMES[name] ?? (/^(data|aria)-/.test(name) ? name : name.includes('-') || name.includes(':') ? camel(name.replace(':', '-')) : name)

/** "Hero section" → "HeroSection" (a valid component name). */
export function componentName(name: string | undefined, fallback = 'Component') {
  const words = (name ?? '').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  const n = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('')
  return n && /^[A-Za-z]/.test(n) ? n : fallback
}

// ---------- styles ----------

function styleObject(style: string): string {
  const entries = parseStyle(style).map(([p, v]) => {
    const key = p.startsWith('--') ? `'${p}'` : p.startsWith('-') ? camel(p.slice(1)).replace(/^./, (c) => c.toUpperCase()) : camel(p)
    return `${key}: ${JSON.stringify(v)}`
  })
  return `{{ ${entries.join(', ')} }}`
}

const KEYWORDS: Record<string, Record<string, string>> = {
  display: { flex: 'flex', 'inline-flex': 'inline-flex', block: 'block', 'inline-block': 'inline-block', inline: 'inline', grid: 'grid', none: 'hidden', contents: 'contents' },
  'flex-direction': { row: 'flex-row', column: 'flex-col', 'row-reverse': 'flex-row-reverse', 'column-reverse': 'flex-col-reverse' },
  'flex-wrap': { wrap: 'flex-wrap', nowrap: 'flex-nowrap', 'wrap-reverse': 'flex-wrap-reverse' },
  'justify-content': { 'flex-start': 'justify-start', start: 'justify-start', center: 'justify-center', 'flex-end': 'justify-end', end: 'justify-end', 'space-between': 'justify-between', 'space-around': 'justify-around', 'space-evenly': 'justify-evenly', stretch: 'justify-stretch' },
  'align-items': { 'flex-start': 'items-start', start: 'items-start', center: 'items-center', 'flex-end': 'items-end', end: 'items-end', stretch: 'items-stretch', baseline: 'items-baseline' },
  'align-self': { auto: 'self-auto', 'flex-start': 'self-start', start: 'self-start', center: 'self-center', 'flex-end': 'self-end', end: 'self-end', stretch: 'self-stretch', baseline: 'self-baseline' },
  'align-content': { center: 'content-center', 'flex-start': 'content-start', 'flex-end': 'content-end', 'space-between': 'content-between' },
  position: { absolute: 'absolute', relative: 'relative', fixed: 'fixed', sticky: 'sticky', static: 'static' },
  overflow: { hidden: 'overflow-hidden', auto: 'overflow-auto', scroll: 'overflow-scroll', visible: 'overflow-visible', clip: 'overflow-clip' },
  'text-align': { left: 'text-left', center: 'text-center', right: 'text-right', justify: 'text-justify', start: 'text-start', end: 'text-end' },
  'flex-grow': { '1': 'grow', '0': 'grow-0' },
  'flex-shrink': { '1': 'shrink', '0': 'shrink-0' },
  flex: { '1': 'flex-1', none: 'flex-none', auto: 'flex-auto' },
  'box-sizing': { 'border-box': 'box-border', 'content-box': 'box-content' },
  'font-style': { italic: 'italic', normal: 'not-italic' },
  'white-space': { nowrap: 'whitespace-nowrap', normal: 'whitespace-normal', pre: 'whitespace-pre', 'pre-wrap': 'whitespace-pre-wrap' },
  'text-transform': { uppercase: 'uppercase', lowercase: 'lowercase', capitalize: 'capitalize', none: 'normal-case' },
  'object-fit': { cover: 'object-cover', contain: 'object-contain', fill: 'object-fill', none: 'object-none' },
  'pointer-events': { none: 'pointer-events-none', auto: 'pointer-events-auto' },
  cursor: { pointer: 'cursor-pointer', default: 'cursor-default' },
  'text-decoration': { underline: 'underline', none: 'no-underline', 'line-through': 'line-through' },
  'mix-blend-mode': { multiply: 'mix-blend-multiply', screen: 'mix-blend-screen', overlay: 'mix-blend-overlay' }
}

/** Prefix for `prefix-[value]` when the value is a plain literal (not a var()). */
const VALUE_PREFIX: Record<string, string> = {
  gap: 'gap', 'row-gap': 'gap-y', 'column-gap': 'gap-x',
  padding: 'p', 'padding-top': 'pt', 'padding-right': 'pr', 'padding-bottom': 'pb', 'padding-left': 'pl',
  margin: 'm', 'margin-top': 'mt', 'margin-right': 'mr', 'margin-bottom': 'mb', 'margin-left': 'ml',
  width: 'w', height: 'h', 'min-width': 'min-w', 'max-width': 'max-w', 'min-height': 'min-h', 'max-height': 'max-h',
  top: 'top', right: 'right', bottom: 'bottom', left: 'left', inset: 'inset', 'z-index': 'z', opacity: 'opacity',
  'border-radius': 'rounded', 'border-top-left-radius': 'rounded-tl', 'border-top-right-radius': 'rounded-tr',
  'border-bottom-right-radius': 'rounded-br', 'border-bottom-left-radius': 'rounded-bl',
  'font-size': 'text', 'font-weight': 'font', 'line-height': 'leading', 'letter-spacing': 'tracking',
  color: 'text', 'background-color': 'bg', 'flex-basis': 'basis', 'aspect-ratio': 'aspect', rotate: 'rotate',
  'border-width': 'border', 'border-color': 'border'
}

const twValue = (v: string) => v.trim().replace(/_/g, '\\_').replace(/\s+/g, '_')

/** Inline style → Tailwind classes; anything without a utility becomes an arbitrary property. */
export function tailwindClasses(style: string): string[] {
  const out: string[] = []
  for (const [p, raw] of parseStyle(style)) {
    const v = raw.trim()
    const kw = KEYWORDS[p]?.[v.toLowerCase()]
    if (kw) {
      out.push(kw)
      continue
    }
    if (p === 'width' && v === '100%') out.push('w-full')
    else if (p === 'height' && v === '100%') out.push('h-full')
    else if (p === 'width' && v === 'fit-content') out.push('w-fit')
    else if (p === 'height' && v === 'fit-content') out.push('h-fit')
    else if (VALUE_PREFIX[p] && !/var\(|calc\(|url\(/.test(v)) out.push(`${VALUE_PREFIX[p]}-[${twValue(v)}]`)
    else out.push(`[${p}:${twValue(v)}]`)
  }
  return out
}

// ---------- JSX ----------

const escText = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[{}]/g, (c) => `{'${c}'}`)

function attrs(el: Element, tailwind: boolean): string {
  const parts: string[] = []
  let classes = el.attrs.find((a) => a.name === 'class')?.value.split(/\s+/).filter(Boolean) ?? []
  for (const a of el.attrs) {
    if (SKIP_ATTRS.test(a.name) || a.name === 'class') continue
    if (a.name === 'style') {
      if (tailwind) classes = [...classes, ...tailwindClasses(a.value)]
      else if (a.value.trim()) parts.push(`style=${styleObject(a.value)}`)
      continue
    }
    const name = attrName(a.name)
    if (a.value === '' && !/^(alt|value|placeholder)$/.test(a.name)) parts.push(name)
    else if (/["&{}\\]/.test(a.value)) parts.push(`${name}={${JSON.stringify(a.value)}}`)
    else parts.push(`${name}="${a.value}"`)
  }
  if (classes.length) parts.unshift(`className="${classes.join(' ')}"`)
  return parts.length ? ' ' + parts.join(' ') : ''
}

/** Children that matter: elements and text (whitespace-only text kept as one space between inline content). */
function render(node: Node, indent: string, tailwind: boolean, compact = false): string {
  if (isText(node)) return escText(node.value.replace(/\s+/g, ' '))
  if (node.nodeName === '#comment') return ''
  if (!isElement(node) || SKIP_TAGS.test(node.tagName)) return ''
  const tag = node.tagName
  const open = `<${tag}${attrs(node, tailwind)}`
  const kids = ('content' in node ? [] : node.childNodes).filter((c) => !(c.nodeName === '#comment'))
  const meaningful = kids.filter((c) => !(isText(c) && !c.value.trim()))
  if (VOID.test(tag) || !meaningful.length) return `${open} />`
  // Text inside: keep everything on one line so spaces between words and tags survive.
  if (kids.some((c) => isText(c) && c.value.trim())) {
    const inner = kids.map((c) => render(c, '', tailwind, true)).join('').trim()
    return `${open}>${inner}</${tag}>`
  }
  if (compact) return `${open}>${meaningful.map((c) => render(c, '', tailwind, true)).join('')}</${tag}>`
  const inner = meaningful.map((c) => `${indent}  ${render(c, indent + '  ', tailwind)}`).join('\n')
  return `${open}>\n${inner}\n${indent}</${tag}>`
}

/**
 * A React component for one element's source (or several root elements, e.g. a frame's body).
 * `name` is the component name source (usually the layer name).
 */
export function toReact(source: string, opts: { name?: string; tailwind?: boolean } = {}): string {
  const tailwind = !!opts.tailwind
  const frag = parseFragment(stripNodeIds(source))
  const roots = frag.childNodes.filter((n) => isElement(n) && !SKIP_TAGS.test(n.tagName)) as Element[]
  const first = roots[0]
  const name = componentName(opts.name ?? first?.attrs.find((a) => a.name === 'layer-name')?.value)
  let body: string
  if (roots.length === 1) body = render(roots[0], '    ', tailwind)
  else body = `<>\n${roots.map((r) => `      ${render(r, '      ', tailwind)}`).join('\n')}\n    </>`
  const notes: string[] = []
  if (/var\(--/.test(source)) notes.push('// Uses CSS variables from tokens.css: import it once in your app.')
  if (tailwind) notes.push('// Tailwind CSS v3.3+ (arbitrary values like gap-[16px] and [prop:value]).')
  if (/\ssrc=["'](?!https?:|data:)|url\(\s*['"]?(?!https?:|data:)/.test(source)) {
    notes.push('// Image paths are relative to the design file; copy the assets next to your component.')
  }
  return `${notes.length ? notes.join('\n') + '\n' : ''}export function ${name}() {\n  return (\n    ${body}\n  )\n}\n`
}
