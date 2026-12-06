import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Artboard, Comment, CommentsSyncState } from '../shared/types'
import { Icon } from './icons'

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
export function timeAgo(ms: number) {
  const s = (ms - Date.now()) / 1000
  const units: [Intl.RelativeTimeFormatUnit, number][] = [['day', 86400], ['hour', 3600], ['minute', 60]]
  for (const [u, secs] of units) if (Math.abs(s) >= secs) return rtf.format(Math.round(s / secs), u)
  return 'just now'
}

/** Author avatar: the GitHub picture, or an initial. */
function Avatar({ login, url, size = 18 }: { login?: string; url?: string; size?: number }) {
  return url ? (
    <img className="comment-avatar" src={url} alt="" width={size} height={size} title={login} />
  ) : (
    <span className="comment-avatar initial" style={{ width: size, height: size }} title={login}>
      {(login ?? '?').charAt(0).toUpperCase()}
    </span>
  )
}

/** Short layer label for a comment: the last two steps of its layer path, or the frame. */
export const layerLabel = (c: Comment) => (c.path ? c.path.split(' / ').slice(-2).join(' / ') : 'Whole frame')

/**
 * Keeps a popover anchored at (x, y) inside its canvas: it flips to the left of the pin when
 * there's no room on the right, and moves up when it would run off the bottom.
 */
function usePlacement(x: number, y: number) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  useLayoutEffect(() => {
    const el = ref.current
    const box = el?.offsetParent as HTMLElement | null
    if (!el || !box) return setPos({ left: x, top: y })
    const M = 8
    const w = el.offsetWidth
    const h = el.offsetHeight
    let left = x
    if (left + w > box.clientWidth - M) left = x - w - 36
    left = Math.max(M, Math.min(left, box.clientWidth - w - M))
    const top = Math.max(M, Math.min(y, box.clientHeight - h - M))
    setPos((p) => (p.left === left && p.top === top ? p : { left, top }))
  })
  return { ref, style: pos }
}

/** Numbered pin on the canvas (rendered inside the zoomed world at constant screen size). */
export function CommentPin({ n, x, y, zoom, active, resolved, lost, onOpen }: { n: number; x: number; y: number; zoom: number; active: boolean; resolved: boolean; lost: boolean; onOpen: () => void }) {
  return (
    <button
      className={`comment-pin${active ? ' active' : ''}${resolved ? ' resolved' : ''}${lost ? ' lost' : ''}`}
      style={{ left: x, top: y, transform: `translate(0, -100%) scale(${1 / zoom})` }}
      title={lost ? 'Its layer was removed; pinned to the frame' : undefined}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        onOpen()
      }}
    >
      {resolved ? <Icon name="check" size={11} strokeWidth={2.5} /> : n}
    </button>
  )
}

/** Popover to write a new comment (screen coordinates inside the canvas). */
export function CommentComposer({ x, y, label, onSave, onCancel }: { x: number; y: number; label: string; onSave: (body: string) => void; onCancel: () => void }) {
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => ref.current?.focus(), [])
  const save = () => (text.trim() ? onSave(text.trim()) : onCancel())
  const place = usePlacement(x, y)
  return (
    <div className="comment-pop" ref={place.ref} style={place.style} onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
      <div className="comment-pop-head dim">{label}</div>
      <textarea
        ref={ref}
        rows={3}
        placeholder="Add a comment… (Enter to post)"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            save()
          }
          if (e.key === 'Escape') onCancel()
          e.stopPropagation()
        }}
      />
      <div className="comment-pop-actions">
        <button className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn primary" disabled={!text.trim()} onClick={save}>
          Comment
        </button>
      </div>
    </div>
  )
}

