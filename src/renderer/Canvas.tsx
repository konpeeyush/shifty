import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FRAME_PRESETS, type Artboard, type Comment, type FramePreset, type Guides, type LinkInfo, type Project, type Rect, type Selection, type SizeMode } from '../shared/types'
import { gridLines } from '../shared/grid'
import { childLayout, frameLinks, framePins, hitTest, marqueeNodes, onFrameReady, parentSelector, registerFrame, setFrameView, setFramesMoving, type PinResult } from './bridge'
import { indexFromPoint } from './placement'
import { measure, snapBox, union, type GuideLine, type Measure } from './snapping'
import { AskBar } from './AskBar'
import { DotLogo } from './DotLogo'
import type { ChildLayout, NodeInfo } from '../shared/types'
import type { Tool } from './Toolbar'
import { Icon } from './icons'
import { COMPONENT_DRAG, ICON_DRAG } from './AssetsPanel'
import { CommentPin } from './Comments'

const GAP = 120
const MIN_ZOOM = 0.02
const MAX_ZOOM = 8
/** The canvas counts as still once nothing has moved for this long (shaders resume). */
const MOVE_SETTLE_MS = 150
const FIT_PADDING = 64
const CLICK_SLOP = 4
/** Snap distance in screen pixels */
const SNAP_PX = 6
const RULER = 20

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
const same = (a: Selection | null, b: Selection | null) =>
  !!a && !!b && a.file === b.file && (a.node?.selector ?? null) === (b.node?.selector ?? null)
const intersects = (a: Rect, b: Rect) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
const rectOf = (x1: number, y1: number, x2: number, y2: number): Rect => ({
  x: Math.min(x1, x2),
  y: Math.min(y1, y2),
  width: Math.abs(x2 - x1),
  height: Math.abs(y2 - y1)
})
const stored = (key: string, def: boolean) => {
  const v = localStorage.getItem(key)
  return v === null ? def : v === '1'
}

export interface AbsoluteMove {
  file: string
  selector: string
  left: number
  top: number
}

interface Props {
  project: Project | null
  /** Current page id (guides are saved per page) */
  page: string | null
  artboards: Artboard[]
  loaded: boolean
  /** Primary selection (last picked) */
  selection: Selection | null
  /** Everything selected, including the primary */
  selections: Selection[]
  hover: Selection | null
  tool: Tool
  reveal: { file: string; n: number } | null
  onSelect: (sel: Selection | null) => void
  /** Shift-click: add to or remove from the selection */
  onToggleSelect: (sel: Selection) => void
  /** Drag-select result; `additive` keeps the current selection (Shift) */
  onSelectMany: (list: Selection[], additive: boolean) => void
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
  /** Markup dropped from the Assets panel (icons) */
  onDropHtml: (html: string, file: string, node: NodeInfo | null, x: number, y: number) => void
  /** Drag of selected flow layers (siblings) to a new position in their parent */
  onReorder: (file: string, items: { selector: string; tag: string }[], parent: string, index: number, siblingCount: number) => void
  /** Drag of selected absolutely positioned layers (new left/top for each) */
  onMoveAbsolute: (moves: AbsoluteMove[]) => void
  agentName: string
  onAsk: (text: string) => void
  /** Undo / redo of in-app edits (buttons next to zoom) */
  history: { undo: number; redo: number }
  onUndo: () => void
  onRedo: () => void
  /** Frame file → agent working on it (shows an animated logo before the title) */
  frameAgents: Record<string, string>
  /** Component dragged from the Assets panel */
  onDropComponent: (name: string, file: string, node: NodeInfo | null, x: number, y: number) => void
  /** Prototype view: link arrows between frames */
  showLinks: boolean
  onToggleLinks: () => void
  /** Links the selected layer to this frame (dragged from the connector handle) */
  onLinkTo: (file: string) => void
  onPresent: () => void
  /** Version history panel */
  historyOpen: boolean
  onToggleHistory: () => void
  /** Comments: pins show in comment mode (tool 'comment') */
  comments: Comment[]
  commentNumbers: Map<string, number>
  showResolved: boolean
  activeComment: string | null
  onOpenComment: (id: string | null) => void
  /** Comment tool click: where the new comment goes (world point for the composer) */
  onCommentAt: (draft: { file: string; artboard: string; node: NodeInfo | null; fx: number; fy: number; wx: number; wy: number }) => void
  /** Pins whose layer moved: save the selector found now */
  onCommentsRefound: (patches: { id: string; patch: Partial<Comment> }[]) => void
  /** Popovers drawn over the canvas (comment composer / thread), in screen coordinates */
  renderOverlay?: (api: { toScreen: (wx: number, wy: number) => { x: number; y: number }; pins: Record<string, { x: number; y: number }> }) => React.ReactNode
}

type Handle = 'nw' | 'ne' | 'sw' | 'se'
const HANDLES: Handle[] = ['nw', 'ne', 'sw', 'se']

const sizeLabel = (n: number, mode?: SizeMode) =>
  mode === 'fit' ? `Fit ${round(n)}` : mode === 'fill' ? `Fill ${round(n)}` : `${round(n)}`

/** Ruler tick spacing (world units) that keeps labels at least ~60px apart. */
function tickStep(zoom: number) {
  for (const s of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000]) if (s * zoom >= 60) return s
  return 100000
}

