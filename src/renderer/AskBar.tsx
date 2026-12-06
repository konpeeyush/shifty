import { useEffect, useRef, useState } from 'react'
import { Icon } from './icons'
import { AgentIcon, agentInfo, useAgentTarget } from './agents'

interface Props {
  /** Canvas-relative position of the pill's top-RIGHT corner */
  x: number
  y: number
  agentName: string
  onAsk: (text: string) => void
}

/**
 * Floating "Ask" pill on the selection. Opens into a one-line prompt that goes to the agent
 * together with a reference to the selection. "/" opens it from the keyboard.
 */
export function AskBar({ x, y, agentName, onAsk }: Props) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const input = useRef<HTMLInputElement>(null)
  // The pill names the agent that will get the message (the open agent tab, else the default).
  const target = useAgentTarget()
  const who = target ? agentInfo(target).short : agentName
  const mark = target ? (
    <span className="ask-mark" style={{ color: agentInfo(target).color ?? 'var(--text)' }}>
      <AgentIcon id={target} size={14} />
    </span>
  ) : (
    <Icon name="sparkles" size={14} className="ask-mark" />
  )

  useEffect(() => {
    const focus = () => setOpen(true)
    window.addEventListener('shifty:open-ask', focus)
    return () => window.removeEventListener('shifty:open-ask', focus)
  }, [])
  useEffect(() => {
    if (open) input.current?.focus()
  }, [open])

  const submit = () => {
    const t = text.trim()
    if (!t) return
    onAsk(t)
    setText('')
    setOpen(false)
  }

  return (
    <div
      className={`ask-bar${open ? ' open' : ''}`}
      style={{ left: x, top: y, translate: '-100% 0' }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      {open ? (
        <>
          {mark}
          <input
            ref={input}
            value={text}
            placeholder={`Ask ${who} to change this…`}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit()
              if (e.key === 'Escape') {
                e.stopPropagation()
                setOpen(false)
              }
            }}
            onBlur={() => !text.trim() && setOpen(false)}
          />
          <button className="ask-send" title="Send (Enter)" disabled={!text.trim()} onClick={submit}>
            <Icon name="arrowUp" size={14} strokeWidth={2} />
          </button>
        </>
      ) : (
        <button className="ask-pill" title={`Ask ${who} about this selection`} onClick={() => setOpen(true)}>
          {mark}
          <span className="ask-label">Ask {who}</span>
          <kbd className="ask-key">/</kbd>
        </button>
      )}
    </div>
  )
}
