/**
 * The shader runtime written to <project>/assets/shifty-shaders.js (bundled by the build into
 * one script, see electron.vite.config.ts). Finds <canvas data-shader="…"> elements and draws
 * them with the Shaders engine (WebGPU):
 *   <canvas data-shader="aurora" data-colors="#7c3aed, #22d3a6, #38bdf8, #0b1026" data-speed="1">
 * - Telemetry is always off (design files stay local).
 * - prefers-reduced-motion or data-speed="0" shows a still frame.
 * - Without WebGPU the canvas falls back to a CSS gradient of its colors.
 *
 * Keeping the app responsive (issue #33):
 * - A colour or speed change updates the running shader's uniforms; the shader is only rebuilt
 *   when the preset changes. Changes are coalesced to one update per batch.
 * - Shaders pause while they can't be seen, and while the canvas moves: the canvas tells the
 *   frame where it is, how big it shows and whether it is zooming or panning right now
 *   ({ dc: 'view', visible, scale, animate, moving }), Present tells a preloaded screen when it
 *   is shown ({ dc: 'show' }), a hidden window pauses everything. Frames loaded with ?still=1
 *   (thumbnails, previews) or ?preview=1 draw one frame and stop.
 * - A shader shown small renders small: the frame waits for the canvas's first "view" before
 *   it starts, and the on-screen scale sets the pixel ratio the engine renders at. The engine
 *   reads the ratio once, when a shader starts, so a zoom across a ratio step rebuilds the
 *   shader once the canvas has stopped moving. A rebuild draws on a twin canvas behind the
 *   scenes and switches over once its first frame is in, so nothing flickers.
 * - A removed <canvas> releases its GPU resources.
 */
import { createShader } from 'shaders/js'
import { SHADER_PRESET_DEFS, type ShaderComponent } from '../shared/shaderPresets'

type Instance = Awaited<ReturnType<typeof createShader>>
type Filled = { id: string; type: string; props: Record<string, unknown>; children?: Filled[] }

interface Rec {
  /** Preset the instance was built for; another preset means a rebuild */
  preset: string
  /** The canvas this instance draws on: the layer's own, or its twin (see twinOf) */
  el: HTMLCanvasElement
  /** Pixel ratio (fraction of the device's) the instance was built at */
  ratio: number
  instance: Promise<Instance | null>
  /** Resolves once the first frame is drawn (or the shader failed) */
  ready: Promise<void>
  /** Components as last applied (to send only what changed) */
  comps: Filled[]
  /** Whether the animation loop is running */
  running: boolean
}

declare global {
  interface Window {
    __shiftyShaders?: boolean
    /** Resolves once every shader on the page has started and drawn (used by exports). */
    __shiftyShadersReady?: () => Promise<void>
    __shiftyShadersState?: () => unknown
  }
  interface HTMLCanvasElement {
    __shader?: Rec
    /** The layer canvas's twin, used while a rebuild is in progress (see twinOf) */
    __twin?: HTMLCanvasElement
  }
}

const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')
const query = new URLSearchParams(location.search)
/** Thumbnails and previews: one frame, then stop. */
const STILL = query.has('still') || query.has('preview')
/** Below this on-screen scale the last frame is enough (the canvas is a thumbnail). */
const MIN_SCALE = 0.12
/** Render at these fractions of the device pixel ratio (coarse: each change rebuilds the shader). */
const RATIO_STEPS = [0.25, 0.5, 0.75, 1]
/** A frame inside the app waits this long for its first "view" before starting anyway. */
const VIEW_WAIT_MS = 250

/** A Present screen loaded ahead (?warm=1) stays paused until it is shown. */
let shown = !query.has('warm')
/** What the app knows about this frame: on screen, how large, animations wanted at all, canvas moving. */
let view = { visible: true, scale: 1, animate: true, moving: false }
const REAL_DPR = window.devicePixelRatio || 1
let ratio = 1

const canvases = () => Array.from(document.querySelectorAll<HTMLCanvasElement>('canvas[data-shader]'))
const colorsOf = (c: HTMLCanvasElement) => (c.dataset.colors ?? '').split(',').map((s) => s.trim()).filter(Boolean)
const speedOf = (c: HTMLCanvasElement) => (STILL || reduce?.matches ? 0 : Math.max(0, parseFloat(c.dataset.speed ?? '1') || 0))

