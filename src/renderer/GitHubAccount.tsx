import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DeviceCode, GitHubUser } from '../shared/types'
import logo from './assets/logo.png'
import { Icon } from './icons'
import { ConfirmDialog } from './controls'

// ---------- the signed-in GitHub account, shared by every view ----------
let currentUser: GitHubUser | null | undefined
let loading: Promise<void> | null = null
const subscribers = new Set<(u: GitHubUser | null | undefined) => void>()
export const setGitHubUser = (u: GitHubUser | null) => {
  currentUser = u
  subscribers.forEach((f) => f(u))
}
/**
 * Asks main who is signed in. When GitHub can't be reached the answer isn't kept: views show
 * "signed out" for now, and the next view, window focus or reconnect asks again.
 */
const loadUser = () =>
  (loading ??= window.api.githubUser().then(setGitHubUser, () => {
    loading = null
    subscribers.forEach((f) => f(null))
  }))
const retryUser = () => {
  if (currentUser === undefined) loadUser()
}
window.addEventListener('focus', retryUser)
window.addEventListener('online', retryUser)
export function useGitHubUser() {
  const [user, setUser] = useState(currentUser)
  useEffect(() => {
    subscribers.add(setUser)
    if (currentUser === undefined) loadUser()
    return () => void subscribers.delete(setUser)
  }, [])
  return user
}

// ---------- which account dialog is open (one at a time, from anywhere) ----------
type AccountDialog = 'signin' | 'signout' | null
let dialog: AccountDialog = null
const dialogSubs = new Set<(d: AccountDialog) => void>()
const setDialog = (d: AccountDialog) => {
  dialog = d
  dialogSubs.forEach((f) => f(d))
}
/** Opens the GitHub sign-in modal. */
export const openGitHubSignIn = () => setDialog('signin')
/** Asks to sign out of GitHub. */
export const openGitHubSignOut = () => setDialog('signout')

/** Rendered once by the app: the sign-in modal and the sign-out confirmation. */
export function GitHubAccountDialogs() {
  const [d, setD] = useState(dialog)
  useEffect(() => {
    dialogSubs.add(setD)
    return () => void dialogSubs.delete(setD)
  }, [])
  if (d === 'signin') return <SignInDialog onClose={() => setDialog(null)} />
  if (d === 'signout') return <SignOutDialog onClose={() => setDialog(null)} />
  return null
}

function SignOutDialog({ onClose }: { onClose: () => void }) {
  const user = currentUser
  return (
    <ConfirmDialog
      title="Sign out of GitHub?"
      message={
        <>
          Shifty stops saving versions to GitHub, syncing and sharing comments as {user ? <b>{user.login}</b> : 'this account'}. Your projects and their versions stay on this
          computer, and you can sign in again any time.
          {user?.source === 'gh' && <> Your GitHub CLI login isn’t changed; Shifty just stops using it.</>}
        </>
      }
      confirmLabel="Sign out"
      danger
      onCancel={onClose}
      onConfirm={async () => {
        onClose()
        await window.api.githubSignOut()
        setGitHubUser(null)
      }}
    />
  )
}

// ---------- sign-in modal (GitHub's device flow) ----------

/** GitHub's logo (the Invertocat, from GitHub's Octicons, MIT), white on GitHub black. */
export function GitHubMark() {
  return (
    <span className="gh-mark" aria-label="GitHub">
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path
          fill="currentColor"
          d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"
        />
      </svg>
    </span>
  )
}

type Step = { s: 'starting' } | { s: 'code'; code: DeviceCode; expires: number } | { s: 'done'; user: GitHubUser } | { s: 'error'; message: string }

