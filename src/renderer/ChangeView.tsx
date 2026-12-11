import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { GitChange } from '../shared/types'
import { Icon } from './icons'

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

/** What changed in one file since the last saved version: frames side by side, text as a diff. */
export function ChangeView({ change, onClose, onDiscard }: { change: GitChange; onClose: () => void; onDiscard: () => void }) {
  const [texts, setTexts] = useState<{ before: string | null; after: string | null } | null>(null)
  const isFrame = /\.html?$/i.test(change.path)
  const isText = /\.(html?|css|md|json|js|svg|txt)$/i.test(change.path)
  const [mode, setMode] = useState<'visual' | 'code'>(isFrame ? 'visual' : 'code')
  const [stamp] = useState(() => Date.now())
  const stage = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)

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
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [mode, texts])

  const lines = useMemo(() => (texts && isText ? withContext(diffLines(texts.before ?? '', texts.after ?? '')) : []), [texts, isText])
  const counts = useMemo(() => {
    let add = 0
    let del = 0
    for (const l of lines) if ('kind' in l) l.kind === 'add' ? add++ : l.kind === 'del' && del++
    return { add, del }
  }, [lines])

  const name = change.path.slice(change.path.lastIndexOf('/') + 1)
  const sides = (['before', 'after'] as const).filter((s) => (s === 'before' ? change.kind !== 'added' : change.kind !== 'deleted'))
  const size = frameSize(texts?.after ?? texts?.before ?? null)
  const GAP = 24
  const colW = sides.length ? (w - GAP * (sides.length - 1)) / sides.length : 0
  const k = colW > 0 ? Math.min(1, colW / size.width) : 0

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
          {isFrame && (
            <div className="seg">
              <button className={mode === 'visual' ? 'on' : ''} onClick={() => setMode('visual')}>
                Visual
              </button>
              <button className={mode === 'code' ? 'on' : ''} onClick={() => setMode('code')}>
                Code
              </button>
            </div>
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
        ) : mode === 'visual' && isFrame ? (
          <div className="change-visual">
            <div className="change-cols-head" style={{ gap: GAP }}>
              {sides.map((s) => (
                <span key={s} className={`change-col-label ${s}`}>
                  {s === 'before' ? 'Last saved version' : change.kind === 'added' ? 'New frame' : 'Now'}
                </span>
              ))}
            </div>
            <div className="change-stage" ref={stage}>
              <div className="change-cols" style={{ gap: GAP }}>
                {k > 0 &&
                  sides.map((s) => (
                    <div key={s} className={`change-frame ${s}`} style={{ width: size.width * k, height: size.height * k }}>
                      <iframe
                        title={`${name} (${s})`}
                        src={s === 'before' ? `canvas://githead/${change.path}?v=${stamp}&still=1` : `canvas://project/${change.path}?v=${stamp}&still=1`}
                        width={size.width}
                        height={size.height}
                        tabIndex={-1}
                        style={{ transform: `scale(${k})` }}
                      />
                    </div>
                  ))}
              </div>
            </div>
          </div>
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
