import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { FRAME_PRESETS, type Artboard, type Comment, type DropTarget, type FramePreset, type Guides, type LinkInfo, type NodeStyles, type Project, type Rect, type Selection, type SizeMode, type Token } from '../shared/types'
import { gridLines } from '../shared/grid'
import { childLayout, dropTarget as findDropTarget, frameLinks, framePins, frameRects, hitTest, marqueeNodes, nodeStyles, onFrameReady, parentSelector, previewAttr, queryNode, registerFrame, setFrameView, setFramesMoving, vectorGeom, vectorPartAt, vectorRoot, type PinResult } from './bridge'
import { apply, appendPen, attrsOf, closeSubpath, deletePoint, insertPoint, invert, mapShape, movePoint, multiply, nearestOnShape, openPathKey, otherEnd, pathBounds, penSegs, reverseSubpath, pointType, pointsOf, pencilSegs, roundCorners, simplifyPath, toPathSegs, prependMatrix, serializePath, shapeOf, togglePointType, translateShape, translateTransform, unapplyDelta, type PenPoint, type Pt, type Seg, type VShape } from './vector'
import { indexFromPoint } from './placement'
import { measure, snapBox, union, type GuideLine, type Measure } from './snapping'
import { cornerChanges, nearestToken, paddingChanges, pxTokens, radiusChanges, radiusCorners, splitTop, type Changes } from './cssBox'
import { AskBar } from './AskBar'
import { DotLogo } from './DotLogo'
import type { ChildLayout, NodeInfo, VectorGeom } from '../shared/types'
import { DRAW_TOOLS, type Tool } from './Toolbar'
import { DEFAULT_SIZE, POLYGON_SIDES, STAR_POINTS, STAR_RATIO, polygonPoints, starPoints, type ShapeKind } from '../shared/shapes'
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
/** Screen distance of a radius handle from its corner when the radius is 0 */
const RADIUS_INSET = 10
const RULER = 20
/** SVG files up to this size drop in as inline SVG; bigger ones become an image (assets/). */
const SVG_INLINE_MAX = 200 * 1024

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
  /** Set instead of left / top for a layer anchored to the right / bottom edge */
  right?: number
  bottom?: number
}

/** Where dragged layers are dropped: a container in any frame, at a child index. */
export interface DropPlace {
  file: string
  parent: string
  index: number
}

export interface ResizeChange {
  width?: number
  height?: number
  left?: number
  top?: number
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
  /** Attributes of one element written after a point edit or a move of a shape inside an SVG */
  onVectorAttrs: (file: string, selector: string, attrs: Record<string, string>) => void
  /** Styles of the primary layer (inline values for padding / radius handles and for cancelling a drag) */
  styles: NodeStyles | null
  tokens: Token[]
  /** Resize from a handle: only the dragged axes are given (absolute layers also get a position) */
  onResizeNode: (change: ResizeChange) => void
  onRotateNode: (deg: number) => void
  /** Style change on the primary layer (padding, gap and radius handles) */
  onStyle: (changes: Changes) => void
  /** Style changes on several layers (group resize, cancelling a drag) */
  onStyles: (items: { file: string; selector: string; changes: Changes }[]) => void
  onResizeFrame: (file: string, width: number, height: number) => void
  onContextMenu: (target: Selection | null, x: number, y: number) => void
  /** Saved frame positions (.canvas/layout.json); frames without one are auto-placed */
  positions: Record<string, { x: number; y: number }>
  onMoveFrames: (positions: Record<string, { x: number; y: number }>) => void
  onAddFrame: (size: FramePreset) => void
  /** Rectangle / Text tool click: insert at that point */
  /** A shape or text drawn in a frame (frame coordinates); a click without a drag is `dragged: false` */
  onPlace: (tool: ShapeKind | 'text', file: string, d: Drawn) => void
  /** A path drawn with the pen: its data (0 0 at the box's corner), its box in the frame and its first point */
  onPlacePath: (file: string, d: string, box: Rect, first: Pt, keepTool?: boolean) => void
  /** A polygon or line given path data (shape units): it becomes a <path> (Simplify, Round corners) */
  onReplacePath: (file: string, selector: string, segs: Seg[]) => void
  /** Switches the tool (the pen continuing a path picks itself, and gives Move back when done) */
  onTool: (t: Tool) => void
  /** A short message for the user (e.g. why a draw tool did nothing) */
  onNotice: (msg: string) => void
  /** Dropped files: images by path, SVG files (small enough to inline) with their markup */
  onDropFiles: (paths: string[], svgs: { name: string; text: string; path: string }[], file: string, node: NodeInfo | null, x: number, y: number) => void
  /** Markup dropped from the Assets panel (icons) */
  onDropHtml: (html: string, file: string, node: NodeInfo | null, x: number, y: number) => void
  /** Drag of selected flow layers (siblings) to a new position in their parent */
  onReorder: (file: string, items: { selector: string; tag: string }[], parent: string, index: number, siblingCount: number) => void
  /** Drag of layers into another container or frame (`copy` with ⌥) */
  onMoveNodes: (items: { file: string; selector: string }[], to: DropPlace, copy: boolean) => void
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
  /** Source control: layers changed since the last saved version, outlined on their frames */
  changeMarks?: Record<string, { selector: string; kind: 'added' | 'changed' }[]> | null
  /** Popovers drawn over the canvas (comment composer / thread), in screen coordinates */
  renderOverlay?: (api: { toScreen: (wx: number, wy: number) => { x: number; y: number }; pins: Record<string, { x: number; y: number }> }) => React.ReactNode
}

type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
const CORNER_HANDLES: Handle[] = ['nw', 'ne', 'sw', 'se']
const EDGE_HANDLES: Handle[] = ['n', 'e', 's', 'w']
/** Which way a handle pulls each axis: 1 = right / bottom edge, -1 = left / top edge, 0 = not that axis */
const pull = (h: Handle) => ({ x: h.includes('e') ? 1 : h.includes('w') ? -1 : 0, y: h.includes('s') ? 1 : h.includes('n') ? -1 : 0 })
/** Cursor for a handle on a layer rotated by `deg` (the handle turns with it). */
const CURSORS = ['ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize']
const handleCursor = (h: Handle, deg: number) => {
  const base = h === 'n' || h === 's' ? 0 : h === 'ne' || h === 'sw' ? 1 : h === 'e' || h === 'w' ? 2 : 3
  return CURSORS[(((base + Math.round(deg / 45)) % 4) + 4) % 4]
}
/**
 * An outline of `px` screen pixels at any zoom (class "zb"): drawn by a pseudo-element scaled
 * back to screen size, because borders under 1px are rounded up to whole pixels before the
 * canvas zoom applies (thick, blurry outlines when zoomed in).
 */
const zb = (px: number, radius = 0) => ({ '--bw': `${px}px`, '--br': `${radius}px` }) as CSSProperties
/**
 * A handle of w × h screen pixels centred on its left / top at any zoom: laid out at its real
 * size and scaled by 1 / zoom (sub-pixel boxes and borders break down when zoomed in).
 */
/**
 * A line `px` screen pixels thick at any zoom, centred on `at` across the line: laid out
 * `px` canvas pixels thick and squashed by 1 / zoom across it.
 */
const vline = (at: number, top: number, length: number, px: number, zoom: number): CSSProperties => ({ left: at - px / 2, top, width: px, height: length, scale: `${1 / zoom} 1` })
const hline = (at: number, left: number, length: number, px: number, zoom: number): CSSProperties => ({ left, top: at - px / 2, width: length, height: px, scale: `1 ${1 / zoom}` })
const grip = (w: number, h: number, zoom: number): CSSProperties => ({ width: w, height: h, marginLeft: -w / 2, marginTop: -h / 2, translate: 'none', scale: `${1 / zoom}` })
/**
 * What a draw tool made, in frame coordinates: the box (lines: the box of a `width`-long line
 * turned by `angle` about its centre), the pointer-down point and whether it was dragged.
 */
export interface Drawn {
  x: number
  y: number
  width: number
  height: number
  angle: number
  px: number
  py: number
  dragged: boolean
}
/**
 * The shape a draw drag makes from s to c (frame coordinates): Shift keeps proportions (lines snap
 * to 45°), Alt draws from the centre. Text only takes a width from the drag.
 */
const drawGeom = (tool: Tool, sx: number, sy: number, cx: number, cy: number, shift: boolean, alt: boolean): Drawn => {
  let dx = cx - sx
  let dy = cy - sy
  if (tool === 'line' || tool === 'arrow') {
    let len = Math.hypot(dx, dy)
    let ang = Math.atan2(dy, dx)
    if (shift) ang = Math.round(ang / (Math.PI / 4)) * (Math.PI / 4)
    if (alt) len *= 2
    const ox = alt ? sx : sx + (Math.cos(ang) * len) / 2
    const oy = alt ? sy : sy + (Math.sin(ang) * len) / 2
    const h = tool === 'arrow' ? 12 : 2
    return { x: ox - len / 2, y: oy - h / 2, width: len, height: h, angle: (ang * 180) / Math.PI, px: sx, py: sy, dragged: true }
  }
  if (shift && tool !== 'text') {
    const m = Math.max(Math.abs(dx), Math.abs(dy))
    dx = Math.sign(dx || 1) * m
    dy = Math.sign(dy || 1) * m
  }
  const box = alt ? { x: sx - Math.abs(dx), y: sy - Math.abs(dy), width: Math.abs(dx) * 2, height: Math.abs(dy) * 2 } : { x: Math.min(sx, sx + dx), y: Math.min(sy, sy + dy), width: Math.abs(dx), height: Math.abs(dy) }
  return { ...box, angle: 0, px: sx, py: sy, dragged: true }
}
/** Corner of a radius handle by its index (nw, ne, se, sw). */
const RADIUS_CORNERS: Handle[] = ['nw', 'ne', 'se', 'sw']
/**
 * The rotate cursor for a corner's rotation zone: a curved double arrow around that corner,
 * turned with the layer (and with the angle while dragging). Steps of 15° keep the URLs cacheable.
 */
