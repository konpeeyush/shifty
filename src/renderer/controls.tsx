import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icons'

/** App controls that replace native inputs (checkbox, range, color picker). */

export function Checkbox({ checked, label, onChange }: { checked: boolean; label: ReactNode; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} className="checkbox" onClick={() => onChange(!checked)}>
      <span className={`checkbox-box${checked ? ' on' : ''}`}>{checked && <Icon name="check" size={10} strokeWidth={2.5} />}</span>
      {label}
    </button>
  )
}

/** Horizontal slider; drag or click the track, ←/→ (⇧ ×10). */
export function Slider({ value, min = 0, max = 100, step = 1, onChange, className = '' }: {
  value: number
  min?: number
  max?: number
  step?: number
  onChange: (v: number) => void
  className?: string
}) {
  const track = useRef<HTMLDivElement>(null)
  const frac = Math.min(1, Math.max(0, (value - min) / (max - min)))
  const fromX = (x: number) => {
    const r = track.current!.getBoundingClientRect()
    const f = Math.min(1, Math.max(0, (x - r.left) / r.width))
    return Math.round((min + f * (max - min)) / step) * step
  }
  return (
    <div
      ref={track}
      role="slider"
      tabIndex={0}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      className={`slider ${className}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        onChange(fromX(e.clientX))
      }}
      onPointerMove={(e) => e.buttons === 1 && onChange(fromX(e.clientX))}
      onKeyDown={(e) => {
        const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0
        if (!d) return
        e.preventDefault()
        onChange(Math.min(max, Math.max(min, value + d * step * (e.shiftKey ? 10 : 1))))
      }}
    >
      <div className="slider-fill" style={{ width: `${frac * 100}%` }} />
      <div className="slider-thumb" style={{ left: `${frac * 100}%` }} />
    </div>
  )
}

// ---------- color picker ----------

type HSV = [number, number, number]

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, '0')
const rgbToHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`

function rgbToHsv(r: number, g: number, b: number): HSV {
  r /= 255
  g /= 255
  b /= 255
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  let h = 0
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [(h * 60 + 360) % 360, max ? d / max : 0, max]
}

function hsvToRgb([h, s, v]: HSV): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 60) % 6
    return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255
  }
  return [f(5), f(3), f(1)]
}

/** 2-D drag area helper: reports fractions (0–1) of the pointer within the element. */
function useDrag(onMove: (fx: number, fy: number) => void) {
  return {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId)
      const r = e.currentTarget.getBoundingClientRect()
      onMove(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)))
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.buttons !== 1) return
      const r = e.currentTarget.getBoundingClientRect()
      onMove(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)))
    }
  }
}

/**
 * Swatch button that opens a picker popover: saturation/brightness square, hue and alpha
 * sliders, hex field. Calls onChange(hex, alpha 0–100) while dragging.
 */
export function ColorPicker({ hex, alpha, onChange }: { hex: string; alpha: number; onChange: (hex: string, alpha: number) => void }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ left: 0, top: 0 })
  const [hsv, setHsv] = useState<HSV>(() => rgbToHsv(...hexToRgb(hex)))
  const btn = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState<string | null>(null)

  // Follow outside changes (e.g. a new selection) unless we caused them.
  const last = useRef(hex)
  useEffect(() => {
    if (hex.toLowerCase() !== last.current.toLowerCase()) setHsv(rgbToHsv(...hexToRgb(hex)))
    last.current = hex
  }, [hex])

  useLayoutEffect(() => {
    if (!open) return
    const r = btn.current!.getBoundingClientRect()
    const w = 240
    const h = 300
    setPos({ left: Math.max(8, r.left - w - 12), top: Math.min(window.innerHeight - h - 8, Math.max(8, r.top - 40)) })
  }, [open])

  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      const t = e.target as Node
      if (!pop.current?.contains(t) && !btn.current?.contains(t)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('pointerdown', close, true)
      window.removeEventListener('keydown', esc)
    }
  }, [open])

  const emit = (next: HSV, a = alpha) => {
    setHsv(next)
    const out = rgbToHex(...hsvToRgb(next))
    last.current = out
    onChange(out, a)
  }

  const sv = useDrag((fx, fy) => emit([hsv[0], fx, 1 - fy]))
  const hue = useDrag((fx) => emit([fx * 360, hsv[1], hsv[2]]))
  const alp = useDrag((fx) => onChange(rgbToHex(...hsvToRgb(hsv)), Math.round(fx * 100)))
  const pure = rgbToHex(...hsvToRgb([hsv[0], 1, 1]))
  const cur = rgbToHex(...hsvToRgb(hsv))

  return (
    <>
      <button
        ref={btn}
        type="button"
        className="swatch"
        title="Pick color"
        style={{ background: `${hex}${hex2((alpha / 100) * 255)}` }}
        onClick={() => setOpen((o) => !o)}
      />
      {open &&
        createPortal(
          <div ref={pop} className="color-pop" style={pos}>
            <div className="sv" style={{ background: pure }} {...sv}>
              <div className="sv-white" />
              <div className="sv-black" />
              <div className="sv-thumb" style={{ left: `${hsv[1] * 100}%`, top: `${(1 - hsv[2]) * 100}%`, background: cur }} />
            </div>
            <div className="hue" {...hue}>
              <div className="bar-thumb" style={{ left: `${(hsv[0] / 360) * 100}%`, background: pure }} />
            </div>
            <div className="alpha-bar" {...alp}>
              <div className="alpha-grad" style={{ background: `linear-gradient(90deg, transparent, ${cur})` }} />
              <div className="bar-thumb" style={{ left: `${alpha}%` }} />
            </div>
            <div className="color-pop-row">
              <span className="dim">Hex</span>
              <input
                value={draft ?? cur.replace('#', '').toUpperCase()}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => {
                  if (draft && /^#?[0-9a-f]{6}$/i.test(draft.trim())) emit(rgbToHsv(...hexToRgb(draft.trim())))
                  setDraft(null)
                }}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
              <span className="dim">{alpha}%</span>
            </div>
          </div>,
          document.body
        )}
    </>
  )
}

/** In-app confirmation dialog (no native dialogs). Enter confirms, Esc cancels. */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  danger,
  onConfirm,
  onCancel
}: {
  title: string
  message: ReactNode
  confirmLabel: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const ok = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    ok.current?.focus()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onCancel()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [onCancel])
  return createPortal(
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="dialog" role="alertdialog" aria-labelledby="dialog-title">
        <h3 id="dialog-title">{title}</h3>
        <div className="dialog-body">{message}</div>
        <div className="dialog-actions">
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button ref={ok} className={`btn ${danger ? 'danger' : 'primary'}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
