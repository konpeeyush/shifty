import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FRAME_PRESETS, type Artboard, type FramePreset, type Project, type Rect, type Selection, type SizeMode } from '../shared/types'
import { childLayout, hitTest, parentSelector, registerFrame } from './bridge'
import { indexFromPoint } from './placement'
import { AskBar } from './AskBar'
import { DotLogo } from './DotLogo'
import type { ChildLayout, NodeInfo } from '../shared/types'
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
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const VIEW_MS = 240
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)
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
  /** File whose frame is in inline text editing (receives pointer events) */
  editingText: string | null
  onEditText: () => void
  onResizeNode: (width: number, height: number) => void
  onResizeFrame: (file: string, width: number, height: number) => void
  onContextMenu: (target: Selection | null, x: number, y: number) => void
  /** Saved frame positions (.canvas/layout.json); frames without one are auto-placed */
  positions: Record<string, { x: number; y: number }>
  onMoveFrames: (positions: Record<string, { x: number; y: number }>) => void
  onAddFrame: (size: FramePreset) => void
  /** Rectangle / Text tool click: insert at that point */
  onPlace: (tool: 'rect' | 'text', file: string, node: NodeInfo | null, x: number, y: number) => void
  onDropFiles: (paths: string[], file: string, node: NodeInfo | null, x: number, y: number) => void
  /** Drag of the selected (flow) element to a new position in its parent */
  onReorder: (file: string, selector: string, parent: string, index: number) => void
  /** Drag of the selected absolutely positioned element */
  onMoveAbsolute: (left: number, top: number) => void
  agentName: string
  onAsk: (text: string) => void
  /** Frame file → agent working on it (shows an animated logo before the title) */
  frameAgents: Record<string, string>
}

type Handle = 'nw' | 'ne' | 'sw' | 'se'
const HANDLES: Handle[] = ['nw', 'ne', 'sw', 'se']

const sizeLabel = (n: number, mode?: SizeMode) =>
  mode === 'fit' ? `Fit ${round(n)}` : mode === 'fill' ? `Fill ${round(n)}` : `${round(n)}`

