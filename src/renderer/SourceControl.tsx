import { useCallback, useEffect, useRef, useState } from 'react'
import type { FileChanges, GitChange, GitCommit, GitState, MergeSession, PreviewInfo, PullRequestInfo } from '../shared/types'
import { Icon } from './icons'
import { timeAgo } from './Comments'
import { ConfirmDialog } from './controls'
import { ChangeView } from './ChangeView'
import { MergeView } from './MergeView'
import { CompareView } from './CompareView'
import { PullRequestCard, PullRequestDialog } from './PullRequest'
import { PreviewCard } from './Preview'
import { changeLine, groupChanges } from '../shared/changes'
import { openGitHubSignIn, useGitHubUser } from './GitHubAccount'

export { useGitHubUser, setGitHubUser, AccountButton, InlineSignIn } from './GitHubAccount'

/** Sign-in for the Source control panel. */
function SignIn() {
  return (
    <div className="sc-intro">
      <Icon name="github" size={22} />
      <p className="sc-intro-title">Collaborate on GitHub</p>
      <p className="dim">Keep this project in a GitHub repository. Invite people to it, save versions and sync each other’s changes. Nothing goes through a Shifty server.</p>
      <button className="btn full primary sc-signin-btn" onClick={() => openGitHubSignIn()}>
        <Icon name="github" size={14} />
        Sign in with GitHub
      </button>
    </div>
  )
}

// ---------- publish ----------

/** Repo name GitHub would accept, from the project's name. */
const repoSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 90) || 'design'

function Publish({ projectName, onDone }: { projectName: string; onDone: () => void }) {
  const [name, setName] = useState(() => repoSlug(projectName))
  const [priv, setPriv] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const go = async () => {
    setBusy(true)
    setError('')
    const r = await window.api.gitPublish({ name: name.trim(), private: priv })
    setBusy(false)
    if (r.error) setError(r.error)
    else onDone()
  }
  return (
    <div className="sc-intro">
      <Icon name="github" size={22} />
      <p className="sc-intro-title">Publish to GitHub</p>
      <p className="dim">This project is only on this computer. Publish it to a new repository, then invite people from the repository’s settings on GitHub.</p>
      <label className="sc-label dim">Repository name</label>
      <input className="text-field" value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && !busy && go()} />
      <div className="seg sc-vis">
        <button className={priv ? 'on' : ''} onClick={() => setPriv(true)}>
          Private
        </button>
        <button className={!priv ? 'on' : ''} onClick={() => setPriv(false)}>
          Public
        </button>
      </div>
      <button className="btn full primary" disabled={busy || !name.trim()} onClick={go}>
        {busy ? 'Publishing…' : 'Publish'}
      </button>
      {error && <p className="sc-error">{error}</p>}
    </div>
  )
}

// ---------- the panel ----------

/** File-type icon for the Changes list. */
function FileIcon({ path }: { path: string }) {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  const kind = /^html?$/.test(ext) ? (path.startsWith('components/') ? 'component' : 'frame') : ext === 'css' ? 'css' : ext === 'md' ? 'md' : /^(png|jpe?g|gif|webp|svg|avif)$/.test(ext) ? 'image' : ext === 'json' ? 'json' : /^(woff2?|ttf|otf)$/.test(ext) ? 'font' : 'file'
  const icon = ({ frame: 'frame', component: 'component', css: 'palette', md: 'brief', image: 'layerImage', json: 'code', font: 'font', file: 'file' } as const)[kind]
  return (
    <span className={`sc-ficon ${kind}`}>
      <Icon name={icon} size={14} />
    </span>
  )
}

const KIND = { added: { mark: 'A', label: 'New' }, modified: { mark: 'M', label: 'Changed' }, deleted: { mark: 'D', label: 'Deleted' } } as const

