import { useEffect, useRef, useState } from 'react'
import type { LayerChange } from '../shared/types'
import { changeLine, groupChanges } from '../shared/changes'

/**
 * ?hl= for a preview frame (canvas://…): outlines the layers that changed on that side, green
 * for added, amber for changed, red for removed (see withHighlights in main/index.ts).
 */
export function highlightQuery(layers: LayerChange[], side: 'before' | 'after'): string {
  const list = layers.flatMap((c) => {
    if (c.selector === 'body') return []
    if (side === 'after') return c.kind === 'removed' ? [] : [{ s: c.selector, k: c.kind }]
    if (c.kind === 'removed') return [{ s: c.selector, k: 'removed' }]
    return c.kind === 'changed' && c.from ? [{ s: c.from, k: 'changed' }] : []
  })
  // Long lists would make a huge URL: the first 150 are plenty to see.
  return list.length ? `&hl=${encodeURIComponent(JSON.stringify(list.slice(0, 150)))}` : ''
}

/** The selector of a changed layer on one side (null: it isn't on that side). */
export function sideSelector(c: LayerChange, side: 'before' | 'after'): string | null {
  if (c.selector === 'body') return 'body'
  if (side === 'after') return c.kind === 'removed' ? null : c.selector
  return c.kind === 'removed' ? c.selector : c.kind === 'added' ? null : (c.from ?? c.selector)
}

/** The layers of a group on one side, as one selector list (the view zooms to all of them). */
export function groupSelector(group: LayerChange[], side: 'before' | 'after'): string | null {
  const list = [...new Set(group.map((c) => sideSelector(c, side)).filter((x): x is string => !!x))]
  return list.length ? list.join(', ') : null
}

type Rect = { x: number; y: number; w: number; h: number }
type View = { z: number; x: number; y: number }

/**
 * A frame before and after as one picture with a slider: the earlier version left of the line,
 * the later one right of it (drag anywhere, or the arrow keys on the line). Scroll to pan,
 * pinch or ⌘-scroll to zoom, or use the buttons. With `focus`, both sides zoom to those layers
 * (each frame says where they are, see ?measure= in main/index.ts). With only one side, it's
 * that frame alone.
 */
