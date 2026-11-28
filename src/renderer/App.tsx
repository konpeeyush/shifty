import { useCallback, useEffect, useRef, useState } from 'react'
import {
  FRAME_PRESETS,
  type Artboard,
  type FramePreset,
  type Page,
  type Project,
  type ProjectStatus,
  type Selection
} from '../shared/types'
import { onFrameReady, parentSelector, queryNode } from './bridge'
import { Canvas } from './Canvas'
import { LayersPanel } from './LayersPanel'
import { Sidebar } from './Sidebar'
import { Toolbar, type Tool } from './Toolbar'

const MIN_SIDEBAR = 300
const MAX_SIDEBAR = 900

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null
  return !!el?.closest?.('.sidebar, input, textarea, select, [contenteditable="true"]')
}

export function App() {
  const [project, setProject] = useState<Project | null>(null)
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
  const pendingSelect = useRef<string | null>(null)

  const [sidebarWidth, setSidebarWidth] = useState(
    () => Number(localStorage.getItem('sidebarWidth')) || 460
  )
  const [resizing, setResizing] = useState(false)
  const widthRef = useRef(sidebarWidth)

  const select = useCallback((sel: Selection | null) => {
    setSelectionState(sel)
    window.api.setSelection(sel)
  }, [])

  // ---------- project / pages / artboards ----------

  useEffect(() => {
    window.api.getProject().then(setProject)
    return window.api.onProjectOpened(setProject)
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
        setArtboards(a)
        setLoaded(true)
      })
    }
    load()
    const off = window.api.onProjectChanged(load)
    return () => {
      alive = false
      off()
    }
  }, [project?.root, page])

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

  const createFrame = useCallback(async () => {
    if (page === null) return
    const file = await window.api.createArtboard(page, preset)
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

  // ---------- shortcuts ----------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      const k = e.key.toLowerCase()
      if (k === 'v') setTool('move')
      else if (k === 'h') setTool('hand')
      else if (k === 'f' || k === 'a') setTool('frame')
      else if (e.key === 'Escape') {
        if (tool !== 'move') setTool('move')
        else selectParent()
      } else if (e.key === 'Enter') selectChild()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tool, selectParent, selectChild])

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
    <div className={`app ${window.api.platform}${resizing ? ' resizing' : ''}`}>
      <header className="titlebar">
        <span className="brand">driftcanvas</span>
        {project && (
          <span className="project" title={project.root}>
            {project.name}
          </span>
        )}
        <span className="spacer" />
        <button className="btn" onClick={() => window.api.openProject()}>
          Open folder…
        </button>
      </header>
      <main className="workspace">
        {project && (
          <LayersPanel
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
          />
        )}
        <section className="stage">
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
          />
          {project && (
            <Toolbar tool={tool} onTool={setTool} preset={preset} onPreset={setPreset} />
          )}
          {status && !status.rulesCurrent && (
            <div className="setup-banner">
              <span>
                {status.hasRules ? (
                  <>The agent rules in this folder are from an older version of driftcanvas.</>
                ) : (
                  <>
                    This folder has no agent rules yet. Set up adds a driftcanvas section to{' '}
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
        <div
          className="splitter"
          onPointerDown={onSplitterDown}
          onPointerMove={onSplitterMove}
          onPointerUp={onSplitterUp}
        />
        <Sidebar project={project} width={sidebarWidth} selection={selection} />
      </main>
    </div>
  )
}
