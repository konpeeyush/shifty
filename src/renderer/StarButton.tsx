import { useEffect, useState } from 'react'
import { Icon } from './icons'

const REPO = 'https://github.com/konpeeyush/shifty'
const SPONSORS = 'https://github.com/sponsors/konpeeyush'

const compact = (n: number) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`)

/** "Star on GitHub" link in the title bar, with the live star count once there is one. */
export function StarButton() {
  const [stars, setStars] = useState<number | null>(null)
  useEffect(() => {
    window.api.githubStars().then(setStars)
  }, [])

  return (
    // target=_blank goes through the window-open handler, which opens the system browser.
    <a className="star-btn" href={REPO} target="_blank" rel="noreferrer" title="Star Shifty on GitHub">
      <Icon name="github" size={14} />
      <span>Star on GitHub</span>
      {stars != null && stars > 0 && (
        <span className="star-count">
          <Icon name="star" size={11} />
          {compact(stars)}
        </span>
      )}
    </a>
  )
}

/** "Sponsor" link in the title bar. Shifty is free; this is for people who want to support it. */
export function SponsorButton() {
  return (
    <a className="star-btn sponsor-btn" href={SPONSORS} target="_blank" rel="noreferrer" title="Support Shifty on GitHub Sponsors">
      <Icon name="heart" size={14} />
      <span>Sponsor</span>
    </a>
  )
}
