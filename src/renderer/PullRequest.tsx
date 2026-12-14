import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CompareResult, PullRequestInfo } from '../shared/types'
import { groupChanges, pullRequestBody } from '../shared/changes'
import { Icon } from './icons'
import { Select } from './Select'
import { Checkbox } from './controls'
import { timeAgo } from './Comments'

const REVIEW = { approved: 'approved', changes: 'asked for changes', commented: 'commented', pending: 'review requested' } as const

/** A branch's pull request in Source control: state, checks, reviews; or a way to open one. */
export function PullRequestCard({ pr, branch, base, onOpen, onCompare }: { pr: PullRequestInfo | null; branch: string; base: string; onOpen: () => void; onCompare: () => void }) {
  if (!pr || pr.state === 'closed' || pr.state === 'merged') {
    return (
      <div className="pr-card empty">
        {pr && (
          <a className="pr-past dim" href={pr.url} target="_blank" rel="noreferrer">
            #{pr.number} was {pr.state === 'merged' ? 'merged' : 'closed'} {timeAgo(pr.updatedAt)}
          </a>
        )}
        <p className="dim">
          Ask for a review of <b>{branch}</b>: a pull request into {base} lists the changed frames on GitHub.
        </p>
        <div className="pr-actions">
          <button className="btn primary" onClick={onOpen}>
            <Icon name="pullRequest" size={14} />
            Open pull request
          </button>
          <button className="btn" onClick={onCompare} title={`Compare ${branch} with ${base}`}>
            <Icon name="gitCompare" size={14} />
            Compare
          </button>
        </div>
      </div>
    )
  }
  const approved = pr.reviews.filter((r) => r.state === 'approved').length
  const changes = pr.reviews.filter((r) => r.state === 'changes').length
  return (
    <div className="pr-card">
      <a className="pr-title" href={pr.url} target="_blank" rel="noreferrer" title="Open on GitHub">
        <span className={`pr-icon ${pr.draft ? 'draft' : 'open'}`}>
          <Icon name={pr.draft ? 'pullRequestDraft' : 'pullRequest'} size={14} />
        </span>
        <span className="pr-name">{pr.title}</span>
        <span className="dim">#{pr.number}</span>
      </a>
      <div className="pr-meta">
        <span className={`pr-state ${pr.draft ? 'draft' : 'open'}`}>{pr.draft ? 'Draft' : 'Open'}</span>
        <span className="dim">into {pr.base}</span>
        {pr.checks && (
          <span className={`pr-checks ${pr.checks}`} title={pr.checks === 'success' ? 'All checks passed' : pr.checks === 'failure' ? 'Some checks failed' : 'Checks are running'}>
            {pr.checks === 'success' ? '✓ Checks' : pr.checks === 'failure' ? '✕ Checks' : '● Checks'}
          </span>
        )}
        {pr.comments > 0 && (
          <span className="dim" title={`${pr.comments} comment${pr.comments === 1 ? '' : 's'}`}>
            <Icon name="comment" size={11} /> {pr.comments}
          </span>
        )}
      </div>
      {pr.reviews.length > 0 ? (
        <div className="pr-reviews">
          {pr.reviews.map((r) => (
            <span key={r.login} className={`pr-reviewer ${r.state}`} title={`${r.login} ${REVIEW[r.state]}`}>
              <img src={r.avatarUrl} alt="" />
              <span className="pr-badge">{r.state === 'approved' ? '✓' : r.state === 'changes' ? '!' : r.state === 'pending' ? '·' : '…'}</span>
            </span>
          ))}
          <span className="dim pr-review-text">
            {approved ? `${approved} approved` : changes ? `${changes} asked for changes` : pr.reviews.some((r) => r.state === 'pending') ? 'Waiting for review' : 'Reviewed with comments'}
            {approved && changes ? `, ${changes} asked for changes` : ''}
          </span>
        </div>
      ) : (
        <p className="dim pr-noreview">No reviews yet.</p>
      )}
      <div className="pr-actions">
        <a className="btn" href={pr.url} target="_blank" rel="noreferrer">
          <Icon name="external" size={13} />
          Open on GitHub
        </a>
        <button className="btn" onClick={onCompare}>
          <Icon name="gitCompare" size={14} />
          Compare
        </button>
      </div>
    </div>
  )
}

