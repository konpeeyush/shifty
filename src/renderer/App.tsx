import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  FRAME_PRESETS,
  type Artboard,
  type FramePreset,
  type Page,
  type Project,
  type ProjectStatus,
  type Selection,
  type NodeInfo
} from '../shared/types'
import { onFrameReady, parentSelector, queryNode } from './bridge'
import { Canvas } from './Canvas'
import { LayersPanel } from './LayersPanel'
import { Sidebar } from './Sidebar'
import { Toolbar, type Tool } from './Toolbar'
import { Inspector } from './Inspector'
import { useEditing } from './useEditing'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { Home } from './Home'
import { DesignNav, DesignView, type DesignSection } from './DesignView'
import { ThemeList, type ThemeMode } from './Theme'
import { setFrameTheme } from './bridge'
import { Icon } from './icons'
import { ConfirmDialog } from './controls'
import { UpdateNotice } from './UpdateNotice'
import { SponsorButton, StarButton } from './StarButton'
import { useFrameAgents } from './agentActivity'
import { placeAt, isContainer } from './placement'
import { parentSelector as parentOf } from './bridge'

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
  const [loaded, setLoaded] = useState(false)
  const [selection, setSelectionState] = useState<Selection | null>(null)
  const [hover, setHover] = useState<Selection | null>(null)
  const [tool, setTool] = useState<Tool>('move')
  const [preset, setPreset] = useState<FramePreset>(FRAME_PRESETS[0])
  const [reveal, setReveal] = useState<{ file: string; n: number } | null>(null)
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({})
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

  const select = useCallback((sel: Selection | null) => {
    setSelectionState(sel)
    window.api.setSelection(sel)
  }, [])

  const editing = useEditing({ project, selection, select, setArtboards })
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
    window.api.listPages().then((ps) => {
      setPages(ps)
      const saved = localStorage.getItem(`page:${project.root}`)
      setPage(ps.find((p) => p.id === saved)?.id ?? ps[0]?.id ?? '')
    })
  }, [project?.root, select, refreshStatus])

  useEffect(() => {
    setArtboards([])
    setLoaded(false)
    setHover(null)
    if (!project || page === null) return
    localStorage.setItem(`page:${project.root}`, page)
    let alive = true
    const load = () => {
      window.api.listPages().then((ps) => alive && setPages(ps))
      window.api.listArtboards(page).then((a) => {
        if (!alive) return
        // Keep frames we just edited ourselves (already previewed) instead of reloading them.
        setArtboards((prev) =>
          a.map((x) => {
            const p = isSelfWrite(x.file) && prev.find((q) => q.file === x.file)
            return p ? { ...x, version: p.version } : x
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
    if (selection && loaded && !artboards.some((a) => a.file === selection.file)) select(null)
  }, [artboards, loaded, selection, select])

  // Re-measure the selected element when its artboard reloads.
  useEffect(
    () =>
      onFrameReady(async (file) => {
        const sel = selectionRef.current
        if (!sel || sel.file !== file || !sel.node) return
        const node = await queryNode(file, sel.node.selector)
        select({ ...sel, node })
      }),
    [select]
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

  const AGENT_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', aider: 'Aider', opencode: 'opencode' }
  const [agentName, setAgentName] = useState('the agent')
  useEffect(() => {
    window.api.detectAgents().then((a) => a[0] && setAgentName(AGENT_NAMES[a[0]] ?? a[0]))
  }, [])

  const RECT = '<div layer-name="Rectangle" style="width: 120px; height: 120px; background: #d9d9d9; flex-shrink: 0;"></div>'
  const TEXT = '<div layer-name="Text" style="font-size: 16px;">Text</div>'

  const placeTool = useCallback(
    async (t: 'rect' | 'text', file: string, node: NodeInfo | null, x: number, y: number) => {
      setTool('move')
      const { parent, index } = await placeAt(file, node, x, y)
      editing.insertNode(file, parent, index, t === 'rect' ? RECT : TEXT, t === 'text')
    },
    [editing]
  )

  /** Where images go when there is no pointer position: into / after the selection, else the first frame. */
  const imageTarget = async () => {
    const sel = selectionRef.current
    const file = sel?.file ?? artboards[0]?.file
    if (!file) return null
    const n = sel?.file === file ? sel.node : null
    if (n && isContainer(n)) return { file, parent: n.selector, index: n.childCount }
    if (n) {
      const own = Number(/:nth-child\((\d+)\)$/.exec(n.selector)?.[1] ?? 0)
      return { file, parent: parentOf(n.selector) ?? 'body', index: own }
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

  const ask = useCallback((text: string) => {
    window.dispatchEvent(new CustomEvent('shifty:ask', { detail: { text, selection: selectionRef.current } }))
  }, [])

  // ---------- actions shared by shortcuts and the context menu ----------

  const isFlex = /flex/.test(editing.styles?.computed.display ?? '')
  const isHidden = editing.styles?.computed.display === 'none'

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
        if (sel.node) editing.removeSelected()
        else editing.trashFrame(sel.file)
      },
      duplicate: async () => {
        const sel = selectionRef.current
        if (!sel) return
        if (sel.node) return editing.duplicateSelected()
        const created = await editing.duplicateFrame(sel.file)
        if (created) {
          pendingSelect.current = created
          setReveal({ file: created, n: Date.now() })
        }
      }
    }),
    [editing, isFlex, select]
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
      if (cmd && e.shiftKey && code === 'KeyR') return run(() => editing.paste('replace'))
      if (cmd && !e.shiftKey && code === 'KeyR') return run(act.rename)
      if (cmd && code === 'KeyD') return run(act.duplicate)
      if (cmd && e.shiftKey && code === 'KeyK') return run(pickImage)
      if (cmd && code === 'BracketRight') return run(() => editing.moveSelected('forward'))
      if (cmd && code === 'BracketLeft') return run(() => editing.moveSelected('backward'))
      if (cmd || e.altKey) return
      if (code === 'BracketRight') return run(() => editing.moveSelected('front'))
      if (code === 'BracketLeft') return run(() => editing.moveSelected('back'))
      if (e.shiftKey && code === 'KeyA') return run(act.toggleFlex)
      if (e.shiftKey && e.key === 'Escape') return run(act.deselect)
      if (e.key === 'Delete' || e.key === 'Backspace') return run(act.del)
      if (e.shiftKey) return
      const k = e.key.toLowerCase()
      if (e.key === '/' && selectionRef.current?.node) {
        e.preventDefault()
        window.dispatchEvent(new Event('shifty:open-ask'))
        return
      }
      if (k === 'r') setTool('rect')
      else if (k === 't') setTool('text')
      else if (k === 'v') setTool('move')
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
      // A copied image (screenshot, image from a browser) becomes an <img> in the design.
      if ([...(e.clipboardData?.items ?? [])].some((i) => i.type.startsWith('image/'))) {
        e.preventDefault()
        const a = await window.api.clipboardImage()
        if (a) insertImagesHere([a])
        return
      }
      if (!selectionRef.current) return
      e.preventDefault()
      editing.paste('after', e.clipboardData?.getData('text/plain'))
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
      const cur = selectionRef.current
      const inside =
        cur && target && cur.file === target.file &&
        (!cur.node || (target.node && (target.node.selector === cur.node.selector || target.node.selector.startsWith(cur.node.selector + ' > '))))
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
    if (!sel.node) {
      return [
        { label: 'Select children', icon: 'layerBox', shortcut: 'Enter', onClick: selectChild },
        { label: 'Deselect', icon: 'close', shortcut: '⇧Esc', onClick: act.deselect },
        'separator',
        { label: 'Paste into frame', icon: 'file', shortcut: '⌘V', onClick: () => editing.paste() },
        'separator',
        { label: 'Rename', icon: 'rename', shortcut: '⌘R', onClick: act.rename },
        { label: 'Duplicate frame', icon: 'copy', shortcut: '⌘D', onClick: act.duplicate },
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
          { label: 'HTML', onClick: editing.copy },
          { label: 'CSS', onClick: () => editing.copyAs('css') },
          { label: 'Selector', onClick: () => editing.copyAs('selector') },
          { label: 'Layer path', onClick: () => editing.copyAs('path') }
        ]
      },
      'separator',
      { label: 'Paste', shortcut: '⌘V', onClick: () => editing.paste() },
      { label: 'Paste to replace', shortcut: '⇧⌘R', onClick: () => editing.paste('replace') },
      { label: 'Duplicate', shortcut: '⌘D', onClick: act.duplicate },
      'separator',
      { label: 'Copy styles', shortcut: '⌥⌘C', onClick: editing.copyStyles },
      { label: 'Paste styles', shortcut: '⌥⌘V', disabled: !editing.hasCopiedStyles, onClick: editing.pasteStyles },
      'separator',
      { label: 'Rename', shortcut: '⌘R', onClick: act.rename },
      { label: 'Frame selection', shortcut: '⌥⌘G', onClick: editing.wrapSelected },
      { label: isFlex ? 'Remove flex' : 'Add flex', shortcut: '⇧A', onClick: act.toggleFlex },
      { label: 'Ungroup', shortcut: '⇧⌘G', disabled: !node.childCount, onClick: editing.unwrapSelected },
      'separator',
      { label: 'Bring to front', shortcut: ']', onClick: () => editing.moveSelected('front') },
      { label: 'Send to back', shortcut: '[', onClick: () => editing.moveSelected('back') },
      { label: 'Move forward', shortcut: '⌘]', onClick: () => editing.moveSelected('forward') },
      { label: 'Move backward', shortcut: '⌘[', onClick: () => editing.moveSelected('backward') },
      'separator',
      { label: isHidden ? 'Show' : 'Hide', shortcut: '⇧⌘H', onClick: editing.toggleHidden },
      { label: 'Delete', shortcut: '⌫', danger: true, onClick: act.del }
    ]
  }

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
        <SponsorButton />
        <StarButton />
      </header>
      <Home
        visible={home}
        onNewProject={async () => {
          const r = await window.api.createProject()
          if (r.error) notify(r.error)
        }}
        onOpenFolder={() => window.api.openProject()}
        onOpen={async (root) => {
          if (project?.root === root) return setOnHome(false)
          const r = await window.api.openProjectPath(root)
          if (r.error) notify(r.error)
        }}
      />
      {notice && <div className="toast app-toast">{notice}</div>}
      <UpdateNotice />
      <main className="workspace" style={{ display: home ? 'none' : undefined }}>
        {project && leftCollapsed && (
          <div className="left-rail">
            <button className="rail-btn" title="Show sidebar" onClick={() => setLeftCollapsed(false)}>
              <Icon name="sidebarLeftOpen" size={18} />
            </button>
          </div>
        )}
        {project && (
          <div className={`left-wrap${leftCollapsed ? ' collapsed' : ''}`} aria-hidden={leftCollapsed}>
          <LayersPanel
            projectName={project.name}
            onCollapse={() => setLeftCollapsed(true)}
            theme={<ThemeList mode={themeMode} onMode={setThemeMode} />}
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
            onSelect={select}
            onHover={setHover}
            onContextMenu={openMenu}
            onPageMenu={(p, x, y) => setPageMenu({ x, y, page: p })}
            renamingPage={renamingPage}
            onRenamingPage={setRenamingPage}
            onRenamePage={renamePage}
            onMoveNode={editing.moveNodeTo}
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
            artboards={artboards}
            loaded={loaded}
            selection={selection}
            hover={hover}
            tool={tool}
            reveal={reveal}
            onSelect={select}
            onHover={setHover}
            onCreateFrame={createFrame}
            editingText={editing.editingText?.file ?? null}
            onEditText={editing.beginTextEdit}
            onResizeNode={editing.resizeNode}
            onResizeFrame={editing.resizeFrame}
            onContextMenu={openMenu}
            onAddFrame={createFrame}
            onPlace={placeTool}
            onDropFiles={async (paths, file, node, x, y) => {
              const assets = await window.api.importAssets(paths)
              if (!assets.length) return notify('Only images can be dropped (png, jpg, gif, webp, svg, avif).')
              const { parent, index } = await placeAt(file, node, x, y)
              editing.insertImages(file, parent, index, assets)
            }}
            onReorder={editing.moveNodeTo}
            onMoveAbsolute={(left, top) => editing.editStyle({ left: `${left}px`, top: `${top}px` })}
            agentName={agentName}
            onAsk={ask}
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
            <Toolbar tool={tool} onTool={setTool} preset={preset} onPreset={setPreset} onImage={pickImage} />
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
          className={`inspector-wrap right-panel${project && stageMode === 'canvas' && selection ? ' open' : ''}`}
          aria-hidden={!selection || stageMode !== 'canvas'}
        >
          {shown && (
            <Inspector
              selection={shown}
              artboard={artboards.find((a) => a.file === shown.file) ?? null}
              styles={editing.styles}
              tokens={editing.tokens}
              onStyle={editing.editStyle}
              onAttr={editing.editAttr}
              onFrameSize={(w, h) => editing.resizeFrame(shown.file, w, h)}
              onFrameTitle={(t) => editing.renameFrame(shown.file, t)}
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
