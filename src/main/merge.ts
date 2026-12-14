import * as fs from 'node:fs'
import { join } from 'node:path'
import git from 'isomorphic-git'
import { cssKey, mergeHtml, mergeText, type LayerConflict } from './layerMerge'
import type { MergeChoice, MergeConflict, MergeSession } from '../shared/types'

/**
 * Sync's merge, on isomorphic-git's objects: a three-way merge of two commits' trees, file by
 * file. Files both sides changed merge by kind: design files by layer (layerMerge.ts),
 * tokens.css by token, JSON by key, other text by line, anything else whole. Conflicts are
 * resolved with choices (ours / theirs, per conflict or per property); the merge commit is then
 * written with both parents. While conflicts are open the session is kept in .canvas/merge.json.
 */

interface Entry {
  oid: string
  mode: string
  type: 'blob' | 'tree' | 'commit'
}

export interface FilePlan {
  path: string
  /** What goes in the merged tree: an existing object, a merged text, or nothing (deleted) */
  result: { oid: string; mode: string; type: Entry['type'] } | { text: string; mode: string } | null
  conflicts: MergeConflict[]
  /** Both sides changed it: merged by layer / key / line */
  merged: boolean
  name?: string
  /** Previews with data-mid marks (design files) */
  marked?: { ours: string; theirs: string; result: string }
}

export interface MergePlan {
  base: string | null
  files: FilePlan[]
  conflicts: MergeConflict[]
}

/** Every file of a commit: path → object. */
export async function flatTree(dir: string, oid: string | null): Promise<Map<string, Entry>> {
  const out = new Map<string, Entry>()
  if (!oid) return out
  const walk = async (tree: string, prefix: string) => {
    const { tree: entries } = await git.readTree({ fs, dir, oid: tree })
    for (const e of entries) {
      const p = prefix + e.path
      if (e.type === 'tree') await walk(e.oid, `${p}/`)
      else out.set(p, { oid: e.oid, mode: e.mode, type: e.type })
    }
  }
  const { commit } = await git.readCommit({ fs, dir, oid })
  await walk(commit.tree, '')
  return out
}

const readText = async (dir: string, oid: string) => Buffer.from((await git.readBlob({ fs, dir, oid })).blob).toString('utf8')
const readBytes = async (dir: string, oid: string) => (await git.readBlob({ fs, dir, oid })).blob

/** Text we can merge: no NUL bytes and not a known binary type. */
const isTextPath = (p: string) => !/\.(png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp4|mov|webm|mp3|wav|pdf|zip|psd|fig|sketch)$/i.test(p)
const looksBinary = (b: Uint8Array) => b.subarray(0, 8000).includes(0)

const frameName = (html: string, path: string) => /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() || path.replace(/^.*\//, '').replace(/\.html?$/i, '')

/** Three-way merge of JSON values by key; what both changed differently is a conflict (key path). */
function mergeJson(base: string, ours: string, theirs: string, key: string, choices: Record<string, MergeChoice>, conflicts: LayerConflict[], title: string): string | null {
  let b: unknown, o: unknown, t: unknown
  try {
    b = JSON.parse(base || 'null')
    o = JSON.parse(ours)
    t = JSON.parse(theirs)
  } catch {
    return null
  }
  const eq = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y)
  const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
  const props: LayerConflict['props'] = []
  const ch = choices[key]
  const choose = (prop: string) => (!ch ? 'ours' : typeof ch === 'string' ? ch : ch[prop] ?? 'ours')
  const m3 = (x: unknown, y: unknown, z: unknown, path: string): unknown => {
    if (eq(y, z) || eq(z, x)) return y
    if (eq(y, x)) return z
    if (isObj(y) && isObj(z) && (x === undefined || isObj(x))) {
      const out: Record<string, unknown> = {}
      const bx = (x ?? {}) as Record<string, unknown>
      for (const k of new Set([...Object.keys(y), ...Object.keys(z), ...Object.keys(bx)])) {
        const v = m3(bx[k], y[k], z[k], path ? `${path}.${k}` : k)
        if (v !== undefined) out[k] = v
      }
      return out
    }
    const prop = path || 'value'
    const show = (v: unknown) => (v === undefined ? null : JSON.stringify(v))
    props.push({ prop, base: show(x), ours: show(y), theirs: show(z) })
    return choose(prop) === 'theirs' ? z : y
  }
  const merged = m3(b, o, t, '')
  if (props.length) conflicts.push({ key, kind: 'value', title, path: [], props })
  const indent = /\n(\s+)"/.exec(ours)?.[1] ?? '  '
  return JSON.stringify(merged, null, indent.includes('\t') ? '\t' : indent.length) + (ours.endsWith('\n') ? '\n' : '')
}