export function Canvas(props: Props) {
  const { project, page, artboards, loaded, selection, selections, hover, tool, reveal } = props
  const { onSelect, onToggleSelect, onSelectMany, onHover, onCreateFrame, editingText, onEditText, onResizeNode, onResizeFrame, onContextMenu } = props
  const { positions, onMoveFrames, onPlace, onDropFiles, onReorder, onMoveAbsolute, agentName, onAsk, frameAgents } = props
  /** Frames being dragged and by how much (world units) */
  const [drag, setDrag] = useState<{ files: string[]; dx: number; dy: number } | null>(null)
  /** Insertion line while reordering by drag (world coordinates) */
  const [dropLine, setDropLine] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [nodeDragging, setNodeDragging] = useState(false)
  /** Drag-select box (world coordinates) */
  const [marquee, setMarquee] = useState<Rect | null>(null)
  /** Smart guides shown while moving / resizing (world coordinates) */
  const [snapLines, setSnapLines] = useState<GuideLine[]>([])
  const [altHeld, setAltHeld] = useState(false)
  const [showRulers, setShowRulers] = useState(() => stored('rulers', false))
  const [showGrids, setShowGrids] = useState(() => stored('layoutGrids', true))
  const [guides, setGuides] = useState<Guides>({ x: [], y: [] })
  /** Guide being dragged (from a ruler or an existing guide); screen position while dragging */
  const [guideDrag, setGuideDrag] = useState<{ axis: 'x' | 'y'; index: number | null; screen: number } | null>(null)
  /** Comment pins (world coordinates), by comment id */
  const [pins, setPins] = useState<Record<string, { x: number; y: number; lost: boolean }>>({})
  /** Prototype links per frame (frame-local rects) */
  const [links, setLinks] = useState<Record<string, LinkInfo[]>>({})
  const layoutRef = useRef<{ layout: ChildLayout | null; index: number } | null>(null)
  /** Sibling boxes (frame-local) that a moving / resizing layer snaps to */
  const snapTargets = useRef<Rect[] | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>({ x: 80, y: 80, zoom: 0.5 })
  const [panning, setPanning] = useState(false)
  const [spaceHeld, setSpaceHeld] = useState(false)
  const fitted = useRef(false)
  // Below this width the corner controls and the toolbar don't fit in one row.
  const [narrow, setNarrow] = useState(false)
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      setNarrow(el.clientWidth < 720)
      setViewport({ width: el.clientWidth, height: el.clientHeight })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const viewRef = useRef(view)
  viewRef.current = view
  const pointer = useRef<{
    px: number
    py: number
    x: number
    y: number
    pan: boolean
    shift: boolean
    label?: string
    /** Frames that a drag would move, with their positions at pointer down */
    frames?: { file: string; left: number; top: number; width: number; height: number }[]
    /** Selected layers that a drag would move or reorder */
    nodes?: { file: string; selector: string; tag: string; parent: string; absolute: boolean; left: number; top: number; rect: Rect }[]
    /** Start of a drag-select: inside a frame (file) or on the empty canvas */
    marquee?: { file?: string; wx: number; wy: number }
  } | null>(null)
  const hoverReq = useRef(0)
  const resizing = useRef<{ handle: Handle; px: number; py: number; w: number; h: number } | null>(null)

  // Fit the frames when a project or page opens (a page's frames load after it's picked).
  useEffect(() => {
    fitted.current = false
  }, [project?.root, page])

  // ---------- guides (per page, .canvas/guides.json) ----------

  useEffect(() => {
    setGuides({ x: [], y: [] })
    if (!project || page === null) return
    let alive = true
    window.api.getGuides(page).then((g) => alive && setGuides(g))
    return () => {
      alive = false
    }
  }, [project?.root, page])

  const saveGuides = (g: Guides) => {
    setGuides(g)
    if (page !== null) window.api.setGuides(page, g)
  }

  // ---------- layout ----------

  // Saved positions win; the rest flow left to right after the right-most saved frame.
  const layout = useMemo<Placed[]>(() => {
    let x = 0
    for (const a of artboards) {
      const p = positions[a.file]
      if (p) x = Math.max(x, p.x + a.width + GAP)
    }
    return artboards.map((a) => {
      const p = positions[a.file]
      let placed: Placed
      if (p) placed = { ...a, left: p.x, top: p.y }
      else {
        placed = { ...a, left: x, top: 0 }
        x += a.width + GAP
      }
      return drag?.files.includes(a.file) ? { ...placed, left: placed.left + drag.dx, top: placed.top + drag.dy } : placed
    })
  }, [artboards, positions, drag])

  const byFile = useMemo(() => new Map(layout.map((a) => [a.file, a])), [layout])

  // Each frame learns whether it is on screen and how large it shows, so its shader fills can
  // pause out of sight and render at the size they are seen (see runtime/shaders.ts). While the
  // canvas moves (zoom, pan, fit, a frame being dragged) the shaders hold still: a zoom gesture
  // stays smooth, and the frames get their final view once it has stopped for a moment.
  const moved = useRef(false)
  useEffect(() => {
    if (!viewport.width) return
    const margin = 200
    for (const a of layout) {
      const x = view.x + a.left * view.zoom
      const y = view.y + a.top * view.zoom
      const visible = x + a.width * view.zoom > -margin && y + a.height * view.zoom > -margin && x < viewport.width + margin && y < viewport.height + margin
      setFrameView(a.file, visible, view.zoom)
    }
    if (!moved.current) {
      moved.current = true // the first layout is not a move
      return
    }
    setFramesMoving(true)
    const t = window.setTimeout(() => setFramesMoving(false), MOVE_SETTLE_MS)
    return () => clearTimeout(t)
  }, [view, layout, viewport])
  useEffect(() => () => setFramesMoving(false), [])

  // ---------- comment pins + prototype links (measured inside the frames) ----------

  const commentMode = tool === 'comment'
  const { comments, onCommentsRefound, showLinks } = props
  const pinRaw = useRef<Record<string, PinResult>>({})
  const commentsRef = useRef(comments)
  commentsRef.current = comments
  const refoundRef = useRef(onCommentsRefound)
  refoundRef.current = onCommentsRefound
  const measurePins = useCallback(async (files: string[]) => {
    const patches: { id: string; patch: Partial<Comment> }[] = []
    await Promise.all(
      files.map(async (file) => {
        const items = commentsRef.current.filter((c) => c.file === file)
        if (!items.length) return
        const res = await framePins(file, items.map((c) => ({ id: c.id, selector: c.selector, path: c.path, snippet: c.snippet })))
        for (const r of res ?? []) {
          pinRaw.current[r.id] = r
          const c = items.find((x) => x.id === r.id)
          if (c && r.found && r.selector && (r.selector !== c.selector || (r.path && r.path !== c.path))) {
            patches.push({ id: c.id, patch: { selector: r.selector, path: r.path, snippet: r.snippet } })
          }
        }
      })
    )
    if (patches.length) refoundRef.current(patches)
    setPins({}) // recompute from pinRaw below
  }, [])
  const commentKey = comments.map((c) => `${c.id}:${c.file}:${c.selector}:${c.fx}:${c.fy}`).join('|')
  useEffect(() => {
    if (!commentMode && !props.activeComment) return
    measurePins(artboards.map((a) => a.file))
    return onFrameReady((file) => commentsRef.current.some((c) => c.file === file) && measurePins([file]))
  }, [commentMode, props.activeComment, artboards, commentKey, measurePins])

  const pinWorld = useMemo(() => {
    const out: Record<string, { x: number; y: number; lost: boolean }> = {}
    for (const c of comments) {
      const a = byFile.get(c.file)
      if (!a) continue
      const r = pinRaw.current[c.id]
      const rect = r?.rect ?? { x: 0, y: 0, width: a.width, height: a.height }
      out[c.id] = { x: a.left + rect.x + c.fx * rect.width, y: a.top + rect.y + c.fy * rect.height, lost: !!c.selector && (!r || !r.found) }
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comments, byFile, pins])

  useEffect(() => {
    if (!showLinks) return setLinks({})
    let alive = true
    // A frame that's reloading doesn't answer (null after a timeout); its "ready" asks again.
    // Only the newest answer per frame counts, so a late timeout can't wipe a fresh list.
    const seq: Record<string, number> = {}
    const load = (file: string) => {
      const n = (seq[file] = (seq[file] ?? 0) + 1)
      frameLinks(file).then((l) => alive && l && seq[file] === n && setLinks((m) => ({ ...m, [file]: l })))
    }
    for (const a of artboards) load(a.file)
    const off = onFrameReady(load)
    return () => {
      alive = false
      off()
    }
  }, [showLinks, artboards])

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
    if (!Number.isFinite(zoom)) return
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

  const toggleRulers = useCallback(() => {
    setShowRulers((v) => {
      localStorage.setItem('rulers', v ? '0' : '1')
      return !v
    })
  }, [])
  const toggleGrids = useCallback(() => {
    setShowGrids((v) => {
      localStorage.setItem('layoutGrids', v ? '0' : '1')
      return !v
    })
  }, [])

  // App menu: View → Rulers, Layout Grids and zoom (see App's runMenu).
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string>).detail
      if (id === 'rulers') toggleRulers()
      else if (id === 'grids') toggleGrids()
      else if (id === 'zoomIn') zoomAt(1.25, undefined, undefined, true)
      else if (id === 'zoomOut') zoomAt(0.8, undefined, undefined, true)
      else if (id === 'zoomFit') fit()
      else if (id === 'zoom100') zoomAt(1 / viewRef.current.zoom, undefined, undefined, true)
    }
    window.addEventListener('shifty:canvas-command', on)
    return () => window.removeEventListener('shifty:canvas-command', on)
  }, [toggleRulers, toggleGrids, zoomAt, fit])
  useEffect(() => window.api.menuState({ rulers: showRulers, grids: showGrids }), [showRulers, showGrids])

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
      !!(t as HTMLElement | null)?.closest?.('.sidebar, input, textarea, select, [contenteditable="true"]')
    const onDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') setAltHeld(true)
      if (typing(e.target) || !project || document.querySelector('.context-menu')) return
      if (e.code === 'Space') {
        e.preventDefault()
        setSpaceHeld(true)
        return
      }
      // ⇧R rulers; ⌃G (macOS) / Ctrl+Shift+4 layout grids, as in Figma.
      if (e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && e.code === 'KeyR') {
        e.preventDefault()
        return toggleRulers()
      }
      const gridKey = window.api.platform === 'darwin' ? e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyG' : e.ctrlKey && e.shiftKey && e.code === 'Digit4'
      if (gridKey) {
        e.preventDefault()
        return toggleGrids()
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
      if (e.key === 'Alt') setAltHeld(false)
    }
    const onBlur = () => setAltHeld(false)
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [fit, zoomAt, project, toggleRulers, toggleGrids])

  // ---------- coordinates ----------

  const toWorld = (clientX: number, clientY: number) => {
    const r = ref.current!.getBoundingClientRect()
    const v = viewRef.current
    return { x: (clientX - r.left - v.x) / v.zoom, y: (clientY - r.top - v.y) / v.zoom }
  }

  // Prototype connector (#24): drag from the handle beside the selected layer onto a frame.
  const [linkDrag, setLinkDrag] = useState<{ x: number; y: number; target: string | null } | null>(null)
  const startLinkDrag = (e: React.PointerEvent) => {
    e.stopPropagation()
    e.preventDefault()
    const from = selection?.file
    const at = (ev: PointerEvent) => {
      const p = toWorld(ev.clientX, ev.clientY)
      const t = layout.find((a) => a.file !== from && !a.file.startsWith('components/') && p.x >= a.left && p.x <= a.left + a.width && p.y >= a.top && p.y <= a.top + a.height)
      return { ...p, target: t?.file ?? null }
    }
    const done = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('keydown', onKey, true)
      setLinkDrag(null)
    }
    const onMove = (ev: PointerEvent) => setLinkDrag(at(ev))
    const onUp = (ev: PointerEvent) => {
      const t = at(ev).target
      done()
      if (t) props.onLinkTo(t)
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.stopPropagation()
      done()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('keydown', onKey, true)
    setLinkDrag(at(e.nativeEvent))
  }

  /** Artboard under a screen point, with artboard-local coordinates. */
  const pick = (clientX: number, clientY: number) => {
    if (!ref.current) return null
    const { x: wx, y: wy } = toWorld(clientX, clientY)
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

  /** Extra snap lines inside a frame: its layout-grid columns/rows and the ruler guides. */
  const frameLines = (a: Placed) => {
    const x: number[] = []
    const y: number[] = []
    if (showGrids && a.grid) {
      const g = gridLines(a.grid, a.width, a.height)
      for (const [s, e] of g.columns) x.push(s, e)
      for (const [s, e] of g.rows) y.push(s, e)
    }
    if (showRulers) {
      x.push(...guides.x.map((gx) => gx - a.left))
      y.push(...guides.y.map((gy) => gy - a.top))
    }
    return { x, y }
  }
  const toWorldLines = (lines: GuideLine[], a: { left: number; top: number }) =>
    lines.map((l) => (l.axis === 'x' ? { ...l, pos: l.pos + a.left, from: l.from + a.top, to: l.to + a.top } : { ...l, pos: l.pos + a.top, from: l.from + a.left, to: l.to + a.left }))

  const panMode = tool === 'hand' || spaceHeld
  const selectedFrames = selections.filter((s) => !s.node).map((s) => s.file)
  const selectedNodes = selections.filter((s) => s.node)

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('.canvas-controls, .canvas-empty')) return
    const handle = (e.target as HTMLElement).closest<HTMLElement>('.handle')?.dataset.handle as Handle | undefined
    if (handle && selBox && e.button === 0) {
      e.stopPropagation()
      e.currentTarget.setPointerCapture(e.pointerId)
      resizing.current = { handle, px: e.clientX, py: e.clientY, w: selBox.width, h: selBox.height }
      snapTargets.current = null
      const sn = selection?.node
      if (sn && selection) {
        const parent = parentSelector(sn.selector) ?? 'body'
        childLayout(selection.file, parent).then((l) => {
          if (!resizing.current) return
          const others = (l?.items ?? []).filter((it) => it.selector !== sn.selector).map((it) => it.rect)
          snapTargets.current = sn.parentRect ? [...others, sn.parentRect] : others
        })
      }
      return
    }
    if (e.button !== 0 && e.button !== 1) return
    e.currentTarget.setPointerCapture(e.pointerId)
    ref.current?.focus()
    const pan = panMode || e.button === 1
    if (pan) stopAnim()
    // Read the label now: after pointer capture, pointerup targets the canvas itself.
    const label = (e.target as HTMLElement).closest<HTMLElement>('.artboard-label')?.dataset.file
    const hit = !pan && tool === 'move' ? pick(e.clientX, e.clientY) : null
    const w = toWorld(e.clientX, e.clientY)
    // A frame can be dragged by its label, or from inside once the frame itself is selected.
    // Dragging a selected frame moves every selected frame.
    const frameFile = label ?? (hit && selectedFrames.includes(hit.a.file) ? hit.a.file : undefined)
    const dragFiles = frameFile ? (selectedFrames.includes(frameFile) && !e.shiftKey ? selectedFrames : [frameFile]) : []
    const frames = dragFiles.flatMap((f) => {
      const a = byFile.get(f)
      return a ? [{ file: a.file, left: a.left, top: a.top, width: a.width, height: a.height }] : []
    })
    // Pressing inside a selected (unlocked) layer arms a move/reorder drag of the whole selection.
    const inSel =
      !pan && tool === 'move' && !e.shiftKey && hit &&
      selectedNodes.some((s) => {
        const r = s.node!.rect
        return s.file === hit.a.file && !s.node!.locked && hit.x >= r.x && hit.x <= r.x + r.width && hit.y >= r.y && hit.y <= r.y + r.height
      })
    const nodes = inSel
      ? selectedNodes
          .filter((s) => !s.node!.locked)
          .map((s) => {
            const n = s.node!
            return {
              file: s.file,
              selector: n.selector,
              tag: n.tag,
              parent: parentSelector(n.selector) ?? 'body',
              absolute: n.absolute,
              left: n.rect.x - (n.parentRect?.x ?? 0),
              top: n.rect.y - (n.parentRect?.y ?? 0),
              rect: n.rect
            }
          })
      : undefined
    // Otherwise a drag selects with a box: inside the frame under the pointer, or on the empty canvas.
    const marqueeArm = !pan && tool === 'move' && !label && !frames.length && !nodes ? { file: hit?.a.file, wx: w.x, wy: w.y } : undefined
    layoutRef.current = null
    snapTargets.current = null
    if (nodes?.length) {
      const primary = selection?.node && nodes.find((n) => n.selector === selection.node!.selector && n.file === selection.file)
      const first = primary ?? nodes[0]
      const sib = nodes.filter((n) => n.file === first.file).map((n) => n.selector)
      childLayout(first.file, first.parent).then((l) => {
        if (pointer.current?.nodes) snapTargets.current = [...(l?.items ?? []).filter((it) => !sib.includes(it.selector)).map((it) => it.rect)]
      })
    }
    pointer.current = {
      px: e.clientX,
      py: e.clientY,
      x: view.x,
      y: view.y,
      pan,
      shift: e.shiftKey,
      label,
      frames: frames.length ? frames : undefined,
      nodes: nodes?.length ? nodes : undefined,
      marquee: marqueeArm
    }
    if (pan) setPanning(true)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.altKey !== altHeld) setAltHeld(e.altKey)
    const z = viewRef.current.zoom
    const rz = resizing.current
    if (rz && selection) {
      const dx = (e.clientX - rz.px) / z
      const dy = (e.clientY - rz.py) / z
      let w = rz.w + (rz.handle.includes('e') ? dx : -dx)
      let h = rz.h + (rz.handle.includes('s') ? dy : -dy)
      const a = byFile.get(selection.file)
      if (!a) return
      // Snap the right / bottom edges (the ones that move) to nearby edges.
      if (selection.node) {
        const r = selection.node.rect
        const s = snapBox({ ...r, width: w, height: h }, snapTargets.current ?? [], SNAP_PX / z, frameLines(a), { x: [2], y: [2] })
        w += s.dx
        h += s.dy
        setSnapLines(toWorldLines(s.lines, a))
        onResizeNode(w, h)
      } else {
        const others = layout.filter((o) => o.file !== a.file).map((o) => ({ x: o.left, y: o.top, width: o.width, height: o.height }))
        const s = snapBox({ x: a.left, y: a.top, width: w, height: h }, others, SNAP_PX / z, showRulers ? guides : {}, { x: [2], y: [2] })
        w += s.dx
        h += s.dy
        setSnapLines(s.lines)
        onResizeFrame(selection.file, w, h)
      }
      return
    }
    const p = pointer.current
    if (p?.pan) {
      setView((v) => ({ ...v, x: p.x + e.clientX - p.px, y: p.y + e.clientY - p.py }))
      return
    }
    const moved = !!p && Math.hypot(e.clientX - p.px, e.clientY - p.py) > CLICK_SLOP
    if (p?.nodes && (nodeDragging || moved)) {
      const nodes = p.nodes
      if (!nodeDragging) {
        setNodeDragging(true)
        onHover(null)
      }
      const first = nodes[0]
      const a = byFile.get(first.file)
      if (nodes.every((n) => n.absolute)) {
        // Move the group's bounding box, snapping it to sibling layers, the parent, grid and guides.
        let dx = (e.clientX - p.px) / z
        let dy = (e.clientY - p.py) / z
        if (a && !e.metaKey) {
          const own = nodes.filter((n) => n.file === first.file)
          const box = union(own.map((n) => n.rect))
          const sel = selection?.node
          const targets = [...(snapTargets.current ?? []), ...(sel?.parentRect && own.length === 1 ? [sel.parentRect] : [])]
          const s = snapBox({ ...box, x: box.x + dx, y: box.y + dy }, targets, SNAP_PX / z, frameLines(a))
          dx += s.dx
          dy += s.dy
          setSnapLines(toWorldLines(s.lines, a))
        } else setSnapLines([])
        onMoveAbsolute(nodes.map((n) => ({ file: n.file, selector: n.selector, left: Math.round(n.left + dx), top: Math.round(n.top + dy) })))
        return
      }
      // Flow layers: reorder (one layer, or siblings of one parent as a block).
      const block = nodes.every((n) => !n.absolute && n.file === first.file && n.parent === first.parent)
      if (!block) return
      if (!layoutRef.current) {
        layoutRef.current = { layout: null, index: -1 }
        childLayout(first.file, first.parent).then((l) => layoutRef.current && (layoutRef.current.layout = l))
      }
      const lr = layoutRef.current
      const hit = pick(e.clientX, e.clientY)
      if (!lr.layout || !hit || !a || hit.a.file !== first.file) return setDropLine(null)
      const skip = new Set(nodes.map((n) => n.selector))
      const others = lr.layout.items.filter((it) => !skip.has(it.selector))
      const index = indexFromPoint({ ...lr.layout, items: others }, hit.x, hit.y)
      lr.index = index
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
    if (p?.frames && (drag || moved)) {
      onHover(null)
      let dx = Math.round((e.clientX - p.px) / z)
      let dy = Math.round((e.clientY - p.py) / z)
      const files = p.frames.map((f) => f.file)
      if (!e.metaKey) {
        const box = union(p.frames.map((f) => ({ x: f.left, y: f.top, width: f.width, height: f.height })))
        const others = layout.filter((o) => !files.includes(o.file)).map((o) => ({ x: o.left, y: o.top, width: o.width, height: o.height }))
        const s = snapBox({ ...box, x: box.x + dx, y: box.y + dy }, others, SNAP_PX / z, showRulers ? guides : {})
        dx += Math.round(s.dx)
        dy += Math.round(s.dy)
        setSnapLines(s.lines)
      }
      setDrag({ files, dx, dy })
      return
    }
    if (p?.marquee && (marquee || moved)) {
      onHover(null)
      const w = toWorld(e.clientX, e.clientY)
      let r = rectOf(p.marquee.wx, p.marquee.wy, w.x, w.y)
      const a = p.marquee.file ? byFile.get(p.marquee.file) : undefined
      if (a) {
        // Inside a frame the box stays within it.
        const x1 = clamp(r.x, a.left, a.left + a.width)
        const y1 = clamp(r.y, a.top, a.top + a.height)
        r = rectOf(x1, y1, clamp(r.x + r.width, a.left, a.left + a.width), clamp(r.y + r.height, a.top, a.top + a.height))
      }
      setMarquee(r)
      return
    }
    if (p || panMode || (tool !== 'move' && tool !== 'comment')) return
    const id = ++hoverReq.current
    resolveAt(e.clientX, e.clientY).then((sel) => {
      if (id === hoverReq.current) onHover(sel)
    })
  }

  const onPointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    setSnapLines([])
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
      const nodes = p?.nodes
      if (nodes && !nodes[0].absolute && lr?.layout && lr.index >= 0) {
        onReorder(nodes[0].file, nodes.map((n) => ({ selector: n.selector, tag: n.tag })), nodes[0].parent, lr.index, lr.layout.items.length)
      }
      return
    }
    if (drag) {
      // Freeze every frame on the page where it is now, so dragging one never shifts others.
      const all = Object.fromEntries(layout.map((a) => [a.file, { x: a.left, y: a.top }]))
      setDrag(null)
      onMoveFrames(all)
      const moved = drag.files.filter((f) => !selectedFrames.includes(f))
      if (moved.length === 1) {
        const a = byFile.get(moved[0])
        if (a) onSelect({ file: a.file, artboard: a.name, node: null })
      }
      return
    }
    if (marquee) {
      const box = marquee
      setMarquee(null)
      const file = p?.marquee?.file
      const a = file ? byFile.get(file) : undefined
      if (a) {
        const nodes = await marqueeNodes(a.file, { x: box.x - a.left, y: box.y - a.top, width: box.width, height: box.height })
        onSelectMany((nodes ?? []).map((node) => ({ file: a.file, artboard: a.name, node })), !!p?.shift)
      } else {
        const hits = layout.filter((f) => intersects(box, { x: f.left, y: f.top, width: f.width, height: f.height }))
        onSelectMany(hits.map((f) => ({ file: f.file, artboard: f.name, node: null })), !!p?.shift)
      }
      return
    }
    if (!p || p.pan) return
    if (Math.hypot(e.clientX - p.px, e.clientY - p.py) > CLICK_SLOP) return
    if (tool === 'frame') return onCreateFrame()
    if (tool === 'comment') {
      const hit = pick(e.clientX, e.clientY)
      if (!hit) return props.onOpenComment(null)
      const node = await hitTest(hit.a.file, hit.x, hit.y)
      const r = node?.rect ?? { x: 0, y: 0, width: hit.a.width, height: hit.a.height }
      const fx = r.width ? clamp((hit.x - r.x) / r.width, 0, 1) : 0
      const fy = r.height ? clamp((hit.y - r.y) / r.height, 0, 1) : 0
      const w = toWorld(e.clientX, e.clientY)
      return props.onCommentAt({ file: hit.a.file, artboard: hit.a.name, node, fx, fy, wx: w.x, wy: w.y })
    }
    if (tool === 'rect' || tool === 'text') {
      const hit = pick(e.clientX, e.clientY)
      if (!hit) return
      return onPlace(tool, hit.a.file, await hitTest(hit.a.file, hit.x, hit.y), hit.x, hit.y)
    }
    if (tool !== 'move') return
    const a = p.label ? byFile.get(p.label) : undefined
    const target = a ? { file: a.file, artboard: a.name, node: null } : await resolveAt(e.clientX, e.clientY)
    if (p.shift) {
      if (target) onToggleSelect(target)
      return
    }
    onSelect(target)
  }

  const onPointerLeave = () => {
    if (!pointer.current) {
      hoverReq.current++
      onHover(null)
    }
  }

  // ---------- ruler guides ----------

  const startGuide = (e: React.PointerEvent, axis: 'x' | 'y', index: number | null) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    const r = ref.current!.getBoundingClientRect()
    setGuideDrag({ axis, index, screen: axis === 'x' ? e.clientX - r.left : e.clientY - r.top })
  }
  // While a guide is dragged, follow the pointer anywhere in the window; release places it
  // (or deletes it when dropped back on the ruler).
  const guidesRef = useRef(guides)
  guidesRef.current = guides
  const saveRef = useRef(saveGuides)
  saveRef.current = saveGuides
  const dragAxis = guideDrag?.axis
  const dragIndex = guideDrag?.index
  useEffect(() => {
    if (!dragAxis) return
    const at = (e: PointerEvent) => {
      const r = ref.current!.getBoundingClientRect()
      return dragAxis === 'x' ? e.clientX - r.left : e.clientY - r.top
    }
    const onMove = (e: PointerEvent) => setGuideDrag((g) => (g ? { ...g, screen: at(e) } : g))
    const onUp = (e: PointerEvent) => {
      const screen = at(e)
      setGuideDrag(null)
      const v = viewRef.current
      const g = guidesRef.current
      const list = [...g[dragAxis]]
      if (dragIndex !== null && dragIndex !== undefined) list.splice(dragIndex, 1)
      if (screen > RULER) list.push(Math.round((screen - (dragAxis === 'x' ? v.x : v.y)) / v.zoom))
      saveRef.current({ ...g, [dragAxis]: list })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [dragAxis, dragIndex])

  // ---------- overlays ----------

  const box = (sel: Selection | null): Rect | null => {
    const a = sel ? byFile.get(sel.file) : undefined
    if (!a || !sel) return null
    if (!sel.node) return { x: a.left, y: a.top, width: a.width, height: a.height }
    const r = sel.node.rect
    return { x: a.left + r.x, y: a.top + r.y, width: r.width, height: r.height }
  }

  const multi = selections.length > 1
  const selBox = multi ? null : box(selection)
  const allBoxes = selections.map(box).filter((b): b is Rect => !!b)
  const groupBox = multi && allBoxes.length ? union(allBoxes) : null
  const locked = !!selection?.node?.locked
  const parentBox =
    !multi && selection?.node?.parentRect && byFile.get(selection.file)
      ? box({ ...selection, node: { ...selection.node, rect: selection.node.parentRect } })
      : null
  const hoverBox = selections.some((s) => same(s, hover)) ? null : box(hover)
  /** The hovered layer is a link hotspot (the arrows draw its hover state). */
  const onHotspot = (b: Rect) => {
    const a = hover ? byFile.get(hover.file) : undefined
    return !!a && (links[hover!.file] ?? []).some((l) => sameRect({ x: a.left + l.rect.x, y: a.top + l.rect.y, width: l.rect.width, height: l.rect.height }, b))
  }
  const z = view.zoom

  // ⌥ (Alt): distances from the selection to the hovered layer (or to its parent when hovering itself).
  let measures: Measure[] = []
  if (altHeld && selection && !multi && !nodeDragging && !drag) {
    const a = box(selection)
    const b = hover && hover.file === selection.file ? (same(hover, selection) ? parentBox : box(hover)) : null
    if (a && b) measures = measure(a, b)
  }

  const lines = snapLines

  /**
   * Where the Ask pill goes (canvas coordinates, right edge anchored): above the selection's
   * top-right corner, or below it when that would cover the frame's title.
   */
  /** The Ask pill (kept inside the canvas), the selection's area on screen and what to call it. */
  const askPlacement = (b: Rect, file: string) => {
    const left = view.x + b.x * z
    const right = view.x + (b.x + b.width) * z
    const top = view.y + b.y * z
    const bottom = view.y + (b.y + b.height) * z
    const W = 92 // pill width
    const host = ref.current?.getBoundingClientRect()
    const hostW = host?.width ?? 2000
    const hostH = host?.height ?? 2000
    const clampX = (v: number) => Math.min(Math.max(8, v), Math.max(8, hostW - W - 8))
    let pill = { x: clampX(Math.max(left, right - W)), y: top - 36 }
    const label = ref.current?.querySelector<HTMLElement>(`.artboard-label[data-file="${CSS.escape(file)}"]`)?.getBoundingClientRect()
    if (host && label) {
      const l = { x1: label.left - host.left - 4, y1: label.top - host.top - 4, x2: label.right - host.left + 4, y2: label.bottom - host.top + 4 }
      const hits = pill.x < l.x2 && pill.x + W > l.x1 && pill.y < l.y2 && pill.y + 28 > l.y1
      if (hits || pill.y < 8) pill = { x: pill.x, y: bottom + 8 }
    }
    pill.y = Math.min(Math.max(8, pill.y), hostH - 36)
    // Visible part of the selection, in window coordinates (for the picture in the modal).
    const x1 = Math.max(0, left), y1 = Math.max(0, top), x2 = Math.min(hostW, right), y2 = Math.min(hostH, bottom)
    const area = { x: (host?.left ?? 0) + x1, y: (host?.top ?? 0) + y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) }
    const ab = artboards.find((a) => a.file === file)
    const frame = ab?.name ?? file
    const name = selections.length > 1 ? `${selections.length} layers` : (selection?.node?.name ?? frame)
    // Crisp preview: the frame itself, cropped to the selection (layers in one frame).
    const same = selections.every((s) => s.file === file)
    const rects = selections.map((s) => s.node?.rect ?? (ab ? { x: 0, y: 0, width: ab.width, height: ab.height } : null))
    const preview =
      ab && same && rects.every(Boolean)
        ? { src: `canvas://project/${ab.file}?v=${encodeURIComponent(ab.version)}&still=1`, frameWidth: ab.width, frameHeight: ab.height, rect: union(rects as Rect[]) }
        : null
    return { ...pill, area, preview, label: `${name} · ${frame}` }
  }

  const cursor = panning || drag ? 'grabbing' : nodeDragging ? 'move' : panMode ? 'grab' : tool === 'frame' || tool === 'rect' ? 'crosshair' : tool === 'text' ? 'text' : tool === 'comment' ? 'copy' : 'default'
  const gridTip = `Layout grids (${window.api.platform === 'darwin' ? '⌃G' : 'Ctrl+Shift+4'})`
  const askBox = selBox ?? groupBox
  const askFile = selection?.file

  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={`canvas${showRulers ? ' with-rulers' : ''}${narrow ? ' narrow' : ''}`}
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
        if (!e.dataTransfer.types.includes('Files') && !e.dataTransfer.types.includes(ICON_DRAG) && !e.dataTransfer.types.includes(COMPONENT_DRAG)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={async (e) => {
        const comp = e.dataTransfer.getData(COMPONENT_DRAG)
        if (comp) {
          e.preventDefault()
          const hit = pick(e.clientX, e.clientY)
          if (hit) props.onDropComponent(comp, hit.a.file, await hitTest(hit.a.file, hit.x, hit.y), hit.x, hit.y)
          return
        }
        const html = e.dataTransfer.getData(ICON_DRAG)
        if (html) {
          e.preventDefault()
          const hit = pick(e.clientX, e.clientY)
          if (hit) props.onDropHtml(html, hit.a.file, await hitTest(hit.a.file, hit.x, hit.y), hit.x, hit.y)
          return
        }
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        const paths = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean)
        const hit = pick(e.clientX, e.clientY)
        if (!hit || !paths.length) return
        onDropFiles(paths, hit.a.file, await hitTest(hit.a.file, hit.x, hit.y), hit.x, hit.y)
      }}
      onDoubleClick={(e) => {
        if (tool === 'move' && !multi && selection?.node && !locked && !(e.target as HTMLElement).closest('.handle, .ruler, .guide')) onEditText()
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
              className={`artboard-label${selections.some((s) => s.file === a.file) ? ' active' : ''}${a.file.startsWith('components/') ? ' component' : ''}`}
              data-file={a.file}
              // Never wider than the frame on screen (no overlap when zoomed out); hidden when tiny.
              style={{ transform: `scale(${1 / z})`, maxWidth: a.width * z, display: a.width * z < 24 ? 'none' : undefined }}
              title={a.name}
            >
              {a.file.startsWith('components/') && <Icon name="component" size={11} />}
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
            {showGrids && a.grid && <LayoutGridOverlay a={a} />}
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

        {hoverBox && !(showLinks && onHotspot(hoverBox)) && <div className="overlay hover" style={{ ...pos(hoverBox), borderWidth: 1.5 / z }} />}
        {dropLine && (
          <div
            className="drop-line"
            style={{ left: dropLine.x, top: dropLine.y, width: dropLine.w || 2 / z, height: dropLine.h || 2 / z }}
          />
        )}
        {parentBox && !editingText && (
          <div className="overlay parent" style={{ ...pos(parentBox), borderWidth: 1 / z }} />
        )}
        {multi && !editingText &&
          allBoxes.map((b, i) => <div key={i} className="overlay selected member" style={{ ...pos(b), borderWidth: 1 / z }} />)}
        {groupBox && !editingText && (
          <div className="overlay selected group" style={{ ...pos(groupBox), borderWidth: 1.5 / z }}>
            <div className="size-badge" style={{ transform: `translateX(-50%) scale(${1 / z})` }}>
              {round(groupBox.width)} × {round(groupBox.height)}
            </div>
          </div>
        )}
        {selBox && !editingText && (
          <div className={`overlay selected${locked ? ' locked' : ''}`} style={{ ...pos(selBox), borderWidth: 1.5 / z }}>
            {!locked &&
              HANDLES.map((h) => (
                <div
                  key={h}
                  className={`handle ${h}`}
                  data-handle={h}
                  style={{ width: 8 / z, height: 8 / z, borderWidth: 1.5 / z }}
                />
              ))}
            <div className="size-badge" style={{ transform: `translateX(-50%) scale(${1 / z})` }}>
              {locked && <Icon name="lock" size={10} strokeWidth={2} />}
              {sizeLabel(selBox.width, selection?.node?.sizing.width)} ×{' '}
              {sizeLabel(selBox.height, selection?.node?.sizing.height)}
            </div>
          </div>
        )}
        {lines.map((l, i) => (
          <div
            key={`s${i}`}
            className="snap-line"
            style={
              l.axis === 'x'
                ? { left: l.pos - 0.5 / z, top: l.from, width: 1 / z, height: l.to - l.from }
                : { left: l.from, top: l.pos - 0.5 / z, width: l.to - l.from, height: 1 / z }
            }
          />
        ))}
        {measures.map((m, i) => (
          <div key={`m${i}`}>
            <div
              className="measure-line"
              style={
                m.x1 === m.x2
                  ? { left: m.x1 - 0.5 / z, top: m.y1, width: 1 / z, height: m.y2 - m.y1 }
                  : { left: m.x1, top: m.y1 - 0.5 / z, width: m.x2 - m.x1, height: 1 / z }
              }
            />
            <div className="measure-label" style={{ left: (m.x1 + m.x2) / 2, top: (m.y1 + m.y2) / 2, transform: `translate(-50%, -50%) scale(${1 / z})` }}>
              {round(m.label)}
            </div>
          </div>
        ))}
        {marquee && <div className="marquee" style={{ ...pos(marquee), borderWidth: 1 / z }} />}
        {showLinks && (
          <LinkArrows
            // With a frame or layer selected, only that frame's links (all of them get noisy).
            links={selections.length ? Object.fromEntries(Object.entries(links).filter(([f]) => selections.some((x) => x.file === f))) : links}
            byFile={byFile}
            zoom={z}
            hover={hoverBox}
          />
        )}
        {showLinks && selBox && selection?.node && !locked && !editingText && !multi && !selection.file.startsWith('components/') && (() => {
          const hx = selBox.x + selBox.width + 16 / z
          const hy = selBox.y + selBox.height / 2
          const t = linkDrag?.target ? byFile.get(linkDrag.target) : undefined
          return (
            <>
              {t && <div className="link-target" style={{ ...pos({ x: t.left, y: t.top, width: t.width, height: t.height }), borderWidth: 2 / z }} />}
              {linkDrag && (
                <svg className="link-arrows" style={{ overflow: 'visible', position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
                  <path d={`M ${hx} ${hy} L ${linkDrag.x} ${linkDrag.y}`} stroke="#0d99ff" strokeWidth={2 / z} strokeDasharray={`${6 / z} ${4 / z}`} fill="none" />
                  <circle cx={linkDrag.x} cy={linkDrag.y} r={4 / z} fill="#0d99ff" />
                </svg>
              )}
              <div
                className="link-handle"
                title="Drag onto a frame to link this layer"
                style={{ left: hx, top: hy, width: 14 / z, height: 14 / z, borderWidth: 2 / z }}
                onPointerDown={startLinkDrag}
              />
            </>
          )
        })()}
        {(commentMode || props.activeComment) &&
          comments
            .filter((c) => (props.showResolved || !c.resolved || c.id === props.activeComment) && pinWorld[c.id])
            .filter((c) => commentMode || c.id === props.activeComment)
            .map((c) => (
              <CommentPin
                key={c.id}
                n={props.commentNumbers.get(c.id) ?? 0}
                x={pinWorld[c.id].x}
                y={pinWorld[c.id].y}
                zoom={z}
                active={c.id === props.activeComment}
                resolved={c.resolved}
                lost={pinWorld[c.id].lost}
                onOpen={() => props.onOpenComment(c.id === props.activeComment ? null : c.id)}
              />
            ))}
      </div>
      {props.renderOverlay?.({ toScreen: (wx, wy) => ({ x: view.x + wx * z, y: view.y + wy * z }), pins: pinWorld })}

      {showRulers && (
        <>
          {guides.x.map((g, i) =>
            guideDrag?.axis === 'x' && guideDrag.index === i ? null : (
              <div
                key={`gx${i}`}
                className="guide x"
                style={{ left: view.x + g * z }}
                onPointerDown={(e) => startGuide(e, 'x', i)}
              />
            )
          )}
          {guides.y.map((g, i) =>
            guideDrag?.axis === 'y' && guideDrag.index === i ? null : (
              <div
                key={`gy${i}`}
                className="guide y"
                style={{ top: view.y + g * z }}
                onPointerDown={(e) => startGuide(e, 'y', i)}
              />
            )
          )}
          {guideDrag && (
            <div className={`guide ${guideDrag.axis} dragging`} style={guideDrag.axis === 'x' ? { left: guideDrag.screen } : { top: guideDrag.screen }}>
              <span className="guide-label">
                {Math.round((guideDrag.screen - (guideDrag.axis === 'x' ? view.x : view.y)) / z)}
              </span>
            </div>
          )}
          <Ruler
            axis="x"
            view={view}
            highlight={selection ? (groupBox ?? box(selection)) : null}
            onPointerDown={(e) => startGuide(e, 'y', null)}
          />
          <Ruler
            axis="y"
            view={view}
            highlight={selection ? (groupBox ?? box(selection)) : null}
            onPointerDown={(e) => startGuide(e, 'x', null)}
          />
          <div className="ruler-corner" />
        </>
      )}

      {askBox && askFile && selection && tool === 'move' && !editingText && !nodeDragging && !panning && !marquee && (
        <AskBar {...askPlacement(askBox, askFile)} agentName={agentName} onAsk={onAsk} />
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
        <div className="canvas-controls view">
          <button className="btn icon" onClick={props.onPresent} title="Present (⌥⌘↵)">
            <Icon name="play" size={14} />
          </button>
          <button className={`btn icon${showLinks ? ' on' : ''}`} onClick={props.onToggleLinks} title="Prototype links (⇧P)" aria-pressed={showLinks}>
            <Icon name="prototype" size={14} />
          </button>
          <button className={`btn icon${props.historyOpen ? ' on' : ''}`} onClick={props.onToggleHistory} title="Version history" aria-pressed={props.historyOpen}>
            <Icon name="history" size={14} />
          </button>
          <span className="controls-sep" />
          <button className={`btn icon${showRulers ? ' on' : ''}`} onClick={toggleRulers} title="Rulers and guides (⇧R)" aria-pressed={showRulers}>
            <Icon name="ruler" size={14} />
          </button>
          <button
            className={`btn icon${showGrids ? ' on' : ''}`}
            onClick={toggleGrids}
            title={gridTip}
            aria-pressed={showGrids}
          >
            <Icon name="layoutGrid" size={14} />
          </button>
        </div>
      )}
      {!!artboards.length && (
        <div className="canvas-controls">
          <button className="btn icon" onClick={props.onUndo} disabled={!props.history.undo} title={`Undo (${window.api.platform === 'darwin' ? '⌘Z' : 'Ctrl+Z'})`}>
            <Icon name="undo" size={14} />
          </button>
          <button className="btn icon" onClick={props.onRedo} disabled={!props.history.redo} title={`Redo (${window.api.platform === 'darwin' ? '⇧⌘Z' : 'Ctrl+Shift+Z'})`}>
            <Icon name="redo" size={14} />
          </button>
          <span className="controls-sep" />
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

/** Columns / rows of a frame's layout grid, drawn over the frame (never clickable). */
function LayoutGridOverlay({ a }: { a: Placed }) {
  const g = gridLines(a.grid!, a.width, a.height)
  return (
    <div className="layout-grid">
      {g.columns.map(([s, e], i) => (
        <div key={`c${i}`} className="grid-col" style={{ left: s, width: e - s }} />
      ))}
      {g.rows.map(([s, e], i) => (
        <div key={`r${i}`} className="grid-row" style={{ top: s, height: e - s }} />
      ))}
    </div>
  )
}

/** Top (x) or left (y) ruler in world units; pressing on it pulls out a guide. */
function Ruler({
  axis,
  view,
  highlight,
  ...handlers
}: {
  axis: 'x' | 'y'
  view: View
  highlight: Rect | null
  onPointerDown: (e: React.PointerEvent) => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const draw = () => {
      const dpr = window.devicePixelRatio || 1
      const w = c.clientWidth
      const h = c.clientHeight
      c.width = w * dpr
      c.height = h * dpr
      const ctx = c.getContext('2d')!
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      const len = axis === 'x' ? w : h
      const origin = axis === 'x' ? view.x : view.y
      const z = view.zoom
      if (highlight) {
        const s = origin + (axis === 'x' ? highlight.x : highlight.y) * z
        const e = s + (axis === 'x' ? highlight.width : highlight.height) * z
        ctx.fillStyle = '#0d99ff33'
        if (axis === 'x') ctx.fillRect(s, 0, e - s, h)
        else ctx.fillRect(0, s, w, e - s)
      }
      const step = tickStep(z)
      const minor = step / 5
      const first = Math.floor(-origin / z / minor) * minor
      ctx.strokeStyle = '#ffffff40'
      ctx.fillStyle = '#b3b3b3'
      ctx.font = '9px Inter, sans-serif'
      ctx.lineWidth = 1
      ctx.beginPath()
      for (let v = first; origin + v * z < len; v += minor) {
        const p = Math.round(origin + v * z) + 0.5
        const major = Math.abs(v / step - Math.round(v / step)) < 1e-6
        const t = major ? RULER : 4
        if (axis === 'x') {
          ctx.moveTo(p, RULER)
          ctx.lineTo(p, RULER - t)
        } else {
          ctx.moveTo(RULER, p)
          ctx.lineTo(RULER - t, p)
        }
        if (major) {
          const label = String(Math.round(v))
          if (axis === 'x') ctx.fillText(label, p + 3, 9)
          else {
            ctx.save()
            ctx.translate(9, p - 3)
            ctx.rotate(-Math.PI / 2)
            ctx.fillText(label, 0, 0)
            ctx.restore()
          }
        }
      }
      ctx.stroke()
    }
    draw()
    const ro = new ResizeObserver(draw)
    ro.observe(c)
    return () => ro.disconnect()
  }, [axis, view, highlight?.x, highlight?.y, highlight?.width, highlight?.height])
  return <canvas ref={ref} className={`ruler ${axis}`} {...handlers} />
}

/**
 * Prototype view: an arrow from every linked layer to its target frame (when that frame is on this
 * page), drawn as a curve from the layer's side to the nearest side of the target.
 */
const sameRect = (a: Rect, b: Rect) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5

function LinkArrows({ links, byFile, zoom, hover }: { links: Record<string, LinkInfo[]>; byFile: Map<string, Placed>; zoom: number; hover: Rect | null }) {
  // The hotspot box sits a little outside the layer, and the start dot just outside the box, so
  // neither covers the layer's content.
  const pad = 3 / zoom
  const gap = pad + 6 / zoom
  const items: { key: string; d: string; x: number; y: number; ex: number; ey: number; dir: number; label?: string; hot: Rect; dashed?: boolean; chip?: string }[] = []
  for (const [file, list] of Object.entries(links)) {
    const a = byFile.get(file)
    if (!a) continue
    for (const l of list) {
      const hot = { x: a.left + l.rect.x, y: a.top + l.rect.y, width: l.rect.width, height: l.rect.height }
      const t = byFile.get(l.to)
      const cy = hot.y + hot.height / 2
      const dashed = l.overlay
      const chip = l.trigger === 'delay' ? `After ${+(l.delay / 1000).toFixed(1)} s` : l.trigger === 'hover' ? 'Hover' : l.trigger === 'press' ? 'Press' : undefined
      if (!t) {
        // Target on another page, Back, Close or a URL: a short stub with a label.
        const x = hot.x + hot.width + gap
        const label =
          l.to === 'back' ? 'Back' : l.to === 'close' ? 'Close overlay' : /^(https?:|mailto:)/i.test(l.to) ? l.to.replace(/^(https?:\/\/|mailto:)/i, '').split('/')[0] : l.to.split('/').pop()!.replace(/\.html?$/, '')
        items.push({ key: file + l.selector, d: `M ${x} ${cy} h ${56 / zoom}`, x, y: cy, ex: x + 56 / zoom, ey: cy, dir: 1, label, hot, dashed, chip })
        continue
      }
      // A link to the frame it's in (e.g. the active tab) needs no arrow.
      if (t === a) continue
      const right = t.left >= hot.x + hot.width / 2
      const sx = right ? hot.x + hot.width + gap : hot.x - gap
      const ex = right ? t.left : t.left + t.width
      const ey = clamp(cy, t.top + 24, t.top + t.height - 24)
      const bend = Math.max(60 / zoom, Math.abs(ex - sx) * 0.4) * (right ? 1 : -1)
      // Frames in between: arc over (or under, for links low in their frame) instead of crossing them.
      const lo = Math.min(sx, ex)
      const hi = Math.max(sx, ex)
      const between = [...byFile.values()].filter(
        (f) => f !== a && f !== t && f.left < hi && f.left + f.width > lo && f.top < Math.max(cy, ey) && f.top + f.height > Math.min(cy, ey)
      )
      let arc = 0
      if (between.length) {
        const up = cy - a.top < a.height / 2
        const edge = up ? Math.min(...between.map((f) => f.top)) - 48 / zoom : Math.max(...between.map((f) => f.top + f.height)) + 48 / zoom
        // A cubic's midpoint reaches 3/4 of its control points' offset.
        arc = ((edge - (cy + ey) / 2) * 4) / 3
      }
      items.push({ key: file + l.selector, d: `M ${sx} ${cy} C ${sx + bend} ${cy + arc}, ${ex - bend} ${ey + arc}, ${ex} ${ey}`, x: sx, y: cy, ex, ey, dir: right ? 1 : -1, hot, dashed, chip })
    }
  }
  if (!items.length) return null
  // Hovering a hotspot highlights its link and fades the others.
  const active = hover ? items.find((i) => sameRect(i.hot, hover))?.key : undefined
  // Constant screen size at any zoom; a white halo keeps them readable over busy frames.
  const sw = 2.5 / zoom
  const halo = 6 / zoom
  const head = 11 / zoom
  return (
    <>
      {items.map((i) => (
        <div
          key={`h${i.key}`}
          className={`link-hot${i.key === active ? ' on' : active ? ' dim' : ''}`}
          style={{ ...pos({ x: i.hot.x - pad, y: i.hot.y - pad, width: i.hot.width + pad * 2, height: i.hot.height + pad * 2 }), borderWidth: (i.key === active ? 1.5 : 1) / zoom, borderRadius: 4 / zoom }}
        />
      ))}
      <svg className="link-arrows" style={{ overflow: 'visible', position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
        {items.map((i) => {
          const tip = `M ${i.ex} ${i.ey} l ${-head * i.dir} ${-head * 0.6} v ${head * 1.2} z`
          return (
            <g key={i.key} opacity={active && i.key !== active ? 0.3 : 1}>
              <path d={i.d} fill="none" stroke="#fff" strokeOpacity={0.9} strokeWidth={halo} strokeLinecap="round" />
              <path d={tip} fill="#fff" stroke="#fff" strokeWidth={halo - sw} strokeLinejoin="round" />
              <circle cx={i.x} cy={i.y} r={7 / zoom} fill="#fff" />
              <path d={i.d} fill="none" stroke="#0d99ff" strokeWidth={i.key === active ? sw * 1.4 : sw} strokeLinecap="round" strokeDasharray={i.dashed ? `${7 / zoom} ${5 / zoom}` : undefined} />
              <circle cx={i.x} cy={i.y} r={5 / zoom} fill="#0d99ff" />
              <path d={tip} fill="#0d99ff" />
            </g>
          )
        })}
      </svg>
      {items
        .filter((i) => i.chip)
        .map((i) => (
          <div key={`c${i.key}`} className="link-chip" style={{ left: i.x, top: i.y - 10 / zoom, transform: `translate(-50%, -100%) scale(${1 / zoom})` }}>
            {i.chip}
          </div>
        ))}
      {items
        .filter((i) => i.label)
        .map((i) => (
          <div key={`l${i.key}`} className="link-label" style={{ left: i.ex + 4 / zoom, top: i.ey, transform: `translateY(-50%) scale(${1 / zoom})` }}>
            {i.label}
          </div>
        ))}
    </>
  )
}
