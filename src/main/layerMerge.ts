import { diff3, splitLines } from './diff3'
import { matchLayers, parseLayers, NODE_ATTR, type Layer, type LayerDoc } from './layers'
import { indentAt, reindent, serializeStyle } from './patch'
import type { MergeChoice, MergeConflict } from '../shared/types'

/**
 * Merges two versions of a design file by layer (Sync, when both sides changed the file).
 * Layers are paired by node id (else by structure, for versions saved before ids), then each
 * layer's properties merge one by one, its place (parent and order) merges, and layers added or
 * deleted on one side follow. Two people editing different layers, or different properties of
 * one layer, never conflict. What both changed differently is a conflict, resolved on the
 * canvas with `choices` (until then: ours). The result is written from the original sources, so
 * whatever didn't change keeps its exact formatting.
 */

export type LayerConflict = Omit<MergeConflict, 'id' | 'file'> & { key: string }

export interface HtmlMerge {
  text: string
  conflicts: LayerConflict[]
}

type Side = 'b' | 'o' | 't'
const MARK = 'data-mid'

/** A layer's own properties as one map: tag, attributes, style properties, a leaf's content, its node id. */
function entries(l: Layer): Map<string, string> {
  const m = new Map<string, string>()
  m.set('tag', l.tag)
  for (const [k, v] of l.attrs) m.set(`a:${k}`, v)
  for (const [k, v] of l.style) m.set(`s:${k}`, v)
  if (l.leaf && !l.atom) m.set('content', l.content.trim() ? l.content : '')
  return m
}

const sameMap = (a: Map<string, string>, b: Map<string, string>) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v)

/** How a property shows in a conflict. */
const propLabel = (k: string) => (k.startsWith('s:') || k.startsWith('a:') ? k.slice(2) : k === 'a:layer-name' ? 'name' : k)

const escapeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

/** Marks every element layer of a file with data-mid="<key>" (for the merge previews). */
export function markLayers(doc: LayerDoc, keyOf: (l: Layer) => string = (l) => l.key): string {
  let out = doc.html
  for (const l of [...doc.layers].sort((p, q) => q.start - p.start)) {
    const at = l.start + 1 + l.tag.length
    out = out.slice(0, at) + ` ${MARK}="${keyOf(l)}"` + out.slice(at)
  }
  return out
}

/** CSS that outlines the given layers in a preview. */
export const highlightCss = (marks: string[], color = '#f5a524') =>
  marks.length ? `<style data-shifty-hl>${marks.map((m) => `[${MARK}="${m}"]`).join(',')}{outline:3px solid ${color} !important;outline-offset:2px !important;}</style>` : ''