/**
 * Plans the merge of `theirs` into `ours`: what each file becomes, and the conflicts. With
 * choices for every conflict the plan is complete; without, ours wins where they conflict.
 */
export async function planMerge(dir: string, ours: string, theirs: string, choices: Record<string, MergeChoice> = {}): Promise<MergePlan> {
  const [base] = await git.findMergeBase({ fs, dir, oids: [ours, theirs] }).catch(() => [null])
  const [B, O, T] = await Promise.all([flatTree(dir, base ?? null), flatTree(dir, ours), flatTree(dir, theirs)])
  const files: FilePlan[] = []
  const conflicts: MergeConflict[] = []
  const paths = [...new Set([...B.keys(), ...O.keys(), ...T.keys()])].sort()
  for (const path of paths) {
    const b = B.get(path)
    const o = O.get(path)
    const t = T.get(path)
    const same = (x?: Entry, y?: Entry) => x?.oid === y?.oid && x?.mode === y?.mode
    const take = (e?: Entry) => (e ? { oid: e.oid, mode: e.mode, type: e.type } : null)
    if (same(o, t) || same(t, b)) {
      files.push({ path, result: take(o), conflicts: [], merged: false })
      continue
    }
    if (same(o, b)) {
      files.push({ path, result: take(t), conflicts: [], merged: false })
      continue
    }
    // Both changed this file.
    const choice = (id: string) => (typeof choices[id] === 'string' ? (choices[id] as 'ours' | 'theirs') : 'ours')
    const local: LayerConflict[] = []
    const plan: FilePlan = { path, result: null, conflicts: [], merged: true }
    if (!o || !t) {
      // Deleted on one side, changed on the other
      const html = /\.html?$/i.test(path) && (o ?? t)!.type === 'blob' ? await readText(dir, (o ?? t)!.oid) : null
      plan.name = html ? frameName(html, path) : undefined
      local.push({ key: 'file', kind: o ? 'deleted-by-them' : 'deleted-by-us', title: plan.name ?? path, path: [], props: [] })
      plan.result = choice(`${path}#file`) === 'theirs' ? take(t) : take(o)
    } else if (o.type !== 'blob' || t.type !== 'blob' || !isTextPath(path) || (b && b.type !== 'blob')) {
      local.push({ key: 'file', kind: 'file', title: path, path: [], props: [] })
      plan.result = choice(`${path}#file`) === 'theirs' ? take(t) : take(o)
    } else {
      const [ob, tb] = await Promise.all([readBytes(dir, o.oid), readBytes(dir, t.oid)])
      const bt = b ? await readText(dir, b.oid) : null
      const ot = Buffer.from(ob).toString('utf8')
      const tt = Buffer.from(tb).toString('utf8')
      const mode = o.mode === b?.mode ? t.mode : o.mode
      const scoped = Object.fromEntries(Object.entries(choices).filter(([k]) => k.startsWith(`${path}#`)).map(([k, v]) => [k.slice(path.length + 1), v]))
      if (looksBinary(ob) || looksBinary(tb) || bt === null) {
        // Binary, or a file both added: one side whole
        local.push({ key: 'file', kind: 'file', title: path, path: [], props: [] })
        plan.result = choice(`${path}#file`) === 'theirs' ? take(t) : take(o)
        if (/\.html?$/i.test(path)) plan.name = frameName(ot, path)
      } else if (/\.html?$/i.test(path)) {
        const r = mergeHtml(bt, ot, tt, scoped)
        local.push(...r.conflicts)
        plan.result = { text: r.text, mode }
        plan.name = frameName(ot, path)
        plan.marked = r.marked
      } else if (/\.json$/i.test(path)) {
        const text = mergeJson(bt, ot, tt, 'json', scoped, local, path) ?? mergeText(bt, ot, tt, 'text', scoped, local, path)
        plan.result = { text, mode }
      } else {
        plan.result = { text: mergeText(bt, ot, tt, 'text', scoped, local, path, /\.css$/i.test(path) ? cssKey : undefined), mode }
      }
    }
    plan.conflicts = local.map((c) => ({ ...c, id: `${path}#${c.key}`, file: path }))
    conflicts.push(...plan.conflicts)
    files.push(plan)
  }
  return { base: base ?? null, files, conflicts }
}

