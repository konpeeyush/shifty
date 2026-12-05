import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import type { Snapshot } from '../shared/types'
import { allSourceFiles } from './components'

/**
 * Version history (#14): local snapshots of the design sources (frames, main components,
 * tokens.css, DESIGN.md) in `.canvas/history/`, never in git (`.canvas/.gitignore`).
 * Content-addressed: file contents live once in `blobs/<sha1>`, each snapshot is a small
 * manifest `<id>.json` mapping paths to blobs, and `index.json` lists the snapshots.
 * Images in assets/ are not snapshotted (they rarely change and can be large).
 */

const DIR = join('.canvas', 'history')
const KEEP_UNNAMED = 150

interface Manifest {
  files: Record<string, string>
}

const sha = (s: string) => createHash('sha1').update(s).digest('hex')
const dirOf = (root: string) => join(root, DIR)
const blobPath = (root: string, h: string) => join(dirOf(root), 'blobs', h)
const indexPath = (root: string) => join(dirOf(root), 'index.json')
const manifestPath = (root: string, id: string) => join(dirOf(root), `${id.replace(/[^\w-]/g, '')}.json`)

/** One history operation at a time per app (snapshots and restores read and write the same files). */
let queue: Promise<unknown> = Promise.resolve()
const serial = <T,>(fn: () => Promise<T>): Promise<T> => {
  const run = queue.then(fn, fn)
  queue = run.catch(() => undefined)
  return run
}

export async function trackedFiles(root: string): Promise<string[]> {
  const out = await allSourceFiles(root)
  for (const f of ['tokens.css', 'DESIGN.md']) if (await fs.stat(join(root, f)).then((s) => s.isFile(), () => false)) out.push(f)
  return out
}

async function currentFiles(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const f of await trackedFiles(root)) {
    const text = await fs.readFile(join(root, f), 'utf8').catch(() => null)
    if (text !== null) out.set(f, text)
  }
  return out
}