/** Popover for an existing comment. */
export function CommentThread({
  c,
  n,
  x,
  y,
  frameName,
  agentName,
  onResolve,
  onDelete,
  onSend,
  onEdit,
  onReply,
  onClose
}: {
  c: Comment
  n: number
  x: number
  y: number
  frameName: string
  agentName: string
  onResolve: (v: boolean) => void
  onDelete: () => void
  onSend: () => void
  onEdit: (body: string) => void
  /** Reply as an issue comment (GitHub-linked comments); resolves true when sent */
  onReply: (body: string) => Promise<boolean>
  onClose: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [reply, setReply] = useState('')
  const [sending, setSending] = useState(false)
  const sendReply = async () => {
    if (!reply.trim() || sending) return
    setSending(true)
    if (await onReply(reply.trim())) setReply('')
    setSending(false)
  }
  const [text, setText] = useState(c.body)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editing) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editing, onClose])
  const place = usePlacement(x, y)
  return (
    <div className="comment-pop" ref={place.ref} style={place.style} onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
      <div className="comment-pop-head">
        <span className="comment-num">{n}</span>
        <span className="dim comment-where" title={c.path ?? frameName}>
          {frameName} · {layerLabel(c)}
        </span>
        {c.issue && (
          <a className="icon-btn tiny" href={c.issue.url} target="_blank" rel="noreferrer" title={`Issue #${c.issue.number} on GitHub`}>
            <Icon name="github" size={12} />
          </a>
        )}
        <button className="icon-btn tiny" title="Close (Esc)" onClick={onClose}>
          <Icon name="close" size={12} />
        </button>
      </div>
      {editing ? (
        <textarea
          autoFocus
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              if (text.trim()) onEdit(text.trim())
              setEditing(false)
            }
            if (e.key === 'Escape') {
              setText(c.body)
              setEditing(false)
            }
            e.stopPropagation()
          }}
        />
      ) : (
        <p className="comment-body" onDoubleClick={() => setEditing(true)} title="Double-click to edit">
          {c.body}
        </p>
      )}
      <div className="comment-meta dim">
        {c.author && (
          <>
            <Avatar login={c.author.login} url={c.author.avatarUrl} size={20} />
            <span className="comment-author">{c.author.login}</span>·{' '}
          </>
        )}
        {timeAgo(c.createdAt)}
        {c.sentAt ? ` · sent to agent ${timeAgo(c.sentAt)}` : ''}
        {c.pending && <span className="comment-pending"> · not on GitHub yet</span>}
      </div>
      {(c.replies?.length ?? 0) > 0 && (
        <div className="comment-replies">
          {c.replies!.map((r) => (
            <div key={r.id} className="comment-reply">
              <Avatar login={r.author} url={r.avatarUrl} size={22} />
              <div className="comment-reply-main">
                <div className="comment-reply-head">
                  <span className="comment-author">{r.author}</span>
                  <span className="dim">{timeAgo(r.createdAt)}</span>
                </div>
                <p className="comment-body">{r.body}</p>
              </div>
            </div>
          ))}
        </div>
      )}
      {c.issue && (
        <div className="comment-reply-box">
          <input
            placeholder="Reply…"
            value={reply}
            disabled={sending}
            onChange={(e) => setReply(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), sendReply())
              e.stopPropagation()
            }}
          />
          <button className="icon-btn tiny" title="Send reply" disabled={!reply.trim() || sending} onClick={sendReply}>
            <Icon name="send" size={12} />
          </button>
        </div>
      )}
      <div className="comment-pop-actions">
        <button className="icon-btn" title="Delete comment" onClick={onDelete}>
          <Icon name="trash" size={14} />
        </button>
        <span className="spacer" />
        <button className="btn" onClick={() => onResolve(!c.resolved)}>
          {c.resolved ? 'Reopen' : 'Resolve'}
        </button>
        {!c.resolved && (
          <button className="btn primary" onClick={onSend} title={`Type this comment into ${agentName}’s terminal as a task`}>
            <Icon name="send" size={12} />
            Send to {agentName}
          </button>
        )}
      </div>
    </div>
  )
}

