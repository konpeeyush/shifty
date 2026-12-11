import { promises as fs } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import type { EditOp, MoveAcross } from '../shared/types'
import {
  appendChild,
  getOuterHTML,
  insertAt,
  moveElementTo,
  removeElement as removeEl,
  retagElement,
  insertAfter,
  moveElement,
  replaceElement,
  unwrapElement,
  wrapElement,
  duplicateElement,
  removeElement,
  setArtboardSize,
  setAttribute,
  setInnerHTML,
  setMeta,
  ensureScript,
  setStyles,
  setTitle,
  stripNodeIds
} from './patch'
import { isComponentFile, markOverride, planSync, rebaseLinks, tokensFor } from './components'

/**
 * Applies in-app edits to design files and keeps an undo/redo history of whole-file
 * snapshots. Rapid edits to the same thing (e.g. dragging a slider) merge into one step.
 */

interface Entry {
  /** The edited file (merging key); `files` also holds instances updated by a main component edit */
  file: string
  files: { file: string; before: string; after: string }[]
  key: string
  at: number
}

const MERGE_MS = 800
const LIMIT = 200
let undoStack: Entry[] = []
let redoStack: Entry[] = []

/** Called whenever the undo/redo stacks change (the app shows it on the Undo/Redo buttons). */
let historyListener: ((h: { undo: number; redo: number }) => void) | null = null
export function onHistory(fn: (h: { undo: number; redo: number }) => void) {
  historyListener = fn
}
const notifyHistory = () => historyListener?.({ undo: undoStack.length, redo: redoStack.length })

export function resetHistory() {
  undoStack = []
  redoStack = []
  notifyHistory()
}

/** Frames (design/**) and main components (components/*.html) can be edited. */
export function abs(root: string, file: string) {
  const p = resolve(root, file)
  const ok = (p.startsWith(join(root, 'design') + sep) || p.startsWith(join(root, 'components') + sep)) && /\.html?$/i.test(p)
  if (!ok) throw new Error('Not a design file')
  return p
}

let lastIndex: number | undefined
let lastSelector: string | undefined

/** Applies one op; edits inside a component instance also record the override. */
function apply(html: string, op: EditOp): string {
  const out = applyOp(html, op)
  if ((op.kind === 'style' || op.kind === 'text' || op.kind === 'attr') && out.includes('data-component')) {
    return markOverride(out, op.selector, tokensFor(op))
  }
  return out
}

function applyOp(html: string, op: EditOp): string {
  switch (op.kind) {
    case 'insertAfter':
      return insertAfter(html, op.selector, stripNodeIds(op.html))
    case 'append':
      return appendChild(html, op.selector, stripNodeIds(op.html))
    case 'replace':
      return replaceElement(html, op.selector, op.html)
    case 'wrap':
      return wrapElement(html, op.selector)
    case 'unwrap':
      return unwrapElement(html, op.selector)
    case 'moveTo': {
      const r = moveElementTo(html, op.selector, op.parent, op.index)
      lastSelector = r.selector
      return r.html
    }
    case 'insertAt': {
      const r = insertAt(html, op.parent, op.index, stripNodeIds(op.html))
      lastSelector = r.selector
      return r.html
    }
    case 'move': {
      const r = moveElement(html, op.selector, op.to)
      lastIndex = r.index
      return r.html
    }
    case 'style':
      return setStyles(html, op.selector, op.changes)
    case 'text':
      return setInnerHTML(html, op.selector, op.html)
    case 'attr':
      return setAttribute(html, op.selector, op.name, op.value)
    case 'remove':
      return removeElement(html, op.selector)
    case 'duplicate':
      return duplicateElement(html, op.selector)
    case 'size':
      return setArtboardSize(html, op.width, op.height)
    case 'title':
      return setTitle(html, op.title)
    case 'meta':
      return setMeta(html, op.name, op.content)
    case 'script':
      return ensureScript(html, op.src)
    case 'retag':
      return retagElement(html, op.selector, op.tag)
  }
}

const keyOf = (file: string, ops: EditOp[]) =>
  file + '|' + ops.map((o) => o.kind + ('selector' in o ? o.selector : '') + (o.kind === 'style' ? Object.keys(o.changes).sort().join(',') : '')).join(';')

/**
 * Edits run one at a time: two overlapping read-modify-write cycles on the same file (e.g. two
 * lock toggles sent together) would otherwise lose one change or interleave the writes.
 */
let queue: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn)
  queue = run.catch(() => undefined)
  return run
}

/** Applies ops; for a 'move' returns the element's new 1-based index among its siblings. */
export const applyEdits = (root: string, file: string, ops: EditOp[]) => serial(() => applyEditsNow(root, file, ops))

