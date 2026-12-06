import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import { parse, parseFragment } from 'parse5'
import type { DefaultTreeAdapterMap } from 'parse5'
import type { ComponentInfo } from '../shared/types'
import { indentAt, locate, parseStyle, reindent, serializeStyle, stripNodeIds } from './patch'

/**
 * Components (#8). A main component is `components/<name>.html`: a frame-like document whose
 * first <body> element is the component. An instance is a copy of that element in any frame,
 * marked `data-component="<name>"`. When a main changes, every instance is rebuilt from it,
 * keeping what belongs to the instance:
 * - on the instance root: its placement (position, left/top, flex sizing, …), layer name, lock,
 *   prototype link and id;
 * - anywhere inside: what `data-override` lists — `text` (inner HTML), `style:<prop>` (one
 *   inline style property, `style:*` = all) and `attr:<name>` (an attribute such as src).
 * In-app edits inside an instance add those tokens automatically (see markOverride); the agent
 * adds `data-override="text"` itself. An empty `<div data-component="card"></div>` is filled in.
 */

type Element = DefaultTreeAdapterMap['element']
type Node = DefaultTreeAdapterMap['node']
const isElement = (n: Node): n is Element => 'tagName' in n
const kids = (el: { childNodes: Node[] }): Element[] => el.childNodes.filter(isElement).filter((c) => !!c.sourceCodeLocation)
const attr = (el: Element, name: string) => el.attrs.find((a) => a.name === name)?.value

/** Instance-root style properties that belong to the instance (where it sits), never synced. */
export const PLACEMENT = new Set([
  'position', 'left', 'top', 'right', 'bottom', 'inset', 'z-index', 'margin', 'margin-top', 'margin-right',
  'margin-bottom', 'margin-left', 'flex', 'flex-grow', 'flex-shrink', 'flex-basis', 'align-self', 'justify-self',
  'order', 'rotate', 'translate', 'grid-area', 'grid-column', 'grid-row'
])
/** Instance-root attributes kept from the instance. */
/** Prototype attributes (#9, #24): instance-specific, like the link itself */
const PROTOTYPE_ATTRS = ['data-link', 'data-transition', 'data-trigger', 'data-delay', 'data-open', 'data-position', 'data-direction', 'data-duration', 'data-easing', 'data-fixed']
const ROOT_ATTRS = ['layer-name', 'data-locked', ...PROTOTYPE_ATTRS, 'data-override', 'id']

export const COMPONENTS_DIR = 'components'
export const isComponentFile = (rel: string) => /^components\/[^/]+\.html?$/i.test(rel)
export const componentName = (rel: string) => basename(rel).replace(/\.html?$/i, '')
/** Folders between the project root and a file: design/a.html = 1, design/page/a.html = 2. */
const depthOf = (rel: string) => rel.split('/').length - 1

const escapeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
const startTag = (el: Element, attrs: { name: string; value: string }[]) =>
  `<${el.tagName}${attrs.map((a) => (a.value === '' && a.name !== 'style' ? ` ${a.name}` : ` ${a.name}="${escapeAttr(a.value)}"`)).join('')}>`

export const overrideTokens = (v: string | undefined) => new Set((v ?? '').split(/\s+/).filter(Boolean))

/**
 * Moves relative links (src, href, url()) from a file `from` folders deep to one `to` folders
 * deep, so ../assets/x.png keeps pointing at the same file.
 */
