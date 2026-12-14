import { promises as fs } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { randomBytes } from 'node:crypto'
import { parse } from 'parse5'
import type { DefaultTreeAdapterMap } from 'parse5'
import { quietEdit } from './edits'
import { carryIds, withNodeIds } from './layers'
import { locate, parseStyle, setAttribute } from './patch'

/**
 * Node ids: a short `data-node="n7k2"` on an element, added when the user hands that element to
 * the agent (Ask bar, Copy node ID). Unlike the positional selector it stays on the element when
 * the file changes around it, so the agent can find it again (grep, or `canvas node <id>`).
 * Duplicates and pastes drop the attribute (patch.stripNodeIds), and so do exports.
 *
 * In a project linked to GitHub every layer gets an id on Save version (idsForSave), so a merge
 * can pair the layers of two people's versions. Those ids are 6 characters (n + 5), so layers
 * added on two machines don't collide; local projects keep the short ids, added on use.
 */

type Element = DefaultTreeAdapterMap['element']
type Node = DefaultTreeAdapterMap['node']

export const NODE_ATTR = 'data-node'
const isElement = (n: Node): n is Element => 'tagName' in n
const attr = (el: Element, name: string) => el.attrs.find((a) => a.name === name)?.value ?? null
const kids = (n: Node): Element[] => ('childNodes' in n ? (n.childNodes as Node[]) : []).filter(isElement)

/** Design and component files of the project, relative and with forward slashes. */
export async function projectFiles(root: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      const p = join(dir, e.name)
      if (e.isDirectory()) await walk(p)
      else if (/\.html?$/i.test(e.name)) out.push(relative(root, p).split(sep).join('/'))
    }
  }
  await walk(join(root, 'design'))
  await walk(join(root, 'components'))
  return out
}

/** How many elements carry each id across the project. */
async function idCounts(root: string, files: string[]) {
  const counts = new Map<string, number>()
  for (const f of files) {
    const html = await fs.readFile(join(root, f), 'utf8').catch(() => '')
    for (const m of html.matchAll(/\sdata-node=["']([^"']+)["']/gi)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1)
  }
  return counts
}

const newId = (taken: Map<string, number>, len = 4) => {
  for (;;) {
    const id = 'n' + (parseInt(randomBytes(4).toString('hex'), 16) % 36 ** len).toString(36).padStart(len, '0')
    if (!taken.has(id)) return id
  }
}

/** Is the project linked to a remote repository (GitHub)? Read from .git/config: no git library here. */
async function isLinked(root: string) {
  const cfg = await fs.readFile(join(root, '.git', 'config'), 'utf8').catch(() => '')
  return /\[remote "origin"\]/.test(cfg)
}

/** Design and component files that get node ids on Save version. */
export const isLayerFile = (rel: string) => /^(design\/.+|components\/[^/]+)\.html?$/i.test(rel)

/**
 * Save version in a GitHub project: every layer of these files gets a node id (and a layer that
 * repeats an id gets its own). Not an undo step: undo / redo snapshots get the same ids.
 */
export async function idsForSave(root: string, files: string[]): Promise<number> {
  const all = await projectFiles(root)
  const taken = await idCounts(root, all)
  let added = 0
  for (const file of files.filter(isLayerFile)) {
    let withIds = ''
    await quietEdit(root, file, (html) => {
      withIds = withNodeIds(html, () => {
        const id = newId(taken, 5)
        taken.set(id, 1)
        added++
        return id
      })
      return withIds
    }, (html) => (withIds ? carryIds(html, withIds) : html)).catch(() => undefined)
  }
  return added
}

/**
 * The node id of each layer, giving one to layers that have none (or share theirs with a copy).
 * Writing the attribute is not an undo step.
 */
export async function ensureNodeIds(root: string, items: { file: string; selector: string }[]): Promise<(string | null)[]> {
  const files = await projectFiles(root)
  const counts = await idCounts(root, files)
  const linked = await isLinked(root)
  const ids: (string | null)[] = items.map(() => null)
  const byFile = new Map<string, number[]>()
  items.forEach((it, i) => byFile.set(it.file, [...(byFile.get(it.file) ?? []), i]))
  for (const [file, idx] of byFile) {
    /** What each newly tagged layer looked like, to find it again in undo/redo snapshots. */
    const tagged: { selector: string; id: string; sig: string }[] = []
    await quietEdit(root, file, (html) => {
      let out = html
      for (const i of idx) {
        let el: Element
        try {
          el = locate(out, items[i].selector)
        } catch {
          continue // the layer moved since it was selected
        }
        const have = attr(el, NODE_ATTR)
        if (have && (counts.get(have) ?? 0) <= 1) {
          ids[i] = have
          continue
        }
        const id = newId(counts, linked ? 5 : 4)
        counts.set(id, 1)
        out = setAttribute(out, items[i].selector, NODE_ATTR, id)
        ids[i] = id
        tagged.push({ selector: items[i].selector, id, sig: signature(el) })
      }
      return out
    }, (html) => {
      // Undo/redo snapshots: the same id, only where the same layer is at that spot.
      let out = html
      for (const t of tagged) {
        if (out.includes(t.id)) continue
        try {
          const el = locate(out, t.selector)
          if (attr(el, NODE_ATTR) || signature(el) !== t.sig) continue
          out = setAttribute(out, t.selector, NODE_ATTR, t.id)
        } catch {
          // not in this version
        }
      }
      return out
    })
  }
  return ids
}

