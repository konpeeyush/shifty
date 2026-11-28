import { useCallback, useEffect, useRef, useState } from 'react'
import type { Reference } from '../shared/types'
import { Icon } from './icons'
import { Markdown } from './Markdown'
import { ThemeList, TokenBoard, type ThemeMode } from './Theme'

export type DesignSection = 'brief' | 'theme' | 'references'

interface Props {
  section: DesignSection
  mode: ThemeMode
  onMode: (m: ThemeMode) => void
  notify: (msg: string) => void
}

/** Sidebar list of the design-context sections (shown in the left sidebar in Design mode). */
export function DesignNav({ section, onSection }: { section: DesignSection; onSection: (s: DesignSection) => void }) {
  return (
    <nav className="design-nav">
      {(
        [
          ['brief', 'Brief', 'brief', 'DESIGN.md'],
          ['theme', 'Theme', 'palette', 'tokens.css'],
          ['references', 'References', 'references', 'references/']
        ] as const
      ).map(([id, label, icon, file]) => (
        <button key={id} className={`design-nav-item${section === id ? ' on' : ''}`} onClick={() => onSection(id)}>
          <Icon name={icon} size={15} />
          <span>{label}</span>
          <span className="dim mono">{file}</span>
        </button>
      ))}
      <p className="design-nav-hint dim">
        Your agent reads these files before designing new screens, so it follows your brief, tokens and references.
      </p>
    </nav>
  )
}

/** The project's design context: DESIGN.md, tokens, references — files the agent reads too. */
export function DesignView({ section, mode, onMode, notify }: Props) {
  return (
    <div className="design-view">
      <div className="design-body">
        {section === 'brief' && <Brief notify={notify} />}
        {section === 'theme' && (
          <div className="design-theme">
            <div className="design-theme-list">
              <ThemeList mode={mode} onMode={onMode} />
            </div>
            <div className="design-theme-board">
              <TokenBoard mode={mode} />
            </div>
          </div>
        )}
        {section === 'references' && <References notify={notify} />}
      </div>
    </div>
  )
}

// ---------- Brief (DESIGN.md) ----------

function Brief({ notify }: { notify: (m: string) => void }) {
  const [text, setText] = useState<string | null | undefined>(undefined)
  const [editing, setEditing] = useState(false)
  const saved = useRef('')
  const timer = useRef(0)

  const load = useCallback(
    () =>
      window.api.readDesignMd().then((t) => {
        // don't clobber what the user is typing
        if (!editing || t === saved.current) {
          setText(t)
          saved.current = t ?? ''
        }
      }),
    [editing]
  )
  useEffect(() => {
    load()
    return window.api.onProjectChanged(load)
  }, [load])

  const save = async (t: string) => {
    window.clearTimeout(timer.current)
    if (t === saved.current) return
    saved.current = t
    const r = await window.api.writeDesignMd(t)
    if (r.error) notify(r.error)
  }

  if (text === undefined) return null
  if (text === null) {
    return (
      <div className="design-empty">
        <Icon name="brief" size={28} />
        <h2>No design brief yet</h2>
        <p className="dim">
          DESIGN.md holds the product, tone, principles and decisions. Your agent reads it before it designs, and records
          what you agree on.
        </p>
        <button
          className="btn primary big"
          onClick={async () => {
            const r = await window.api.createDesignMd()
            if (r.error) return notify(r.error)
            setText(r.ok ?? '')
            saved.current = r.ok ?? ''
            setEditing(true)
          }}
        >
          <Icon name="add" size={16} />
          Create DESIGN.md
        </button>
      </div>
    )
  }
  return (
    <div className="brief">
      <div className="brief-bar">
        <span className="dim mono">DESIGN.md</span>
        <span className="spacer" />
        <div className="seg">
          <button className={!editing ? 'on' : ''} onClick={() => (save(text), setEditing(false))}>
            Preview
          </button>
          <button className={editing ? 'on' : ''} onClick={() => setEditing(true)}>
            Edit
          </button>
        </div>
      </div>
      {editing ? (
        <textarea
          className="brief-editor"
          autoFocus
          spellCheck
          value={text}
          onChange={(e) => {
            const t = e.target.value
            setText(t)
            window.clearTimeout(timer.current)
            timer.current = window.setTimeout(() => save(t), 600)
          }}
          onBlur={() => save(text)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 's') {
              e.preventDefault()
              save(text)
            }
          }}
        />
      ) : (
        <div className="brief-preview" onDoubleClick={() => setEditing(true)}>
          <Markdown text={text} />
        </div>
      )}
    </div>
  )
}