/** The changed layers of a design file, under its row in Changes. */
function LayerLines({ file, onReveal, onOpen }: { file: FileChanges; onReveal: (selector: string) => void; onOpen: () => void }) {
  const [all, setAll] = useState(false)
  const groups = groupChanges(file.layers)
  const list = all ? groups : groups.slice(0, 12)
  return (
    <div className="sc-layers">
      {list.map(({ c, i, n }) => {
        const l = changeLine(c)
        return (
          <div
            key={i}
            className={`sc-layer ${c.kind}`}
            title={`${l.all}${c.kind === 'removed' ? ' (click to see the last saved version)' : ' (click to select it)'}`}
            onClick={() => (c.kind === 'removed' || c.selector === 'body' ? onOpen() : onReveal(c.selector))}
          >
            <span className="sc-layer-dot" />
            <span className="sc-layer-name">{l.name}</span>
            {n > 1 && <span className="sc-layer-times">×{n}</span>}
            <span className="sc-layer-text dim">› {l.text}</span>
          </div>
        )
      })}
      {!all && groups.length > 12 && (
        <button className="sc-layer-more dim" onClick={() => setAll(true)}>
          {groups.length - 12} more…
        </button>
      )}
    </div>
  )
}

/** Collapsible section, remembered per name. `dock`: sits at the bottom and opens upwards. */
/** Space a docked section leaves for the sections above it (keep in step with styles.css). */
const DOCK_ROOM = 180