/** The preset's components with this canvas's colors and speed filled in, every component with an id. */
function build(c: HTMLCanvasElement) {
  const def = SHADER_PRESET_DEFS.find((p) => p.id === c.dataset.shader) ?? SHADER_PRESET_DEFS[0]
  const own = colorsOf(c)
  const palette = def.colors.map((d, i) => own[i] ?? d)
  const speed = speedOf(c)
  const fill = (v: unknown, key: string): unknown => {
    if (typeof v === 'string') {
      const m = /^\$c(\d+)(?:\/([0-9a-f]{2}))?$/i.exec(v)
      if (m) return (palette[Number(m[1])] ?? '#888888').slice(0, 7) + (m[2] ?? '')
      return v
    }
    if (key === 'speed' && typeof v === 'number') return v * speed
    return v
  }
  const walk = (comp: ShaderComponent, path: string): Filled => ({
    id: comp.id ?? path,
    type: comp.type,
    props: Object.fromEntries(Object.entries(comp.props).map(([k, v]) => [k, fill(v, k)])),
    children: comp.children?.map((ch, i) => walk(ch, `${path}-${i}`))
  })
  return { preset: def.id, components: def.components.map((comp, i) => walk(comp, `s${i}`)), palette }
}

const fallback = (c: HTMLCanvasElement, palette: string[]) => {
  c.style.background = `linear-gradient(135deg, ${palette.join(', ')})`
}

/** Props whose value changed, per component (flattened), in document order. */
function changed(prev: Filled[], next: Filled[]): { id: string; props: Record<string, unknown> }[] {
  const out: { id: string; props: Record<string, unknown> }[] = []
  const byId = new Map<string, Filled>()
  const index = (list: Filled[]) => list.forEach((f) => (byId.set(f.id, f), f.children && index(f.children)))
  index(prev)
  const visit = (list: Filled[]) => {
    for (const f of list) {
      const old = byId.get(f.id)
      const props: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(f.props)) if (!old || JSON.stringify(old.props[k]) !== JSON.stringify(v)) props[k] = v
      if (Object.keys(props).length) out.push({ id: f.id, props })
      if (f.children) visit(f.children)
    }
  }
  visit(next)
  return out
}

/** Whether shaders should animate right now. */
const wantRunning = () =>
  !STILL && shown && view.animate && view.visible && !view.moving && view.scale >= MIN_SCALE && document.visibilityState !== 'hidden'

/**
 * Starts or stops every shader's loop to match wantRunning(). A shader that should run but was
 * built at another ratio is rebuilt instead: the canvas only reports a still view once a zoom
 * has ended, so this happens once per gesture, never while it is moving.
 */
function applyRunning() {
  const run = wantRunning()
  for (const c of canvases()) {
    const r = c.__shader
    if (!r) continue
    if (run && r.ratio !== ratio) {
      sync(c, true)
      continue
    }
    if (r.running === run) continue
    r.running = run
    r.instance.then((inst) => {
      if (!inst || c.__shader !== r) return
      if (run) inst.resume()
      else inst.pause()
    })
  }
}

// The engine samples window.devicePixelRatio when a shader starts: a frame shown at 25 % on the
// canvas needs a quarter of the pixels, so the ratio follows the on-screen scale in coarse steps.
Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => REAL_DPR * ratio })
const applyRatio = () => {
  ratio = RATIO_STEPS.find((s) => s >= Math.min(1, Math.max(view.scale, MIN_SCALE))) ?? 1
}

/**
 * A second canvas right after the layer's own, styled the same, that the app's tools ignore
 * (data-shifty). A rebuild draws on whichever of the two is free while the other keeps showing
 * the old shader; once the new one has drawn, the old is cleared. The layer's canvas stays in
 * the document untouched, so selectors, the Layers panel and the file see one layer.
 */
function twinOf(c: HTMLCanvasElement) {
  let t = c.__twin
  if (!t || !t.isConnected) {
    t = document.createElement('canvas')
    t.setAttribute('data-shifty', '')
    t.setAttribute('aria-hidden', 'true')
    c.__twin = t
    c.after(t)
  }
  t.setAttribute('style', c.getAttribute('style') ?? '')
  t.style.pointerEvents = 'none'
  return t
}

/** Blanks a canvas that no longer draws (a destroyed shader may leave its last frame). */
const blank = (el: HTMLCanvasElement) => {
  el.style.visibility = 'hidden'
  el.width = el.width // eslint-disable-line no-self-assign
}

/** Creates the shader for a canvas, or updates the running one when only colors / speed changed. */
function sync(c: HTMLCanvasElement, rebuild = false) {
  if (!c.isConnected) return release(c)
  const { preset, components, palette } = build(c)
  const cur = c.__shader
  if (cur && cur.preset === preset && !rebuild) {
    const updates = changed(cur.comps, components)
    if (!updates.length) return
    cur.comps = components
    cur.instance.then((inst) => {
      if (!inst || c.__shader !== cur) return
      for (const u of updates) inst.update(u.id, u.props)
    })
    return
  }
  // The first build draws on the layer's canvas; a rebuild on whichever canvas is free.
  const el = cur ? (cur.el === c ? twinOf(c) : c) : c
  el.style.visibility = ''
  let done!: () => void
  const ready = new Promise<void>((r) => (done = r))
  const rec: Rec = { preset, ratio, el, comps: components, ready, running: true, instance: Promise.resolve(null) }
  const retire = () => cur?.instance.then((old) => (old?.destroy(), blank(cur.el)))
  rec.instance = (async () => {
    try {
      const inst = await createShader(el, { components } as Parameters<typeof createShader>[1], {
        disableTelemetry: true,
        onReady: () => {
          done()
          retire()
          // A still frame (thumbnail, reduced motion) needs no loop; same for a hidden frame.
          if (!wantRunning() || speedOf(c) === 0) {
            rec.running = false
            rec.instance.then((i) => i?.pause())
          }
        },
        onError: (reason) => {
          if (/unsupported|no-adapter|no-device|init-failed|device-lost|out-of-memory|gpu-error|render-failed|unrecoverable|rebuild_failed|limit-exceeded/.test(reason)) fallback(c, palette)
          done()
          retire()
        }
      })
      if (c.__shader !== rec) {
        inst.destroy() // replaced while starting
        return null
      }
      return inst
    } catch {
      fallback(c, palette)
      done()
      retire()
      return null
    }
  })()
  c.__shader = rec
}

