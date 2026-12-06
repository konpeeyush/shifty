import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { RepoInfo } from '../shared/types'
import { Icon } from './icons'
import { timeAgo } from './Comments'
import { GitHubMark, openGitHubSignIn, useGitHubUser } from './GitHubAccount'

/** Open from GitHub: pick one of your repositories; it's downloaded into a folder you choose and opened. */
export function GitHubOpenDialog({ onClose, onError }: { onClose: () => void; onError: (msg: string) => void }) {
  const user = useGitHubUser()
  const [repos, setRepos] = useState<RepoInfo[] | null>(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const search = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!user) return
    window.api.githubRepos().then((r) => {
      if (r.error) setError(r.error)
      setRepos(r.repos ?? [])
    })
  }, [user])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])
  useEffect(() => {
    if (repos) search.current?.focus()
  }, [repos])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (repos ?? []).filter((r) => !q || r.fullName.toLowerCase().includes(q) || r.description?.toLowerCase().includes(q))
  }, [repos, query])

  const open = async (r: RepoInfo) => {
    setBusy(r.fullName)
    const res = await window.api.cloneProject(r.fullName, r.cloneUrl, r.defaultBranch)
    setBusy(null)
    if (res.error) onError(res.error)
    else if (res.project) onClose()
  }

  return createPortal(
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog gh-open" role="dialog" aria-labelledby="gh-open-title">
        <div className="gh-open-head">
          <GitHubMark />
          <div className="gh-open-titles">
            <h3 id="gh-open-title">Open from GitHub</h3>
            <p className="dim">
              {user ? (
                <>
                  <img className="gh-open-avatar" src={user.avatarUrl} alt="" />
                  {user.login}’s repositories
                </>
              ) : (
                'Open a design that lives in a GitHub repository'
              )}
            </p>
          </div>
          <button className="icon-btn gh-open-close" title="Close (Esc)" disabled={!!busy} onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>

        {user === undefined ? null : !user ? (
          <div className="gh-open-signedout">
            <ol className="gh-open-steps">
              <li>
                <span>1</span>Sign in with your GitHub account
              </li>
              <li>
                <span>2</span>Pick one of your repositories
              </li>
              <li>
                <span>3</span>Shifty downloads it into a folder you choose; Source control keeps it in sync
              </li>
            </ol>
            <button className="sp-btn gh-signin-primary" onClick={() => openGitHubSignIn()}>
              <Icon name="github" size={16} />
              Sign in with GitHub
            </button>
            <p className="dim gh-open-fine">Nothing goes through a Shifty server: Shifty talks to GitHub directly.</p>
          </div>
        ) : (
          <>
            <label className="gh-search">
              <Icon name="search" size={14} />
              <input ref={search} placeholder="Search your repositories" value={query} spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
              {repos && <span className="gh-search-count">{shown.length}</span>}
            </label>
            <div className="gh-repos">
              {!repos &&
                [0, 1, 2, 3].map((i) => (
                  <div key={i} className="gh-repo skeleton">
                    <span className="sk sk-icon" />
                    <span className="gh-repo-main">
                      <span className="sk sk-line" style={{ width: `${50 - i * 6}%` }} />
                      <span className="sk sk-line short" />
                    </span>
                  </div>
                ))}
              {error && <p className="sc-error gh-empty">{error}</p>}
              {repos && !error && !shown.length && <p className="dim gh-empty">{query ? `No repositories match “${query}”.` : 'No repositories yet.'}</p>}
              {shown.map((r) => (
                <button key={r.fullName} className={`gh-repo${busy === r.fullName ? ' busy' : ''}`} disabled={!!busy} onClick={() => open(r)}>
                  <span className="gh-repo-icon">
                    <Icon name="github" size={15} />
                  </span>
                  <span className="gh-repo-main">
                    <span className="gh-repo-name">
                      <span className="gh-repo-owner">{r.fullName.split('/')[0]}/</span>
                      {r.fullName.split('/')[1]}
                      {r.private && <span className="gh-private">Private</span>}
                    </span>
                    {r.description && <span className="dim gh-repo-desc">{r.description}</span>}
                  </span>
                  <span className="dim gh-repo-time">
                    {busy === r.fullName ? (
                      <>
                        <span className="spin">
                          <Icon name="refresh" size={12} />
                        </span>
                        Downloading…
                      </>
                    ) : r.updatedAt ? (
                      timeAgo(r.updatedAt)
                    ) : (
                      ''
                    )}
                  </span>
                  {busy !== r.fullName && <span className="gh-repo-open">Open</span>}
                </button>
              ))}
            </div>
            <div className="gh-open-foot dim">Shifty asks where to put the folder, then opens it.</div>
          </>
        )}
      </div>
    </div>,
    document.body
  )
}
