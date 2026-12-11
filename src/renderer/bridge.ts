import type { ChildLayout, LayerNode, LinkInfo, NodeInfo, NodeStyles, Rect } from '../shared/types'

/**
 * Talks to the inspector script injected into each artboard iframe (see main/inspector.ts).
 * Iframes stay pointer-events: none; the canvas forwards hit tests here instead.
 */

const frames = new Map<string, HTMLIFrameElement>()
const pending = new Map<number, (data: unknown) => void>()
const readyListeners = new Set<(file: string) => void>()
type TextEvent = { file: string; selector: string; html: string | null }
const textListeners = new Set<(e: TextEvent) => void>()
let seq = 0

window.addEventListener('message', (e) => {
  const m = e.data
  if (!m || typeof m !== 'object' || !('dc' in m)) return
  if (m.dc === 'reply') {
    pending.get(m.id)?.(m.data)
    pending.delete(m.id)
  } else if (m.dc === 'textCommit' || m.dc === 'textCancel') {
    for (const [file, el] of frames) {
      if (el.contentWindow !== e.source) continue
      const ev = { file, selector: String(m.selector), html: m.dc === 'textCommit' ? String(m.html) : null }
      textListeners.forEach((l) => l(ev))
    }
  } else if (m.dc === 'ready') {
    for (const [file, el] of frames) {
      if (el.contentWindow === e.source) readyListeners.forEach((l) => l(file))
    }
  }
})

export function registerFrame(file: string, el: HTMLIFrameElement | null) {
  if (el) frames.set(file, el)
  else frames.delete(file)
}

function ask<T>(file: string, msg: Record<string, unknown>): Promise<T | null> {
  const win = frames.get(file)?.contentWindow
  if (!win) return Promise.resolve(null)
  const id = ++seq
  return new Promise((resolve) => {
    pending.set(id, resolve as (d: unknown) => void)
    win.postMessage({ ...msg, id }, '*')
    setTimeout(() => {
      if (pending.delete(id)) resolve(null)
    }, 1500)
  })
}

/** Element at artboard-local coordinates, or null for the artboard background. */
export const hitTest = (file: string, x: number, y: number) => ask<NodeInfo>(file, { dc: 'hit', x, y })
export const queryNode = (file: string, selector: string) => ask<NodeInfo>(file, { dc: 'query', selector })
export const layerTree = (file: string) => ask<LayerNode[]>(file, { dc: 'tree' })
export const childLayout = (file: string, selector: string) => ask<ChildLayout>(file, { dc: 'children', selector })
export const nodeStyles = (file: string, selector: string) => ask<NodeStyles>(file, { dc: 'styles', selector })
/** Applies inline styles in the live frame only (instant feedback before the file write). */
export const previewStyles = (file: string, selector: string, changes: Record<string, string | null>) =>
  ask<NodeInfo>(file, { dc: 'preview', selector, changes })
/** Layers touched by a drag-select box (artboard-local rect). */
export const marqueeNodes = (file: string, rect: Rect) => ask<NodeInfo[]>(file, { dc: 'marquee', rect })
/** Sets an attribute in the live frame only (instant feedback, e.g. shader settings). */
export const previewAttr = (file: string, selector: string, name: string, value: string | null) =>
  ask<boolean>(file, { dc: 'attr', selector, name, value })
export const startTextEdit = (file: string, selector: string) => ask<boolean>(file, { dc: 'editText', selector })
/** Layers with a prototype link (data-link) in a frame. */
export const frameLinks = (file: string) => ask<LinkInfo[]>(file, { dc: 'links' })
export type PinResult = { id: string; rect: Rect | null; selector: string | null; path?: string; snippet?: string; found: boolean }
/** Where comment pins go in a frame (re-finds layers that moved). */
export const framePins = (file: string, items: { id: string; selector: string | null; path?: string; snippet?: string }[]) =>
  ask<PinResult[]>(file, { dc: 'pins', items })

/** Text edit finished: html = new inner HTML, or null if cancelled / unchanged. */
export function onTextEdit(cb: (e: TextEvent) => void) {
  textListeners.add(cb)
  return () => {
    textListeners.delete(cb)
  }
}

/** Light/dark preview: sets data-theme on every frame (and on frames that load later). */
let frameTheme: 'light' | 'dark' = 'light'
export function setFrameTheme(mode: 'light' | 'dark') {
  frameTheme = mode
  for (const file of frames.keys()) ask(file, { dc: 'theme', value: mode })
}
readyListeners.add((file) => {
  if (frameTheme === 'dark') ask(file, { dc: 'theme', value: 'dark' })
})

export function focusFrame(file: string) {
  frames.get(file)?.focus()
}

/** Fires when an artboard (re)loads, e.g. after its file changed on disk. */
export function onFrameReady(cb: (file: string) => void) {
  readyListeners.add(cb)
  return () => {
    readyListeners.delete(cb)
  }
}

/**
 * The file changed on disk: the frame re-fetches it and patches its DOM in place (shaders, scroll
 * and state survive), then says "ready". false = it couldn't (reload the iframe instead).
 */
export const refreshFrame = (file: string, what: { html: boolean; tokens: boolean }) => ask<boolean>(file, { dc: 'refresh', ...what }).then((ok) => !!ok)

/** Parent selector, or null if the selector is already a top-level element. */
export function parentSelector(selector: string): string | null {
  const i = selector.lastIndexOf(' > ')
  const parent = i === -1 ? null : selector.slice(0, i)
  return parent && parent !== 'body' ? parent : null
}
