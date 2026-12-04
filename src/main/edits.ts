import { promises as fs } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import type { EditOp } from '../shared/types'
import {
  appendChild,
  getOuterHTML,
  insertAt,
  moveElementTo,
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
  setTitle
} from './patch'

/**
 * Applies in-app edits to design files and keeps an undo/redo history of whole-file
 * snapshots. Rapid edits to the same thing (e.g. dragging a slider) merge into one step.
 */

interface Entry {
  file: string
  before: string
  after: string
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

function abs(root: string, file: string) {
  const p = resolve(root, file)
  if (!p.startsWith(join(root, 'design') + sep) || !/\.html?$/i.test(p)) throw new Error('Not a design file')
  return p
}

let lastIndex: number | undefined
let lastSelector: string | undefined

function apply(html: string, op: EditOp): string {
  switch (op.kind) {
    case 'insertAfter':
      return insertAfter(html, op.selector, op.html)
    case 'append':
      return appendChild(html, op.selector, op.html)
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
      const r = insertAt(html, op.parent, op.index, op.html)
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
  await fs.writeFile(p, after)
  const key = keyOf(file, ops)
  const last = undoStack[undoStack.length - 1]
  const now = Date.now()
  if (last && last.key === key && last.after === before && now - last.at < MERGE_MS) {
    last.after = after
    last.at = now
  } else {
    undoStack.push({ file, before, after, key, at: now })
    if (undoStack.length > LIMIT) undoStack.shift()
  }
  redoStack = []
  notifyHistory()
  return result
}

export async function readSource(root: string, file: string, selector: string): Promise<string> {
  return getOuterHTML(await fs.readFile(abs(root, file), 'utf8'), selector)
}

/** Returns the file that changed, or an error message if the file was edited elsewhere since. */
async function step(root: string, from: Entry[], to: Entry[], dir: 'undo' | 'redo') {
  const e = from.pop()
  if (!e) return { file: null }
  const p = abs(root, e.file)
  const current = await fs.readFile(p, 'utf8').catch(() => null)
  const expected = dir === 'undo' ? e.after : e.before
  if (current !== expected) {
    // Someone (usually the agent) changed the file since; don't clobber their work.
    resetHistory()
    return { file: null, error: `${e.file} was changed outside the app, so the history was cleared.` }
  }
  await fs.writeFile(p, dir === 'undo' ? e.before : e.after)
  e.at = 0 // never merge into a restored entry
  to.push(e)
  notifyHistory()
  return { file: e.file }
}

export const undo = (root: string) => serial(() => step(root, undoStack, redoStack, 'undo'))
export const redo = (root: string) => serial(() => step(root, redoStack, undoStack, 'redo'))
