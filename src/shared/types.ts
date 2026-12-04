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
  /** Changes whenever the file or tokens.css changes; used to reload the iframe. */
  version: string
  /** Layout grid from <meta name="layout-grid">, if the frame has one */
  grid?: LayoutGrid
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
  /** Folder name under design/ ('' = files directly in design/) */
  id: string
  name: string
}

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
  parentRect: Rect | null
  sizing: { width: SizeMode; height: SizeMode }
  /** Text layer (text with only inline children) */
  isText: boolean
  /** position: absolute/fixed (moves freely instead of reordering) */
  absolute: boolean
  /** The layer or one of its ancestors has data-locked (can't be picked or moved on the canvas) */
  locked: boolean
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
