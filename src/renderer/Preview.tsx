import { useState } from 'react'
import type { PreviewInfo } from '../shared/types'
import { Icon } from './icons'
import { timeAgo } from './Comments'
import { ConfirmDialog } from './controls'

/**
 * Publish preview (Source control): the latest saved version as a view-only site on GitHub Pages,
 * for people without Shifty. Shows its link, when and from what it was published, and updates it.
 */
export function PreviewCard({ preview, branch, version, unsaved, onPublished, onError }: {
  preview: PreviewInfo | null
  branch?: string
  /** The latest saved version (short id), to tell whether the preview is behind */
  version?: string
  unsaved: number
  onPublished: (p: PreviewInfo) => void
  onError: (text: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [copied, setCopied] = useState(false)

  const publish = async () => {
    setConfirming(false)
    setBusy(true)
    const r = await window.api.previewPublish()
    setBusy(false)
    if (r.error) onError(r.error)
    else onPublished(r.ok!)
  }
  const copy = () => {
    if (!preview) return
    navigator.clipboard.writeText(preview.url)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  // A failed build can be tried again, also when there's nothing new to publish.
  const current = !!preview && preview.status !== 'errored' && preview.branch === branch && !!version && preview.commit === version
  return (
    <div className="pv-card">
      {preview ? (
        <>
          <a className="pv-url" href={preview.url} target="_blank" rel="noreferrer" title="Open the preview in your browser">
            <Icon name="globe" size={14} />
            <span>{preview.url.replace(/^https:\/\//, '').replace(/\/$/, '')}</span>
            <Icon name="external" size={12} />
          </a>
          <p className="dim">
            {preview.status === 'building'
              ? 'GitHub is building it. It’s ready in about a minute.'
              : preview.status === 'errored'
                ? 'GitHub couldn’t build the last update. Try Update preview again.'
                : preview.publishedAt
                  ? `Published ${timeAgo(preview.publishedAt)}${preview.branch ? ` from ${preview.branch}` : ''}${current ? ', the latest saved version.' : '.'}`
                  : 'View only: frames and prototype links.'}
          </p>
          <div className="pr-actions">
            <button className="btn" disabled={busy || current} onClick={publish} title={current ? 'The preview already shows the latest saved version' : `Publish the latest saved version of ${branch ?? 'this branch'}`}>
              <Icon name="refresh" size={13} />
              {busy ? 'Publishing…' : current ? 'Up to date' : 'Update preview'}
            </button>
            <button className="btn" onClick={copy}>
              <Icon name={copied ? 'check' : 'link'} size={13} />
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="dim">Share a view-only site of your frames and prototype, for people who don’t have Shifty. It’s published with GitHub Pages.</p>
          <div className="pr-actions">
            <button className="btn" disabled={busy} onClick={() => setConfirming(true)}>
              <Icon name="globe" size={13} />
              {busy ? 'Publishing…' : 'Publish preview'}
            </button>
          </div>
        </>
      )}
      {unsaved > 0 && <p className="dim pv-note">The preview shows saved versions only: {unsaved} unsaved change{unsaved === 1 ? ' isn’t' : 's aren’t'} in it.</p>}
      {confirming && (
        <ConfirmDialog
          title="Publish a preview?"
          message={`Shifty publishes the latest saved version of ${branch ?? 'this branch'} on GitHub Pages, at a public address. Anyone can open it, even when the repository is private. It contains everything in the design, components and assets folders, tokens.css, and any other file your frames load. Nothing else from the repository is published. You can update it any time.`}
          confirmLabel="Publish"
          onConfirm={publish}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  )
}
