import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Comment } from '../shared/types'

/**
 * Review comments (#10) in `.canvas/comments.json`: `{ "comments": [...] }`. Each one points at a
 * layer by file + selector, plus its layer path and a text snippet so the app can find the layer
 * again after edits move it (the renderer re-finds and saves the new selector).
 */

const pathOf = (root: string) => join(root, '.canvas', 'comments.json')

export async function readComments(root: string): Promise<Comment[]> {
  try {
    const data = JSON.parse(await fs.readFile(pathOf(root), 'utf8'))
    return Array.isArray(data?.comments) ? data.comments.filter((c: Comment) => c && typeof c.id === 'string') : []
  } catch {
    return []
  }
}

async function writeComments(root: string, list: Comment[]) {
  await fs.mkdir(dirname(pathOf(root)), { recursive: true })
  await fs.writeFile(pathOf(root), JSON.stringify({ comments: list }, null, 2) + '\n')
}

/** One write at a time (adding while a pin's selector is being updated must not lose either). */
let queue: Promise<unknown> = Promise.resolve()
const serial = <T,>(fn: () => Promise<T>): Promise<T> => {
  const run = queue.then(fn, fn)
  queue = run.catch(() => undefined)
  return run
}

const clean = (c: Partial<Comment>) => ({
  ...(c.file !== undefined ? { file: String(c.file) } : {}),
  ...(c.selector !== undefined ? { selector: c.selector ? String(c.selector) : null } : {}),
  ...(c.path !== undefined ? { path: String(c.path).slice(0, 300) } : {}),
  ...(c.snippet !== undefined ? { snippet: String(c.snippet).slice(0, 120) } : {}),
  ...(c.fx !== undefined ? { fx: Math.min(1, Math.max(0, Number(c.fx) || 0)) } : {}),
  ...(c.fy !== undefined ? { fy: Math.min(1, Math.max(0, Number(c.fy) || 0)) } : {}),
  ...(c.body !== undefined ? { body: String(c.body).slice(0, 4000) } : {}),
  ...(c.resolved !== undefined ? { resolved: !!c.resolved } : {}),
  ...(c.sentAt !== undefined ? { sentAt: Number(c.sentAt) || undefined } : {})
})

/** Rewrites the list in one step (GitHub sync); `fn` returns the new list. */
export const transformComments = (root: string, fn: (list: Comment[]) => Comment[] | Promise<Comment[]>) =>
  serial(async () => {
    const list = await fn(await readComments(root))
    await writeComments(root, list)
    return list
  })

export const addComment = (root: string, c: Partial<Comment>) =>
  serial(async () => {
    const list = await readComments(root)
    const item = { fx: 0, fy: 0, selector: null, body: '', file: '', ...clean(c), id: randomBytes(6).toString('hex'), createdAt: Date.now(), resolved: false } as Comment
    list.push(item)
    await writeComments(root, list)
    return item
  })

/** Updates several comments at once (e.g. re-found selectors, or "sent" on every open one). */
export const updateComments = (root: string, patches: { id: string; patch: Partial<Comment> }[]) =>
  serial(async () => {
    const list = await readComments(root)
    for (const { id, patch } of patches) {
      const i = list.findIndex((c) => c.id === id)
      if (i !== -1) list[i] = { ...list[i], ...clean(patch) }
    }
    await writeComments(root, list)
    return list
  })

export const removeComment = (root: string, id: string) =>
  serial(async () => {
    const list = (await readComments(root)).filter((c) => c.id !== id)
    await writeComments(root, list)
    return list
  })

/** Frame files were renamed or moved (page rename): keep their comments attached. */
export const moveCommentFiles = (root: string, moves: [string, string][]) =>
  serial(async () => {
    const list = await readComments(root)
    let changed = false
    for (const c of list) {
      const m = moves.find(([from]) => from === c.file)
      if (m) {
        c.file = m[1]
        changed = true
      }
    }
    if (changed) await writeComments(root, list)
  })
