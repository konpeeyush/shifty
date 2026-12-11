import { useEffect, useMemo, useRef, useState } from 'react'
import type { RecentProject } from '../shared/types'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { Icon } from './icons'
import logo from './assets/logo.png'
import mark from './assets/mark.svg?raw'

interface Props {
  visible: boolean
  onNewProject: () => void
  onOpenFolder: () => void
  onOpenGitHub: () => void
  onOpen: (root: string) => void
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
function ago(ms: number) {
  if (!ms) return 'No frames yet'
  const s = (ms - Date.now()) / 1000
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31536000],
    ['month', 2592000],
    ['week', 604800],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60]
  ]
  for (const [u, secs] of units) if (Math.abs(s) >= secs) return `Edited ${rtf.format(Math.round(s / secs), u)}`
  return 'Edited just now'
}

const GAP = 120

/** Live, scaled-down preview of a project's first page, laid out like its canvas. */
function Preview({ p }: { p: RecentProject }) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const el = box.current!
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const placed = useMemo(() => {
    let x = Math.max(0, ...p.frames.filter((f) => f.x !== undefined).map((f) => f.x! + f.width + GAP))
    return p.frames.map((f) => {
      if (f.x !== undefined && f.y !== undefined) return { ...f, left: f.x, top: f.y }
      const r = { ...f, left: x, top: 0 }
      x += f.width + GAP
      return r
    })
  }, [p.frames])

  if (!placed.length) {
    return (
      <div className="preview empty" ref={box}>
        <Icon name="frame" size={22} />
      </div>
    )
  }
  const minX = Math.min(...placed.map((f) => f.left))
  const minY = Math.min(...placed.map((f) => f.top))
  const w = Math.max(...placed.map((f) => f.left + f.width)) - minX
  const h = Math.max(...placed.map((f) => f.top + f.height)) - minY
  const pad = 16
  const k = size.w ? Math.min((size.w - pad * 2) / w, (size.h - pad * 2) / h) : 0
  const ox = (size.w - w * k) / 2
  const oy = (size.h - h * k) / 2
  return (
    <div className="preview" ref={box}>
      {k > 0 &&
        placed.map((f) => (
          <div
            key={f.file}
            className="preview-frame"
            style={{
              left: ox + (f.left - minX) * k,
              top: oy + (f.top - minY) * k,
              width: f.width * k,
              height: f.height * k
            }}
          >
            <iframe
              title={f.name}
              loading="lazy"
              tabIndex={-1}
              src={`canvas://${p.host}/${f.file}?v=${encodeURIComponent(f.version)}&still=1`}
              width={f.width}
              height={f.height}
              style={{ transform: `scale(${k})` }}
            />
          </div>
        ))}
    </div>
  )
}