const ROT_BASE: Record<string, number> = { se: 0, sw: 90, nw: 180, ne: 270 }
const rotateCursor = (corner: string, deg: number) => {
  const a = Math.round(((ROT_BASE[corner] ?? 0) + deg) / 15) * 15
  const d = 'M6 17A11 11 0 0 0 17 6M9 14L6 17L9 20M14 9L17 6L20 9'
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'><g transform='rotate(${a} 12 12)' fill='none' stroke-linecap='round' stroke-linejoin='round'><path d='${d}' stroke='white' stroke-width='4'/><path d='${d}' stroke='black' stroke-width='1.6'/></g></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, alias`
}
const rad = (deg: number) => (deg * Math.PI) / 180
/** Rotates a vector by `deg`. */
const rot = (x: number, y: number, deg: number) => {
  const c = Math.cos(rad(deg))
  const s = Math.sin(rad(deg))
  return { x: x * c - y * s, y: x * s + y * c }
}
const normDeg = (d: number) => {
  let v = ((d % 360) + 540) % 360 - 180
  if (v === -180) v = 180
  return v
}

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
  /** Move and Scale both select and drag layers (Scale only changes how handles resize). */
  const selectTool = props.tool === 'move' || props.tool === 'scale'

  // ---------- vector editing (#28): points of a path / polygon / line, moving shapes inside an SVG ----------

  /** Point editing of one shape: its points (own units) and the matrix to its frame's page. */
  const [vedit, setVedit] = useState<{ file: string; selector: string; shape: VShape; m: number[]; sel: string | null; join?: string | null } | null>(null)
  /** A point (key) or the whole selected shape (key null) being dragged. */
  const vdrag = useRef<{
    file: string
    selector: string
    key: string | null
    px: number
    py: number
    geom: VectorGeom
    shape0: VShape | null
    attrs: Record<string, string> | null
    /** Resizing from a handle: the shape's box on the page when the drag began */
    scale?: { handle: Handle; box: Rect }
    /** An end of an open path dropped on its other end: joins them on release */
    join?: string | null
    /** The shape as the drag left it */
    cur?: VShape
  } | null>(null)
  /** Geometry of the selected shape inside an SVG, ready for a move drag. */
  const partGeom = useRef<{ key: string; geom: VectorGeom } | null>(null)
  /** Where a click on the outline would add a point (world units), while editing points. */
  const [vghost, setVghost] = useState<{ x: number; y: number } | null>(null)
  /** A path being drawn with the pen: its points in frame units, and where the next one would go. */
  const [pen, setPen] = useState<{
    file: string
    pts: PenPoint[]
    cursor: Pt | null
    /** Continuing an open path: the shape (turned so the end we continue from is its last point),
     * its matrix to the page, the subpath's last segment and its start (where a click closes it) */
    cont?: { selector: string; shape: VShape; m: number[]; end: number; start: Pt }
  } | null>(null)
  /** A freehand stroke being drawn with the pencil: its points in frame units. */
  const [pencil, setPencil] = useState<{ file: string; pts: Pt[] } | null>(null)
  const pencilRef = useRef(pencil)
  pencilRef.current = pencil
  /** The selected shape with points, while the pen is picked: a press on one of its open ends continues it. */
  const penTarget = useRef<{ file: string; selector: string; shape: VShape; m: number[] } | null>(null)
  const penRef = useRef(pen)
  penRef.current = pen
  /** The pen point whose handles a drag pulls out (a press on the first point closes the path). */
  const penDrag = useRef<{ i: number; close: boolean; moved: boolean } | null>(null)
  /** The last press on a point, to tell a double-click (pointer capture hides dblclick's target). */
  const lastPointPress = useRef<{ key: string; at: number } | null>(null)
  const { positions, onMoveFrames, onPlace, onNotice, onDropFiles, onReorder, onMoveAbsolute, onMoveNodes, agentName, onAsk, frameAgents, styles, tokens } = props
  const { onRotateNode, onStyle, onStyles } = props
  /** Frames being dragged and by how much (world units) */
  const [drag, setDrag] = useState<{ files: string[]; dx: number; dy: number } | null>(null)
  /** Insertion line while reordering by drag (world coordinates) */
  const [dropLine, setDropLine] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  /** Container that would receive the dragged layers (world rect), and whether ⌥ copies them */
  const [dropBox, setDropBox] = useState<{ rect: Rect; copy: boolean } | null>(null)
  const [nodeDragging, setNodeDragging] = useState(false)
  /** Value shown beside a handle while it is dragged (rotation, padding, gap, radius), world position */
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null)
  /** Layout of the selected flex container's children (gap handle) */
  const [kids, setKids] = useState<{ selector: string; rect: Rect }[]>([])
  /**
   * Which spacing handles the pointer is near on the selected layer ("p0,p2" = top / bottom
   * padding, "g" = gap): they only show there, so a big layer isn't covered in handles.
   */
  const [padZone, setPadZone] = useState('')
  const padZoneRef = useRef('')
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
    nodes?: {
      file: string
      selector: string
      tag: string
      parent: string
      absolute: boolean
      left: number
      top: number
      rect: Rect
      /** In a parent without auto layout: the first move makes it absolute (moves freely) */
      free?: boolean
      /** What that change set, to put back on Esc */
      restore?: { selector: string; changes: Changes }[]
      isText?: boolean
      fixedW?: boolean
      fixedH?: boolean
      parentStatic?: boolean
    }[]
    /** Start of a drag-select: inside a frame (file) or on the empty canvas */
    marquee?: { file?: string; wx: number; wy: number }
  } | null>(null)
  const hoverReq = useRef(0)
  const resizing = useRef<{
    handle: Handle
    px: number
    py: number
    /** Box at pointer down: frame-local (layers) or world (frames); untransformed for rotated layers */
    box: Rect
    rotation: number
    /** Frame being resized (no node) */
    frame?: Placed
    /** Group resize: every selected layer with its frame-local box */
    members?: { file: string; selector: string; absolute: boolean; box: Rect; left: number; top: number }[]
    /** Inline values at pointer down, to put back when Esc cancels */
    before: Changes
    /** Waiting for the live box (moves wait too, so none is counted from a stale box) */
    pending?: boolean
  } | null>(null)
  const rotating = useRef<{ cx: number; cy: number; a0: number; r0: number; corner: string } | null>(null)
  /** A draw tool's drag: its frame and start point (frame coordinates) */
  const drawing = useRef<{ file: string; sx: number; sy: number } | null>(null)
  /** The shape being drawn, for the preview (frame coordinates, in that frame) */
  const [drawn, setDrawn] = useState<(Drawn & { file: string }) | null>(null)
  /** While a handle is dragged, the whole canvas keeps that handle's cursor (the pointer can leave it). */
  const [holdCursor, setHoldCursor] = useState<string | null>(null)
  /** Padding / gap / radius handle being dragged */
  const spacing = useRef<{ kind: 'pad' | 'gap' | 'radius'; index: number; px: number; py: number; v0: number; before: Changes; alt?: boolean } | null>(null)
  /** Drop place found for the layers being dragged (flow layers, any container) */
  const dropRef = useRef<{ file: string; target: DropTarget; index: number; alt: boolean } | null>(null)
  const dropBusy = useRef(false)
  const dropAt = useRef<{ clientX: number; clientY: number; alt: boolean } | null>(null)
  /** Escape pressed during a drag: the pointer-up does nothing */
  const cancelled = useRef(false)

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

  // ---------- changed layers (Source control) ----------
  const [changeBoxes, setChangeBoxes] = useState<Record<string, { rect: Rect; kind: string }[]>>({})
  const changeMarks = props.changeMarks
  useEffect(() => {
    if (!changeMarks) return setChangeBoxes({})
    let alive = true
    const seq: Record<string, number> = {}
    const load = (file: string) => {
      const marks = changeMarks[file] ?? []
      if (!marks.length) return setChangeBoxes((m) => (m[file] ? { ...m, [file]: [] } : m))
      const n = (seq[file] = (seq[file] ?? 0) + 1)
      frameRects(file, marks.map((x) => x.selector)).then((rects) => {
        if (!alive || !rects || seq[file] !== n) return
        const boxes = rects.flatMap((r, i) => (r && (r.width || r.height) ? [{ rect: r, kind: marks[i].kind }] : []))
        setChangeBoxes((m) => ({ ...m, [file]: boxes }))
      })
    }
    setChangeBoxes({})
    for (const a of artboards) load(a.file)
    const off = onFrameReady(load)
    return () => {
      alive = false
      off()
    }
  }, [changeMarks, artboards])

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
    // Esc while dragging cancels the drag (before the app's own Esc, which selects the parent).
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && cancelRef.current()) {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
    }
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
    window.addEventListener('keydown', onEsc, true)
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onEsc, true)
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [fit, zoomAt, project, toggleRulers, toggleGrids])

  /** New positions of dragged absolute layers; one anchored to the right / bottom keeps that anchor. */
  const absoluteMoves = (nodes: NonNullable<NonNullable<typeof pointer.current>['nodes']>, dx: number, dy: number): AbsoluteMove[] =>
    nodes.map((n) => {
      const sel = selections.find((s) => s.file === n.file && s.node?.selector === n.selector)?.node
      const pr = sel?.parentRect
      const move: AbsoluteMove = { file: n.file, selector: n.selector, left: Math.round(n.left + dx), top: Math.round(n.top + dy) }
      if (sel?.anchors.right && pr) move.right = Math.round(pr.x + pr.width - (n.rect.x + n.rect.width + dx))
      if (sel?.anchors.bottom && pr) move.bottom = Math.round(pr.y + pr.height - (n.rect.y + n.rect.height + dy))
      return move
    })

  /** Enters point editing of the selected shape (or of an SVG's only shape). */
  const startVectorEdit = useCallback(async () => {
    const sel = selection
    if (!sel?.node?.vectorEditable || sel.node.locked) return false
    const g = await vectorGeom(sel.file, sel.node.selector)
    const shape = g && shapeOf(g)
    if (!g || !shape) return false
    setVedit({ file: sel.file, selector: g.selector, shape, m: g.m, sel: null })
    return true
  }, [selection])

  // Point editing ends when the selection moves away from the shape (or its SVG).
  const selKey = selection?.node ? `${selection.file}|${selection.node.selector}` : ''
  useEffect(() => {
    setVedit((v) => {
      if (!v || !selection?.node) return null
      const s = selection.node.selector
      return selection.file === v.file && (v.selector === s || v.selector.startsWith(s + ' > ')) ? v : null
    })
  }, [selKey])

  // The selected shape inside an SVG: fetch its geometry now, so a drag can move it at once.
  useEffect(() => {
    partGeom.current = null
    const sel = selection
    if (!sel?.node?.vectorPart || selections.length > 1) return
    let alive = true
    vectorGeom(sel.file, sel.node.selector).then((geom) => {
      if (alive && geom) partGeom.current = { key: selKey, geom }
    })
    return () => {
      alive = false
    }
  }, [selKey, selection?.node?.rect.x, selection?.node?.rect.y, selections.length])

  // The Inspector's "Edit points" button.
  useEffect(() => {
    const go = () => void startVectorEdit()
    window.addEventListener('shifty:edit-points', go)
    return () => window.removeEventListener('shifty:edit-points', go)
  }, [startVectorEdit])

  // ---------- the pen ----------

  /**
   * Writes an edited shape. A path that is the only shape of an SVG drawn at 1:1 (like the pen's)
   * also gets its SVG's box fitted to it again, so the layer's box keeps hugging the path.
   */
  const commitShape = async (file: string, selector: string, shape: VShape, m: number[]) => {
    const root = vectorRoot(selector)
    const direct = root !== selector && selector.startsWith(root + ' > ') && !selector.slice(root.length + 3).includes(' > ')
    const unit = Math.abs(m[0] - 1) < 1e-6 && Math.abs(m[3] - 1) < 1e-6 && Math.abs(m[1]) < 1e-6 && Math.abs(m[2]) < 1e-6
    const fit = shape.kind === 'path' && direct && unit ? await Promise.all([nodeStyles(file, root), queryNode(file, root)]) : null
    const [st, node] = fit ?? [null, null]
    const px = (v?: string) => (v && /^-?[\d.]+px$/.test(v) ? parseFloat(v) : NaN)
    const left = px(st?.inline.left)
    const top = px(st?.inline.top)
    if (shape.kind !== 'path' || !st || !node || st.computed.position !== 'absolute' || (st.vector?.length ?? 0) !== 1 || !isFinite(left) || !isFinite(top)) {
      return props.onVectorAttrs(file, selector, attrsOf(shape))
    }
    const r2 = (n: number) => Math.round(n * 100) / 100
    const b = pathBounds(shape.segs)
    const at = apply(m, { x: b.x, y: b.y })
    const W = Math.max(1, r2(b.width))
    const H = Math.max(1, r2(b.height))
    const dx = at.x - node.rect.x
    const dy = at.y - node.rect.y
    if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01 && Math.abs(W - node.rect.width) < 0.01 && Math.abs(H - node.rect.height) < 0.01) return props.onVectorAttrs(file, selector, attrsOf(shape))
    const moved = translateShape(shape, -b.x, -b.y)
    props.onVectorAttrs(file, selector, attrsOf(moved))
    props.onVectorAttrs(file, root, { viewBox: `0 0 ${W} ${H}`, width: String(W), height: String(H) })
    onStyles([{ file, selector: root, changes: { left: `${r2(left + dx)}px`, top: `${r2(top + dy)}px`, width: `${W}px`, height: `${H}px` } }])
    const m2 = [1, 0, 0, 1, at.x, at.y]
    setVedit((v) => (v && v.file === file && v.selector === selector ? { ...v, shape: moved, m: m2 } : v))
  }

  /** The pen continues the open path `shape` from its end `key` (a start is turned into an end first). */
  const continuePath = (file: string, selector: string, shape: VShape, m: number[], key: string) => {
    let s2 = shape
    let k = key
    const other = otherEnd(shape, key)
    if (!other) return false
    if (Number(other.key.split('.')[0]) > Number(key.split('.')[0])) {
      const r = reverseSubpath(shape, key)
      if (!r) return false
      s2 = r.shape
      k = r.key
    }
    const end = Number(k.split('.')[0])
    const start = otherEnd(s2, k)!.p
    const from = (s2 as { segs: Seg[] }).segs[end] as { p: Pt }
    setVedit(null)
    setPen({ file, pts: [{ p: apply(m, from.p) }], cursor: null, cont: { selector, shape: s2, m, end, start } })
    if (tool !== 'pen') props.onTool('pen')
    return true
  }

  /** Ends the pen path: two points or more become a new vector layer (or join the path it continues). */
  const finishPen = (closed: boolean) => {
    const pn = penRef.current
    penRef.current = null
    penDrag.current = null
    setPen(null)
    if (pn?.cont) {
      const c = pn.cont
      if (pn.pts.length >= 2) {
        const inv = invert(c.m)
        const loc = (q?: Pt) => q && apply(inv, q)
        const pts = pn.pts.map((q) => ({ p: loc(q.p)!, hin: loc(q.hin), hout: loc(q.hout) }))
        pts[0].p = ((c.shape as { segs: Seg[] }).segs[c.end] as { p: Pt }).p
        if (closed) pts[pts.length - 1].p = c.start
        void commitShape(pn.file, c.selector, appendPen(c.shape, c.end, pts, closed), c.m)
      }
      props.onTool('move')
      return
    }
    if (!pn || pn.pts.length < 2) return
    const segs = penSegs(pn.pts, closed)
    const b = pathBounds(segs)
    const local = translateShape({ kind: 'path', segs }, -b.x, -b.y) as { segs: Seg[] }
    props.onPlacePath(pn.file, serializePath(local.segs), b, pn.pts[0].p)
  }
  const finishPenRef = useRef(finishPen)
  finishPenRef.current = finishPen

  // Enter / Esc finish the path, Delete takes back the last point; another tool finishes it too.
  useEffect(() => {
    if (!pen) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return
      if (e.key === 'Enter' || e.key === 'Escape') finishPenRef.current(false)
      else if (e.key === 'Backspace' || e.key === 'Delete') {
        const pn = penRef.current
        if (pn) setPen(pn.pts.length > 1 ? { ...pn, pts: pn.pts.slice(0, -1) } : null)
      } else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [!!pen])
  useEffect(() => {
    if (tool !== 'pen' && penRef.current) finishPenRef.current(false)
    // Picking the pen (P) while editing points: from a selected open end the pen continues the
    // path; otherwise point editing ends.
    if (tool === 'pen' && vedit && !penRef.current) {
      if (!(vedit.sel && continuePath(vedit.file, vedit.selector, vedit.shape, vedit.m, vedit.sel))) setVedit(null)
    }
  }, [tool])

  // With the pen picked and a shape with points selected, have its geometry ready: a press on one
  // of its open ends continues it.
  useEffect(() => {
    penTarget.current = null
    const sel = selection
    if (tool !== 'pen' || !sel?.node?.vectorEditable || selections.length > 1) return
    let alive = true
    vectorGeom(sel.file, sel.node.selector).then((g) => {
      const shape = g && shapeOf(g)
      if (alive && g && shape?.kind === 'path') penTarget.current = { file: sel.file, selector: g.selector, shape, m: g.m }
    })
    return () => {
      alive = false
    }
  }, [tool, selKey, selections.length])

  /** Ends a pencil stroke: fitted with smooth curves, it becomes a new vector layer (closed when it ends on its start). */
  const finishPencil = (pc: { file: string; pts: Pt[] }) => {
    const z = viewRef.current.zoom
    const pts = [...pc.pts]
    let length = 0
    for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    if (pts.length < 2 || length * z < 4) return
    const first = pts[0]
    const near = (p: Pt) => Math.hypot(p.x - first.x, p.y - first.y) * z <= 10
    const closed = pts.length > 8 && length * z > 40 && near(pts[pts.length - 1])
    // The points that came back onto the start are the closing curve itself.
    if (closed) while (pts.length > 4 && near(pts[pts.length - 1])) pts.pop()
    const segs = pencilSegs(pts, 2 / z, closed)
    if (segs.length < 2) return
    const b = pathBounds(segs)
    const local = translateShape({ kind: 'path', segs }, -b.x, -b.y) as { segs: Seg[] }
    props.onPlacePath(pc.file, serializePath(local.segs), b, first, true)
  }

  /**
   * Changes the shape whose points are being edited (else the selected shape): Simplify and Round
   * corners. A path is written in place; a polygon or line becomes a path.
   */
  const shapeOp = async (fn: (s: VShape, key: string | null, m: number[]) => VShape | null, fail: string) => {
    const v = vedit
    let target: { file: string; selector: string; shape: VShape; m: number[] } | null = v
    if (!target) {
      const sel = selection
      if (!sel?.node?.vectorEditable || selections.length > 1) return
      const g = await vectorGeom(sel.file, sel.node.selector)
      const shape = g && shapeOf(g)
      if (!g || !shape) return
      target = { file: sel.file, selector: g.selector, shape, m: g.m }
    }
    const key = v?.sel && !/\.c[12]$/.test(v.sel) ? v.sel : null
    const out = fn(target.shape, key, target.m)
    if (!out) return onNotice(fail)
    if (target.shape.kind === 'path') {
      if (v) setVedit({ ...v, shape: out, sel: null })
      return void commitShape(target.file, target.selector, out, target.m)
    }
    setVedit(null)
    props.onReplacePath(target.file, target.selector, toPathSegs(out))
  }
  const shapeOpRef = useRef(shapeOp)
  shapeOpRef.current = shapeOp
  useEffect(() => {
    const anchors = (s: VShape) => pointsOf(s).filter((p) => !p.control).length
    const simplify = () =>
      shapeOpRef.current((s, _key, m) => {
        // Within about 1.5 screen pixels, in the shape's own units.
        const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1
        const out: VShape = { kind: 'path', segs: simplifyPath(toPathSegs(s), Math.max(0.25, 1.5 / viewRef.current.zoom) / k) }
        return anchors(out) < anchors(s) ? out : null
      }, 'This path already has as few points as it needs.')
    const round = (e: Event) => {
      const r = Number((e as CustomEvent<number>).detail)
      void shapeOpRef.current((s, key, m) => {
        // The radius is in pixels on the page.
        const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1
        return roundCorners(s, r / k, key ?? undefined)
      }, 'Only corners between two straight sides can be rounded.')
    }
    window.addEventListener('shifty:simplify', simplify)
    window.addEventListener('shifty:round-corners', round)
    return () => {
      window.removeEventListener('shifty:simplify', simplify)
      window.removeEventListener('shifty:round-corners', round)
    }
  }, [])

  /** A pointer position in a frame's units. */
  const framePt = (file: string, clientX: number, clientY: number): Pt => {
    const a = byFile.get(file)
    const w = toWorld(clientX, clientY)
    return a ? { x: w.x - a.left, y: w.y - a.top } : w
  }
  /** ⇧: the direction from `from` turned to the nearest 45°. */
  const snap45 = (from: Pt, p: Pt): Pt => {
    const len = Math.hypot(p.x - from.x, p.y - from.y)
    const ang = Math.round(Math.atan2(p.y - from.y, p.x - from.x) / (Math.PI / 4)) * (Math.PI / 4)
    return { x: from.x + Math.cos(ang) * len, y: from.y + Math.sin(ang) * len }
  }

  /** The point on the outline nearest to a pointer, when it's close enough to add a point there. */
  const outlineAt = (clientX: number, clientY: number) => {
    if (!vedit) return null
    const a = byFile.get(vedit.file)
    if (!a) return null
    const w = toWorld(clientX, clientY)
    const hit = nearestOnShape(vedit.shape, vedit.m, { x: w.x - a.left, y: w.y - a.top })
    return hit && hit.dist <= 6 / viewRef.current.zoom ? { ...hit, world: { x: hit.page.x + a.left, y: hit.page.y + a.top } } : null
  }

  /** Switches the selected point (or `key`) between corner and smooth, and writes it. */
  const togglePoint = (key?: string, want?: 'corner' | 'smooth') => {
    const v = vedit
    const k = key ?? v?.sel
    if (!v || !k) return
    if (want && pointType(v.shape, k) === want) return
    const r = togglePointType(v.shape, k)
    if (!r) return
    setVedit({ ...v, shape: r.shape, sel: r.key })
    void commitShape(v.file, v.selector, r.shape, v.m)
  }
  const togglePointRef = useRef(togglePoint)
  togglePointRef.current = togglePoint

  // The Inspector shows the selected point's type (corner / smooth) and can change it.
  const vType = vedit?.sel ? pointType(vedit.shape, vedit.sel) : null
  const vCurves = vedit?.shape.kind === 'path'
  const vOpen = !!vedit && !!openPathKey(vedit.shape)
  const pointInfo = useRef<{ type: 'corner' | 'smooth' | null; curves: boolean; open: boolean } | null>(null)
  useEffect(() => {
    pointInfo.current = vedit ? { type: vType, curves: vCurves, open: vOpen } : null
    window.dispatchEvent(new CustomEvent('shifty:point', { detail: pointInfo.current }))
  }, [!!vedit, vType, vCurves, vOpen])
  /** Closes the open path the selected point is on (else the first open one). */
  const closePath = () => {
    const v = vedit
    if (!v) return
    const key = v.sel && otherEnd(v.shape, v.sel) ? v.sel : openPathKey(v.shape)
    const r = key && closeSubpath(v.shape, key)
    if (!r) return
    setVedit({ ...v, shape: r.shape, sel: r.key })
    void commitShape(v.file, v.selector, r.shape, v.m)
  }
  const closePathRef = useRef(closePath)
  closePathRef.current = closePath
  useEffect(() => {
    const on = (e: Event) => togglePointRef.current(undefined, (e as CustomEvent<'corner' | 'smooth'>).detail)
    const ask = () => window.dispatchEvent(new CustomEvent('shifty:point', { detail: pointInfo.current }))
    const close = () => closePathRef.current()
    window.addEventListener('shifty:point-type', on)
    window.addEventListener('shifty:point-ask', ask)
    window.addEventListener('shifty:close-path', close)
    return () => {
      window.removeEventListener('shifty:close-path', close)
      window.removeEventListener('shifty:point-type', on)
      window.removeEventListener('shifty:point-ask', ask)
    }
  }, [])
  useEffect(() => {
    if (!vedit) setVghost(null)
  }, [!!vedit])

  // Keys while editing points (before the app's own): Enter / Esc leave, Delete removes the point.
  // Enter on a shape with points starts editing them.
  useEffect(() => {
    const typing = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('.sidebar, input, textarea, select, [contenteditable="true"]')
    const onKey = (e: KeyboardEvent) => {
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      if (vedit) {
        if (e.key === 'Escape' || e.key === 'Enter') setVedit(null)
        else if ((e.key === 'Delete' || e.key === 'Backspace') && vedit.sel) {
          const next = deletePoint(vedit.shape, vedit.sel)
          if (next) {
            setVedit({ ...vedit, shape: next, sel: null })
            void commitShape(vedit.file, vedit.selector, next, vedit.m)
          }
        } else return
        e.preventDefault()
        e.stopImmediatePropagation()
        return
      }
      if (e.key === 'Enter' && !e.shiftKey && selections.length === 1 && selection?.node?.vectorEditable && selectTool) {
        e.preventDefault()
        e.stopImmediatePropagation()
        startVectorEdit()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [vedit, selection, selections.length, selectTool, startVectorEdit, props.onVectorAttrs])

  // ---------- cancelling a drag (Esc) ----------

  /** Puts back what a resize, rotation, handle or move drag changed; true when a drag was running. */
  const cancelRef = useRef<() => boolean>(() => false)
  cancelRef.current = () => {
    setHoldCursor(null)
    const vd = vdrag.current
    if (vd) {
      // Back to the points the shape had.
      vdrag.current = null
      cancelled.current = true
      const back = vd.shape0 ? attrsOf(vd.shape0) : { transform: vd.geom.transform }
      for (const [k, v] of Object.entries(back)) previewAttr(vd.file, vd.selector, k, v || null)
      if (vd.key && vd.shape0) setVedit((v) => (v ? { ...v, shape: vd.shape0! } : v))
      return true
    }
    if (pencilRef.current) {
      pencilRef.current = null
      cancelled.current = true
      setPencil(null)
      return true
    }
    if (drawing.current) {
      drawing.current = null
      cancelled.current = true
      setDrawn(null)
      setTip(null)
      return true
    }
    const sel = selection
    const rz = resizing.current
    if (rz) {
      resizing.current = null
      cancelled.current = true
      setSnapLines([])
      if (rz.frame) {
        setDrag(null)
        onResizeFrame(rz.frame.file, rz.frame.width, rz.frame.height)
      } else if (rz.members) {
        // Back to the sizes (and places) they had; Fit / Fill members come back as Fixed.
        onStyles(
          rz.members.map((m) => ({
            file: m.file,
            selector: m.selector,
            changes: { width: `${Math.round(m.box.width)}px`, height: `${Math.round(m.box.height)}px`, ...(m.absolute ? { left: `${Math.round(m.left)}px`, top: `${Math.round(m.top)}px` } : {}) }
          }))
        )
      } else if (sel?.node) onStyles([{ file: sel.file, selector: sel.node.selector, changes: rz.before }])
      return true
    }
    const ro = rotating.current
    if (ro) {
      rotating.current = null
      cancelled.current = true
      setTip(null)
      onRotateNode(ro.r0)
      return true
    }
    const sp = spacing.current
    if (sp && sel?.node) {
      spacing.current = null
      cancelled.current = true
      setTip(null)
      onStyles([{ file: sel.file, selector: sel.node.selector, changes: sp.before }])
      return true
    }
    const p = pointer.current
    if (p?.nodes && nodeDragging) {
      pointer.current = null
      cancelled.current = true
      setNodeDragging(false)
      setDropLine(null)
      setDropBox(null)
      setSnapLines([])
      dropRef.current = null
      dropAt.current = null
      if (p.nodes.some((n) => n.restore)) onStyles(p.nodes.flatMap((n) => (n.restore ?? []).map((r) => ({ file: n.file, ...r }))))
      else if (p.nodes.every((n) => n.absolute)) onMoveAbsolute(absoluteMoves(p.nodes, 0, 0))
      return true
    }
    if (drag) {
      pointer.current = null
      cancelled.current = true
      setDrag(null)
      setSnapLines([])
      return true
    }
    return false
  }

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
    // Inside an SVG (one of its shapes selected), a click picks another shape of the same SVG.
    const cur = selection?.node
    if (node && cur?.vectorPart && selection!.file === hit.a.file && cur.selector.startsWith(node.selector + ' > ')) {
      const part = await vectorPartAt(hit.a.file, node.selector, hit.x, hit.y)
      if (part) return { file: hit.a.file, artboard: hit.a.name, node: part }
    }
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
    const target = e.target as HTMLElement
    cancelled.current = false
    // Editing points: press a point to drag it; a press away from the shape stops editing.
    if (vedit && e.button === 0 && !panMode) {
      const key = target.closest<HTMLElement>('.vpoint')?.dataset.vkey
      if (key) {
        // A double-click on an anchor switches it between corner and smooth.
        const last = lastPointPress.current
        lastPointPress.current = { key, at: e.timeStamp }
        if (last && last.key === key && e.timeStamp - last.at < 400 && !target.closest('.vpoint.control')) {
          lastPointPress.current = null
          e.stopPropagation()
          pointer.current = null
          return togglePoint(key)
        }
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        vdrag.current = { file: vedit.file, selector: vedit.selector, key, px: e.clientX, py: e.clientY, geom: { selector: vedit.selector, tag: '', m: vedit.m, pm: vedit.m, transform: '' }, shape0: vedit.shape, attrs: null }
        setVedit({ ...vedit, sel: key })
        pointer.current = null
        return
      }
      // A press on the outline adds a point there (and drags it).
      const on = outlineAt(e.clientX, e.clientY)
      const added = on && insertPoint(vedit.shape, on.key, on.t)
      if (added) {
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        vdrag.current = { file: vedit.file, selector: vedit.selector, key: added.key, px: e.clientX, py: e.clientY, geom: { selector: vedit.selector, tag: '', m: vedit.m, pm: vedit.m, transform: '' }, shape0: added.shape, attrs: attrsOf(added.shape) }
        setVedit({ ...vedit, shape: added.shape, sel: added.key })
        setVghost(null)
        pointer.current = null
        return
      }
      const a = byFile.get(vedit.file)
      const w = toWorld(e.clientX, e.clientY)
      const pts = pointsOf(vedit.shape).map((p) => apply(vedit.m, p))
      const pad = 12 / viewRef.current.zoom
      const inside = !!a && pts.length > 0 && w.x - a.left >= Math.min(...pts.map((p) => p.x)) - pad && w.x - a.left <= Math.max(...pts.map((p) => p.x)) + pad && w.y - a.top >= Math.min(...pts.map((p) => p.y)) - pad && w.y - a.top <= Math.max(...pts.map((p) => p.y)) + pad
      if (inside) {
        setVedit({ ...vedit, sel: null })
        pointer.current = null
        return
      }
      setVedit(null)
    }
    // The pencil: press and draw.
    if (tool === 'pencil' && e.button === 0 && !panMode) {
      const hit = pick(e.clientX, e.clientY)
      if (!hit) return onNotice('Draw inside a frame. Make one with the Frame tool (F) first.')
      e.currentTarget.setPointerCapture(e.pointerId)
      pointer.current = null
      cancelled.current = false
      const pc = { file: hit.a.file, pts: [{ x: hit.x, y: hit.y }] }
      pencilRef.current = pc
      setPencil(pc)
      return
    }
    // The pen: a click adds a corner, a drag pulls out the point's handles, the first point closes.
    if (tool === 'pen' && e.button === 0 && !panMode) {
      e.currentTarget.setPointerCapture(e.pointerId)
      pointer.current = null
      const pn = penRef.current
      if (!pn) {
        // A press on an open end of the selected path continues it.
        const tg = penTarget.current
        if (tg) {
          const q = framePt(tg.file, e.clientX, e.clientY)
          const zz = viewRef.current.zoom
          const end = pointsOf(tg.shape).find((p) => !p.control && otherEnd(tg.shape, p.key) && Math.hypot(apply(tg.m, p).x - q.x, apply(tg.m, p).y - q.y) * zz <= 8)
          if (end && continuePath(tg.file, tg.selector, tg.shape, tg.m, end.key)) return
        }
        const hit = pick(e.clientX, e.clientY)
        if (!hit) return onNotice('Draw paths inside a frame. Make one with the Frame tool (F) first.')
        setPen({ file: hit.a.file, pts: [{ p: { x: hit.x, y: hit.y } }], cursor: null })
        penDrag.current = { i: 0, close: false, moved: false }
        return
      }
      let q = framePt(pn.file, e.clientX, e.clientY)
      if (pn.cont) {
        // Continuing a path: its other end closes it (a drag there shapes the closing curve).
        const st = apply(pn.cont.m, pn.cont.start)
        if (Math.hypot(q.x - st.x, q.y - st.y) * viewRef.current.zoom <= 8) {
          setPen({ ...pn, pts: [...pn.pts, { p: st }], cursor: null })
          penDrag.current = { i: pn.pts.length, close: true, moved: false }
          return
        }
      }
      const first = pn.pts[0].p
      if (!pn.cont && pn.pts.length >= 2 && Math.hypot(q.x - first.x, q.y - first.y) * viewRef.current.zoom <= 8) {
        penDrag.current = { i: 0, close: true, moved: false }
        return
      }
      if (e.shiftKey) q = snap45(pn.pts[pn.pts.length - 1].p, q)
      setPen({ ...pn, pts: [...pn.pts, { p: q }], cursor: null })
      penDrag.current = { i: pn.pts.length, close: false, moved: false }
      return
    }
    // Draw tools: press in a frame and drag out the shape (a click drops a default size).
    if (e.button === 0 && DRAW_TOOLS.includes(tool) && !panMode && !target.closest('.artboard-label')) {
      const hit = pick(e.clientX, e.clientY)
      if (hit) {
        e.currentTarget.setPointerCapture(e.pointerId)
        drawing.current = { file: hit.a.file, sx: hit.x, sy: hit.y }
        pointer.current = null
        return
      }
      // A shape is part of a frame's file, so it can't live on the bare canvas.
      if (!target.closest('.artboard')) {
        onNotice('Draw shapes inside a frame. Make one with the Frame tool (F) first.')
        return
      }
    }
    const grip = e.button === 0 ? target.closest<HTMLElement>('.handle, .rot-handle, .pad-handle, .gap-handle, .radius-handle') : null
    if (grip) setHoldCursor(getComputedStyle(grip).cursor)
    const inlineNow = (): Changes => {
      const inl = styles?.inline ?? {}
      const keep: Changes = {}
      for (const k of ['width', 'height', 'left', 'top', 'right', 'bottom', 'flex', 'flex-grow', 'rotate', 'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'gap', 'row-gap', 'column-gap', 'border-radius', 'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius']) keep[k] = inl[k] ?? null
      return keep
    }
    const handle = target.closest<HTMLElement>('.handle')?.dataset.handle as Handle | undefined
    const sel = selection
    // A shape inside an SVG resizes by scaling its points (or a matrix in front of its transform).
    if (handle && e.button === 0 && sel?.node?.vectorPart && !multi) {
      const pg = partGeom.current
      e.stopPropagation()
      if (pg && pg.key === selKey) {
        e.currentTarget.setPointerCapture(e.pointerId)
        vdrag.current = { file: sel.file, selector: pg.geom.selector, key: null, px: e.clientX, py: e.clientY, geom: pg.geom, shape0: shapeOf(pg.geom), attrs: null, scale: { handle, box: sel.node.rect } }
      }
      pointer.current = null
      return
    }
    if (handle && e.button === 0 && (selBox || groupBox)) {
      e.stopPropagation()
      e.currentTarget.setPointerCapture(e.pointerId)
      const a = sel ? byFile.get(sel.file) : undefined
      if (groupBox && multi) {
        const members = selectedNodes.filter((s) => !s.node!.locked).map((s) => {
          const n = s.node!
          return { file: s.file, selector: n.selector, absolute: n.absolute, box: n.box, left: n.box.x - (n.parentRect?.x ?? 0), top: n.box.y - (n.parentRect?.y ?? 0) }
        })
        resizing.current = { handle, px: e.clientX, py: e.clientY, box: groupBox, rotation: 0, members, before: {} }
        return
      }
      if (!sel || !a) return
      if (!sel.node) {
        resizing.current = { handle, px: e.clientX, py: e.clientY, box: { x: a.left, y: a.top, width: a.width, height: a.height }, rotation: 0, frame: a, before: {} }
        return
      }
      const sn = sel.node
      const rz = { handle, px: e.clientX, py: e.clientY, box: sn.box, rotation: sn.rotation, before: inlineNow(), pending: true }
      resizing.current = rz
      // The selection can lag a just-finished drag (its write and refresh are in flight): measure the
      // live layer, which already shows that drag, so this one starts from where it really is.
      // Moves wait for the answer (a few ms) so none of them is counted twice.
      queryNode(sel.file, sn.selector).then(
        (live) => Object.assign(rz, live ? { box: live.box, rotation: live.rotation, pending: false } : { pending: false }),
        () => (rz.pending = false)
      )
      snapTargets.current = null
      const parent = parentSelector(sn.selector) ?? 'body'
      childLayout(sel.file, parent).then((l) => {
        if (!resizing.current) return
        const others = (l?.items ?? []).filter((it) => it.selector !== sn.selector).map((it) => it.rect)
        snapTargets.current = sn.parentRect ? [...others, sn.parentRect] : others
      })
      return
    }
    if (target.closest('.rot-handle') && sel?.node && selBox && e.button === 0) {
      e.stopPropagation()
      e.currentTarget.setPointerCapture(e.pointerId)
      const w = toWorld(e.clientX, e.clientY)
      const cx = selBox.x + selBox.width / 2
      const cy = selBox.y + selBox.height / 2
      rotating.current = { cx, cy, a0: Math.atan2(w.y - cy, w.x - cx), r0: sel.node.rotation, corner: target.closest<HTMLElement>('.rot-handle')?.dataset.corner ?? 'se' }
      return
    }
    const sp = target.closest<HTMLElement>('.pad-handle, .gap-handle, .radius-handle')
    if (sp && sel?.node && e.button === 0) {
      e.stopPropagation()
      e.currentTarget.setPointerCapture(e.pointerId)
      const kind = sp.classList.contains('pad-handle') ? 'pad' : sp.classList.contains('gap-handle') ? 'gap' : 'radius'
      const index = Number(sp.dataset.index ?? 0)
      const lay = sel.node.layout
      const v0 = kind === 'pad' ? (lay?.padding[index] ?? 0) : kind === 'gap' ? (lay?.gap ?? 0) : radiusCorners(styles?.inline ?? {}, styles?.computed ?? {})[index].value
      spacing.current = { kind, index, px: e.clientX, py: e.clientY, v0, before: inlineNow(), alt: e.altKey }
      return
    }
    if (e.button !== 0 && e.button !== 1) return
    e.currentTarget.setPointerCapture(e.pointerId)
    ref.current?.focus()
    const pan = panMode || e.button === 1
    if (pan) stopAnim()
    // Read the label now: after pointer capture, pointerup targets the canvas itself.
    const label = (e.target as HTMLElement).closest<HTMLElement>('.artboard-label')?.dataset.file
    const hit = !pan && selectTool ? pick(e.clientX, e.clientY) : null
    const w = toWorld(e.clientX, e.clientY)
    // A frame can be dragged by its label, or from inside once the frame itself is selected.
    // Dragging a selected frame moves every selected frame.
    const frameFile = label ?? (hit && selectedFrames.includes(hit.a.file) ? hit.a.file : undefined)
    const dragFiles = frameFile ? (selectedFrames.includes(frameFile) && !e.shiftKey ? selectedFrames : [frameFile]) : []
    const frames = dragFiles.flatMap((f) => {
      const a = byFile.get(f)
      return a ? [{ file: a.file, left: a.left, top: a.top, width: a.width, height: a.height }] : []
    })
    // Pressing inside a selected (unlocked) layer arms a move/reorder drag of the whole selection,
    // and so does pressing anywhere inside the box around several selected layers (as in Figma),
    // e.g. in the gap between two shapes.
    const inRect = (r: Rect, pad = 0) => !!hit && hit.x >= r.x - pad && hit.x <= r.x + r.width + pad && hit.y >= r.y - pad && hit.y <= r.y + r.height + pad
    const sameFrame = hit ? selectedNodes.filter((s) => s.file === hit.a.file && !s.node!.locked) : []
    // A shape inside an SVG can be a hairline (a straight path's box has no width): allow a few pixels.
    const inSel =
      !pan && selectTool && !e.shiftKey && hit &&
      (sameFrame.some((s) => inRect(s.node!.rect, s.node!.vectorPart ? 6 / view.zoom : 0)) || (sameFrame.length > 1 && sameFrame.length === selectedNodes.length && inRect(union(sameFrame.map((s) => s.node!.rect)))))
    // A shape inside an SVG moves by its own points (or a translate), never as a CSS layer.
    if (inSel && selectedNodes.some((s) => s.node!.vectorPart)) {
      const pg = partGeom.current
      if (e.button === 0 && selectedNodes.length === 1 && pg && pg.key === selKey) {
        e.currentTarget.setPointerCapture(e.pointerId)
        vdrag.current = { file: selection!.file, selector: pg.geom.selector, key: null, px: e.clientX, py: e.clientY, geom: pg.geom, shape0: shapeOf(pg.geom), attrs: null }
      }
      pointer.current = null
      return
    }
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
              rect: n.rect,
              free: !n.absolute && !n.parentAuto,
              isText: n.isText,
              fixedW: n.sizing.width === 'fixed',
              fixedH: n.sizing.height === 'fixed',
              parentStatic: n.parentStatic
            }
          })
      : undefined
    // Otherwise a drag selects with a box: inside the frame under the pointer, or on the empty canvas.
    const marqueeArm = !pan && selectTool && !label && !frames.length && !nodes ? { file: hit?.a.file, wx: w.x, wy: w.y } : undefined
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

  /** The spacing handles to show for a pointer position (see padZone). */
  const zoneOf = (clientX: number, clientY: number) => {
    const n = selection?.node
    const lay = n?.layout
    const a = selection ? byFile.get(selection.file) : undefined
    if (!n || !lay || !a || selections.length > 1) return ''
    const w = toWorld(clientX, clientY)
    const W = n.box.width
    const H = n.box.height
    let lx = w.x - a.left - n.box.x
    let ly = w.y - a.top - n.box.y
    if (n.rotation) {
      const d = rot(lx - W / 2, ly - H / 2, -n.rotation)
      lx = d.x + W / 2
      ly = d.y + H / 2
    }
    if (lx < 0 || ly < 0 || lx > W || ly > H) return ''
    // A side's handle shows while the pointer is over that side's padding (sides without any have none).
    const pads = [ly, W - lx, H - ly, lx].flatMap((dist, i) => (lay.padding[i] > 0 && dist <= lay.padding[i] ? [`p${i}`] : []))
    if (pads.length) return pads.join(',')
    // The gap handle shows only on a container whose gap is set (and not overruled by space-between etc.),
    // in the space between two of its children (at least 8 screen px to aim at).
    if (n.isText || !(lay.gap > 0) || lay.spread) return ''
    const j = gapBands(n, lay.direction).findIndex((b) => lx >= b.x && lx <= b.x + b.width && ly >= b.y && ly <= b.y + b.height)
    return j >= 0 ? `g${j}` : ''
  }
  /** The spaces between consecutive children on one line, in the selected layer's own coordinates. */
  const gapBands = (n: { box: Rect }, direction: 'row' | 'column') => {
    const zm = viewRef.current.zoom
    const min = 8 / zm
    const out: Rect[] = []
    for (let j = 0; j + 1 < kids.length; j++) {
      const a = kids[j].rect
      const b = kids[j + 1].rect
      // Only two children side by side on one line: wrapped lines are spaced by the other gap.
      if (direction === 'row') {
        if (b.x < a.x + a.width - 0.5 || b.y >= a.y + a.height || a.y >= b.y + b.height) continue
        const x1 = a.x + a.width
        const w = Math.max(b.x - x1, min)
        const y1 = Math.min(a.y, b.y)
        out.push({ x: (x1 + b.x) / 2 - w / 2 - n.box.x, y: y1 - n.box.y, width: w, height: Math.max(a.y + a.height, b.y + b.height) - y1 })
      } else {
        if (b.y < a.y + a.height - 0.5 || b.x >= a.x + a.width || a.x >= b.x + b.width) continue
        const y1 = a.y + a.height
        const h = Math.max(b.y - y1, min)
        const x1 = Math.min(a.x, b.x)
        out.push({ x: x1 - n.box.x, y: (y1 + b.y) / 2 - h / 2 - n.box.y, width: Math.max(a.x + a.width, b.x + b.width) - x1, height: h })
      }
    }
    return out
  }
  const setZone = (zn: string) => {
    if (zn === padZoneRef.current) return
    padZoneRef.current = zn
    setPadZone(zn)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.altKey !== altHeld) setAltHeld(e.altKey)
    const z = viewRef.current.zoom
    if (cancelled.current) return
    const pc = pencilRef.current
    if (pc) {
      // Every pointer sample (coalesced ones too), at least 1.5 screen pixels apart.
      const events = e.nativeEvent.getCoalescedEvents?.() ?? []
      const pts = [...pc.pts]
      for (const ev of events.length ? events : [e.nativeEvent]) {
        const q = framePt(pc.file, ev.clientX, ev.clientY)
        const last = pts[pts.length - 1]
        if (Math.hypot(q.x - last.x, q.y - last.y) * z >= 1.5) pts.push(q)
      }
      if (pts.length !== pc.pts.length) {
        const next = { ...pc, pts }
        pencilRef.current = next
        setPencil(next)
      }
      return
    }
    const pn = penRef.current
    if (tool === 'pen' && pn) {
      const q = framePt(pn.file, e.clientX, e.clientY)
      const pd = penDrag.current
      if (pd) {
        // Dragging: the handle the path leaves the point by, and its mirror coming in.
        const pt = pn.pts[pd.i]
        const h = e.shiftKey ? snap45(pt.p, q) : q
        if (!pd.moved && Math.hypot(h.x - pt.p.x, h.y - pt.p.y) * z < 3) return
        pd.moved = true
        const hin = { x: 2 * pt.p.x - h.x, y: 2 * pt.p.y - h.y }
        setPen({ ...pn, pts: pn.pts.map((x, k) => (k === pd.i ? { ...x, hout: h, hin } : x)) })
      } else setPen({ ...pn, cursor: e.shiftKey ? snap45(pn.pts[pn.pts.length - 1].p, q) : q })
      return
    }
    const vd = vdrag.current
    if (vedit && !vd && !e.buttons) {
      const over = (e.target as HTMLElement).closest('.vpoint')
      const on = over || panMode ? null : outlineAt(e.clientX, e.clientY)
      setVghost((g) => (on ? (g && Math.abs(g.x - on.world.x) < 0.01 && Math.abs(g.y - on.world.y) < 0.01 ? g : on.world) : null))
    }
    if (vd) {
      // Page movement → the shape's own units (its matrix may scale, e.g. a 24-unit icon at 300 px).
      let dx = (e.clientX - vd.px) / z
      let dy = (e.clientY - vd.py) / z
      if (vd.scale) {
        // Same rules as resizing a layer: ⇧ keeps the proportions, ⌥ resizes from the centre.
        const b = vd.scale.box
        const p = pull(vd.scale.handle)
        const alt = e.altKey
        let w = b.width + p.x * dx * (alt ? 2 : 1)
        let h = b.height + p.y * dy * (alt ? 2 : 1)
        if ((e.shiftKey || tool === 'scale') && b.width && b.height) {
          const ratio = b.width / b.height
          if (p.x && p.y) Math.abs(w / b.width - 1) >= Math.abs(h / b.height - 1) ? (h = w / ratio) : (w = h * ratio)
          else if (p.x) h = w / ratio
          else w = h * ratio
        }
        w = Math.max(0.5, w)
        h = Math.max(0.5, h)
        const nx = alt ? b.x + (b.width - w) / 2 : p.x < 0 ? b.x + b.width - w : p.x ? b.x : b.x + (b.width - w) / 2
        const ny = alt ? b.y + (b.height - h) / 2 : p.y < 0 ? b.y + b.height - h : p.y ? b.y : b.y + (b.height - h) / 2
        // Hairlines (a straight path has no width) only stretch along the axis they have.
        const sx = b.width ? w / b.width : 1
        const sy = b.height ? h / b.height : 1
        const F = [sx, 0, 0, sy, nx - b.x * sx, ny - b.y * sy]
        if (vd.shape0) {
          const own = multiply(invert(vd.geom.m), multiply(F, vd.geom.m))
          vd.attrs = attrsOf(mapShape(vd.shape0, (q) => apply(own, q), own[0], own[3]))
        } else vd.attrs = { transform: prependMatrix(vd.geom.transform, multiply(invert(vd.geom.pm), multiply(F, vd.geom.pm))) }
        const tw = toWorld(e.clientX, e.clientY)
        setTip({ x: tw.x, y: tw.y, text: `${round(w)} × ${round(h)}` })
        for (const [k, v] of Object.entries(vd.attrs)) previewAttr(vd.file, vd.selector, k, v)
        return
      }
      if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0)
      if (vd.key && vd.shape0) {
        const p0 = pointsOf(vd.shape0).find((p) => p.key === vd.key)
        if (!p0) return
        const d = unapplyDelta(vd.geom.m, dx, dy)
        // ⌥ moves one handle of a smooth point on its own.
        let shape = movePoint(vd.shape0, vd.key, p0.x + d.x, p0.y + d.y, !e.altKey)
        // An end of an open path snaps onto its other end (8 px), to join them on release.
        const end = otherEnd(vd.shape0, vd.key)
        const here = apply(vd.geom.m, { x: p0.x + d.x, y: p0.y + d.y })
        const there = end && apply(vd.geom.m, end.p)
        vd.join = there && Math.hypot(here.x - there.x, here.y - there.y) * z <= 8 ? end.key : null
        if (vd.join && end) shape = movePoint(vd.shape0, vd.key, end.p.x, end.p.y, !e.altKey)
        vd.cur = shape
        vd.attrs = attrsOf(shape)
        setVedit((v) => (v ? { ...v, shape, join: vd.join } : v))
      } else if (vd.shape0) {
        const d = unapplyDelta(vd.geom.m, dx, dy)
        vd.attrs = attrsOf(translateShape(vd.shape0, d.x, d.y))
      } else {
        const d = unapplyDelta(vd.geom.pm, dx, dy)
        vd.attrs = { transform: translateTransform(vd.geom.transform, d.x, d.y) }
      }
      for (const [k, v] of Object.entries(vd.attrs)) previewAttr(vd.file, vd.selector, k, v)
      return
    }
    // Keep the handle being dragged; otherwise follow the pointer.
    if (!spacing.current && !resizing.current && !rotating.current) setZone(zoneOf(e.clientX, e.clientY))
    const rz = resizing.current
    if (rz && selection) {
      const a = byFile.get(selection.file)
      if (!a || rz.pending) return
      // Pointer movement along the layer's own axes (a rotated layer resizes along its sides).
      const raw = { x: (e.clientX - rz.px) / z, y: (e.clientY - rz.py) / z }
      const d = rz.rotation ? rot(raw.x, raw.y, -rz.rotation) : raw
      const p = pull(rz.handle)
      const alt = e.altKey
      const b = rz.box
      let w = b.width + p.x * d.x * (alt ? 2 : 1)
      let h = b.height + p.y * d.y * (alt ? 2 : 1)
      // The Scale tool (K) always keeps the proportions, from an edge handle too.
      const scale = tool === 'scale' && !!b.width && !!b.height
      if ((e.shiftKey || scale) && p.x && p.y && b.width && b.height) {
        // Keep the proportions: follow the axis that moved more.
        const ratio = b.width / b.height
        if (Math.abs(w / b.width - 1) >= Math.abs(h / b.height - 1)) h = w / ratio
        else w = h * ratio
      } else if (scale && p.x) h = (w * b.height) / b.width
      else if (scale && p.y) w = (h * b.width) / b.height
      w = Math.max(1, w)
      h = Math.max(1, h)
      // The edge that isn't dragged stays put (⌥: the centre stays). An edge handle of the Scale
      // tool grows the other axis evenly around its middle.
      let nx = alt || (scale && !p.x) ? b.x + (b.width - w) / 2 : p.x < 0 ? b.x + b.width - w : b.x
      let ny = alt || (scale && !p.y) ? b.y + (b.height - h) / 2 : p.y < 0 ? b.y + b.height - h : b.y
      // The dragged edges snap to siblings, the parent, grids and guides (⌘ skips it).
      const edgesX = alt || !p.x ? [] : [p.x > 0 ? 2 : 0]
      const edgesY = alt || !p.y ? [] : [p.y > 0 ? 2 : 0]
      const snapOk = !e.metaKey && !rz.rotation && !scale && !(e.shiftKey && p.x && p.y) && (edgesX.length || edgesY.length)
      if (rz.frame) {
        if (snapOk) {
          const others = layout.filter((o) => o.file !== a.file).map((o) => ({ x: o.left, y: o.top, width: o.width, height: o.height }))
          const s = snapBox({ x: nx, y: ny, width: w, height: h }, others, SNAP_PX / z, showRulers ? guides : {}, { x: edgesX, y: edgesY })
          if (p.x > 0) w += s.dx
          else if (p.x < 0) (nx += s.dx), (w -= s.dx)
          if (p.y > 0) h += s.dy
          else if (p.y < 0) (ny += s.dy), (h -= s.dy)
          setSnapLines(s.lines)
        } else setSnapLines([])
        onResizeFrame(selection.file, w, h)
        const dxF = Math.round(nx - rz.frame.left)
        const dyF = Math.round(ny - rz.frame.top)
        setDrag(dxF || dyF ? { files: [rz.frame.file], dx: dxF, dy: dyF } : null)
        return
      }
      if (rz.members) {
        // Group: scale every layer's box inside the group's box; flow layers only change size.
        const sx = w / b.width
        const sy = h / b.height
        onStyles(
          rz.members.map((m) => {
            const fa = byFile.get(m.file)
            const off = fa ? { x: fa.left, y: fa.top } : { x: 0, y: 0 }
            const mw = Math.max(1, m.box.width * sx)
            const mh = Math.max(1, m.box.height * sy)
            const changes: Changes = { width: `${Math.round(mw)}px`, height: `${Math.round(mh)}px` }
            if (m.absolute) {
              const gx = nx + (m.box.x + off.x - b.x) * sx - off.x
              const gy = ny + (m.box.y + off.y - b.y) * sy - off.y
              changes.left = `${Math.round(m.left + gx - m.box.x)}px`
              changes.top = `${Math.round(m.top + gy - m.box.y)}px`
            }
            return { file: m.file, selector: m.selector, changes }
          })
        )
        return
      }
      const n = selection.node!
      if (snapOk) {
        const s = snapBox({ x: nx, y: ny, width: w, height: h }, snapTargets.current ?? [], SNAP_PX / z, frameLines(a), { x: edgesX, y: edgesY })
        if (p.x > 0) w += s.dx
        else if (p.x < 0) (nx += s.dx), (w -= s.dx)
        if (p.y > 0) h += s.dy
        else if (p.y < 0) (ny += s.dy), (h -= s.dy)
        setSnapLines(toWorldLines(s.lines, a))
      } else setSnapLines([])
      // Text keeps hugging its height unless the top / bottom edge itself is dragged.
      const change: ResizeChange = {}
      if (p.x || scale) change.width = w
      if ((p.y || scale) && !(n.isText && (p.x || scale))) change.height = h
      if (n.absolute) {
        // The box's centre moves in the layer's own axes; turn that back into frame axes.
        const dc = rot(nx + w / 2 - (b.x + b.width / 2), ny + h / 2 - (b.y + b.height / 2), rz.rotation)
        const cx = b.x + b.width / 2 + dc.x
        const cy = b.y + b.height / 2 + dc.y
        const pr = n.parentRect ?? { x: 0, y: 0 }
        const fw = change.width ?? b.width
        const fh = change.height ?? b.height
        if (p.x || alt || scale) change.left = cx - fw / 2 - pr.x
        if (p.y || alt || scale) change.top = cy - fh / 2 - pr.y
      }
      onResizeNode(change)
      return
    }
    const ro = rotating.current
    if (ro && selection?.node) {
      const w = toWorld(e.clientX, e.clientY)
      const ang = Math.atan2(w.y - ro.cy, w.x - ro.cx)
      let deg = ro.r0 + ((ang - ro.a0) * 180) / Math.PI
      if (e.shiftKey) deg = Math.round(deg / 15) * 15
      deg = normDeg(Math.round(deg))
      onRotateNode(deg)
      setHoldCursor(rotateCursor(ro.corner, deg))
      setTip({ x: w.x, y: w.y, text: `${deg}°` })
      return
    }
    const sp = spacing.current
    if (sp && selection?.node && styles) {
      const a = byFile.get(selection.file)
      if (!a) return
      const n = selection.node
      const dx = (e.clientX - sp.px) / z
      const dy = (e.clientY - sp.py) / z
      const snapTo = pxTokens(tokens, sp.kind === 'radius' ? /radius|round|corner/i : /space|spacing|gap|pad|inset/i)
      const wp = toWorld(e.clientX, e.clientY)
      if (sp.kind === 'pad') {
        // 0 top, 1 right, 2 bottom, 3 left: dragging a side inwards grows its padding.
        const along = sp.index === 0 ? dy : sp.index === 1 ? -dx : sp.index === 2 ? -dy : dx
        let v = Math.max(0, Math.round(sp.v0 + along))
        const tok = e.metaKey ? null : nearestToken(snapTo, v, 4 / z)
        if (tok) v = tok.px
        onStyle(paddingChanges(styles.inline, styles.computed, sp.index, tok ? `var(${tok.name})` : `${v}px`))
        setTip({ x: wp.x, y: wp.y, text: tok ? `${tok.name.replace(/^--/, '')} · ${v}` : `${v}` })
      } else if (sp.kind === 'gap') {
        const along = n.layout?.direction === 'row' ? dx : dy
        let v = Math.max(0, Math.round(sp.v0 + along))
        const tok = e.metaKey ? null : nearestToken(snapTo, v, 4 / z)
        if (tok) v = tok.px
        const val = tok ? `var(${tok.name})` : `${v}px`
        // Only the gap along the flow changes: a "row column" gap or a separate row-gap / column-gap keeps the other.
        const row = n.layout?.direction === 'row'
        const inl = styles?.inline ?? {}
        const parts = splitTop(inl.gap ?? '').filter(Boolean)
        if (parts.length === 2) onStyle({ gap: row ? `${parts[0]} ${val}` : `${val} ${parts[1]}` })
        else if (inl['row-gap'] || inl['column-gap']) onStyle({ [row ? 'column-gap' : 'row-gap']: val })
        else onStyle({ gap: val, 'row-gap': null, 'column-gap': null })
        setTip({ x: wp.x, y: wp.y, text: tok ? `${tok.name.replace(/^--/, '')} · ${v}` : `${v}` })
      } else {
        // Radius: the handle sits on the corner's diagonal; its distance from the corner is the radius.
        const b = n.box
        const cx = sp.index === 0 || sp.index === 3 ? a.left + b.x : a.left + b.x + b.width
        const cy = sp.index < 2 ? a.top + b.y : a.top + b.y + b.height
        const inset = RADIUS_INSET / z
        const v = Math.round(Math.max(0, Math.min(Math.min(Math.abs(wp.x - cx), Math.abs(wp.y - cy)) - inset, Math.min(b.width, b.height) / 2)))
        const tok = e.metaKey ? null : nearestToken(snapTo, v, 4 / z)
        const css = tok ? `var(${tok.name})` : `${v}px`
        onStyle(sp.alt ? cornerChanges(styles.inline, styles.computed, sp.index, css) : radiusChanges(v === 0 && !tok ? null : css))
        setTip({ x: wp.x, y: wp.y, text: tok ? `${tok.name.replace(/^--/, '')} · ${tok.px}` : `${v}` })
      }
      return
    }
    const dr = drawing.current
    if (dr) {
      const a = byFile.get(dr.file)
      if (!a) return
      const w = toWorld(e.clientX, e.clientY)
      const cx = w.x - a.left
      const cy = w.y - a.top
      if (!drawn && Math.hypot(cx - dr.sx, cy - dr.sy) * z < CLICK_SLOP) return
      const g = drawGeom(tool, dr.sx, dr.sy, cx, cy, e.shiftKey, e.altKey)
      setDrawn({ ...g, file: dr.file })
      const line = tool === 'line' || tool === 'arrow'
      setTip({ x: w.x, y: w.y, text: line ? `${Math.round(g.width)} · ${Math.round(((-g.angle % 360) + 360) % 360)}°` : tool === 'text' ? `W ${Math.round(g.width)}` : `${Math.round(g.width)} × ${Math.round(g.height)}` })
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
        // Layers in a container without auto layout move freely (as in Figma): they become
        // absolute right where they are, keeping their size, then follow the pointer.
        if (nodes.every((n) => n.free)) {
          const items: { file: string; selector: string; changes: Changes }[] = []
          for (const n of nodes) {
            const own: Changes = { position: 'absolute', left: `${Math.round(n.left)}px`, top: `${Math.round(n.top)}px` }
            if (!n.fixedW) own.width = `${Math.round(n.rect.width)}px`
            if (!n.fixedH && !n.isText) own.height = `${Math.round(n.rect.height)}px`
            const back: Changes = { position: null, left: null, top: null, ...(n.fixedW ? {} : { width: null }), ...(n.fixedH || n.isText ? {} : { height: null }) }
            n.restore = [{ selector: n.selector, changes: back }]
            items.push({ file: n.file, selector: n.selector, changes: own })
            // Its left / top are measured from the parent, so the parent must be the containing block.
            if (n.parentStatic && n.parent !== 'body' && !items.some((i) => i.file === n.file && i.selector === n.parent)) {
              items.push({ file: n.file, selector: n.parent, changes: { position: 'relative' } })
              n.restore.push({ selector: n.parent, changes: { position: null } })
            }
            n.absolute = true
          }
          onStyles(items)
        }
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
        onMoveAbsolute(absoluteMoves(nodes, dx, dy))
        return
      }
      // Flow layers: find the container under the pointer (in any frame) and the slot in it. One
      // request at a time; the newest pointer position is used when the answer comes back.
      dropAt.current = { clientX: e.clientX, clientY: e.clientY, alt: e.altKey }
      const place = () => {
        const at = dropAt.current
        if (!at || !pointer.current?.nodes) return
        const hit = pick(at.clientX, at.clientY)
        if (!hit) {
          dropRef.current = null
          setDropLine(null)
          setDropBox(null)
          return
        }
        if (dropBusy.current) return
        dropBusy.current = true
        const exclude = nodes.filter((n) => n.file === hit.a.file).map((n) => n.selector)
        findDropTarget(hit.a.file, hit.x, hit.y, exclude).then((t) => {
          dropBusy.current = false
          const now = dropAt.current
          if (!t || !now || !pointer.current?.nodes) return
          const skip = new Set(exclude)
          const others = t.items.filter((it) => !skip.has(it.selector))
          const h2 = pick(now.clientX, now.clientY)
          const lx = h2 && h2.a.file === hit.a.file ? h2.x : hit.x
          const ly = h2 && h2.a.file === hit.a.file ? h2.y : hit.y
          const index = indexFromPoint({ direction: t.direction, items: others }, lx, ly)
          dropRef.current = { file: hit.a.file, target: t, index, alt: now.alt }
          const fa = hit.a
          const pr = t.rect
          setDropBox({ rect: { x: fa.left + pr.x, y: fa.top + pr.y, width: pr.width, height: pr.height }, copy: now.alt })
          if (!t.flex && !others.length) return setDropLine(null)
          // Draw the line beside the neighbour on the pointer's own line (wrapped layouts have several).
          const row = t.direction === 'row'
          const after = others[index]?.rect
          const before = others[index - 1]?.rect
          const onLine = (r: Rect) => (row ? ly >= r.y && ly <= r.y + r.height : lx >= r.x && lx <= r.x + r.width)
          const useAfter = after && (onLine(after) || !before || !onLine(before))
          const n = useAfter ? after : before
          if (!n) setDropLine(row ? { x: fa.left + pr.x, y: fa.top + pr.y, w: 0, h: pr.height } : { x: fa.left + pr.x, y: fa.top + pr.y, w: pr.width, h: 0 })
          else if (row) setDropLine({ x: fa.left + (useAfter ? n.x - 2 : n.x + n.width + 2), y: fa.top + n.y, w: 0, h: n.height })
          else setDropLine({ x: fa.left + n.x, y: fa.top + (useAfter ? n.y - 2 : n.y + n.height + 2), w: n.width, h: 0 })
          // The pointer moved on while we asked: ask again for where it is now.
          if (now.clientX !== at.clientX || now.clientY !== at.clientY) place()
        })
      }
      place()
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
    if (p || panMode || (!selectTool && tool !== 'comment')) return
    const id = ++hoverReq.current
    resolveAt(e.clientX, e.clientY).then((sel) => {
      if (id === hoverReq.current) onHover(sel)
    })
  }

  const onPointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    setSnapLines([])
    setTip(null)
    setHoldCursor(null)
    const vd = vdrag.current
    if (vd) {
      vdrag.current = null
      if (vd.join && vd.key && vd.cur) {
        const closed = closeSubpath(vd.cur, vd.key)
        if (closed) {
          setVedit((v) => (v ? { ...v, shape: closed.shape, sel: closed.key, join: null } : v))
          return void commitShape(vd.file, vd.selector, closed.shape, vd.geom.m)
        }
      }
      // A dragged point: the SVG's box may need to follow it.
      if (vd.key && vd.cur) return void commitShape(vd.file, vd.selector, vd.cur, vd.geom.m)
      if (vd.attrs) props.onVectorAttrs(vd.file, vd.selector, vd.attrs)
      return
    }
    const pc = pencilRef.current
    if (pc) {
      pencilRef.current = null
      setPencil(null)
      if (!cancelled.current) finishPencil(pc)
      return
    }
    const pd = penDrag.current
    if (pd) {
      penDrag.current = null
      if (pd.close) finishPen(true)
      return
    }
    const dr = drawing.current
    if (dr) {
      drawing.current = null
      const d = drawn
      setDrawn(null)
      if (cancelled.current || !DRAW_TOOLS.includes(tool)) return
      const t = tool as ShapeKind | 'text'
      // A click (or a drag too small to see) drops a default size at the pointer.
      const tiny = !d || (t === 'line' || t === 'arrow' ? d.width < 2 : t === 'text' ? d.width < 8 : d.width < 2 || d.height < 2)
      if (tiny) {
        const line = t === 'line' || t === 'arrow'
        const h = t === 'arrow' ? 12 : t === 'line' ? 2 : DEFAULT_SIZE
        return onPlace(t, dr.file, { x: dr.sx, y: line ? dr.sy - h / 2 : dr.sy, width: t === 'text' ? 0 : DEFAULT_SIZE, height: t === 'text' ? 0 : h, angle: 0, px: dr.sx, py: dr.sy, dragged: false })
      }
      return onPlace(t, dr.file, d)
    }
    if (cancelled.current) {
      cancelled.current = false
      return
    }
    if (resizing.current) {
      const rz = resizing.current
      resizing.current = null
      if (rz.frame && drag) {
        // The frame's left / top edge was dragged: keep its new position.
        const all = Object.fromEntries(layout.map((a) => [a.file, { x: a.left, y: a.top }]))
        setDrag(null)
        onMoveFrames(all)
      }
      return
    }
    if (rotating.current || spacing.current) {
      rotating.current = null
      spacing.current = null
      return
    }
    const p = pointer.current
    pointer.current = null
    setPanning(false)
    if (nodeDragging) {
      setNodeDragging(false)
      setDropLine(null)
      setDropBox(null)
      layoutRef.current = null
      const d = dropRef.current
      dropRef.current = null
      dropAt.current = null
      const nodes = p?.nodes
      if (nodes && !nodes[0].absolute && d) {
        const first = nodes[0]
        const block = nodes.every((n) => n.file === first.file && n.parent === first.parent)
        if (block && d.file === first.file && d.target.parent === first.parent && !d.alt) {
          onReorder(first.file, nodes.map((n) => ({ selector: n.selector, tag: n.tag })), first.parent, d.index, d.target.items.length)
        } else {
          onMoveNodes(nodes.map((n) => ({ file: n.file, selector: n.selector })), { file: d.file, parent: d.target.parent, index: d.index }, d.alt)
        }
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
    if (!selectTool) return
    const a = p.label ? byFile.get(p.label) : undefined
    const target = a ? { file: a.file, artboard: a.name, node: null } : await resolveAt(e.clientX, e.clientY)
    if (p.shift) {
      if (target) onToggleSelect(target)
      return
    }
    onSelect(target)
  }

  const onPointerLeave = () => {
    if (!spacing.current) setZone('')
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
  /** The selected layer's box before rotation (world), drawn rotated with its handles. */
  const selNode = !multi ? selection?.node ?? null : null
  const selFrame = selection ? byFile.get(selection.file) : undefined
  const selOuter: Rect | null = selNode && selFrame ? { x: selFrame.left + selNode.box.x, y: selFrame.top + selNode.box.y, width: selNode.box.width, height: selNode.box.height } : selBox
  const selDeg = selNode?.rotation ?? 0
  const hoverNode = hover?.node ?? null
  const hoverFrame = hover ? byFile.get(hover.file) : undefined
  const hoverOuter: Rect | null = hoverNode && hoverFrame ? { x: hoverFrame.left + hoverNode.box.x, y: hoverFrame.top + hoverNode.box.y, width: hoverNode.box.width, height: hoverNode.box.height } : null

  // A new selection starts without spacing handles until the pointer is over its padding / gaps.
  const selZoneKey = selection?.node ? `${selection.file}|${selection.node.selector}|${selections.length}` : ''
  useEffect(() => setZone(''), [selZoneKey])

  // Children of the selected auto-layout container, for the gap handle.
  const selLayoutKey = selNode?.layout ? `${selection!.file}|${selNode.selector}` : null
  useEffect(() => {
    if (!selLayoutKey || !selection?.node) return setKids([])
    let alive = true
    const load = () => childLayout(selection.file, selection.node!.selector).then((l) => alive && l && setKids(l.items))
    load()
    const off = onFrameReady((f) => f === selection.file && load())
    return () => {
      alive = false
      off()
    }
  }, [selLayoutKey, selNode?.layout?.gap, selNode?.rect.width, selNode?.rect.height])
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

  /** Corner and edge resize handles, plus rotation grips outside the corners (layers only). */
  const resizeHandles = (deg: number, rotatable: boolean) => (
    <>
      {EDGE_HANDLES.map((h) => (
        <div
          key={h}
          className={`handle edge ${h}`}
          data-handle={h}
          style={{ ...(h === 'n' || h === 's' ? { height: 6 / z } : { width: 6 / z }), cursor: handleCursor(h, deg) }}
        />
      ))}
      {CORNER_HANDLES.map((h) => (
        <div key={h} className={`handle ${h}`} data-handle={h} style={{ ...grip(8, 8, z), borderWidth: 1.5, cursor: handleCursor(h, deg) }} />
      ))}
      {rotatable &&
        CORNER_HANDLES.map((h) => (
          <div key={`r${h}`} className={`rot-handle ${h}`} data-corner={h} title="Drag to rotate (⇧ 15° steps)" style={{ width: 16 / z, height: 16 / z, margin: `${2 / z}px`, cursor: rotateCursor(h, deg) }} />
        ))}
    </>
  )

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
    // Rotation grips sit just outside a single layer's corners: keep the pill clear of them.
    const grips = selections.length === 1 && !!selection?.node
    const gap = grips ? 24 : 8
    let pill = { x: clampX(Math.max(left, right - W)), y: top - 28 - gap }
    const label = ref.current?.querySelector<HTMLElement>(`.artboard-label[data-file="${CSS.escape(file)}"]`)?.getBoundingClientRect()
    if (host && label) {
      const l = { x1: label.left - host.left - 4, y1: label.top - host.top - 4, x2: label.right - host.left + 4, y2: label.bottom - host.top + 4 }
      const hits = pill.x < l.x2 && pill.x + W > l.x1 && pill.y < l.y2 && pill.y + 28 > l.y1
      if (hits || pill.y < 8) pill = { x: pill.x, y: bottom + gap }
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

  const cursor = panning || drag ? 'grabbing' : nodeDragging ? (dropBox?.copy ? 'copy' : 'move') : panMode ? 'grab' : tool === 'frame' || tool === 'pen' || tool === 'pencil' || (DRAW_TOOLS.includes(tool) && tool !== 'text') ? 'crosshair' : tool === 'text' ? 'text' : tool === 'comment' ? 'copy' : 'default'
  const gridTip = `Layout grids (${window.api.platform === 'darwin' ? '⌃G' : 'Ctrl+Shift+4'})`
  const askBox = selBox ?? groupBox
  const askFile = selection?.file

  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={`canvas${showRulers ? ' with-rulers' : ''}${narrow ? ' narrow' : ''}${holdCursor ? ' holding' : ''}`}
      style={{ cursor: holdCursor ?? cursor }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerLeave}
      onLostPointerCapture={() => setHoldCursor(null)}
      onContextMenu={async (e) => {
        e.preventDefault()
        if (!selectTool) return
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
        const files = [...e.dataTransfer.files]
        const hit = pick(e.clientX, e.clientY)
        if (!hit || !files.length) return
        // SVG files go in as inline SVG (editable shapes), unless they're too big to keep in a page.
        const isSvg = (f: File) => /\.svg$/i.test(f.name) && f.size <= SVG_INLINE_MAX
        const svgs = await Promise.all(files.filter(isSvg).map(async (f) => ({ name: f.name.replace(/\.svg$/i, ''), text: await f.text(), path: window.api.pathForFile(f) })))
        const paths = files.filter((f) => !isSvg(f)).map((f) => window.api.pathForFile(f)).filter(Boolean)
        onDropFiles(paths, svgs, hit.a.file, await hitTest(hit.a.file, hit.x, hit.y), hit.x, hit.y)
      }}
      onDoubleClick={async (e) => {
        if (vedit) return
        if (!selectTool || multi || !selection?.node || locked || (e.target as HTMLElement).closest('.handle, .ruler, .guide, .vpoint')) return
        const n = selection.node
        // A shape with points: edit them. An SVG (or group) with several shapes: select the one under the pointer.
        if (n.vectorEditable) return void startVectorEdit()
        if (n.tag === 'svg' || n.tag === 'g') {
          const hit = pick(e.clientX, e.clientY)
          const part = hit && hit.a.file === selection.file ? await vectorPartAt(hit.a.file, n.selector, hit.x, hit.y) : null
          if (part) onSelect({ ...selection, node: part })
          return
        }
        if (n.vectorPart) return
        onEditText()
      }}
    >
      <div className="world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${z})`, ['--z' as string]: z } as CSSProperties}>
        {layout.map((a) => {
          // A frame being dragged keeps its place in the layout and moves by a transform, like a
          // pan: changing left / top lays out its (cross-origin) iframe again on every move, which
          // made a heavy frame trail behind the pointer.
          const off = drag?.files.includes(a.file) ? drag : null
          return (
          <div
            key={a.file}
            className="artboard"
            style={{
              left: a.left - (off?.dx ?? 0),
              top: a.top - (off?.dy ?? 0),
              width: a.width,
              height: a.height,
              transform: off ? `translate3d(${off.dx}px, ${off.dy}px, 0)` : undefined,
              willChange: off ? 'transform' : undefined
            }}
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
          )
        })}

        {Object.entries(changeBoxes).flatMap(([file, boxes]) => {
          const a = byFile.get(file)
          if (!a) return []
          return boxes.map((b, i) => (
            <div key={`${file}#${i}`} className={`overlay change-mark ${b.kind} zb`} style={{ ...pos({ x: a.left + b.rect.x, y: a.top + b.rect.y, width: b.rect.width, height: b.rect.height }), ...zb(1.5) }} />
          ))
        })}
        {hoverBox && !(showLinks && onHotspot(hoverBox)) && (
          <div
            className="overlay hover zb"
            style={{ ...pos(hoverNode?.rotation && hoverOuter ? hoverOuter : hoverBox), ...zb(1.5), transform: hoverNode?.rotation ? `rotate(${hoverNode.rotation}deg)` : undefined }}
          />
        )}
        {dropBox && <div className="overlay drop-target zb" style={{ ...pos(dropBox.rect), ...zb(2) }} />}
        {dropLine && (
          <div
            className="drop-line"
            style={dropLine.w ? hline(dropLine.y + 1 / z, dropLine.x, dropLine.w, 2, z) : vline(dropLine.x + 1 / z, dropLine.y, dropLine.h, 2, z)}
          />
        )}
        {parentBox && !editingText && (
          <div className="overlay parent zb" style={{ ...pos(parentBox), ...zb(1) }} />
        )}
        {multi && !editingText &&
          allBoxes.map((b, i) => <div key={i} className="overlay selected member zb" style={{ ...pos(b), ...zb(1) }} />)}
        {groupBox && !editingText && (
          <div className="overlay selected group zb" style={{ ...pos(groupBox), ...zb(1.5) }}>
            {resizeHandles(0, false)}
            <div className="size-badge" style={{ transform: `translateX(-50%) scale(${1 / z})` }}>
              {round(groupBox.width)} × {round(groupBox.height)}
            </div>
          </div>
        )}
        {/* While its points are edited, a shape shows only its outline and points, not the box. */}
        {selOuter && !editingText && !vedit && (() => {
          const n = selNode
          const big = selOuter.width * z >= 48 && selOuter.height * z >= 48
          const quiet = !nodeDragging && !drag && !marquee
          const lay = n?.layout
          return (
            <div
              className={`overlay selected zb${locked ? ' locked' : ''}`}
              style={{ ...pos(selOuter), ...zb(1.5), transform: selDeg ? `rotate(${selDeg}deg)` : undefined }}
            >
              {!locked && (n?.vectorPart ? resizeHandles(0, false) : resizeHandles(selDeg, !!n))}
              {!locked && n && big && quiet && !n.isText && !n.vectorPart && !/^(img|svg|canvas|video|input)$/.test(n.tag) &&
                radiusCorners(styles?.inline ?? {}, styles?.computed ?? {}).map((c, i) => {
                  const inset = RADIUS_INSET / z + Math.min(c.value, Math.min(selOuter.width, selOuter.height) / 2)
                  const left = i === 0 || i === 3 ? inset : selOuter.width - inset
                  const top = i < 2 ? inset : selOuter.height - inset
                  return <div key={i} className="radius-handle" data-index={i} title="Drag to round the corners (⌥ one corner)" style={{ left, top, ...grip(8, 8, z), borderWidth: 1.5, cursor: handleCursor(RADIUS_CORNERS[i], selDeg) }} />
                })}
              {!locked && lay && big && quiet && n && (() => {
                const zone = padZone.split(',')
                const P = lay.padding
                const W = selOuter.width
                const H = selOuter.height
                // The padding area being pointed at, shaded, with its handle in the middle of the inner edge.
                const sides = [
                  { i: 0, band: { left: 0, top: 0, width: W, height: P[0] }, left: W / 2, top: P[0], h: false },
                  { i: 1, band: { left: W - P[1], top: 0, width: P[1], height: H }, left: W - P[1], top: H / 2, h: true },
                  { i: 2, band: { left: 0, top: H - P[2], width: W, height: P[2] }, left: W / 2, top: H - P[2], h: false },
                  { i: 3, band: { left: 0, top: 0, width: P[3], height: H }, left: P[3], top: H / 2, h: true }
                ].filter((p) => zone.includes(`p${p.i}`))
                const gj = /^g(\d+)$/.exec(padZone)?.[1]
                const gap = gj !== undefined ? gapBands(n, lay.direction)[Number(gj)] : undefined
                const row = lay.direction === 'row'
                return (
                  <>
                    {sides.map((p) => (
                      <div key={`b${p.i}`} className="spacing-band" style={p.band} />
                    ))}
                    {sides.map((p) => (
                      <div
                        key={p.i}
                        className={`pad-handle${p.h ? ' v' : ''}`}
                        data-index={p.i}
                        title={`Padding ${['top', 'right', 'bottom', 'left'][p.i]}: ${round(P[p.i])}`}
                        style={{ left: p.left, top: p.top, ...grip(p.h ? 4 : 18, p.h ? 18 : 4, z), cursor: handleCursor(p.h ? 'e' : 'n', selDeg) }}
                      />
                    ))}
                    {gap && (
                      <>
                        <div className="spacing-band" style={{ left: gap.x, top: gap.y, width: gap.width, height: gap.height }} />
                        <div
                          className={`gap-handle${row ? ' v' : ''}`}
                          data-index={0}
                          title={`Gap: ${round(lay.gap)}`}
                          style={{ left: gap.x + gap.width / 2, top: gap.y + gap.height / 2, ...grip(row ? 4 : 18, row ? 18 : 4, z), cursor: handleCursor(row ? 'e' : 'n', selDeg) }}
                        />
                      </>
                    )}
                  </>
                )
              })()}
              <div className="size-badge" style={{ transform: `translateX(-50%) scale(${1 / z})${selDeg ? ` rotate(${-selDeg}deg)` : ''}` }}>
                {locked && <Icon name="lock" size={10} strokeWidth={2} />}
                {/* A shape inside an SVG has no Fit / Fill sizing: just its size. */}
                {sizeLabel(selOuter.width, n?.vectorPart ? undefined : n?.sizing.width)} ×{' '}
                {sizeLabel(selOuter.height, n?.vectorPart ? undefined : n?.sizing.height)}
                {selDeg ? ` · ${selDeg}°` : ''}
              </div>
            </div>
          )
        })()}
        {tip && (
          <div className="value-tip" style={{ left: tip.x, top: tip.y, transform: `translate(14px, 14px) scale(${1 / z})` }}>
            {tip.text}
          </div>
        )}
        {lines.map((l, i) => (
          <div
            key={`s${i}`}
            className="snap-line"
            style={
              l.axis === 'x'
                ? vline(l.pos, l.from, l.to - l.from, 1, z)
                : hline(l.pos, l.from, l.to - l.from, 1, z)
            }
          />
        ))}
        {measures.map((m, i) => (
          <div key={`m${i}`}>
            <div
              className="measure-line"
              style={
                m.x1 === m.x2
                  ? vline(m.x1, m.y1, m.y2 - m.y1, 1, z)
                  : hline(m.y1, m.x1, m.x2 - m.x1, 1, z)
              }
            />
            <div className="measure-label" style={{ left: (m.x1 + m.x2) / 2, top: (m.y1 + m.y2) / 2, transform: `translate(-50%, -50%) scale(${1 / z})` }}>
              {round(m.label)}
            </div>
          </div>
        ))}
        {marquee && <div className="marquee zb" style={{ ...pos(marquee), ...zb(1) }} />}
        {drawn &&
          (() => {
            const a = byFile.get(drawn.file)
            if (!a) return null
            const box = { x: a.left + drawn.x, y: a.top + drawn.y, width: drawn.width, height: drawn.height }
            if (tool === 'line' || tool === 'arrow')
              return <div className="draw-line" style={{ left: box.x, top: box.y + box.height / 2 - 1 / z, width: box.width, height: 2 / z, rotate: `${drawn.angle}deg` }} />
            if (tool === 'polygon' || tool === 'star')
              // Drawn at screen size and scaled back by 1 / zoom (like zb()), so the outline is
              // 1.5 screen px at any zoom; non-scaling-stroke undoes the viewBox stretch.
              return (
                <svg
                  className="draw-shape"
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  style={{ left: box.x, top: box.y, width: box.width * z, height: box.height * z, transform: `scale(${1 / z})` }}
                >
                  <polygon points={tool === 'star' ? starPoints(STAR_POINTS, STAR_RATIO) : polygonPoints(POLYGON_SIDES)} vectorEffect="non-scaling-stroke" />
                </svg>
              )
            return <div className="draw-preview zb" style={{ ...pos(box), ...zb(1.5), borderRadius: tool === 'ellipse' ? '50%' : undefined }} />
          })()}
        {pen &&
          (() => {
            const a = byFile.get(pen.file)
            if (!a) return null
            const W = (p: Pt) => ({ x: p.x + a.left, y: p.y + a.top })
            const segs = (translateShape({ kind: 'path', segs: penSegs(pen.pts, false) }, a.left, a.top) as { segs: Seg[] }).segs
            const last = pen.pts[pen.pts.length - 1]
            const first = pen.cont ? apply(pen.cont.m, pen.cont.start) : pen.pts[0].p
            const c = pen.cursor
            const closing = !!c && (pen.cont ? true : pen.pts.length >= 2) && Math.hypot(c.x - first.x, c.y - first.y) * z <= 8
            // The path being continued, drawn as it is.
            const contD = pen.cont && serializePath((pen.cont.shape as { segs: Seg[] }).segs)
            const contM = pen.cont && [pen.cont.m[0], pen.cont.m[1], pen.cont.m[2], pen.cont.m[3], pen.cont.m[4] + a.left, pen.cont.m[5] + a.top]
            const to = c && (closing ? first : c)
            // The next segment follows the pointer (a curve when the last point has a handle).
            const rubber = to && !penDrag.current ? (last.hout ? `M${W(last.p).x} ${W(last.p).y}C${W(last.hout).x} ${W(last.hout).y} ${W(to).x} ${W(to).y} ${W(to).x} ${W(to).y}` : `M${W(last.p).x} ${W(last.p).y}L${W(to).x} ${W(to).y}`) : null
            const shown = penDrag.current ? pen.pts[penDrag.current.i] : last
            const handles = [shown.hin, shown.hout].filter((h): h is Pt => !!h)
            return (
              <>
                <svg className="vector-edit" width={1} height={1}>
                  {contD && contM && <path d={contD} transform={`matrix(${contM.join(' ')})`} vectorEffect="non-scaling-stroke" strokeWidth={1.5} />}
                  <path d={serializePath(segs)} strokeWidth={1.5 / z} />
                  {rubber && <path d={rubber} strokeWidth={1 / z} opacity={0.6} />}
                  {handles.map((h, k) => (
                    <line key={k} x1={W(shown.p).x} y1={W(shown.p).y} x2={W(h).x} y2={W(h).y} strokeWidth={1 / z} />
                  ))}
                </svg>
                {handles.map((h, k) => (
                  <div key={`h${k}`} className="vpoint control pen" style={{ left: W(h).x, top: W(h).y, ...grip(7, 7, z) }} />
                ))}
                {pen.cont && <div className={`vpoint pen${closing ? ' on' : ''}`} style={{ left: W(first).x, top: W(first).y, ...grip(8, 8, z) }} />}
                {pen.pts.map((p, k) => (
                  <div key={k} className={`vpoint pen${(k === 0 && closing && !pen.cont) || p === last ? ' on' : ''}`} style={{ left: W(p.p).x, top: W(p.p).y, ...grip(8, 8, z) }} />
                ))}
              </>
            )
          })()}
        {pencil &&
          (() => {
            const a = byFile.get(pencil.file)
            if (!a) return null
            return (
              <svg className="vector-edit" width={1} height={1}>
                <path d={`M${pencil.pts.map((p) => `${p.x + a.left} ${p.y + a.top}`).join('L')}`} strokeWidth={1.5 / z} strokeLinejoin="round" strokeLinecap="round" />
              </svg>
            )
          })()}
        {vedit &&
          (() => {
            const a = byFile.get(vedit.file)
            if (!a) return null
            const M = [vedit.m[0], vedit.m[1], vedit.m[2], vedit.m[3], vedit.m[4] + a.left, vedit.m[5] + a.top]
            const pts = pointsOf(vedit.shape)
            const at = (p: { x: number; y: number }) => apply(M, p)
            const s = vedit.shape
            const d = s.kind === 'path' ? attrsOf(s).d : s.kind === 'line' ? `M${s.a.x} ${s.a.y}L${s.b.x} ${s.b.y}` : `M${s.pts.map((p) => `${p.x} ${p.y}`).join('L')}${s.closed ? 'Z' : ''}`
            return (
              <>
                <svg className="vector-edit" width={1} height={1}>
                  <path d={d} transform={`matrix(${M.join(' ')})`} vectorEffect="non-scaling-stroke" strokeWidth={1.5 / z} />
                  {pts
                    .filter((p) => p.control && p.anchor)
                    .map((p) => {
                      const q = at(p)
                      const r = at(p.anchor!)
                      return <line key={`l${p.key}`} x1={q.x} y1={q.y} x2={r.x} y2={r.y} strokeWidth={1 / z} />
                    })}
                </svg>
                {vghost && <div className="vpoint ghost" style={{ left: vghost.x, top: vghost.y, ...grip(7, 7, z) }} />}
                {pts.map((p) => {
                  const q = at(p)
                  return (
                    <div
                      key={p.key}
                      data-vkey={p.key}
                      className={`vpoint${p.control ? ' control' : ''}${vedit.sel === p.key || vedit.join === p.key ? ' on' : ''}`}
                      style={{ left: q.x, top: q.y, ...grip(p.control ? 7 : 8, p.control ? 7 : 8, z) }}
                    />
                  )
                })}
              </>
            )
          })()}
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
              {t && <div className="link-target zb" style={{ ...pos({ x: t.left, y: t.top, width: t.width, height: t.height }), ...zb(2) }} />}
              {linkDrag && (
                <svg className="link-arrows" style={{ overflow: 'visible', position: 'absolute', left: 0, top: 0, width: 1, height: 1 }}>
                  <path d={`M ${hx} ${hy} L ${linkDrag.x} ${linkDrag.y}`} stroke="#0d99ff" strokeWidth={2 / z} strokeDasharray={`${6 / z} ${4 / z}`} fill="none" />
                  <circle cx={linkDrag.x} cy={linkDrag.y} r={4 / z} fill="#0d99ff" />
                </svg>
              )}
              <div
                className="link-handle"
                title="Drag onto a frame to link this layer"
                style={{ left: hx, top: hy, ...grip(14, 14, z), transform: 'none', borderWidth: 2 }}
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

      {askBox && askFile && selection && selectTool && !editingText && !nodeDragging && !panning && !marquee && (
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
          className={`link-hot zb${i.key === active ? ' on' : active ? ' dim' : ''}`}
          style={{ ...pos({ x: i.hot.x - pad, y: i.hot.y - pad, width: i.hot.width + pad * 2, height: i.hot.height + pad * 2 }), ...zb(i.key === active ? 1.5 : 1, 4), borderRadius: 4 / zoom }}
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
