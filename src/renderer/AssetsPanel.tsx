import { useEffect, useRef, useState } from 'react'
import type { ComponentInfo } from '../shared/types'
import { Icon } from './icons'
import { Select } from './Select'
import { Section } from './SourceControl'

/** Drag type for icons dragged from the panel onto the canvas (value: SVG markup). */
export const ICON_DRAG = 'application/x-shifty-svg'
/** Drag type for components dragged onto the canvas (value: component name). */
export const COMPONENT_DRAG = 'application/x-shifty-component'

interface Props {
  /** Reloads the project's icon set when the project changes */
  projectRoot: string
  onInsert: (svg: string) => void
  /** Insert an instance of a component into the selection */
  onInsertComponent: (name: string) => void
  /** Open the main component (Components page) */
  onOpenComponent: (file: string) => void
  /** Name of the selected layer that could become a component (null: nothing suitable) */
  selectedLayer: string | null
  /** Make the selected layer a component */
  onCreateComponent: () => void
}

/** Scaled live preview of a main component. */
function ComponentThumb({ c }: { c: ComponentInfo }) {
  const W = 104
  const H = 64
  const k = Math.min(W / c.width, H / c.height, 1)
  return (
    <div className="comp-thumb">
      <iframe
        title={c.title}
        tabIndex={-1}
        loading="lazy"
        src={`canvas://project/${c.file}?v=${c.version}&still=1`}
        width={c.width}
        height={c.height}
        style={{ transform: `scale(${k})`, left: (W - c.width * k) / 2, top: (H - c.height * k) / 2 }}
      />
    </div>
  )
}

/** Components section of the Assets tab: the project's main components. */
function ComponentList({ projectRoot, onInsertComponent, onOpenComponent, selectedLayer, onCreateComponent }: Omit<Props, 'onInsert'>) {
  const [list, setList] = useState<ComponentInfo[]>([])
  useEffect(() => {
    const load = () => window.api.listComponents().then(setList)
    load()
    return window.api.onProjectChanged((paths) => {
      if (!paths || paths.some((p) => p.path.startsWith('components') || p.path.startsWith('design/'))) load()
    })
  }, [projectRoot])
  return (
    <Section id="assets-components" title="Components" count={list.length}>
      {!list.length && (
        <div className="empty-mini">
          <span className="empty-mini-icon comp">
            <Icon name="component" size={15} />
          </span>
          <p className="empty-mini-title">No components yet</p>
          <p className="empty-mini-text">
            Right-click a layer → <b>Create component</b>, or press ⌥⌘K.
          </p>
          {selectedLayer && (
            <button className="empty-mini-action" onClick={onCreateComponent}>
              Make “{selectedLayer}” a component
            </button>
          )}
        </div>
      )}
      {!!list.length && (
        <div className="comp-grid">
          {list.map((c) => (
            <button
              key={c.name}
              className="comp-cell"
              title={`${c.title} — click to insert, drag onto the canvas, double-click to edit the main component`}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(COMPONENT_DRAG, c.name)
                e.dataTransfer.effectAllowed = 'copy'
              }}
              onClick={() => onInsertComponent(c.name)}
              onDoubleClick={() => onOpenComponent(c.file)}
            >
              <ComponentThumb c={c} />
              <span className="comp-name">
                <Icon name="component" size={11} />
                <span>{c.title}</span>
              </span>
              <span className="comp-count dim">{c.instances ? `${c.instances} in use` : 'unused'}</span>
            </button>
          ))}
        </div>
      )}
    </Section>
  )
}

type SetInfo = { id: string; label: string; license: string; count: number }

/** Quick filters: each is a few name keywords (any match). Icons are 24px at the set's stroke; resize them on the canvas. */
const CATEGORIES: { id: string; label: string; q: string }[] = [
  { id: 'arrows', label: 'Arrows', q: 'arrow|chevron|caret' },
  { id: 'ui', label: 'Interface', q: 'menu|setting|search|home|filter|more-|grid|dashboard|toggle|add-|cancel|tick' },
  { id: 'users', label: 'People', q: 'user|people|account' },
  { id: 'chat', label: 'Chat', q: 'message|mail|chat|call|notification|bubble|send' },
  { id: 'media', label: 'Media', q: 'play|pause|video|music|image|camera|mic|volume' },
  { id: 'files', label: 'Files', q: 'file|folder|document|note|clipboard|attachment' },
  { id: 'commerce', label: 'Shopping', q: 'shopping|cart|wallet|credit-card|dollar|money|tag|discount|gift' },
  { id: 'time', label: 'Time', q: 'calendar|clock|time|alarm|timer' },
  { id: 'devices', label: 'Devices', q: 'laptop|computer|smart-phone|mobile|tablet|watch|keyboard|wifi' },
  { id: 'brands', label: 'Brands', q: 'github|figma|instagram|facebook|linkedin|youtube|twitter|google|apple|slack|discord|tiktok|whatsapp|dribbble' }
]
const RECENT_MAX = 24
const ICON_PAGE = 240
const recentKey = (set: string) => `iconRecent-${set}`
const readRecent = (set: string): string[] => {
  try {
    return JSON.parse(localStorage.getItem(recentKey(set)) ?? '[]')
  } catch {
    return []
  }
}


