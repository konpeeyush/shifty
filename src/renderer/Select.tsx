import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icons'

export interface Option<T extends string> {
  value: T
  label: ReactNode
  /** Right-aligned secondary text, e.g. a size or a token value */
  hint?: ReactNode
  disabled?: boolean
}

interface Props<T extends string> {
  value: T
  options: Option<T>[]
  onChange: (value: T) => void
  /** Shown when the value matches no option */
  placeholder?: ReactNode
  className?: string
  title?: string
  disabled?: boolean
  /** Popover min width; defaults to the trigger's width */
  menuWidth?: number
}

/**
 * App dropdown (no native <select>): a button + a popover list rendered in a portal so it
 * is never clipped by scrolling panels. Keyboard: ↑/↓, Enter, Esc, type-to-jump.
 */
export function Select<T extends string>(props: Props<T>) {
  const { value, options, onChange, placeholder, className = '', title, disabled, menuWidth } = props
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const current = options.find((o) => o.value === value)

  const place = () => {
    const r = btn.current?.getBoundingClientRect()
    if (!r) return
    const want = Math.min(320, options.length * 28 + 12)
    const up = r.bottom + want > window.innerHeight - 8 && r.top > want
    const width = Math.max(menuWidth ?? 0, r.width)
    setPos({ left: Math.min(r.left, window.innerWidth - width - 8), top: up ? r.top - 4 : r.bottom + 4, width, up })
  }

  const show = () => {
    if (disabled) return
    place()
    setActive(Math.max(0, options.findIndex((o) => o.value === value)))
    setOpen(true)
  }

  useLayoutEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('.select-option.active')?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      const t = e.target as Node
      if (!menu.current?.contains(t) && !btn.current?.contains(t)) setOpen(false)
    }
    const onScroll = (e: Event) => !menu.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', () => setOpen(false), { once: true })
    return () => {
      window.removeEventListener('pointerdown', close, true)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open])

  const pick = (o: Option<T> | undefined) => {
    if (!o || o.disabled) return
    setOpen(false)
    btn.current?.focus()
    if (o.value !== value) onChange(o.value)
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault()
        show()
      }
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const d = e.key === 'ArrowDown' ? 1 : -1
      setActive((a) => (a + d + options.length) % options.length)
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      pick(options[active])
    } else if (e.key.length === 1) {
      const i = options.findIndex((o) => typeof o.label === 'string' && o.label.toLowerCase().startsWith(e.key.toLowerCase()))
      if (i !== -1) setActive(i)
    }
  }

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`select-trigger ${className}${open ? ' open' : ''}`}
        title={title}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKey}
      >
        <span className="select-value">{current?.label ?? placeholder ?? ''}</span>
        <Icon name="caret" size={12} strokeWidth={2} className="select-caret" />
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={menu}
            role="listbox"
            className={`select-menu${pos.up ? ' up' : ''}`}
            style={{
              left: pos.left,
              top: pos.up ? undefined : pos.top,
              bottom: pos.up ? window.innerHeight - pos.top : undefined,
              minWidth: pos.width
            }}
            onKeyDown={onKey}
          >
            {options.map((o, i) => (
              <div
                key={o.value}
                role="option"
                aria-selected={o.value === value}
                className={`select-option${i === active ? ' active' : ''}${o.disabled ? ' disabled' : ''}`}
                onPointerEnter={() => setActive(i)}
                onClick={() => pick(o)}
              >
                <span className="select-check">{o.value === value && <Icon name="check" size={12} strokeWidth={2} />}</span>
                <span className="select-label">{o.label}</span>
                {o.hint !== undefined && <span className="select-hint">{o.hint}</span>}
              </div>
            ))}
          </div>,
          document.body
        )}
    </>
  )
}
