import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import type { TemplateInfo } from '../shared/types'

/**
 * Starter templates (#15) for New project. Each is a folder in `templates/<id>/` (tokens.css,
 * DESIGN.md, design/*.html, optional components/ and .canvas/layout.json, plus template.json
 * with its name and description), bundled into the app at build time (text as is, images and fonts as bytes).
 * The agent rules (CLAUDE.md / AGENTS.md) are not part of a template; scaffoldProject adds them.
 */

// (import.meta.glob needs literal patterns.)
const RAW = import.meta.glob<string>('../../templates/**/*.{html,css,md,json,svg,txt}', { query: '?raw', import: 'default', eager: true })
const DOT = import.meta.glob<string>('../../templates/**/.canvas/*', { query: '?raw', import: 'default', eager: true })
// Images and fonts come in as data: URLs (base64) and are written back out as bytes.
const BIN = import.meta.glob<string>('../../templates/**/*.{png,jpg,jpeg,webp,gif,avif,woff2}', { query: '?inline', import: 'default', eager: true })

/** id → (path inside the template → text or bytes) */
const TEMPLATES = new Map<string, Map<string, string | Buffer>>()
const add = (key: string, body: string | Buffer) => {
  const m = /templates\/([^/]+)\/(.+)$/.exec(key)
  if (!m) return
  if (!TEMPLATES.has(m[1])) TEMPLATES.set(m[1], new Map())
  TEMPLATES.get(m[1])!.set(m[2], body)
}
for (const [key, text] of Object.entries({ ...RAW, ...DOT })) add(key, text)
for (const [key, url] of Object.entries(BIN)) add(key, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))

const ORDER = ['landing', 'mobile-app', 'dashboard', 'portfolio']

export function listTemplates(): TemplateInfo[] {
  const out: TemplateInfo[] = []
  for (const [id, files] of TEMPLATES) {
    let meta: { name?: string; description?: string; preview?: string[] } = {}
    try {
      meta = JSON.parse(String(files.get('template.json') ?? '{}'))
    } catch {
      // keep defaults
    }
    const frames = [...files.keys()]
      .filter((f) => /^design\/.+\.html$/.test(f))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((f) => {
        const html = String(files.get(f))
        const size = /<meta\b[^>]*\bname=["']artboard["'][^>]*\bcontent=["']\s*(\d+)\s*x\s*(\d+)/i.exec(html)
        return {
          file: f,
          name: /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() ?? f,
          width: size ? Number(size[1]) : 1440,
          height: size ? Number(size[2]) : 900
        }
      })
    // template.json "preview" picks the frames shown first in New project (e.g. skip a splash).
    const first = Array.isArray(meta.preview) ? meta.preview : []
    const rank = (f: string) => (first.includes(f) ? first.indexOf(f) : first.length)
    frames.sort((a, b) => rank(a.file) - rank(b.file))
    out.push({ id, name: meta.name ?? id, description: meta.description ?? '', frames })
  }
  return out.sort((a, b) => (ORDER.indexOf(a.id) + 1 || 99) - (ORDER.indexOf(b.id) + 1 || 99))
}

/** A template file (for canvas://template-<id>/… previews). */
export const templateFile = (id: string, file: string) => TEMPLATES.get(id)?.get(file) ?? null

/** Writes a template's files into a new project folder (never overwrites). */
export async function writeTemplate(id: string, root: string) {
  const files = TEMPLATES.get(id)
  if (!files) throw new Error(`Unknown template "${id}"`)
  for (const [f, body] of files) {
    if (f === 'template.json') continue
    const p = join(root, f)
    await fs.mkdir(dirname(p), { recursive: true })
    await fs.writeFile(p, body, { flag: 'wx' }).catch(() => undefined)
  }
  return [...files.values()].some((b) => typeof b === 'string' && b.includes('data-shader'))
}