/** Home: recent local projects (Paper-style dashboard), new project, open folder. */
export function Home({ visible, onNewProject, onOpenFolder, onOpenGitHub, onOpen }: Props) {
  const [recents, setRecents] = useState<RecentProject[] | null>(null)
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<'grid' | 'list'>(() => (localStorage.getItem('homeMode') as 'grid' | 'list') || 'grid')
  const [menu, setMenu] = useState<{ x: number; y: number; p: RecentProject } | null>(null)
  const search = useRef<HTMLInputElement>(null)

  const load = () => window.api.listRecents().then(setRecents)
  useEffect(() => {
    if (visible) load()
  }, [visible])

  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.code === 'KeyF') {
        e.preventDefault()
        search.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible])

  const setView = (m: 'grid' | 'list') => {
    setMode(m)
    localStorage.setItem('homeMode', m)
  }

  const shown = (recents ?? []).filter(
    (p) => !query || p.name.toLowerCase().includes(query.toLowerCase()) || p.root.toLowerCase().includes(query.toLowerCase())
  )

  const menuItems = (p: RecentProject): MenuItem[] => [
    { label: 'Open', icon: 'folder', disabled: !p.exists, onClick: () => onOpen(p.root) },
    { label: 'Show in Finder', icon: 'finder', disabled: !p.exists, onClick: () => window.api.revealInFinder(p.root) },
    'separator',
    { label: 'Remove from recents', icon: 'close', onClick: () => window.api.removeRecent(p.root).then(load) }
  ]

  const card = (p: RecentProject) => (
    <button
      key={p.root}
      className={`project-card${p.exists ? '' : ' missing'}`}
      title={p.root}
      onClick={() => p.exists && onOpen(p.root)}
      onContextMenu={(e) => {
        e.preventDefault()
        setMenu({ x: e.clientX, y: e.clientY, p })
      }}
    >
      <div className="project-meta">
        <span className="project-name">{p.name}</span>
        <span className="dim">
          {p.exists ? `${ago(p.editedAt)} · ${p.frameCount} frame${p.frameCount === 1 ? '' : 's'}` : 'Folder not found'}
        </span>
      </div>
      {mode === 'grid' && (p.exists ? <Preview p={p} /> : (
          <div className="preview empty missing-preview">
            <Icon name="folderMissing" size={28} />
            <span>Moved or deleted</span>
            <span className="missing-hint">Right-click to remove it from Recents</span>
          </div>
        ))}
      {mode === 'list' && <span className="project-path dim">{p.root.replace(/^\/Users\/[^/]+/, '~')}</span>}
    </button>
  )

  return (
    <div className="home" style={{ display: visible ? undefined : 'none' }}>
      <nav className="home-nav">
        <div className="home-brand">
          <span className="home-brand-mark" aria-hidden dangerouslySetInnerHTML={{ __html: mark }} />
          Shifty
        </div>
        <label className="home-search">
          <Icon name="search" size={14} />
          <input ref={search} placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
          <kbd>⌘F</kbd>
        </label>
        <div className="home-nav-item on">
          <Icon name="clock" size={15} />
          Recents
        </div>
        <button className="home-nav-item" onClick={onNewProject}>
          <Icon name="add" size={15} />
          New project
        </button>
        <button className="home-nav-item" onClick={onOpenFolder}>
          <Icon name="folder" size={15} />
          Open folder…
        </button>
        <button className="home-nav-item" onClick={onOpenGitHub}>
          <Icon name="github" size={15} />
          Open from GitHub…
        </button>
        <span className="spacer" />
        <div className="home-foot dim">Projects are folders on this Mac. Only projects you put on GitHub are uploaded, to your own account.</div>
      </nav>

      <main className="home-main">
        <header className="home-head">
          <h1>Recents</h1>
          <span className="spacer" />
          <button className="btn light" onClick={onNewProject}>
            <Icon name="add" size={14} />
            New project
          </button>
          <div className="seg view-toggle">
            <button className={mode === 'grid' ? 'on' : ''} title="Grid" onClick={() => setView('grid')}>
              <Icon name="grid" size={14} />
            </button>
            <button className={mode === 'list' ? 'on' : ''} title="List" onClick={() => setView('list')}>
              <Icon name="list" size={14} />
            </button>
          </div>
        </header>

        {recents && !recents.length ? (
          <div className="home-welcome">
            <img className="home-welcome-logo" src={logo} alt="" draggable={false} />
            <h2>Welcome to Shifty</h2>
            <p className="dim">Design with the agent you already use. Start a project or open an existing folder.</p>
            <div className="home-welcome-actions">
              <button className="btn primary big" onClick={onNewProject}>
                <Icon name="add" size={16} />
                New project
              </button>
              <button className="btn big" onClick={onOpenFolder}>
                <Icon name="folder" size={16} />
                Open folder…
              </button>
              <button className="btn big" onClick={onOpenGitHub}>
                <Icon name="github" size={16} />
                Open from GitHub…
              </button>
            </div>
          </div>
        ) : (
          <div className={mode === 'grid' ? 'project-grid' : 'project-list'}>{shown.map(card)}</div>
        )}
        {recents && recents.length > 0 && !shown.length && <p className="dim home-none">No projects match “{query}”.</p>}
      </main>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.p)} onClose={() => setMenu(null)} />}
    </div>
  )
}
