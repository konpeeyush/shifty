import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  COMPONENTS_PAGE,
  FRAME_PRESETS,
  type Comment,
  type ComponentInfo,
  type Artboard,
  type FramePreset,
  type Page,
  type Project,
  type Rect,
  type ProjectStatus,
  type Selection,
  type NodeInfo,
  type ExportFormat,
  type CommentsSyncState
} from '../shared/types'
import { childLayout, dropTarget, formatText, framePins, onFrameReady, parentSelector, queryNode, refreshFrame, setFramesAnimate, setFramesHidden, vectorRoot } from './bridge'
import { Canvas, type Drawn } from './Canvas'
import { LayersPanel } from './LayersPanel'
import { Sidebar } from './Sidebar'
import { Toolbar, type Tool } from './Toolbar'
import { Inspector } from './Inspector'
import { useEditing, type AlignKind } from './useEditing'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { Home } from './Home'
import { DesignNav, DesignView, type DesignSection } from './DesignView'
import { ThemeList, type ThemeMode } from './Theme'
import { SourceControl } from './SourceControl'
import { AccountButton, GitHubAccountDialogs } from './GitHubAccount'
import { setFrameTheme } from './bridge'
import { booleanOps, flattenOps, outlineStrokeOps, replaceWithPathOps } from './vectorOps'
import type { BooleanOp } from './pathOps'
import type { Seg } from './vector'
import { Icon } from './icons'
import { ConfirmDialog } from './controls'
import { UpdateNotice } from './UpdateNotice'
import mark from './assets/mark.svg?raw'
import { StarButton } from './StarButton'
import { SupportDialog } from './SupportDialog'
import { agentInfo, useAgentTarget } from './agents'
import { WhatsNewButton, WhatsNewDialog, whatsNewUnseen } from './WhatsNew'
import { useFrameAgents } from './agentActivity'
import { placeAt, isContainer, indexFromPoint } from './placement'
import { pathHtml, shapeHtml, type ShapeKind } from '../shared/shapes'
import { looksLikeSvg, svgToLayers } from './svgImport'
import { AssetsPanel } from './AssetsPanel'
import { parentSelector as parentOf } from './bridge'
import { Present } from './Present'
import { CommentComposer, CommentThread, CommentsPanel, layerLabel } from './Comments'
import { HistoryPanel } from './HistoryPanel'
import { NewProjectDialog } from './NewProjectDialog'
import { GitHubOpenDialog } from './GitHubOpen'

/** Page that holds a frame or main component file. */
const pageOfFile = (file: string) => (file.startsWith('components/') ? COMPONENTS_PAGE : /^design\/([^/]+)\//.exec(file)?.[1] ?? '')

const MIN_SIDEBAR = 300
const MAX_SIDEBAR = 900

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null
  return !!el?.closest?.('.sidebar, input, textarea, select, [contenteditable="true"]')
}