function SignInDialog({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<Step>({ s: 'starting' })
  const [copied, setCopied] = useState(false)
  const [opened, setOpened] = useState(false)
  const [now, setNow] = useState(Date.now())
  const run = useRef(0)

  const start = async () => {
    const id = ++run.current
    setStep({ s: 'starting' })
    setCopied(false)
    setOpened(false)
    const r = await window.api.githubStartSignIn()
    if (id !== run.current) return
    if (!r.code) return setStep({ s: 'error', message: r.error ?? 'Couldn’t reach GitHub. Check your connection and try again.' })
    setStep({ s: 'code', code: r.code, expires: Date.now() + r.code.expiresIn * 1000 })
    const done = await window.api.githubFinishSignIn(r.code)
    if (id !== run.current) return
    if (done.user) {
      setGitHubUser(done.user)
      setStep({ s: 'done', user: done.user })
    } else if (done.error !== 'Sign-in cancelled') {
      setStep({ s: 'error', message: /expire/i.test(done.error ?? '') ? 'The code expired before it was entered.' : (done.error ?? 'Sign-in didn’t finish.') })
    }
  }
  const close = () => {
    run.current++
    window.api.githubCancelSignIn()
    onClose()
  }

  useEffect(() => {
    start()
    return () => void window.api.githubCancelSignIn()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  // Countdown while the code is shown.
  useEffect(() => {
    if (step.s !== 'code') return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [step.s])
  // Signed in: close on its own after a moment.
  useEffect(() => {
    if (step.s !== 'done') return
    const t = window.setTimeout(onClose, 1800)
    return () => window.clearTimeout(t)
  }, [step.s, onClose])

  const copy = (code: string) => {
    navigator.clipboard.writeText(code).catch(() => undefined)
    setCopied(true)
  }
  const openGitHub = (code: DeviceCode) => {
    copy(code.userCode)
    setOpened(true)
    window.open(code.verificationUri, '_blank')
  }

  const left = step.s === 'code' ? Math.max(0, Math.round((step.expires - now) / 1000)) : 0

  return createPortal(
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && step.s !== 'code' && close()}>
      <div className="dialog support gh-signin" role="dialog" aria-labelledby="gh-signin-title">
        <div className="modal-hero sp-hero gh-signin-hero">
          <div className="gh-signin-pair">
            <div className="modal-hero-tile">
              <img src={logo} alt="Shifty" draggable={false} />
            </div>
            <span className={`gh-signin-link${step.s === 'done' ? ' ok' : ''}`}>
              {step.s === 'done' ? <Icon name="check" size={16} /> : <i />}
            </span>
            <div className="modal-hero-tile gh-signin-gh">
              {step.s === 'done' ? <img src={step.user.avatarUrl} alt="" draggable={false} /> : <GitHubMark />}
            </div>
          </div>
          <button className="icon-btn modal-hero-close" title="Close" onClick={close}>
            <Icon name="close" size={16} />
          </button>
        </div>

        <div className="sp-body gh-signin-body">
          {step.s === 'starting' && (
            <>
              <h3 id="gh-signin-title">Connecting to GitHub…</h3>
              <p>Getting a one-time sign-in code.</p>
              <div className="gh-signin-wait">
                <span className="spin">
                  <Icon name="refresh" size={14} />
                </span>
              </div>
            </>
          )}

          {step.s === 'code' && (
            <>
              <h3 id="gh-signin-title">Sign in with GitHub</h3>
              <p>Copy this one-time code, then paste it on GitHub to connect Shifty to your account.</p>
              <button className="gh-code" title="Copy code" onClick={() => copy(step.code.userCode)}>
                {step.code.userCode.split('').map((ch, i) =>
                  ch === '-' ? (
                    <span key={i} className="gh-code-dash" />
                  ) : (
                    <span key={i} className="gh-code-char">
                      {ch}
                    </span>
                  )
                )}
              </button>
              <div className={`gh-code-hint${copied ? ' ok' : ''}`}>
                <Icon name={copied ? 'check' : 'copy'} size={12} />
                {copied ? 'Copied' : 'Click the code to copy it'}
              </div>
              <button className="sp-btn gh-signin-primary" onClick={() => openGitHub(step.code)}>
                <Icon name="github" size={16} />
                {opened ? 'Open GitHub again' : 'Copy code and open GitHub'}
              </button>
              <div className="gh-signin-status">
                <span className="spin">
                  <Icon name="refresh" size={12} />
                </span>
                {opened ? 'Waiting for you to authorize Shifty on GitHub…' : 'Waiting for you to enter the code on GitHub…'}
                <span className="gh-signin-timer">
                  {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
                </span>
              </div>
            </>
          )}

          {step.s === 'done' && (
            <>
              <h3 id="gh-signin-title">You’re signed in</h3>
              <p>
                Connected as <b>{step.user.name || step.user.login}</b> ({step.user.login}). Save versions, sync and comments now go through your GitHub account.
              </p>
              <button className="sp-btn gh-signin-primary" onClick={onClose}>
                Done
              </button>
            </>
          )}

          {step.s === 'error' && (
            <>
              <h3 id="gh-signin-title">Sign-in didn’t finish</h3>
              <p>{step.message}</p>
              <button className="sp-btn gh-signin-primary" onClick={start}>
                Try again
              </button>
            </>
          )}

          {step.s !== 'done' && (
            <p className="gh-signin-fine">
              Shifty asks for access to your repositories (to save and sync designs, and post comments as issues) and your public profile. Your sign-in stays encrypted on this
              computer; nothing goes through a Shifty server.
            </p>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}

// ---------- entry points ----------

/** Bottom of the sidebar rail: the GitHub account, with sign-in and sign-out. */
export function AccountButton() {
  const user = useGitHubUser()
  const [menu, setMenu] = useState<{ left: number; bottom: number } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!menu) return
    const close = (e: PointerEvent) => !btn.current?.parentElement?.contains(e.target as Node) && setMenu(null)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null)
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', esc)
    }
  }, [menu])
  const open = () => {
    if (menu) return setMenu(null)
    const r = btn.current!.getBoundingClientRect()
    setMenu({ left: r.right + 6, bottom: window.innerHeight - r.bottom })
  }
  return (
    <div className="rail-account">
      <button ref={btn} className={`rail-btn${menu ? ' on' : ''}`} title={user ? `GitHub: ${user.login}` : 'Sign in with GitHub'} onClick={open}>
        {user ? <img src={user.avatarUrl} alt="" /> : <Icon name="user" size={18} />}
      </button>
      {menu && (
        <div className="context-menu account-menu" style={menu} role="menu">
          {user ? (
            <>
              <div className="account-head">
                <img src={user.avatarUrl} alt="" />
                <div>
                  <div className="account-name">{user.name || user.login}</div>
                  <div className="dim">{user.login} on GitHub</div>
                </div>
              </div>
              <div className="cm-sep" />
              <a className="cm-item" href={`https://github.com/${user.login}`} target="_blank" rel="noreferrer" onClick={() => setMenu(null)}>
                <Icon name="user" size={14} />
                <span className="cm-label">Open GitHub profile</span>
              </a>
              <button className="cm-item" onClick={() => (setMenu(null), openGitHubSignOut())}>
                <Icon name="logout" size={14} />
                <span className="cm-label">Sign out</span>
              </button>
            </>
          ) : (
            <>
              <div className="account-head signed-out">
                <span className="account-head-icon">
                  <Icon name="github" size={18} />
                </span>
                <div>
                  <div className="account-name">Not signed in</div>
                  <div className="dim">Sign in to collaborate on GitHub</div>
                </div>
              </div>
              <div className="cm-sep" />
              <button className="cm-item" onClick={() => (setMenu(null), openGitHubSignIn())}>
                <Icon name="github" size={14} />
                <span className="cm-label">Sign in with GitHub…</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** Sign-in button for dialog footers: opens the sign-in modal. */
export function InlineSignIn() {
  return (
    <span className="inline-signin">
      <button className="btn" onClick={() => openGitHubSignIn()}>
        <Icon name="github" size={13} />
        Sign in to GitHub
      </button>
    </span>
  )
}