export function rebaseLinks(html: string, from: number, to: number): string {
  if (from === to) return html
  const fix = (ups: string) => {
    const k = ups.length / 3
    return k >= from ? '../'.repeat(k - from + to) : ups
  }
  return html
    .replace(/(\s(?:src|href)=["'])((?:\.\.\/)+)/gi, (_m, a, ups) => a + fix(ups))
    .replace(/(url\(\s*["']?)((?:\.\.\/)+)/gi, (_m, a, ups) => a + fix(ups))
}

/**
 * An element's source without its own indentation: a multi-line element's closing line holds the
 * indent it had in its file; that much is removed from every following line.
 */
export function dedent(src: string): string {
  const lines = src.trim().split('\n')
  if (lines.length < 2) return src.trim()
  const base = /^[ \t]*/.exec(lines[lines.length - 1])![0]
  return lines.map((l, i) => (i && l.startsWith(base) ? l.slice(base.length) : l)).join('\n')
}

/** The component element of a main component file (first element in <body>), dedented. */
export function mainElement(html: string): string | null {
  const body = findBody(parse(html, { sourceCodeLocationInfo: true }) as unknown as Node)
  const first = body ? kids(body)[0] : undefined
  const loc = first?.sourceCodeLocation
  return loc ? dedent(html.slice(loc.startOffset, loc.endOffset)) : null
}
function findBody(n: Node): Element | null {
  if (isElement(n) && n.tagName === 'body') return n
  for (const c of ('childNodes' in n ? n.childNodes : []) as Node[]) {
    const b = findBody(c)
    if (b) return b
  }
  return null
}

/**
 * The instance markup for `name`: the main element rebuilt with the old instance's placement and
 * overrides (or a fresh instance when `old` is null), with links rebased for a file `depth` deep.
 */
export function buildInstance(main: string, name: string, old: string | null, depth: number): string {
  // Node ids belong to the main's layers; instances are copies, so they don't carry them (an
  // instance keeps only ids given to its own layers, see merge).
  const src = rebaseLinks(stripNodeIds(main.trim()), 1, depth)
  const nf = parseFragment(src, { sourceCodeLocationInfo: true })
  const nroot = kids(nf as unknown as Element)[0]
  if (!nroot) return src
  const oroot = old ? kids(parseFragment(old.trim(), { sourceCodeLocationInfo: true }) as unknown as Element)[0] : undefined
  const oldSrc = old?.trim() ?? ''
  const edits: { start: number; end: number; text: string }[] = []

  /** New attributes for `n` given its old counterpart `o` (null for the root of a fresh instance). */
  const merge = (n: Element, o: Element | undefined, root: boolean) => {
    const tokens = overrideTokens(o && attr(o, 'data-override'))
    const attrs = n.attrs.filter((a) => a.name !== 'data-override' && a.name !== 'data-component').map((a) => ({ ...a }))
    const setA = (name: string, value: string | undefined) => {
      const i = attrs.findIndex((a) => a.name === name)
      if (value === undefined) {
        if (i !== -1) attrs.splice(i, 1)
      } else if (i !== -1) attrs[i].value = value
      else attrs.push({ name, value })
    }
    if (o) {
      for (const t of tokens) if (t.startsWith('attr:')) setA(t.slice(5), attr(o, t.slice(5)))
      if (root) for (const a of ROOT_ATTRS) if (attr(o, a) !== undefined) setA(a, attr(o, a))
      // A node id given to this instance's layer (Ask, Copy) stays when the instance is rebuilt.
      if (attr(o, 'data-node') !== undefined) setA('data-node', attr(o, 'data-node'))
      if (!root && tokens.size) setA('data-override', attr(o, 'data-override'))
      // Style: the main's, with the instance's own properties on top.
      const ostyle = parseStyle(attr(o, 'style') ?? '')
      const keep = tokens.has('style:*')
        ? ostyle
        : ostyle.filter(([p]) => (root && PLACEMENT.has(p)) || tokens.has(`style:${p}`))
      if (keep.length || [...tokens].some((t) => t.startsWith('style:'))) {
        const nstyle = tokens.has('style:*') ? [] : parseStyle(attr(n, 'style') ?? '')
        for (const [p, v] of keep) {
          const i = nstyle.findIndex(([q]) => q === p)
          if (i !== -1) nstyle[i] = [p, v]
          else nstyle.push([p, v])
        }
        // Overridden properties that the instance removed stay removed.
        for (const t of tokens) {
          const p = t.startsWith('style:') ? t.slice(6) : ''
          const i = nstyle.findIndex(([q]) => q === p)
          if (p && p !== '*' && i !== -1 && !ostyle.some(([q]) => q === p)) nstyle.splice(i, 1)
        }
        setA('style', nstyle.length ? serializeStyle(nstyle).replace(/"/g, "'") : undefined)
      }
      if (attr(o, 'data-display') !== undefined && tokens.has('style:display')) setA('data-display', attr(o, 'data-display'))
    }
    if (root) {
      // data-component first, so the instance is easy to spot in the source.
      attrs.unshift({ name: 'data-component', value: name })
      if (!attrs.some((a) => a.name === 'layer-name')) attrs.splice(1, 0, { name: 'layer-name', value: name })
    }
    // Keep the instance's own attribute order, so a sync that changes nothing rewrites nothing.
    if (o) {
      const rank = (a: { name: string }) => {
        const i = o.attrs.findIndex((x) => x.name === a.name)
        return i === -1 ? Infinity : i
      }
      const order = attrs.map((a, i) => ({ a, i }))
      order.sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i)
      attrs.splice(0, attrs.length, ...order.map((x) => x.a))
    }
    const before = n.attrs.map((a) => `${a.name}=${a.value}`).join('\n')
    const after = attrs.map((a) => `${a.name}=${a.value}`).join('\n')
    if (before !== after || root) {
      const loc = n.sourceCodeLocation!.startTag!
      const selfClosing = src.slice(loc.endOffset - 2, loc.endOffset) === '/>'
      edits.push({ start: loc.startOffset, end: loc.endOffset, text: selfClosing ? startTag(n, attrs).replace(/>$/, ' />') : startTag(n, attrs) })
    }
    if (o && tokens.has('text') && n.sourceCodeLocation?.endTag && o.sourceCodeLocation?.endTag) {
      const ol = o.sourceCodeLocation
      const nl = n.sourceCodeLocation
      edits.push({ start: nl.startTag!.endOffset, end: nl.endTag!.startOffset, text: oldSrc.slice(ol.startTag!.endOffset, ol.endTag!.startOffset) })
      return false // its children came from the instance
    }
    return true
  }

  const walk = (n: Element, o: Element | undefined, root: boolean) => {
    if (!merge(n, o, root)) return
    const nk = kids(n)
    const ok = o ? kids(o) : []
    nk.forEach((c, i) => walk(c, ok[i] && ok[i].tagName === c.tagName ? ok[i] : undefined, false))
  }
  walk(nroot, oroot, true)

  let out = src
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end)
  return out
}

/** Outermost instances in a document (nested ones are rebuilt with their outer instance). */
function instancesIn(html: string): Element[] {
  if (!html.includes('data-component')) return []
  const out: Element[] = []
  const visit = (el: Element) => {
    for (const c of kids(el)) {
      if (attr(c, 'data-component')) out.push(c)
      else visit(c)
    }
  }
  const body = findBody(parse(html, { sourceCodeLocationInfo: true }) as unknown as Node)
  if (body) visit(body)
  return out
}

export interface SyncOptions {
  /** Only instances of these components */
  only?: Set<string>
  /** Only fill in empty instances (placeholders the agent wrote) */
  onlyEmpty?: boolean
}

/** Rebuilds the instances in one file's html. `mains` maps component name → main element source. */
export function syncHtml(html: string, file: string, mains: Map<string, string>, opts: SyncOptions = {}): string {
  const self = isComponentFile(file) ? componentName(file) : null
  const found = instancesIn(html).filter((el) => {
    const name = attr(el, 'data-component')!
    if (!mains.has(name) || name === self) return false
    if (opts.only && !opts.only.has(name)) return false
    if (opts.onlyEmpty) {
      const loc = el.sourceCodeLocation!
      const inner = loc.startTag && loc.endTag ? html.slice(loc.startTag.endOffset, loc.endTag.startOffset) : ''
      return !inner.trim()
    }
    return true
  })
  let out = html
  for (const el of found.sort((a, b) => b.sourceCodeLocation!.startOffset - a.sourceCodeLocation!.startOffset)) {
    const loc = el.sourceCodeLocation!
    const old = html.slice(loc.startOffset, loc.endOffset)
    const indent = indentAt(html, loc.startOffset)
    const built = buildInstance(dedent(mains.get(attr(el, 'data-component')!)!), attr(el, 'data-component')!, old, depthOf(file))
    const text = reindent(built, '', indent)
    if (text !== old) out = out.slice(0, loc.startOffset) + text + out.slice(loc.endOffset)
  }
  return out
}

// ---------- project-level ----------

async function htmlFiles(dir: string): Promise<string[]> {
  return (await fs.readdir(dir).catch(() => [] as string[])).filter((f) => /\.html?$/i.test(f))
}

/** Every frame and main component file (project-relative). */
export async function allSourceFiles(root: string): Promise<string[]> {
  const out = (await htmlFiles(join(root, COMPONENTS_DIR))).map((f) => `${COMPONENTS_DIR}/${f}`)
  const design = join(root, 'design')
  out.push(...(await htmlFiles(design)).map((f) => `design/${f}`))
  for (const e of await fs.readdir(design, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory() && !e.name.startsWith('.')) out.push(...(await htmlFiles(join(design, e.name))).map((f) => `design/${e.name}/${f}`))
  }
  return out
}

/** Main element of every component, by name. */
export async function readMains(root: string): Promise<Map<string, string>> {
  const mains = new Map<string, string>()
  for (const f of await htmlFiles(join(root, COMPONENTS_DIR))) {
    const el = mainElement(await fs.readFile(join(root, COMPONENTS_DIR, f), 'utf8').catch(() => ''))
    if (el) mains.set(componentName(f), el)
  }
  return mains
}

/**
 * Computes instance updates across the project (nothing is written). Components that use other
 * components are synced first, so a change flows through nested instances in one pass.
 * `override` supplies file contents that aren't on disk yet (an edit being applied).
 */
export async function planSync(root: string, opts: SyncOptions & { files?: string[]; override?: Map<string, string> } = {}) {
  const files = opts.files ?? (await allSourceFiles(root))
  const read = async (f: string) => opts.override?.get(f) ?? (await fs.readFile(join(root, f), 'utf8').catch(() => null))
  const mains = await readMains(root)
  for (const [f, html] of opts.override ?? []) {
    if (isComponentFile(f)) {
      const el = mainElement(html)
      if (el) mains.set(componentName(f), el)
    }
  }
  const changes = new Map<string, { before: string; after: string }>()
  // Components first (a few rounds for nesting), then frames.
  const comps = files.filter(isComponentFile)
  let only = opts.only ? new Set(opts.only) : undefined
  for (let round = 0; round < 4 && comps.length; round++) {
    const touched = new Set<string>()
    for (const f of comps) {
      const before = changes.get(f)?.after ?? (await read(f))
      if (before === null) continue
      const after = syncHtml(before, f, mains, { ...opts, only })
      if (after !== before) {
        changes.set(f, { before: changes.get(f)?.before ?? before, after })
        const el = mainElement(after)
        if (el) mains.set(componentName(f), el)
        touched.add(componentName(f))
      }
    }
    if (!touched.size) break
    if (only) for (const t of touched) only.add(t)
  }
  for (const f of files.filter((x) => !isComponentFile(x))) {
    const before = await read(f)
    if (before === null) continue
    const after = syncHtml(before, f, mains, { ...opts, only })
    if (after !== before) changes.set(f, { before, after })
  }
  return changes
}

/** Lists the components with their size and instance count. */
export async function listComponents(root: string): Promise<ComponentInfo[]> {
  const files = await htmlFiles(join(root, COMPONENTS_DIR))
  const sources = await allSourceFiles(root)
  const counts = new Map<string, number>()
  for (const f of sources) {
    const html = await fs.readFile(join(root, f), 'utf8').catch(() => '')
    for (const m of html.matchAll(/\bdata-component=["']([^"']+)["']/g)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1)
  }
  const out: ComponentInfo[] = []
  for (const f of files.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
    const p = join(root, COMPONENTS_DIR, f)
    const [st, html] = await Promise.all([fs.stat(p).catch(() => null), fs.readFile(p, 'utf8').catch(() => '')])
    const size = /<meta\b[^>]*\bname=["']artboard["'][^>]*\bcontent=["']\s*(\d+)\s*[x×]\s*(\d+)/i.exec(html)
    out.push({
      name: componentName(f),
      title: /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() || componentName(f),
      file: `${COMPONENTS_DIR}/${f}`,
      width: size ? Number(size[1]) : 320,
      height: size ? Number(size[2]) : 200,
      version: String(Math.round(st?.mtimeMs ?? 0)),
      instances: counts.get(componentName(f)) ?? 0
    })
  }
  return out
}

export const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'component'

/** The source of a main component file around `element` (already rebased to components/). */
export function componentDocument(title: string, element: string, width: number, height: number): string {
  const body = reindent(dedent(element), '', '    ')
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="artboard" content="${Math.max(1, Math.round(width))}x${Math.max(1, Math.round(height))}" />
    <title>${title.replace(/</g, '&lt;')}</title>
    <link rel="stylesheet" href="../tokens.css" />
  </head>
  <body>
    ${body}
  </body>
</html>
`
}

/** Strips instance-only parts (placement, data-component, overrides, lock, links) from an element's root tag. */
export function asMainElement(element: string): string {
  const f = parseFragment(element.trim(), { sourceCodeLocationInfo: true })
  const el = kids(f as unknown as Element)[0]
  if (!el) return element
  const style = parseStyle(attr(el, 'style') ?? '').filter(([p]) => !PLACEMENT.has(p))
  const attrs = el.attrs
    .filter((a) => !['data-component', 'data-override', 'data-locked', ...PROTOTYPE_ATTRS, 'style'].includes(a.name))
    .map((a) => ({ ...a }))
  if (style.length) attrs.push({ name: 'style', value: serializeStyle(style).replace(/"/g, "'") })
  const loc = el.sourceCodeLocation!.startTag!
  const src = element.trim()
  return src.slice(0, loc.startOffset) + startTag(el, attrs) + src.slice(loc.endOffset)
}

/** Unique component name for a title (components/<name>.html must not exist). */
export async function freeName(root: string, title: string): Promise<string> {
  const base = slugify(title)
  const taken = new Set((await htmlFiles(join(root, COMPONENTS_DIR))).map(componentName))
  let name = base
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`
  return name
}

/**
 * In-app edit inside an instance: records what the edit overrode on the element at `selector`
 * (data-override tokens) so the next sync from the main keeps it. Root placement is implicit.
 */
export function markOverride(html: string, selector: string, tokens: string[]): string {
  let el: Element
  try {
    el = locate(html, selector)
  } catch {
    return html
  }
  let inst: Element | null = null
  for (let e: Element | null = el; e && e.tagName !== 'body'; e = (e.parentNode as Element) ?? null) {
    if (isElement(e as Node) && attr(e, 'data-component')) {
      inst = e
      break
    }
  }
  if (!inst) return html
  const root = inst === el
  const want = tokens.filter((t) => {
    if (!root) return true
    if (t.startsWith('style:')) return !PLACEMENT.has(t.slice(6))
    if (t.startsWith('attr:')) return !ROOT_ATTRS.includes(t.slice(5))
    return true
  })
  if (!want.length) return html
  const cur = overrideTokens(attr(el, 'data-override'))
  const next = new Set([...cur, ...want])
  if (next.size === cur.size) return html
  // Rewrite only the data-override attribute.
  const loc = el.sourceCodeLocation!
  const value = [...next].join(' ')
  const a = loc.attrs?.['data-override']
  if (a) return html.slice(0, a.startOffset) + `data-override="${escapeAttr(value)}"` + html.slice(a.endOffset)
  const at = loc.startTag!.startOffset + 1 + el.tagName.length
  return html.slice(0, at) + ` data-override="${escapeAttr(value)}"` + html.slice(at)
}

/** Override tokens for an edit op (what it changes on its element). */
export function tokensFor(op: { kind: string; changes?: Record<string, unknown>; name?: string }): string[] {
  if (op.kind === 'style') return Object.keys(op.changes ?? {}).map((p) => `style:${p.toLowerCase()}`)
  if (op.kind === 'text') return ['text']
  if (op.kind === 'attr') {
    if (!op.name || ['layer-name', 'data-override', 'data-component'].includes(op.name)) return []
    return op.name === 'style' ? ['style:*'] : [`attr:${op.name}`]
  }
  return []
}

export { depthOf }
