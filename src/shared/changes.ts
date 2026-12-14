import type { LayerChange } from './types'

/** How layer changes read in Source control, Compare and pull request descriptions. */

/** A value as a short line: px dropped from plain lengths, long text cut. */
export function showValue(v: string | null) {
  if (v === null) return '—'
  const t = v.replace(/^(-?\d*\.?\d+)px$/, '$1').replace(/\s+/g, ' ').trim()
  return t.length > 60 ? t.slice(0, 59) + '…' : t || '“”'
}

/** One property change in words: "padding 12 → 16", "text “Hi” → “Hello”", "moved to Cards". */
export function detailText(d: LayerChange['details'][number]): string {
  const q = (v: string | null) => (v === null ? '—' : `“${v}”`)
  switch (d.prop) {
    case 'text':
      return `text ${q(d.before)} → ${q(d.after)}`
    case 'name':
      return `renamed ${q(d.before)} → ${q(d.after)}`
    case 'moved':
      return `moved to ${d.after ?? 'the frame'}`
    case 'order':
      return 'reordered'
    case 'shape':
      return 'shape changed'
    case 'shader':
      return 'shader changed'
    case 'image':
      return 'image changed'
    case 'content':
      return 'content changed'
    case 'settings':
      return 'frame settings changed'
    case 'tag':
      return `now a <${d.after}>`
    default:
      return `${d.prop} ${showValue(d.before)} → ${showValue(d.after)}`
  }
}

/** Names a layer gets when it has none: they read better with the parent's name ("Avatar shader"). */
const GENERIC = /^(Icon|Shader|Image|div|span|section|article|header|footer|nav|main|aside|canvas|svg|img|picture|video|p|a|button|ul|ol|li|label|input|form|figure)$/

/** A layer change as one line: "Button › padding 12 → 16". */
export function changeLine(c: LayerChange): { name: string; text: string; all: string } {
  const own = c.path.length ? c.path[c.path.length - 1] : c.name
  const name = GENERIC.test(own) && c.path.length > 1 ? `${c.path[c.path.length - 2]} ${/^[A-Z]/.test(own) ? own.toLowerCase() : own}` : own
  if (c.kind !== 'changed') return { name, text: c.kind === 'added' ? 'added' : 'removed', all: `${c.path.join(' › ')}: ${c.kind}` }
  const parts = c.details.map(detailText)
  const text = parts.length > 2 ? `${parts.slice(0, 2).join(', ')} +${parts.length - 2} more` : parts.join(', ')
  return { name, text, all: `${c.path.length ? c.path.join(' › ') : name}: ${parts.join(', ')}` }
}

/**
 * Layer changes with the same change on same-named layers (five list rows that all got less
 * padding) folded into one entry: `i` is the first one's index, `n` how many there are.
 */
export function groupChanges(layers: LayerChange[]): { c: LayerChange; i: number; n: number; all: number[] }[] {
  const out: { c: LayerChange; i: number; n: number; all: number[] }[] = []
  const at = new Map<string, number>()
  layers.forEach((c, i) => {
    const key = `${c.kind}|${c.path.join(' › ')}|${changeLine(c).all}`
    const j = at.get(key)
    if (j !== undefined) (out[j].n++, out[j].all.push(i))
    else (at.set(key, out.length), out.push({ c, i, n: 1, all: [i] }))
  })
  return out
}

/** The changes folded together with change `i` (see groupChanges). */
export function groupOf(layers: LayerChange[], i: number | null): LayerChange[] {
  if (i === null) return []
  return (groupChanges(layers).find((g) => g.all.includes(i))?.all ?? [i]).map((j) => layers[j]).filter(Boolean)
}