/** Identifies a layer across versions of its file: tag, layer name and number of child layers. */
const signature = (el: Element) => `${el.tagName}|${attr(el, 'layer-name') ?? ''}|${kids(el).length}`

/** Layer name the way the canvas shows it: layer-name, else a description of the element. */
function nameOf(el: Element): string {
  const n = attr(el, 'layer-name')
  if (n) return n
  if (el.tagName === 'svg') return 'Icon'
  if (el.tagName === 'img') return attr(el, 'alt') || 'Image'
  const text = textOf(el).trim().replace(/\s+/g, ' ')
  if (text && !kids(el).some((k) => !['span', 'b', 'strong', 'em', 'i', 'a', 'br'].includes(k.tagName))) return text.length > 28 ? text.slice(0, 27) + '…' : text
  return el.tagName
}
function textOf(n: Node): string {
  if ('value' in n && n.nodeName === '#text') return (n as { value: string }).value
  return ('childNodes' in n ? (n.childNodes as Node[]) : []).map(textOf).join('')
}

interface Found {
  file: string
  frame: string
  path: string
  selector: string
  tag: string
  html: string
  style: string
  tokens: [string, string][]
}

/** Every element with this id (normally one), with what the agent needs to work on it. */
export async function findNode(root: string, id: string): Promise<Found[]> {
  const files = await projectFiles(root)
  const tokens = await tokenValues(root)
  const out: Found[] = []
  for (const file of files) {
    const html = await fs.readFile(join(root, file), 'utf8').catch(() => '')
    if (!html.includes(id)) continue
    const doc = parse(html, { sourceCodeLocationInfo: true }) as unknown as Node
    const frame = (() => {
      const t = /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim()
      return t || file.replace(/^.*\//, '').replace(/\.html?$/i, '')
    })()
    const walk = (el: Element, sel: string[], names: string[]) => {
      kids(el).forEach((k, i) => {
        const s = [...sel, `${k.tagName}:nth-child(${i + 1})`]
        const n = [...names, nameOf(k)]
        if (attr(k, NODE_ATTR) === id && k.sourceCodeLocation) {
          const src = html.slice(k.sourceCodeLocation.startOffset, k.sourceCodeLocation.endOffset)
          const used = [...new Set([...src.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]))]
          out.push({
            file,
            frame,
            path: [frame, ...n].join(' / '),
            selector: ['body', ...s].join(' > '),
            tag: k.tagName,
            html: src,
            style: attr(k, 'style') ?? '',
            tokens: used.map((t) => [t, tokens.get(t) ?? '(not in tokens.css)'])
          })
        }
        walk(k, s, n)
      })
    }
    const body = (function find(n: Node): Element | null {
      if (isElement(n) && n.tagName === 'body') return n
      for (const c of 'childNodes' in n ? (n.childNodes as Node[]) : []) {
        const b = find(c)
        if (b) return b
      }
      return null
    })(doc)
    if (body) walk(body, [], [])
  }
  return out
}

/** --token: value from tokens.css (first declaration wins, i.e. the light theme). */
async function tokenValues(root: string) {
  const css = await fs.readFile(join(root, 'tokens.css'), 'utf8').catch(() => '')
  const map = new Map<string, string>()
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) if (!map.has(m[1])) map.set(m[1], m[2].trim())
  return map
}

/** `canvas node <id>` output. */
export function formatNode(id: string, found: Found[], part?: 'html' | 'css'): string {
  if (!found.length) return `canvas: no layer has node id "${id}" (it may have been deleted).`
  const f = found[0]
  // parseStyle keeps url(…;…) and quoted values whole.
  const css = parseStyle(f.style)
    .map(([p, v]) => `${p}: ${v};`)
    .join('\n')
  if (part === 'html') return f.html
  if (part === 'css') return css
  const lines = [
    `node ${id}  "${f.path.split(' / ').pop()}" <${f.tag}>`,
    `file:     ${f.file}`,
    `path:     ${f.path}`,
    `selector: ${f.selector}`
  ]
  if (found.length > 1) lines.push(`note:     ${found.length} layers share this id (also in ${found.slice(1).map((x) => x.file).join(', ')}); showing the first.`)
  if (f.tokens.length) lines.push('tokens:', ...f.tokens.map(([t, v]) => `  ${t}: ${v}`))
  lines.push('css (inline):', css ? css.replace(/^/gm, '  ') : '  (none)', 'html:', f.html)
  return lines.join('\n')
}
