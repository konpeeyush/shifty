import { app, net } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { editTokens, readTokens, setTokenCss } from './design'

/**
 * Fonts for the font picker: the Google Fonts catalogue (cached), preview subsets, and
 * installing a family into the project (woff2 files in assets/fonts/, @font-face rules and a
 * --font-* token in tokens.css) so designs keep working offline.
 */

export interface GoogleFont {
  family: string
  category: string
  /** Upright weights the family has, e.g. [400, 700] */
  weights: number[]
  popularity: number
}

// Google serves woff2 only to browsers it recognises.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const WEEK = 7 * 24 * 3600 * 1000
const cachePath = () => join(app.getPath('userData'), 'google-fonts.json')

let catalogue: Promise<GoogleFont[]> | null = null

/** All Google Fonts families, most popular first (cached for a week; stale cache when offline). */
export function googleFonts(): Promise<GoogleFont[]> {
  return (catalogue ??= (async () => {
    const cached = await fs.readFile(cachePath(), 'utf8').then(JSON.parse).catch(() => null)
    if (cached && Date.now() - cached.at < WEEK) return cached.fonts as GoogleFont[]
    try {
      const res = await net.fetch('https://fonts.google.com/metadata/fonts')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const text = (await res.text()).replace(/^\)\]\}'\s*/, '')
      const list = JSON.parse(text).familyMetadataList as { family: string; category: string; popularity: number; fonts: Record<string, unknown> }[]
      const fonts = list
        .map((f) => ({
          family: f.family,
          category: f.category,
          popularity: f.popularity,
          weights: Object.keys(f.fonts).filter((k) => /^\d+$/.test(k)).map(Number).sort((a, b) => a - b)
        }))
        .sort((a, b) => a.popularity - b.popularity)
      await fs.writeFile(cachePath(), JSON.stringify({ at: Date.now(), fonts }))
      return fonts
    } catch {
      catalogue = null // retry next time
      return (cached?.fonts as GoogleFont[]) ?? []
    }
  })())
}

async function fetchText(url: string) {
  const res = await net.fetch(url, { headers: { 'User-Agent': UA } })
  if (!res.ok) throw new Error(`Google Fonts answered ${res.status}`)
  return res.text()
}

const cssUrl = (family: string, weights: number[], text?: string) =>
  `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}:wght@${weights.join(';')}&display=swap` +
  (text ? `&text=${encodeURIComponent(text)}` : '')

const previews = new Map<string, Promise<string | null>>()

/** A tiny subset of the family (just its own name) as a data URI, for the picker preview. */
export function previewFont(family: string): Promise<string | null> {
  if (!previews.has(family)) {
    previews.set(
      family,
      (async () => {
        try {
          const fonts = await googleFonts()
          const w = fonts.find((f) => f.family === family)?.weights ?? [400]
          const css = await fetchText(cssUrl(family, [w.includes(400) ? 400 : w[0]], family))
          const url = /url\((https:[^)]+)\)/.exec(css)?.[1]
          if (!url) return null
          const res = await net.fetch(url)
          return `data:font/woff2;base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`
        } catch {
          previews.delete(family)
          return null
        }
      })()
    )
  }
  return previews.get(family)!
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
const FALLBACK: Record<string, string> = { Serif: 'serif', Monospace: 'monospace', Handwriting: 'cursive', Display: 'sans-serif', 'Sans Serif': 'sans-serif' }

/**
 * Downloads a Google Font into assets/fonts/ (Latin subsets, regular weights up to 700),
 * adds its @font-face rules to tokens.css and a --font-<name> token. Returns the token name.
 */
export async function installGoogleFont(root: string, family: string): Promise<{ token: string }> {
  const info = (await googleFonts()).find((f) => f.family === family)
  if (!info) throw new Error(`"${family}" isn't in Google Fonts (or you're offline)`)
  const token = `--font-${slug(family)}`
  const { tokens } = await readTokens(root)
  const tokensCss = await fs.readFile(join(root, 'tokens.css'), 'utf8').catch(() => '')
  const already = new RegExp(`font-family:\\s*['"]${family.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`).test(tokensCss)
  if (already && tokens.some((t) => t.name === token)) return { token }

  const weights = info.weights.filter((w) => w >= 400 && w <= 700)
  const css = await fetchText(cssUrl(family, weights.length ? weights : [info.weights[0]]))
  const blocks = [...css.matchAll(/\/\*\s*([\w-]+)\s*\*\/\s*@font-face\s*\{([^}]*)\}/g)].map((m) => ({ subset: m[1], body: m[2] }))
  const latin = blocks.filter((b) => b.subset === 'latin' || b.subset === 'latin-ext')
  const keep = latin.length ? latin : blocks
  if (!keep.length) throw new Error('Google Fonts returned no font files')

  const dir = join(root, 'assets', 'fonts')
  await fs.mkdir(dir, { recursive: true })
  const files = new Map<string, string>()
  const faces: string[] = []
  for (const b of keep) {
    const url = /url\((https:[^)]+)\)/.exec(b.body)?.[1]
    if (!url) continue
    const weight = /font-weight:\s*([^;]+);/.exec(b.body)?.[1].trim() ?? '400'
    const style = /font-style:\s*([^;]+);/.exec(b.body)?.[1].trim() ?? 'normal'
    const range = /unicode-range:\s*([^;]+);/.exec(b.body)?.[1].trim()
    let name = files.get(url)
    if (!name) {
      name = `${slug(family)}-${weight.replace(/\s+/g, '-')}${style === 'italic' ? '-italic' : ''}-${b.subset}.woff2`
      const res = await net.fetch(url)
      if (!res.ok) throw new Error(`Could not download ${family} (${res.status})`)
      await fs.writeFile(join(dir, name), Buffer.from(await res.arrayBuffer()))
      files.set(url, name)
    }
    faces.push(
      `@font-face {\n  font-family: '${family}';\n  font-style: ${style};\n  font-weight: ${weight};\n  font-display: swap;\n` +
        `  src: url('assets/fonts/${name}') format('woff2');\n${range ? `  unicode-range: ${range};\n` : ''}}`
    )
  }
  await editTokens(root, (cur) => {
    let out = cur
    if (!already) {
      const block = `/* ${family} (Google Fonts, downloaded by Shifty) */\n${faces.join('\n')}\n\n`
      const at = out.search(/^:root\s*\{/m)
      out = at === -1 ? block + out : out.slice(0, at) + block + out.slice(at)
    }
    return setTokenCss(out, token, `'${family}', ${FALLBACK[info.category] ?? 'sans-serif'}`, 'light')
  })
  return { token }
}

/** Font families the project already has: --font tokens and @font-face families in tokens.css. */
export async function projectFonts(root: string): Promise<{ tokens: { name: string; value: string }[]; faces: string[] }> {
  const { tokens } = await readTokens(root)
  const css = await fs.readFile(join(root, 'tokens.css'), 'utf8').catch(() => '')
  const faces = [...new Set([...css.matchAll(/@font-face\s*\{[^}]*font-family:\s*['"]?([^;'"]+)['"]?\s*;/g)].map((m) => m[1].trim()))]
  return { tokens: tokens.filter((t) => t.group === 'font').map((t) => ({ name: t.name, value: t.value })), faces }
}
