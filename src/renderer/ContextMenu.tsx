import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from './icons'

export type MenuItem =
  | 'separator'
  | {
      label: ReactNode
      icon?: IconName
      shortcut?: string
      onClick?: () => void
      disabled?: boolean
      danger?: boolean
      submenu?: MenuItem[]
    }

interface Props {
  x: number
  y: number
  items: MenuItem[]
  onClose: () => void
  /** x is the menu's right edge (opens to the left of x) */
  alignRight?: boolean
}

/** Figma-style context menu: portal, clamped to the window, hover submenus, Esc to close. */
export function ContextMenu({ x, y, items, onClose, alignRight }: Props) {
  return createPortal(<MenuList x={x} y={y} items={items} onClose={onClose} alignRight={alignRight} root />, document.body)
}

function MenuList({ x, y, items, onClose, root, anchor, alignRight }: Props & { root?: boolean; anchor?: DOMRect }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  const [sub, setSub] = useState<{ index: number; rect: DOMRect } | null>(null)
  const subTimer = useRef(0)
  // Reserve an icon column only when some item in this list has an icon.
  const hasIcons = items.some((it) => it !== 'separator' && it.icon)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    let left = alignRight ? x - w : x
    let top = y
    if (anchor) {
      left = anchor.right + w > window.innerWidth - 8 ? anchor.left - w : anchor.right - 2
      top = anchor.top - 5
    }
    setPos({
      left: Math.max(8, Math.min(left, window.innerWidth - w - 8)),
      top: Math.max(8, Math.min(top, window.innerHeight - h - 8))
    })
  }, [x, y, anchor, alignRight])

  useEffect(() => {
    if (!root) return
    const close = (e: Event) => {
      if (!(e.target as HTMLElement).closest?.('.context-menu')) onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('wheel', onClose, true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', onClose)
    return () => {
      window.removeEventListener('pointerdown', close, true)
      window.removeEventListener('wheel', onClose, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', onClose)
    }
  }, [root, onClose])

  const openSub = (index: number, el: HTMLElement) => {
    window.clearTimeout(subTimer.current)
    subTimer.current = window.setTimeout(() => setSub({ index, rect: el.getBoundingClientRect() }), 80)
  }

  return (
    <div ref={ref} className="context-menu" style={pos} role="menu" onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) =>
        it === 'separator' ? (
          <div key={i} className="cm-sep" />
        ) : (
          <div
            key={i}
            role="menuitem"
            aria-disabled={it.disabled}
            className={`cm-item${it.disabled ? ' disabled' : ''}${it.danger ? ' danger' : ''}${sub?.index === i ? ' open' : ''}`}
            onPointerEnter={(e) => (it.submenu ? openSub(i, e.currentTarget) : (window.clearTimeout(subTimer.current), setSub(null)))}
            onClick={(e) => {
              if (it.disabled) return
              if (it.submenu) return setSub({ index: i, rect: e.currentTarget.getBoundingClientRect() })
              onClose()
              it.onClick?.()
            }}
          >
            {hasIcons && <span className="cm-icon">{it.icon && <Icon name={it.icon} size={14} />}</span>}
            <span className="cm-label">{it.label}</span>
            {it.shortcut && <span className="cm-shortcut">{it.shortcut}</span>}
            {it.submenu && <Icon name="chevron" size={12} strokeWidth={2} />}
          </div>
        )
      )}
      {sub && items[sub.index] !== 'separator' && (items[sub.index] as { submenu?: MenuItem[] }).submenu && (
        <MenuList x={0} y={0} anchor={sub.rect} items={(items[sub.index] as { submenu: MenuItem[] }).submenu} onClose={onClose} />
      )}
    </div>
  )
}
