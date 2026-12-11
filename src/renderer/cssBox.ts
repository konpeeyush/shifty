import type { Token } from '../shared/types'

/**
 * Helpers for box-like CSS values the inspector and the canvas handles both edit: padding and
 * corner radius as one shorthand that keeps tokens per side / corner, and spacing tokens.
 */

export type Changes = Record<string, string | null>

export const num = (v: string | undefined | null) => {
  const n = parseFloat(v ?? '')
  return Number.isFinite(n) ? n : 0
}
export const r1 = (n: number) => Math.round(n * 10) / 10

/** Splits on top-level whitespace (keeps "var(--a, 1px)" together). */
export function splitTop(v: string, sep = /\s/): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of v) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (depth === 0 && sep.test(ch)) {
      if (cur.trim()) out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

/** "a b" → [t, r, b, l] as written (box shorthand rules). */
export function expandBox(v: string): [string, string, string, string] {
  const p = splitTop(v)
  const [t, r = t, b = t, l = r] = p
  return [t, r, b, l]
}

export const SIDES = ['top', 'right', 'bottom', 'left'] as const
export const CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'] as const

/** Each padding side as authored (token or value) with its computed px. */
export function paddingSides(inline: Record<string, string>, computed: Record<string, string>) {
  const padRaw = inline.padding ? expandBox(inline.padding) : null
  return SIDES.map((s, i) => ({ raw: inline[`padding-${s}`] || padRaw?.[i], value: num(computed[`padding-${s}`]) }))
}

/** Sets padding side `i` (0 top … 3 left) to `v`: a longhand when the layer has no `padding` shorthand, else one shorthand that keeps the other sides' tokens. */
export function paddingChanges(inline: Record<string, string>, computed: Record<string, string>, i: number, v: string | null): Changes {
  // Authored as longhands (or not at all): change just that side, so the file stays as written.
  if (!inline.padding) return { [`padding-${SIDES[i]}`]: v && num(v) === 0 && !v.includes('var(') ? null : v }
  const pad = paddingSides(inline, computed)
  const sides = pad.map((p) => p.raw || `${r1(p.value)}px`)
  sides[i] = v ?? '0px'
  const [t, r, b, l] = sides
  const short = t === b && r === l ? (t === r ? t : `${t} ${r}`) : `${t} ${r} ${b} ${l}`
  return { padding: short, 'padding-top': null, 'padding-right': null, 'padding-bottom': null, 'padding-left': null }
}

/** Each corner radius as authored with its computed px. */
export function radiusCorners(inline: Record<string, string>, computed: Record<string, string>) {
  const radiusRaw = inline['border-radius'] && !inline['border-radius'].includes('/') ? expandBox(inline['border-radius']) : null
  return CORNERS.map((k, i) => ({ raw: inline[`border-${k}-radius`] || radiusRaw?.[i], value: num(computed[`border-${k}-radius`]) }))
}

/** Sets corner `i` (0 top-left, clockwise) to `v`; equal corners fold back into one `border-radius`. */
export function cornerChanges(inline: Record<string, string>, computed: Record<string, string>, i: number, v: string | null): Changes {
  const corners = radiusCorners(inline, computed)
  const vals = corners.map((k) => k.raw || `${r1(k.value)}px`)
  vals[i] = v ?? '0px'
  const clear = Object.fromEntries(CORNERS.map((k) => [`border-${k}-radius`, null]))
  if (vals.every((x) => x === vals[0])) return { ...clear, 'border-radius': vals[0] === '0px' ? null : vals[0] }
  return { 'border-radius': null, ...Object.fromEntries(CORNERS.map((k, j) => [`border-${k}-radius`, vals[j]])) }
}

/** All corners at once. */
export const radiusChanges = (v: string | null): Changes => ({ 'border-radius': v, ...Object.fromEntries(CORNERS.map((k) => [`border-${k}-radius`, null])) })

/** Tokens a length can snap to on the canvas: plain px values whose name matches (spacing, radius scales). */
export function pxTokens(tokens: Token[], names: RegExp) {
  return tokens.flatMap((t) => {
    const m = /^(-?[\d.]+)px$/.exec(t.value.trim())
    return m && names.test(t.name) ? [{ name: t.name, px: Number(m[1]) }] : []
  })
}

/** The px token within `within` of `value`, if any (nearest wins). */
export function nearestToken(list: { name: string; px: number }[], value: number, within: number) {
  let best: { name: string; px: number } | null = null
  for (const t of list) if (Math.abs(t.px - value) <= within && (!best || Math.abs(t.px - value) < Math.abs(best.px - value))) best = t
  return best
}
