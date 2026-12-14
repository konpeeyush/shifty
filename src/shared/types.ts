export interface Project {
  root: string
  name: string
}

export interface Artboard {
  /** Path relative to the project root, e.g. "design/home.html" */
  file: string
  name: string
  width: number
  height: number
  /** "<file mtime>-<tokens.css mtime>". The canvas keeps a frame's loaded version and patches changes in place; a new version in the iframe src reloads it. */
  version: string
  /** Layout grid from <meta name="layout-grid">, if the frame has one */
  grid?: LayoutGrid
  /** Prototype flow that starts at this frame, from <meta name="flow-start" content="Onboarding"> */
  flow?: string
}

/**
 * Figma-style layout grid of a frame, stored in the frame file as
 * <meta name="layout-grid" content="columns: 12; gutter: 24; margin: 80; rows: 0; row-gutter: 0">.
 */
export interface LayoutGrid {
  columns: number
  gutter: number
  margin: number
  rows: number  
  rowGutter: number
}

/** Ruler guides of one page, in canvas (world) coordinates. */
export interface Guides {
  x: number[]
  y: number[]
}

export interface ProjectStatus {
  hasDesignDir: boolean
  hasTokens: boolean
  /** CLAUDE.md and AGENTS.md both contain the Shifty rules block */
  hasRules: boolean
  /** ...and the block matches this version of the app */
  rulesCurrent: boolean
}

export interface Page {
  /** Folder name under design/ ('' = files directly in design/; COMPONENTS_PAGE = components/) */
  id: string
  name: string
}

/** Page id of the Components page: the main components in components/*.html, edited like frames. */
export const COMPONENTS_PAGE = '@components'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** An element inside an artboard, as reported by the in-frame inspector script. */
export interface NodeInfo {
  /** CSS selector from <body>, e.g. "body > div:nth-child(1) > div:nth-child(2)" */
  selector: string
  /** Human path of layer names, e.g. "Page / Hero / Open a project" */
  path: string
  name: string
  tag: string
  rect: Rect
  html: string
  childCount: number
  /** A shape inside an inline SVG (path, circle, group…): its own layer, edited as a vector */
  vectorPart?: boolean
  /** Its points can be edited on the canvas (a path / polygon / line, or an SVG with exactly one) */
  vectorEditable?: boolean
  parentRect: Rect | null
  sizing: { width: SizeMode; height: SizeMode }
  /** Text layer (text with only inline children) */
  isText: boolean
  /** The parent lays its children out with flex or grid (else a drag moves the layer freely) */
  parentAuto: boolean
  /** The parent (not body) is position: static, so it isn't the containing block of an absolute child */
  parentStatic: boolean
  /** position: absolute/fixed (moves freely instead of reordering) */
  absolute: boolean
  /** The layer or one of its ancestors has data-locked (can't be picked or moved on the canvas) */
  locked: boolean
  /** Nearest component instance this layer belongs to (the layer itself or an ancestor with data-component) */
  instance?: { name: string; selector: string } | null
  /** Prototype interaction (data-link and friends) */
  link?: Interaction | null
  /** Stays put while the frame scrolls in Present (data-fixed) */
  fixed?: 'top' | 'bottom' | null
  /** Rotation in degrees (the `rotate` property); 0 when none */
  rotation: number
  /** The layer's box before its rotation (same as rect when not rotated) */
  box: Rect
  /** An absolute layer positioned from the right / bottom edge keeps that anchoring when moved */
  anchors: { right: boolean; bottom: boolean }
  /** Auto layout of this layer's children (flex container): padding per side and gap along the axis */
  /** Flex containers only. spread: justify-content spaces the children out, so the gap is not what sets the space. */
  layout: { direction: 'row' | 'column'; padding: [number, number, number, number]; gap: number; spread?: boolean } | null
}