export function App() {
  const [project, setProject] = useState<Project | null>(null)
  /** Home is shown when no project is open, or when its tab is picked. */
  const [onHome, setOnHome] = useState(true)
  const home = onHome || !project
  const onHomeRef = useRef(home)
  onHomeRef.current = home
  const [notice, setNotice] = useState('')
  const [fullScreen, setFullScreen] = useState(false)
  useEffect(() => {
    window.api.isFullScreen().then(setFullScreen)
    return window.api.onFullScreen(setFullScreen)
  }, [])
  const notify = (msg: string) => {
    setNotice(msg)
    window.setTimeout(() => setNotice((n) => (n === msg ? '' : n)), 5000)
  }
  const [status, setStatus] = useState<ProjectStatus | null>(null)
  const [setupMsg, setSetupMsg] = useState('')
  const [pages, setPages] = useState<Page[]>([])
  const [page, setPage] = useState<string | null>(null)
  const [artboards, setArtboards] = useState<Artboard[]>([])
  const artboardsRef = useRef(artboards)
  artboardsRef.current = artboards
  const [loaded, setLoaded] = useState(false)
  /** Everything selected; the last one is the primary (drives the inspector). */
  const [selections, setSelections] = useState<Selection[]>([])
  const selection = selections.length ? selections[selections.length - 1] : null
  const [hover, setHover] = useState<Selection | null>(null)
  const [tool, setTool] = useState<Tool>('move')
  const [preset, setPreset] = useState<FramePreset>(FRAME_PRESETS[0])
  const [reveal, setReveal] = useState<{ file: string; n: number } | null>(null)
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({})
  /** Components (Assets tab, inspector) and every frame of the project (link targets, Present) */
  const [components, setComponents] = useState<ComponentInfo[]>([])
  const [allFrames, setAllFrames] = useState<{ file: string; name: string; page: string; width: number; height: number; flow?: string }[]>([])
  const [showLinks, setShowLinksState] = useState(() => localStorage.getItem('protoLinks') === '1')
  const setShowLinks = (v: boolean) => {
    setShowLinksState(v)
    localStorage.setItem('protoLinks', v ? '1' : '0')
  }
  const [presenting, setPresenting] = useState<string | null>(null)
  /** View → Animated Fills: whether shader fills animate on the canvas */
  const [animate, setAnimate] = useState(() => localStorage.getItem('animateFills') !== '0')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [newProject, setNewProject] = useState(false)
  const [gitHubOpen, setGitHubOpen] = useState(false)
  // Opens by itself once after each update, then from the title-bar button.
  const [whatsNew, setWhatsNew] = useState(whatsNewUnseen)
  // Star / coffee ask on every launch, after What's new if that opened too.
  const [support, setSupport] = useState(true)
  // Comments (#10)
  const [comments, setComments] = useState<Comment[]>([])
  const [activeComment, setActiveComment] = useState<string | null>(null)
  const [showResolved, setShowResolved] = useState(false)
  /** Comments ↔ GitHub Issues (GitHub-linked projects) */
  const [commentSync, setCommentSync] = useState<CommentsSyncState | null>(null)
  useEffect(
    () =>
      window.api.onCommentsSynced((list, st) => {
        if (list) setComments(list)
        setCommentSync(st)
      }),
    []
  )
  const [draft, setDraft] = useState<{ file: string; artboard: string; node: NodeInfo | null; fx: number; fy: number; wx: number; wy: number } | null>(null)
  /** Canvas (frames) or Design (brief, theme, references) */
  const [stageMode, setStageMode] = useState<'canvas' | 'design'>('canvas')
  const [designSection, setDesignSection] = useState<DesignSection>('brief')
  const [themeMode, setThemeMode] = useState<ThemeMode>('light')
  const [leftCollapsed, setLeftCollapsedState] = useState(() => localStorage.getItem('leftCollapsed') === '1')
  const setLeftCollapsed = (v: boolean) => {
    setLeftCollapsedState(v)
    localStorage.setItem('leftCollapsed', v ? '1' : '0')
  }
  useEffect(() => setFrameTheme(themeMode), [themeMode])
  const stageModeRef = useRef(stageMode)
  stageModeRef.current = stageMode
  const pendingSelect = useRef<string | null>(null)

  const [sidebarWidth, setSidebarWidth] = useState(
    () => Number(localStorage.getItem('sidebarWidth')) || 460
  )
  const [resizing, setResizing] = useState(false)
  const [agentsCollapsed, setAgentsCollapsed] = useState(() => localStorage.getItem('agentsCollapsed') === '1')
  const setCollapsed = useCallback((v: boolean) => {
    setAgentsCollapsed(v)
    localStorage.setItem('agentsCollapsed', v ? '1' : '0')
  }, [])
  const widthRef = useRef(sidebarWidth)

  const selectionsRef = useRef(selections)
  selectionsRef.current = selections
  const selectMany = useCallback((list: Selection[]) => {
    selectionsRef.current = list
    setSelections(list)
    window.api.setSelection(list)
  }, [])
  const select = useCallback((sel: Selection | null) => selectMany(sel ? [sel] : []), [selectMany])
  const sameSel = (a: Selection, b: Selection) => a.file === b.file && (a.node?.selector ?? null) === (b.node?.selector ?? null)
  /** Shift-click: add to the selection, or remove when already selected. */
  const toggleSelect = useCallback(
    (sel: Selection) => {
      const cur = selectionsRef.current
      const i = cur.findIndex((s) => sameSel(s, sel))
      selectMany(i >= 0 ? cur.filter((_, k) => k !== i) : [...cur, sel])
    },
    [selectMany]
  )
  /** New measurements for a selected layer (after a style preview or a reload). */
  const refreshNode = useCallback(
    (file: string, selector: string, node: NodeInfo) => {
      const cur = selectionsRef.current
      if (!cur.some((s) => s.file === file && s.node?.selector === selector)) return
      selectMany(cur.map((s) => (s.file === file && s.node?.selector === selector ? { ...s, node } : s)))
    },
    [selectMany]
  )

  const editing = useEditing({ project, selection, selections, select, selectMany, refreshNode, setArtboards })
  const frameAgents = useFrameAgents()
  // Keep showing the last selection while the inspector slides closed.
  const lastSelection = useRef(selection)
  if (selection) lastSelection.current = selection
  const shown = selection ?? lastSelection.current
  const isSelfWrite = editing.isSelfWrite

  // ---------- project / pages / artboards ----------

  useEffect(() => {
    const show = (p: Project | null) => {
      setProject(p)
      setOnHome(!p)
    }
    window.api.getProject().then(show)
    return window.api.onProjectOpened(show)
  }, [])

  const refreshStatus = useCallback(() => {
    window.api.projectStatus().then(setStatus)
  }, [])

  useEffect(() => {
    setPages([])
    setPage(null)
    setStatus(null)
    setSetupMsg('')
    select(null)
    if (!project) return
    refreshStatus()
    setStageMode('canvas')
    setThemeMode('light')
    window.api.getLayout().then(setPositions)
    setComments([])
    setActiveComment(null)
    setDraft(null)
    setHistoryOpen(false)
    setPresenting(null)
    window.api.listComments().then(setComments)
    const loadMeta = () => {
      window.api.listComponents().then(setComponents)
      window.api.allFrames().then(setAllFrames)
    }
    loadMeta()
    const offMeta = window.api.onProjectChanged((paths) => {
      if (!paths || paths.some((p) => p.path.startsWith('components') || /^design(\/|$)/.test(p.path))) loadMeta()
    })
    window.api.listPages().then((ps) => {
      setPages(ps)
      const saved = localStorage.getItem(`page:${project.root}`)
      setPage(ps.find((p) => p.id === saved)?.id ?? ps[0]?.id ?? '')
    })
    return offMeta
  }, [project?.root, select, refreshStatus])

  useEffect(() => {
    setArtboards([])
    setLoaded(false)
    setHover(null)
    if (!project || page === null) return
    localStorage.setItem(`page:${project.root}`, page)
    let alive = true
    const load = (paths?: { path: string; app: boolean }[]) => {
      window.api.listPages().then((ps) => alive && setPages(ps))
      const tokens = !!paths?.some((p) => p.path === 'tokens.css')
      window.api.listArtboards(page).then((a) => {
        if (!alive) return
        const prev = artboardsRef.current
        setArtboards(
          a.map((x) => {
            const p = prev.find((q) => q.file === x.file)
            if (!p || p.version === x.version) return x
            // The frame stays as it is instead of reloading: our own edit was previewed already,
            // and another writer's change (the agent, tokens.css) is patched into the frame's
            // DOM, so shader fills keep running and nothing flashes. A frame that can't be
            // patched reloads.
            if (!isSelfWrite(x.file)) {
              const html = p.version.split('-')[0] !== x.version.split('-')[0]
              refreshFrame(x.file, { html, tokens }).then((ok) => {
                if (!ok && alive) setArtboards((list) => list.map((y) => (y.file === x.file && y.version === p.version ? { ...y, version: x.version } : y)))
              })
            }
            return { ...x, version: p.version }
          })
        )
        setLoaded(true)
      })
    }
    load()
    const off = window.api.onProjectChanged(load)
    return () => {
      alive = false
      off()
    }
  }, [project?.root, page, isSelfWrite])

  // Keep the selection valid as artboards change on disk.
  useEffect(() => {
    const want = pendingSelect.current
    const created = want && artboards.find((a) => a.file === want)
    if (created) {
      pendingSelect.current = null
      select({ file: created.file, artboard: created.name, node: null })
      return
    }
    const cur = selectionsRef.current
    if (loaded && cur.some((s) => !artboards.some((a) => a.file === s.file))) {
      selectMany(cur.filter((s) => artboards.some((a) => a.file === s.file)))
    }
  }, [artboards, loaded, select, selectMany])

  // Re-measure the selected layers when their artboard reloads (dropping ones that are gone).
  useEffect(
    () =>
      onFrameReady(async (file) => {
        const cur = selectionsRef.current
        if (!cur.some((s) => s.file === file && s.node)) return
        const next = await Promise.all(
          cur.map(async (s) => (s.file === file && s.node ? { ...s, node: await queryNode(file, s.node.selector) } : s))
        )
        if (selectionsRef.current !== cur) return // selection changed meanwhile
        const kept = next.filter((s) => s.file !== file || s.node)
        const primary = cur[cur.length - 1]
        selectMany(kept.length ? kept : primary.file === file ? [{ ...primary, node: null }] : [])
      }),
    [selectMany]
  )
  const selectionRef = useRef(selection)
  selectionRef.current = selection

  // ---------- actions ----------

  const createFrame = useCallback(async (size: FramePreset = preset) => {
    if (page === null) return
    const file = await window.api.createArtboard(page, size)
    setTool('move')
    if (!file) return
    pendingSelect.current = file
    setReveal({ file, n: Date.now() })
  }, [page, preset])

  const createPage = useCallback(async (name: string) => {
    const p = await window.api.createPage(name)
    if (!p) return
    setPages(await window.api.listPages())
    setPage(p.id)
  }, [])

  const setUp = async () => {
    const written = await window.api.scaffoldProject()
    refreshStatus()
    setSetupMsg(written.length ? `Updated ${written.join(', ')}` : 'Already up to date')
  }

  const selectParent = useCallback(async () => {
    const sel = selectionRef.current
    if (!sel) return
    if (!sel.node) return select(null)
    const parent = parentSelector(sel.node.selector)
    select({ ...sel, node: parent ? await queryNode(sel.file, parent) : null })
  }, [select])

  const selectChild = useCallback(async () => {
    const sel = selectionRef.current
    if (!sel) return
    const node = await queryNode(sel.file, `${sel.node?.selector ?? 'body'} > :nth-child(1)`)
    if (node) select({ ...sel, node })
  }, [select])

  // ---------- insert tools, images, ask ----------

  // Who the Ask bar and comments go to (the sidebar keeps it up to date).
  const agentTarget = useAgentTarget()
  const agentName = agentTarget ? agentInfo(agentTarget).short : 'the agent'

  /**
   * A shape or text drawn on the canvas: inside auto layout it joins the flow where it was drawn;
   * anywhere else it is placed absolutely at the drawn spot (and then moves freely, as in Figma).
   */
  const placeTool = useCallback(
    async (t: ShapeKind | 'text', file: string, d: Drawn) => {
      setTool('move')
      const target = await dropTarget(file, d.px, d.py, [])
      if (!target) return
      const flow = target.flex
      const place = flow ? 'flex-shrink: 0; ' : `position: absolute; left: ${Math.round(d.x - target.cb.x)}px; top: ${Math.round(d.y - target.cb.y)}px; `
      const index = flow ? indexFromPoint({ direction: target.direction, items: target.items }, d.px, d.py) : target.items.length
      const html =
        t === 'text'
          ? `<div layer-name="Text" style="${place}${d.width ? `width: ${Math.round(d.width)}px; ` : ''}font-size: 16px;">Text</div>`
          : shapeHtml(t, d.width, d.height, place, d.angle)
      editing.insertNode(file, target.parent, index, html, t === 'text')
    },
    [editing]
  )

  /** A path drawn with the pen becomes a vector layer where its first point was placed. */
  const placePath = useCallback(
    async (file: string, d: string, box: Rect, first: { x: number; y: number }, keepTool = false) => {
      if (!keepTool) setTool('move')
      const target = await dropTarget(file, first.x, first.y, [])
      if (!target) return
      const r2 = (n: number) => Math.round(n * 100) / 100
      const flow = target.flex
      const place = flow ? 'flex-shrink: 0; ' : `position: absolute; left: ${r2(box.x - target.cb.x)}px; top: ${r2(box.y - target.cb.y)}px; `
      const index = flow ? indexFromPoint({ direction: target.direction, items: target.items }, first.x, first.y) : target.items.length
      editing.insertNode(file, target.parent, index, pathHtml(d, box.width, box.height, place))
    },
    [editing]
  )

  /**
   * Path operations on the selected vectors and shapes: Flatten (⌘E, one shape is converted to a
   * path), the booleans (⌥⇧U / S / I / X) and Outline stroke (⌥⌘O).
   */
  const vectorOp = useCallback(
    async (op: 'flatten' | 'outline' | BooleanOp) => {
      const list = selectionsRef.current.filter((s) => s.node)
      if (!list.length) return
      const file = list[0].file
      if (list.some((s) => s.file !== file)) return notify('Path operations work on layers in one frame.')
      const selectors = list.map((s) => s.node!.selector)
      const r = op === 'flatten' ? await flattenOps(file, selectors) : op === 'outline' ? await outlineStrokeOps(file, selectors) : await booleanOps(file, selectors, op)
      if ('error' in r) return notify(r.error)
      await editing.applyOpsAndSelect(file, r.ops, r.select)
    },
    [editing]
  )
  const flatten = useCallback(() => vectorOp('flatten'), [vectorOp])
  const vectorOpRef = useRef(vectorOp)
  vectorOpRef.current = vectorOp
  // The Inspector's Boolean and Outline stroke buttons.
  useEffect(() => {
    const on = (e: Event) => void vectorOpRef.current((e as CustomEvent<'flatten' | 'outline' | BooleanOp>).detail)
    window.addEventListener('shifty:vector-op', on)
    return () => window.removeEventListener('shifty:vector-op', on)
  }, [])

  /** A polygon or line given new path data (Simplify, Round corners) becomes a <path>. */
  const replacePath = useCallback(
    async (file: string, selector: string, segs: Seg[]) => {
      const r = await replaceWithPathOps(file, selector, segs)
      if ('error' in r) return notify(r.error)
      await editing.applyOpsAndSelect(file, r.ops, r.select)
    },
    [editing]
  )

  /** Where images go when there is no pointer position: into / after the selection, else the first frame. */
  const imageTarget = async () => {
    const sel = selectionRef.current
    const file = sel?.file ?? artboards[0]?.file
    if (!file) return null
    const n = sel?.file === file ? sel.node : null
    if (n && !n.vectorPart && isContainer(n)) return { file, parent: n.selector, index: n.childCount }
    if (n) {
      // After the selection (a shape inside an SVG: after the whole SVG).
      const at = n.vectorPart ? vectorRoot(n.selector) : n.selector
      const own = Number(/:nth-child\((\d+)\)$/.exec(at)?.[1] ?? 0)
      return { file, parent: parentOf(at) ?? 'body', index: own }
    }
    const p = await placeAt(file, null, 1e6, 1e6)
    return { file, parent: p.parent, index: p.index }
  }

  const insertImagesHere = async (assets: { path: string; width: number; height: number }[]) => {
    if (!assets.length) return
    const t = await imageTarget()
    if (!t) return notify('Add a frame first, then insert images into it.')
    editing.insertImages(t.file, t.parent, t.index, assets)
  }

  const pickImage = async () => insertImagesHere(await window.api.pickImages())

  /** Inserts markup (e.g. an icon) into the selected container, after the selected layer, or into the first frame. */
  const insertHtmlHere = async (html: string) => {
    const t = await imageTarget()
    if (!t) return notify('Add a frame first.')
    editing.insertNode(t.file, t.parent, t.index, html)
  }

  /**
   * Pasted SVG (e.g. Figma "Copy as SVG") becomes editable layers in the selection / frame, or
   * takes the selected layer's place.
   */
  const insertSvg = async (svg: string, mode: 'after' | 'replace' = 'after') => {
    const html = svgToLayers(svg)
    if (!html) return notify('That SVG could not be read.')
    if (mode === 'replace' && selectionRef.current?.node) return editing.paste('replace', html)
    const t = await imageTarget()
    if (!t) return notify('Add a frame first, then paste the SVG into it.')
    editing.insertNode(t.file, t.parent, t.index, html)
  }

  /** Paste from the clipboard (or `text`): SVG from elsewhere becomes layers; layers copied in Shifty are pasted as they are. */
  const pasteText = async (mode: 'after' | 'replace' = 'after', text?: string) => {
    const raw = text ?? (await window.api.clipboardRead())
    if (looksLikeSvg(raw) && !editing.isOwnCopy(raw)) return insertSvg(raw, mode)
    return editing.paste(mode, raw)
  }

  const ask = useCallback((text: string) => {
    window.dispatchEvent(new CustomEvent('shifty:ask', { detail: { text, selection: selectionRef.current, selections: selectionsRef.current } }))
  }, [])

  // ---------- export (frames / layers to files, layers to React) ----------

  const [exportPrefs, setExportPrefs] = useState<{ format: ExportFormat; scale: number }>({ format: 'png', scale: 2 })
  useEffect(() => {
    if (project) window.api.exportPrefs().then(setExportPrefs)
  }, [project?.root])

  const rel = (p: string) => (project && p.startsWith(project.root + '/') ? p.slice(project.root.length + 1) : p)

  /** Exports the primary selection (frame or layer) after asking where to save. */
  const exportSelection = useCallback(
    async (format = exportPrefs.format, scale = exportPrefs.scale) => {
      const sel = selectionRef.current
      if (!sel) return
      setExportPrefs({ format, scale })
      notify('Exporting…')
      const name = sel.node ? sel.node.name : sel.artboard
      const r = await window.api.exportRun({ file: sel.file, selector: sel.node?.selector ?? null, format, scale }, name)
      if (r.error) notify(`Export failed: ${r.error}`)
      else if (r.path) notify(`Exported ${rel(r.path)}`)
      else setNotice('')
    },
    [exportPrefs, project?.root]
  )

  const exportAllFrames = useCallback(
    async (format = exportPrefs.format, scale = exportPrefs.scale) => {
      if (page === null) return
      setExportPrefs({ format, scale })
      notify('Exporting frames…')
      const r = await window.api.exportPage(page, format, scale)
      if (r.error) notify(`Export failed: ${r.error}`)
      else if (r.count) notify(`Exported ${r.count} frame${r.count === 1 ? '' : 's'} to ${rel(r.dir!)}`)
      else setNotice('')
    },
    [exportPrefs, page, project?.root]
  )

  /** "Copy as React" (optionally with Tailwind classes) for the selected layer or frame. */
  const copyCode = useCallback(async (tailwind: boolean): Promise<boolean> => {
    const sel = selectionRef.current
    if (!sel) return false
    const r = await window.api.exportCode(sel.file, sel.node?.selector ?? null, tailwind)
    if (r.error || !r.code) {
      notify(r.error ?? 'Could not convert this layer')
      return false
    }
    await window.api.clipboardWrite(r.code)
    notify(tailwind ? 'Copied as React + Tailwind' : 'Copied as React')
    return true
  }, [])

  /** Hands the harder conversion to the agent in the sidebar. */
  const askComponent = useCallback(() => {
    ask(
      'Turn this into a reusable React component (TypeScript, props for the text and images that change, ' +
        'styles kept with the CSS variables from tokens.css). Write it to components/react/ and tell me the file name.'
    )
  }, [ask])

  // ---------- components (#8) ----------

  /** Shows a frame or main component: switches to its page, selects it and pans to it. */
  const goToFile = useCallback(
    (file: string) => {
      const target = pageOfFile(file)
      setStageMode('canvas')
      pendingSelect.current = file
      if (target !== page) {
        select(null)
        setPage(target)
      } else {
        const a = artboards.find((x) => x.file === file)
        if (a) {
          pendingSelect.current = null
          select({ file, artboard: a.name, node: null })
        }
      }
      setReveal({ file, n: Date.now() })
    },
    [page, artboards, select]
  )

  /** Selects a layer (from Source control's Changes): its frame first, then the layer once the frame answers. */
  const revealLayer = useCallback(
    async (file: string, selector: string) => {
      goToFile(file)
      for (let i = 0; i < 20; i++) {
        const node = await queryNode(file, selector)
        if (node) {
          const a = artboardsRef.current.find((x) => x.file === file)
          if (a) select({ file, artboard: a.name, node })
          return
        }
        await new Promise((r) => setTimeout(r, 150))
      }
    },
    [goToFile, select]
  )
  const [changeMarks, setChangeMarks] = useState<Record<string, { selector: string; kind: 'added' | 'changed' }[]> | null>(null)

  const insertComponent = async (name: string) => {
    const t = await imageTarget()
    if (!t) return notify('Add a frame first, then insert components into it.')
    if (t.file.startsWith('components/') && t.file === `components/${name}.html`) return notify('A component can’t contain itself.')
    const html = await window.api.componentInstance(name, t.file)
    if (html) editing.insertNode(t.file, t.parent, t.index, html)
  }

  const createComponent = useCallback(async () => {
    const sel = selectionRef.current
    if (!sel?.node) return
    if (sel.file.startsWith('components/')) return notify('Select a layer in a frame to make it a component.')
    const r = await window.api.createComponent(sel.file, sel.node.selector, sel.node.name, sel.node.rect.width, sel.node.rect.height)
    if (r.error) return notify(r.error)
    setPages(await window.api.listPages())
    window.api.listComponents().then(setComponents)
    notify(`Created component “${sel.node.name}” (components/${r.name}.html). Edit it on the Components page.`)
  }, [])

  const detachInstance = useCallback(async (selector?: string) => {
    const sel = selectionRef.current
    const target = selector ?? sel?.node?.instance?.selector
    if (!sel || !target) return
    const r = await window.api.detachInstance(sel.file, target)
    if (r.error) notify(r.error)
  }, [])

  const resetInstance = useCallback(async (selector?: string) => {
    const sel = selectionRef.current
    const target = selector ?? sel?.node?.instance?.selector
    if (!sel || !target) return
    const r = await window.api.resetInstance(sel.file, target)
    if (r.error) notify(r.error)
  }, [])

  // ---------- prototype + present (#9) ----------

  const setLink = useCallback(
    (changes: Record<string, string | null>) => editing.editAttrs(changes),
    [editing]
  )

  const present = useCallback(
    (file?: string) => {
      // The selected frame, else the page's first flow start, else its first frame.
      const flow = artboards.find((a) => a.flow)?.file
      const start = file ?? selectionRef.current?.file ?? flow ?? artboards[0]?.file
      if (!start || start.startsWith('components/')) return notify('Pick a frame to present.')
      select(null)
      setPresenting(start)
    },
    [artboards, select]
  )

  // ---------- comments (#10) ----------

  const commentNumbers = useMemo(() => new Map([...comments].sort((a, b) => a.createdAt - b.createdAt).map((c, i) => [c.id, i + 1])), [comments])
  const openComments = comments.filter((c) => !c.resolved)

  const addComment = async (body: string) => {
    const d = draft
    setDraft(null)
    if (!d) return
    const n = d.node
    const c = await window.api.addComment({
      file: d.file,
      selector: n?.selector ?? null,
      path: n?.path,
      snippet: n?.isText ? n.name : undefined,
      fx: d.fx,
      fy: d.fy,
      body
    })
    if (c) setComments((list) => [...list, c])
  }

  const patchComments = async (patches: { id: string; patch: Partial<Comment> }[]) => setComments(await window.api.updateComments(patches))

  /** Types the comments into the agent's terminal as one task. */
  const sendComments = async (list: Comment[]) => {
    if (!list.length) return
    const frameName = (f: string) => allFrames.find((x) => x.file === f)?.name ?? f
    // Commented layers go by node id, which survives the agent's edits to the file. A comment's
    // saved selector may be out of date, so the frame first re-finds the layer (by its path); a layer
    // it can't confirm gets no id, and the message keeps the selector and path instead.
    const pinned = list.filter((c) => c.selector)
    const where = new Map<string, string>()
    for (const file of new Set(pinned.map((c) => c.file))) {
      const items = pinned.filter((c) => c.file === file)
      const res = await framePins(file, items.map((c) => ({ id: c.id, selector: c.selector, path: c.path, snippet: c.snippet }))).catch(() => null)
      for (const r of res ?? []) if (r.found && r.selector) where.set(r.id, r.selector)
    }
    const sure = pinned.filter((c) => where.has(c.id))
    const got = sure.length ? await window.api.nodeIds(sure.map((c) => ({ file: c.file, selector: where.get(c.id)! }))).catch(() => sure.map(() => null)) : []
    const ids = pinned.map((c) => (sure.includes(c) ? got[sure.indexOf(c)] : null))
    const lines = list.map((c) => {
      const id = c.selector ? ids[pinned.indexOf(c)] : null
      const where = !c.selector
        ? `${c.file} (whole frame "${frameName(c.file)}")`
        : id
          ? `${c.file} · node ${id} ("${c.path ?? layerLabel(c)}")`
          : `${c.file} → ${c.selector} ("${c.path ?? layerLabel(c)}")`
      // Replies are part of the feedback; the issue link lets the agent mention or close it.
      const replies = (c.replies ?? []).map((r) => ` [${r.author}: ${r.body.replace(/\s*\n+\s*/g, ' ')}]`).join('')
      return `${commentNumbers.get(c.id)}. ${where}: ${c.body.replace(/\s*\n+\s*/g, ' ')}${replies}${c.issue ? ` (GitHub issue #${c.issue.number})` : ''}`
    })
    const text =
      (list.length === 1 ? 'Please address this review comment:\n' : `Please address these ${list.length} review comments:\n`) +
      lines.join('\n') +
      (ids.some(Boolean) ? '\n`canvas node <id>` shows a layer\'s file, path, CSS and HTML.' : '') +
      '\nKeep each change small and only touch what the comment is about. Reply with one line per number.'
    window.dispatchEvent(new CustomEvent('shifty:ask', { detail: { text, selection: null, selections: [], files: [...new Set(list.map((c) => c.file))] } }))
    patchComments(list.map((c) => ({ id: c.id, patch: { sentAt: Date.now() } })))
    notify(`Sent ${list.length} comment${list.length === 1 ? '' : 's'} to ${agentName}`)
  }

  const openComment = (c: Comment) => {
    setDraft(null)
    setActiveComment(c.id)
    if (c.file !== selectionRef.current?.file || pageOfFile(c.file) !== page) {
      if (pageOfFile(c.file) !== page) {
        select(null)
        setPage(pageOfFile(c.file))
      }
      setReveal({ file: c.file, n: Date.now() })
    }
  }

  // ---------- actions shared by shortcuts and the context menu ----------

  const isFlex = /flex/.test(editing.styles?.computed.display ?? '')
  const isHidden = editing.styles?.computed.display === 'none'
  const isLocked = !!selection?.node?.locked

  const act = useMemo(
    () => ({
      rename: () => {
        const input = document.querySelector<HTMLInputElement>('.right-panel .name-input')
        input?.focus()
        input?.select()
      },
      toggleFlex: () =>
        editing.editStyle(
          isFlex
            ? { display: null, 'flex-direction': null, 'justify-content': null, 'align-items': null, gap: null, 'flex-wrap': null }
            : { display: 'flex', 'flex-direction': 'column', gap: '8px' }
        ),
      deselect: () => select(null),
      del: async () => {
        const sel = selectionRef.current
        if (!sel) return
        if (sel.node) return editing.removeSelected()
        for (const s of selectionsRef.current.filter((x) => !x.node)) await editing.trashFrame(s.file)
      },
      duplicate: async () => {
        const sel = selectionRef.current
        if (!sel) return
        if (sel.node) return editing.duplicateSelected()
        let created: string | null = null
        for (const s of selectionsRef.current.filter((x) => !x.node)) created = (await editing.duplicateFrame(s.file)) ?? created
        if (created) {
          pendingSelect.current = created
          setReveal({ file: created, n: Date.now() })
        }
      },
      /** ⌘A: the primary layer's siblings, or every frame on the page. */
      selectAll: async () => {
        const sel = selectionRef.current
        if (sel?.node) {
          const parent = parentSelector(sel.node.selector) ?? 'body'
          const layout = await childLayout(sel.file, parent)
          const nodes = await Promise.all((layout?.items ?? []).map((it) => queryNode(sel.file, it.selector)))
          const list = nodes.filter((n): n is NodeInfo => !!n && !n.locked).map((node) => ({ file: sel.file, artboard: sel.artboard, node }))
          if (list.length) selectMany(list)
        } else selectMany(artboards.map((a) => ({ file: a.file, artboard: a.name, node: null })))
      }
    }),
    [editing, isFlex, select, selectMany, artboards]
  )

  // ---------- shortcuts ----------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Canvas shortcuts only act while the canvas is showing.
      if (isTyping(e.target) || document.querySelector('.context-menu') || stageModeRef.current !== 'canvas' || onHomeRef.current) return
      const cmd = e.metaKey || e.ctrlKey
      const code = e.code
      const run = (fn: () => unknown) => {
        e.preventDefault()
        fn()
      }
      if (cmd && e.altKey && code === 'KeyC') return run(editing.copyStyles)
      if (cmd && e.altKey && code === 'KeyV') return run(editing.pasteStyles)
      if (cmd && e.altKey && code === 'KeyG') return run(editing.wrapSelected)
      if (cmd && e.shiftKey && code === 'KeyG') return run(editing.unwrapSelected)
      if (cmd && e.shiftKey && code === 'KeyH') return run(editing.toggleHidden)
      if (cmd && e.shiftKey && code === 'KeyR') return run(() => pasteText('replace'))
      if (cmd && !e.shiftKey && code === 'KeyR') return run(act.rename)
      if (cmd && code === 'KeyD') return run(act.duplicate)
      if (cmd && e.shiftKey && code === 'KeyL') return run(() => editing.toggleLocked())
      if (cmd && e.shiftKey && code === 'KeyE') return run(() => exportSelection())
      if (cmd && !e.shiftKey && !e.altKey && code === 'KeyE') return run(flatten)
      if (cmd && e.altKey && !e.shiftKey && code === 'KeyO') return run(() => vectorOp('outline'))
      const bool: Record<string, BooleanOp> = { KeyU: 'union', KeyS: 'subtract', KeyI: 'intersect', KeyX: 'exclude' }
      if (!cmd && e.altKey && e.shiftKey && bool[code]) return run(() => vectorOp(bool[code]))
      if (cmd && !e.shiftKey && !e.altKey && code === 'KeyA') return run(act.selectAll)
      if (cmd && e.shiftKey && code === 'KeyK') return run(pickImage)
      if (cmd && e.altKey && code === 'KeyK') return run(createComponent)
      if (cmd && e.altKey && code === 'KeyB') return run(() => detachInstance())
      if (cmd && e.altKey && e.key === 'Enter') return run(() => present())
      if (cmd && code === 'BracketRight') return run(() => editing.moveSelected('forward'))
      if (cmd && code === 'BracketLeft') return run(() => editing.moveSelected('backward'))
      const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
      // ⌘-arrows resize the selected layers (⇧ by 10).
      if (cmd && !e.altKey && arrows[e.key] && selectionsRef.current.some((s) => s.node)) {
        const k = e.shiftKey ? 10 : 1
        return run(() => editing.resizeBy(arrows[e.key][0] * k, arrows[e.key][1] * k))
      }
      if (cmd || e.altKey) return
      if (arrows[e.key] && selectionsRef.current.some((s) => s.node?.absolute)) {
        const k = e.shiftKey ? 10 : 1
        return run(() => editing.nudge(arrows[e.key][0] * k, arrows[e.key][1] * k))
      }
      // Arrows on a flow layer move it among its siblings, along the parent's axis (⇧: to the end).
      if (arrows[e.key] && selectionRef.current?.node && !selectionRef.current.node.locked) {
        const row = /flex/.test(editing.styles?.parent.display ?? '') && (editing.styles?.parent.flexDirection ?? '').startsWith('row')
        const [dx, dy] = arrows[e.key]
        const along = row ? dx : dy
        if (!along) return
        return run(() => editing.reorderSelected(along < 0 ? 'prev' : 'next', e.shiftKey))
      }
      if (code === 'BracketRight') return run(() => editing.moveSelected('front'))
      if (code === 'BracketLeft') return run(() => editing.moveSelected('back'))
      if (e.shiftKey && code === 'KeyA') return run(act.toggleFlex)
      if (e.shiftKey && code === 'KeyP') return run(() => setShowLinks(!showLinksRef.current))
      if (e.shiftKey && code === 'KeyL') return run(() => setTool('arrow'))
      if (e.shiftKey && e.key === 'Escape') return run(act.deselect)
      if (e.key === 'Delete' || e.key === 'Backspace') return run(act.del)
      if (e.shiftKey) return
      const k = e.key.toLowerCase()
      if (e.key === '/' && selectionRef.current?.node) {
        e.preventDefault()
        window.dispatchEvent(new Event('shifty:open-ask'))
        return
      }
      if (e.key === 'Escape' && toolRef.current === 'comment') {
        if (draftRef.current || activeCommentRef.current) {
          setDraft(null)
          setActiveComment(null)
        } else setTool('move')
        e.preventDefault()
        return
      }
      if (k === 'c') setTool('comment')
      else if (k === 'r') setTool('rect')
      else if (k === 'o') setTool('ellipse')
      else if (k === 'l') setTool('line')
      else if (k === 't') setTool('text')
      else if (k === 'v') setTool('move')
      else if (k === 'k') setTool('scale')
      else if (k === 'p') setTool('pen')
      else if (k === 'h') setTool('hand')
      else if (k === 'f' || k === 'a') setTool('frame')
      else if (e.key === 'Escape') {
        if (tool !== 'move') setTool('move')
        else selectParent()
      } else if (e.key === 'Enter') selectChild()
      else return
      e.preventDefault()
    }
    // ⌘C / ⌘V arrive as copy/paste events from the Edit menu.
    const onCopy = (e: ClipboardEvent) => {
      if (stageModeRef.current !== 'canvas' || onHomeRef.current) return
      if (isTyping(document.activeElement) || !selectionRef.current?.node) return
      e.preventDefault()
      editing.copy()
    }
    const onPaste = async (e: ClipboardEvent) => {
      if (stageModeRef.current !== 'canvas' || onHomeRef.current) return
      if (isTyping(document.activeElement)) return
      const items = [...(e.clipboardData?.items ?? [])]
      // SVG markup (as text or as an image/svg+xml item) becomes editable layers.
      const svgItem = items.find((i) => i.type === 'image/svg+xml')
      const plain = e.clipboardData?.getData('text/plain') ?? ''
      if (svgItem || looksLikeSvg(plain)) {
        e.preventDefault()
        if (looksLikeSvg(plain)) return pasteText('after', plain)
        // Read synchronously: clipboard items are gone after the first await.
        const file = svgItem?.getAsFile()
        const markup = e.clipboardData?.getData('image/svg+xml') ?? ''
        return insertSvg(file ? await file.text() : markup)
      }
      // A copied image (screenshot, image from a browser) becomes an <img> in the design.
      if (items.some((i) => i.type.startsWith('image/'))) {
        e.preventDefault()
        const a = await window.api.clipboardImage()
        if (a) insertImagesHere([a])
        return
      }
      if (!selectionRef.current) return
      e.preventDefault()
      pasteText('after', plain)
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('copy', onCopy)
    document.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('paste', onPaste)
    }
  }, [tool, selectParent, selectChild, editing, act])

  const showLinksRef = useRef(showLinks)
  showLinksRef.current = showLinks

  // ---------- app menu (src/main/menu.ts) ----------

  // A menu command that follows a key the app already handled is that same key press (macOS
  // can pass a handled shortcut on to the menu too), so it is dropped.
  const lastHandledKey = useRef(0)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) =>
      setTimeout(() => {
        if (e.defaultPrevented) lastHandledKey.current = performance.now()
      })
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const runMenu = useRef<(id: string, byKey?: boolean) => void>(() => {})
  runMenu.current = (id: string, byKey = false) => {
    // Always available
    if (id === 'whatsNew') return setWhatsNew(true)
    if (id === 'newProject') return setNewProject(true)
    if (id === 'openProject') return window.api.openProject()
    if (id === 'openGitHub') return setGitHubOpen(true)
    if (!project) return
    if (id === 'closeProject') return window.api.closeProject()
    if (id === 'leftSidebar') return setLeftCollapsed(!leftCollapsed)
    if (id === 'agentPanel') return setCollapsed(!agentsCollapsed)
    if (id === 'history') return setHistoryOpen(!historyOpen)
    if (id === 'animate') return setAnimate((on) => !on)
    // The rest act on the canvas.
    if (home || stageModeRef.current !== 'canvas') return
    // A shortcut (not a click) may come from a key meant for something else. On macOS, keys nothing
    // handled reach the menu: typing in a text field or the terminal, inside a frame (editing a
    // text layer, Present), or with a context menu open. The app can't see keys inside frames.
    if (byKey) {
      if (isTyping(document.activeElement) || presenting || document.activeElement?.tagName === 'IFRAME') return
      if (document.querySelector('.context-menu')) return
    }
    if (['rulers', 'grids', 'zoomIn', 'zoomOut', 'zoomFit', 'zoom100'].includes(id)) {
      return void window.dispatchEvent(new CustomEvent('shifty:canvas-command', { detail: id }))
    }
    if (id.startsWith('tool:')) return setTool(id.slice(5) as Tool)
    if (id.startsWith('align:')) return editing.align(id.slice(6) as AlignKind)
    const run: Record<string, () => unknown> = {
      export: () => exportSelection(),
      exportAll: () => exportAllFrames(),
      present: () => present(),
      links: () => setShowLinks(!showLinksRef.current),
      duplicate: act.duplicate,
      rename: act.rename,
      delete: act.del,
      copyStyles: editing.copyStyles,
      pasteStyles: editing.pasteStyles,
      placeImage: pickImage,
      wrap: editing.wrapSelected,
      flatten: () => flatten(),
      outlineStroke: () => vectorOp('outline'),
      'bool:union': () => vectorOp('union'),
      'bool:subtract': () => vectorOp('subtract'),
      'bool:intersect': () => vectorOp('intersect'),
      'bool:exclude': () => vectorOp('exclude'),
      unwrap: editing.unwrapSelected,
      autoLayout: act.toggleFlex,
      createComponent,
      detach: () => detachInstance(),
      bringToFront: () => editing.moveSelected('front'),
      bringForward: () => editing.moveSelected('forward'),
      sendBackward: () => editing.moveSelected('backward'),
      sendToBack: () => editing.moveSelected('back'),
      lock: () => editing.toggleLocked(),
      hide: editing.toggleHidden
    }
    run[id]?.()
  }
  useEffect(
    () =>
      window.api.onMenuCommand((id, byKey) => {
        // A click runs at once. A shortcut waits a moment for the key handlers to mark the key as
        // handled: if they did, it was that same key press and is dropped.
        if (!byKey) return runMenu.current(id)
        setTimeout(() => {
          if (performance.now() - lastHandledKey.current < 250) return
          runMenu.current(id, true)
        }, 30)
      }),
    []
  )
  // Checkmarks and greyed-out items in the menu follow the app.
  useEffect(() => {
    window.api.menuState({
      project: !!project,
      canvas: !!project && !home && stageMode === 'canvas',
      leftSidebar: !leftCollapsed,
      agentPanel: !agentsCollapsed,
      history: historyOpen,
      links: showLinks,
      animate,
      tool
    })
  }, [project, home, stageMode, leftCollapsed, agentsCollapsed, historyOpen, showLinks, animate, tool])
  // Shader fills pause while the canvas can't be seen, and when animated fills are turned off.
  useEffect(() => setFramesHidden(home || stageMode !== 'canvas' || !!presenting), [home, stageMode, presenting])
  useEffect(() => {
    localStorage.setItem('animateFills', animate ? '1' : '0')
    setFramesAnimate(animate)
  }, [animate])
  const toolRef = useRef(tool)
  toolRef.current = tool
  const draftRef = useRef(draft)
  draftRef.current = draft
  const activeCommentRef = useRef(activeComment)
  activeCommentRef.current = activeComment
  // Leaving comment mode closes its popovers.
  useEffect(() => {
    if (tool !== 'comment') {
      setDraft(null)
      setActiveComment(null)
    }
  }, [tool])

  // ---------- context menu ----------

  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)

  // ---------- pages: delete ----------
  const [pageMenu, setPageMenu] = useState<{ x: number; y: number; page: Page } | null>(null)
  const [pageToDelete, setPageToDelete] = useState<{ page: Page; frames: number } | null>(null)
  const [renamingPage, setRenamingPage] = useState<string | null>(null)

  const renamePage = async (id: string, name: string) => {
    setRenamingPage(null)
    const r = await window.api.renamePage(id, name)
    if (r.error || r.id === undefined) return notify(r.error ?? 'Could not rename the page')
    setPages(await window.api.listPages())
    if (id === page) {
      select(null) // frame paths changed
      setPage(r.id)
    }
  }

  const askDeletePage = async (p: Page) => {
    const frames = p.id === page ? artboards.length : (await window.api.listArtboards(p.id)).length
    setPageToDelete({ page: p, frames })
  }

  const deletePage = async (p: Page) => {
    setPageToDelete(null)
    const r = await window.api.trashPage(p.id)
    if (r.error) return notify(r.error)
    const next = await window.api.listPages()
    setPages(next)
    if (p.id === page) {
      select(null)
      setPage(next[0]?.id ?? '')
    }
    notify(`Moved “${p.name}”${r.frames ? ` and its ${r.frames} frame${r.frames === 1 ? '' : 's'}` : ''} to the Trash`)
  }
  const lastMenuAt = useRef(0)

  const openMenu = useCallback(
    (target: Selection | null, x: number, y: number) => {
      // One right-click can deliver two contextmenu events (press + release); keep the first.
      if (Date.now() - lastMenuAt.current < 250) return
      lastMenuAt.current = Date.now()
      const inside =
        !!target &&
        selectionsRef.current.some(
          (cur) =>
            cur.file === target.file &&
            (!cur.node || (target.node && (target.node.selector === cur.node.selector || target.node.selector.startsWith(cur.node.selector + ' > '))))
        )
      if (!inside) select(target)
      setMenu({ x, y })
    },
    [select]
  )

  const menuItems = (): MenuItem[] => {
    const sel = selection
    if (!sel) {
      return [
        { label: 'Add frame', icon: 'frame', shortcut: 'F', onClick: () => setTool('frame') },
        { label: 'Paste', icon: 'file', shortcut: '⌘V', disabled: true }
      ]
    }
    const all = selections
    if (all.length > 1) {
      const frames = all.every((s) => !s.node)
      if (frames) {
        return [
          { label: `${all.length} frames`, disabled: true },
          'separator',
          { label: 'Duplicate frames', icon: 'copy', shortcut: '⌘D', onClick: act.duplicate },
          { label: 'Deselect', icon: 'close', shortcut: '⇧Esc', onClick: act.deselect },
          'separator',
          { label: 'Delete frames', icon: 'trash', shortcut: '⌫', danger: true, onClick: act.del }
        ]
      }
      return [
        { label: `${all.filter((s) => s.node).length} layers`, disabled: true },
        'separator',
        { label: 'Copy', shortcut: '⌘C', onClick: editing.copy },
        { label: 'Duplicate', shortcut: '⌘D', onClick: act.duplicate },
        { label: 'Deselect', shortcut: '⇧Esc', onClick: act.deselect },
        'separator',
        {
          label: 'Boolean',
          submenu: [
            { label: 'Union', shortcut: '⌥⇧U', onClick: () => vectorOp('union') },
            { label: 'Subtract', shortcut: '⌥⇧S', onClick: () => vectorOp('subtract') },
            { label: 'Intersect', shortcut: '⌥⇧I', onClick: () => vectorOp('intersect') },
            { label: 'Exclude', shortcut: '⌥⇧X', onClick: () => vectorOp('exclude') }
          ]
        },
        { label: 'Flatten', shortcut: '⌘E', onClick: () => flatten() },
        { label: 'Outline stroke', shortcut: '⌥⌘O', onClick: () => vectorOp('outline') },
        'separator',
        { label: isLocked ? 'Unlock' : 'Lock', shortcut: '⇧⌘L', onClick: () => editing.toggleLocked() },
        { label: isHidden ? 'Show' : 'Hide', shortcut: '⇧⌘H', onClick: editing.toggleHidden },
        { label: 'Delete', shortcut: '⌫', danger: true, onClick: act.del }
      ]
    }
    if (!sel.node) {
      return [
        { label: 'Select children', icon: 'layerBox', shortcut: 'Enter', onClick: selectChild },
        { label: 'Deselect', icon: 'close', shortcut: '⇧Esc', onClick: act.deselect },
        'separator',
        { label: 'Paste into frame', icon: 'file', shortcut: '⌘V', onClick: () => pasteText() },
        'separator',
        { label: 'Rename', icon: 'rename', shortcut: '⌘R', onClick: act.rename },
        { label: 'Duplicate frame', icon: 'copy', shortcut: '⌘D', onClick: act.duplicate },
        'separator',
        ...(!sel.file.startsWith('components/') ? [{ label: 'Present from here', icon: 'play' as const, shortcut: '⌥⌘↵', onClick: () => present(sel.file) }, 'separator' as const] : []),
        { label: 'Export…', icon: 'export', shortcut: '⇧⌘E', onClick: () => exportSelection() },
        { label: 'Export all frames…', icon: 'export', onClick: () => exportAllFrames() },
        {
          label: 'Copy as code',
          icon: 'code',
          submenu: [
            { label: 'React', onClick: () => copyCode(false) },
            { label: 'React + Tailwind', onClick: () => copyCode(true) }
          ]
        },
        'separator',
        { label: 'Delete frame', icon: 'trash', shortcut: '⌫', danger: true, onClick: act.del }
      ]
    }
    const node = sel.node
    const steps = node.selector.split(' > ').slice(1)
    const names = node.path.split(' / ')
    const ancestors: MenuItem[] = [
      { label: sel.artboard, onClick: () => select({ ...sel, node: null }) },
      ...steps.map((_, i) => {
        const selector = ['body', ...steps.slice(0, i + 1)].join(' > ')
        return {
          label: `${'  '.repeat(i + 1)}${names[i] ?? steps[i]}`,
          disabled: selector === node.selector,
          onClick: async () => select({ ...sel, node: await queryNode(sel.file, selector) })
        }
      })
    ]
    return [
      { label: 'Select layer', submenu: ancestors },
      { label: 'Select children', shortcut: 'Enter', disabled: !node.childCount, onClick: selectChild },
      { label: 'Select parent', shortcut: 'Esc', onClick: selectParent },
      { label: 'Deselect', shortcut: '⇧Esc', onClick: act.deselect },
      'separator',
      { label: 'Copy', shortcut: '⌘C', onClick: editing.copy },
      {
        label: 'Copy as',
        submenu: [
          {
            label: 'Node ID',
            onClick: async () => {
              const s = selectionRef.current
              if (!s?.node) return
              const [id] = await window.api.nodeIds([{ file: s.file, selector: s.node.selector }]).catch(() => [null])
              if (!id) return notify('Couldn’t give this layer an id; the file changed. Select it again.')
              await window.api.clipboardWrite(id)
              notify(`Copied node id ${id}`)
            }
          },
          'separator',
          { label: 'HTML', onClick: editing.copyHtml },
          { label: 'CSS', onClick: () => editing.copyAs('css') },
          { label: 'Selector', onClick: () => editing.copyAs('selector') },
          { label: 'Layer path', onClick: () => editing.copyAs('path') },
          'separator',
          { label: 'React', onClick: () => copyCode(false) },
          { label: 'React + Tailwind', onClick: () => copyCode(true) }
        ]
      },
      'separator',
      { label: 'Paste', shortcut: '⌘V', onClick: () => pasteText() },
      { label: 'Paste to replace', shortcut: '⇧⌘R', onClick: () => pasteText('replace') },
      { label: 'Duplicate', shortcut: '⌘D', onClick: act.duplicate },
      'separator',
      { label: 'Copy styles', shortcut: '⌥⌘C', onClick: editing.copyStyles },
      { label: 'Paste styles', shortcut: '⌥⌘V', disabled: !editing.hasCopiedStyles, onClick: editing.pasteStyles },
      'separator',
      { label: 'Rename', shortcut: '⌘R', onClick: act.rename },
      { label: 'Frame selection', shortcut: '⌥⌘G', onClick: editing.wrapSelected },
      { label: isFlex ? 'Remove flex' : 'Add flex', shortcut: '⇧A', onClick: act.toggleFlex },
      { label: 'Ungroup', shortcut: '⇧⌘G', disabled: !node.childCount, onClick: editing.unwrapSelected },
      // An SVG or group is flattened into one path; a single shape (or a drawn box) is converted.
      ...((node.tag === 'svg' || node.vectorPart || /^<div[^>]*data-shape=/.test(node.html)) && node.tag !== 'path'
        ? [
            { label: node.tag === 'svg' || node.tag === 'g' ? 'Flatten' : 'Convert to path', shortcut: '⌘E', onClick: () => flatten() },
            ...(node.tag !== 'div' ? [{ label: 'Outline stroke', shortcut: '⌥⌘O', onClick: () => vectorOp('outline') }] : [])
          ]
        : []),
      'separator',
      { label: 'Bring to front', shortcut: ']', onClick: () => editing.moveSelected('front') },
      { label: 'Send to back', shortcut: '[', onClick: () => editing.moveSelected('back') },
      { label: 'Move forward', shortcut: '⌘]', onClick: () => editing.moveSelected('forward') },
      { label: 'Move backward', shortcut: '⌘[', onClick: () => editing.moveSelected('backward') },
      'separator',
      ...(node.instance
        ? [
            { label: 'Go to main component', onClick: () => goToFile(`components/${node.instance!.name}.html`) },
            { label: 'Reset instance', onClick: () => resetInstance() },
            { label: 'Detach instance', shortcut: '⌥⌘B', onClick: () => detachInstance() }
          ]
        : sel.file.startsWith('components/')
          ? []
          : [{ label: 'Create component', shortcut: '⌥⌘K', onClick: createComponent }]),
      'separator',
      { label: 'Export…', shortcut: '⇧⌘E', onClick: () => exportSelection() },
      { label: `Ask ${agentName} to make a React component`, onClick: askComponent },
      'separator',
      { label: isHidden ? 'Show' : 'Hide', shortcut: '⇧⌘H', onClick: editing.toggleHidden },
      { label: isLocked ? 'Unlock' : 'Lock', shortcut: '⇧⌘L', onClick: () => editing.toggleLocked() },
      { label: 'Delete', shortcut: '⌫', danger: true, onClick: act.del }
    ]
  }

  /** Right panel: comments in comment mode, else version history when open, else the inspector. */
  const sidePanel: 'comments' | 'history' | null = tool === 'comment' ? 'comments' : historyOpen ? 'history' : null
  // Opening the Comments panel fetches collaborators' comments (GitHub issues).
  useEffect(() => {
    if (sidePanel !== 'comments' || !project) return
    window.api.commentsSyncState().then((st) => {
      setCommentSync(st)
      if (st?.repo) window.api.syncComments()
    })
  }, [sidePanel, project])

  // ---------- sidebar splitter ----------

  const onSplitterDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    setResizing(true)
  }
  const onSplitterMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizing) return
    const w = Math.min(MAX_SIDEBAR, Math.max(MIN_SIDEBAR, window.innerWidth - e.clientX))
    widthRef.current = w
    setSidebarWidth(w)
  }
  const onSplitterUp = () => {
    setResizing(false)
    localStorage.setItem('sidebarWidth', String(widthRef.current))
  }

  return (
    <div className={`app ${window.api.platform}${fullScreen ? ' fullscreen' : ''}${resizing ? ' resizing' : ''}`}>
      <header className="titlebar">
        <div className="tabs">
          <button className={`tab${home ? ' on' : ''}`} onClick={() => setOnHome(true)}>
            <Icon name="home" size={14} />
            Home
          </button>
          {project && (
            <div className={`tab${home ? '' : ' on'}`} title={project.root} onClick={() => setOnHome(false)}>
              <Icon name="file" size={14} />
              <span className="tab-label">{project.name}</span>
              <button
                className="icon-btn tiny"
                title="Close project"
                onClick={(e) => {
                  e.stopPropagation()
                  window.api.closeProject()
                }}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          )}
        </div>
        <span className="spacer" />
        <WhatsNewButton onClick={() => setWhatsNew(true)} />
        <StarButton />
      </header>
      <Home
        visible={home}
        onNewProject={() => setNewProject(true)}
        onOpenFolder={() => window.api.openProject()}
        onOpenGitHub={() => setGitHubOpen(true)}
        onOpen={async (root) => {
          if (project?.root === root) return setOnHome(false)
          const r = await window.api.openProjectPath(root)
          if (r.error) notify(r.error)
        }}
      />
      {notice && <div className="toast app-toast">{notice}</div>}
      {whatsNew && <WhatsNewDialog onClose={() => setWhatsNew(false)} />}
      {support && !whatsNew && <SupportDialog onClose={() => setSupport(false)} />}
      {gitHubOpen && <GitHubOpenDialog onClose={() => setGitHubOpen(false)} onError={notify} />}
      <GitHubAccountDialogs />
      {newProject && (
        <NewProjectDialog
          onCancel={() => setNewProject(false)}
          onCreate={async (template, github) => {
            setNewProject(false)
            const r = await window.api.createProject(template, github)
            if (r.error || r.warning) notify((r.error ?? r.warning)!)
          }}
        />
      )}
      {presenting && project && (
        <Present
          start={presenting}
          frames={allFrames}
          order={artboards.map((a) => a.file)}
          onClose={() => setPresenting(null)}
        />
      )}
      <UpdateNotice />
      <main className="workspace" style={{ display: home ? 'none' : undefined }}>
        {project && (
          <div className={`left-wrap${leftCollapsed ? ' collapsed' : ''}`} aria-hidden={leftCollapsed}>
          <LayersPanel
            projectName={project.name}
            onCollapse={() => setLeftCollapsed(true)}
            theme={<ThemeList mode={themeMode} onMode={setThemeMode} />}
            source={<SourceControl key={project.root} projectName={project.name} onReveal={revealLayer} onMarks={setChangeMarks} onNotice={notify} />}
            account={() => <AccountButton />}
            assets={
              <AssetsPanel
                projectRoot={project.root}
                onInsert={insertHtmlHere}
                onInsertComponent={insertComponent}
                onOpenComponent={goToFile}
                selectedLayer={selection?.node && !selection.file.startsWith('components/') ? selection.node.name : null}
                onCreateComponent={createComponent}
              />
            }
            designNav={stageMode === 'design' ? <DesignNav section={designSection} onSection={setDesignSection} /> : undefined}
            pages={pages}
            page={page}
            onPage={(id) => {
              select(null)
              setPage(id)
            }}
            onCreatePage={createPage}
            artboards={artboards}
            selection={selection}
            selections={selections}
            onSelect={select}
            onToggleSelect={toggleSelect}
            onToggleLock={(file, selector, locked) => editing.toggleLocked({ file, selector, locked })}
            onHover={setHover}
            onContextMenu={openMenu}
            onPageMenu={(p, x, y) => setPageMenu({ x, y, page: p })}
            renamingPage={renamingPage}
            onRenamingPage={setRenamingPage}
            onRenamePage={renamePage}
            onMoveNodes={editing.moveNodes}
            onRenameLayer={editing.renameLayer}
            onRenameFrame={editing.renameFrame}
            onSetHidden={(targets) => editing.setHidden(targets)}
            comments={comments}
          />
          </div>
        )}
        {pageMenu && (
          <ContextMenu
            x={pageMenu.x}
            y={pageMenu.y}
            onClose={() => setPageMenu(null)}
            items={[
              { label: 'Rename', icon: 'rename', onClick: () => setRenamingPage(pageMenu.page.id) },
              'separator',
              { label: 'Delete page', icon: 'trash', danger: true, onClick: () => askDeletePage(pageMenu.page) }
            ]}
          />
        )}
        {pageToDelete && (
          <ConfirmDialog
            title={`Delete “${pageToDelete.page.name}”?`}
            message={
              <>
                {pageToDelete.frames
                  ? `Its ${pageToDelete.frames} frame${pageToDelete.frames === 1 ? '' : 's'} will be moved to the Trash`
                  : 'This empty page will be moved to the Trash'}{' '}
                (<code>{pageToDelete.page.id ? `design/${pageToDelete.page.id}/` : 'design/*.html'}</code>). You can
                restore it from the Trash.
              </>
            }
            confirmLabel="Delete page"
            danger
            onConfirm={() => deletePage(pageToDelete.page)}
            onCancel={() => setPageToDelete(null)}
          />
        )}
        <section className="stage">
          {project && leftCollapsed && (
            <div className="left-float">
              <span className="left-float-mark" aria-hidden dangerouslySetInnerHTML={{ __html: mark }} />
              <button className="icon-btn" title="Show sidebar" onClick={() => setLeftCollapsed(false)}>
                <Icon name="sidebarLeftOpen" size={18} />
              </button>
            </div>
          )}
          {project && (
            <div className="stage-switch seg" role="tablist">
              <button role="tab" className={stageMode === 'canvas' ? 'on' : ''} onClick={() => setStageMode('canvas')}>
                <Icon name="frame" size={14} />
                Canvas
              </button>
              <button role="tab" className={stageMode === 'design' ? 'on' : ''} onClick={() => setStageMode('design')}>
                <Icon name="palette" size={14} />
                Design
              </button>
            </div>
          )}
          {project && stageMode === 'design' && (
            <DesignView
              section={designSection}
              mode={themeMode}
              onMode={setThemeMode}
              notify={notify}
            />
          )}
          <Canvas
            project={project}
            page={page}
            artboards={artboards}
            loaded={loaded}
            selection={selection}
            selections={selections}
            hover={hover}
            tool={tool}
            reveal={reveal}
            onSelect={select}
            onToggleSelect={toggleSelect}
            onSelectMany={(list, additive) => {
              if (!additive) return selectMany(list)
              const cur = selectionsRef.current
              selectMany([...cur, ...list.filter((s) => !cur.some((c) => sameSel(c, s)))])
            }}
            onHover={setHover}
            onCreateFrame={createFrame}
            editingText={editing.editingText?.file ?? null}
            onEditText={editing.beginTextEdit}
            styles={editing.styles}
            tokens={editing.tokens}
            onResizeNode={editing.resizeNode}
            onRotateNode={editing.rotateNode}
            onStyle={editing.editStyle}
            onStyles={editing.editStyles}
            onMoveNodes={editing.moveNodes}
            onResizeFrame={editing.resizeFrame}
            onContextMenu={openMenu}
            onAddFrame={createFrame}
            onPlace={placeTool}
            onPlacePath={placePath}
            onReplacePath={replacePath}
            onTool={setTool}
            onVectorAttrs={editing.editAttrsAt}
            onNotice={notify}
            onDropFiles={async (paths, svgs, file, node, x, y) => {
              // SVG files become inline, editable SVG; one that can't be read goes in as an image.
              const inline: string[] = []
              for (const f of svgs) {
                const html = svgToLayers(f.text, f.name)
                if (html) inline.push(html)
                else if (f.path) paths.push(f.path)
              }
              const assets = paths.length ? await window.api.importAssets(paths) : []
              if (!assets.length && !inline.length) return notify('Only images can be dropped (png, jpg, gif, webp, svg, avif).')
              const { parent, index } = await placeAt(file, node, x, y)
              for (const [i, html] of inline.entries()) await editing.insertNode(file, parent, index + i, html)
              if (assets.length) await editing.insertImages(file, parent, index + inline.length, assets)
            }}
            onDropHtml={async (html, file, node, x, y) => {
              const { parent, index } = await placeAt(file, node, x, y)
              editing.insertNode(file, parent, index, html)
            }}
            onReorder={editing.moveNodesTo}
            onMoveAbsolute={(moves) =>
              editing.editStyles(
                moves.map((m) => ({
                  file: m.file,
                  selector: m.selector,
                  changes: { ...(m.right !== undefined ? { right: `${m.right}px` } : { left: `${m.left}px` }), ...(m.bottom !== undefined ? { bottom: `${m.bottom}px` } : { top: `${m.top}px` }) }
                }))
              )
            }
            agentName={agentName}
            onAsk={ask}
            onDropComponent={async (name, file, node, x, y) => {
              if (file === `components/${name}.html`) return notify('A component can’t contain itself.')
              const html = await window.api.componentInstance(name, file)
              if (!html) return
              const { parent, index } = await placeAt(file, node, x, y)
              editing.insertNode(file, parent, index, html)
            }}
            showLinks={showLinks}
            changeMarks={changeMarks}
            onToggleLinks={() => setShowLinks(!showLinks)}
            onPresent={() => present()}
            onLinkTo={(file) => setLink(selectionRef.current?.node?.link ? { 'data-link': file } : { 'data-link': file, 'data-transition': 'dissolve' })}
            historyOpen={historyOpen}
            onToggleHistory={() => setHistoryOpen(!historyOpen)}
            comments={comments}
            commentNumbers={commentNumbers}
            showResolved={showResolved}
            activeComment={activeComment}
            onOpenComment={(id) => {
              setDraft(null)
              setActiveComment(id)
            }}
            onCommentAt={(d) => {
              setActiveComment(null)
              setDraft(d)
            }}
            onCommentsRefound={patchComments}
            renderOverlay={({ toScreen, pins }) => {
              if (draft) {
                const p = toScreen(draft.wx, draft.wy)
                return (
                  <CommentComposer
                    x={p.x + 14}
                    y={p.y - 8}
                    label={`${draft.artboard}${draft.node ? ` · ${draft.node.path.split(' / ').slice(-2).join(' / ')}` : ''}`}
                    onSave={addComment}
                    onCancel={() => setDraft(null)}
                  />
                )
              }
              const c = activeComment ? comments.find((x) => x.id === activeComment) : null
              const at = c && pins[c.id]
              if (!c || !at) return null
              const p = toScreen(at.x, at.y)
              return (
                <CommentThread
                  key={c.id}
                  c={c}
                  n={commentNumbers.get(c.id) ?? 0}
                  x={p.x + 18}
                  y={p.y - 28}
                  frameName={allFrames.find((f) => f.file === c.file)?.name ?? artboards.find((a) => a.file === c.file)?.name ?? c.file}
                  agentName={agentName}
                  onResolve={(v) => patchComments([{ id: c.id, patch: { resolved: v } }])}
                  onDelete={async () => {
                    setActiveComment(null)
                    setComments(await window.api.removeComment(c.id))
                  }}
                  onEdit={(body) => patchComments([{ id: c.id, patch: { body } }])}
                  onSend={() => sendComments([c])}
                  onClose={() => setActiveComment(null)}
                  onReply={async (body) => {
                    const r = await window.api.replyComment(c.id, body)
                    if (r.error) notify(r.error)
                    else if (r.ok) setComments(r.ok)
                    return !r.error
                  }}
                />
              )
            }}
            history={editing.history}
            onUndo={editing.undo}
            onRedo={editing.redo}
            frameAgents={frameAgents}
            positions={positions}
            onMoveFrames={(moved) => {
              setPositions((p) => ({ ...p, ...moved }))
              window.api.setLayout(moved)
            }}
          />
          {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems()} onClose={() => setMenu(null)} />}
          {editing.toast && <div className="toast">{editing.toast}</div>}
          {project && stageMode === 'canvas' && (
            <Toolbar tool={tool} onTool={setTool} preset={preset} onPreset={setPreset} onImage={pickImage} openComments={openComments.length} />
          )}
          {status && !status.rulesCurrent && (
            <div className="setup-banner">
              <span>
                {status.hasRules ? (
                  <>The agent rules in this folder are from an older version of Shifty.</>
                ) : (
                  <>
                    This folder has no agent rules yet. Set up adds a Shifty section to{' '}
                    <code>CLAUDE.md</code> and <code>AGENTS.md</code>
                    {!status.hasTokens && <>, a starter <code>tokens.css</code></>}
                    {!status.hasDesignDir && <> and a <code>design/</code> folder</>}. Existing
                    text is kept.
                  </>
                )}
              </span>
              <button className="btn primary" onClick={setUp}>
                {status.hasRules ? 'Update' : 'Set up'}
              </button>
            </div>
          )}
          {setupMsg && status?.rulesCurrent && (
            <div className="setup-banner done" onAnimationEnd={() => setSetupMsg('')}>
              {setupMsg}
            </div>
          )}
        </section>
        {/* Slides in only when something is selected (and the canvas is showing). */}
        <div
          className={`inspector-wrap right-panel${project && stageMode === 'canvas' && (selection || sidePanel) ? ' open' : ''}`}
          aria-hidden={!(selection || sidePanel) || stageMode !== 'canvas'}
        >
          {sidePanel === 'comments' && (
            <CommentsPanel
              comments={comments}
              numbers={commentNumbers}
              frames={artboards}
              active={activeComment}
              showResolved={showResolved}
              agentName={agentName}
              onShowResolved={setShowResolved}
              onOpen={openComment}
              onResolve={(c, v) => patchComments([{ id: c.id, patch: { resolved: v } }])}
              onSendAll={() => sendComments(openComments)}
              onClose={() => setTool('move')}
              sync={commentSync}
              onRefresh={() => window.api.syncComments()}
              onShare={async (keep) => {
                const r = await window.api.shareComments(keep)
                if (r.error) notify(r.error)
              }}
            />
          )}
          {sidePanel === 'history' && project && (
            <HistoryPanel
              projectRoot={project.root}
              names={(f) =>
                f === 'tokens.css' ? 'tokens.css' : f === 'DESIGN.md' ? 'DESIGN.md' : (allFrames.find((x) => x.file === f)?.name ?? components.find((c) => c.file === f)?.title ?? f.split('/').pop()!.replace(/\.html?$/i, ''))
              }
              frameSize={(f) => allFrames.find((x) => x.file === f) ?? components.find((c) => c.file === f) ?? { width: 1440, height: 1024 }}
              notify={notify}
              onClose={() => setHistoryOpen(false)}
            />
          )}
          {!sidePanel && shown && (
            <Inspector
              selection={shown}
              artboard={artboards.find((a) => a.file === shown.file) ?? null}
              styles={editing.styles}
              tokens={editing.tokens}
              onStyle={editing.editStyle}
              onAttr={editing.editAttr}
              onFrameSize={(w, h) => editing.resizeFrame(shown.file, w, h)}
              onFrameTitle={(t) => editing.renameFrame(shown.file, t)}
              onFrameMeta={(name, content) => editing.setFrameMeta(shown.file, name, content)}
              count={selections.length}
              exportPrefs={exportPrefs}
              onExport={exportSelection}
              onExportAll={exportAllFrames}
              onCopyCode={copyCode}
              onAttrLive={editing.editAttrLive}
              onStylesAt={(items) => editing.editStyles(items.map((i) => ({ file: shown.file, ...i })))}
              onOps={(ops) => editing.applyOps(shown.file, ops)}
              onEditPoints={() => window.dispatchEvent(new Event('shifty:edit-points'))}
              onAddShader={editing.addShader}
              onRemoveShader={editing.removeShader}
              onSelectLayer={async (selector) => {
                const node = await queryNode(shown.file, selector)
                if (node) select({ ...shown, node })
              }}
              onAlign={editing.align}
              linkTargets={allFrames}
              onLink={setLink}
              onPresent={present}
              components={components}
              onCreateComponent={createComponent}
              onGoToMain={(name) => goToFile(`components/${name}.html`)}
              onDetachInstance={detachInstance}
              onResetInstance={resetInstance}
              onStylePer={editing.editStylePer}
              onRetag={editing.retagSelected}
              onAttrs={editing.editAttrs}
              readSource={editing.sourceOfSelected}
              onReplaceHtml={editing.replaceSelected}
              onPickImages={() => window.api.pickImages()}
              onCreateToken={async (name, value) => {
                const r = await window.api.setToken(name, value, 'light')
                if (r.error) notify(r.error)
                return !r.error
              }}
              editingText={!!editing.editingText}
              onFormat={(cmd, value) => editing.editingText && formatText(editing.editingText.file, cmd, value)}
            />
          )}
        </div>
        {!agentsCollapsed && (
          <div
            className="splitter"
            onPointerDown={onSplitterDown}
            onPointerMove={onSplitterMove}
            onPointerUp={onSplitterUp}
          />
        )}
        <Sidebar
          project={project}
          width={sidebarWidth}
          collapsed={agentsCollapsed}
          onCollapsed={setCollapsed}
        />
      </main>
    </div>
  )
}
