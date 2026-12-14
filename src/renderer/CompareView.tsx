import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CompareResult, FileChanges } from '../shared/types'
import { Icon } from './icons'
import { Select } from './Select'
import { DiffStage, LayerList, groupSelector, highlightQuery } from './LayerList'
import { groupChanges, groupOf } from '../shared/changes'

const KIND_MARK = { added: 'A', modified: 'M', deleted: 'D' } as const

const sizeOf = (html: string | null) => {
  const m = html?.match(/<meta\s+name=["']artboard["']\s+content=["'](\d+)x(\d+)["']/i)
  return m ? { width: +m[1], height: +m[2] } : null
}

/**
 * Two branches side by side on the canvas: every frame that differs, each branch's version next
 * to the other with the changed layers outlined, and what changed per layer.
 */
export function CompareView({ branches, from: from0, to: to0, onClose }: { branches: string[]; from: string; to: string; onClose: () => void }) {
  const [from, setFrom] = useState(from0)
  const [to, setTo] = useState(to0)
  const [sinceSplit, setSinceSplit] = useState(false)
  const [result, setResult] = useState<CompareResult | null>(null)
  const [error, setError] = useState('')
  const [active, setActive] = useState<string | null>(null)
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({})

  useEffect(() => {
    let alive = true
    setResult(null)
    setError('')
    window.api.gitCompare(from, to, sinceSplit).then((r) => {
      if (!alive) return
      if (r.error) return setError(r.error)
      setResult(r.ok!)
      setActive((cur) => (r.ok!.files.some((f) => f.path === cur) ? cur : r.ok!.files[0]?.path ?? null))
    })
    return () => {
      alive = false
    }
  }, [from, to, sinceSplit])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const file: FileChanges | undefined = result?.files.find((f) => f.path === active)
  const isFrame = !!file && /\.html?$/i.test(file.path)
  // Frame size: from the file, asked from main once per file.
  useEffect(() => {
    if (!file || !isFrame || !result || sizes[`${result.to.oid}:${file.path}`]) return
    const oid = file.kind === 'deleted' ? result.from.oid : result.to.oid
    window.api.gitFileAt(oid, file.path).then((t) => {
      const s = sizeOf(t)
      if (s) setSizes((m) => ({ ...m, [`${result.to.oid}:${file.path}`]: s }))
    })
  }, [file, isFrame, result, sizes])
  const size = (file && result && sizes[`${result.to.oid}:${file.path}`]) || { width: 1440, height: 900 }

  // The whole frame; picking a changed layer zooms both sides to it (again on a second pick).
  const [zoom, setZoom] = useState<number | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => setZoom(null), [file?.path, result?.from.oid, result?.to.oid])
  const focused = file && zoom !== null ? (file.layers[zoom] ?? null) : null
  const group = file ? groupOf(file.layers, zoom) : []
  const focus = focused && focused.selector !== 'body' ? { before: groupSelector(group, 'before'), after: groupSelector(group, 'after') } : null
  const options = branches.map((b) => ({ value: b, label: b }))
  const frames = result?.files.filter((f) => /\.html?$/i.test(f.path)) ?? []
  const other = result?.files.filter((f) => !/\.html?$/i.test(f.path)) ?? []

  const row = (f: FileChanges) => (
    <button key={f.path} className={`cmp-file${f.path === active ? ' on' : ''}`} onClick={() => setActive(f.path)} title={f.path}>
      <span className="cmp-file-name">{f.name ?? f.path.slice(f.path.lastIndexOf('/') + 1)}</span>
      {f.layers.length > 0 && <span className="dim">{groupChanges(f.layers).length}</span>}
      <span className={`sc-kind ${f.kind}`}>{KIND_MARK[f.kind]}</span>
    </button>
  )

  return createPortal(
    <div className="dialog-backdrop change-view compare-view" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="change-panel" role="dialog" aria-label="Compare branches">
        <div className="change-bar">
          <span className="change-name">Compare</span>
          <Select value={from} options={options} onChange={setFrom} className="cmp-select" title="Branch" />
          <button className="icon-btn" title="Swap" onClick={() => (setFrom(to), setTo(from))}>
            <Icon name="arrowRightLong" size={16} />
          </button>
          <Select value={to} options={options} onChange={setTo} className="cmp-select" title="Branch" />
          <div className="seg">
            <button className={!sinceSplit ? 'on' : ''} onClick={() => setSinceSplit(false)} title="How the two branches differ now">
              How they differ
            </button>
            <button className={sinceSplit ? 'on' : ''} onClick={() => setSinceSplit(true)} title={`Only what ${to} changed since it started from ${from}`}>
              What {to} changed
            </button>
          </div>
          <span className="spacer" />
          <button className="icon-btn" title="Close (Esc)" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>
        {error ? (
          <div className="change-empty sc-error">{error}</div>
        ) : !result ? (
          <div className="change-empty dim">Comparing…</div>
        ) : !result.files.length ? (
          <div className="change-empty dim">{from === to ? 'Pick two different branches.' : `${from} and ${to} have the same design.`}</div>
        ) : (
          <div className="merge-body">
            <div className="merge-list cmp-list">
              {frames.length > 0 && <div className="cmp-group dim">Frames</div>}
              {frames.map(row)}
              {other.length > 0 && <div className="cmp-group dim">Other files</div>}
              {other.map(row)}
            </div>
            <div className="change-visual with-list">
              {file && isFrame ? (
                <div className="change-visual-main">
                  <DiffStage
                    key={`${result.from.oid}${result.to.oid}${file.path}`}
                    before={file.kind === 'added' ? null : `canvas://ref-${result.from.oid}/${file.path}?still=1&measure=1${highlightQuery(file.layers, 'before')}`}
                    after={file.kind === 'deleted' ? null : `canvas://ref-${result.to.oid}/${file.path}?still=1&measure=1${highlightQuery(file.layers, 'after')}`}
                    size={size}
                    labels={[sinceSplit ? `${from} (where ${to} started)` : from, to]}
                    focus={focus}
                    focusKey={tick}
                  />
                </div>
              ) : (
                <div className="change-visual-main">
                  <div className="change-empty dim">{file ? `${file.path} ${file.kind === 'added' ? `is new on ${to}` : file.kind === 'deleted' ? `isn’t on ${to}` : 'differs'}.` : ''}</div>
                </div>
              )}
              {file && file.layers.length > 0 && <LayerList layers={file.layers} active={zoom} onPick={(i) => (setZoom(i), setTick((t) => t + 1))} />}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}