/** Where a dragged layer would land for a point in a frame (see the inspector script's dropTarget). */
export interface DropTarget {
  /** The container that would receive it ('body' for the frame itself) */
  parent: string
  rect: Rect
  /** The container lays its children out with flex (a drop line shows the position) */
  flex: boolean
  direction: 'row' | 'column'
  items: { selector: string; rect: Rect }[]
  /** Where left / top of an absolute child are measured from (frame coordinates) */
  cb: { x: number; y: number }
}

/**
 * Prototype interaction of a layer (#9, #24), stored as data-* attributes so the agent can write them:
 * data-link (frame path, "back", "close" or a URL), data-trigger, data-delay, data-open="overlay",
 * data-position, data-transition, data-direction, data-duration, data-easing.
 */
export interface Interaction {
  to: string
  trigger: Trigger
  /** ms, for trigger "delay" */
  delay: number
  /** Open the target as an overlay on top of the current frame */
  overlay: boolean
  position: OverlayPosition
  transition: Transition
  /** Where the new screen comes from (push, move in) */
  direction: Direction
  duration: number
  easing: Easing
}
export type Trigger = 'click' | 'hover' | 'press' | 'delay'
export type Transition = 'instant' | 'dissolve' | 'push' | 'move-in' | 'smart'
export type Direction = 'right' | 'left' | 'bottom' | 'top'
export type Easing = 'ease-out' | 'ease-in-out' | 'ease-in' | 'linear' | 'spring'
export type OverlayPosition = 'center' | 'bottom' | 'top' | 'left' | 'right'
export const TRIGGERS: Trigger[] = ['click', 'hover', 'press', 'delay']
export const TRANSITIONS: Transition[] = ['instant', 'dissolve', 'push', 'move-in', 'smart']
export const DIRECTIONS: Direction[] = ['right', 'left', 'bottom', 'top']
export const EASINGS: Easing[] = ['ease-out', 'ease-in-out', 'ease-in', 'linear', 'spring']
export const OVERLAY_POSITIONS: OverlayPosition[] = ['center', 'bottom', 'top', 'left', 'right']
export const DEFAULT_DURATION = 300

/** Reads an interaction from a layer's data-* attributes (also used by the canvas script's copy). */
export function interactionOf(get: (name: string) => string | null | undefined): Interaction | null {
  const to = get('data-link')
  if (!to) return null
  const pick = <T extends string>(v: string | null | undefined, all: readonly T[], d: T) => (all.includes(v as T) ? (v as T) : d)
  // "slide" (the first version) is a push from the right.
  const tr = get('data-transition')
  return {
    to,
    trigger: pick(get('data-trigger'), TRIGGERS, 'click'),
    delay: Math.max(0, Number(get('data-delay')) || 800),
    overlay: get('data-open') === 'overlay',
    position: pick(get('data-position'), OVERLAY_POSITIONS, 'center'),
    transition: tr === 'slide' ? 'push' : pick(tr, TRANSITIONS, 'instant'),
    direction: pick(get('data-direction'), DIRECTIONS, 'right'),
    duration: Math.max(0, Number(get('data-duration')) || DEFAULT_DURATION),
    easing: pick(get('data-easing'), EASINGS, 'ease-out')
  }
}

/** A layer with a prototype link, as measured in its frame. */
export interface LinkInfo {
  selector: string
  rect: Rect
  to: string
  transition: Transition
  trigger: Trigger
  delay: number
  overlay: boolean
}

/** A component in components/<name>.html */
export interface ComponentInfo {
  /** File name without .html; what data-component refers to */
  name: string
  /** Display name (the file's <title>) */
  title: string
  file: string
  width: number
  height: number
  version: string
  /** Frames (and other components) that use it */
  instances: number
}