/** Right panel in comment mode: every comment, grouped by frame, with "Send to agent". */
export function CommentsPanel({
  comments,
  numbers,
  frames,
  active,
  showResolved,
  agentName,
  onShowResolved,
  onOpen,
  onResolve,
  onSendAll,
  onClose,
  sync,
  onRefresh,
  onShare
}: {
  /** GitHub Issues sync (null / no repo = comments stay on this computer) */
  sync: CommentsSyncState | null
  onRefresh: () => void
  /** keep = false: share local comments as issues; true: keep them here */
  onShare: (keep: boolean) => void
  comments: Comment[]
  numbers: Map<string, number>
  frames: Artboard[]
  active: string | null
  showResolved: boolean
  agentName: string
  onShowResolved: (v: boolean) => void
  onOpen: (c: Comment) => void
  onResolve: (c: Comment, v: boolean) => void
  onSendAll: () => void
  onClose: () => void
}) {
  const open = comments.filter((c) => !c.resolved)
  const resolvedCount = comments.length - open.length
  // Tabs: Open, or Resolved (which also shows resolved pins on the canvas).
  const shown = comments.filter((c) => (showResolved ? c.resolved : !c.resolved))
  const onPage = new Set(frames.map((f) => f.file))
  const groups = new Map<string, Comment[]>()
  for (const c of shown) groups.set(c.file, [...(groups.get(c.file) ?? []), c])
  const order = [...groups.keys()].sort((a, b) => Number(onPage.has(b)) - Number(onPage.has(a)) || a.localeCompare(b, undefined, { numeric: true }))
  const frameName = (file: string) => frames.find((f) => f.file === file)?.name ?? file.split('/').pop()!.replace(/\.html?$/i, '')
  return (
    <aside className="inspector side-panel">
      <div className="insp-title">
        <Icon name="comment" size={14} />
        <span className="side-title">Comments</span>
        <span className="dim">{open.length} open</span>
        <span className="spacer" />
        <button className="icon-btn" title="Leave comment mode (Esc)" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="side-actions">
        <button className="btn primary full" disabled={!open.length} onClick={onSendAll} title={`Types every open comment into ${agentName}’s terminal as one task`}>
          <Icon name="send" size={12} />
          {open.length ? `Send ${open.length} open to ${agentName}` : 'No open comments'}
        </button>
        <div className="seg comment-tabs" role="tablist">
          <button role="tab" aria-selected={!showResolved} className={!showResolved ? 'on' : ''} onClick={() => onShowResolved(false)}>
            Open
            <span className="comment-tab-count">{open.length}</span>
          </button>
          <button role="tab" aria-selected={showResolved} className={showResolved ? 'on' : ''} onClick={() => onShowResolved(true)}>
            Resolved
            <span className="comment-tab-count">{resolvedCount}</span>
          </button>
        </div>
      </div>
      {sync?.repo && sync.unshared > 0 && (
        <div className="comment-share">
          <p>
            {sync.unshared === 1 ? '1 comment is' : `${sync.unshared} comments are`} only on this computer. Share {sync.unshared === 1 ? 'it' : 'them'} as GitHub issues so collaborators see {sync.unshared === 1 ? 'it' : 'them'}?
          </p>
          <div className="comment-share-actions">
            <button className="btn" onClick={() => onShare(true)}>
              Keep local
            </button>
            <button className="btn primary" onClick={() => onShare(false)}>
              Share
            </button>
          </div>
        </div>
      )}
      {!shown.length && (
        <div className="side-empty dim">
          {showResolved
            ? 'No resolved comments yet.'
            : `Click anything on the canvas to leave a comment. Write all your feedback, then send it to ${agentName} in one go.`}
        </div>
      )}
      <div className="side-list">
        {order.map((file) => (
          <div key={file} className="comment-group">
            <div className="comment-group-head dim">
              <Icon name="frame" size={12} />
              {frameName(file)}
              {!onPage.has(file) && <span className="comment-elsewhere">other page</span>}
            </div>
            {groups.get(file)!.map((c) => (
              <div
                key={c.id}
                className={`comment-row${c.id === active ? ' active' : ''}${c.resolved ? ' resolved' : ''}`}
                onClick={() => onOpen(c)}
              >
                <span className="comment-num">{numbers.get(c.id)}</span>
                <div className="comment-row-main">
                  <div className="comment-row-body">{c.body}</div>
                  <div className="dim comment-row-meta">
                    {c.author && <Avatar login={c.author.login} url={c.author.avatarUrl} size={16} />}
                    {c.author ? `${c.author.login} · ` : ''}
                    {layerLabel(c)} · {timeAgo(c.createdAt)}
                    {(c.replies?.length ?? 0) > 0 ? ` · ${c.replies!.length} repl${c.replies!.length > 1 ? 'ies' : 'y'}` : ''}
                    {c.sentAt && !c.resolved ? ' · sent' : ''}
                  </div>
                </div>
                <button
                  className={`icon-btn tiny comment-resolve${c.resolved ? ' on' : ''}`}
                  title={c.resolved ? 'Reopen' : 'Resolve'}
                  onClick={(e) => {
                    e.stopPropagation()
                    onResolve(c, !c.resolved)
                  }}
                >
                  <Icon name="resolved" size={14} />
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>
      {sync?.repo && (
        <div className="comment-sync dim">
          <Icon name="github" size={12} />
          <span className="comment-sync-text" title={sync.error ?? `Comments are issues in ${sync.repo}`}>
            {sync.syncing ? 'Syncing with GitHub issues…' : sync.error ? 'Couldn’t reach GitHub' : `Shared as issues in ${sync.repo}`}
          </span>
          <button className="icon-btn tiny" title="Get the latest comments" disabled={sync.syncing} onClick={onRefresh}>
            <span className={sync.syncing ? 'spin' : ''}>
              <Icon name="refresh" size={12} />
            </span>
          </button>
        </div>
      )}
    </aside>
  )
}