export function DiffStage({ before, after, size, labels, focus, focusKey, image }: {
  /** null: the frame isn't on that side */
  before: string | null
  after: string | null
  size: { width: number; height: number }
  labels: [string, string]
  /** Selectors to zoom to on each side; null: the whole frame */
  focus: { before: string | null; after: string | null } | null
  /** Changes when the same layer is picked again, so the view goes back to it */
  focusKey?: unknown
  /** An image file: transparent areas show as a checkerboard */
  image?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const frames = { before: useRef<HTMLIFrameElement>(null), after: useRef<HTMLIFrameElement>(null) }
  const [dim, setDim] = useState({ w: 0, h: 0 })
  const [pos, setPos] = useState(0.5)
  const [view, setView] = useState<View | null>(null)
  const [anim, setAnim] = useState(false)
  const [loaded, setLoaded] = useState({ before: false, after: false })
  const both = !!before && !!after

  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setDim({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  useEffect(() => setLoaded({ before: false, after: false }), [before, after])

  const fitRect = (r: Rect, pad: number, max: number): View => {
    const z = Math.min(max, (dim.w - 2 * pad) / r.w, (dim.h - 2 * pad) / r.h)
    return { z, x: (dim.w - r.w * z) / 2 - r.x * z, y: (dim.h - r.h * z) / 2 - r.y * z }
  }
  const whole = () => fitRect({ x: 0, y: 0, w: size.width, h: size.height }, 16, 2)
  const go = (v: View) => (setAnim(true), setView(v))

  // Zoom to the focused layers once the frames have loaded and said where they are.
  useEffect(() => {
    if (!dim.w || !dim.h) return
    if (!focus) return go(whole())
    const sides = (['before', 'after'] as const).filter((s) => focus[s] && (s === 'before' ? before : after))
    if (!sides.length || sides.some((s) => !loaded[s])) return
    const got: Partial<Record<'before' | 'after', Rect | null>> = {}
    const on = (e: MessageEvent) => {
      const m = e.data
      if (m?.dc !== 'focusRect') return
      const s = sides.find((x) => frames[x].current?.contentWindow === e.source)
      if (!s) return
      got[s] = m.found ? { x: m.x, y: m.y, w: m.w, h: m.h } : null
      if (sides.every((x) => x in got)) {
        const rs = Object.values(got).filter((r): r is Rect => !!r)
        if (!rs.length) return go(whole())
        const x = Math.min(...rs.map((r) => r.x))
        const y = Math.min(...rs.map((r) => r.y))
        const r = { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y }
        // Room around the layers so they're seen in place; small ones (icons) get relatively more.
        go(fitRect(r, Math.min(120, Math.max(40, Math.min(r.w, r.h) * 0.5)), 4))
      }
    }
    window.addEventListener('message', on)
    for (const s of sides) frames[s].current?.contentWindow?.postMessage({ dc: 'focusAsk', sel: focus[s] }, '*')
    return () => window.removeEventListener('message', on)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.before, focus?.after, focusKey, loaded.before, loaded.after, dim.w, dim.h, size.width, size.height])

  // Scroll pans, pinch / ⌘-scroll zooms around the pointer.
  useEffect(() => {
    const el = box.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      setAnim(false)
      setView((v) => {
        if (!v) return v
        if (e.ctrlKey || e.metaKey) {
          const r = el.getBoundingClientRect()
          const cx = e.clientX - r.left
          const cy = e.clientY - r.top
          const z = Math.min(8, Math.max(0.05, v.z * Math.exp(-e.deltaY * 0.01)))
          return { z, x: cx - ((cx - v.x) * z) / v.z, y: cy - ((cy - v.y) * z) / v.z }
        }
        return { ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const zoomBy = (f: number) =>
    view && go({ z: Math.min(8, Math.max(0.05, view.z * f)), x: dim.w / 2 - ((dim.w / 2 - view.x) * Math.min(8, Math.max(0.05, view.z * f))) / view.z, y: dim.h / 2 - ((dim.h / 2 - view.y) * Math.min(8, Math.max(0.05, view.z * f))) / view.z })

  const drag = useRef<{ x: number; y: number; v: View } | null>(null)
  const move = (e: React.PointerEvent) => {
    if (drag.current) {
      const d = drag.current
      setAnim(false)
      return setView({ ...d.v, x: d.v.x + e.clientX - d.x, y: d.v.y + e.clientY - d.y })
    }
    const r = box.current!.getBoundingClientRect()
    setPos(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)))
  }
  const v = view ?? (dim.w ? whole() : null)
  const style = v ? { transform: `translate(${v.x}px, ${v.y}px) scale(${v.z})`, transition: anim ? 'transform 0.28s ease' : 'none' } : { visibility: 'hidden' as const }
  const frame = (s: 'before' | 'after', src: string) => (
    <iframe ref={frames[s]} title={labels[s === 'before' ? 0 : 1]} src={src} width={size.width} height={size.height} tabIndex={-1} style={style} onLoad={() => setLoaded((l) => ({ ...l, [s]: true }))} />
  )
  return (
    <div
      ref={box}
      className={`diff-stage${both ? '' : ' single'}${image ? ' image' : ''}`}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('.diff-tools')) return
        e.currentTarget.setPointerCapture(e.pointerId)
        // One frame, Alt-drag or the middle button pans. Otherwise dragging moves the line.
        if ((!both || e.button === 1 || e.altKey) && v) drag.current = { x: e.clientX, y: e.clientY, v }
        else move(e)
      }}
      onPointerMove={(e) => (e.buttons & 1 || e.buttons & 4) && move(e)}
      onPointerUp={() => (drag.current = null)}
    >
      {before && frame('before', before)}
      {after && (both ? <div className="swipe-after" style={{ clipPath: `inset(0 0 0 ${pos * 100}%)` }}>{frame('after', after)}</div> : frame('after', after))}
      {both && (
        <div
          className="swipe-line"
          style={{ left: `${pos * 100}%` }}
          role="slider"
          tabIndex={0}
          aria-label="Before and after"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(pos * 100)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') (e.preventDefault(), setPos((p) => Math.min(1, Math.max(0, p + (e.key === 'ArrowLeft' ? -0.05 : 0.05)))))
          }}
        >
          <span className="swipe-knob">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6-6 6 6 6M15 6l6 6-6 6" /></svg>
          </span>
        </div>
      )}
      {before && <span className="swipe-label before" style={{ opacity: both && pos < 0.12 ? 0 : 1 }}>{labels[0]}</span>}
      {after && <span className="swipe-label after" style={{ opacity: both && pos > 0.88 ? 0 : 1 }}>{labels[1]}</span>}
      <div className="diff-tools" onPointerDown={(e) => e.stopPropagation()}>
        <button title="Zoom out" onClick={() => zoomBy(1 / 1.4)}>−</button>
        <span className="diff-zoom">{v ? Math.round(v.z * 100) : 100}%</span>
        <button title="Zoom in" onClick={() => zoomBy(1.4)}>+</button>
        <button className="diff-fit" title="Fit the whole frame" onClick={() => go(whole())}>Fit</button>
      </div>
    </div>
  )
}

/** The changed layers of a frame, as a list beside the previews (ChangeView, Compare). Pick one to zoom to it. */
export function LayerList({ layers, title = 'Changed layers', active = null, onPick }: { layers: LayerChange[]; title?: string; active?: number | null; onPick?: (i: number | null) => void }) {
  const groups = groupChanges(layers)
  return (
    <div className="change-layers">
      <div className="change-layers-head">
        {title}
        <span className="sc-badge">{groups.length}</span>
      </div>
      {onPick && (
        <button className={`change-layers-whole${active === null ? ' on' : ''}`} onClick={() => onPick(null)}>
          Whole frame
        </button>
      )}
      <div className="change-layers-body">
        {groups.map(({ c, i, n }) => {
          const l = changeLine(c)
          return (
            <div
              key={i}
              className={`sc-layer ${c.kind}${active === i ? ' on' : ''}${onPick ? ' pick' : ''}`}
              title={n > 1 ? `${l.all} (${n} layers)` : l.all}
              onClick={onPick ? () => onPick(i) : undefined}
            >
              <span className="sc-layer-dot" />
              <span className="sc-layer-body">
                <span className="sc-layer-name">
                  {c.path.length ? c.path.join(' › ') : l.name}
                  {n > 1 && <span className="sc-layer-times">×{n}</span>}
                </span>
                <span className="sc-layer-text dim">{l.all.slice(l.all.indexOf(': ') + 2)}</span>
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