/** A review comment pinned to a layer (or a whole frame), stored in .canvas/comments.json. */
export interface Comment {
  id: string
  file: string
  /** null = the whole frame */
  selector: string | null
  /** Layer path and a text snippet, used to find the layer again after it moved */
  path?: string
  snippet?: string
  /** Pin position inside the layer (0–1 of its width / height) */
  fx: number
  fy: number
  body: string
  createdAt: number
  resolved: boolean
  /** Last time it was sent to the agent */
  sentAt?: number
  /** GitHub-linked projects: the issue this comment is (comments become issues) */
  issue?: { number: number; url: string; updatedAt?: number }
  /** Who wrote it (GitHub account) */
  author?: { login: string; avatarUrl?: string }
  /** Replies (issue comments), oldest first */
  replies?: CommentReply[]
  /** Kept on this computer by choice: not shared as an issue */
  local?: boolean
  /** Couldn't be posted to GitHub yet; tried again on the next sync */
  pending?: boolean
  /** Edited or resolved here but not yet on its issue: sent on the next sync, and kept over GitHub's copy until then */
  unsent?: boolean
}

export interface CommentReply {
  id: number
  author: string
  avatarUrl?: string
  body: string
  createdAt: number
}

/** Comments ↔ GitHub Issues, for the Comments panel. */
export interface CommentsSyncState {
  /** owner/name when the project is a GitHub repo and someone is signed in */
  repo: string | null
  /** Comments only on this computer (not shared, not kept local by choice) */
  unshared: number
  syncing: boolean
  lastSync?: number
  error?: string
}

/** A version-history snapshot (.canvas/history/<id>.json). */
export interface Snapshot {
  id: string
  at: number
  /** Set when the user names it ("before redesign"); named snapshots are never pruned */
  name?: string
  reason: 'opened' | 'edits' | 'agent' | 'before-agent' | 'manual' | 'before-restore'
  /** Files changed compared with the previous snapshot */
  changed: { file: string; kind: 'added' | 'removed' | 'modified' }[]
  fileCount: number
}

/** A starter template offered by New project. */
export interface TemplateInfo {
  id: string
  name: string
  description: string
  /** Its frames, for the live preview (served as canvas://template/<id>/…) */
  frames: { file: string; name: string; width: number; height: number }[]
}

export type SizeMode = 'fixed' | 'fit' | 'fill'

export interface LayerNode {
  selector: string
  name: string
  tag: string
  /** display: none (shown dimmed in the Layers panel) */
  hidden: boolean
  /** Text layer (text with only inline children) */
  text: boolean
  /** Has its own data-locked attribute */
  locked: boolean
  /** Component instance root (its data-component name) */
  component?: string
  /** Auto layout (flex) direction, for the row's icon */
  layout?: 'row' | 'column'
  /** position: absolute */
  absolute?: boolean
  /** position: fixed or sticky */
  fixed?: boolean
  /** Clips its content (overflow other than visible) */
  clipped?: boolean
  /** Prototype link (data-link) */
  link?: boolean
  /** Has a shader fill */
  shader?: boolean
  /** A named text layer's text (for search) */
  content?: string
  children: LayerNode[]
}

export interface Selection {
  file: string
  artboard: string
  /** null = the whole artboard */
  node: NodeInfo | null
}

export interface FramePreset {
  name: string
  width: number
  height: number
}

export const FRAME_PRESETS: FramePreset[] = [
  { name: 'Desktop', width: 1440, height: 1024 },
  { name: 'Laptop', width: 1280, height: 832 },
  { name: 'Tablet', width: 834, height: 1194 },
  { name: 'iPhone', width: 393, height: 852 },
  { name: 'Android', width: 360, height: 800 }
]

/** In-app edits, applied to the source file by the main process (src/main/edits.ts). */
export type EditOp =
  | { kind: 'style'; selector: string; changes: Record<string, string | null> }
  | { kind: 'text'; selector: string; html: string }
  | { kind: 'attr'; selector: string; name: string; value: string | null }
  | { kind: 'remove'; selector: string }
  | { kind: 'duplicate'; selector: string }
  | { kind: 'size'; width: number; height: number }
  | { kind: 'title'; title: string }
  | { kind: 'insertAfter'; selector: string; html: string }
  | { kind: 'append'; selector: string; html: string }
  | { kind: 'replace'; selector: string; html: string }
  | { kind: 'wrap'; selector: string }
  | { kind: 'unwrap'; selector: string }
  | { kind: 'move'; selector: string; to: 'front' | 'back' | 'forward' | 'backward' }
  /** Move to child number `index` (0-based, not counting itself) of `parent` */
  | { kind: 'moveTo'; selector: string; parent: string; index: number }
  /** Insert `html` as child number `index` (0-based) of `parent` */
  | { kind: 'insertAt'; parent: string; index: number; html: string }
  /** Sets (or removes, with null) <meta name="…" content="…"> in <head> */
  | { kind: 'meta'; name: string; content: string | null }
  /** Makes sure <head> loads `<script src defer>` (e.g. the shader runtime) */
  | { kind: 'script'; src: string }
  /** Changes the element's tag (e.g. div → button), keeping attributes and content */
  | { kind: 'retag'; selector: string; tag: string }

