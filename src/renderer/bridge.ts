import type { ChildLayout, DropTarget, LayerNode, LinkInfo, NodeInfo, NodeStyles, Rect, VectorGeom, VectorItems } from '../shared/types'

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
  // The view a frame was last told stays in `views`: React re-registers a frame (null, then the
  // element) on every render, and a frame that reloads asks for its view again with "ready".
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
/** While a text layer is being edited: restyle the selected words (bold, italic, underline, strikeThrough, foreColor, link). */
export const formatText = (file: string, cmd: string, value?: string) => ask<boolean>(file, { dc: 'format', cmd, value })
/** Applies inline styles in the live frame only (instant feedback before the file write). */
export const previewStyles = (file: string, selector: string, changes: Record<string, string | null>) =>
  ask<NodeInfo>(file, { dc: 'preview', selector, changes })
/** Layers touched by a drag-select box (artboard-local rect). */
export const marqueeNodes = (file: string, rect: Rect) => ask<NodeInfo[]>(file, { dc: 'marquee', rect })
/** Sets an attribute in the live frame only (instant feedback, e.g. shader settings). */
export const previewAttr = (file: string, selector: string, name: string, value: string | null) =>
  ask<boolean>(file, { dc: 'attr', selector, name, value })
/** A shape's points and matrices, for point editing and moving (an SVG with one shape gives that shape). */
export const vectorGeom = (file: string, selector: string) => ask<VectorGeom>(file, { dc: 'vgeom', selector })
/** The outlines of selected layers (null for one that isn't a vector or drawn shape), for Flatten and path operations. */
export const vectorItems = (file: string, selectors: string[]) => ask<(VectorItems | null)[]>(file, { dc: 'vitems', selectors })
/** The shape inside the SVG of `selector` at a frame point (x, y), for entering an icon. */
export const vectorPartAt = (file: string, selector: string, x: number, y: number) => ask<NodeInfo>(file, { dc: 'part', selector, x, y })
export const startTextEdit = (file: string, selector: string) => ask<boolean>(file, { dc: 'editText', selector })
/** The container a layer dragged to artboard-local (x, y) would land in, ignoring the dragged layers. */
export const dropTarget = (file: string, x: number, y: number, exclude: string[]) => ask<DropTarget>(file, { dc: 'drop', x, y, exclude })
/** Where these layers are in a frame (null for one that isn't there), e.g. the changes Source control outlines. */
export const frameRects = (file: string, selectors: string[]) => ask<(Rect | null)[]>(file, { dc: 'rects', selectors })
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

// ---------- what each frame can see (shaders pause when they can't be seen, see runtime/shaders.ts) ----------

type FrameView = { visible: boolean; scale: number }
const views = new Map<string, FrameView>()
/** The whole canvas is out of sight (Home, Design mode, Present over it). */
let framesHidden = false
/** Animated fills wanted at all (View → Animated Fills). */
let framesAnimate = true
/** The canvas is zooming or panning: shaders hold still until it stops. */
let framesMoving = false

const postView = (file: string) => {
  const win = frames.get(file)?.contentWindow
  const v = views.get(file)
  if (!win) return
  win.postMessage({ dc: 'view', visible: !framesHidden && (v?.visible ?? true), scale: v?.scale ?? 1, animate: framesAnimate, moving: framesMoving }, '*')
}

/** Tells a frame whether it is on screen and at what scale it shows (only sends changes; while the canvas moves, once it stops). */
export function setFrameView(file: string, visible: boolean, scale: number) {
  const prev = views.get(file)
  const s = Math.round(scale * 100) / 100
  if (prev && prev.visible === visible && prev.scale === s) return
  views.set(file, { visible, scale: s })
  if (!framesMoving) postView(file)
}
/** The canvas started or stopped moving (zoom, pan, fit); stopping sends every frame its final view. */
export function setFramesMoving(moving: boolean) {
  if (framesMoving === moving) return
  framesMoving = moving
  for (const file of frames.keys()) postView(file)
}
export function setFramesHidden(hidden: boolean) {
  if (framesHidden === hidden) return
  framesHidden = hidden
  for (const file of frames.keys()) postView(file)
}
export function setFramesAnimate(on: boolean) {
  if (framesAnimate === on) return
  framesAnimate = on
  for (const file of frames.keys()) postView(file)
}
// A frame that (re)loads starts with defaults: tell it what we know.
readyListeners.add(postView)

/** Parent selector, or null if the selector is already a top-level element. */
/**
 * The outermost <svg> a selector is inside (the selector itself when it isn't): HTML layers go
 * next to an SVG, never into it.
 */
export function vectorRoot(selector: string): string {
  const steps = selector.split(' > ')
  const i = steps.findIndex((s) => /^svg:nth-child\(/.test(s))
  return i === -1 ? selector : steps.slice(0, i + 1).join(' > ')
}

/** Markup that belongs inside an SVG (a copied path or group), not next to it. */
export const isSvgShapeHtml = (html: string) => /^<(path|g|circle|ellipse|rect|line|polyline|polygon|text)[\s>/]/i.test(html.trim())

export function parentSelector(selector: string): string | null {
  const i = selector.lastIndexOf(' > ')
  const parent = i === -1 ? null : selector.slice(0, i)
  return parent && parent !== 'body' ? parent : null
}