// ---------- References ----------

function References({ notify }: { notify: (m: string) => void }) {
  const [refs, setRefs] = useState<Reference[]>([])
  const [linking, setLinking] = useState(false)
  const [url, setUrl] = useState('')
  const [over, setOver] = useState(false)

  const load = useCallback(() => window.api.listRefs().then(setRefs), [])
  useEffect(() => {
    load()
    return window.api.onProjectChanged(load)
  }, [load])

  const run = async (p: Promise<{ error?: string }>) => {
    const r = await p
    if (r.error) notify(r.error)
    load()
  }

  // Paste an image (screenshot, copied image) straight into the board.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea')) return
      if (![...(e.clipboardData?.items ?? [])].some((i) => i.type.startsWith('image/'))) return
      e.preventDefault()
      e.stopImmediatePropagation()
      run(window.api.pasteRefImage())
    }
    document.addEventListener('paste', onPaste, true)
    return () => document.removeEventListener('paste', onPaste, true)
  }, [])

  const addLink = () => {
    const u = url.trim()
    if (!u) return setLinking(false)
    run(window.api.addRefLink(/^https?:\/\//i.test(u) ? u : `https://${u}`, ''))
    setUrl('')
    setLinking(false)
  }

  return (
    <div
      className={`references${over ? ' drop' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const paths = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean)
        if (paths.length) run(window.api.addRefImages(paths))
      }}
    >
      <div className="references-bar">
        <span className="dim">
          {refs.length} reference{refs.length === 1 ? '' : 's'} · drop or paste images, add links, write notes for the agent
        </span>
        <span className="spacer" />
        {linking ? (
          <input
            className="ref-url"
            autoFocus
            placeholder="https://…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addLink()
              if (e.key === 'Escape') setLinking(false)
            }}
            onBlur={addLink}
          />
        ) : (
          <button className="btn" onClick={() => setLinking(true)}>
            <Icon name="link" size={14} />
            Add link
          </button>
        )}
        <button className="btn light" onClick={() => run(window.api.pickRefImages())}>
          <Icon name="add" size={14} />
          Add images
        </button>
      </div>
      {!refs.length ? (
        <div className="design-empty">
          <Icon name="references" size={28} />
          <h2>Collect inspiration</h2>
          <p className="dim">
            Drop screenshots and images here, paste them, or add links. Notes tell the agent what to take from each one.
          </p>
        </div>
      ) : (
        <div className="ref-grid">
          {refs.map((r) => (
            <RefCard key={r.id} r={r} onChange={(p) => run(window.api.updateRef(r.id, p))} onRemove={() => run(window.api.removeRef(r.id))} />
          ))}
        </div>
      )}
    </div>
  )
}

function RefCard({ r, onChange, onRemove }: { r: Reference; onChange: (p: { title?: string; note?: string }) => void; onRemove: () => void }) {
  const host = r.url ? new URL(r.url).hostname.replace(/^www\./, '') : ''
  return (
    <div className="ref-card">
      {r.type === 'image' ? (
        <img className="ref-img" src={`canvas://project/${r.file}`} alt={r.title} draggable={false} />
      ) : (
        <a className="ref-link" href={r.url} target="_blank" rel="noreferrer" title={r.url}>
          <Icon name="link" size={18} />
          <span>{host}</span>
        </a>
      )}
      <div className="ref-meta">
        <input
          className="ref-title"
          defaultValue={r.title}
          key={r.id + r.title}
          onBlur={(e) => e.target.value.trim() !== r.title && onChange({ title: e.target.value.trim() })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <textarea
          className="ref-note"
          placeholder="What should the agent take from this?"
          defaultValue={r.note}
          key={r.id + r.note}
          rows={2}
          onBlur={(e) => e.target.value !== r.note && onChange({ note: e.target.value })}
        />
      </div>
      <button className="icon-btn ref-remove" title={r.type === 'image' ? 'Remove (image goes to the Trash)' : 'Remove'} onClick={onRemove}>
        <Icon name="trash" size={14} />
      </button>
    </div>
  )
}