/** A layer moved (or copied) from one frame file into another, as one undo step. */
export interface MoveAcross {
  from: string
  selector: string
  to: string
  parent: string
  index: number
  /** Leave the original in place (⌥-drag) */
  copy?: boolean
}

/** A container's children as laid out in the frame (for drop positions). */
export interface ChildLayout {
  direction: 'row' | 'column'
  items: { selector: string; rect: Rect }[]
}

export interface Token {
  name: string
  value: string
}

/** Styles of the selected element, as read by the inspector script. */
export interface VectorPaint {
  selector: string
  /** Computed paint ('none' when not painted) */
  fill: string
  stroke: string
  strokeWidth: number
  /** As written on the shape (style or attribute), '' when inherited */
  ownFill: string
  ownStroke: string
  ownStrokeWidth: string
  /** Computed stroke-linecap / stroke-linejoin, dash pattern ('' when solid) and dash offset */
  linecap: string
  linejoin: string
  dasharray: string
  dashoffset: number
  /** The gradient the fill points at (url(#id)), when it is one */
  gradient?: SvgGradient
}

/** A <linearGradient> / <radialGradient> a shape is filled with. */
export interface SvgGradient {
  id: string
  selector: string
  kind: 'linear' | 'radial'
  /** gradientUnits="userSpaceOnUse" (coordinates in the drawing's units, not the shape's box) */
  userSpace: boolean
  x1: number
  y1: number
  x2: number
  y2: number
  cx: number
  cy: number
  r: number
  /** at: 0–100 */
  stops: { at: number; color: string; opacity: number }[]
  /** Elements in the document that use it */
  uses: number
  /** The <defs> holding only this gradient, if so */
  defs?: string
}

/** An <svg>'s viewBox, preserveAspectRatio and the box of what it draws (its units). */
export interface SvgInfo {
  viewBox: string | null
  par: string | null
  bbox: { x: number; y: number; width: number; height: number } | null
}

/** A shape's geometry for point editing (see vectorGeom in the inspector script). */
export interface VectorGeom {
  selector: string
  tag: string
  /** Shape units → frame document coordinates, as [a, b, c, d, e, f] */
  m: number[]
  /** The parent's matrix (a move of a circle / group is a translate in the parent's units) */
  pm: number[]
  transform: string
  d?: string
  points?: string
  line?: [number, number, number, number]
}

/** How a shape is painted (computed), for the outline Flatten and the path operations write. */
export interface VectorItemPaint {
  fill: string
  fillOpacity: string
  fillRule: string
  stroke: string
  /** In the shape's own units */
  strokeWidth: number
  strokeOpacity: string
  linecap: string
  linejoin: string
  dasharray: string
  opacity: string
  nonScaling: boolean
}

/** One shape of a selected layer: its outline in its own units and its matrix to the page. */
export interface VectorItem {
  selector: string
  /** The shape's tag, or 'div' for a drawn rectangle / ellipse / line */
  tag: string
  d: string
  /** Shape units → frame document coordinates */
  m: number[]
  /** The parent's matrix (shapes inside an SVG) */
  pm?: number[]
  paint: VectorItemPaint
  /** The shape's attributes (shapes inside an SVG) */
  attrs?: Record<string, string>
  /** Document order */
  order: number
}

