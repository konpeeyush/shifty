import { useEffect, useRef, useState } from 'react'
import { COMPONENTS_PAGE, type Artboard, type LayerNode, type Page, type Selection } from '../shared/types'
import { layerTree, onFrameReady, queryNode } from './bridge'
import { Icon, type IconName } from './icons'

interface Props {
  pages: Page[]
  page: string | null
  onPage: (id: string) => void
  onCreatePage: (name: string) => void
  artboards: Artboard[]
  selection: Selection | null
  /** Everything selected (multi-select) */
  selections: Selection[]
  onSelect: (sel: Selection | null) => void
  /** Shift-click: add to / remove from the selection */
  onToggleSelect: (sel: Selection) => void
  onToggleLock: (file: string, selector: string, locked: boolean) => void
  onHover: (sel: Selection | null) => void
  onContextMenu: (target: Selection | null, x: number, y: number) => void
  onPageMenu: (page: Page, x: number, y: number) => void
  /** Page id being renamed inline, or null */
  renamingPage: string | null
  onRenamingPage: (id: string | null) => void
  onRenamePage: (id: string, name: string) => void
  /** Drag & drop in the tree: move `selector` to child `index` of `parent` */
  onMoveNode: (file: string, selector: string, parent: string, index: number) => void
  projectName: string
  /** Content of the Theme tab (the token list) */
  theme: React.ReactNode
  /** Content of the Assets tab (icon library) */
  assets: React.ReactNode
  /** Content of the Source tab (GitHub source control) */
  source: React.ReactNode
  /** Bottom of the rail: the GitHub account button */
  account: (openSource: () => void) => React.ReactNode
  onCollapse: () => void
  /** Design mode: show this (the Brief / Theme / References list) instead of the tabs */
  designNav?: React.ReactNode
}

type Zone = 'before' | 'after' | 'inside'
const nth = (selector: string) => Number(/:nth-child\((\d+)\)$/.exec(selector)?.[1] ?? 1) - 1
const parentOfSel = (selector: string) => {
  const i = selector.lastIndexOf(' > ')
  return i === -1 ? 'body' : selector.slice(0, i)
}

const Chevron = ({ open }: { open: boolean }) => (
  <span className={`chevron${open ? ' open' : ''}`}>
    <Icon name="chevron" size={10} strokeWidth={2} />
  </span>
)

const glyph = (n: LayerNode): IconName =>
  n.component ? 'component' : n.text ? 'layerText' : n.tag === 'svg' ? 'layerVector' : n.tag === 'img' ? 'layerImage' : 'layerBox'

/** Is `ancestor` a strict ancestor selector of `selector`? */
const contains = (ancestor: string, selector: string) => selector.startsWith(ancestor + ' > ')

