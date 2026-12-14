import { useEffect, useMemo, useRef, useState } from 'react'
import { COMPONENTS_PAGE, type Artboard, type Comment, type LayerNode, type Page, type Selection } from '../shared/types'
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
  /** Drag & drop in the tree: move (or with ⌥ copy) layers to child `index` of `parent`, in any frame */
  onMoveNodes: (items: { file: string; selector: string }[], to: { file: string; parent: string; index: number }, copy: boolean) => void
  /** Inline rename of a layer (empty removes layer-name) */
  onRenameLayer: (file: string, selector: string, name: string) => void
  /** Inline rename of a frame (its <title>) */
  onRenameFrame: (file: string, title: string) => void
  /** Eye button: hide / show layers (`hide` per layer) */
  onSetHidden: (targets: { file: string; selector: string; hide: boolean }[]) => void
  /** Open comments, counted on their layers' rows */
  comments: Comment[]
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

/** Shapes inside an SVG, by tag. */
const VECTOR_GLYPH: Record<string, IconName> = {
  path: 'layerPath',
  polyline: 'layerPath',
  g: 'layerGroup',
  circle: 'ellipseTool',
  ellipse: 'ellipseTool',
  rect: 'layerBox',
  line: 'lineTool',
  polygon: 'polygonTool',
  text: 'layerText'
}

const glyph = (n: LayerNode): IconName =>
  VECTOR_GLYPH[n.tag] && n.tag !== 'text' ? VECTOR_GLYPH[n.tag] : n.component
    ? 'component'
    : n.text
      ? 'layerText'
      : n.tag === 'svg'
        ? 'layerVector'
        : n.tag === 'img'
          ? 'layerImage'
          : n.layout === 'row'
            ? 'layoutRow'
            : n.layout === 'column'
              ? 'layoutColumn'
              : 'layerBox'

/** Is `ancestor` a strict ancestor selector of `selector`? */
const contains = (ancestor: string, selector: string) => selector.startsWith(ancestor + ' > ')
const canNest = (n: LayerNode) => !n.text && !/^(img|svg|input|textarea|select|br|hr|video|canvas|iframe)$/.test(n.tag)

/** One visible row of the list, in order (frames and layers). */
type Row =
  | { kind: 'frame'; key: string; a: Artboard }
  | { kind: 'node'; key: string; a: Artboard; n: LayerNode; depth: number; parent: string | null; siblings: LayerNode[]; expanded: boolean; hit: boolean }

