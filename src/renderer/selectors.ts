/**
 * Helpers for the nth-child selectors the inspector script produces
 * ("body > div:nth-child(1) > p:nth-child(2)"), used by multi-layer edits.
 */

type Step = { tag: string; n: number }

export const stepsOf = (selector: string): Step[] =>
  selector
    .split(' > ')
    .slice(1)
    .map((s) => {
      const m = /^([a-z0-9*-]+):nth-child\((\d+)\)$/i.exec(s.trim())
      return { tag: m?.[1] ?? s, n: Number(m?.[2] ?? 0) }
    })

const build = (steps: Step[]) => ['body', ...steps.map((s) => `${s.tag}:nth-child(${s.n})`)].join(' > ')

/** Document order (an ancestor comes before its descendants). */
export function compareDoc(a: string, b: string): number {
  const x = stepsOf(a)
  const y = stepsOf(b)
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i].n !== y[i].n) return x[i].n - y[i].n
  return x.length - y.length
}

export const isInside = (ancestor: string, selector: string) => selector.startsWith(ancestor + ' > ')

/** Drops selectors that sit inside another selected one (editing the ancestor covers them). */
export const outermost = (list: string[]) => list.filter((s) => !list.some((o) => o !== s && isInside(o, s)))

/**
 * Where each duplicate lands when every selector in `list` (no nesting) is duplicated in place:
 * earlier duplicates push later siblings (and their contents) down by one.
 */
export function duplicatedSelectors(list: string[]): string[] {
  const all = list.map(stepsOf)
  return all.map((steps) =>
    build(
      steps.map((step, d) => {
        const prefix = steps.slice(0, d)
        const before = all.filter(
          (o) => o.length === d + 1 && o[d].n < step.n && prefix.every((p, i) => o[i].n === p.n)
        ).length
        return { ...step, n: step.n + before + (d === steps.length - 1 ? 1 : 0) }
      })
    )
  )
}

export const parentOf = (selector: string) => {
  const i = selector.lastIndexOf(' > ')
  return i === -1 ? 'body' : selector.slice(0, i)
}
