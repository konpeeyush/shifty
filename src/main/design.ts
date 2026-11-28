import { promises as fs } from 'node:fs'
import { basename, extname, join, relative, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { DesignToken, Reference, TokenGroup } from '../shared/types'

/**
 * Project design context, all plain files the agent can read:
 * - tokens.css  — :root (light) and [data-theme="dark"] (dark) CSS variables
 * - DESIGN.md   — brief, principles, decisions
 * - references/ — inspiration images + references.json (links and notes)
 * Edits here are deterministic text edits; no AI involved.
 */

// ---------- tokens.css ----------

interface Block {
  selector: string
  /** offsets of the text between { and } */
  start: number
  end: number
  dark: boolean
}

const DARK_SELECTOR = /^(\[data-theme=["']?dark["']?\]|\.dark|:root\.dark|:root\[data-theme=["']?dark["']?\])$/

/** Top-level rule blocks (and :root inside @media (prefers-color-scheme: dark)). */
function scanBlocks(css: string): Block[] {
  const out: Block[] = []
  const walk = (from: number, to: number, inDarkMedia: boolean) => {
    let i = from
    while (i < to) {
      const open = css.indexOf('{', i)
      if (open === -1 || open >= to) break
      const selector = css.slice(i, open).replace(/\/\*[\s\S]*?\*\//g, '').trim()
      // matching brace
      let depth = 1
      let j = open + 1
      while (j < to && depth) {
        if (css[j] === '{') depth++
        else if (css[j] === '}') depth--
        j++
      }
      const close = j - 1
      if (selector.startsWith('@media')) {
        walk(open + 1, close, /prefers-color-scheme:\s*dark/.test(selector))
      } else if (selector === ':root' || DARK_SELECTOR.test(selector)) {
        out.push({ selector, start: open + 1, end: close, dark: inDarkMedia || selector !== ':root' })
      }
      i = j
    }
  }
  walk(0, css.length, false)
  return out
}

interface Decl {
  name: string
  value: string
  /** offsets of the whole "--name: value;" and of the value */
  start: number
  end: number
  vStart: number
  vEnd: number
}

function declsIn(css: string, b: Block): Decl[] {
  const body = css.slice(b.start, b.end)
  const re = /(--[\w-]+)(\s*:\s*)([^;]+);/g
  const out: Decl[] = []
  for (let m; (m = re.exec(body)); ) {
    // skip declarations inside comments
    const before = body.slice(0, m.index)
    if (before.lastIndexOf('/*') > before.lastIndexOf('*/')) continue
    const start = b.start + m.index
    const vStart = start + m[1].length + m[2].length
    out.push({ name: m[1], value: m[3].trim(), start, end: start + m[0].length, vStart, vEnd: vStart + m[3].length })
  }
  return out
}

export function groupOf(name: string, value: string): TokenGroup {
  const n = name.toLowerCase()
  const v = value.trim().toLowerCase()
  if (/radius|rounded/.test(n)) return 'radius'
  if (/shadow|elevation/.test(n)) return 'shadow'
  if (/font-(sans|serif|mono|display|body|heading)|family/.test(n) || /^['"]?[a-z][\w -]*['"]?\s*,/.test(v)) return 'font'
  if (/^--(text|font-size|fs)-/.test(n) || /font-size/.test(n)) return 'fontSize'
  if (/space|spacing|gap|gutter|^--size-/.test(n)) return 'space'
  if (/^(#|rgb|hsl|oklch|oklab|lab|lch|color\()/.test(v) || /color|bg|background|foreground|border|accent|primary|secondary|muted|surface|text|destructive|ring|card/.test(n)) return 'color'
  return 'other'
}

export async function readTokens(root: string): Promise<{ tokens: DesignToken[]; hasDark: boolean; exists: boolean }> {
  const css = await fs.readFile(join(root, 'tokens.css'), 'utf8').catch(() => null)
  if (css === null) return { tokens: [], hasDark: false, exists: false }
  const blocks = scanBlocks(css)
  const map = new Map<string, DesignToken>()
  for (const b of blocks.filter((x) => !x.dark)) {
    for (const d of declsIn(css, b)) map.set(d.name, { name: d.name, value: d.value, group: groupOf(d.name, d.value) })
  }
  const darkBlocks = blocks.filter((x) => x.dark)
  for (const b of darkBlocks) {
    for (const d of declsIn(css, b)) {
      const t = map.get(d.name)
      if (t) t.dark = d.value
      else map.set(d.name, { name: d.name, value: d.value, dark: d.value, group: groupOf(d.name, d.value), darkOnly: true })
    }
  }
  return { tokens: [...map.values()], hasDark: darkBlocks.length > 0, exists: true }
}

/** Sets a token's value for light (:root) or dark; adds the token / dark block when missing. */
export function setTokenCss(css: string, name: string, value: string, mode: 'light' | 'dark'): string {
  const blocks = scanBlocks(css)
  const block = blocks.find((b) => (mode === 'dark' ? b.dark : !b.dark))
  if (!block) {
    const sel = mode === 'dark' ? '[data-theme="dark"]' : ':root'
    return `${css.replace(/\s*$/, '')}\n\n${sel} {\n  ${name}: ${value};\n}\n`
  }
  const decls = declsIn(css, block)
  const hit = decls.find((d) => d.name === name)
  if (hit) return css.slice(0, hit.vStart) + value + css.slice(hit.vEnd)
  // Insert after the last declaration (same indentation), else at the top of the block.
  const last = decls[decls.length - 1]
  if (last) {
    let ls = last.start
    while (ls > 0 && /[ \t]/.test(css[ls - 1])) ls--
    const indent = css.slice(ls, last.start)
    return css.slice(0, last.end) + `\n${indent}${name}: ${value};` + css.slice(last.end)
  }
  return css.slice(0, block.start) + `\n  ${name}: ${value};` + css.slice(block.start)
}

/** Removes a token from every block (its whole line). */
export function deleteTokenCss(css: string, name: string): string {
  let out = css
  for (const b of scanBlocks(out).reverse()) {
    for (const d of declsIn(out, b).reverse()) {
      if (d.name !== name) continue
      let s = d.start
      while (s > 0 && /[ \t]/.test(out[s - 1])) s--
      const e = out[d.end] === '\n' ? d.end + 1 : d.end
      out = out.slice(0, s) + out.slice(e)
    }
  }
  return out
}

const renameRe = (from: string) => new RegExp(`${from.replace(/[-]/g, '\\-')}(?![\\w-])`, 'g')

async function designFiles(root: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string, depth: number) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue
      const p = join(dir, e.name)
      if (e.isDirectory() && depth < 3) await walk(p, depth + 1)
      else if (e.isFile() && /\.(html?|css)$/i.test(e.name)) out.push(p)
    }
  }
  await walk(join(root, 'design'), 0)
  await walk(join(root, 'components'), 0)
  return out
}

/** Renames a token in tokens.css and every var(--old) use in design/ and components/. */
export async function renameToken(root: string, from: string, to: string): Promise<{ files: number }> {
  if (!/^--[\w-]+$/.test(to)) throw new Error('Token names look like --color-primary')
  const re = renameRe(from)
  let files = 0
  for (const p of [join(root, 'tokens.css'), ...(await designFiles(root))]) {
    const text = await fs.readFile(p, 'utf8').catch(() => null)
    if (text === null || !re.test(text)) continue
    re.lastIndex = 0
    await fs.writeFile(p, text.replace(re, to))
    files++
  }
  return { files }
}

export async function editTokens(root: string, fn: (css: string) => string) {
  const p = join(root, 'tokens.css')
  const css = await fs.readFile(p, 'utf8').catch(() => ':root {\n}\n')
  const next = fn(css)
  if (next !== css) await fs.writeFile(p, next)
}

// ---------- DESIGN.md ----------

export const DESIGN_MD_TEMPLATE = `# Design brief

## Product
What are we designing, for whom, and what should they get done?

## Feeling
Three to five words for the tone (e.g. calm, precise, warm).

## Principles
- One idea per screen.
- Use the tokens in tokens.css; add a token instead of a one-off value.

## Do / don't
- Do:
- Don't:

## Decisions
Record choices the user agreed on (fonts, palette, layout patterns) so they stay consistent.
`

export const readDesignMd = (root: string) => fs.readFile(join(root, 'DESIGN.md'), 'utf8').catch(() => null)
export const writeDesignMd = (root: string, text: string) => fs.writeFile(join(root, 'DESIGN.md'), text)

// ---------- references/ ----------

const IMG = /\.(png|jpe?g|gif|webp|svg|avif)$/i
const refsDir = (root: string) => join(root, 'references')
const refsJson = (root: string) => join(refsDir(root), 'references.json')

async function readRefsJson(root: string): Promise<Reference[]> {
  try {
    const data = JSON.parse(await fs.readFile(refsJson(root), 'utf8'))
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

async function writeRefsJson(root: string, refs: Reference[]) {
  await fs.mkdir(refsDir(root), { recursive: true })
  await fs.writeFile(refsJson(root), JSON.stringify(refs, null, 2) + '\n')
}

/** references.json entries plus any image dropped into the folder by hand (or by the agent). */
export async function listReferences(root: string): Promise<Reference[]> {
  const refs = await readRefsJson(root)
  const files = await fs.readdir(refsDir(root)).catch(() => [] as string[])
  const known = new Set(refs.filter((r) => r.file).map((r) => r.file))
  for (const f of files.filter((x) => IMG.test(x))) {
    const file = `references/${f}`
    if (!known.has(file)) refs.push({ id: file, type: 'image', file, title: basename(f, extname(f)), note: '', addedAt: 0 })
  }
  // drop entries whose image was deleted
  return refs.filter((r) => r.type === 'link' || files.includes(basename(r.file ?? '')))
}

export async function addReferenceImages(root: string, paths: string[]): Promise<Reference[]> {
  await fs.mkdir(refsDir(root), { recursive: true })
  const refs = await listReferences(root)
  const added: Reference[] = []
  for (const p of paths.filter((x) => IMG.test(x))) {
    const ext = extname(p).toLowerCase()
    const base = basename(p, extname(p)).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'reference'
    let name = `${base}${ext}`
    for (let i = 2; await fs.access(join(refsDir(root), name)).then(() => true, () => false); i++) name = `${base}-${i}${ext}`
    await fs.copyFile(p, join(refsDir(root), name))
    added.push({ id: randomUUID(), type: 'image', file: `references/${name}`, title: base, note: '', addedAt: Date.now() })
  }
  await writeRefsJson(root, [...refs, ...added])
  return added
}

export async function addReferenceLink(root: string, url: string, title: string, note = ''): Promise<Reference> {
  if (!/^https?:\/\//i.test(url)) throw new Error('Links must start with http:// or https://')
  const ref: Reference = { id: randomUUID(), type: 'link', url, title: title || new URL(url).hostname, note, addedAt: Date.now() }
  await writeRefsJson(root, [...(await listReferences(root)), ref])
  return ref
}

export async function updateReference(root: string, id: string, patch: { title?: string; note?: string }) {
  const refs = await listReferences(root)
  await writeRefsJson(
    root,
    refs.map((r) => {
      if (r.id !== id) return r
      // Only fields that were sent; an undefined title must not wipe the existing one.
      const next = { ...r, id: r.id === r.file ? randomUUID() : r.id }
      if (typeof patch.title === 'string') next.title = patch.title
      if (typeof patch.note === 'string') next.note = patch.note
      return next
    })
  )
}

/** Removes a reference; its image goes to the Trash (via the passed-in trash function). */
export async function removeReference(root: string, id: string, trash: (p: string) => Promise<void>) {
  const refs = await listReferences(root)
  const r = refs.find((x) => x.id === id)
  if (!r) return
  if (r.file) {
    const p = join(root, r.file)
    if (!relative(refsDir(root), p).startsWith('..') && !p.includes(`${sep}..${sep}`)) await trash(p).catch(() => {})
  }
  await writeRefsJson(root, refs.filter((x) => x.id !== id))
}
