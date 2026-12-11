import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Snapshot } from '../shared/types'
import { Icon } from './icons'
import { ConfirmDialog } from './controls'

const REASON: Record<Snapshot['reason'], string> = {
  opened: 'Opened project',
  edits: 'Your edits',
  agent: 'Agent edits',
  'before-agent': 'Before asking the agent',
  manual: 'Saved version',
  'before-restore': 'Before restore'
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' })
const dayOf = (ms: number) => {
  const d = new Date(ms)
  const today = new Date()
  const y = new Date(Date.now() - 86400000)
  if (d.toDateString() === today.toDateString()) return 'Today'
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  return dayFmt.format(d)
}

/** Frame name for a project path: its title on the canvas when known, else the file name. */
type Names = (file: string) => string
const isFrame = (f: string) => /\.html?$/i.test(f)

/** "3 frames, tokens" summary of what a snapshot changed. */
function summary(s: Snapshot) {
  if (!s.changed.length) return s.reason === 'opened' ? `${s.fileCount} files` : 'No changes'
  const isComp = (f: string) => f.startsWith('components/')
  const frames = s.changed.filter((c) => isFrame(c.file) && !isComp(c.file)).length
  const comps = s.changed.filter((c) => isComp(c.file)).length
  const other = s.changed.filter((c) => !isFrame(c.file)).map((c) => (c.file === 'tokens.css' ? 'tokens' : 'brief'))
  const n = (k: number, w: string) => (k ? `${k} ${w}${k === 1 ? '' : 's'}` : '')
  return [n(frames, 'frame'), n(comps, 'component'), ...other].filter(Boolean).join(', ')
}

interface Props {
  projectRoot: string
  names: Names
  frameSize: (file: string) => { width: number; height: number }
  notify: (msg: string) => void
  onClose: () => void
}

/**
 * Version history (#14): automatic and named snapshots of the project. Pick one to see what it
 * changed and how it differs from now, preview a frame (this version vs now), and restore one
 * frame or the whole project. Restoring snapshots the current state first.
 */
export function HistoryPanel({ projectRoot, names, frameSize, notify, onClose }: Props) {
  const [list, setList] = useState<Snapshot[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [cmp, setCmp] = useState<{ files: string[]; changed: Snapshot['changed'] } | null>(null)
  const [name, setName] = useState('')
  const [preview, setPreview] = useState<{ id: string; file: string } | null>(null)
  const [confirm, setConfirm] = useState<Snapshot | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)

  const load = () => window.api.listSnapshots().then((l) => setList([...l].reverse()))
  useEffect(() => {
    load()
    return window.api.onHistoryChanged(load)
  }, [projectRoot])

  useEffect(() => {
    setCmp(null)
    if (open) window.api.compareSnapshot(open).then(setCmp)
  }, [open, list])

  const save = async () => {
    const s = await window.api.snapshot('manual', name.trim() || undefined)
    setName('')
    notify(s ? `Saved “${s.name ?? 'version'}”` : 'Nothing changed since the last version')
    load()
  }

  const restore = async (id: string, file?: string) => {
    const r = await window.api.restoreSnapshot(id, file)
    if (r.error) return notify(r.error)
    notify(file ? `Restored ${names(file)}` : `Restored the project (${r.files?.length ?? 0} file${r.files?.length === 1 ? '' : 's'})`)
    setPreview(null)
    load()
  }

  let lastDay = ''
  return (
    <aside className="inspector side-panel">
      <div className="insp-title">
        <Icon name="history" size={14} />
        <span className="side-title">Version history</span>
        <span className="spacer" />
        <button className="icon-btn" title="Close" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="side-actions row">
        <input
          className="side-input"
          placeholder="Name this version…"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && save()}
        />
        <button className="btn" onClick={save}>
          Save
        </button>
      </div>
      {!list.length && (
        <div className="side-empty dim">
          Snapshots appear here after each agent run and every few minutes of editing. They’re kept in <code>.canvas/history/</code>, never in git.
        </div>
      )}
      <div className="side-list">
        {list.map((s, i) => {
          const day = dayOf(s.at)
          const head = day !== lastDay
          lastDay = day
          const isOpen = open === s.id
          return (
            <div key={s.id}>
              {head && <div className="history-day dim">{day}</div>}
              <div className={`history-row${isOpen ? ' open' : ''}`} onClick={() => setOpen(isOpen ? null : s.id)}>
                <span className={`history-dot ${s.name ? 'named' : s.reason}`} />
                <div className="history-main">
                  {renaming === s.id ? (
                    <input
                      className="side-input"
                      autoFocus
                      defaultValue={s.name ?? ''}
                      placeholder={REASON[s.reason]}
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                        if (e.key === 'Escape') setRenaming(null)
                      }}
                      onBlur={async (e) => {
                        setRenaming(null)
                        await window.api.renameSnapshot(s.id, e.target.value)
                        load()
                      }}
                    />
                  ) : (
                    <div className="history-title" onDoubleClick={(e) => (e.stopPropagation(), setRenaming(s.id))} title="Double-click to name">
                      {s.name ?? REASON[s.reason]}
                      {i === 0 && <span className="history-latest">Latest</span>}
                    </div>
                  )}
                  <div className="dim history-meta">
                    {timeFmt.format(s.at)}
                    {s.name ? ` · ${REASON[s.reason]}` : ''} · {summary(s)}
                  </div>
                </div>
              </div>
              {isOpen && (
                <div className="history-detail">
                  {!!s.changed.length && (
                    <>
                      <div className="history-label dim">Changed in this version</div>
                      {s.changed.map((c) => (
                        <div key={c.file} className="history-file">
                          <span className={`history-kind ${c.kind}`}>{c.kind === 'added' ? '+' : c.kind === 'removed' ? '−' : '•'}</span>
                          <span className="history-file-name" title={c.file}>
                            {names(c.file)}
                          </span>
                          {isFrame(c.file) && c.kind !== 'removed' && (
                            <button className="icon-btn tiny" title="Preview this version" onClick={() => setPreview({ id: s.id, file: c.file })}>
                              <Icon name="view" size={13} />
                            </button>
                          )}
                        </div>
                      ))}
                    </>
                  )}
                  {cmp && (
                    <>
                      <div className="history-label dim">
                        {cmp.changed.length ? `Differs from now (${cmp.changed.length})` : 'Same as now'}
                      </div>
                      {cmp.changed.map((c) => (
                        <div key={c.file} className="history-file">
                          <span className={`history-kind ${c.kind}`}>{c.kind === 'added' ? 'new' : c.kind === 'removed' ? 'here' : '≠'}</span>
                          <span className="history-file-name" title={c.file}>
                            {names(c.file)}
                          </span>
                          {isFrame(c.file) && c.kind !== 'added' && (
                            <>
                              <button className="icon-btn tiny" title="Preview: this version vs now" onClick={() => setPreview({ id: s.id, file: c.file })}>
                                <Icon name="view" size={13} />
                              </button>
                              <button className="btn tiny" title="Restore just this frame" onClick={() => restore(s.id, c.file)}>
                                Restore
                              </button>
                            </>
                          )}
                        </div>
                      ))}
                    </>
                  )}
                  <button className="btn full" disabled={!!cmp && !cmp.changed.length} onClick={() => setConfirm(s)}>
                    <Icon name="back" size={12} />
                    Restore this version
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>
      {preview && (
        <HistoryPreview
          id={preview.id}
          file={preview.file}
          name={names(preview.file)}
          size={frameSize(preview.file)}
          onRestore={() => restore(preview.id, preview.file)}
          onClose={() => setPreview(null)}
        />
      )}
      {confirm && (
        <ConfirmDialog
          title="Restore this version?"
          message={
            <>
              Every frame, component, <code>tokens.css</code> and <code>DESIGN.md</code> goes back to how it was at{' '}
              {timeFmt.format(confirm.at)} ({dayOf(confirm.at).toLowerCase()}). The current state is saved as a version first, so
              you can come back to it.
            </>
          }
          confirmLabel="Restore"
          onConfirm={() => {
            const s = confirm
            setConfirm(null)
            restore(s.id)
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
    </aside>
  )
}

/** Large preview of one frame: this version or the project now. */
function HistoryPreview({ id, file, name, size, onRestore, onClose }: { id: string; file: string; name: string; size: { width: number; height: number }; onRestore: () => void; onClose: () => void }) {
  const [which, setWhich] = useState<'then' | 'now'>('then')
  const [stamp] = useState(() => Date.now())
  const [box, setBox] = useState({ w: window.innerWidth - 160, h: window.innerHeight - 180 })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    const onResize = () => setBox({ w: window.innerWidth - 160, h: window.innerHeight - 180 })
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onResize)
    }
  }, [onClose])
  const k = Math.min(1, box.w / size.width, Math.max(box.h, 200) / size.height)
  return createPortal(
    <div className="dialog-backdrop history-preview" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="history-preview-bar">
        <span className="history-preview-name">{name}</span>
        <div className="seg">
          <button className={which === 'then' ? 'on' : ''} onClick={() => setWhich('then')}>
            This version
          </button>
          <button className={which === 'now' ? 'on' : ''} onClick={() => setWhich('now')}>
            Now
          </button>
        </div>
        <span className="spacer" />
        <button className="btn primary" onClick={onRestore}>
          Restore this frame
        </button>
        <button className="icon-btn" title="Close (Esc)" onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="history-preview-stage" style={{ width: size.width * k, height: size.height * k }}>
        {(['then', 'now'] as const).map((w) => (
          <iframe
            key={w}
            title={`${name} (${w})`}
            src={w === 'then' ? `canvas://history-${id}/${file}?still=1` : `canvas://project/${file}?v=${stamp}&still=1`}
            width={size.width}
            height={size.height}
            style={{ transform: `scale(${k})`, visibility: which === w ? 'visible' : 'hidden' }}
          />
        ))}
      </div>
    </div>,
    document.body
  )
}
