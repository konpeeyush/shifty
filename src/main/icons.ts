import * as hugeicons from '@hugeicons/core-free-icons'
import { icons as lucideIcons } from 'lucide'

/**
 * Icon sets the user can search and insert, and the agent can fetch by name (`canvas icon`).
 * Each set maps kebab-case names to element lists ([tag, attrs][]) drawn on a 24×24 grid; adding a
 * set is one entry in SETS.
 */

type IconNode = [string, Record<string, string | number>][]

export interface IconSet {
  id: string
  label: string
  license: string
  /** Default stroke width the set is drawn with */
  stroke: number
  names: string[]
  get: (name: string) => IconNode | undefined
}

const kebab = (s: string) =>
  s
    .replace(/([a-z])([A-Z0-9])/g, '$1-$2')
    .replace(/([0-9])([A-Za-z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .toLowerCase()

function fromModule(mod: Record<string, unknown>, suffix: string) {
  const map = new Map<string, IconNode>()
  for (const [key, value] of Object.entries(mod)) {
    if (!key.endsWith(suffix) || !Array.isArray(value)) continue
    map.set(kebab(suffix ? key.slice(0, -suffix.length) : key), value as IconNode)
  }
  return map
}

let cache: Record<string, IconSet> | null = null

/** Loaded on first use (the sets are large). */
export function iconSets(): Record<string, IconSet> {
  if (cache) return cache
  const huge = fromModule(hugeicons as unknown as Record<string, unknown>, 'Icon')
  const lucide = fromModule(lucideIcons as unknown as Record<string, unknown>, '')
  cache = {
    hugeicons: {
      id: 'hugeicons',
      label: 'Hugeicons',
      license: 'Hugeicons Free (MIT)',
      stroke: 1.5,
      names: [...huge.keys()].sort(),
      get: (n) => huge.get(n)
    },
    lucide: {
      id: 'lucide',
      label: 'Lucide',
      license: 'Lucide (ISC)',
      stroke: 2,
      names: [...lucide.keys()].sort(),
      get: (n) => lucide.get(n)
    }
  }
  return cache
}

export const DEFAULT_SET = 'hugeicons'

const attrName = (k: string) => (k === 'className' ? 'class' : k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`))
const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

export interface IconOptions {
  size?: number
  stroke?: number
  /** CSS color; default currentColor so the icon follows the text color */
  color?: string
}

/** An icon as inline SVG markup (null if the name isn't in the set). */
export function iconSvg(setId: string, name: string, opts: IconOptions = {}): string | null {
  const set = iconSets()[setId] ?? iconSets()[DEFAULT_SET]
  const node = set.get(name)
  if (!node) return null
  const size = opts.size ?? 24
  const stroke = opts.stroke ?? set.stroke
  const color = opts.color && opts.color !== 'currentColor' ? opts.color : 'currentColor'
  const kids = node
    .map(([tag, attrs]) => {
      const a = Object.entries(attrs)
        .filter(([k]) => k !== 'key')
        .map(([k, v]) => {
          let value = String(v)
          if (k === 'strokeWidth') value = String(stroke)
          if ((k === 'stroke' || k === 'fill') && value === 'currentColor') value = color
          return `${attrName(k)}="${esc(value)}"`
        })
        .join(' ')
      return `<${tag} ${a} />`
    })
    .join('')
  return (
    `<svg layer-name="${esc(name)}" xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" ` +
    `fill="none" stroke="${esc(color)}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" ` +
    `style="flex-shrink: 0;">${kids}</svg>`
  )
}

/**
 * Names matching every word of `query` (best matches first), up to `limit`. `a|b` matches either
 * (a category's keywords); `=name` is that exact icon (recently used icons), kept in the given order.
 */
export function searchIcons(setId: string, query: string, limit = 120): string[] {
  const set = iconSets()[setId] ?? iconSets()[DEFAULT_SET]
  if (query.includes('|') || query.startsWith('=')) {
    const out = new Set<string>()
    for (const alt of query.split('|')) {
      const a = alt.trim()
      if (a.startsWith('=')) {
        if (set.get(a.slice(1))) out.add(a.slice(1))
      } else if (a) for (const n of searchIcons(setId, a, limit)) out.add(n)
      if (out.size >= limit) break
    }
    return [...out].slice(0, limit)
  }
  const words = query.toLowerCase().split(/[\s,-]+/).filter(Boolean)
  if (!words.length) return set.names.slice(0, limit)
  const hits = set.names.filter((n) => words.every((w) => n.includes(w)))
  const score = (n: string) => (n === words.join('-') ? 0 : n.startsWith(words[0]) ? 1 : 2) * 1000 + n.length
  return hits.sort((a, b) => score(a) - score(b)).slice(0, limit)
}
