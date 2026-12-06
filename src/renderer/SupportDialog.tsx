import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import cup from './assets/bmc-cup.svg?raw'
import { COFFEE_URL as COFFEE, REPO_URL as REPO } from '../shared/links'
import { Icon } from './icons'
import { ModalHero } from './ModalHero'

/** The yellow Buy Me a Coffee button (their brand colour, cup and Cookie lettering). */
export function CoffeeButton({ small }: { small?: boolean }) {
  return (
    <a className={`sp-btn sp-coffee${small ? ' small' : ''}`} href={COFFEE} target="_blank" rel="noreferrer">
      <span className="sp-cup" aria-hidden dangerouslySetInnerHTML={{ __html: cup }} />
      <span className="sp-coffee-label">Buy me a coffee</span>
    </a>
  )
}

const compact = (n: number) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`)

/** Shown each time the app opens: star the repo, or buy a coffee. */
export function SupportDialog({ onClose }: { onClose: () => void }) {
  const [stars, setStars] = useState<number | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    window.api.githubStars().then(setStars)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return createPortal(
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog support" role="dialog" aria-labelledby="sp-title">
        <ModalHero onClose={onClose} className="sp-hero" />
        <div className="sp-body">
          <h3 id="sp-title">Enjoying Shifty?</h3>
          <p>Shifty is free and open source. A star helps other designers find it, and a coffee keeps the updates coming.</p>
          <div className="sp-actions">
            <a className="sp-btn sp-star" href={REPO} target="_blank" rel="noreferrer">
              <Icon name="github" size={18} />
              <span>Star on GitHub</span>
              {stars != null && stars > 0 && (
                <span className="sp-count">
                  <Icon name="star" size={12} />
                  {compact(stars)}
                </span>
              )}
            </a>
            <CoffeeButton />
          </div>
          <button className="sp-later" onClick={onClose}>
            Maybe later
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
