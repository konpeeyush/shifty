import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Artboard, Project, Rect, Selection } from '../shared/types'
import { hitTest, registerFrame } from './bridge'
import type { Tool } from './Toolbar'
import { Icon } from './icons'

const GAP = 120
const MIN_ZOOM = 0.02
const MAX_ZOOM = 8
const FIT_PADDING = 64
const CLICK_SLOP = 4

interface View {
  x: number
  y: number
  zoom: number
}

type Placed = Artboard & { left: number; top: number }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const round = (n: number) => Math.round(n * 10) / 10

interface Props {
  project: Project | null
  artboards: Artboard[]
  loaded: boolean
  selection: Selection | null
  hover: Selection | null
  tool: Tool
  reveal: { file: string; n: number } | null
  onSelect: (sel: Selection | null) => void
  onHover: (sel: Selection | null) => void
  onCreateFrame: () => void
}

export function Canvas(props: Props) {
  const { project, artboards, loaded, selection, hover, tool, reveal } = props
  const { onSelect, onHover, onCreateFrame } = props
  const ref = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>({ x: 80, y: 80, zoom: 0.5 })
  const [panning, setPanning] = useState(false)
  const [spaceHeld, setSpaceHeld] = useState(false)
  const fitted = useRef(false)
  const viewRef = useRef(view)
  viewRef.current = view
  const pointer = useRef<{ px: number; py: number; x: number; y: number; pan: boolean } | null>(null)
  const hoverReq = useRef(0)

  useEffect(() => {
    fitted.current = false
  }, [project?.root])

  // ---------- layout ----------

  const layout = useMemo<Placed[]>(() => {
    let x = 0
    return artboards.map((a) => {
      const placed = { ...a, left: x, top: 0 }
      x += a.width + GAP
      return placed
    })
  }, [artboards])

  const byFile = useMemo(() => new Map(layout.map((a) => [a.file, a])), [layout])

  const bounds = useMemo(() => {
    if (!layout.length) return null
    const last = layout[layout.length - 1]
    return { width: last.left + last.width, height: Math.max(...layout.map((a) => a.height)) }
  }, [layout])

  const fit = useCallback(() => {
    const el = ref.current
    if (!el || !bounds) return
    const zoom = clamp(
      Math.min(
        (el.clientWidth - FIT_PADDING * 2) / bounds.width,
        (el.clientHeight - FIT_PADDING * 2) / bounds.height
      ),
      MIN_ZOOM,
      1
    )
    setView({
      zoom,
      x: (el.clientWidth - bounds.width * zoom) / 2,
      y: (el.clientHeight - bounds.height * zoom) / 2
    })
  }, [bounds])

  useEffect(() => {
    if (!fitted.current && bounds) {
      fitted.current = true
      fit()
    }
  }, [bounds, fit])

  // Pan a newly created artboard into view.
  useEffect(() => {
    const el = ref.current
    const a = reveal && byFile.get(reveal.file)
    if (!el || !a) return
    setView((v) => {
      const zoom = Math.min(
        v.zoom,
        (el.clientWidth - FIT_PADDING * 2) / a.width,
        (el.clientHeight - FIT_PADDING * 2) / a.height
      )
      return {
        zoom,
        x: el.clientWidth / 2 - (a.left + a.width / 2) * zoom,
        y: el.clientHeight / 2 - (a.top + a.height / 2) * zoom
      }
    })
  }, [reveal, byFile])

  const zoomAt = useCallback((factor: number, sx?: number, sy?: number) => {
    const el = ref.current
    if (!el) return
    const mx = sx ?? el.clientWidth / 2
    const my = sy ?? el.clientHeight / 2
    setView((v) => {
      const zoom = clamp(v.zoom * factor, MIN_ZOOM, MAX_ZOOM)
      const k = zoom / v.zoom
      return { zoom, x: mx - (mx - v.x) * k, y: my - (my - v.y) * k }
    })
  }, [])

  // ---------- input: wheel, keys ----------

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) {
        const rect = el.getBoundingClientRect()
        zoomAt(Math.exp(-clamp(e.deltaY, -50, 50) * 0.01), e.clientX - rect.left, e.clientY - rect.top)
      } else {
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }))
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoomAt])

  useEffect(() => {
    const typing = (t: EventTarget | null) =>
      !!(t as HTMLElement | null)?.closest?.('.sidebar, input, textarea, select')
    const onDown = (e: KeyboardEvent) => {
      if (typing(e.target)) return
      if (e.code === 'Space') {
        e.preventDefault()
        setSpaceHeld(true)
        return
      }
      if (!(e.metaKey || e.ctrlKey)) return
      if (e.key === '0') fit()
      else if (e.key === '=' || e.key === '+') zoomAt(1.25)
      else if (e.key === '-') zoomAt(0.8)
      else if (e.key === '1') zoomAt(1 / viewRef.current.zoom)
      else return
      e.preventDefault()
    }
    const onUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false)
    }
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    return () => {
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
    }
  }, [fit, zoomAt])

  // ---------- input: pointer ----------

  /** Artboard under a screen point, with artboard-local coordinates. */
  const pick = (clientX: number, clientY: number) => {
    const el = ref.current
    if (!el) return null
    const r = el.getBoundingClientRect()
    const v = viewRef.current
    const wx = (clientX - r.left - v.x) / v.zoom
    const wy = (clientY - r.top - v.y) / v.zoom
    for (const a of layout) {
      if (wx >= a.left && wx <= a.left + a.width && wy >= a.top && wy <= a.top + a.height) {
        return { a, x: wx - a.left, y: wy - a.top }
      }
    }
    return null
  }

  const resolveAt = async (clientX: number, clientY: number): Promise<Selection | null> => {
    const hit = pick(clientX, clientY)
    if (!hit) return null
    const node = await hitTest(hit.a.file, hit.x, hit.y)
    return { file: hit.a.file, artboard: hit.a.name, node }
  }

  const panMode = tool === 'hand' || spaceHeld

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('.canvas-controls, .canvas-empty')) return
    if (e.button !== 0 && e.button !== 1) return
    e.currentTarget.setPointerCapture(e.pointerId)
    ref.current?.focus()
    const pan = panMode || e.button === 1
    pointer.current = { px: e.clientX, py: e.clientY, x: view.x, y: view.y, pan }
    if (pan) setPanning(true)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = pointer.current
    if (p?.pan) {
      setView((v) => ({ ...v, x: p.x + e.clientX - p.px, y: p.y + e.clientY - p.py }))
      return
    }
    if (p || panMode || tool !== 'move') return
    const id = ++hoverReq.current
    resolveAt(e.clientX, e.clientY).then((sel) => {
      if (id === hoverReq.current) onHover(sel)
    })
  }

  const onPointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    const p = pointer.current
    pointer.current = null
    setPanning(false)
    if (!p || p.pan) return
    if (Math.hypot(e.clientX - p.px, e.clientY - p.py) > CLICK_SLOP) return
    if (tool === 'frame') return onCreateFrame()
    if (tool !== 'move') return
    const label = (e.target as HTMLElement).closest<HTMLElement>('.artboard-label')
    const a = label?.dataset.file ? byFile.get(label.dataset.file) : undefined
    if (a) return onSelect({ file: a.file, artboard: a.name, node: null })
    onSelect(await resolveAt(e.clientX, e.clientY))
  }

  const onPointerLeave = () => {
    if (!pointer.current) {
      hoverReq.current++
      onHover(null)
    }
  }

  // ---------- overlays ----------

  const box = (sel: Selection | null): Rect | null => {
    const a = sel ? byFile.get(sel.file) : undefined
    if (!a || !sel) return null
    if (!sel.node) return { x: a.left, y: a.top, width: a.width, height: a.height }
    const r = sel.node.rect
    return { x: a.left + r.x, y: a.top + r.y, width: r.width, height: r.height }
  }
  const sameTarget = (a: Selection | null, b: Selection | null) =>
    !!a && !!b && a.file === b.file && (a.node?.selector ?? null) === (b.node?.selector ?? null)

  const selBox = box(selection)
  const hoverBox = sameTarget(hover, selection) ? null : box(hover)
  const z = view.zoom

  const cursor = panning ? 'grabbing' : panMode ? 'grab' : tool === 'frame' ? 'crosshair' : 'default'

  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="canvas"
      style={{ cursor }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerLeave}
    >
      <div className="world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${z})` }}>
        {layout.map((a) => (
          <div
            key={a.file}
            className="artboard"
            style={{ left: a.left, top: a.top, width: a.width, height: a.height }}
          >
            <div
              className={`artboard-label${selection?.file === a.file ? ' active' : ''}`}
              data-file={a.file}
              style={{ transform: `scale(${1 / z})` }}
            >
              {a.name}
            </div>
            <iframe
              ref={(el) => registerFrame(a.file, el)}
              title={a.name}
              src={`canvas://project/${a.file}?v=${encodeURIComponent(a.version)}`}
              width={a.width}
              height={a.height}
            />
          </div>
        ))}

        {hoverBox && <div className="overlay hover" style={{ ...pos(hoverBox), borderWidth: 1.5 / z }} />}
        {selBox && (
          <div className="overlay selected" style={{ ...pos(selBox), borderWidth: 1.5 / z }}>
            <div className="size-badge" style={{ transform: `translateX(-50%) scale(${1 / z})` }}>
              {round(selBox.width)} × {round(selBox.height)}
            </div>
          </div>
        )}
      </div>

      {!project && (
        <div className="canvas-empty">
          <p>Open a project folder to start designing.</p>
          <button className="btn primary" onClick={() => window.api.openProject()}>
            Open folder…
          </button>
        </div>
      )}
      {project && loaded && !artboards.length && (
        <div className="canvas-empty">
          <p>This page is empty.</p>
          <p className="dim">
            Press <kbd>F</kbd> and click to add a frame, or ask your agent to design a screen.
          </p>
        </div>
      )}

      {!!artboards.length && (
        <div className="canvas-controls">
          <button className="btn icon" onClick={() => zoomAt(0.8)} title="Zoom out (⌘−)">
            <Icon name="minus" size={14} />
          </button>
          <button className="btn zoom" onClick={() => zoomAt(1 / view.zoom)} title="Zoom to 100% (⌘1)">
            {Math.round(view.zoom * 100)}%
          </button>
          <button className="btn icon" onClick={() => zoomAt(1.25)} title="Zoom in (⌘=)">
            <Icon name="plus" size={14} />
          </button>
          <button className="btn icon" onClick={fit} title="Zoom to fit (⌘0)">
            <Icon name="fit" size={14} />
          </button>
        </div>
      )}
    </div>
  )
}

const pos = (r: Rect) => ({ left: r.x, top: r.y, width: r.width, height: r.height })