/** A selected layer as outlines: an SVG (or shapes in it) or a drawn CSS shape. */
export interface VectorItems {
  kind: 'svg' | 'box'
  /** The whole layer was selected (not just some shapes inside it) */
  whole: boolean
  /** The layer's selector (the outermost <svg>, or the CSS shape) */
  root: string
  layer: { selector: string; rect: Rect; absolute: boolean; order: number; origin: { x: number; y: number } | null }
  rootData: { shape: string | null }
  items: VectorItem[]
}

export interface NodeStyles {
  /** Authored inline declarations (may contain var(--token)) */
  inline: Record<string, string>
  /** Computed values for the properties the inspector panel shows */
  computed: Record<string, string>
  /** Parent's computed display/direction, for Fill/Fit sizing and alignment */
  parent: { display: string; flexDirection: string; rect: Rect | null }
  isText: boolean
  /** Distinct visible colors used in this element and its descendants */
  colors: string[]
  /** data-* attributes of the element (shader settings live here) */
  data: Record<string, string>
  /** Selector of a direct child <canvas data-shader> (the element's shader fill), if any */
  shaderChild: string | null
  /** Element attributes the inspector edits (href, src, alt, title, placeholder, type, aria-label…) */
  attrs: Record<string, string>
  /** An SVG or a shape in one: the paint of each shape it draws (Fill / Stroke change these) */
  vector?: VectorPaint[]
  /** An <svg>: its viewBox and what it draws */
  svg?: SvgInfo
  /** Multi-selection: style properties (computed or authored) whose values differ between the layers */
  mixed?: string[]
}

/** A project shown on the Home screen (from the recents list in settings). */
export interface RecentProject {
  /** Host for its preview URLs: canvas://<host>/design/… */
  host: string
  root: string
  name: string
  exists: boolean
  openedAt: number
  /** Newest mtime of its design files / tokens.css (0 if none) */
  editedAt: number
  pageCount: number
  frameCount: number
  /** Up to 8 frames of its first page, with saved canvas positions when present */
  frames: { file: string; name: string; width: number; height: number; x?: number; y?: number; version: string }[]
}

export type TokenGroup = 'color' | 'radius' | 'space' | 'font' | 'fontSize' | 'shadow' | 'other'

/** A CSS variable from tokens.css: light value from :root, dark from [data-theme="dark"]. */
export interface DesignToken {
  name: string
  value: string
  dark?: string
  /** only defined in the dark block */
  darkOnly?: boolean
  group: TokenGroup
}

/** An inspiration reference in references/ (image) or references.json (link). */
export interface Reference {
  id: string
  type: 'image' | 'link'
  /** project-relative path for images, e.g. references/hero.png */
  file?: string
  url?: string
  title: string
  note: string
  addedAt: number
}

/** Auto-update progress, sent from main to the renderer. */
export type UpdateState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'latest' }
  /** A newer version exists but must be downloaded by hand (macOS app that can't be replaced in place, or its download failed). */
  | { status: 'available'; version: string }
  | { status: 'downloading'; version: string; percent?: number }
  /** Downloaded; installs on restart. */
  | { status: 'ready'; version: string }
  | { status: 'error'; message: string }

export type ExportFormat = 'png' | 'jpg' | 'svg' | 'pdf' | 'html'

/** What to export: a frame (selector null) or one layer of it. */
export interface ExportJob {
  file: string
  selector: string | null
  format: ExportFormat
  scale: number
}

// ---------- GitHub + source control ----------

export interface GitHubUser {
  login: string
  name: string | null
  avatarUrl: string
  /** Commit email: the account's private noreply address, so commits don't expose a real one. */
  email: string
  /** Where the token came from: Shifty's own sign-in or the GitHub CLI */
  source: 'app' | 'gh'
}

export interface DeviceCode {
  userCode: string
  verificationUri: string
  deviceCode: string
  interval: number
  expiresIn: number
}

export interface RepoInfo {
  fullName: string
  private: boolean
  cloneUrl: string
  htmlUrl: string
  defaultBranch: string
  description: string | null
  /** Last push, ms */
  updatedAt: number
}