export function mergeHtml(base: string, ours: string, theirs: string, choices: Record<string, MergeChoice> = {}): HtmlMerge & { marked: { ours: string; theirs: string; result: string } } {
  const docs = { b: parseLayers(base), o: parseLayers(ours), t: parseLayers(theirs) }
  if (!docs.b.body || !docs.o.body || !docs.t.body) return textFallback(base, ours, theirs, choices)

  // ---------- keys: the same layer has the same key on every side ----------
  let n = 0
  const all = (d: LayerDoc) => {
    const out: Layer[] = []
    const walk = (l: Layer) => (out.push(l), l.children.forEach(walk))
    walk(d.body!)
    return out
  }
  for (const l of all(docs.b)) l.key = l === docs.b.body ? 'body' : `b${n++}`
  for (const s of ['o', 't'] as const) {
    const m = matchLayers(docs.b, docs[s])
    for (const l of all(docs[s])) l.key = m.get(l)?.key ?? (l === docs[s].body ? 'body' : `${s}${n++}`)
  }
  const idx = { b: new Map<string, Layer>(), o: new Map<string, Layer>(), t: new Map<string, Layer>() }
  for (const s of ['b', 'o', 't'] as const) for (const l of all(docs[s])) idx[s].set(l.key, l)
  const { b: B, o: O, t: T } = idx

  // ---------- what each side changed ----------
  const changedMemo = { o: new Map<string, boolean>(), t: new Map<string, boolean>() }
  /** Did this side change anything in the layer or inside it? */
  const changed = (s: 'o' | 't', key: string): boolean => {
    const memo = changedMemo[s]
    if (memo.has(key)) return memo.get(key)!
    const x = B.get(key)
    const y = idx[s].get(key)
    let r = true
    if (x && y) {
      const kx = x.children.map((c) => c.key)
      const ky = y.children.map((c) => c.key)
      r = x.leaf !== y.leaf || !sameMap(entries(x), entries(y)) || kx.length !== ky.length || kx.some((k, i) => k !== ky[i]) || y.children.some((c) => changed(s, c.key))
    }
    memo.set(key, r)
    return r
  }

  const conflicts: LayerConflict[] = []
  const pathOf = (l: Layer) => {
    const names: string[] = []
    for (let x: Layer | null = l; x && x.parent; x = x.parent) names.unshift(x.name)
    return names
  }
  const pick = (key: string, prop?: string): 'ours' | 'theirs' => {
    const c = choices[key]
    if (!c) return 'ours'
    if (typeof c === 'string') return c
    return (prop && c[prop]) || 'ours'
  }

  const parentOf = (s: Side, key: string) => idx[s].get(key)?.parent?.key ?? null

  // ---------- which layers stay ----------
  /** Highest layer (this one or an ancestor) that one side deleted along with this one and the other kept. */
  const topGone = (key: string, other: Map<string, Layer>, keeper: Map<string, Layer>) => {
    let k = key
    for (;;) {
      const p = B.get(k)?.parent
      if (!p || p === docs.b.body || other.has(p.key) || !keeper.has(p.key)) return k
      k = p.key
    }
  }
  const fate = new Map<string, boolean>()
  const keepTop = (top: string, deleter: 'o' | 't'): boolean => {
    if (fate.has(top)) return fate.get(top)!
    const keeper = deleter === 'o' ? 't' : 'o'
    const l = idx[keeper].get(top)!
    let keep = false
    // Changed, or moved somewhere else, by the side that kept it
    if (!l.atom && (changed(keeper, top) || parentOf(keeper, top) !== parentOf('b', top))) {
      const key = `${top}:del`
      conflicts.push({ key, kind: deleter === 't' ? 'deleted-by-them' : 'deleted-by-us', title: l.name, path: pathOf(l), mark: top, props: [] })
      // ours = what we did: keep it when they deleted it, delete it when we did
      keep = pick(key) === (deleter === 't' ? 'ours' : 'theirs')
    }
    fate.set(top, keep)
    return keep
  }
  const exists = (key: string): boolean => {
    if (key === 'body') return true
    if (!B.has(key)) return O.has(key) || T.has(key)
    const inO = O.has(key)
    const inT = T.has(key)
    if (inO && inT) return true
    if (!inO && !inT) return false
    return inO ? keepTop(topGone(key, T, O), 't') : keepTop(topGone(key, O, T), 'o')
  }

  // ---------- where each layer goes ----------
  const keys = new Set<string>([...B.keys(), ...O.keys(), ...T.keys()])
  keys.delete('body')
  const live = [...keys].filter(exists)
  const liveSet = new Set(live)
  const parentChoice = new Map<string, (string | null)[]>()
  for (const key of live) {
    const pb = parentOf('b', key)
    const po = parentOf('o', key)
    const pt = parentOf('t', key)
    let first: string | null
    if (!O.has(key)) first = pt
    else if (!T.has(key)) first = po
    else if (po === pt || pt === pb) first = po
    else if (po === pb) first = pt
    else {
      const l = O.get(key)!
      const ck = `${key}:move`
      conflicts.push({ key: ck, kind: 'move', title: l.name, path: pathOf(l), mark: key, props: [{ prop: 'parent', base: B.get(pb ?? '')?.name ?? null, ours: O.get(po ?? '')?.name ?? null, theirs: T.get(pt ?? '')?.name ?? null }] })
      first = pick(ck) === 'theirs' ? pt : po
    }
    parentChoice.set(key, [first, po, pt, pb])
  }
  // A layer whose parent is gone (or that ended up inside itself) goes to its next possible parent.
  const parent = new Map<string, string>()
  for (const key of live) parent.set(key, parentChoice.get(key)![0] ?? 'body')
  for (let round = 0; round < 4; round++) {
    const reach = new Set<string>(['body'])
    let grew = true
    while (grew) {
      grew = false
      for (const key of live) if (!reach.has(key) && reach.has(parent.get(key)!)) (reach.add(key), (grew = true))
    }
    const lost = live.filter((k) => !reach.has(k))
    if (!lost.length) break
    for (const key of lost) {
      const next = parentChoice.get(key)!.find((p) => p && (p === 'body' || liveSet.has(p)) && reach.has(p))
      if (next) parent.set(key, next)
      else if (round === 3) liveSet.delete(key)
    }
  }

  // ---------- children order ----------
  const kids = new Map<string, string[]>()
  for (const key of live) if (liveSet.has(key)) kids.set(parent.get(key)!, [...(kids.get(parent.get(key)!) ?? []), key])
  const order = (p: string): string[] => {
    const set = new Set(kids.get(p) ?? [])
    const baseKids = (B.get(p)?.children ?? []).map((c) => c.key)
    const seq = (s: Side) => {
      const out = (idx[s].get(p)?.children ?? []).map((c) => c.key).filter((k) => set.has(k))
      if (s === 'b') return out
      // A layer this side deleted but that stays (the other side changed it): back where it was.
      baseKids.forEach((k, i) => {
        if (!set.has(k) || idx[s].has(k)) return
        const prev = baseKids.slice(0, i).reverse().find((x) => out.includes(x))
        out.splice(prev ? out.indexOf(prev) + 1 : 0, 0, k)
      })
      return out
    }
    const out: string[] = []
    const add = (k: string) => !out.includes(k) && out.push(k)
    for (const c of diff3(seq('b'), seq('o'), seq('t'))) {
      // Both added or moved layers at the same place: ours first, then theirs.
      if ('ok' in c) c.ok.forEach(add)
      else (c.conflict.ours.forEach(add), c.conflict.theirs.forEach(add))
    }
    for (const k of set) add(k)
    return out
  }

  // ---------- each layer's own properties ----------
  type Own = { from: Side; values: Map<string, string>; whole?: Side }
  const ownMemo = new Map<string, Own>()
  const own = (key: string): Own => {
    if (ownMemo.has(key)) return ownMemo.get(key)!
    const x = B.get(key)
    const y = O.get(key)
    const z = T.get(key)
    let r: Own
    if (!y || !z || !x) r = { from: y ? 'o' : 't', values: entries((y ?? z)!) }
    else if (x.leaf !== y.leaf || x.leaf !== z.leaf || y.leaf !== z.leaf) {
      // A text layer became a container (or back) on one side: that side's layer, whole.
      const side: Side = !changed('t', key) ? 'o' : !changed('o', key) ? 't' : (() => {
        const ck = key
        conflicts.push({ key: ck, kind: 'props', title: y.name, path: pathOf(y), mark: key, props: [{ prop: 'content', base: null, ours: null, theirs: null }] })
        return pick(ck, 'content') === 'theirs' ? 't' : 'o'
      })()
      r = { from: side, values: entries(idx[side].get(key)!), whole: side }
    } else {
      const eb = entries(x)
      const eo = entries(y)
      const et = entries(z)
      const values = new Map<string, string>()
      const props: LayerConflict['props'] = []
      for (const k of new Set([...eb.keys(), ...eo.keys(), ...et.keys()])) {
        const vb = eb.get(k)
        const vo = eo.get(k)
        const vt = et.get(k)
        let v: string | undefined
        if (vo === vt || vt === vb) v = vo
        else if (vo === vb) v = vt
        else {
          const prop = k === 'a:layer-name' ? 'name' : propLabel(k)
          props.push({ prop, base: vb ?? null, ours: vo ?? null, theirs: vt ?? null })
          v = pick(key, prop) === 'theirs' ? vt : vo
        }
        if (v !== undefined) values.set(k, v)
      }
      if (props.length) conflicts.push({ key, kind: 'props', title: y.name, path: pathOf(y), mark: key, props })
      r = { from: 'o', values }
    }
    ownMemo.set(key, r)
    return r
  }

  // ---------- writing it out ----------
  const src = (s: Side) => docs[s].html
  const emit = (key: string, mark: boolean): { text: string; side: Side; pristine: boolean } => {
    const o = own(key)
    // The layer is written from ours when we have it, else from theirs (or the whole of one side).
    const lSide: Side = o.whole ?? (O.has(key) ? 'o' : 't')
    const l = idx[lSide].get(key)!
    const s = src(lSide)
    if (l.atom) return { text: s.slice(l.start, l.end), side: lSide, pristine: true }
    if (o.whole) {
      const text = s.slice(l.start, l.end)
      const at = 1 + l.tag.length
      return { text: mark ? text.slice(0, at) + ` ${MARK}="${key}"` + text.slice(at) : text, side: lSide, pristine: !mark }
    }
    // Start tag: only the attributes that differ from this source are rewritten.
    const mine = entries(l)
    const want = o.values
    let tag = s.slice(l.start, l.tagEnd)
    const edits: { at: number; end: number; text: string }[] = []
    const rel = (x: number) => x - l.start
    const attrChange = (name: string, value: string | null) => {
      const loc = l.attrLoc[name.toLowerCase()]
      if (loc) {
        if (value === null) {
          let a = rel(loc.startOffset)
          while (a > 0 && /\s/.test(tag[a - 1])) a--
          edits.push({ at: a, end: rel(loc.endOffset), text: '' })
        } else edits.push({ at: rel(loc.startOffset), end: rel(loc.endOffset), text: `${name}="${escapeAttr(value)}"` })
      } else if (value !== null) edits.push({ at: 1 + l.tag.length, end: 1 + l.tag.length, text: ` ${name}="${escapeAttr(value)}"` })
    }
    let styleChanged = false
    for (const k of new Set([...mine.keys(), ...want.keys()])) {
      if (k === 'tag' || k === 'content' || mine.get(k) === want.get(k)) continue
      if (k.startsWith('s:')) styleChanged = true
      else if (k.startsWith('a:')) attrChange(k.slice(2), want.get(k) ?? null)
    }
    if (styleChanged) {
      const decls: [string, string][] = []
      for (const [p] of l.style) if (want.has(`s:${p}`)) decls.push([p, want.get(`s:${p}`)!])
      for (const [k, v] of want) if (k.startsWith('s:') && !l.style.has(k.slice(2))) decls.push([k.slice(2), v])
      attrChange('style', decls.length ? serializeStyle(decls).replace(/"/g, "'") : null)
    }
    // Keep a node id the other side gave this layer.
    const otherId = (lSide === 'o' ? T : O).get(key)?.id
    if (!l.id && otherId && key !== 'body') edits.push({ at: 1 + l.tag.length, end: 1 + l.tag.length, text: ` ${NODE_ATTR}="${otherId}"` })
    if (mark && key !== 'body') edits.push({ at: 1 + l.tag.length, end: 1 + l.tag.length, text: ` ${MARK}="${key}"` })
    let endTag = s.slice(l.innerEnd, l.end)
    const newTag = want.get('tag') ?? l.tag
    if (newTag !== l.tag) {
      edits.push({ at: 1, end: 1 + l.tag.length, text: newTag })
      endTag = endTag.replace(new RegExp(`^</${l.tag}`, 'i'), `</${newTag}`)
    }
    for (const e of edits.sort((p, q) => q.at - p.at || q.end - p.end)) tag = tag.slice(0, e.at) + e.text + tag.slice(e.end)
    let pristine = !edits.length

    // Inside: a leaf's content, or the merged children.
    let inner: string
    if (l.leaf) {
      const content = want.get('content') ?? ''
      inner = (l.content.trim() ? l.content : '') === content ? s.slice(l.innerStart, l.innerEnd) : content
      if (inner !== s.slice(l.innerStart, l.innerEnd)) pristine = false
    } else {
      const want = order(key)
      const have = l.children.map((c) => c.key)
      const parts = want.map((k) => ({ k, ...emit(k, mark) }))
      if (want.length === have.length && want.every((k, i) => k === have[i])) {
        // Same children in the same order: the original gaps between them.
        let out = ''
        let at = l.innerStart
        l.children.forEach((c, i) => {
          out += s.slice(at, c.start) + (parts[i].side === lSide ? parts[i].text : reindentTo(parts[i], c, s))
          at = c.end
          if (parts[i].side !== lSide || !parts[i].pristine) pristine = false
        })
        inner = out + s.slice(at, l.innerEnd)
      } else {
        pristine = false
        const first = l.children[0]
        const last = l.children[l.children.length - 1]
        const outer = indentAt(s, l.start)
        const lead = first ? s.slice(l.innerStart, first.start) : `\n${outer}  `
        const sep = l.children.length > 1 ? s.slice(l.children[0].end, l.children[1].start) : lead
        const tail = last ? s.slice(last.end, l.innerEnd) : `\n${outer}`
        const ws = (x: string) => (/^\s*$/.test(x) ? x : '')
        const to = ws(sep).includes('\n') ? ws(sep).slice(ws(sep).lastIndexOf('\n') + 1) : ''
        inner = want.length ? ws(lead) + parts.map((p) => reindentText(p, to)).join(ws(sep)) + ws(tail) : ''
      }
    }
    return { text: tag + inner + endTag, side: lSide, pristine: pristine && !mark }
  }
  /** A child written from another source: re-indented to where it goes. */
  const reindentText = (p: { k: string; text: string; side: Side }, to: string) => {
    const l = idx[p.side].get(p.k)
    if (!l) return p.text
    const from = indentAt(src(p.side), l.start)
    return from === to ? p.text : reindent(p.text, from, to)
  }
  const reindentTo = (p: { k: string; text: string; side: Side }, at: Layer, s: string) => reindentText(p, indentAt(s, at.start))

  // ---------- <head> and the rest: merged as lines ----------
  const outside = (d: LayerDoc) => [d.html.slice(0, d.body!.start), d.html.slice(d.body!.end)]
  const [hb, fb] = outside(docs.b)
  const [ho, fo] = outside(docs.o)
  const [ht, ft] = outside(docs.t)
  const frameName = docs.o.title ?? 'Frame'
  const head = mergeText(hb, ho, ht, 'head', choices, conflicts, frameName, headKey)
  const foot = mergeText(fb, fo, ft, 'foot', choices, conflicts, frameName)

  const build = (mark: boolean) => head + emit('body', mark).text + foot
  const text = build(false)
  const result = build(true)
  return {
    text,
    conflicts: dedupe(conflicts),
    marked: {
      ours: markLayers(docs.o),
      theirs: markLayers(docs.t),
      result
    }
  }
}

/** The same conflict found twice (emit runs twice): keep one. */
const dedupe = (cs: LayerConflict[]) => {
  const seen = new Set<string>()
  return cs.filter((c) => !seen.has(c.key) && !!seen.add(c.key))
}

/** What a line is about, so two changed lines next to each other don't conflict: e.g. a token or the frame's name. */
export type LineKey = (line: string) => { key: string; label: string; value: string } | null

/** Lines of a frame's <head>: its name, size and other settings. */
export const headKey: LineKey = (line) => {
  const t = line.trim()
  let m = /^<title>([^<]*)<\/title>$/i.exec(t)
  if (m) return { key: 'title', label: 'name', value: m[1] }
  m = /^<meta\s+name=["']artboard["']\s+content=["']([^"']*)["']/i.exec(t)
  if (m) return { key: 'meta:artboard', label: 'size', value: m[1].replace('x', ' × ') }
  m = /^<meta\s+name=["']([^"']+)["']\s+content=["']([^"']*)["']/i.exec(t)
  if (m) return { key: `meta:${m[1]}`, label: m[1].replace(/^layout-grid$/, 'layout grid').replace(/^flow-start$/, 'flow'), value: m[2] }
  m = /^<(link|script)\b[^>]*\b(?:href|src)=["']([^"']+)["']/i.exec(t)
  if (m) return { key: `${m[1]}:${m[2]}`, label: m[2], value: t }
  return null
}

/** Lines of CSS: one declaration each (tokens.css): keyed by property. */
export const cssKey: LineKey = (line) => {
  const m = /^\s*(--[\w-]+|[a-z-]+)\s*:\s*(.*?);?\s*$/i.exec(line)
  return m && !line.includes('{') && !line.includes('}') ? { key: m[1], label: m[1], value: m[2] } : null
}

/**
 * Line merge of a text: a frame's <head>, tokens.css and other text files. Where both sides
 * changed the same lines and every line is keyed (`keyOf`), it merges key by key, so only what
 * both changed differently conflicts; otherwise the lines themselves are the conflict.
 */
export function mergeText(base: string, ours: string, theirs: string, key: string, choices: Record<string, MergeChoice>, conflicts: LayerConflict[], title: string, keyOf?: LineKey): string {
  if (ours === theirs || theirs === base) return ours
  if (ours === base) return theirs
  const props: LayerConflict['props'] = []
  const ch = choices[key]
  const choose = (prop: string) => (!ch ? 'ours' : typeof ch === 'string' ? ch : ch[prop] ?? 'ours')
  const used = new Set<string>()
  const unique = (p: string) => {
    let q = p
    for (let i = 2; used.has(q); i++) q = `${p} ${i}`
    used.add(q)
    return q
  }
  let out = ''
  for (const c of diff3(splitLines(base), splitLines(ours), splitLines(theirs))) {
    if ('ok' in c) {
      out += c.ok.join('')
      continue
    }
    const { ours: a, base: o, theirs: b } = c.conflict
    const keyed = (lines: string[]) => {
      const m = new Map<string, { line: string; label: string; value: string }>()
      for (const l of lines) {
        if (!l.trim()) continue
        const k = keyOf?.(l)
        if (!k || m.has(k.key)) return null
        m.set(k.key, { line: l, ...k })
      }
      return m
    }
    const [kb, ko, kt] = [keyed(o), keyed(a), keyed(b)]
    if (kb && ko && kt) {
      // Key by key: ours in our order, then what only theirs has.
      const order = [...new Set([...ko.keys(), ...kt.keys(), ...kb.keys()])]
      for (const k of order) {
        const vb = kb.get(k)?.line
        const vo = ko.get(k)?.line
        const vt = kt.get(k)?.line
        let v: string | undefined
        if (vo === vt || vt === vb) v = vo
        else if (vo === vb) v = vt
        else {
          const any = (ko.get(k) ?? kt.get(k) ?? kb.get(k))!
          const prop = unique(any.label)
          props.push({ prop, base: kb.get(k)?.value ?? null, ours: ko.get(k)?.value ?? null, theirs: kt.get(k)?.value ?? null })
          v = choose(prop) === 'theirs' ? vt : vo
        }
        if (v !== undefined) out += v
      }
      continue
    }
    const prop = unique('lines')
    props.push({ prop, base: o.join('').trim(), ours: a.join('').trim(), theirs: b.join('').trim() })
    out += (choose(prop) === 'theirs' ? b : a).join('')
  }
  if (props.length) conflicts.push({ key, kind: 'props', title, path: [], props })
  return out
}

/** A file whose source has no <body>: merged as lines. */
function textFallback(base: string, ours: string, theirs: string, choices: Record<string, MergeChoice>) {
  const conflicts: LayerConflict[] = []
  const text = mergeText(base, ours, theirs, 'text', choices, conflicts, 'File', headKey)
  return { text, conflicts, marked: { ours, theirs, result: text } }
}
