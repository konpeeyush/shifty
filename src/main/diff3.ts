/**
 * Three-way merge of sequences (lines of a file, or the child layers of a container).
 * Used by Sync's merge (merge.ts, layerMerge.ts); no git or Electron here.
 */

export type Chunk<T> = { ok: T[] } | { conflict: { ours: T[]; base: T[]; theirs: T[] } }

/** Longest common subsequence of a and b as pairs of indices. Long inputs fall back to the common start and end. */
export function lcs<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean = (x, y) => x === y): [number, number][] {
  let s = 0
  while (s < a.length && s < b.length && eq(a[s], b[s])) s++
  let e = 0
  while (e < a.length - s && e < b.length - s && eq(a[a.length - 1 - e], b[b.length - 1 - e])) e++
  const pairs: [number, number][] = []
  for (let i = 0; i < s; i++) pairs.push([i, i])
  const n = a.length - s - e
  const m = b.length - s - e
  if (n > 0 && m > 0 && n * m <= 4_000_000) {
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = eq(a[s + i], b[s + j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (eq(a[s + i], b[s + j])) (pairs.push([s + i, s + j]), i++, j++)
      else if (dp[i + 1][j] >= dp[i][j + 1]) i++
      else j++
    }
  }
  for (let k = e; k > 0; k--) pairs.push([a.length - k, b.length - k])
  return pairs
}

const same = <T,>(a: T[], b: T[], eq: (x: T, y: T) => boolean) => a.length === b.length && a.every((x, i) => eq(x, b[i]))

/** diff3: stable runs where all three agree, and between them what changed on one side, both the same way, or in conflict. */
export function diff3<T>(base: T[], ours: T[], theirs: T[], eq: (x: T, y: T) => boolean = (x, y) => x === y): Chunk<T>[] {
  const mo = new Map<number, number>()
  const mt = new Map<number, number>()
  for (const [i, j] of lcs(base, ours, eq)) mo.set(i, j)
  for (const [i, j] of lcs(base, theirs, eq)) mt.set(i, j)
  const out: Chunk<T>[] = []
  const push = (c: Chunk<T>) => {
    const last = out[out.length - 1]
    if ('ok' in c && last && 'ok' in last) last.ok.push(...c.ok)
    else if ('ok' in c ? c.ok.length : true) out.push(c)
  }
  let lo = 0
  let la = 0
  let lb = 0
  for (;;) {
    let k = lo
    while (k < base.length && !(mo.has(k) && mt.has(k) && mo.get(k)! >= la && mt.get(k)! >= lb)) k++
    const end = k >= base.length
    const ia = end ? ours.length : mo.get(k)!
    const ib = end ? theirs.length : mt.get(k)!
    if (k > lo || ia > la || ib > lb) {
      const o = base.slice(lo, k)
      const a = ours.slice(la, ia)
      const b = theirs.slice(lb, ib)
      if (same(a, o, eq)) push({ ok: b })
      else if (same(b, o, eq)) push({ ok: a })
      else if (same(a, b, eq)) push({ ok: a })
      else push({ conflict: { ours: a, base: o, theirs: b } })
    }
    if (end) break
    push({ ok: [ours[ia]] })
    lo = k + 1
    la = ia + 1
    lb = ib + 1
  }
  return out
}

/** Splits text into lines that keep their line endings, so joining them gives the text back. */
export const splitLines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

/** Line merge of a text file; conflicts are left to the caller. */
export function mergeLines(base: string, ours: string, theirs: string) {
  return diff3(splitLines(base), splitLines(ours), splitLines(theirs))
}