export function LayersPanel(props: Props) {
  const { pages, page, onPage, onCreatePage, artboards, selection, selections, onSelect, onToggleSelect, onToggleLock, onHover, onContextMenu, onPageMenu } = props
  const { renamingPage, onRenamingPage, onRenamePage, onMoveNode, theme, assets, source, account, onCollapse, designNav } = props
  type Tab = 'design' | 'theme' | 'assets' | 'source'
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem('leftTab') as Tab) || 'design')
  const [pagesOpen, setPagesOpen] = useState(() => localStorage.getItem('pagesOpen') !== '0')
  const pickTab = (t: Tab) => {
    setTab(t)
    localStorage.setItem('leftTab', t)
  }
  const togglePages = () => {
    setPagesOpen((o) => {
      localStorage.setItem('pagesOpen', o ? '0' : '1')
      return !o
    })
  }
  const dragged = useRef<{ file: string; selector: string } | null>(null)
  const [hint, setHint] = useState<{ key: string; zone: Zone } | null>(null)

  const zoneFor = (e: React.DragEvent, canNest: boolean): Zone => {
    const r = e.currentTarget.getBoundingClientRect()
    const f = (e.clientY - r.top) / r.height
    if (canNest) return f < 0.3 ? 'before' : f > 0.7 ? 'after' : 'inside'
    return f < 0.5 ? 'before' : 'after'
  }

  const dropOn = (a: Artboard, n: LayerNode, zone: Zone) => {
    const d = dragged.current
    if (!d || d.file !== a.file) return
    let parent = zone === 'inside' ? n.selector : parentOfSel(n.selector)
    let index = zone === 'inside' ? n.children.length : nth(n.selector) + (zone === 'after' ? 1 : 0)
    // The dragged layer itself doesn't count when it sits earlier in the same parent.
    if (parentOfSel(d.selector) === parent && nth(d.selector) < index) index--
    if (zone === 'inside' && parentOfSel(d.selector) === n.selector) index = n.children.length - 1
    onMoveNode(a.file, d.selector, parent, Math.max(0, index))
  }
  const [adding, setAdding] = useState(false)
  const [newName, setNewName] = useState('')
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [trees, setTrees] = useState<Record<string, LayerNode[]>>({})

  const loadTree = (file: string) =>
    layerTree(file).then((t) => t && setTrees((m) => ({ ...m, [file]: t })))

  // Expand the selected artboard and keep its tree fresh as the file changes.
  useEffect(() => {
    if (selection) setOpen((o) => (o[selection.file] ? o : { ...o, [selection.file]: true }))
  }, [selection?.file])

  useEffect(() => {
    for (const a of artboards) if (open[a.file]) loadTree(a.file)
  }, [open, artboards])

  useEffect(() => onFrameReady((file) => open[file] && loadTree(file)), [open])

  const submitPage = () => {
    const name = newName.trim()
    if (name) onCreatePage(name)
    setAdding(false)
    setNewName('')
  }

  const pickNode = async (a: Artboard, selector: string, additive = false) => {
    const sel = { file: a.file, artboard: a.name, node: await queryNode(a.file, selector) }
    if (additive && sel.node) onToggleSelect(sel)
    else onSelect(sel)
  }
  const isSelected = (file: string, selector: string | null) =>
    selections.some((s) => s.file === file && (s.node?.selector ?? null) === selector)
  const hoverNode = async (a: Artboard, selector: string | null) =>
    onHover({ file: a.file, artboard: a.name, node: selector ? await queryNode(a.file, selector) : null })

  const renderNode = (a: Artboard, n: LayerNode, depth: number) => {
    const key = `${a.file}|${n.selector}`
    const selected = isSelected(a.file, n.selector)
    const hasKids = n.children.length > 0
    const holdsSelection =
      selection?.file === a.file && !!selection.node && contains(n.selector, selection.node.selector)
    const expanded = hasKids && (collapsed[key] === false || (collapsed[key] === undefined && holdsSelection))
    return (
      <div key={key}>
        <div
          draggable
          onDragStart={(e) => {
            dragged.current = { file: a.file, selector: n.selector }
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('text/plain', n.name)
          }}
          onDragEnd={() => {
            dragged.current = null
            setHint(null)
          }}
          onDragOver={(e) => {
            const d = dragged.current
            // same frame only, and never onto itself or into its own children
            if (!d || d.file !== a.file || n.selector === d.selector || n.selector.startsWith(d.selector + ' > ')) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            const zone = zoneFor(e, !n.text && !/^(img|svg|input|br|hr)$/.test(n.tag))
            if (hint?.key !== key || hint.zone !== zone) setHint({ key, zone })
          }}
          onDragLeave={() => hint?.key === key && setHint(null)}
          onDrop={(e) => {
            e.preventDefault()
            const z = hint?.key === key ? hint.zone : 'after'
            setHint(null)
            dropOn(a, n, z)
          }}
          className={`layer-row${n.component ? ' instance' : ''}${selected ? ' selected' : ''}${holdsSelection ? ' ancestor' : ''}${n.hidden ? ' hidden-layer' : ''}${n.locked ? ' locked-layer' : ''}${hint?.key === key ? ` drop-${hint.zone}` : ''}`}
          style={{ paddingLeft: 12 + depth * 12 }}
          onClick={(e) => pickNode(a, n.selector, e.shiftKey)}
          onContextMenu={async (e) => {
            e.preventDefault()
            const { clientX: x, clientY: y } = e
            onContextMenu({ file: a.file, artboard: a.name, node: await queryNode(a.file, n.selector) }, x, y)
          }}
          onMouseEnter={() => hoverNode(a, n.selector)}
          onMouseLeave={() => onHover(null)}
        >
          <span
            className="twisty"
            onClick={(e) => {
              e.stopPropagation()
              if (hasKids) setCollapsed((c) => ({ ...c, [key]: expanded }))
            }}
          >
            {hasKids && <Chevron open={expanded} />}
          </span>
          <span className="layer-glyph">
            <Icon name={glyph(n)} size={13} />
          </span>
          <span className="layer-name">{n.name}</span>
          <button
            className={`icon-btn tiny layer-lock${n.locked ? ' on' : ''}`}
            title={n.locked ? 'Unlock (⇧⌘L)' : 'Lock (⇧⌘L)'}
            onClick={(e) => {
              e.stopPropagation()
              onToggleLock(a.file, n.selector, n.locked)
            }}
          >
            <Icon name={n.locked ? 'lock' : 'unlock'} size={12} />
          </button>
        </div>
        {expanded && n.children.map((c) => renderNode(a, c, depth + 1))}
      </div>
    )
  }

  const RAIL: { id: Tab; icon: IconName; label: string }[] = [
    { id: 'design', icon: 'layers', label: 'Layers' },
    { id: 'theme', icon: 'palette', label: 'Theme' },
    { id: 'assets', icon: 'shapes', label: 'Assets' },
    { id: 'source', icon: 'gitBranch', label: 'Source control' }
  ]
  return (
    <aside className="layers">
      <nav className="left-rail" aria-label="Sidebar">
        {RAIL.map((r) => (
          <button
            key={r.id}
            className={`rail-btn${!designNav && tab === r.id ? ' on' : ''}`}
            title={r.label}
            aria-pressed={!designNav && tab === r.id}
            disabled={!!designNav}
            onClick={() => pickTab(r.id)}
          >
            <Icon name={r.icon} size={18} />
          </button>
        ))}
        <span className="rail-gap" />
        {account(() => pickTab('source'))}
      </nav>
      <div className="left-main">
      <div className="left-head">
        <span className="left-title">{designNav ? 'Design' : RAIL.find((r) => r.id === tab)?.label}</span>
        <button className="icon-btn" title="Hide sidebar" onClick={onCollapse}>
          <Icon name="sidebarLeft" size={16} />
        </button>
      </div>
      {designNav ?? (
      <>
      {tab === 'theme' ? (
        theme
      ) : tab === 'assets' ? (
        assets
      ) : tab === 'source' ? (
        source
      ) : (
      <>
      <div className="panel-section">
        <div className="panel-head">
          <button className="section-toggle" onClick={togglePages} aria-expanded={pagesOpen}>
            <span className={`chevron${pagesOpen ? ' open' : ''}`}>
              <Icon name="chevron" size={10} strokeWidth={2} />
            </span>
            Pages
          </button>
          <button className="btn icon small" title="Add page" onClick={() => (setPagesOpen(true), setAdding(true))}>
            <Icon name="add" size={14} />
          </button>
        </div>
        {pagesOpen && pages.map((p) =>
          renamingPage === p.id ? (
            <input
              key={p.id || '(root)'}
              className="page-input"
              autoFocus
              defaultValue={p.name}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                if (e.key === 'Escape') onRenamingPage(null)
              }}
              onBlur={(e) => {
                const v = e.target.value.trim()
                if (v && v !== p.name) onRenamePage(p.id, v)
                else onRenamingPage(null)
              }}
            />
          ) : (
          <div
            key={p.id || '(root)'}
            className={`page-row${p.id === page ? ' selected' : ''}${p.id === COMPONENTS_PAGE ? ' components-page' : ''}`}
            onClick={() => onPage(p.id)}
            onDoubleClick={() => p.id !== COMPONENTS_PAGE && onRenamingPage(p.id)}
            onContextMenu={(e) => {
              e.preventDefault()
              if (p.id !== COMPONENTS_PAGE) onPageMenu(p, e.clientX, e.clientY)
            }}
            title={p.id === COMPONENTS_PAGE ? 'components/ — main components; edits update every instance' : p.id ? `design/${p.id}/` : 'design/'}
          >
            {p.id === COMPONENTS_PAGE && <Icon name="component" size={12} />}
            {p.name}
          </div>
          )
        )}
        {adding && (
          <input
            className="page-input"
            autoFocus
            placeholder="Page name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitPage()
              if (e.key === 'Escape') {
                setAdding(false)
                setNewName('')
              }
            }}
            onBlur={submitPage}
          />
        )}
      </div>

      <div className="panel-section grow">
        <div className="panel-head">
          <span>Layers</span>
        </div>
        <div className="layer-list">
          {artboards.map((a) => {
            const isOpen = !!open[a.file]
            const selected = isSelected(a.file, null)
            return (
              <div key={a.file}>
                <div
                  className={`layer-row frame${selected ? ' selected' : ''}${
                    selection?.file === a.file && selection.node ? ' ancestor' : ''
                  }`}
                  onClick={(e) => {
                    const sel = { file: a.file, artboard: a.name, node: null }
                    if (e.shiftKey) onToggleSelect(sel)
                    else onSelect(sel)
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    onContextMenu({ file: a.file, artboard: a.name, node: null }, e.clientX, e.clientY)
                  }}
                  onMouseEnter={() => hoverNode(a, null)}
                  onMouseLeave={() => onHover(null)}
                  title={a.file}
                >
                  <span
                    className="twisty"
                    onClick={(e) => {
                      e.stopPropagation()
                      setOpen((o) => ({ ...o, [a.file]: !isOpen }))
                    }}
                  >
                    <Chevron open={isOpen} />
                  </span>
                  <span className="layer-glyph">
                    <Icon name={a.file.startsWith('components/') ? 'component' : 'frame'} size={13} />
                  </span>
                  <span className="layer-name">{a.name}</span>
                </div>
                {isOpen && trees[a.file]?.map((n) => renderNode(a, n, 1))}
              </div>
            )
          })}
          {!artboards.length && <div className="layer-empty">No frames on this page</div>}
        </div>
      </div>
      </>
      )}
      </>
      )}
      </div>
    </aside>
  )
}
