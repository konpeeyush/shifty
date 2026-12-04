import { useEffect, useRef, useState } from 'react'
import { Icon } from './icons'
import { Select } from './Select'

/** Drag type for icons dragged from the panel onto the canvas (value: SVG markup). */
export const ICON_DRAG = 'application/x-shifty-svg'

interface Props {
  /** Reloads the project's icon set when the project changes */
  projectRoot: string
  onInsert: (svg: string) => void
}

type SetInfo = { id: string; label: string; license: string; count: number }

/** Number input that applies on blur / Enter, so half-typed values aren't clamped. */
function NumberInput({ value, min, max, onCommit }: { value: number; min: number; max: number; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const v = draft.trim() ? Number(draft) : NaN
    if (Number.isFinite(v)) onCommit(Math.max(min, Math.min(max, v)))
    setDraft(null)
  }
  return <input value={draft ?? value} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
}

/**
 * Assets tab: icon library. Search the project's icon set, set size and stroke, then click an
 * icon to insert it into the selection (or drag it onto the canvas). Icons are inline SVG with
 * currentColor, so they follow the text color.
 */
export function AssetsPanel({ projectRoot, onInsert }: Props) {
  const [sets, setSets] = useState<SetInfo[]>([])
  const [set, setSet] = useState('hugeicons')
  const [query, setQuery] = useState('')
  const [size, setSize] = useState(() => Number(localStorage.getItem('iconSize')) || 24)
  const [stroke, setStroke] = useState(() => Number(localStorage.getItem('iconStroke')) || 1.5)
  const [results, setResults] = useState<{ name: string; svg: string }[]>([])
  const req = useRef(0)

  useEffect(() => {
    window.api.iconSets().then(setSets)
    window.api.projectIconSet().then(setSet)
  }, [projectRoot])

  useEffect(() => {
    const id = ++req.current
    const t = window.setTimeout(async () => {
      const r = await window.api.searchIcons(set, query, query ? 300 : 120)
      if (id === req.current) setResults(r)
    }, query ? 120 : 0)
    return () => window.clearTimeout(t)
  }, [set, query])

  const svgFor = (name: string) => window.api.iconSvg(set, name, { size, stroke })
  const info = sets.find((s) => s.id === set)

  return (
    <div className="assets-panel">
      <div className="panel-section">
        <div className="panel-head">
          <span>Icons</span>
          {sets.length > 1 && (
            <Select
              className="icon-set"
              value={set}
              onChange={(v) => {
                setSet(v)
                window.api.setProjectIconSet(v)
              }}
              options={sets.map((s) => ({ value: s.id, label: s.label, hint: String(s.count) }))}
            />
          )}
        </div>
        <label className="icon-search">
          <Icon name="search" size={13} />
          <input placeholder={`Search ${info ? `${info.count.toLocaleString()} ${info.label} icons` : 'icons'}`} value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="icon-opts">
          <label className="field">
            <span className="field-label">Size</span>
            <NumberInput
              value={size}
              min={8}
              max={256}
              onCommit={(v) => {
                setSize(v)
                localStorage.setItem('iconSize', String(v))
              }}
            />
          </label>
          <label className="field">
            <span className="field-label">Stroke</span>
            <NumberInput
              value={stroke}
              min={0.5}
              max={4}
              onCommit={(v) => {
                setStroke(v)
                localStorage.setItem('iconStroke', String(v))
              }}
            />
          </label>
        </div>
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
              e.dataTransfer.setData(ICON_DRAG, r.svg.replace(/width="24" height="24"/, `width="${size}" height="${size}"`).replace(/stroke-width="[\d.]+"/g, `stroke-width="${stroke}"`))
              e.dataTransfer.effectAllowed = 'copy'
            }}
            onClick={async () => {
              const svg = await svgFor(r.name)
              if (svg) onInsert(svg)
            }}
            dangerouslySetInnerHTML={{ __html: r.svg }}
          />
        ))}
        {!results.length && <div className="layer-empty">No icons match “{query}”</div>}
      </div>
    </div>
  )
}
