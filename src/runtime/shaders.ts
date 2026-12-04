/**
 * The shader runtime written to <project>/assets/shifty-shaders.js (bundled by the build into
 * one script, see electron.vite.config.ts). Finds <canvas data-shader="…"> elements and draws
 * them with the Shaders engine (WebGPU):
 *   <canvas data-shader="aurora" data-colors="#7c3aed, #22d3a6, #38bdf8, #0b1026" data-speed="1">
 * - Telemetry is always off (design files stay local).
 * - prefers-reduced-motion or data-speed="0" shows a still frame.
 * - Without WebGPU the canvas falls back to a CSS gradient of its colors.
 */
import { createShader } from 'shaders/js'
import { SHADER_PRESET_DEFS, type ShaderComponent } from '../shared/shaderPresets'

type Instance = Awaited<ReturnType<typeof createShader>>

declare global {
  interface Window {
    __shiftyShaders?: boolean
    /** Resolves once every shader on the page has started and drawn (used by exports). */
    __shiftyShadersReady?: () => Promise<void>
  }
  interface HTMLCanvasElement {
    __shader?: { instance: Promise<Instance | null>; ready: Promise<void>; key: string }
  }
}

const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')

const colorsOf = (c: HTMLCanvasElement) => (c.dataset.colors ?? '').split(',').map((s) => s.trim()).filter(Boolean)

/** The preset's components with this canvas's colors and speed filled in. */
function build(c: HTMLCanvasElement) {
  const def = SHADER_PRESET_DEFS.find((p) => p.id === c.dataset.shader) ?? SHADER_PRESET_DEFS[0]
  const own = colorsOf(c)
  const palette = def.colors.map((d, i) => own[i] ?? d)
  const speed = reduce?.matches ? 0 : Math.max(0, parseFloat(c.dataset.speed ?? '1') || 0)
  const fill = (v: unknown, key: string): unknown => {
    if (typeof v === 'string') {
      const m = /^\$c(\d+)(?:\/([0-9a-f]{2}))?$/i.exec(v)
      if (m) return (palette[Number(m[1])] ?? '#888888').slice(0, 7) + (m[2] ?? '')
      return v
    }
    if (key === 'speed' && typeof v === 'number') return v * speed
    return v
  }
  const walk = (comp: ShaderComponent): ShaderComponent => ({
    ...comp,
    props: Object.fromEntries(Object.entries(comp.props).map(([k, v]) => [k, fill(v, k)])),
    children: comp.children?.map(walk)
  })
  return { components: def.components.map(walk), palette }
}

const fallback = (c: HTMLCanvasElement, palette: string[]) => {
  c.style.background = `linear-gradient(135deg, ${palette.join(', ')})`
}

function mount(c: HTMLCanvasElement) {
  const key = [c.dataset.shader, c.dataset.colors, c.dataset.speed, reduce?.matches].join('|')
  if (c.__shader?.key === key) return
  const prev = c.__shader?.instance
  const { components, palette } = build(c)
  let done!: () => void
  const ready = new Promise<void>((r) => (done = r))
  const instance = (async () => {
    const old = await prev
    old?.destroy()
    try {
      return await createShader(c, { components } as Parameters<typeof createShader>[1], {
        disableTelemetry: true,
        onReady: done,
        onError: (reason) => {
          if (/unsupported|no-adapter|no-device|init-failed/.test(reason)) fallback(c, palette)
          done()
        }
      })
    } catch {
      fallback(c, palette)
      done()
      return null
    }
  })()
  c.__shader = { instance, ready, key }
}

if (!window.__shiftyShaders) {
  window.__shiftyShaders = true
  const scan = () => document.querySelectorAll<HTMLCanvasElement>('canvas[data-shader]').forEach(mount)
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan)
  else scan()
  // New canvases and changed settings (the app edits data-* attributes live).
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-shader', 'data-colors', 'data-speed'] })
  reduce?.addEventListener?.('change', scan)
  window.__shiftyShadersReady = async () => {
    const all = [...document.querySelectorAll<HTMLCanvasElement>('canvas[data-shader]')]
    await Promise.all(all.map((c) => c.__shader?.ready))
    // A few frames so the first draw has reached the screen.
    for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(() => r(null)))
  }
}
