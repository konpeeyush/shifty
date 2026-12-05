import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Interaction, Rect } from '../shared/types'
import { Icon } from './icons'
import { EASE, INSTANT, OPPOSITE, motionSafe, overlayBox, overlayStyle, paneStyle, screenSize, specOf, type OverlayPane, type Pane } from './motion'

type Frame = { file: string; name: string; width: number; height: number }

interface Props {
  /** The frame the layer is in */
  from: Frame
  /** Where the interaction goes */
  to: Frame
  link: Interaction
  /** The selected layer (frame coordinates), shown as a tap before the animation */
  hotspot?: Rect
  /** Reloads the frames when it changes (another layer selected) */
  layer: string
}

const MAX_H = 220
/** Pause on the first screen (with the tap) before the animation, and on the last one after it */
const LEAD = 450
const HOLD = 700

let seq = 0

/**
 * Inspector Preview (#24 follow-up): plays the selected layer's interaction in a small player,
 * from its frame to the destination, with Present's animation code (motion.ts) and its frame
 * script (Smart Animate measures and animates inside the frames the same way). It replays
 * whenever the animation, direction, easing, duration or overlay position changes, so animations
 * can be tried without going to Present. Click it to play again.
 */
export function PrototypePreview({ from, to, link, hotspot, layer }: Props) {
  const spec = motionSafe(specOf(link))
  const overlay = link.overlay
  const box = useRef<HTMLDivElement>(null)
  const srcEl = useRef<HTMLIFrameElement>(null)
  const dstEl = useRef<HTMLIFrameElement>(null)
  const [width, setWidth] = useState(0)
  const [ready, setReady] = useState({ src: false, dst: false })
  const [src, setSrc] = useState<Pane>({ spec: INSTANT, shown: true })
  const [dst, setDst] = useState<Pane>({ spec, shown: false })
  const [ov, setOv] = useState<OverlayPane>({ position: link.position, spec, shown: false, leaving: false })
  const [phase, setPhase] = useState<'loading' | 'lead' | 'play' | 'done'>('loading')
  /** Going back to the first screen happens without animating */
  const [snap, setSnap] = useState(false)
  const run = useRef(0)
  /** A Smart Animate still running in the destination frame (measuring during it would be off) */
  const smartUntil = useRef(0)

  const load = `${from.file}|${to.file}|${overlay ? 'o' : 'n'}|${layer}`
  useEffect(() => {
    setReady({ src: false, dst: false })
    setPhase('loading')
  }, [load])

  useLayoutEffect(() => {
    const el = box.current!
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  /** Request/reply with a frame's script (string ids keep clear of Present's and the canvas's). */
  const ask = (el: HTMLIFrameElement | null, msg: Record<string, unknown>) =>
    new Promise<unknown>((resolve) => {
      const win = el?.contentWindow
      if (!win) return resolve(null)
      const id = `preview-${++seq}`
      const onMsg = (e: MessageEvent) => {
        if (e.source !== win || !e.data || e.data.dc !== 'reply' || e.data.id !== id) return
        window.removeEventListener('message', onMsg)
        resolve(e.data.data)
      }
      window.addEventListener('message', onMsg)
      win.postMessage({ ...msg, id }, '*')
      window.setTimeout(() => {
        window.removeEventListener('message', onMsg)
        resolve(null)
      }, 1500)
    })

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!e.data || e.data.dc !== 'ready') return
      if (e.source === srcEl.current?.contentWindow) setReady((r) => ({ ...r, src: true }))
      if (e.source === dstEl.current?.contentWindow) setReady((r) => ({ ...r, dst: true }))
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [])

  const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms))
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

  /** Back to the first screen without animating, then plays the interaction once. */
  const play = async () => {
    const me = ++run.current
    const live = () => me === run.current
    setSrc({ spec: INSTANT, shown: true })
    setDst({ spec, shown: false })
    setOv({ position: link.position, spec, shown: false, leaving: false })
    setPhase('lead')
    setSnap(true)
    await frame()
    setSnap(false)
    await wait(LEAD)
    if (!live()) return
    if (!overlay && spec.transition === 'smart') {
      const left = smartUntil.current - Date.now()
      if (left > 0) await wait(left)
      if (!live()) return
      const layout = await ask(srcEl.current, { dc: 'layout' })
      if (!live()) return
      if (layout) {
        await ask(dstEl.current, { dc: 'smart', from: layout, duration: spec.duration, easing: EASE[spec.easing] })
        smartUntil.current = Date.now() + spec.duration + 80
      }
      if (!live()) return
    }
    setPhase('play')
    if (overlay) setOv((o) => ({ ...o, shown: true }))
    else {
      setDst({ spec, shown: true })
      if (spec.transition === 'push') setSrc((s) => ({ ...s, out: { to: OPPOSITE[spec.direction], spec } }))
    }
    await wait(spec.duration + HOLD)
    if (live()) setPhase('done')
  }

  // Plays once both frames are in, and again (shortly after the last change) when the animation changes.
  const both = ready.src && ready.dst
  const key = `${load}|${spec.transition}|${spec.direction}|${spec.easing}|${spec.duration}|${link.position}`
  useEffect(() => {
    if (!both) return
    const t = window.setTimeout(play, 120)
    return () => window.clearTimeout(t)
  }, [both, key])
  useEffect(() => () => void ++run.current, [])

  const sw = from.width
  const sh = screenSize(from).h
  const k = width ? Math.min(width / sw, MAX_H / sh) : 0
  const dh = screenSize(to).h
  const oBox = overlayBox(link.position, to, sw, 0, sh)
  const tap = hotspot && link.trigger !== 'delay' && hotspot.y + hotspot.height / 2 < sh ? { x: hotspot.x + hotspot.width / 2, y: hotspot.y + hotspot.height / 2 } : null

  return (
    <div className="proto-preview" ref={box} style={{ height: k ? sh * k : MAX_H }}>
      {k > 0 && (
        <div
          role="button"
          tabIndex={0}
          className={`proto-preview-stage ${phase}`}
          style={{ width: sw * k, height: sh * k }}
          title="Play again"
          aria-label="Play the interaction again"
          onClick={() => both && play()}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return
            e.preventDefault()
            if (both) play()
          }}
        >
          <div className="proto-preview-screen" style={{ width: sw, height: sh, transform: `scale(${k})` }}>
            <div className="present-pane" style={paneStyle(src)}>
              <iframe key={`s-${load}`} ref={srcEl} title={from.name} src={`canvas://project/${from.file}?present=1&preview=1`} width={sw} height={sh} tabIndex={-1} />
            </div>
            {overlay ? (
              <>
                <div className={`present-backdrop${ov.shown ? ' on' : ''}`} style={snap ? { transition: 'none' } : undefined} />
                <div className={`present-overlay ${link.position}`} style={{ ...oBox, ...overlayStyle(ov), ...(snap ? { transition: 'none' } : {}) }}>
                  <iframe key={`o-${load}`} ref={dstEl} title={to.name} src={`canvas://project/${to.file}?present=1&preview=1`} width={oBox.width} height={oBox.height} tabIndex={-1} />
                </div>
              </>
            ) : (
              <div className="present-pane" style={paneStyle(dst)}>
                <iframe key={`d-${load}`} ref={dstEl} title={to.name} src={`canvas://project/${to.file}?present=1&preview=1`} width={to.width} height={dh} tabIndex={-1} />
              </div>
            )}
            {tap && phase === 'lead' && <span className="proto-preview-tap" style={{ left: tap.x, top: tap.y, transform: `translate(-50%, -50%) scale(${1 / k})` }} />}
          </div>
          {phase === 'loading' && <span className="proto-preview-loading" aria-label="Loading" />}
          {phase === 'done' && (
            <span className="proto-preview-replay" aria-hidden>
              <Icon name="replay" size={13} />
            </span>
          )}
        </div>
      )}
    </div>
  )
}
