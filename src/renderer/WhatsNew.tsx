import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import changelog from '../../CHANGELOG.md?raw'
import { RELEASES_URL as RELEASES } from '../shared/links'
import { Icon } from './icons'
import { ModalHero } from './ModalHero'
import { Markdown } from './Markdown'
import { CoffeeButton } from './SupportDialog'

const SEEN_KEY = 'shifty.whatsNewSeen'

type Release = { version: string; date: string; body: string }

/**
 * CHANGELOG.md split into releases, newest first ("## 1.2.0 (2026-12-05)" headings). An
 * "## Unreleased" section collects changes for the next version and isn't shown as a release.
 */
const releases: Release[] = changelog
  .split(/^## /m)
  .slice(1)
  .filter((chunk) => !/^unreleased\b/i.test(chunk.trim()))
  .map((chunk) => {
    const nl = chunk.indexOf('\n')
    const head = chunk.slice(0, nl < 0 ? undefined : nl).trim()
    const m = /^(\S+)\s*(?:\(([^)]+)\))?/.exec(head)
    return {
      version: m?.[1] ?? head,
      date: m?.[2] ?? '',
      body: nl < 0 ? '' : chunk.slice(nl + 1).trim()
    }
  })

const latest = releases[0]

const formatDate = (iso: string) => {
  const d = new Date(`${iso}T00:00:00`)
  return isNaN(+d)
    ? iso
    : d.toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      })
}

/** True once per release: the newest changelog entry hasn't been shown yet. */
export function whatsNewUnseen() {
  return !!latest && localStorage.getItem(SEEN_KEY) !== latest.version
}

/** Title-bar button that opens What's new. */
export function WhatsNewButton({ onClick }: { onClick: () => void }) {
  return (
    <button className="star-btn whats-new-btn" onClick={onClick} title="What's new in Shifty">
      <Icon name="sparkles" size={14} />
      <span>What's new</span>
    </button>
  )
}

/** What's new + changelog: the latest release up top, older ones folded below, and a Buy Me a Coffee button. */
export function WhatsNewDialog({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    if (latest) localStorage.setItem(SEEN_KEY, latest.version)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  if (!latest) return null
  return createPortal(
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog whats-new" role="dialog" aria-labelledby="wn-title">
        <ModalHero onClose={onClose} />
        <div className="wn-head">
          <h3 id="wn-title">What's new in {latest.version}</h3>
          {latest.date && <span className="wn-date">{formatDate(latest.date)}</span>}
        </div>
        <div className="wn-body">
          <div className="wn-content">
            <Markdown text={latest.body} />
            {releases.length > 1 && (
              <div className="wn-older">
                <h4>Earlier versions</h4>
                {releases.slice(1).map((r) => (
                  <details key={r.version}>
                    <summary>
                      <span>{r.version}</span>
                      {r.date && <span className="dim">{formatDate(r.date)}</span>}
                    </summary>
                    <Markdown text={r.body} />
                  </details>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="wn-footer">
          <CoffeeButton small />
          <span className="spacer" />
          <a className="btn" href={RELEASES} target="_blank" rel="noreferrer">
            All releases
          </a>
          <button className="btn primary" onClick={onClose}>
            Got it
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