export async function listSnapshots(root: string): Promise<Snapshot[]> {
  try {
    const list = JSON.parse(await fs.readFile(indexPath(root), 'utf8'))
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

async function readManifest(root: string, id: string): Promise<Manifest | null> {
  try {
    return JSON.parse(await fs.readFile(manifestPath(root, id), 'utf8'))
  } catch {
    return null
  }
}

function diff(prev: Record<string, string>, next: Record<string, string>): Snapshot['changed'] {
  const out: Snapshot['changed'] = []
  for (const f of Object.keys(next)) {
    if (!(f in prev)) out.push({ file: f, kind: 'added' })
    else if (prev[f] !== next[f]) out.push({ file: f, kind: 'modified' })
  }
  for (const f of Object.keys(prev)) if (!(f in next)) out.push({ file: f, kind: 'removed' })
  return out.sort((a, b) => a.file.localeCompare(b.file, undefined, { numeric: true }))
}

const newId = () => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${randomBytes(2).toString('hex')}`
}

async function ensureIgnored(root: string) {
  const p = join(root, '.canvas', '.gitignore')
  const cur = await fs.readFile(p, 'utf8').catch(() => '')
  if (!/^history\/?$/m.test(cur)) await fs.writeFile(p, `${cur.replace(/\s*$/, cur ? '\n' : '')}history/\n`)
}

async function snapshotNow(root: string, reason: Snapshot['reason'], name?: string): Promise<Snapshot | null> {
  const files = await currentFiles(root)
  if (!files.size) return null
  const list = await listSnapshots(root)
  const last = list[list.length - 1]
  const prev = last ? ((await readManifest(root, last.id))?.files ?? {}) : {}
  const manifest: Manifest = { files: {} }
  for (const [f, text] of files) manifest.files[f] = sha(text)
  const changed = diff(prev, manifest.files)
  if (last && !changed.length) {
    // Nothing new: naming it names the latest snapshot.
    if (name && !last.name) {
      last.name = name
      await fs.writeFile(indexPath(root), JSON.stringify(list, null, 1))
      return last
    }
    if (!name) return null
  }
  await fs.mkdir(join(dirOf(root), 'blobs'), { recursive: true })
  await ensureIgnored(root)
  for (const [f, text] of files) {
    const p = blobPath(root, manifest.files[f])
    if (!(await fs.access(p).then(() => true, () => false))) await fs.writeFile(p, text)
  }
  const snap: Snapshot = { id: newId(), at: Date.now(), reason, changed: last ? changed : [], fileCount: files.size, ...(name ? { name } : {}) }
  await fs.writeFile(manifestPath(root, snap.id), JSON.stringify(manifest))
  list.push(snap)
  await fs.writeFile(indexPath(root), JSON.stringify(prune(list), null, 1))
  await gc(root, list)
  return snap
}

/** Keeps every named snapshot and the newest unnamed ones. */
function prune(list: Snapshot[]): Snapshot[] {
  const unnamed = list.filter((s) => !s.name)
  if (unnamed.length <= KEEP_UNNAMED) return list
  const drop = new Set(unnamed.slice(0, unnamed.length - KEEP_UNNAMED).map((s) => s.id))
  const kept = list.filter((s) => !drop.has(s.id))
  list.splice(0, list.length, ...kept)
  return list
}

/** Removes manifests no longer listed and blobs no manifest uses. */
async function gc(root: string, list: Snapshot[]) {
  const ids = new Set(list.map((s) => s.id))
  const entries = await fs.readdir(dirOf(root)).catch(() => [] as string[])
  const stale = entries.filter((f) => f.endsWith('.json') && f !== 'index.json' && !ids.has(f.slice(0, -5)))
  if (!stale.length) return
  for (const f of stale) await fs.rm(join(dirOf(root), f), { force: true })
  const used = new Set<string>()
  for (const s of list) for (const h of Object.values((await readManifest(root, s.id))?.files ?? {})) used.add(h)
  for (const b of await fs.readdir(join(dirOf(root), 'blobs')).catch(() => [] as string[])) {
    if (!used.has(b)) await fs.rm(blobPath(root, b), { force: true })
  }
}

/** Takes a snapshot if anything changed since the last one (always when named). */
export const snapshot = (root: string, reason: Snapshot['reason'], name?: string) => serial(() => snapshotNow(root, reason, name))

export const renameSnapshot = (root: string, id: string, name: string) =>
  serial(async () => {
    const list = await listSnapshots(root)
    const s = list.find((x) => x.id === id)
    if (!s) return list
    if (name.trim()) s.name = name.trim().slice(0, 80)
    else delete s.name
    await fs.writeFile(indexPath(root), JSON.stringify(list, null, 1))
    return list
  })

/** A file as it was in a snapshot (null when the snapshot doesn't have it). */
export async function snapshotFile(root: string, id: string, file: string): Promise<string | null> {
  const h = (await readManifest(root, id))?.files[file]
  return h ? fs.readFile(blobPath(root, h), 'utf8').catch(() => null) : null
}

/** The snapshot's files and how each differs from the project now. */
export async function compareWithNow(root: string, id: string) {
  const m = await readManifest(root, id)
  if (!m) return null
  const now: Record<string, string> = {}
  for (const [f, text] of await currentFiles(root)) now[f] = sha(text)
  return { files: Object.keys(m.files).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), changed: diff(m.files, now) }
}

/**
 * Restores a snapshot: the whole project (frames and components that didn't exist then are
 * removed) or one file. The current state is snapshotted first, so a restore can be undone.
 */
export const restoreSnapshot = (root: string, id: string, file?: string) =>
  serial(async () => {
    const m = await readManifest(root, id)
    if (!m) throw new Error('That version no longer exists')
    await snapshotNow(root, 'before-restore')
    const write = async (f: string) => {
      const text = await fs.readFile(blobPath(root, m.files[f]), 'utf8')
      await fs.mkdir(join(root, f, '..'), { recursive: true })
      await fs.writeFile(join(root, f), text)
    }
    if (file) {
      if (!(file in m.files)) throw new Error(`${file} isn't in that version`)
      await write(file)
      return [file]
    }
    const touched: string[] = []
    const now = await currentFiles(root)
    for (const f of now.keys()) {
      if (!(f in m.files) && f !== 'DESIGN.md' && f !== 'tokens.css') {
        await fs.rm(join(root, f), { force: true })
        touched.push(f)
      }
    }
    for (const f of Object.keys(m.files)) {
      if (now.get(f) !== undefined && sha(now.get(f)!) === m.files[f]) continue
      await write(f)
      touched.push(f)
    }
    return touched
  })
