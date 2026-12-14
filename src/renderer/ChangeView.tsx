import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { GitChange, LayerChange } from '../shared/types'
import { Icon } from './icons'
import { DiffStage, LayerList, groupSelector, highlightQuery } from './LayerList'
import { groupOf } from '../shared/changes'

type Line = { kind: 'same' | 'add' | 'del'; text: string; a?: number; b?: number }

/** Line diff (longest common subsequence). Big files fall back to "everything changed". */
function diffLines(before: string, after: string): Line[] {
  const a = before.split('\n')
  const b = after.split('\n')
  // Trim the common start and end first: most edits touch a few lines in the middle.
  let s = 0
  while (s < a.length && s < b.length && a[s] === b[s]) s++
  let e = 0
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++
  const A = a.slice(s, a.length - e)
  const B = b.slice(s, b.length - e)
  const mid: Line[] = []
  if (A.length * B.length > 4_000_000) {
    A.forEach((t) => mid.push({ kind: 'del', text: t }))
    B.forEach((t) => mid.push({ kind: 'add', text: t }))
  } else {
    const n = A.length
    const m = B.length
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    let i = 0
    let j = 0
    while (i < n || j < m) {
      if (i < n && j < m && A[i] === B[j]) (mid.push({ kind: 'same', text: A[i] }), i++, j++)
      // Removed lines before added ones, as in other diffs.
      else if (i < n && (j === m || dp[i + 1][j] >= dp[i][j + 1])) mid.push({ kind: 'del', text: A[i++] })
      else mid.push({ kind: 'add', text: B[j++] })
    }
  }
  const out: Line[] = [...a.slice(0, s).map((t) => ({ kind: 'same' as const, text: t })), ...mid, ...a.slice(a.length - e).map((t) => ({ kind: 'same' as const, text: t }))]
  let ai = 1
  let bi = 1
  for (const l of out) {
    if (l.kind !== 'add') l.a = ai++
    if (l.kind !== 'del') l.b = bi++
  }
  return out
}

/** Shows only changed lines with 3 lines of context; long unchanged runs fold into a marker. */
function withContext(lines: Line[], ctx = 3): (Line | { fold: number })[] {
  const keep = lines.map(() => false)
  lines.forEach((l, i) => {
    if (l.kind !== 'same') for (let k = Math.max(0, i - ctx); k <= Math.min(lines.length - 1, i + ctx); k++) keep[k] = true
  })
  const out: (Line | { fold: number })[] = []
  let run = 0
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (run) out.push({ fold: run })
      run = 0
      out.push(l)
    } else run++
  })
  if (run) out.push({ fold: run })
  return out
}