/** A canvas left the document: free its GPU resources. */
function release(c: HTMLCanvasElement) {
  const r = c.__shader
  c.__twin?.remove()
  delete c.__twin
  if (!r) return
  delete c.__shader
  r.instance.then((inst) => inst?.destroy())
}

if (!window.__shiftyShaders) {
  window.__shiftyShaders = true

  // Inside the app, wait briefly for the canvas's first "view" so the shader starts at the right
  // size (and not at all when the frame is out of sight). Elsewhere (Present, exports, a plain
  // browser) start at once.
  let openGate!: () => void
  const gate = new Promise<void>((r) => (openGate = r))
  let gateOpen = false
  if (STILL || window.parent === window) openGate()
  else {
    const start = () => setTimeout(openGate, VIEW_WAIT_MS)
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
    else start()
  }

  // Changes are collected and applied once per batch of mutations (a colour drag changes
  // data-colors on every pointer move). A microtask, not a frame: hidden export windows have no frames.
  const dirty = new Set<HTMLCanvasElement>()
  let scheduled = false
  const flush = () => {
    scheduled = false
    if (!gateOpen) return
    const list = [...dirty]
    dirty.clear()
    list.forEach((c) => sync(c))
  }
  const mark = (c: HTMLCanvasElement) => {
    dirty.add(c)
    if (scheduled) return
    scheduled = true
    queueMicrotask(flush)
  }
  const scan = () => canvases().forEach(mark)
  gate.then(() => {
    gateOpen = true
    applyRatio()
    scan()
  })
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan)
  else scan()

  // New or removed canvases, and changed settings (the app edits data-* attributes live).
  const shaderCanvases = (n: Node): HTMLCanvasElement[] => {
    if (!(n instanceof Element)) return []
    const list = Array.from(n.querySelectorAll<HTMLCanvasElement>('canvas[data-shader]'))
    if (n instanceof HTMLCanvasElement && n.dataset.shader !== undefined) list.unshift(n)
    return list
  }
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'attributes') {
        if (m.target instanceof HTMLCanvasElement) m.target.dataset.shader !== undefined ? mark(m.target) : release(m.target)
        continue
      }
      m.removedNodes.forEach((n) => shaderCanvases(n).forEach((c) => (c.isConnected ? mark(c) : release(c))))
      m.addedNodes.forEach((n) => shaderCanvases(n).forEach(mark))
    }
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-shader', 'data-colors', 'data-speed'] })
  reduce?.addEventListener?.('change', scan)

  // The app says where this frame is and whether animations are wanted; Present says when a
  // preloaded screen is shown; a hidden window pauses everything.
  addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || typeof e.data !== 'object') return
    const d = e.data as { dc?: string; visible?: boolean; scale?: number; animate?: boolean; moving?: boolean }
    if (d.dc === 'view') {
      view = {
        visible: d.visible ?? view.visible,
        scale: typeof d.scale === 'number' && d.scale > 0 ? d.scale : view.scale,
        animate: d.animate ?? view.animate,
        moving: d.moving ?? view.moving
      }
      if (!gateOpen) return openGate() // the gate applies the ratio and starts the shaders
      applyRatio()
      applyRunning()
    } else if (d.dc === 'show') {
      shown = true
      applyRunning()
    }
  })
  document.addEventListener('visibilitychange', applyRunning)

  // For debugging in DevTools: what the runtime thinks it should be doing.
  window.__shiftyShadersState = () => ({
    still: STILL,
    shown,
    view,
    ratio,
    visibility: document.visibilityState,
    running: canvases().map((c) => ({ preset: c.dataset.shader, running: !!c.__shader?.running, ratio: c.__shader?.ratio }))
  })
  window.__shiftyShadersReady = async () => {
    await gate
    await new Promise((r) => queueMicrotask(() => r(null))) // the gate's scan has run
    await Promise.all(canvases().map((c) => c.__shader?.ready))
    // A few frames so the first draw has reached the screen.
    for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(() => r(null)))
  }
}
