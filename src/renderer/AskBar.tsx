import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from './icons'
import { AgentIcon, agentInfo, useAgentTarget } from './agents'

export interface AskPreview {
  /** The frame's canvas:// URL */
  src: string
  frameWidth: number
  frameHeight: number
  /** The selection inside the frame */
  rect: { x: number; y: number; width: number; height: number }
}

/** The frame, scaled and cropped to the selection (sharp at any canvas zoom). */
function FramePreview({ p, maxW, maxH }: { p: AskPreview; maxW: number; maxH: number }) {
  // 20 screen px of the frame around the selection, so its outline never touches the edge.
  const room = 20
  const s = Math.max(0.05, Math.min((maxW - room * 2) / p.rect.width, (maxH - room * 2) / p.rect.height, 2))
  const pad = room / s
  const r = { x: p.rect.x - pad, y: p.rect.y - pad, width: p.rect.width + pad * 2, height: p.rect.height + pad * 2 }
  return (
    <div className="ask-frame" style={{ width: r.width * s, height: r.height * s }}>
      <iframe
        src={p.src}
        title=""
        tabIndex={-1}
        width={p.frameWidth}
        height={p.frameHeight}
        style={{ transform: `scale(${s}) translate(${-r.x}px, ${-r.y}px)` }}
      />
      <span className="ask-frame-ring" style={{ left: pad * s, top: pad * s, width: p.rect.width * s, height: p.rect.height * s }} />
    </div>
  )
}

interface Props {
  /** Canvas-relative position of the pill's top-left corner (already kept inside the canvas) */
  x: number
  y: number
  /** The selection on screen (window px), pictured in the modal */
  area: { x: number; y: number; width: number; height: number }
  /** What is selected, e.g. "Header · Landing — Desktop" */
  label: string
  /** The selection drawn from its frame at full resolution (null: use a picture of the screen) */
  preview: AskPreview | null
  agentName: string
  onAsk: (text: string) => void
}

/**
 * "Ask" on the selection: a small pill next to it opens a Command-K style modal in the middle of
 * the window. Everything else is blurred; the modal shows a picture of the selection and a large
 * prompt that goes to the agent with a reference to it. "/" opens it from the keyboard.
 */
export function AskBar({ x, y, area, label, preview, agentName, onAsk }: Props) {
  const [open, setOpen] = useState(false)
  const [shot, setShot] = useState<string | null>(null)
  // The pill names the agent that will get the message (the open agent tab, else the default).
  const target = useAgentTarget()
  const who = target ? agentInfo(target).short : agentName
  const mark = (size: number) =>
    target ? (
      <span className="ask-mark" style={{ color: agentInfo(target).color ?? 'var(--text)' }}>
        <AgentIcon id={target} size={size} />
      </span>
    ) : (
      <Icon name="sparkles" size={size} className="ask-mark" />
    )

  const latest = useRef({ area, preview })
  latest.current = { area, preview }
  const [shown, setShown] = useState<AskPreview | null>(null)
  const show = async () => {
    const { area: a, preview: p } = latest.current
    setShown(p)
    // Layers across frames: a picture of the screen, taken before the modal blurs it.
    setShot(p ? null : await window.api.captureArea(a).catch(() => null))
    setOpen(true)
  }
  useEffect(() => {
    window.addEventListener('shifty:open-ask', show)
    return () => window.removeEventListener('shifty:open-ask', show)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <>
      <div className="ask-bar" style={{ left: x, top: y }} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
        <button className="ask-pill" title={`Ask ${who} about this selection`} onClick={show}>
          {mark(14)}
          <span className="ask-label">Ask {who}</span>
          <kbd className="ask-key">/</kbd>
        </button>
      </div>
      {open && (
        <AskModal
          shot={shot}
          preview={shown}
          label={label}
          who={who}
          mark={mark(22)}
          onClose={() => setOpen(false)}
          onSend={(t) => {
            onAsk(t)
            setOpen(false)
          }}
        />
      )}
    </>
  )
}

function AskModal({ shot, preview, label, who, mark, onClose, onSend }: { shot: string | null; preview: AskPreview | null; label: string; who: string; mark: React.ReactNode; onClose: () => void; onSend: (text: string) => void }) {
  const [text, setText] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const back = useRef<HTMLDivElement>(null)
  // The modal lives over the canvas only; the preview fits the canvas's size.
  const [host, setHost] = useState<{ w: number; h: number } | null>(null)
  useLayoutEffect(() => {
    const el = back.current
    if (el) setHost({ w: el.clientWidth, h: el.clientHeight })
  }, [])
  useEffect(() => input.current?.focus(), [host])
  // The canvas listens to the wheel natively (pan / zoom): stop it here so it stays put.
  useEffect(() => {
    const el = back.current
    if (!el) return
    const stop = (e: WheelEvent) => {
      e.stopPropagation()
      if (!(e.target as HTMLElement).closest('textarea')) e.preventDefault()
    }
    el.addEventListener('wheel', stop, { passive: false })
    return () => el.removeEventListener('wheel', stop)
  }, [host])
  // Grows with the text, up to a limit (and again once the layout is known).
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }, [text, host])
  const send = () => text.trim() && onSend(text.trim())

  // Tall selections (a column, a phone screen) sit beside the prompt; wide ones above it.
  // Measured before the first paint: until then only the (invisible) backdrop renders.
  if (!host)
    return <div ref={back} className="ask-backdrop measuring" />
  const side = !!preview && preview.rect.height > preview.rect.width * 1.15 && host.w >= 560
  const CHAT_W = host.w < 760 ? 280 : 340
  const modalW = side ? Math.min(900, host.w - 48) : Math.min(620, host.w - 48)
  const pane = side ? { w: modalW - CHAT_W, h: Math.min(560, host.h - 64) } : { w: modalW, h: Math.round(Math.min(340, host.h * 0.4)) }
  return (
    <div
      ref={back}
      className="ask-backdrop"
      onPointerDown={(e) => {
        e.stopPropagation()
        if (e.target === e.currentTarget) onClose()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') onClose()
      }}
      onWheel={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div className={`ask-modal${side ? ' side' : ''}`} role="dialog" aria-label={`Ask ${who}`} style={{ width: modalW }}>
        {(preview || shot) && (
          <div className="ask-preview" style={{ width: pane.w, height: pane.h }}>
            {preview ? <FramePreview p={preview} maxW={pane.w - 32} maxH={pane.h - 24} /> : <img src={shot!} alt="" draggable={false} />}
          </div>
        )}
        <div className="ask-chat">
        <div className="ask-target">
          <Icon name="layers" size={12} />
          <span>{label}</span>
        </div>
        <div className="ask-input">
          {mark}
          <textarea
            ref={input}
            rows={1}
            value={text}
            placeholder={`Ask ${who} to change this…`}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                send()
              }
            }}
          />
        </div>
        <div className="ask-foot">
          <span className="ask-hints">
            <kbd>↵</kbd> send <kbd>⇧↵</kbd> new line <kbd>esc</kbd> close
          </span>
          <button className="ask-send" title="Send (Enter)" disabled={!text.trim()} onClick={send}>
            Send to {who}
            <Icon name="arrowUp" size={13} strokeWidth={2} />
          </button>
        </div>
        </div>
      </div>
    </div>
  )
}
