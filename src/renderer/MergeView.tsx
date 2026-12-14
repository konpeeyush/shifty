import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MergeChoice, MergeConflict, MergeSession } from '../shared/types'
import { Icon } from './icons'
import { ConfirmDialog } from './controls'
import { showValue } from '../shared/changes'
import { DiffStage } from './LayerList'


type Side = 'ours' | 'theirs'

/** Is the conflict decided (every property, for a per-property choice)? */
const decided = (c: MergeConflict, ch?: MergeChoice) => !!ch && (typeof ch === 'string' || c.props.every((p) => ch[p.prop]))
const sideOf = (ch: MergeChoice | undefined, prop?: string): Side | null => (!ch ? null : typeof ch === 'string' ? ch : (prop && ch[prop]) || null)

const PROP_LABEL: Record<string, string> = {
  content: 'text', name: 'name', size: 'size', parent: 'place', lines: 'lines',
  'data-shader': 'shader', 'data-colors': 'shader', 'data-speed': 'shader speed', d: 'shape', points: 'shape', viewBox: 'shape', src: 'image', srcset: 'image'
}

/** Values that are seen, not read (markup, path data, shader settings, image sources): the previews show them. */
const SEEN = new Set(['d', 'points', 'viewBox', 'data-shader', 'data-colors', 'data-speed', 'src', 'srcset'])
/** Text content without its markup (a count badge inside a sentence), as it reads. */
const plain = (v: string) => v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
/** How a value reads on its button: short text as text, anything else is seen in the frame. */
const shown = (p: MergeConflict['props'][number], v: string | null): string | null => {
  if (v === null) return 'removed'
  if (SEEN.has(p.prop)) return null
  const t = p.prop === 'content' ? plain(v) : v
  return t.length > 80 || (p.prop !== 'content' && t.includes('<')) ? null : p.prop === 'content' ? `“${t}”` : showValue(t)
}
const seen = (p: MergeConflict['props'][number]) => shown(p, p.ours) === null || shown(p, p.theirs) === null

/** What the conflict is, in words. */
function what(c: MergeConflict) {
  switch (c.kind) {
    case 'deleted-by-them':
      return 'They deleted this; you changed it.'
    case 'deleted-by-us':
      return 'You deleted this; they changed it.'
    case 'move':
      return 'You both moved this layer, to different places.'
    case 'file':
      return 'You both changed this file.'
    case 'value':
      return 'You both changed the same settings.'
    default:
      return c.props.length === 1 ? 'You both changed this.' : `You both changed ${c.props.length} things here.`
  }
}

/** Labels of the two whole-conflict choices. */
function wholeLabels(c: MergeConflict): [string, string] {
  if (c.kind === 'deleted-by-them') return ['Keep it', 'Delete it']
  if (c.kind === 'deleted-by-us') return ['Keep deleted', 'Restore incoming']
  return ['Current', 'Incoming']
}

/**
 * Conflicts of a Sync, resolved on the canvas: each layer both people changed shows outlined in
 * the current version (yours) against the incoming one (from GitHub), with a slider, and in the
 * result. Pick current or incoming for the whole layer or per property; Finish writes the merge
 * and sends it to GitHub.
 */