/** Is every conflict decided (every property of a per-property choice)? */
export function undecided(plan: MergePlan, choices: Record<string, MergeChoice>): MergeConflict[] {
  return plan.conflicts.filter((c) => {
    const ch = choices[c.id]
    if (!ch) return true
    if (typeof ch === 'string') return false
    return c.props.some((p) => !ch[p.prop])
  })
}

/** Writes nested trees from path → object and returns the root tree's oid. */
export async function writeTree(dir: string, files: Map<string, { oid: string; mode: string; type: Entry['type'] }>): Promise<string> {
  type Dir = { files: Map<string, { oid: string; mode: string; type: Entry['type'] }>; dirs: Map<string, Dir> }
  const root: Dir = { files: new Map(), dirs: new Map() }
  for (const [path, e] of files) {
    const parts = path.split('/')
    let d = root
    for (const p of parts.slice(0, -1)) {
      if (!d.dirs.has(p)) d.dirs.set(p, { files: new Map(), dirs: new Map() })
      d = d.dirs.get(p)!
    }
    d.files.set(parts[parts.length - 1], e)
  }
  const write = async (d: Dir): Promise<string> => {
    const tree: { mode: string; path: string; oid: string; type: Entry['type'] }[] = []
    for (const [name, sub] of d.dirs) tree.push({ mode: '040000', path: name, oid: await write(sub), type: 'tree' })
    for (const [name, e] of d.files) tree.push({ mode: e.mode, path: name, oid: e.oid, type: e.type })
    return git.writeTree({ fs, dir, tree })
  }
  return write(root)
}

/** Writes the merge commit (both parents) on `branch` and checks it out. Every conflict must be decided. */
export async function commitMerge(dir: string, branch: string, ours: string, theirs: string, choices: Record<string, MergeChoice>, author: { name: string; email: string }, message: string): Promise<string> {
  const plan = await planMerge(dir, ours, theirs, choices)
  const open = undecided(plan, choices)
  if (open.length) throw new Error(`Choose a version for ${open.length === 1 ? 'the last conflict' : `the ${open.length} conflicts left`}`)
  const out = new Map<string, { oid: string; mode: string; type: Entry['type'] }>()
  for (const f of plan.files) {
    if (!f.result) continue
    if ('text' in f.result) out.set(f.path, { oid: await git.writeBlob({ fs, dir, blob: Buffer.from(f.result.text, 'utf8') }), mode: f.result.mode, type: 'blob' })
    else out.set(f.path, f.result)
  }
  const tree = await writeTree(dir, out)
  const oid = await git.commit({ fs, dir, message, author, tree, parent: [ours, theirs], ref: `refs/heads/${branch}` })
  await git.checkout({ fs, dir, ref: branch })
  return oid
}

// ---------- the open session (.canvas/merge.json) ----------

const sessionPath = (root: string) => join(root, '.canvas', 'merge.json')

type Stored = Pick<MergeSession, 'branch' | 'ours' | 'theirs' | 'choices'>

export async function readSession(root: string): Promise<Stored | null> {
  try {
    const s = JSON.parse(await fs.promises.readFile(sessionPath(root), 'utf8')) as Stored
    return s.ours && s.theirs && s.branch ? { ...s, choices: s.choices ?? {} } : null
  } catch {
    return null
  }
}

export async function writeSession(root: string, s: Stored | null) {
  if (!s) return fs.promises.rm(sessionPath(root), { force: true })
  await fs.promises.mkdir(join(root, '.canvas'), { recursive: true })
  await fs.promises.writeFile(sessionPath(root), JSON.stringify(s, null, 2) + '\n')
}

/** The session as the conflicts view shows it. */
export async function describe(root: string, s: Stored): Promise<MergeSession & { plan: MergePlan }> {
  const plan = await planMerge(root, s.ours, s.theirs, s.choices)
  return {
    ...s,
    plan,
    conflicts: plan.conflicts,
    files: plan.files
      .filter((f) => f.merged)
      .map((f) => {
        const m = f.marked?.result.match(/<meta\s+name=["']artboard["']\s+content=["'](\d+)x(\d+)["']/i)
        return { path: f.path, name: f.name, conflicts: f.conflicts.length, size: m ? { width: +m[1], height: +m[2] } : undefined }
      })
  }
}