export function Canvas(props: Props) {
  const { project, artboards, loaded, selection, hover, tool, reveal } = props
  const { onSelect, onHover, onCreateFrame, editingText, onEditText, onResizeNode, onResizeFrame, onContextMenu } = props
  const { positions, onMoveFrames, onPlace, onDropFiles, onReorder, onMoveAbsolute, agentName, onAsk, frameAgents } = props
  const [drag, setDrag] = useState<{ file: string; left: number; top: number } | null>(null)
  /** Insertion line while reordering by drag (world coordinates) */
  const [dropLine, setDropLine] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [nodeDragging, setNodeDragging] = useState(false)
  const layoutRef = useRef<{ layout: ChildLayout | null; index: number } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>({ x: 80, y: 80, zoom: 0.5 })
  const [panning, setPanning] = useState(false)
  const [spaceHeld, setSpaceHeld] = useState(false)
  const fitted = useRef(false)
  const viewRef = useRef(view)
  viewRef.current = view
  const pointer = useRef<{
    px: number
    py: number
    x: number
    y: number
    pan: boolean
    label?: string
    /** Frame that a drag would move, with its position at pointer down */
    frame?: { file: string; left: number; top: number }
    /** Selected element that a drag would move or reorder */
    node?: { file: string; selector: string; parent: string; absolute: boolean; left: number; top: number }
  } | null>(null)
  const hoverReq = useRef(0)
  const resizing = useRef<{ handle: Handle; px: number; py: number; w: number; h: number } | null>(null)

  useEffect(() => {
    fitted.current = false
  }, [project?.root])

  // ---------- layout ----------

  // Saved positions win; the rest flow left to right after the right-most saved frame.
  const layout = useMemo<Placed[]>(() => {
    let x = 0
    for (const a of artboards) {
      const p = positions[a.file]
      if (p) x = Math.max(x, p.x + a.width + GAP)
    }
    return artboards.map((a) => {
      if (drag?.file === a.file) return { ...a, left: drag.left, top: drag.top }
      const p = positions[a.file]
      if (p) return { ...a, left: p.x, top: p.y }
      const placed = { ...a, left: x, top: 0 }
      x += a.width + GAP
      return placed
    })
  }, [artboards, positions, drag])

  const byFile = useMemo(() => new Map(layout.map((a) => [a.file, a])), [layout])

  const bounds = useMemo(() => {
    if (!layout.length) return null
    const minX = Math.min(...layout.map((a) => a.left))
    const minY = Math.min(...layout.map((a) => a.top))
    return {
      x: minX,
      y: minY,
      width: Math.max(...layout.map((a) => a.left + a.width)) - minX,
      height: Math.max(...layout.map((a) => a.top + a.height)) - minY
    }
  }, [layout])

  // Smoothly move the camera (zoom buttons, fit, reveal). Wheel/pinch/drag stay direct.
  const anim = useRef(0)
  const stopAnim = () => cancelAnimationFrame(anim.current)
  const animateTo = useCallback((to: View) => {
    cancelAnimationFrame(anim.current)
    if (reduceMotion()) return setView(to)
    const from = viewRef.current
    const t0 = performance.now()
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / VIEW_MS)
      const e = easeOut(k)
      setView({
        // zoom interpolates in log space so it feels even
        zoom: Math.exp(Math.log(from.zoom) + (Math.log(to.zoom) - Math.log(from.zoom)) * e),
        x: from.x + (to.x - from.x) * e,
        y: from.y + (to.y - from.y) * e
      })
      if (k < 1) anim.current = requestAnimationFrame(step)
    }
    anim.current = requestAnimationFrame(step)
  }, [])

  const fit = useCallback((animate = true) => {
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
    const to = {
      zoom,
      x: (el.clientWidth - bounds.width * zoom) / 2 - bounds.x * zoom,
      y: (el.clientHeight - bounds.height * zoom) / 2 - bounds.y * zoom
    }
    if (animate) animateTo(to)
    else setView(to)
  }, [bounds, animateTo])

  useEffect(() => {
    if (!fitted.current && bounds) {
      fitted.current = true
      fit(false)
    }
  }, [bounds, fit])

  // Pan a newly created artboard into view.
  useEffect(() => {
    const el = ref.current
    const a = reveal && byFile.get(reveal.file)
    if (!el || !a) return
    const zoom = Math.min(
      viewRef.current.zoom,
      (el.clientWidth - FIT_PADDING * 2) / a.width,
      (el.clientHeight - FIT_PADDING * 2) / a.height
    )
    animateTo({
      zoom,
      x: el.clientWidth / 2 - (a.left + a.width / 2) * zoom,
      y: el.clientHeight / 2 - (a.top + a.height / 2) * zoom
    })
  }, [reveal, byFile, animateTo])

  const zoomAt = useCallback(
    (factor: number, sx?: number, sy?: number, animate = false) => {
      const el = ref.current
      if (!el) return
      const mx = sx ?? el.clientWidth / 2
      const my = sy ?? el.clientHeight / 2
      const target = (v: View) => {
        const zoom = clamp(v.zoom * factor, MIN_ZOOM, MAX_ZOOM)
        const k = zoom / v.zoom
        return { zoom, x: mx - (mx - v.x) * k, y: my - (my - v.y) * k }
      }
      if (animate) animateTo(target(viewRef.current))
      else {
        stopAnim()
        setView(target)
      }
    },
    [animateTo]
  )
  const zoomBy = (f: number) => zoomAt(f, undefined, undefined, true)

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
        stopAnim()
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
      else if (e.key === '=' || e.key === '+') zoomAt(1.25, undefined, undefined, true)
      else if (e.key === '-') zoomAt(0.8, undefined, undefined, true)
      else if (e.key === '1') zoomAt(1 / viewRef.current.zoom, undefined, undefined, true)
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
    const handle = (e.target as HTMLElement).closest<HTMLElement>('.handle')?.dataset.handle as Handle | undefined
    if (handle && selBox && e.button === 0) {
      e.stopPropagation()
      e.currentTarget.setPointerCapture(e.pointerId)
      resizing.current = { handle, px: e.clientX, py: e.clientY, w: selBox.width, h: selBox.height }
      return
    }
    if (e.button !== 0 && e.button !== 1) return
    e.currentTarget.setPointerCapture(e.pointerId)
    ref.current?.focus()
    const pan = panMode || e.button === 1
    if (pan) stopAnim()
    // Read the label now: after pointer capture, pointerup targets the canvas itself.
    const label = (e.target as HTMLElement).closest<HTMLElement>('.artboard-label')?.dataset.file
    // A frame can be dragged by its label, or from inside once the frame itself is selected.
    const hit = !pan && tool === 'move' ? pick(e.clientX, e.clientY) : null
    const frameFile = label ?? (hit && selection && !selection.node && selection.file === hit.a.file ? hit.a.file : undefined)
    const fa = frameFile ? byFile.get(frameFile) : undefined
    // Pressing inside the selected element arms a move/reorder drag (a plain click still selects).
    const sn = selection?.node
    const inSel =
      !pan && tool === 'move' && sn && hit && hit.a.file === selection!.file &&
      hit.x >= sn.rect.x && hit.x <= sn.rect.x + sn.rect.width && hit.y >= sn.rect.y && hit.y <= sn.rect.y + sn.rect.height
    const nodeArm = inSel && sn
      ? {
          file: selection!.file,
          selector: sn.selector,
          parent: parentSelector(sn.selector) ?? 'body',
          absolute: sn.absolute,
          left: sn.rect.x - (sn.parentRect?.x ?? 0),
          top: sn.rect.y - (sn.parentRect?.y ?? 0)
        }
      : undefined
    layoutRef.current = null
    pointer.current = {
      px: e.clientX,
      py: e.clientY,
      x: view.x,
      y: view.y,
      pan,
      label,
      frame: fa ? { file: fa.file, left: fa.left, top: fa.top } : undefined,
      node: nodeArm
    }
    if (pan) setPanning(true)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rz = resizing.current
    if (rz && selection) {
      const z = viewRef.current.zoom
      const dx = (e.clientX - rz.px) / z
      const dy = (e.clientY - rz.py) / z
      const w = rz.w + (rz.handle.includes('e') ? dx : -dx)
      const h = rz.h + (rz.handle.includes('s') ? dy : -dy)
      if (selection.node) onResizeNode(w, h)
      else onResizeFrame(selection.file, w, h)
      return
    }
    const p = pointer.current
    if (p?.pan) {
      setView((v) => ({ ...v, x: p.x + e.clientX - p.px, y: p.y + e.clientY - p.py }))
      return
    }
    if (p?.node && (nodeDragging || Math.hypot(e.clientX - p.px, e.clientY - p.py) > CLICK_SLOP)) {
      const z = viewRef.current.zoom
      const n = p.node
      if (!nodeDragging) {
        setNodeDragging(true)
        onHover(null)
      }
      if (n.absolute) {
        onMoveAbsolute(Math.round(n.left + (e.clientX - p.px) / z), Math.round(n.top + (e.clientY - p.py) / z))
        return
      }
      if (!layoutRef.current) {
        layoutRef.current = { layout: null, index: -1 }
        childLayout(n.file, n.parent).then((l) => layoutRef.current && (layoutRef.current.layout = l))
      }
      const lr = layoutRef.current
      const hit = pick(e.clientX, e.clientY)
      const a = byFile.get(n.file)
      if (!lr.layout || !hit || !a || hit.a.file !== n.file) return setDropLine(null)
      const index = indexFromPoint(lr.layout, hit.x, hit.y, n.selector)
      lr.index = index
      const others = lr.layout.items.filter((it) => it.selector !== n.selector)
      const pr = selection?.node?.parentRect ?? { x: 0, y: 0, width: a.width, height: a.height }
      if (lr.layout.direction === 'row') {
        const x = index < others.length ? others[index].rect.x - 2 : (others.at(-1) ? others.at(-1)!.rect.x + others.at(-1)!.rect.width + 2 : pr.x)
        setDropLine({ x: a.left + x, y: a.top + pr.y, w: 0, h: pr.height })
      } else {
        const y = index < others.length ? others[index].rect.y - 2 : (others.at(-1) ? others.at(-1)!.rect.y + others.at(-1)!.rect.height + 2 : pr.y)
        setDropLine({ x: a.left + pr.x, y: a.top + y, w: pr.width, h: 0 })
      }
      return
    }
    if (p?.frame && (drag || Math.hypot(e.clientX - p.px, e.clientY - p.py) > CLICK_SLOP)) {
      const z = viewRef.current.zoom
      onHover(null)
      setDrag({
        file: p.frame.file,
        left: Math.round(p.frame.left + (e.clientX - p.px) / z),
        top: Math.round(p.frame.top + (e.clientY - p.py) / z)
      })
      return
    }
    if (p || panMode || tool !== 'move') return
    const id = ++hoverReq.current
    resolveAt(e.clientX, e.clientY).then((sel) => {
      if (id === hoverReq.current) onHover(sel)
    })
  }

  const onPointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (resizing.current) {
      resizing.current = null
      return
    }
    const p = pointer.current
    pointer.current = null
    setPanning(false)
    if (nodeDragging) {
      setNodeDragging(false)
      setDropLine(null)
      const lr = layoutRef.current
      layoutRef.current = null
      if (p?.node && !p.node.absolute && lr && lr.index >= 0) onReorder(p.node.file, p.node.selector, p.node.parent, lr.index)
      return
    }
    if (drag) {
      // Freeze every frame on the page where it is now, so dragging one never shifts others.
      const all = Object.fromEntries(layout.map((a) => [a.file, { x: a.left, y: a.top }]))
      setDrag(null)
      onMoveFrames(all)
      const a = byFile.get(drag.file)
      if (a && selection?.file !== a.file) onSelect({ file: a.file, artboard: a.name, node: null })
      return
    }
    if (!p || p.pan) return
    if (Math.hypot(e.clientX - p.px, e.clientY - p.py) > CLICK_SLOP) return
    if (tool === 'frame') return onCreateFrame()
    if (tool === 'rect' || tool === 'text') {
      const hit = pick(e.clientX, e.clientY)
      if (!hit) return
      return onPlace(tool, hit.a.file, await hitTest(hit.a.file, hit.x, hit.y), hit.x, hit.y)
    }
    if (tool !== 'move') return
    const a = p.label ? byFile.get(p.label) : undefined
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
  const parentBox =
    selection?.node?.parentRect && byFile.get(selection.file)
      ? box({ ...selection, node: { ...selection.node, rect: selection.node.parentRect } })
      : null
  const hoverBox = sameTarget(hover, selection) ? null : box(hover)
  const z = view.zoom

  /**
   * Where the Ask pill goes (canvas coordinates, right edge anchored): above the selection's
   * top-right corner, or below it when that would cover the frame's title.
   */
  const askPlacement = (b: Rect, file: string) => {
    const left = view.x + b.x * z
    const right = view.x + (b.x + b.width) * z
    const top = view.y + b.y * z
    const bottom = view.y + (b.y + b.height) * z
    const W = 92 // pill width (closed)
    const above = { x: Math.max(left + W, right), y: top - 36 }
    const host = ref.current?.getBoundingClientRect()
    const label = ref.current?.querySelector<HTMLElement>(`.artboard-label[data-file="${CSS.escape(file)}"]`)?.getBoundingClientRect()
    if (host && label) {
      const l = { x1: label.left - host.left - 4, y1: label.top - host.top - 4, x2: label.right - host.left + 4, y2: label.bottom - host.top + 4 }
      const hits = above.x - W < l.x2 && above.x > l.x1 && above.y < l.y2 && above.y + 28 > l.y1
      if (hits || above.y < 8) return { x: above.x, y: bottom + 34 }
    }
    return { x: above.x, y: Math.max(8, above.y) }
  }

  const cursor = panning || drag ? 'grabbing' : nodeDragging ? 'move' : panMode ? 'grab' : tool === 'frame' || tool === 'rect' ? 'crosshair' : tool === 'text' ? 'text' : 'default'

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
      onContextMenu={async (e) => {
        e.preventDefault()
        if (tool !== 'move') return
        const { clientX: x, clientY: y } = e
        const label = (e.target as HTMLElement).closest<HTMLElement>('.artboard-label')?.dataset.file
        const a = label ? byFile.get(label) : undefined
        onContextMenu(a ? { file: a.file, artboard: a.name, node: null } : await resolveAt(x, y), x, y)
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={async (e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        const paths = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean)
        const hit = pick(e.clientX, e.clientY)
        if (!hit || !paths.length) return
        onDropFiles(paths, hit.a.file, await hitTest(hit.a.file, hit.x, hit.y), hit.x, hit.y)
      }}
      onDoubleClick={(e) => {
        if (tool === 'move' && selection?.node && !(e.target as HTMLElement).closest('.handle')) onEditText()
      }}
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
              // Never wider than the frame on screen (no overlap when zoomed out); hidden when tiny.
              style={{ transform: `scale(${1 / z})`, maxWidth: a.width * z, display: a.width * z < 24 ? 'none' : undefined }}
              title={a.name}
            >
              {a.name}
            </div>
            <iframe
              ref={(el) => registerFrame(a.file, el)}
              title={a.name}
              src={`canvas://project/${a.file}?v=${encodeURIComponent(a.version)}`}
              width={a.width}
              height={a.height}
              style={editingText === a.file ? { pointerEvents: 'auto' } : undefined}
            />
            {frameAgents[a.file] && (
              // Agent working on this frame: soft blur + dim over the frame, logo on top.
              <div className="agent-overlay">
                <div className="agent-overlay-logo" style={{ transform: `scale(${Math.min(1 / z, (a.width * 0.6) / 120)})` }}>
                  <DotLogo agent={frameAgents[a.file]} size={120} />
                </div>
              </div>
            )}
          </div>
        ))}

        {hoverBox && <div className="overlay hover" style={{ ...pos(hoverBox), borderWidth: 1.5 / z }} />}
        {dropLine && (
          <div
            className="drop-line"
            style={{ left: dropLine.x, top: dropLine.y, width: dropLine.w || 2 / z, height: dropLine.h || 2 / z }}
          />
        )}
        {parentBox && !editingText && (
          <div className="overlay parent" style={{ ...pos(parentBox), borderWidth: 1 / z }} />
        )}
        {selBox && !editingText && (
          <div className="overlay selected" style={{ ...pos(selBox), borderWidth: 1.5 / z }}>
            {HANDLES.map((h) => (
              <div
                key={h}
                className={`handle ${h}`}
                data-handle={h}
                style={{ width: 8 / z, height: 8 / z, borderWidth: 1.5 / z }}
              />
            ))}
            <div className="size-badge" style={{ transform: `translateX(-50%) scale(${1 / z})` }}>
              {sizeLabel(selBox.width, selection?.node?.sizing.width)} ×{' '}
              {sizeLabel(selBox.height, selection?.node?.sizing.height)}
            </div>
          </div>
        )}
      </div>

      {selBox && selection?.node && tool === 'move' && !editingText && !nodeDragging && !panning && (
        <AskBar {...askPlacement(selBox, selection.file)} agentName={agentName} onAsk={onAsk} />
      )}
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
          <p className="empty-title">Add a frame to start</p>
          <div className="frame-presets">
            {FRAME_PRESETS.map((p) => (
              <button key={p.name} className="frame-preset" onClick={() => props.onAddFrame(p)}>
                <span
                  className="frame-preset-shape"
                  style={{ aspectRatio: `${p.width} / ${p.height}`, [p.width > p.height ? 'width' : 'height']: 44 }}
                />
                <span>{p.name}</span>
                <span className="dim">
                  {p.width}×{p.height}
                </span>
              </button>
            ))}
          </div>
          <p className="dim">
            or press <kbd>F</kbd> and click the canvas, or ask your agent to design a screen.
          </p>
        </div>
      )}

      {!!artboards.length && (
        <div className="canvas-controls">
          <button className="btn icon" onClick={() => zoomBy(0.8)} title="Zoom out (⌘−)">
            <Icon name="minus" size={14} />
          </button>
          <button className="btn zoom" onClick={() => zoomBy(1 / view.zoom)} title="Zoom to 100% (⌘1)">
            {Math.round(view.zoom * 100)}%
          </button>
          <button className="btn icon" onClick={() => zoomBy(1.25)} title="Zoom in (⌘=)">
            <Icon name="plus" size={14} />
          </button>
          <button className="btn icon" onClick={() => fit()} title="Zoom to fit (⌘0)">
            <Icon name="fit" size={14} />
          </button>
        </div>
      )}
    </div>
  )
}

const pos = (r: Rect) => ({ left: r.x, top: r.y, width: r.width, height: r.height })