/** "branch-name" → "Branch name" for a first title. */
const titleFromBranch = (b: string) => {
  const t = b.replace(/^[\w-]+\//, '').replace(/[-_]+/g, ' ').trim()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** Open a pull request: title, the branch it goes into, a description listing the changed frames. */
export function PullRequestDialog({ branch, base: base0, branches, lastMessage, unsaved, previewUrl, onClose, onCreated }: { branch: string; base: string; branches: string[]; lastMessage?: string; unsaved: number; previewUrl?: string; onClose: () => void; onCreated: (pr: PullRequestInfo) => void }) {
  const [title, setTitle] = useState(lastMessage && !/^Merge\b/.test(lastMessage) ? lastMessage : titleFromBranch(branch))
  const [base, setBase] = useState(base0)
  const [note, setNote] = useState('')
  const [body, setBody] = useState<string | null>(null)
  const [edited, setEdited] = useState(false)
  const [changes, setChanges] = useState<CompareResult | null>(null)
  const [draft, setDraft] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    setChanges(null)
    window.api.gitCompare(base, branch, true).then((r) => {
      if (!alive) return
      if (r.error) return setError(r.error)
      setChanges(r.ok!)
    })
    return () => {
      alive = false
    }
  }, [base, branch])
  // The description follows the changes until it's edited by hand.
  useEffect(() => {
    if (changes && !edited) setBody(pullRequestBody(note, changes.files, previewUrl))
  }, [changes, note, edited, previewUrl])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && (e.stopPropagation(), onClose())
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, busy])

  const frames = changes?.files.filter((f) => /\.html?$/i.test(f.path)) ?? []
  const create = async () => {
    setBusy(true)
    setError('')
    const r = await window.api.githubCreatePull({ title, body: body ?? '', base, draft })
    setBusy(false)
    if (r.error) return setError(r.error)
    onCreated(r.ok!)
  }

  return createPortal(
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog pr-dialog" role="dialog" aria-label="Open a pull request">
        <h3>Open a pull request</h3>
        <p className="dim pr-sub">
          Sends <b>{branch}</b> to GitHub and asks to merge it into the branch below. Reviewers see the changed frames and can comment there.
        </p>
        <label className="sc-label dim">Title</label>
        <input className="text-field" value={title} autoFocus onChange={(e) => setTitle(e.target.value)} />
        <label className="sc-label dim">Into</label>
        <Select value={base} options={branches.filter((b) => b !== branch).map((b) => ({ value: b, label: b }))} onChange={setBase} />
        {!edited && (
          <>
            <label className="sc-label dim">What’s it about? (optional)</label>
            <textarea className="text-field pr-note" rows={2} value={note} placeholder="A sentence for the reviewers" onChange={(e) => setNote(e.target.value)} />
          </>
        )}
        <div className="pr-frames">
          <span className="sc-label dim">{changes ? `${frames.length} changed frame${frames.length === 1 ? '' : 's'}${changes.files.length > frames.length ? `, ${changes.files.length - frames.length} other file${changes.files.length - frames.length === 1 ? '' : 's'}` : ''}` : 'Finding the changes…'}</span>
          {frames.slice(0, 8).map((f) => (
            <span key={f.path} className="pr-frame-chip" title={f.path}>
              <Icon name="frame" size={12} />
              {f.name ?? f.path.replace(/^.*\//, '')}
              {f.layers.length > 0 && <span className="dim">{groupChanges(f.layers).length}</span>}
            </span>
          ))}
        </div>
        <details className="pr-body">
          <summary className="dim">Description (edit to write your own)</summary>
          <textarea className="text-field" rows={10} value={body ?? ''} onChange={(e) => (setEdited(true), setBody(e.target.value))} spellCheck={false} />
        </details>
        <Checkbox checked={draft} label="Draft (not ready for review yet)" onChange={setDraft} />
        {changes && changes.files.length === 0 && <p className="sc-note dim">{branch} has no saved changes that {base} doesn’t have yet.</p>}
        {unsaved > 0 && (
          <p className="sc-note dim">
            {unsaved} unsaved change{unsaved === 1 ? '' : 's'} won’t be included. Save a version first to add {unsaved === 1 ? 'it' : 'them'}.
          </p>
        )}
        {error && <p className="sc-error">{error}</p>}
        <div className="dialog-actions">
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !title.trim() || !changes?.files.length || base === branch} onClick={create}>
            {busy ? 'Opening…' : 'Open pull request'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