export function LayersPanel(props: Props) {
  const { pages, page, onPage, onCreatePage, artboards, selection, selections, onSelect, onToggleSelect, onToggleLock, onHover, onContextMenu, onPageMenu } = props
  const { renamingPage, onRenamingPage, onRenamePage, onMoveNodes, onRenameLayer, onRenameFrame, onSetHidden, comments, theme, assets, source, account, onCollapse, designNav } = props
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
  const dragged = useRef<{ items: { file: string; selector: string }[] } | null>(null)
  const [hint, setHint] = useState<{ key: string; zone: Zone } | null>(null)
  /** Container being hovered during a drag, opened after a moment */
  const hoverOpen = useRef<{ key: string; timer: number } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  /** Esc in the rename field: the blur that follows must not save */
  const renameCancelled = useRef(false)
  const [query, setQuery] = useState('')

  const zoneFor = (e: React.DragEvent, nest: boolean): Zone => {
    const r = e.currentTarget.getBoundingClientRect()
    const f = (e.clientY - r.top) / r.height
    if (nest) return f < 0.3 ? 'before' : f > 0.7 ? 'after' : 'inside'
    return f < 0.5 ? 'before' : 'after'
  }

  const [adding, setAdding] = useState(false)
  const [newName, setNewName] = useState('')
  const [open, setOpen] = useState<Record<string, boolean>>({})
  /** true = collapsed, false = expanded, missing = open only while it holds the selection */
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [trees, setTrees] = useState<Record<string, LayerNode[]>>({})

  const loadTree = (file: string) => layerTree(file).then((t) => t && setTrees((m) => ({ ...m, [file]: t })))

  // Every frame's tree is loaded up front (cheap JSON) and kept fresh as files change.
  const files = artboards.map((a) => `${a.file}@${a.version}`).join('|')
  useEffect(() => {
    for (const a of artboards) loadTree(a.file)
  }, [files])
  const onPageFiles = useRef(new Set<string>())
  onPageFiles.current = new Set(artboards.map((a) => a.file))
  useEffect(() => onFrameReady((file) => onPageFiles.current.has(file) && loadTree(file)), [])

  // Selecting a layer opens its frame and every collapsed ancestor, then scrolls its row into view.
  useEffect(() => {
    if (!selection) return
    setOpen((o) => (o[selection.file] ? o : { ...o, [selection.file]: true }))
    const sel = selection.node?.selector
    if (sel)
      setCollapsed((c) => {
        const keys = Object.keys(c).filter((k) => c[k] && k.startsWith(selection.file + '|') && contains(k.slice(selection.file.length + 1), sel))
        if (!keys.length) return c
        const next = { ...c }
        for (const k of keys) delete next[k]
        return next
      })
  }, [selection?.file, selection?.node?.selector])
  const selKey = selection ? `${selection.file}|${selection.node?.selector ?? ''}` : ''
  useEffect(() => {
    if (!selKey) return
    const id = requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(selKey)}"]`)?.scrollIntoView({ block: 'nearest' }))
    return () => cancelAnimationFrame(id)
  }, [selKey, trees, open])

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
  const pickFrame = (a: Artboard, additive = false) => {
    const sel = { file: a.file, artboard: a.name, node: null }
    if (additive) onToggleSelect(sel)
    else onSelect(sel)
  }
  const isSelected = (file: string, selector: string | null) =>
    selections.some((s) => s.file === file && (s.node?.selector ?? null) === selector)
  const hoverNode = async (a: Artboard, selector: string | null) =>
    onHover({ file: a.file, artboard: a.name, node: selector ? await queryNode(a.file, selector) : null })

  // ---------- search ----------

  const q = query.trim().toLowerCase()
  const matches = (n: LayerNode) =>
    n.name.toLowerCase().includes(q) || n.tag === q || !!n.content?.toLowerCase().includes(q) || !!n.component?.toLowerCase().includes(q)
  /** With a query: the keys of matching layers and of every layer above one (kept visible). */
  const found = useMemo(() => {
    if (!q) return null
    const hits = new Set<string>()
    const keep = new Set<string>()
    const walk = (file: string, n: LayerNode): boolean => {
      let any = false
      for (const c of n.children) any = walk(file, c) || any
      const key = `${file}|${n.selector}`
      if (matches(n)) hits.add(key)
      if (any || hits.has(key)) keep.add(key)
      return any || hits.has(key)
    }
    for (const a of artboards) for (const n of trees[a.file] ?? []) walk(a.file, n)
    return { hits, keep }
  }, [q, trees, artboards])

  // ---------- the visible rows, in order ----------

  const rows = useMemo(() => {
    const out: Row[] = []
    const add = (a: Artboard, list: LayerNode[], depth: number, parent: string | null) => {
      for (const n of list) {
        const key = `${a.file}|${n.selector}`
        if (found && !found.keep.has(key)) continue
        const hasKids = n.children.length > 0
        const holds = selection?.file === a.file && !!selection.node && contains(n.selector, selection.node.selector)
        const expanded = found
          ? n.children.some((c) => found.keep.has(`${a.file}|${c.selector}`))
          : hasKids && (collapsed[key] === false || (collapsed[key] === undefined && holds))
        out.push({ kind: 'node', key, a, n, depth, parent, siblings: list, expanded, hit: !!found?.hits.has(key) })
        if (expanded) add(a, n.children, depth + 1, n.selector)
      }
    }
    for (const a of artboards) {
      const tree = trees[a.file] ?? []
      if (found && !tree.some((n) => found.keep.has(`${a.file}|${n.selector}`))) continue
      out.push({ kind: 'frame', key: `${a.file}|`, a })
      if (found || open[a.file]) add(a, tree, 1, null)
    }
    return out
  }, [artboards, trees, found, open, collapsed, selection?.file, selection?.node?.selector])

  const counts = useMemo(() => {
    const m = new Map<string, number>()
    for (const c of comments) if (!c.resolved) m.set(`${c.file}|${c.selector ?? ''}`, (m.get(`${c.file}|${c.selector ?? ''}`) ?? 0) + 1)
    return m
  }, [comments])

  const selectRow = (r: Row, additive = false) => (r.kind === 'frame' ? pickFrame(r.a, additive) : pickNode(r.a, r.n.selector, additive))

  // ---------- keyboard (the list is a focus area) ----------

  const onListKey = (e: React.KeyboardEvent) => {
    if (renaming) return
    const i = rows.findIndex((r) => r.key === selKey)
    const cur = rows[i]
    const handled = () => {
      e.preventDefault()
      e.stopPropagation()
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      handled()
      const next = rows[i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]
      if (!next) return
      // ⇧ extends the selection (the new row joins; the primary stays the last one picked).
      if (e.shiftKey && !isSelected(next.a.file, next.kind === 'frame' ? null : next.n.selector)) return selectRow(next, true)
      if (!e.shiftKey) selectRow(next)
      return
    }
    if (!cur) return
    if (e.key === 'ArrowRight') {
      handled()
      if (cur.kind === 'frame') {
        if (!open[cur.a.file]) setOpen((o) => ({ ...o, [cur.a.file]: true }))
        else if (rows[i + 1]?.kind === 'node') selectRow(rows[i + 1])
      } else if (cur.n.children.length) {
        if (!cur.expanded) setCollapsed((c) => ({ ...c, [cur.key]: false }))
        else selectRow(rows[i + 1])
      }
    } else if (e.key === 'ArrowLeft') {
      handled()
      if (cur.kind === 'frame') setOpen((o) => ({ ...o, [cur.a.file]: false }))
      else if (cur.expanded) setCollapsed((c) => ({ ...c, [cur.key]: true }))
      else if (cur.parent) pickNode(cur.a, cur.parent)
      else pickFrame(cur.a)
    } else if (e.key === 'Enter') {
      handled()
      setRenaming(cur.key)
    } else if (e.key === 'Tab' && cur.kind === 'node') {
      handled()
      const k = cur.siblings.findIndex((s) => s.selector === cur.n.selector)
      const sib = cur.siblings[k + (e.shiftKey ? -1 : 1)]
      if (sib) pickNode(cur.a, sib.selector)
    }
  }

  // ---------- rename ----------

  const renameInput = (value: string, commit: (v: string) => void) => (
    <input
      className="layer-rename"
      autoFocus
      defaultValue={value}
      onFocus={(e) => e.target.select()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          renameCancelled.current = true
          setRenaming(null)
          listRef.current?.focus()
        }
      }}
      onBlur={(e) => {
        const v = e.target.value
        const cancelled = renameCancelled.current
        renameCancelled.current = false
        setRenaming(null)
        if (!cancelled && v.trim() !== value) commit(v)
        if (!cancelled) listRef.current?.focus()
      }}
    />
  )

  // ---------- eye (⌥: solo) ----------

  const toggleEye = (r: Extract<Row, { kind: 'node' }>, solo: boolean) => {
    const me = { file: r.a.file, selector: r.n.selector }
    if (!solo) return onSetHidden([{ ...me, hide: !r.n.hidden }])
    // Solo: hide the siblings and show this one; again shows them all.
    const others = r.siblings.filter((s) => s.selector !== r.n.selector)
    const soloed = !r.n.hidden && others.length > 0 && others.every((s) => s.hidden)
    onSetHidden([
      ...others.filter((s) => s.hidden === soloed).map((s) => ({ file: r.a.file, selector: s.selector, hide: !soloed })),
      ...(r.n.hidden ? [{ ...me, hide: false }] : [])
    ])
  }

  // ---------- drag and drop ----------

  const dragItems = (a: Artboard, n: LayerNode) => {
    const multi = selections.filter((s) => s.node)
    if (multi.length > 1 && isSelected(a.file, n.selector)) return multi.map((s) => ({ file: s.file, selector: s.node!.selector }))
    return [{ file: a.file, selector: n.selector }]
  }
  /** Is the row one of the dragged layers, or inside one? */
  const insideDragged = (file: string, selector: string) =>
    !!dragged.current?.items.some((d) => d.file === file && (d.selector === selector || contains(d.selector, selector)))

  const dropAt = (file: string, parent: string, index: number, copy: boolean) => {
    const d = dragged.current
    if (!d) return
    // Dragged layers that sit earlier in the same parent don't count (the index is among the rest).
    if (!copy) index -= d.items.filter((it) => it.file === file && parentOfSel(it.selector) === parent && nth(it.selector) < index).length
    onMoveNodes(d.items, { file, parent, index: Math.max(0, index) }, copy)
  }
  const dropOnNode = (r: Extract<Row, { kind: 'node' }>, zone: Zone, copy: boolean) => {
    if (zone === 'inside') dropAt(r.a.file, r.n.selector, 1e6, copy)
    else dropAt(r.a.file, parentOfSel(r.n.selector), nth(r.n.selector) + (zone === 'after' ? 1 : 0), copy)
  }
  const dropOnFrame = (a: Artboard, copy: boolean) => {
    const roots = trees[a.file] ?? []
    // A frame's single root layer is where its content lives.
    const parent = roots.length === 1 && canNest(roots[0]) ? roots[0].selector : 'body'
    dropAt(a.file, parent, 1e6, copy)
  }
  const stopHoverOpen = () => {
    if (hoverOpen.current) window.clearTimeout(hoverOpen.current.timer)
    hoverOpen.current = null
  }
  const endDrag = () => {
    dragged.current = null
    setHint(null)
    stopHoverOpen()
  }
  // Near the top or bottom of the list, a drag scrolls it.
  const autoScroll = (e: React.DragEvent) => {
    const el = listRef.current
    if (!el || !dragged.current) return
    const r = el.getBoundingClientRect()
    if (e.clientY < r.top + 28) el.scrollTop -= 10
    else if (e.clientY > r.bottom - 28) el.scrollTop += 10
  }

  const renderNode = (r: Extract<Row, { kind: 'node' }>) => {
    const { a, n, key, depth, expanded } = r
    const selected = isSelected(a.file, n.selector)
    const hasKids = n.children.length > 0
    const holdsSelection = selection?.file === a.file && !!selection.node && contains(n.selector, selection.node.selector)
    const count = counts.get(key) ?? 0
    return (
      <div
        key={key}
        data-key={key}
        draggable={renaming !== key}
        onDragStart={(e) => {
          dragged.current = { items: dragItems(a, n) }
          e.dataTransfer.effectAllowed = 'copyMove'
          e.dataTransfer.setData('text/plain', n.name)
        }}
        onDragEnd={endDrag}
        onDragOver={(e) => {
          if (!dragged.current || insideDragged(a.file, n.selector)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move'
          const zone = zoneFor(e, canNest(n))
          if (hint?.key !== key || hint.zone !== zone) setHint({ key, zone })
          // Hovering over the middle of a closed container opens it after a moment.
          if (zone === 'inside' && hasKids && !expanded) {
            if (hoverOpen.current?.key !== key) {
              stopHoverOpen()
              hoverOpen.current = { key, timer: window.setTimeout(() => setCollapsed((c) => ({ ...c, [key]: false })), 600) }
            }
          } else if (hoverOpen.current?.key === key) stopHoverOpen()
        }}
        onDragLeave={() => {
          if (hint?.key === key) setHint(null)
          if (hoverOpen.current?.key === key) stopHoverOpen()
        }}
        onDrop={(e) => {
          e.preventDefault()
          const z = hint?.key === key ? hint.zone : 'after'
          dropOnNode(r, z, e.altKey)
          endDrag()
        }}
        className={`layer-row${n.component ? ' instance' : ''}${selected ? ' selected' : ''}${holdsSelection ? ' ancestor' : ''}${n.hidden ? ' hidden-layer' : ''}${n.locked ? ' locked-layer' : ''}${r.hit ? ' search-hit' : ''}${hint?.key === key ? ` drop-${hint.zone}` : ''}`}
        style={{ paddingLeft: 12 + depth * 12 }}
        onClick={(e) => pickNode(a, n.selector, e.shiftKey)}
        onDoubleClick={() => setRenaming(key)}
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
          title={hasKids ? '⌥-click: all levels' : undefined}
          onClick={(e) => {
            e.stopPropagation()
            if (!hasKids || found) return
            const next = expanded
            // ⌥-click opens or closes every level below too.
            if (e.altKey) {
              const all: Record<string, boolean> = {}
              const walk = (x: LayerNode) => {
                if (x.children.length) all[`${a.file}|${x.selector}`] = next
                x.children.forEach(walk)
              }
              walk(n)
              setCollapsed((c) => ({ ...c, ...all }))
            } else setCollapsed((c) => ({ ...c, [key]: next }))
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {hasKids && <Chevron open={expanded} />}
        </span>
        <span className="layer-glyph" title={n.layout ? `Auto layout (${n.layout})` : undefined}>
          <Icon name={glyph(n)} size={13} />
        </span>
        {renaming === key ? (
          renameInput(n.name, (v) => onRenameLayer(a.file, n.selector, v))
        ) : (
          <span className="layer-name">{n.name}</span>
        )}
        {renaming !== key && (
          <span className="layer-badges">
            {n.absolute && <span title="Absolute position"><Icon name="pin" size={11} /></span>}
            {n.fixed && <span title="Fixed / sticky"><Icon name="pin" size={11} /></span>}
            {n.clipped && <span title="Clips content"><Icon name="clip" size={11} /></span>}
            {n.link && <span title="Prototype link"><Icon name="link" size={11} /></span>}
            {n.shader && <span title="Shader fill"><Icon name="sparkles" size={11} /></span>}
            {count > 0 && (
              <span className="layer-count" title={`${count} open comment${count > 1 ? 's' : ''}`}>
                <Icon name="comment" size={11} />
                {count}
              </span>
            )}
          </span>
        )}
        <button
          className={`icon-btn tiny layer-eye${n.hidden ? ' on' : ''}`}
          title={n.hidden ? 'Show (⇧⌘H) · ⌥-click: only this one' : 'Hide (⇧⌘H) · ⌥-click: only this one'}
          onClick={(e) => {
            e.stopPropagation()
            toggleEye(r, e.altKey)
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Icon name={n.hidden ? 'viewOff' : 'view'} size={12} />
        </button>
        <button
          className={`icon-btn tiny layer-lock${n.locked ? ' on' : ''}`}
          title={n.locked ? 'Unlock (⇧⌘L)' : 'Lock (⇧⌘L)'}
          onClick={(e) => {
            e.stopPropagation()
            onToggleLock(a.file, n.selector, n.locked)
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Icon name={n.locked ? 'lock' : 'unlock'} size={12} />
        </button>
      </div>
    )
  }

  const renderFrame = (r: Extract<Row, { kind: 'frame' }>) => {
    const { a, key } = r
    const isOpen = !!found || !!open[a.file]
    const selected = isSelected(a.file, null)
    const count = counts.get(key) ?? 0
    return (
      <div
        key={key}
        data-key={key}
        className={`layer-row frame${selected ? ' selected' : ''}${selection?.file === a.file && selection.node ? ' ancestor' : ''}${hint?.key === key ? ' drop-inside' : ''}`}
        onClick={(e) => pickFrame(a, e.shiftKey)}
        onDoubleClick={() => setRenaming(key)}
        onDragOver={(e) => {
          if (!dragged.current) return
          e.preventDefault()
          e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move'
          if (hint?.key !== key) setHint({ key, zone: 'inside' })
          if (!open[a.file] && hoverOpen.current?.key !== key) {
            stopHoverOpen()
            hoverOpen.current = { key, timer: window.setTimeout(() => setOpen((o) => ({ ...o, [a.file]: true })), 600) }
          }
        }}
        onDragLeave={() => {
          if (hint?.key === key) setHint(null)
          if (hoverOpen.current?.key === key) stopHoverOpen()
        }}
        onDrop={(e) => {
          e.preventDefault()
          dropOnFrame(a, e.altKey)
          endDrag()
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
            if (!found) setOpen((o) => ({ ...o, [a.file]: !isOpen }))
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Chevron open={isOpen} />
        </span>
        <span className="layer-glyph">
          <Icon name={a.file.startsWith('components/') ? 'component' : 'frame'} size={13} />
        </span>
        {renaming === key ? renameInput(a.name, (v) => v.trim() && onRenameFrame(a.file, v.trim())) : <span className="layer-name">{a.name}</span>}
        {count > 0 && renaming !== key && (
          <span className="layer-badges">
            <span className="layer-count" title={`${count} open comment${count > 1 ? 's' : ''} on the frame`}>
              <Icon name="comment" size={11} />
              {count}
            </span>
          </span>
        )}
      </div>
    )
  }

  // Search box: ↓ / ↑ walk the matches, Enter picks the first (or the current) one, Esc clears.
  const hitRows = rows.filter((r): r is Extract<Row, { kind: 'node' }> => r.kind === 'node' && r.hit)
  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      if (query) setQuery('')
      else (e.target as HTMLInputElement).blur()
      return
    }
    if (!hitRows.length) return
    const i = hitRows.findIndex((r) => r.key === selKey)
    if (e.key === 'Enter') {
      e.preventDefault()
      selectRow(hitRows[i < 0 ? 0 : i])
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const k = i < 0 ? 0 : (i + (e.key === 'ArrowDown' ? 1 : -1) + hitRows.length) % hitRows.length
      selectRow(hitRows[k])
    }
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
          <button
            className="btn icon small"
            title="Collapse all"
            onClick={() => {
              setOpen({})
              const all: Record<string, boolean> = {}
              const walk = (file: string, n: LayerNode) => {
                if (n.children.length) all[`${file}|${n.selector}`] = true
                n.children.forEach((c) => walk(file, c))
              }
              for (const a of artboards) for (const n of trees[a.file] ?? []) walk(a.file, n)
              setCollapsed(all)
            }}
          >
            <Icon name="collapseAll" size={14} />
          </button>
        </div>
        <div className="layer-search">
          <Icon name="search" size={12} />
          <input
            placeholder="Find a layer"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onSearchKey}
            spellCheck={false}
          />
          {query && (
            <>
              <span className="layer-search-count">{hitRows.length}</span>
              <button className="icon-btn tiny" title="Clear (Esc)" onClick={() => setQuery('')}>
                <Icon name="close" size={11} />
              </button>
            </>
          )}
        </div>
        <div className="layer-list" ref={listRef} tabIndex={0} onKeyDown={onListKey} onDragOver={autoScroll}>
          {rows.map((r) => (r.kind === 'frame' ? renderFrame(r) : renderNode(r)))}
          {!artboards.length && <div className="layer-empty">No frames on this page</div>}
          {!!artboards.length && found && !hitRows.length && <div className="layer-empty">No layer matches “{query.trim()}”</div>}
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
