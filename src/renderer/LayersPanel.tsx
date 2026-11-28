import { useEffect, useState } from 'react'
import type { Artboard, LayerNode, Page, Selection } from '../shared/types'
import { layerTree, onFrameReady, queryNode } from './bridge'
import { Icon, type IconName } from './icons'

interface Props {
  pages: Page[]
  page: string | null
  onPage: (id: string) => void
  onCreatePage: (name: string) => void
  artboards: Artboard[]
  selection: Selection | null
  onSelect: (sel: Selection | null) => void
  onHover: (sel: Selection | null) => void
  onContextMenu: (target: Selection | null, x: number, y: number) => void
  onPageMenu: (page: Page, x: number, y: number) => void
}

const Chevron = ({ open }: { open: boolean }) => (
  <span className={`chevron${open ? ' open' : ''}`}>
    <Icon name="chevron" size={10} strokeWidth={2} />
  </span>
)

const glyph = (n: LayerNode): IconName =>
  n.text ? 'layerText' : n.tag === 'svg' ? 'layerVector' : n.tag === 'img' ? 'layerImage' : 'layerBox'

/** Is `ancestor` a strict ancestor selector of `selector`? */
const contains = (ancestor: string, selector: string) => selector.startsWith(ancestor + ' > ')

export function LayersPanel(props: Props) {
  const { pages, page, onPage, onCreatePage, artboards, selection, onSelect, onHover, onContextMenu, onPageMenu } = props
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

  const pickNode = async (a: Artboard, selector: string) =>
    onSelect({ file: a.file, artboard: a.name, node: await queryNode(a.file, selector) })
  const hoverNode = async (a: Artboard, selector: string | null) =>
    onHover({ file: a.file, artboard: a.name, node: selector ? await queryNode(a.file, selector) : null })

  const renderNode = (a: Artboard, n: LayerNode, depth: number) => {
    const key = `${a.file}|${n.selector}`
    const selected = selection?.file === a.file && selection.node?.selector === n.selector
    const hasKids = n.children.length > 0
    const holdsSelection =
      selection?.file === a.file && !!selection.node && contains(n.selector, selection.node.selector)
    const expanded = hasKids && (collapsed[key] === false || (collapsed[key] === undefined && holdsSelection))
    return (
      <div key={key}>
        <div
          className={`layer-row${selected ? ' selected' : ''}${holdsSelection ? ' ancestor' : ''}${n.hidden ? ' hidden-layer' : ''}`}
          style={{ paddingLeft: 12 + depth * 12 }}
          onClick={() => pickNode(a, n.selector)}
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
        </div>
        {expanded && n.children.map((c) => renderNode(a, c, depth + 1))}
      </div>
    )
  }

  return (
    <aside className="layers">
      <div className="panel-section">
        <div className="panel-head">
          <span>Pages</span>
          <button className="btn icon small" title="Add page" onClick={() => setAdding(true)}>
            <Icon name="add" size={14} />
          </button>
        </div>
        {pages.map((p) => (
          <div
            key={p.id || '(root)'}
            className={`page-row${p.id === page ? ' selected' : ''}`}
            onClick={() => onPage(p.id)}
            onContextMenu={(e) => {
              e.preventDefault()
              onPageMenu(p, e.clientX, e.clientY)
            }}
            title={p.id ? `design/${p.id}/` : 'design/'}
          >
            {p.name}
          </div>
        ))}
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
            const selected = selection?.file === a.file && !selection.node
            return (
              <div key={a.file}>
                <div
                  className={`layer-row frame${selected ? ' selected' : ''}${
                    selection?.file === a.file && selection.node ? ' ancestor' : ''
                  }`}
                  onClick={() => onSelect({ file: a.file, artboard: a.name, node: null })}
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
                    <Icon name="frame" size={13} />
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
    </aside>
  )
}