const frameSize = (html: string | null) => {
  const m = html?.match(/<meta\s+name=["']artboard["']\s+content=["'](\d+)x(\d+)["']/i)
  return m ? { width: +m[1], height: +m[2] } : { width: 1440, height: 900 }
}

/** Files whose change is seen, not read: frames and images show before and after, never code. */
const IMAGE = /\.(svg|png|jpe?g|gif|webp|avif)$/i
/** Shifty's own shader runtime: updated by the app, nothing for a person to review. */
const RUNTIME = 'assets/shifty-shaders.js'

/** What changed in one file since the last saved version: frames and images before and after, other text as a diff. */
export function ChangeView({ change, layers = [], onClose, onDiscard }: { change: GitChange; layers?: LayerChange[]; onClose: () => void; onDiscard: () => void }) {
  const [texts, setTexts] = useState<{ before: string | null; after: string | null } | null>(null)
  const isFrame = /\.html?$/i.test(change.path)
  const isImage = IMAGE.test(change.path)
  const isRuntime = change.path === RUNTIME
  // Only text that isn't seen as a picture gets a line diff (tokens, notes, data).
  const isText = !isFrame && !isImage && !isRuntime && /\.(css|md|json|js|txt)$/i.test(change.path)
  const [stamp] = useState(() => Date.now())
  // The whole frame; picking a changed layer zooms both sides to it (again on a second pick).
  const [active, setActive] = useState<number | null>(null)
  const [tick, setTick] = useState(0)
  const focused = active === null ? null : layers[active]
  const group = groupOf(layers, active)
  const focus = focused && focused.selector !== 'body' ? { before: groupSelector(group, 'before'), after: groupSelector(group, 'after') } : null
  const src = (s: 'before' | 'after') => `canvas://${s === 'before' ? 'githead' : 'project'}/${change.path}?v=${stamp}&still=1&measure=1${highlightQuery(layers, s)}`

  useEffect(() => {
    window.api.gitFileDiff(change.path).then(setTexts)
  }, [change.path])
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

  const lines = useMemo(() => (texts && isText ? withContext(diffLines(texts.before ?? '', texts.after ?? '')) : []), [texts, isText])
  const counts = useMemo(() => {
    let add = 0
    let del = 0
    for (const l of lines) if ('kind' in l) l.kind === 'add' ? add++ : l.kind === 'del' && del++
    return { add, del }
  }, [lines])

  const name = change.path.slice(change.path.lastIndexOf('/') + 1)
  const size = frameSize(texts?.after ?? texts?.before ?? null)
  // Images: the same slider, at the image's own size (the larger of the two versions).
  const imgSrc = (s: 'before' | 'after') => `canvas://${s === 'before' ? 'githead' : 'project'}/${change.path}?v=${stamp}`
  const [imgSize, setImgSize] = useState<{ width: number; height: number } | null>(null)
  useEffect(() => {
    if (!isImage) return
    const sides = (['before', 'after'] as const).filter((s) => (s === 'before' ? change.kind !== 'added' : change.kind !== 'deleted'))
    Promise.all(
      sides.map(
        (s) =>
          new Promise<{ width: number; height: number }>((res) => {
            const im = new Image()
            im.onload = () => res({ width: im.naturalWidth || 300, height: im.naturalHeight || 150 })
            im.onerror = () => res({ width: 0, height: 0 })
            im.src = imgSrc(s)
          })
      )
    ).then((l) => setImgSize({ width: Math.max(16, ...l.map((x) => x.width)), height: Math.max(16, ...l.map((x) => x.height)) }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isImage, change.path, change.kind])

  return createPortal(
    <div className="dialog-backdrop change-view" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="change-panel" role="dialog" aria-label={`Changes to ${name}`}>
        <div className="change-bar">
          <span className="change-name">
            {name}
            <span className="dim"> {change.path.slice(0, change.path.lastIndexOf('/'))}</span>
          </span>
          {isText && (
            <span className="change-counts">
              <span className="add">+{counts.add}</span> <span className="del">−{counts.del}</span>
            </span>
          )}
          <span className="spacer" />
          <button className="btn" onClick={onDiscard}>
            <Icon name="undo" size={14} />
            Discard
          </button>
          <button className="icon-btn" title="Close (Esc)" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>
        {!texts ? (
          <div className="change-empty dim">Loading…</div>
        ) : isFrame ? (
          <div className="change-visual with-list">
            <div className="change-visual-main">
              <DiffStage
                before={change.kind === 'added' ? null : src('before')}
                after={change.kind === 'deleted' ? null : src('after')}
                size={size}
                labels={['Saved', change.kind === 'added' ? 'New frame' : 'Current']}
                focus={focus}
                focusKey={tick}
              />
            </div>
            {layers.length > 0 && <LayerList layers={layers} active={active} onPick={(i) => (setActive(i), setTick((t) => t + 1))} />}
          </div>
        ) : isImage ? (
          <div className="change-visual">
            <div className="change-visual-main">
              {imgSize ? (
                <DiffStage
                  before={change.kind === 'added' ? null : imgSrc('before')}
                  after={change.kind === 'deleted' ? null : imgSrc('after')}
                  size={imgSize}
                  labels={['Saved', change.kind === 'added' ? 'New image' : 'Current']}
                  focus={null}
                  image
                />
              ) : (
                <div className="change-empty dim">Loading…</div>
              )}
            </div>
          </div>
        ) : isRuntime ? (
          <div className="change-empty dim">Shifty updated its shader runtime, the script that draws shader fills. There’s nothing to review: save it with your other changes.</div>
        ) : !isText ? (
          <div className="change-empty dim">{change.kind === 'added' ? 'New file.' : change.kind === 'deleted' ? 'This file was deleted.' : 'This file changed (it isn’t text, so there’s no line-by-line view).'}</div>
        ) : (
          <div className="change-code">
            {lines.map((l, i) =>
              'fold' in l ? (
                <div key={i} className="dl fold dim">
                  ⋯ {l.fold} unchanged line{l.fold > 1 ? 's' : ''}
                </div>
              ) : (
                <div key={i} className={`dl ${l.kind}`}>
                  <span className="ln">{l.a ?? ''}</span>
                  <span className="ln">{l.b ?? ''}</span>
                  <span className="sign">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
                  <span className="tx">{l.text || ' '}</span>
                </div>
              )
            )}
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}
