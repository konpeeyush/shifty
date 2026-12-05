import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { DEFAULT_DURATION, type Direction, type Easing, type Interaction, type OverlayPosition, type Transition } from '../shared/types'
import { Icon, type IconName } from './icons'

type Frame = { file: string; name: string; width: number; height: number; flow?: string }

interface Props {
  /** Frame to start on */
  start: string
  /** Every frame of the project (link targets) */
  frames: Frame[]
  /** Frames of the current page, in order (← / → step through them) */
  order: string[]
  onClose: () => void
}

/** How a screen arrives (and, reversed, how Back leaves it). */
interface Spec {
  transition: Transition
  direction: Direction
  duration: number
  easing: Easing
}
const INSTANT: Spec = { transition: 'instant', direction: 'right', duration: 0, easing: 'ease-out' }
const DISSOLVE: Spec = { transition: 'dissolve', direction: 'right', duration: DEFAULT_DURATION, easing: 'ease-out' }
const pushFrom = (direction: Direction): Spec => ({ transition: 'push', direction, duration: DEFAULT_DURATION, easing: 'ease-out' })
const OPPOSITE: Record<Direction, Direction> = { right: 'left', left: 'right', bottom: 'top', top: 'bottom' }

interface Layer {
  key: number
  file: string
  spec: Spec
  shown: boolean
  /** Shown under the current screen, which then moves away (Back after "move in") */
  under?: number
  /** Leaving towards this side (push, or uncovering the screen below) */
  out?: Direction
}

interface Overlay {
  key: number
  file: string
  position: OverlayPosition
  spec: Spec
  shown: boolean
  leaving: boolean
}

/** CSS easing curves; "spring" overshoots a little and settles. */
const EASE: Record<Easing, string> = {
  'ease-out': 'cubic-bezier(0.22, 1, 0.36, 1)',
  'ease-in-out': 'cubic-bezier(0.65, 0, 0.35, 1)',
  'ease-in': 'cubic-bezier(0.55, 0, 1, 0.45)',
  linear: 'linear',
  spring:
    'linear(0, 0.009, 0.035 2.1%, 0.141, 0.281 6.7%, 0.723 12.9%, 0.938 16.7%, 1.017, 1.077, 1.121, 1.149 24.3%, 1.159, 1.163, 1.161, 1.154 29.9%, 1.129 32.8%, 1.051 39.6%, 1.017 43.1%, 0.991, 0.977 51%, 0.974 53.8%, 0.975 57.1%, 0.997 69.8%, 1.003 76.9%, 1.004 83.8%, 1)'
}
const OFFSET: Record<Direction, string> = { right: 'translateX(100%)', left: 'translateX(-100%)', bottom: 'translateY(100%)', top: 'translateY(-100%)' }

/**
 * Layouts a frame is built for, from its width. Present only offers the layouts the page has
 * frames for, and switching shows that layout's frame (e.g. "Home — Mobile" for Phone).
 */
type Layout = 'desktop' | 'tablet' | 'phone'
interface Device {
  id: Layout
  label: string
  icon: IconName
  /** Device screen proportions (phones and tablets are shown in a device body this shape) */
  w: number
  h: number
  bezel: number
  radius: number
}
const DEVICES: Device[] = [
  { id: 'desktop', label: 'Desktop', icon: 'desktop', w: 1440, h: 900, bezel: 0, radius: 0 },
  { id: 'tablet', label: 'Tablet', icon: 'tablet', w: 834, h: 1194, bezel: 18, radius: 40 },
  { id: 'phone', label: 'Phone', icon: 'phone', w: 393, h: 852, bezel: 13, radius: 66 }
]
const layoutOf = (f: Frame): Layout => (f.width < 600 ? 'phone' : f.width < 1100 ? 'tablet' : 'desktop')
/** "Home — Mobile" → "home": the screen a frame shows, without its layout. */
const screenOf = (name: string) =>
  name
    .replace(/\s*[—–-]\s*(desktop|laptop|web|tablet|ipad|mobile|phone|iphone|android)\s*$/i, '')
    .trim()
    .toLowerCase()
