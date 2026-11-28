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
}

export interface ProjectStatus {
  hasDesignDir: boolean
  hasTokens: boolean
  /** CLAUDE.md and AGENTS.md both contain the driftcanvas rules block */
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
}

export interface LayerNode {
  selector: string
  name: string
  tag: string
  /** Text layer (text with only inline children) */
  text: boolean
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