async function applyEditsNow(root: string, file: string, ops: EditOp[]): Promise<{ index?: number; selector?: string }> {
  const p = abs(root, file)
  const before = await fs.readFile(p, 'utf8')
  lastIndex = undefined
  lastSelector = undefined
  const after = ops.reduce(apply, before)
  const result = { index: lastIndex, selector: lastSelector }
  if (after === before) return result
  // A main component changed: its instances update in the same step (one undo restores all).
  const files = [{ file, before, after }]
  if (isComponentFile(file)) {
    const name = file.replace(/^components\//, '').replace(/\.html?$/i, '')
    const sync = await planSync(root, { only: new Set([name]), override: new Map([[file, after]]) })
    for (const [f, c] of sync) if (f !== file) files.push({ file: f, ...c })
  }
  for (const f of files) await fs.writeFile(abs(root, f.file), f.after)
  const key = keyOf(file, ops)
  const last = undoStack[undoStack.length - 1]
  const now = Date.now()
  const single = files.length === 1 && last?.files.length === 1
  if (last && single && last.key === key && last.files[0].after === before && now - last.at < MERGE_MS) {
    last.files[0].after = after
    last.at = now
  } else {
    undoStack.push({ file, files, key, at: now })
    if (undoStack.length > LIMIT) undoStack.shift()
  }
  redoStack = []
  notifyHistory()
  return result
}

/**
 * Moves (or copies) a layer from one frame file into another as one undo step: removed from `from`,
 * inserted as child `index` of `parent` in `to`, with its relative links rebased for the other
 * folder. A moved layer keeps its node id (it is the same layer); a copy drops it.
 */
export const moveAcrossFiles = (root: string, m: MoveAcross) =>
  serial(async (): Promise<{ selector?: string }> => {
    if (m.from === m.to) throw new Error('Use moveTo inside one file')
    const fromPath = abs(root, m.from)
    const toPath = abs(root, m.to)
    const srcBefore = await fs.readFile(fromPath, 'utf8')
    const dstBefore = await fs.readFile(toPath, 'utf8')
    const depth = (f: string) => f.split('/').length - 1
    let fragment = rebaseLinks(getOuterHTML(srcBefore, m.selector), depth(m.from), depth(m.to))
    if (m.copy) fragment = stripNodeIds(fragment)
    const inserted = insertAt(dstBefore, m.parent, m.index, fragment)
    const srcAfter = m.copy ? srcBefore : removeEl(srcBefore, m.selector)
    const files = [{ file: m.to, before: dstBefore, after: inserted.html }]
    if (srcAfter !== srcBefore) files.push({ file: m.from, before: srcBefore, after: srcAfter })
    for (const f of files) await fs.writeFile(abs(root, f.file), f.after)
    undoStack.push({ file: m.to, files, key: `${m.to}|moveAcross`, at: 0 })
    if (undoStack.length > LIMIT) undoStack.shift()
    redoStack = []
    notifyHistory()
    return { selector: inserted.selector }
  })

/**
 * A bookkeeping change that isn't an undo step (e.g. giving a layer a node id). `fn` changes the
 * file; `snap` makes the same change to an older or newer version of it where it still applies.
 * Every undo and redo snapshot of the file gets it, so undo/redo keep the change and the history
 * still matches the file.
 */
export const quietEdit = (root: string, file: string, fn: (html: string) => string, snap: (html: string) => string = (h) => h) =>
  serial(async () => {
    const p = abs(root, file)
    const before = await fs.readFile(p, 'utf8')
    const after = fn(before)
    if (after === before) return
    await fs.writeFile(p, after)
    // Walk away from the present: each entry's far side is the next entry's near side.
    const rewrite = (stack: Entry[], near: 'after' | 'before', far: 'after' | 'before') => {
      let from = before
      let to = after
      for (let i = stack.length - 1; i >= 0; i--) {
        const f = stack[i].files.find((x) => x.file === file)
        if (!f) continue
        if (f[near] !== from) return // the chain is broken; step() will report it as before
        f[near] = to
        from = f[far]
        to = snap(f[far])
        f[far] = to
      }
    }
    rewrite(undoStack, 'after', 'before')
    rewrite(redoStack, 'before', 'after')
  })

/** Runs `fn` in the same queue as edits (for other writers of design files, e.g. instance sync). */
export const serialized = <T,>(fn: () => Promise<T>) => serial(fn)

export async function readSource(root: string, file: string, selector: string): Promise<string> {
  return getOuterHTML(await fs.readFile(abs(root, file), 'utf8'), selector)
}

/** Returns the file that changed, or an error message if the file was edited elsewhere since. */
async function step(root: string, from: Entry[], to: Entry[], dir: 'undo' | 'redo') {
  const e = from.pop()
  if (!e) return { file: null }
  for (const f of e.files) {
    const current = await fs.readFile(abs(root, f.file), 'utf8').catch(() => null)
    if (current !== (dir === 'undo' ? f.after : f.before)) {
      // Someone (usually the agent) changed the file since; don't clobber their work.
      resetHistory()
      return { file: null, error: `${f.file} was changed outside the app, so the history was cleared.` }
    }
  }
  for (const f of e.files) await fs.writeFile(abs(root, f.file), dir === 'undo' ? f.before : f.after)
  e.at = 0 // never merge into a restored entry
  to.push(e)
  notifyHistory()
  return { file: e.file }
}

export const undo = (root: string) => serial(() => step(root, undoStack, redoStack, 'undo'))
export const redo = (root: string) => serial(() => step(root, redoStack, undoStack, 'redo'))