export function Section({ id, title, count, grow, dock, actions, children }: { id: string; title: string; count?: number; grow?: boolean; dock?: boolean; actions?: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(() => {
    const v = localStorage.getItem(`sc-open-${id}`)
    return v === null ? !dock : v !== '0'
  })
  const toggle = () => {
    localStorage.setItem(`sc-open-${id}`, open ? '0' : '1')
    setOpen(!open)
  }
  // Docked: height in px (0 = default share), dragged from the top edge; animated open/close.
  const box = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(() => Number(localStorage.getItem(`sc-height-${id}`)) || 0)
  const [dragging, setDragging] = useState(false)
  const HEAD = 30
  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault()
    const el = box.current!
    // Leave room above for the Changes list (its header and empty state).
    const max = (el.parentElement?.clientHeight ?? 600) - DOCK_ROOM
    const y0 = e.clientY
    const h0 = open ? el.offsetHeight : HEAD
    let h = h0
    setDragging(true)
    const move = (ev: PointerEvent) => {
      h = Math.round(Math.min(max, Math.max(HEAD + 60, h0 + (y0 - ev.clientY))))
      setHeight(h)
      if (!open && h > HEAD + 60) setOpen(true)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setDragging(false)
      localStorage.setItem(`sc-height-${id}`, String(h))
      localStorage.setItem(`sc-open-${id}`, '1')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const resetHeight = () => {
    setHeight(0)
    localStorage.removeItem(`sc-height-${id}`)
  }
  if (dock)
    return (
      <div ref={box} className={`sc-section dock${open ? ' open' : ''}${dragging ? ' dragging' : ''}`} style={{ height: open ? height || '45%' : HEAD }}>
        <div className="sc-sash" title="Drag to resize · double-click to reset" onPointerDown={startDrag} onDoubleClick={resetHeight} />
        <div className="sc-section-head">
          <button className="sc-section-toggle" onClick={toggle} aria-expanded={open}>
            <span className={`chevron${open ? ' open' : ''}`}>
              <Icon name="chevron" size={10} strokeWidth={2} />
            </span>
            {title}
          </button>
          {actions}
          {count !== undefined && count > 0 && <span className="sc-badge">{count}</span>}
        </div>
        <div className="sc-section-body" aria-hidden={!open}>
          {children}
        </div>
      </div>
    )
  return (
    <div className={`sc-section${open ? ' open' : ''}${grow && open ? ' grow' : ''}`}>
      <div className="sc-section-head">
        <button className="sc-section-toggle" onClick={toggle} aria-expanded={open}>
          <span className={`chevron${open ? ' open' : ''}`}>
            <Icon name="chevron" size={10} strokeWidth={2} />
          </span>
          {title}
        </button>
        {actions}
        {count !== undefined && count > 0 && <span className="sc-badge">{count}</span>}
      </div>
      {open && <div className="sc-section-body">{children}</div>}
    </div>
  )
}

/** Bottom bar: the current branch, a switcher and "New branch". */
function BranchBar({ st, onChanged, onError, onCompare }: { st: GitState; onChanged: () => void; onError: (msg: string) => void; onCompare: () => void }) {
  const [menu, setMenu] = useState<{ left: number; bottom: number } | null>(null)
  const [list, setList] = useState<{ name: string; remoteOnly: boolean }[]>([])
  const [naming, setNaming] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!menu) return
    const close = (e: PointerEvent) => !box.current?.contains(e.target as Node) && (setMenu(null), setNaming(null))
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [menu])
  const open = async () => {
    if (menu) return setMenu(null)
    setList(await window.api.gitBranches())
    const r = btn.current!.getBoundingClientRect()
    setMenu({ left: r.left, bottom: window.innerHeight - r.top + 6 })
  }
  const dirty = st.changes.length > 0
  const pick = async (name: string) => {
    setMenu(null)
    if (name === st.branch) return
    const r = await window.api.gitSwitch(name)
    if (r.error) onError(r.error)
    onChanged()
  }
  const create = async () => {
    const r = await window.api.gitCreateBranch(naming ?? '')
    if (r.error) return onError(r.error)
    setNaming(null)
    setMenu(null)
    onChanged()
  }
  return (
    <div className="sc-branchbar" ref={box}>
      <button ref={btn} className={`sc-branch-btn${menu ? ' on' : ''}`} title="Switch branch" onClick={open}>
        <Icon name="gitBranch" size={14} />
        <span className="sc-branch-name">{st.branch ?? 'detached'}</span>
        <span className="sc-branch-caret">
          <Icon name="chevron" size={10} strokeWidth={2} />
        </span>
      </button>
      {(st.ahead > 0 || st.behind > 0) && (
        <span className="sc-counts dim" title={`${st.behind} to get from GitHub, ${st.ahead} to send`}>
          {st.behind > 0 && <>↓{st.behind} </>}
          {st.ahead > 0 && <>↑{st.ahead}</>}
        </span>
      )}
      <span className="spacer" />
      {st.github && (
        <a className="icon-btn" href={`https://github.com/${st.github}${st.branch ? `/tree/${st.branch}` : ''}`} target="_blank" rel="noreferrer" title={`Open ${st.github} on GitHub`}>
          <Icon name="github" size={14} />
        </a>
      )}
      {menu && (
        <div className="context-menu branch-menu" style={menu} role="menu">
          <div className="branch-menu-title dim">{dirty ? 'Save a version before switching' : 'Switch branch'}</div>
          {list.map((b) => (
            <button key={b.name} className={`cm-item${dirty && b.name !== st.branch ? ' disabled' : ''}`} disabled={dirty && b.name !== st.branch} onClick={() => pick(b.name)}>
              <span className="cm-icon">{b.name === st.branch && <Icon name="check" size={14} />}</span>
              <span className="cm-label">{b.name}</span>
              {b.remoteOnly && <span className="cm-shortcut">on GitHub</span>}
            </button>
          ))}
          <div className="cm-sep" />
          <button className="cm-item" onClick={() => (setMenu(null), onCompare())}>
            <span className="cm-icon">
              <Icon name="gitCompare" size={14} />
            </span>
            <span className="cm-label">Compare branches…</span>
          </button>
          {naming === null ? (
            <button className="cm-item" onClick={() => setNaming('')}>
              <span className="cm-icon">
                <Icon name="add" size={14} />
              </span>
              <span className="cm-label">New branch…</span>
            </button>
          ) : (
            <div className="branch-new">
              <input
                autoFocus
                className="text-field"
                placeholder="Branch name, e.g. darker-hero"
                spellCheck={false}
                value={naming}
                onChange={(e) => setNaming(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && naming.trim()) create()
                  if (e.key === 'Escape') (e.stopPropagation(), setNaming(null))
                }}
              />
              <span className="dim">Starts from this version and keeps your unsaved changes.</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Source control view (left sidebar): like VS Code's, for designers. Save version commits
 * every change; Sync gets collaborators' versions and sends yours. Nothing runs on its own.
 */
export function SourceControl({ projectName, onReveal, onMarks, onNotice }: {
  projectName: string
  /** Select a layer on the canvas (from a line in Changes) */
  onReveal: (file: string, selector: string) => void
  /** The changed layers to outline on the canvas (null: none) */
  onMarks: (marks: Record<string, { selector: string; kind: 'added' | 'changed' }[]> | null) => void
  onNotice: (text: string) => void
}) {
  const user = useGitHubUser()
  const [st, setSt] = useState<GitState | null>(null)
  const [log, setLog] = useState<GitCommit[]>([])
  const [layers, setLayers] = useState<FileChanges[]>([])
  const [merge, setMerge] = useState<MergeSession | null>(null)
  const [resolving, setResolving] = useState(false)
  const [showMarks, setShowMarks] = useState(() => localStorage.getItem('sc-marks') !== '0')
  const [closed, setClosed] = useState<Set<string>>(() => new Set())
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState<'' | 'save' | 'sync'>('')
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null)
  const [viewing, setViewing] = useState<GitChange | null>(null)
  const [discarding, setDiscarding] = useState<GitChange | null>(null)
  const [pull, setPull] = useState<{ pr: PullRequestInfo | null; defaultBranch: string; branch: string } | null>(null)
  const [pullStamp, setPullStamp] = useState(0)
  const [preview, setPreview] = useState<PreviewInfo | null | undefined>(undefined)
  const [comparing, setComparing] = useState<{ from: string; to: string; branches: string[] } | null>(null)
  const [opening, setOpening] = useState<string[] | null>(null)
  const timer = useRef<number | undefined>(undefined)

  const refresh = useCallback(async () => {
    const s = await window.api.gitStatus()
    setSt(s)
    const own = s?.repo === 'own'
    setLog(own ? await window.api.gitHistory() : [])
    setLayers(own && s.changes.length ? await window.api.gitLayerChanges() : [])
    setMerge(own ? await window.api.gitMerge() : null)
  }, [])

  // Changed layers, outlined on the canvas while this panel is open.
  const marksRef = useRef(onMarks)
  marksRef.current = onMarks
  useEffect(() => {
    if (!showMarks) return marksRef.current(null)
    const marks: Record<string, { selector: string; kind: 'added' | 'changed' }[]> = {}
    for (const f of layers)
      for (const c of f.layers) if (c.side === 'after' && c.kind !== 'removed' && c.selector !== 'body') (marks[f.path] ??= []).push({ selector: c.selector, kind: c.kind })
    marksRef.current(marks)
  }, [layers, showMarks])
  useEffect(() => () => marksRef.current(null), [])

  useEffect(() => {
    refresh()
    // Files change while you and the agent work: refresh the list shortly after.
    const off = window.api.onProjectChanged(() => {
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(refresh, 400)
    })
    return () => {
      off()
      window.clearTimeout(timer.current)
    }
  }, [refresh])
  // The branch's pull request: on opening, on switching branch, after a sync and when the window comes back.
  const github = st?.github
  const branch = st?.branch
  useEffect(() => {
    if (!github || !branch || !user) return (setPull(null), setPreview(undefined))
    let alive = true
    const load = () => {
      window.api.githubPull().then((r) => {
        if (alive && r.ok !== undefined) setPull(r.ok)
      })
      window.api.previewInfo().then((r) => {
        if (alive && r.ok !== undefined) setPreview(r.ok)
      })
    }
    load()
    window.addEventListener('focus', load)
    return () => {
      alive = false
      window.removeEventListener('focus', load)
    }
  }, [github, branch, user, pullStamp])
  useEffect(() => {
    if (preview?.status !== 'building') return
    const t = window.setTimeout(() => setPullStamp((n) => n + 1), 20000)
    return () => window.clearTimeout(t)
  }, [preview])
  const branchNames = async () => [...new Set((await window.api.gitBranches()).map((b) => b.name))]
  const compare = async (from?: string, to?: string) => {
    const names = await branchNames()
    const base = pull?.defaultBranch ?? (names.includes('main') ? 'main' : names[0])
    const head = st?.branch ?? base
    setComparing({ from: from ?? base, to: to ?? (head === base ? (names.find((n) => n !== base) ?? base) : head), branches: names })
  }

  // Signed in or out (from anywhere): status and avatars depend on the account.
  useEffect(() => {
    if (user !== undefined) refresh()
  }, [user, refresh])

  const save = async () => {
    setBusy('save')
    setNote(null)
    const r = await window.api.gitCommit(message)
    setBusy('')
    if (r.error) setNote({ text: r.error, error: true })
    else setMessage('')
    refresh()
  }

  const sync = async () => {
    setBusy('sync')
    setNote(null)
    const r = await window.api.gitSync()
    setBusy('')
    if (r.error) setNote({ text: r.error, error: true })
    else if (r.ok && 'conflict' in r.ok) {
      setMerge(r.ok.conflict)
      setResolving(true)
    } else if (r.ok) {
      const { pulled, pushed } = r.ok
      setNote({ text: pulled || pushed ? [pulled && `Got ${pulled} version${pulled > 1 ? 's' : ''}`, pushed && `${pulled ? 'sent' : 'Sent'} ${pushed}`].filter(Boolean).join(', ') + '.' : 'Up to date.' })
    }
    setPullStamp((n) => n + 1)
    refresh()
  }

  const discard = async (c: GitChange) => {
    setDiscarding(null)
    const r = await window.api.gitDiscard(c.path)
    if (r.error) setNote({ text: r.error, error: true })
    refresh()
  }

  if (user === undefined || !st) return <div className="sc" />
  if (!user)
    return (
      <div className="sc">
        <SignIn />
      </div>
    )
  if (st.repo === 'outer')
    return (
      <div className="sc">
        <div className="sc-intro">
          <Icon name="gitBranch" size={22} />
          <p className="sc-intro-title">Part of another repository</p>
          <p className="dim">This project is inside the git repository at {st.outerRoot}. Use that repository’s own tools to save and share it.</p>
        </div>
      </div>
    )
  if (st.repo === 'none' || !st.remoteUrl)
    return (
      <div className="sc">
        <Publish projectName={projectName} onDone={refresh} />
      </div>
    )

  const changes = st.changes
  const syncLabel = st.behind || st.ahead ? `Sync${st.behind ? ` ↓${st.behind}` : ''}${st.ahead ? ` ↑${st.ahead}` : ''}` : 'Sync'
  return (
    <div className="sc">
      <div className="sc-commit">
        <textarea
          placeholder={changes.length ? 'What changed? (⌘↵ to save)' : 'No changes to save'}
          value={message}
          disabled={!changes.length}
          rows={2}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && changes.length && !busy && save()}
        />
        <div className="sc-actions">
          <button className="btn primary sc-save" disabled={!changes.length || !!busy} onClick={save}>
            <Icon name="check" size={14} />
            {busy === 'save' ? 'Saving…' : 'Save version'}
          </button>
          <button className="btn sc-sync" disabled={!!busy || changes.length > 0} title={changes.length ? 'Save a version first' : 'Get others’ versions and send yours'} onClick={sync}>
            <span className={busy === 'sync' ? 'spin' : ''}>
              <Icon name="refresh" size={14} />
            </span>
            {busy === 'sync' ? 'Syncing…' : syncLabel}
          </button>
        </div>
        {note && <p className={note.error ? 'sc-error' : 'sc-note dim'}>{note.text}</p>}
        {merge && (
          <div className="sc-merge">
            <Icon name="gitMerge" size={14} />
            <span>
              Merging GitHub’s changes: {merge.conflicts.length} conflict{merge.conflicts.length === 1 ? '' : 's'} to resolve
            </span>
            <button className="btn primary" onClick={() => setResolving(true)}>
              Resolve
            </button>
          </div>
        )}
      </div>

      <div className="sc-sections">
        {pull && pull.branch !== pull.defaultBranch && (
          <Section id="pull" title="Pull request">
            <PullRequestCard
              pr={pull.pr}
              branch={pull.branch}
              base={pull.defaultBranch}
              onOpen={async () => setOpening(await branchNames())}
              onCompare={() => compare(pull.pr?.state === 'open' ? pull.pr.base : pull.defaultBranch, pull.branch)}
            />
          </Section>
        )}
        {preview !== undefined && (
          <Section id="preview" title="Preview">
            <PreviewCard
              preview={preview}
              branch={st.branch}
              version={log[0]?.oid.slice(0, 7)}
              unsaved={changes.length}
              onPublished={(p) => {
                setPreview(p)
                setNote({ text: p.status === 'building' ? 'Published. GitHub is building the preview: it’s ready in about a minute.' : 'The preview is up to date.' })
              }}
              onError={(text) => setNote({ text, error: true })}
            />
          </Section>
        )}
        <Section
          id="changes"
          title="Changes"
          count={changes.length}
          grow
          actions={
            changes.length > 0 && (
              <button
                className={`icon-btn sc-head-btn${showMarks ? ' on' : ''}`}
                title={showMarks ? 'Hide changed layers on the canvas' : 'Outline changed layers on the canvas'}
                onClick={() => {
                  localStorage.setItem('sc-marks', showMarks ? '0' : '1')
                  setShowMarks(!showMarks)
                }}
              >
                <Icon name={showMarks ? 'view' : 'viewOff'} size={14} />
              </button>
            )
          }
        >
          {changes.length === 0 && (
            <div className="empty-mini">
              <span className="empty-mini-icon ok">
                <Icon name="check" size={15} />
              </span>
              <p className="empty-mini-title">No changes</p>
              <p className="empty-mini-text">Everything is saved in the latest version.</p>
            </div>
          )}
          {changes.map((c) => {
            const i = c.path.lastIndexOf('/')
            const fl = layers.find((f) => f.path === c.path && f.kind === c.kind)
            const open = !!fl?.layers.length && !closed.has(c.path)
            const toggle = (e: React.MouseEvent) => {
              e.stopPropagation()
              const next = new Set(closed)
              if (next.has(c.path)) next.delete(c.path)
              else next.add(c.path)
              setClosed(next)
            }
            return (
              <div key={c.path}>
                <div className={`sc-row${viewing?.path === c.path ? ' on' : ''}`} onClick={() => setViewing(c)} title={`${c.path} · ${KIND[c.kind].label}. Click to see what changed.`}>
                  {fl?.layers.length ? (
                    <button className="sc-row-chevron" onClick={toggle} title={open ? 'Hide changed layers' : 'Show changed layers'} aria-expanded={open}>
                      <span className={`chevron${open ? ' open' : ''}`}>
                        <Icon name="chevron" size={10} strokeWidth={2} />
                      </span>
                    </button>
                  ) : (
                    <span className="sc-row-chevron" />
                  )}
                  <FileIcon path={c.path} />
                  <span className={`sc-path${c.kind === 'deleted' ? ' deleted' : ''}`}>
                    {fl?.name ?? c.path.slice(i + 1)}
                    <span className="dim"> {fl?.name ? c.path : i > 0 ? c.path.slice(0, i) : ''}</span>
                  </span>
                  {!!fl?.layers.length && <span className="sc-layer-count dim">{groupChanges(fl.layers).length}</span>}
                  <span className={`sc-kind ${c.kind}`} title={KIND[c.kind].label}>
                    {KIND[c.kind].mark}
                  </span>
                </div>
                {open && fl && <LayerLines file={fl} onReveal={(sel) => onReveal(c.path, sel)} onOpen={() => setViewing(c)} />}
              </div>
            )
          })}
        </Section>
        <Section id="versions" title="Versions" count={log.length} dock>
          {log.length === 0 && <p className="dim sc-empty">No versions yet.</p>}
          <ol className="sc-timeline">
            {log.map((c, i) => {
              const local = i < st.ahead
              const merge = /^Merge\b/.test(c.message)
              // The line below a marker leads to the older version: dashed while this one isn't synced.
              const state = local ? 'local' : merge ? 'merge' : 'synced'
              return (
                <li key={c.oid} className={`sc-step ${state}${i === log.length - 1 ? ' last' : ''}`} title={`${c.oid.slice(0, 7)} · ${new Date(c.time).toLocaleString()}`}>
                  <span className="sc-marker">
                    <Icon name={local ? 'arrowUp' : merge ? 'gitMerge' : 'check'} size={11} strokeWidth={2.2} />
                  </span>
                  <div className="sc-step-body">
                    <div className="sc-step-head">
                      <span className="sc-step-title">{c.message.split('\n')[0]}</span>
                      {i === 0 && <span className="sc-latest">Latest</span>}
                    </div>
                    <div className="sc-step-meta">
                      {c.avatarUrl ? <img className="sc-avatar" src={c.avatarUrl} alt="" /> : <span className="sc-initial">{c.author.trim().charAt(0).toUpperCase()}</span>}
                      <span className="sc-step-author">{c.author}</span>
                      <span className="dim">· {timeAgo(c.time)}</span>
                    </div>
                    {local && <span className="sc-step-state">Not synced yet</span>}
                  </div>
                </li>
              )
            })}
          </ol>
        </Section>
      </div>

      <BranchBar st={st} onChanged={refresh} onError={(text) => setNote({ text, error: true })} onCompare={() => compare()} />

      {viewing && (
        <ChangeView
          change={viewing}
          layers={layers.find((f) => f.path === viewing.path)?.layers ?? []}
          onClose={() => setViewing(null)}
          onDiscard={() => (setViewing(null), setDiscarding(viewing))}
        />
      )}
      {resolving && merge && (
        <MergeView
          session={merge}
          onChange={setMerge}
          onClose={() => (setResolving(false), refresh())}
          onDone={(text) => {
            setResolving(false)
            onNotice(text)
            setNote({ text })
            refresh()
          }}
        />
      )}
      {comparing && <CompareView branches={comparing.branches} from={comparing.from} to={comparing.to} onClose={() => setComparing(null)} />}
      {opening && pull && (
        <PullRequestDialog
          branch={pull.branch}
          base={pull.defaultBranch}
          branches={opening}
          lastMessage={log[0]?.message.split('\n')[0]}
          unsaved={changes.length}
          previewUrl={preview && preview.branch === pull.branch ? preview.url : undefined}
          onClose={() => setOpening(null)}
          onCreated={(pr) => {
            setOpening(null)
            setPull({ ...pull, pr })
            setNote({ text: `Opened pull request #${pr.number}.` })
            refresh()
          }}
        />
      )}
      {discarding && (
        <ConfirmDialog
          title={`Discard changes to ${discarding.path.slice(discarding.path.lastIndexOf('/') + 1)}?`}
          message={discarding.kind === 'added' ? 'This new file will be deleted. It isn’t in any saved version, so this can’t be undone here.' : 'It goes back to how it was in the last saved version.'}
          confirmLabel="Discard"
          danger
          onConfirm={() => discard(discarding)}
          onCancel={() => setDiscarding(null)}
        />
      )}
    </div>
  )
}