export type ChangeKind = 'added' | 'modified' | 'deleted'
export interface GitChange {
  path: string
  kind: ChangeKind
}
export interface GitCommit {
  oid: string
  message: string
  author: string
  email?: string
  /** GitHub picture of the author, when known */
  avatarUrl?: string
  time: number
}
export interface GitState {
  /** 'none': not a repo; 'outer': the folder is inside another repo (shown, not managed) */
  repo: 'none' | 'outer' | 'own'
  outerRoot?: string
  branch?: string
  remoteUrl?: string
  /** owner/name when the remote is on github.com */
  github?: string
  hasCommits?: boolean
  changes: GitChange[]
  /** Commits not yet on GitHub / on GitHub but not here (as of the last fetch) */
  ahead: number
  behind: number
}
export type SyncResult = { pulled: number; pushed: number } | { conflict: MergeSession }

/** One layer that changed between two versions of a design file (Changes, Compare, pull requests). */
export interface LayerChange {
  kind: 'added' | 'removed' | 'changed'
  name: string
  /** Layer names from the frame down to this layer */
  path: string[]
  /** Where it is: in the newer version ('after'), or for a removed layer in the older one */
  selector: string
  side: 'before' | 'after'
  /** A changed layer's selector in the older version */
  from?: string
  id: string | null
  /** Changed properties: style properties, attributes, and name / text / shape / moved / order / size / settings */
  details: { prop: string; before: string | null; after: string | null }[]
}

/** A file's per-layer changes (design files) or just that it changed (anything else). */
export interface FileChanges {
  path: string
  kind: ChangeKind
  /** Frame or component name, for design files */
  name?: string
  layers: LayerChange[]
}

/** A conflict in a merge: both sides changed the same layer, value or file. */
export interface MergeConflict {
  /** Unique in the session: "<file>#<key>" */
  id: string
  file: string
  kind: 'props' | 'deleted-by-them' | 'deleted-by-us' | 'move' | 'file' | 'value'
  /** What it is about: a layer name, a token, a key path or the file */
  title: string
  path: string[]
  /** For layers: data-mid of the layer in the previews (canvas://merge/…) */
  mark?: string
  /** props: each property both changed (or 'content' / 'text'); others have none */
  props: { prop: string; base: string | null; ours: string | null; theirs: string | null }[]
}

/** 'ours' | 'theirs' for the whole conflict, or per property */
export type MergeChoice = 'ours' | 'theirs' | Record<string, 'ours' | 'theirs'>

/** A Sync that stopped on conflicts: resolved on the canvas, then finished (or cancelled). */
export interface MergeSession {
  branch: string
  ours: string
  theirs: string
  /** Files changed on both sides (merged by layer); conflicts point into them */
  files: { path: string; name?: string; conflicts: number; size?: { width: number; height: number } }[]
  conflicts: MergeConflict[]
  choices: Record<string, MergeChoice>
}

/** Two branches compared (Compare view, pull requests) */
export interface CompareResult {
  from: { name: string; oid: string }
  to: { name: string; oid: string }
  files: FileChanges[]
}

export interface PullRequestInfo {
  number: number
  title: string
  url: string
  state: 'open' | 'closed' | 'merged'
  draft: boolean
  base: string
  head: string
  author: string
  avatarUrl?: string
  /** Latest review per reviewer */
  reviews: { login: string; avatarUrl: string; state: 'approved' | 'changes' | 'commented' | 'pending' }[]
  /** Combined CI state of the head commit, when there are checks */
  checks?: 'success' | 'failure' | 'pending'
  comments: number
  updatedAt: number
}

export interface PreviewInfo {
  /** The view-only site (GitHub Pages), e.g. https://owner.github.io/repo/ */
  url: string
  /** When it was last published (ms), from which branch, and the saved version it shows (short id) */
  publishedAt?: number
  branch?: string
  commit?: string
  /** GitHub's build: the site shows the new version once it's built */
  status?: 'built' | 'building' | 'errored' | null
}
