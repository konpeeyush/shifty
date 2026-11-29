import { useEffect, useState } from 'react'
import type { UpdateState } from '../shared/types'
import { Icon } from './icons'

/** Bottom-right card for app updates. Hidden while idle; short-lived states fade out by themselves. */
export function UpdateNotice() {
  const [state, setState] = useState<UpdateState>({ status: 'idle' })

  useEffect(() => {
    window.api.getUpdateState().then(setState)
    return window.api.onUpdateState(setState)
  }, [])

  // "Up to date" and errors only answer a manual check: clear them after a moment.
  useEffect(() => {
    if (state.status !== 'latest' && state.status !== 'error') return
    const t = window.setTimeout(() => setState({ status: 'idle' }), 4000)
    return () => window.clearTimeout(t)
  }, [state])

  if (state.status === 'idle') return null

  const dismiss = () => {
    setState({ status: 'idle' })
    window.api.dismissUpdate()
  }

  let text: React.ReactNode
  let action: { label: string; run: () => void } | null = null
  switch (state.status) {
    case 'checking':
      text = 'Checking for updates…'
      break
    case 'latest':
      text = 'Shifty is up to date.'
      break
    case 'error':
      text = state.message
      break
    case 'downloading':
      text = `Downloading Shifty ${state.version}${state.percent != null ? ` · ${state.percent}%` : '…'}`
      break
    case 'available':
      text = (
        <>
          <strong>Shifty {state.version}</strong> is available.
        </>
      )
      action = { label: 'Download', run: () => window.api.installUpdate() }
      break
    case 'ready':
      text = (
        <>
          <strong>Shifty {state.version}</strong> is ready. Restart to update.
        </>
      )
      action = { label: 'Restart', run: () => window.api.installUpdate() }
      break
  }

  return (
    <div className="update-notice" role="status">
      <span className="update-text">{text}</span>
      {action && (
        <button className="btn primary" onClick={action.run}>
          {action.label}
        </button>
      )}
      <button className="icon-btn" title="Dismiss" onClick={dismiss}>
        <Icon name="close" size={14} />
      </button>
    </div>
  )
}