export function MergeView({ session, onChange, onClose, onDone }: { session: MergeSession; onChange: (s: MergeSession | null) => void; onClose: () => void; onDone: (note: string) => void }) {
  const [active, setActive] = useState<string | null>(session.conflicts[0]?.id ?? null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [stamp, setStamp] = useState(() => Date.now())
  const conflict = session.conflicts.find((c) => c.id === active) ?? session.conflicts[0]
  const file = conflict?.file
  const isFrame = !!file && /\.html?$/i.test(file)
  const isImage = !!file && /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(file)
  const done = session.conflicts.filter((c) => decided(c, session.choices[c.id])).length
  const total = session.conflicts.length

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !cancelling) {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, cancelling])

  const choose = async (c: MergeConflict, choice: MergeChoice | null) => {
    setError('')
    const r = await window.api.gitMergeChoose(c.id, choice)
    if (r.error) return setError(r.error)
    onChange(r.ok ?? null)
    setStamp(Date.now())
  }
  const chooseProp = (c: MergeConflict, prop: string, side: Side) => {
    const cur = session.choices[c.id]
    const rec: Record<string, Side> = typeof cur === 'object' ? { ...cur } : typeof cur === 'string' ? Object.fromEntries(c.props.map((p) => [p.prop, cur])) : {}
    rec[prop] = side
    // All the same: store it as one choice.
    const vals = c.props.map((p) => rec[p.prop])
    choose(c, vals.every((v) => v && v === vals[0]) ? vals[0] : rec)
  }
  const chooseAll = async (side: Side) => {
    for (const c of session.conflicts) await window.api.gitMergeChoose(c.id, side)
    const s = await window.api.gitMerge()
    onChange(s)
    setStamp(Date.now())
  }
  const finish = async () => {
    setBusy(true)
    setError('')
    const r = await window.api.gitMergeFinish()
    setBusy(false)
    if (r.error) return setError(r.error)
    onChange(null)
    onDone(r.ok?.pushed ? 'Merged and sent to GitHub.' : 'Merged.')
  }
  const cancel = async () => {
    setCancelling(false)
    await window.api.gitMergeCancel()
    onChange(null)
    onDone('Merge cancelled. Nothing was changed.')
  }

  // The frame: current and incoming with a slider, or the result; a picked conflict zooms to its layer.
  const [side, setSide] = useState<'compare' | 'result'>('compare')
  const [tick, setTick] = useState(0)
  const size = session.files.find((f) => f.path === file)?.size ?? { width: 1440, height: 900 }
  const markSel = conflict?.mark ? `[data-mid="${conflict.mark.split(',')[0]}"]` : null
  const focus = markSel ? { before: markSel, after: markSel } : null

  const byFile = useMemo(() => {
    const m = new Map<string, MergeConflict[]>()
    for (const c of session.conflicts) m.set(c.file, [...(m.get(c.file) ?? []), c])
    return [...m]
  }, [session.conflicts])
  const fileName = (path: string) => session.files.find((f) => f.path === path)?.name ?? path.slice(path.lastIndexOf('/') + 1)
  // Every conflicted layer of the frame is outlined, so picking another one needs no reload.
  const marks = (byFile.find(([f]) => f === file)?.[1] ?? []).flatMap((c) => (c.mark ? c.mark.split(',') : []))
  const markQ = marks.length ? `&mark=${encodeURIComponent(marks.join(','))}` : ''
  const frameSrc = (x: 'ours' | 'theirs' | 'result') => `canvas://merge-${x}/${file}?v=${x === 'result' ? stamp : 0}&still=1&measure=1${markQ}`

  return createPortal(
    <div className="dialog-backdrop change-view merge-view">
      <div className="change-panel" role="dialog" aria-label="Resolve conflicts">
        <div className="change-bar">
          <span className="change-name">
            Resolve conflicts
            <span className="dim">
              {' '}
              · {done} of {total} chosen · incoming from GitHub’s <b>{session.branch}</b>
            </span>
          </span>
          <span className="spacer" />
          <button className="btn" onClick={() => chooseAll('ours')}>
            Use all current
          </button>
          <button className="btn" onClick={() => chooseAll('theirs')}>
            Use all incoming
          </button>
          <button className="btn" onClick={() => setCancelling(true)}>
            Cancel merge
          </button>
          <button className="btn primary" disabled={busy || done < total} title={done < total ? 'Choose a version for every conflict first' : 'Write the merge and send it to GitHub'} onClick={finish}>
            <Icon name="gitMerge" size={14} />
            {busy ? 'Merging…' : 'Finish merge'}
          </button>
          <button className="icon-btn" title="Close (the merge stays open in Source control)" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>
        {error && <p className="sc-error merge-error">{error}</p>}
        <div className="merge-body">
          <div className="merge-list">
            {byFile.map(([path, list]) => (
              <div key={path} className="merge-file">
                <div className="merge-file-head">
                  <span className="merge-file-name">{fileName(path)}</span>
                  <span className="dim">{path}</span>
                </div>
                {list.map((c) => {
                  const ch = session.choices[c.id]
                  const [mineL, theirsL] = wholeLabels(c)
                  const whole = typeof ch === 'string' ? ch : null
                  return (
                    <div key={c.id} className={`merge-card${c.id === conflict?.id ? ' on' : ''}${decided(c, ch) ? ' done' : ''}`} onClick={() => (setActive(c.id), setTick((t) => t + 1))}>
                      <div className="merge-card-head">
                        <span className="merge-card-state">{decided(c, ch) ? <Icon name="check" size={12} strokeWidth={2.4} /> : null}</span>
                        <span className="merge-card-title">{c.path.length ? c.path.join(' › ') : c.title}</span>
                      </div>
                      <p className="merge-card-what dim">{what(c)}</p>
                      {c.props.length > 0 && c.kind !== 'deleted-by-them' && c.kind !== 'deleted-by-us' ? (
                        <div className="merge-props">
                          {c.props.map((p) => {
                            const s = sideOf(ch, p.prop)
                            const look = seen(p)
                            return (
                              <div key={p.prop} className="merge-prop">
                                <span className="merge-prop-name" title={p.base !== null ? `Before: ${p.base}` : undefined}>
                                  {PROP_LABEL[p.prop] ?? p.prop}
                                </span>
                                <button className={`merge-pick${s === 'ours' ? ' on' : ''}`} title={look ? 'The current version: left of the line in the frame' : (p.ours ?? 'removed')} onClick={(e) => (e.stopPropagation(), chooseProp(c, p.prop, 'ours'))}>
                                  <span className="merge-pick-who">Current</span>
                                  {look ? (p.ours === null ? 'removed' : 'left of the line') : shown(p, p.ours)}
                                </button>
                                <button className={`merge-pick${s === 'theirs' ? ' on' : ''}`} title={look ? 'The incoming version: right of the line in the frame' : (p.theirs ?? 'removed')} onClick={(e) => (e.stopPropagation(), chooseProp(c, p.prop, 'theirs'))}>
                                  <span className="merge-pick-who">Incoming</span>
                                  {look ? (p.theirs === null ? 'removed' : 'right of the line') : shown(p, p.theirs)}
                                </button>
                              </div>
                            )
                          })}
                        </div>
                      ) : null}
                      {(c.props.length !== 1 || c.kind === 'deleted-by-them' || c.kind === 'deleted-by-us') && (
                        <div className="seg merge-whole">
                          <button className={whole === 'ours' ? 'on' : ''} onClick={(e) => (e.stopPropagation(), choose(c, 'ours'))}>
                            {c.props.length > 1 ? 'All current' : mineL}
                          </button>
                          <button className={whole === 'theirs' ? 'on' : ''} onClick={(e) => (e.stopPropagation(), choose(c, 'theirs'))}>
                            {c.props.length > 1 ? 'All incoming' : theirsL}
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
          <div className="merge-preview">
            {file && isFrame ? (
              <>
                <div className="merge-head">
                  <div className="seg merge-sides">
                    <button className={side === 'compare' ? 'on' : ''} onClick={() => setSide('compare')}>
                      Current ↔ Incoming
                    </button>
                    <button className={side === 'result' ? 'on' : ''} onClick={() => setSide('result')}>
                      Result
                    </button>
                  </div>
                </div>
                <DiffStage
                  key={`${side}|${file}`}
                  before={side === 'compare' ? frameSrc('ours') : null}
                  after={side === 'compare' ? frameSrc('theirs') : frameSrc('result')}
                  size={size}
                  labels={side === 'compare' ? ['Current', 'Incoming'] : ['', 'Result']}
                  focus={focus}
                  focusKey={`${conflict?.id}|${tick}`}
                />
              </>
            ) : file && isImage ? (
              <div className="merge-images">
                {(['ours', 'theirs'] as const).map((side) => (
                  <figure key={side}>
                    <img src={`canvas://merge-${side}/${file}?v=${stamp}`} alt="" />
                    <figcaption className="dim">{side === 'ours' ? 'Current' : 'Incoming'}</figcaption>
                  </figure>
                ))}
              </div>
            ) : (
              <div className="change-empty dim">{file ? `${file} isn’t a frame: choose its values on the left.` : 'No conflicts.'}</div>
            )}
          </div>
        </div>
      </div>
      {cancelling && (
        <ConfirmDialog
          title="Cancel the merge?"
          message="Your files stay as they are and GitHub’s new versions aren’t merged. Sync again to start over."
          confirmLabel="Cancel merge"
          danger
          onConfirm={cancel}
          onCancel={() => setCancelling(false)}
        />
      )}
    </div>,
    document.body
  )
}