/**
 * Assets tab: icon library. Search the project’s icon set or pick a category, then click an
 * icon to insert it into the selection (or drag it onto the canvas). Icons are inline SVG with
 * currentColor, so they follow the text color.
 */
export function AssetsPanel({ projectRoot, onInsert, onInsertComponent, onOpenComponent, selectedLayer, onCreateComponent }: Props) {
  const [sets, setSets] = useState<SetInfo[]>([])
  const [set, setSet] = useState('hugeicons')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const [recent, setRecent] = useState<string[]>([])
  useEffect(() => setRecent(readRecent(set)), [set])
  const remember = (name: string) => {
    const next = [name, ...readRecent(set).filter((n) => n !== name)].slice(0, RECENT_MAX)
    localStorage.setItem(recentKey(set), JSON.stringify(next))
    setRecent(next)
  }
  const [results, setResults] = useState<{ name: string; svg: string }[]>([])
  const req = useRef(0)
  /** How many icons to show; "Show more" adds a page. Back to one page when the filter changes. */
  const [limit, setLimit] = useState(ICON_PAGE)
  const [hasMore, setHasMore] = useState(false)
  useEffect(() => setLimit(ICON_PAGE), [set, query, category])

  useEffect(() => {
    window.api.iconSets().then(setSets)
    window.api.projectIconSet().then(setSet)
  }, [projectRoot])

  useEffect(() => {
    const id = ++req.current
    const t = window.setTimeout(async () => {
      const cat = CATEGORIES.find((c) => c.id === category)
      const q = query.trim() ? query : category === 'recent' ? recent.map((n) => `=${n}`).join('|') : (cat?.q ?? '')
      if (category === 'recent' && !query.trim() && !recent.length) return id === req.current && setResults([])
      // One extra tells whether there are more.
      const r = await window.api.searchIcons(set, q, limit + 1)
      if (id !== req.current) return
      setHasMore(r.length > limit)
      setResults(r.slice(0, limit))
    }, query ? 120 : 0)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set, query, category, limit])

  const svgFor = (name: string) => window.api.iconSvg(set, name, {})
  const info = sets.find((s) => s.id === set)

  return (
    <div className="assets-panel sc-sections">
      <ComponentList projectRoot={projectRoot} onInsertComponent={onInsertComponent} onOpenComponent={onOpenComponent} selectedLayer={selectedLayer} onCreateComponent={onCreateComponent} />
      <Section
        id="assets-icons"
        title="Icons"
        grow
        actions={
          sets.length > 1 && (
            <Select
              className="icon-set"
              value={set}
              onChange={(v) => {
                setSet(v)
                window.api.setProjectIconSet(v)
              }}
              options={sets.map((s) => ({ value: s.id, label: s.label, hint: String(s.count) }))}
            />
          )
        }
      >
        <label className="icon-search">
          <Icon name="search" size={13} />
          <input placeholder={`Search ${info ? `${info.count.toLocaleString()} ${info.label} icons` : 'icons'}`} value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="icon-cats" role="tablist">
          {[{ id: 'all', label: 'All' }, ...(recent.length ? [{ id: 'recent', label: 'Recent' }] : []), ...CATEGORIES].map((c) => (
            <button
              key={c.id}
              role="tab"
              aria-selected={!query.trim() && category === c.id}
              className={`icon-cat${!query.trim() && category === c.id ? ' on' : ''}`}
              onClick={() => {
                setQuery('')
                setCategory(c.id)
              }}
            >
              {c.label}
            </button>
          ))}
        </div>
      <div className="icon-grid">
        {results.map((r) => (
          <button
            key={r.name}
            className="icon-cell"
            title={`${r.name} — click to insert, or drag onto the canvas`}
            draggable
            onDragStart={async (e) => {
              // The drag data must be set synchronously: use the default size, then let the drop insert it.
              e.dataTransfer.setData(ICON_DRAG, r.svg)
              remember(r.name)
              e.dataTransfer.effectAllowed = 'copy'
            }}
            onClick={async () => {
              const svg = await svgFor(r.name)
              if (svg) (onInsert(svg), remember(r.name))
            }}
            dangerouslySetInnerHTML={{ __html: r.svg }}
          />
        ))}
        {!results.length && (
          <div className="empty-mini icon-empty">
            <span className="empty-mini-icon">
              <Icon name="search" size={14} />
            </span>
            <p className="empty-mini-title">{query.trim() ? 'No icons found' : category === 'recent' ? 'No recent icons' : 'No icons here'}</p>
            <p className="empty-mini-text">
              {query.trim() ? (
                <>
                  Nothing in {info?.label ?? 'this set'} matches “{query.trim()}”. Try a simpler word, like <b>arrow</b> or <b>user</b>.
                </>
              ) : category === 'recent' ? (
                'Icons you insert show up here.'
              ) : (
                'Try another category or search.'
              )}
            </p>
            {query.trim() && (
              <button className="empty-mini-action" onClick={() => setQuery('')}>
                Clear search
              </button>
            )}
          </div>
        )}
        {hasMore && (
          <button className="btn icon-more" onClick={() => setLimit((n) => n + ICON_PAGE * 2)}>
            Show more icons
          </button>
        )}
      </div>
      </Section>
    </div>
  )
}
