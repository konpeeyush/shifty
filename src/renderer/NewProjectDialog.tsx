import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { TemplateInfo } from '../shared/types'
import { Icon } from './icons'

/** Live preview of a template's frames, side by side (served as canvas://template-<id>/…). */
function TemplatePreview({ t }: { t: TemplateInfo }) {
  const box = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = box.current!
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const H = 150
  const frames = t.frames.slice(0, 3)
  const GAP = 40
  // Show each frame's top part, all at one scale, like the canvas.
  const total = frames.reduce((s, f) => s + f.width, 0) + GAP * (frames.length - 1)
  const k = w ? Math.min((w - 24) / total, (H - 24) / Math.min(...frames.map((f) => f.height), 900)) : 0
  let x = (w - total * k) / 2
  return (
    <div className="tpl-preview" ref={box}>
      {k > 0 &&
        frames.map((f) => {
          const left = x
          x += (f.width + GAP) * k
          const h = Math.min(f.height, (H - 24) / k)
          return (
            <div key={f.file} className="tpl-frame" style={{ left, top: 12, width: f.width * k, height: h * k }}>
              <iframe
                title={f.name}
                tabIndex={-1}
                loading="lazy"
                src={`canvas://template-${t.id}/${f.file}`}
                width={f.width}
                height={f.height}
                style={{ transform: `scale(${k})` }}
              />
            </div>
          )
        })}
    </div>
  )
}

/** New project: pick a starter template (or an empty frame), then choose where to save it. */
export function NewProjectDialog({ onCreate, onCancel }: { onCreate: (template?: string) => void; onCancel: () => void }) {
  const [templates, setTemplates] = useState<TemplateInfo[]>([])
  const [pick, setPick] = useState<string>('')
  useEffect(() => {
    window.api.listTemplates().then(setTemplates)
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
      if (e.key === 'Enter') onCreate(pick || undefined)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pick, onCreate, onCancel])
  return createPortal(
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="dialog new-project" role="dialog" aria-labelledby="np-title">
        <h3 id="np-title">New project</h3>
        <p className="dim np-sub">Start from a template: each comes with its own tokens, brief and a few frames for your agent to build on.</p>
        <div className="tpl-grid">
          <button className={`tpl-card${pick === '' ? ' on' : ''}`} onClick={() => setPick('')} onDoubleClick={() => onCreate()}>
            <div className="tpl-preview blank">
              <span className="tpl-blank-frame">
                <Icon name="add" size={18} />
              </span>
            </div>
            <span className="tpl-name">Blank</span>
            <span className="tpl-desc dim">One empty desktop frame and a neutral set of tokens.</span>
          </button>
          {templates.map((t) => (
            <button key={t.id} className={`tpl-card${pick === t.id ? ' on' : ''}`} onClick={() => setPick(t.id)} onDoubleClick={() => onCreate(t.id)}>
              <TemplatePreview t={t} />
              <span className="tpl-name">{t.name}</span>
              <span className="tpl-desc dim">{t.description}</span>
            </button>
          ))}
        </div>
        <div className="dialog-actions">
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => onCreate(pick || undefined)}>
            Create
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