const PREFS = 'shifty.present'
type Prefs = { zoom: 'fit' | 'actual'; hotspots: boolean }
const loadPrefs = (): Prefs => {
  try {
    return { zoom: 'fit', hotspots: true, ...JSON.parse(localStorage.getItem(PREFS) ?? '{}') }
  } catch {
    return { zoom: 'fit', hotspots: true }
  }
}

const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const PAD = 32

/**
 * Present mode (#9, #24): click through the prototype. Layers with data-link react to their trigger
 * (click, hover, press, or a delay after the frame opens) by going to another frame with an
 * animation (dissolve, push, move in, Smart Animate), opening a frame as an overlay (centre, bottom
 * sheet, top, side) or closing it, going back, or opening a URL. ← / → step through the page's
 * frames, Backspace goes back, Esc closes an overlay, then full screen, then Present.
 *
 * A screen is shown once its fonts, images and shaders are ready (the frame says "ready").
 * The bar on top stays put (it hides only in full screen, until the mouse nears the top). When the
 * page has frames for several layouts (desktop, tablet, phone by width), the bar switches between
 * them; phone and tablet frames show in a device-shaped screen and scroll inside it. Frames with
 * <meta name="flow-start"> are listed as flows to start from.
 */
export function Present({ start, frames, order, onClose }: Props) {
  const [layers, setLayers] = useState<Layer[]>([{ key: 0, file: start, spec: INSTANT, shown: false }])
  const [overlays, setOverlays] = useState<Overlay[]>([])
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs)
  const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight - 40 })
  const [scrollTop, setScrollTop] = useState(0)
  const [full, setFull] = useState(false)
  const [chrome, setChrome] = useState(true)
  const [note, setNote] = useState('')
  /** Visited screens and how each arrived, for Back */
  const stack = useRef<{ file: string; spec: Spec }[]>([{ file: start, spec: INSTANT }])
  const viewRef = useRef<HTMLDivElement>(null)
  const frameEls = useRef(new Map<number, HTMLIFrameElement>())
  const replies = useRef(new Map<number, (data: unknown) => void>())
  const seq = useRef(0)
  /** The screen in charge (its links work); overlays take over while open */
  const baseKey = useRef(0)
  const overlaysRef = useRef(overlays)
  overlaysRef.current = overlays
  const layersRef = useRef(layers)
  layersRef.current = layers
  const wentFull = useRef(false)
  const byFile = (f: string) => frames.find((x) => x.file === f)
  const pageFrames = order.map(byFile).filter((f): f is Frame => !!f)
  const flows = frames.filter((f) => f.flow)

  const setPref = (p: Partial<Prefs>) =>
    setPrefs((cur) => {
      const next = { ...cur, ...p }
      localStorage.setItem(PREFS, JSON.stringify(next))
      return next
    })

  const say = (msg: string) => {
    setNote(msg)
    window.setTimeout(() => setNote(''), 3000)
  }

  /** Request/reply with a frame's inspector script. */
  const ask = (key: number, msg: Record<string, unknown>) =>
    new Promise<unknown>((resolve) => {
      const win = frameEls.current.get(key)?.contentWindow
      if (!win) return resolve(null)
      const id = ++seq.current
      replies.current.set(id, resolve)
      win.postMessage({ ...msg, id }, '*')
      window.setTimeout(() => replies.current.delete(id) && resolve(null), 1500)
    })

  const go = useCallback(
    (file: string, spec: Spec, opts: { push?: boolean; under?: boolean } = {}) => {
      if (!byFile(file)) return say(`Link target not found: ${file}`)
      if (opts.push !== false) stack.current.push({ file, spec })
      const s = reduceMotion() && spec.transition !== 'instant' ? { ...spec, transition: 'dissolve' as const, duration: 200 } : spec
      const key = ++seq.current
      const cover = baseKey.current
      baseKey.current = key
      setLayers((ls) => {
        const layer: Layer = { key, file, spec: s, shown: false, under: opts.under ? cover : undefined }
        if (!opts.under) return [...ls, layer]
        const i = ls.findIndex((l) => l.key === cover)
        return i === -1 ? [...ls, layer] : [...ls.slice(0, i), layer, ...ls.slice(i)]
      })
    },
    [frames]
  )

  const closeOverlay = useCallback((all = false) => {
    const list = overlaysRef.current.filter((o) => !o.leaving)
    if (!list.length) return false
    const gone = all ? list.map((o) => o.key) : [list[list.length - 1].key]
    setOverlays((os) => os.map((o) => (gone.includes(o.key) ? { ...o, leaving: true } : o)))
    const d = Math.max(...list.filter((o) => gone.includes(o.key)).map((o) => o.spec.duration), 0)
    window.setTimeout(() => setOverlays((os) => os.filter((o) => !gone.includes(o.key))), d + 40)
    return true
  }, [])

  /** Back: the previous screen, undoing the animation that brought this one. */
  const back = useCallback(() => {
    if (closeOverlay()) return
    if (stack.current.length < 2) return
    const leaving = stack.current.pop()!.spec
    const prev = stack.current[stack.current.length - 1].file
    if (leaving.transition === 'move-in') go(prev, leaving, { push: false, under: true })
    else go(prev, { ...leaving, direction: OPPOSITE[leaving.direction] }, { push: false })
  }, [go, closeOverlay])

  const restart = (file = start) => {
    closeOverlay(true)
    stack.current = [{ file, spec: INSTANT }]
    go(file, DISSOLVE, { push: false })
  }

  // ← / → step through the page's frames of the current layout.
  const sameLayout = (file: string) => {
    const f = byFile(file)
    return f ? pageFrames.filter((x) => layoutOf(x) === layoutOf(f)).map((x) => x.file) : []
  }
  const step = useCallback(
    (d: 1 | -1) => {
      const cur = stack.current[stack.current.length - 1].file
      const list = sameLayout(cur)
      const i = list.indexOf(cur)
      const j = i === -1 ? (d === 1 ? 0 : -1) : i + d
      if (j < 0 || j >= list.length) return
      closeOverlay(true)
      go(list[j], pushFrom(d === 1 ? 'right' : 'left'))
    },
    [order, frames, go, closeOverlay]
  )

  /** Switch layout: the same screen's frame for that device, else the one at the same position. */
  const switchLayout = (to: Layout) => {
    const cur = byFile(stack.current[stack.current.length - 1].file)
    if (!cur || layoutOf(cur) === to) return
    const list = pageFrames.filter((f) => layoutOf(f) === to)
    const mine = pageFrames.filter((f) => layoutOf(f) === layoutOf(cur))
    const target = list.find((f) => screenOf(f.name) === screenOf(cur.name)) ?? list[Math.min(Math.max(mine.indexOf(cur), 0), list.length - 1)]
    if (target) {
      closeOverlay(true)
      go(target.file, DISSOLVE)
    }
  }

  /** A trigger fired in the frame in charge. */
  const act = (m: Interaction) => {
    const spec: Spec = { transition: m.transition, direction: m.direction, duration: m.transition === 'instant' ? 0 : m.duration, easing: m.easing }
    if (m.to === 'back') return back()
    if (m.to === 'close') return void closeOverlay()
    if (/^(https?:|mailto:)/i.test(m.to)) return void window.open(m.to, '_blank')
    if (m.overlay) {
      if (!byFile(m.to)) return say(`Link target not found: ${m.to}`)
      const o: Overlay = { key: ++seq.current, file: m.to, position: m.position, spec, shown: false, leaving: false }
      return setOverlays((os) => [...os, o])
    }
    if (overlaysRef.current.length) setOverlays([])
    go(m.to, spec)
  }
  const actRef = useRef(act)
  actRef.current = act

  // A newly loaded screen plays its animation; the screens under it go once it has finished.
  const reveal = async (key: number) => {
    const ls = layersRef.current
    const l = ls.find((x) => x.key === key)
    if (!l || l.shown) return
    const done = (keep: (x: Layer) => boolean, after: number) => window.setTimeout(() => setLayers((cur) => cur.filter(keep)), after + 60)
    if (l.under !== undefined) {
      const cover = l.under
      setLayers((cur) => cur.map((x) => (x.key === key ? { ...x, shown: true } : x.key === cover ? { ...x, out: l.spec.direction } : x)))
      return done((x) => x.key === key || x.key > cover, l.spec.duration)
    }
    const below = ls.filter((x) => x.key < key)
    const prev = below[below.length - 1]
    if (l.spec.transition === 'smart' && prev) {
      const from = await ask(prev.key, { dc: 'layout' })
      if (from) await ask(key, { dc: 'smart', from, duration: l.spec.duration, easing: EASE[l.spec.easing] })
    }
    setLayers((cur) =>
      cur.map((x) => (x.key === key ? { ...x, shown: true } : l.spec.transition === 'push' && prev && x.key === prev.key ? { ...x, out: OPPOSITE[l.spec.direction] } : x))
    )
    done((x) => x.key >= key, l.spec.duration)
  }
  const revealRef = useRef(reveal)
  revealRef.current = reveal

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const m = e.data
      if (!m || typeof m !== 'object' || !('dc' in m)) return
      if (m.dc === 'reply' && replies.current.has(m.id)) {
        replies.current.get(m.id)!(m.data)
        replies.current.delete(m.id)
        return
      }
      for (const [key, el] of frameEls.current) {
        if (el.contentWindow !== e.source) continue
        const ov = overlaysRef.current.find((o) => o.key === key)
        if (m.dc === 'ready') {
          el.contentWindow?.postMessage({ dc: 'hotspots', on: hotRef.current }, '*')
          if (ov) setOverlays((os) => os.map((o) => (o.key === key ? { ...o, shown: true } : o)))
          else revealRef.current(key)
        }
        const os = overlaysRef.current.filter((o) => !o.leaving)
        const inCharge = os.length ? os[os.length - 1].key : baseKey.current
        if (m.dc === 'navigate' && key === inCharge) actRef.current(m as Interaction)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [])

  const hotRef = useRef(prefs.hotspots)
  hotRef.current = prefs.hotspots
  useEffect(() => {
    for (const el of frameEls.current.values()) el.contentWindow?.postMessage({ dc: 'hotspots', on: prefs.hotspots }, '*')
  }, [prefs.hotspots])

  const fullRef = useRef(full)
  fullRef.current = full
  useEffect(() => {
    /** Esc, ←, →, Backspace; also forwarded by the frames (focus is inside them after a click). */
    const handle = (key: string) => {
      if (key === 'Escape') {
        if (closeOverlay()) return true
        if (fullRef.current) window.api.setFullScreen(false)
        else onClose()
      } else if (key === 'ArrowRight') step(1)
      else if (key === 'ArrowLeft') step(-1)
      else if (key === 'Backspace') back()
      else return false
      return true
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || !handle(e.key)) return
      e.preventDefault()
      e.stopPropagation()
    }
    const onFrameKey = (e: MessageEvent) => {
      if (e.data && e.data.dc === 'key' && [...frameEls.current.values()].some((f) => f.contentWindow === e.source)) handle(String(e.data.key))
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('message', onFrameKey)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('message', onFrameKey)
    }
  }, [step, back, onClose, closeOverlay])

  useLayoutEffect(() => {
    const el = viewRef.current!
    const ro = new ResizeObserver(() => setView({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    window.api.isFullScreen().then(setFull)
    return window.api.onFullScreen(setFull)
  }, [])

  // In full screen the bar slides away and comes back when the mouse nears the top.
  useEffect(() => {
    if (!full) return setChrome(true)
    let t = window.setTimeout(() => setChrome(false), 1500)
    const onMove = (e: MouseEvent) => {
      if (e.clientY > 64) return
      setChrome(true)
      window.clearTimeout(t)
      t = window.setTimeout(() => setChrome(false), 2500)
    }
    window.addEventListener('mousemove', onMove)
    return () => {
      window.clearTimeout(t)
      window.removeEventListener('mousemove', onMove)
    }
  }, [full])

  // Leave full screen again if Present turned it on.
  useEffect(
    () => () => {
      if (wentFull.current) window.api.setFullScreen(false)
    },
    []
  )

  const toggleFull = async () => {
    const on = !(await window.api.isFullScreen())
    wentFull.current = on
    window.api.setFullScreen(on)
  }

  const current = byFile(stack.current[stack.current.length - 1].file)
  const layouts = DEVICES.filter((d) => pageFrames.some((f) => layoutOf(f) === d.id))
  const currentLayout = current ? layoutOf(current) : 'desktop'
  const list = current ? sameLayout(current.file) : []
  const pos = current ? list.indexOf(current.file) : -1
  /** What the frame is shown in: phones and tablets get a device-shaped screen (taller frames scroll inside). */
  const viewOf = (f: Frame) => {
    const d = DEVICES.find((x) => x.id === layoutOf(f))!
    return d.bezel ? { w: f.width, h: Math.min(f.height, Math.round((f.width * d.h) / d.w)), d } : { w: f.width, h: f.height, d }
  }
  const shownVp = current ? viewOf(current) : null
  const flowOf = flows.find((f) => f.file === stack.current[0].file)
  const loading = !layers.some((l) => l.shown)

  const ref = (key: number) => (el: HTMLIFrameElement | null) => {
    if (el) frameEls.current.set(key, el)
    else frameEls.current.delete(key)
  }


  /** How a screen moves in or out (on the window for desktop, inside the device screen otherwise). */
  const paneStyle = (l: Layer): React.CSSProperties => {
    const t = `${l.spec.duration}ms ${EASE[l.spec.easing]}`
    const tr = l.spec.transition
    const slides = tr === 'push' || tr === 'move-in'
    // Screens that are leaving or still loading don't take clicks meant for the one on show.
    if (l.out) return { transform: OFFSET[l.out], transition: `transform ${t}`, pointerEvents: 'none' }
    if (!l.shown) return slides ? { transform: OFFSET[l.spec.direction], visibility: 'hidden', transition: 'none', pointerEvents: 'none' } : { opacity: 0, transition: 'none', pointerEvents: 'none' }
    if (slides) return { transform: 'none', transition: `transform ${t}` }
    return { opacity: 1, transition: tr === 'dissolve' ? `opacity ${t}` : 'none' }
  }
  const fitK = (boxW: number, boxH: number, whole: boolean) =>
    prefs.zoom === 'actual' ? 1 : whole ? Math.min(1, (view.w - PAD * 2) / boxW, (view.h - PAD * 2) / boxH) : Math.min(1, (view.w - PAD * 2) / boxW)

  /** Overlays (and their backdrop) on the screen in charge, in its visible part. */
  const overlayLayer = (w: number, visTop: number, visH: number) =>
    overlays.length > 0 && (
      <>
        <div className={`present-backdrop${overlays.some((o) => o.shown && !o.leaving) ? ' on' : ''}`} onClick={() => closeOverlay()} />
        {overlays.map((o) => {
          const of = byFile(o.file)
          if (!of) return null
          const ow = Math.min(of.width, w)
          const oh = Math.min(of.height, visH)
          const left = o.position === 'left' ? 0 : o.position === 'right' ? w - ow : (w - ow) / 2
          const top = o.position === 'center' ? visTop + (visH - oh) / 2 : o.position === 'bottom' ? visTop + visH - oh : visTop
          const hidden = !o.shown || o.leaving
          const ot = o.spec.transition
          const tt = `${o.spec.duration}ms ${EASE[o.spec.easing]}`
          const from = o.position === 'center' ? 'scale(0.96)' : OFFSET[o.position]
          const os: React.CSSProperties =
            ot === 'instant'
              ? { opacity: hidden ? 0 : 1 }
              : ot === 'dissolve' || o.position === 'center'
                ? { opacity: hidden ? 0 : 1, transform: hidden && ot !== 'dissolve' ? from : 'none', transition: `opacity ${tt}, transform ${tt}` }
                : { transform: hidden ? from : 'none', visibility: !o.shown ? 'hidden' : undefined, transition: `transform ${tt}` }
          return (
            <div key={o.key} className={`present-overlay ${o.position}`} style={{ left, top, width: ow, height: oh, ...os }}>
              <iframe ref={ref(o.key)} title={of.name} src={`canvas://project/${of.file}?present=1&k=${o.key}`} width={ow} height={oh} />
            </div>
          )
        })}
      </>
    )

  const baseLayer = layers.find((l) => l.key === baseKey.current) ?? layers[layers.length - 1]
  const baseFrame = byFile(baseLayer.file)
  const curDevice = baseFrame ? viewOf(baseFrame).d : null
  const isBezel = (l: Layer) => {
    const f = byFile(l.file)
    return !!f && !!viewOf(f).d.bezel
  }

  // Desktop: the window is the screen, so each screen is a layer of its own that scrolls.
  const desktopLayers = layers
    .filter((l) => !isBezel(l))
    .map((l) => {
      const f = byFile(l.file)
      if (!f) return null
      const k = fitK(f.width, f.height, false)
      const isBase = l.key === baseKey.current
      const visTop = Math.max(0, (scrollTop - PAD) / k)
      const visH = Math.min(f.height - visTop, view.h / k)
      return (
        <div
          key={l.key}
          className={`present-layer${isBase && overlays.length ? ' locked' : ''}`}
          style={paneStyle(l)}
          onScroll={isBase ? (e) => setScrollTop(e.currentTarget.scrollTop) : undefined}
        >
          <div className="present-slot" style={{ width: f.width * k, height: f.height * k }}>
            <div className="present-device bare" style={{ width: f.width, height: f.height, transform: `scale(${k})` }}>
              <div className="present-screen" style={{ width: f.width, height: f.height }}>
                <iframe ref={ref(l.key)} title={f.name} src={`canvas://project/${f.file}?present=1&k=${l.key}`} width={f.width} height={f.height} />
                {isBase && overlayLayer(f.width, visTop, visH)}
              </div>
            </div>
          </div>
        </div>
      )
    })

  // Phone and tablet: the device stays put and only the screens inside it move.
  const bezelLayers = layers.filter(isBezel)
  const stage = (() => {
    const shellLayer = baseLayer && isBezel(baseLayer) ? baseLayer : bezelLayers[bezelLayers.length - 1]
    const shellFrame = shellLayer && byFile(shellLayer.file)
    if (!shellFrame) return null
    const { w, h, d: device } = viewOf(shellFrame)
    const b = device.bezel
    const k = fitK(w + b * 2, h + b * 2, true)
    const panes = bezelLayers.filter((l) => layoutOf(byFile(l.file)!) === device.id)
    return (
      <div key={`stage-${device.id}`} className="present-layer present-stage">
        <div className="present-slot" style={{ width: (w + b * 2) * k, height: (h + b * 2) * k }}>
          <div
            className={`present-device bezel ${device.id}`}
            style={{ width: w + b * 2, height: h + b * 2, padding: b, borderRadius: device.radius, transform: `scale(${k})` }}
          >
            <div className="present-screen" style={{ width: w, height: h, borderRadius: device.radius - b }}>
              {panes.map((l) => {
                const f = byFile(l.file)!
                return (
                  <div key={l.key} className="present-pane" style={paneStyle(l)}>
                    <iframe ref={ref(l.key)} title={f.name} src={`canvas://project/${f.file}?present=1&k=${l.key}`} width={w} height={viewOf(f).h} />
                  </div>
                )
              })}
              {panes.some((l) => l.key === baseKey.current) && overlayLayer(w, 0, h)}
              {device.id === 'phone' && <span className="present-island" aria-hidden />}
            </div>
          </div>
        </div>
      </div>
    )
  })()

  return createPortal(
    <div className={`present${full ? ' full' : ''}${window.api.platform === 'darwin' ? ' darwin' : ''}`} role="dialog" aria-label="Present">
      <header className={`present-bar${chrome ? '' : ' away'}`}>
        <button className="btn present-exit" title="Back to the canvas (Esc)" onClick={onClose}>
          <Icon name="arrowLeft" size={14} />
          Back to canvas
        </button>
        <span className="present-sep" />
        <button className="icon-btn" title="Previous screen (⌫)" disabled={stack.current.length < 2 && !overlays.length} onClick={back}>
          <Icon name="back" size={15} />
        </button>
        <span className="present-name" title={current?.file}>
          {current?.name}
        </span>
        <span className="spacer" />
        {list.length > 1 && (
          <span className="present-pager">
            <button className="icon-btn tiny" title="Previous frame (←)" disabled={pos === 0} onClick={() => step(-1)}>
              <Icon name="arrowLeft" size={13} />
            </button>
            <span className="dim">
              {pos === -1 ? '–' : pos + 1} / {list.length}
            </span>
            <button className="icon-btn tiny" title="Next frame (→)" disabled={pos === list.length - 1} onClick={() => step(1)}>
              <Icon name="chevron" size={13} />
            </button>
          </span>
        )}
        {flows.length > 0 && (
          <label className="present-flow" title="Start a flow">
            <Icon name="play" size={12} />
            <select value={flowOf?.file ?? ''} onChange={(e) => e.target.value && restart(e.target.value)}>
              {!flowOf && <option value="">Flows…</option>}
              {flows.map((f) => (
                <option key={f.file} value={f.file}>
                  {f.flow}
                </option>
              ))}
            </select>
          </label>
        )}
        {layouts.length > 1 && (
          <div className="seg present-devices" role="radiogroup" aria-label="Layout">
            {layouts.map((d) => (
              <button
                key={d.id}
                role="radio"
                aria-checked={currentLayout === d.id}
                className={currentLayout === d.id ? 'on' : ''}
                title={`${d.label} layout`}
                onClick={() => switchLayout(d.id)}
              >
                <Icon name={d.icon} size={15} />
              </button>
            ))}
          </div>
        )}
        {shownVp && (
          <span className="dim present-size">
            {shownVp.w} × {shownVp.h}
          </span>
        )}
        <button
          className={`icon-btn present-hot${prefs.hotspots ? ' on' : ''}`}
          title={prefs.hotspots ? 'Hide hotspots (what you can click)' : 'Show hotspots (what you can click)'}
          aria-pressed={prefs.hotspots}
          onClick={() => setPref({ hotspots: !prefs.hotspots })}
        >
          <Icon name="prototype" size={15} />
        </button>
        <div className="seg present-zoom" role="radiogroup" aria-label="Zoom">
          <button className={prefs.zoom === 'fit' ? 'on' : ''} title="Fit to window" onClick={() => setPref({ zoom: 'fit' })}>
            Fit
          </button>
          <button className={prefs.zoom === 'actual' ? 'on' : ''} title="Actual size" onClick={() => setPref({ zoom: 'actual' })}>
            100%
          </button>
        </div>
        <span className="present-sep" />
        <button className="icon-btn" title="Restart from the first screen" onClick={() => restart(stack.current[0].file)}>
          <Icon name="replay" size={15} />
        </button>
        <button className="icon-btn" title={full ? 'Exit full screen (Esc)' : 'Full screen'} onClick={toggleFull}>
          <Icon name="fullScreen" size={15} />
        </button>
      </header>
      <div className="present-view" ref={viewRef}>
        {loading && <div className="present-loading" aria-label="Loading" />}
        {curDevice?.bezel ? [...desktopLayers, stage] : [stage, ...desktopLayers]}
      </div>
      {note && <div className="toast present-toast">{note}</div>}
    </div>,
    document.body
  )
}
