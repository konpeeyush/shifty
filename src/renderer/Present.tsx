import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Interaction, OverlayPosition } from '../shared/types'
import { Icon } from './icons'
import {
  DEVICES,
  DISSOLVE,
  EASE,
  INSTANT,
  OPPOSITE,
  layoutOf,
  motionSafe,
  overlayBox,
  overlayStyle,
  paneStyle,
  pushFrom,
  specOf,
  type Layout,
  type Pane,
  type Spec
} from './motion'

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

interface Layer extends Pane {
  key: number
  file: string
  /** Stacking order: later screens sit higher (DOM order never changes, so iframes never reload) */
  z: number
  /** Shown under the current screen, which then moves away (Back after "move in") */
  under?: number
  /** Loaded ahead, hidden, for a screen the current one links to (or Back goes to) */
  warm?: boolean
  /** Loaded ahead: its delay triggers wait for "show" */
  pre?: boolean
  /** Its fonts, images and shaders are in */
  ready?: boolean
}

/** How many screens are loaded ahead at most. */
const MAX_WARM = 4

interface Overlay {
  key: number
  file: string
  position: OverlayPosition
  spec: Spec
  shown: boolean
  leaving: boolean
}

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
  const [layers, setLayers] = useState<Layer[]>([{ key: 0, file: start, spec: INSTANT, shown: false, z: 0 }])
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
  const zSeq = useRef(0)
  /** Screens whose reveal has started */
  const revealing = useRef(new Set<number>())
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
      const s = motionSafe(spec)
      const cover = baseKey.current
      const ls = layersRef.current
      const coverZ = ls.find((l) => l.key === cover)?.z ?? 0
      const z = opts.under ? coverZ - 0.5 : ++zSeq.current
      const under = opts.under ? cover : undefined
      // A screen loaded ahead is shown as it is; otherwise load it now.
      const warm = ls.find((l) => l.warm && l.file === file)
      const key = warm ? warm.key : ++seq.current
      baseKey.current = key
      // Update from the current state, not the ref: a 'ready' or prefetch update queued in the same
      // tick must not be lost (a warm screen that has just loaded keeps its ready flag).
      const apply = (cur: Layer[]) => {
        const had = warm && cur.find((l) => l.key === key)
        return had
          ? cur.map((l) => (l.key === key ? { ...l, warm: false, spec: s, shown: false, z, under } : l))
          : [...cur, { key, file, spec: s, shown: false, z, under } as Layer]
      }
      layersRef.current = apply(layersRef.current)
      setLayers(apply)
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
    const spec = specOf(m)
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

  // A screen that is ready and in charge plays its animation; the screens under it go once it has finished.
  const reveal = async (key: number) => {
    const ls = layersRef.current
    const l = ls.find((x) => x.key === key)
    if (!l || l.shown || l.warm) return
    const done = (keep: (x: Layer) => boolean, after: number) =>
      window.setTimeout(() => {
        setLayers((cur) => cur.filter((x) => x.warm || keep(x)))
        if (baseKey.current === key) prefetch(key)
      }, after + 60)
    const show = () => frameEls.current.get(key)?.contentWindow?.postMessage({ dc: 'show' }, '*')
    if (l.under !== undefined) {
      const cover = ls.find((x) => x.key === l.under)
      setLayers((cur) => cur.map((x) => (x.key === key ? { ...x, shown: true } : x.key === l.under ? { ...x, out: { to: l.spec.direction, spec: l.spec } } : x)))
      show()
      return done((x) => x.key === key || (!!cover && x.z > cover.z), l.spec.duration)
    }
    const below = ls.filter((x) => !x.warm && x.z < l.z).sort((p, q) => p.z - q.z)
    const prev = below[below.length - 1]
    if (l.spec.transition === 'smart' && prev) {
      const from = await ask(prev.key, { dc: 'layout' })
      if (from) await ask(key, { dc: 'smart', from, duration: l.spec.duration, easing: EASE[l.spec.easing] })
    }
    setLayers((cur) =>
      cur.map((x) => (x.key === key ? { ...x, shown: true } : l.spec.transition === 'push' && prev && x.key === prev.key ? { ...x, out: { to: OPPOSITE[l.spec.direction], spec: l.spec } } : x))
    )
    show()
    done((x) => x.z >= l.z, l.spec.duration)
  }
  // Reveal a screen once it is ready, after a frame has painted its starting position.
  useEffect(() => {
    for (const l of layers) {
      if (l.warm || l.shown || !l.ready || revealing.current.has(l.key)) continue
      revealing.current.add(l.key)
      // Two frames so the start position is painted; the timer covers a window that isn't drawing.
      let started = false
      const run = () => {
        if (started) return
        started = true
        revealRef.current(l.key)
      }
      requestAnimationFrame(() => requestAnimationFrame(run))
      window.setTimeout(run, 50)
    }
  }, [layers])

  /** Load ahead, hidden, the screens this one links to and the one Back goes to. */
  const prefetch = async (key: number) => {
    const links = (await ask(key, { dc: 'links' })) as { to: string; overlay?: boolean }[] | null
    if (baseKey.current !== key) return
    const here = layersRef.current.find((l) => l.key === key)?.file
    const backTo = stack.current.length > 1 ? stack.current[stack.current.length - 2].file : null
    const want: string[] = []
    for (const f of [...(links ?? []).filter((x) => !x.overlay).map((x) => x.to), backTo]) {
      if (f && f !== here && byFile(f) && !want.includes(f)) want.push(f)
    }
    want.splice(MAX_WARM)
    setLayers((ls) => {
      const kept = ls.filter((l) => !l.warm || want.includes(l.file))
      const have = new Set(kept.filter((l) => l.warm).map((l) => l.file))
      const add: Layer[] = want.filter((f) => !have.has(f)).map((file) => ({ key: ++seq.current, file, spec: INSTANT, shown: false, z: -1, warm: true, pre: true }))
      return add.length || kept.length !== ls.length ? [...kept, ...add] : ls
    })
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
          else setLayers((ls) => ls.map((l) => (l.key === key ? { ...l, ready: true } : l)))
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
          const box = overlayBox(o.position, of, w, visTop, visH)
          return (
            <div key={o.key} className={`present-overlay ${o.position}`} style={{ ...box, ...overlayStyle(o) }}>
              <iframe ref={ref(o.key)} title={of.name} src={`canvas://project/${of.file}?present=1&k=${o.key}`} width={box.width} height={box.height} />
            </div>
          )
        })}
      </>
    )

  const baseLayer = layers.find((l) => l.key === baseKey.current) ?? layers.filter((l) => !l.warm).pop() ?? layers[0]
  const baseFrame = byFile(baseLayer.file)
  const curDevice = baseFrame ? viewOf(baseFrame).d : null
  const isBezel = (l: Layer) => {
    const f = byFile(l.file)
    return !!f && !!viewOf(f).d.bezel
  }

  const live = layers.filter((l) => !l.warm).sort((p, q) => p.z - q.z)
  /** z-index: screens on show by stacking order; screens loaded ahead stay at the bottom, hidden */
  const rank = (l: Layer) => (l.warm ? 0 : live.indexOf(l) + 1)
  /**
   * Screens loaded ahead are parked outside the visible box: clipped out of view, the browser
   * doesn't draw them (shaders included) until they're shown, but their files still load.
   */
  const styleOf = (l: Layer): React.CSSProperties =>
    l.warm ? { transform: 'translateX(300%)', visibility: 'hidden', pointerEvents: 'none', transition: 'none', zIndex: 0 } : { ...paneStyle(l), zIndex: rank(l) }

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
          style={styleOf(l)}
          onScroll={isBase ? (e) => setScrollTop(e.currentTarget.scrollTop) : undefined}
        >
          <div className="present-slot" style={{ width: f.width * k, height: f.height * k }}>
            <div className="present-device bare" style={{ width: f.width, height: f.height, transform: `scale(${k})` }}>
              <div className="present-screen" style={{ width: f.width, height: f.height }}>
                <iframe ref={ref(l.key)} title={f.name} src={`canvas://project/${f.file}?present=1&k=${l.key}${l.pre ? '&warm=1' : ''}`} width={f.width} height={f.height} />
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
    const shellLayer = baseLayer && isBezel(baseLayer) ? baseLayer : bezelLayers.filter((l) => !l.warm).pop()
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
              <div className="present-panes">
              {panes.map((l) => {
                const f = byFile(l.file)!
                return (
                  <div key={l.key} className="present-pane" style={styleOf(l)}>
                    <iframe ref={ref(l.key)} title={f.name} src={`canvas://project/${f.file}?present=1&k=${l.key}${l.pre ? '&warm=1' : ''}`} width={w} height={viewOf(f).h} />
                  </div>
                )
              })}
              </div>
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
