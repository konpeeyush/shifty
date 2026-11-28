import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DesignToken, TokenGroup } from '../shared/types'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { ColorPicker } from './controls'
import { Icon, type IconName } from './icons'

export type ThemeMode = 'light' | 'dark'

export const GROUPS: { id: TokenGroup; label: string; icon: IconName; prefix: string; sample: string }[] = [
  { id: 'color', label: 'Colors', icon: 'fill', prefix: '--color-', sample: '#888888' },
  { id: 'radius', label: 'Radius', icon: 'layerBox', prefix: '--radius-', sample: '8px' },
  { id: 'space', label: 'Spacing', icon: 'gap', prefix: '--space-', sample: '16px' },
  { id: 'font', label: 'Font family', icon: 'font', prefix: '--font-', sample: 'Inter, sans-serif' },
  { id: 'fontSize', label: 'Font size', icon: 'fontSize', prefix: '--text-', sample: '16px' },
  { id: 'shadow', label: 'Shadows', icon: 'shadow', prefix: '--shadow-', sample: '0 4px 12px rgba(0, 0, 0, 0.12)' },
  { id: 'other', label: 'Other', icon: 'token', prefix: '--', sample: '1' }
]

/** Tokens of the open project; reloads when tokens.css changes on disk (agent edits too). */
export function useTokens() {
  const [data, setData] = useState<{ tokens: DesignToken[]; hasDark: boolean; exists: boolean }>({ tokens: [], hasDark: false, exists: true })
  const load = useCallback(() => window.api.designTokens().then(setData), [])
  useEffect(() => {
    load()
    return window.api.onProjectChanged(load)
  }, [load])
  return { ...data, reload: load }
}

/** Resolves var(--x) chains for previews. */
export function resolver(tokens: DesignToken[], mode: ThemeMode) {
  const map = new Map(tokens.map((t) => [t.name, mode === 'dark' ? (t.dark ?? t.value) : t.value]))
  const resolve = (v: string, depth = 0): string =>
    depth > 8 ? v : v.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)/g, (_m, n, fb) => resolve(map.get(n) ?? fb ?? '', depth + 1))
  return (t: DesignToken) => resolve(mode === 'dark' ? (t.dark ?? t.value) : t.value)
}

const toHex = (c: string) => {
  const m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/.exec(c)
  if (m) return '#' + [m[1], m[2], m[3]].map((x) => Math.round(+x).toString(16).padStart(2, '0')).join('')
  if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + [...c.slice(1)].map((x) => x + x).join('')
  return /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7) : '#888888'
}

const short = (name: string) => name.replace(/^--/, '')
const display = (t: DesignToken, v: string) =>
  t.group === 'color' ? (v.startsWith('#') || v.startsWith('rgb') ? toHex(v).toUpperCase().replace('#', '') : v) : t.group === 'font' ? v.split(',')[0].replace(/['"]/g, '') : v.replace(/px$/, '')

function Glyph({ t, value }: { t: DesignToken; value: string }) {
  if (t.group === 'color') return <span className="swatch tiny token-swatch" style={{ background: value }} />
  const icon = GROUPS.find((g) => g.id === t.group)!.icon
  return (
    <span className="token-glyph">
      <Icon name={icon} size={13} />
    </span>
  )
}

interface ListProps {
  mode: ThemeMode
  onMode: (m: ThemeMode) => void
  /** compact = right-panel list; otherwise the Design tab's list column */
  compact?: boolean
}

/** Token list grouped by kind: search, add, inline edit (light/dark), rename, delete. */
export function ThemeList({ mode, onMode, compact }: ListProps) {
  const { tokens, hasDark, reload } = useTokens()
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [editing, setEditing] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null)
  const [error, setError] = useState('')
  const resolve = useMemo(() => resolver(tokens, mode), [tokens, mode])

  const fail = (e?: string) => {
    if (!e) return
    setError(e)
    window.setTimeout(() => setError(''), 4000)
  }

  const save = async (t: DesignToken, value: string) => {
    setEditing(null)
    const cur = mode === 'dark' ? (t.dark ?? t.value) : t.value
    if (!value.trim() || value.trim() === cur) return
    fail((await window.api.setToken(t.name, value.trim(), mode)).error)
    reload()
  }

  const add = async (group: TokenGroup) => {
    const g = GROUPS.find((x) => x.id === group)!
    let name = `${g.prefix}new`
    for (let i = 2; tokens.some((t) => t.name === name); i++) name = `${g.prefix}new-${i}`
    fail((await window.api.setToken(name, g.sample, 'light')).error)
    await reload()
    setRenaming(name)
  }

  const rename = async (t: DesignToken, to: string) => {
    setRenaming(null)
    const next = to.trim().startsWith('--') ? to.trim() : `--${to.trim()}`
    if (!to.trim() || next === t.name) return
    if (tokens.some((x) => x.name === next)) return fail(`${short(next)} already exists`)
    fail((await window.api.renameToken(t.name, next)).error)
    reload()
  }

  const rowMenu = (t: DesignToken, x: number, y: number) =>
    setMenu({
      x,
      y,
      items: [
        { label: 'Edit value', icon: 'rename', onClick: () => setEditing(t.name) },
        { label: 'Rename', icon: 'token', onClick: () => setRenaming(t.name) },
        { label: 'Copy var()', icon: 'copy', onClick: () => window.api.clipboardWrite(`var(${t.name})`) },
        'separator',
        {
          label: 'Delete token',
          icon: 'trash',
          danger: true,
          onClick: async () => {
            fail((await window.api.deleteToken(t.name)).error)
            reload()
          }
        }
      ]
    })

  const shown = tokens.filter((t) => !query || t.name.toLowerCase().includes(query.toLowerCase()))

  return (
    <div className={`theme-list${compact ? ' compact' : ''}`}>
      <div className="theme-head">
        {searching ? (
          <input
            className="theme-search"
            autoFocus
            placeholder="Search tokens"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (setQuery(''), setSearching(false))}
            onBlur={() => !query && setSearching(false)}
          />
        ) : (
          <span className="dim">
            {tokens.length} token{tokens.length === 1 ? '' : 's'}
          </span>
        )}
        <span className="spacer" />
        <button className="icon-btn" title="Search" onClick={() => setSearching((s) => !s)}>
          <Icon name="search" size={14} />
        </button>
        <button
          className="icon-btn"
          title="Add token"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
            setMenu({ x: r.left, y: r.bottom + 4, items: GROUPS.map((g) => ({ label: g.label, icon: g.icon, onClick: () => add(g.id) })) })
          }}
        >
          <Icon name="plus" size={14} />
        </button>
      </div>
      <div className="theme-mode">
        <div className="seg">
          <button className={mode === 'light' ? 'on' : ''} onClick={() => onMode('light')}>
            Light
          </button>
          <button
            className={mode === 'dark' ? 'on' : ''}
            onClick={() => onMode('dark')}
            title={hasDark ? 'Edit and preview dark values' : 'Values you set here go to a [data-theme="dark"] block'}
          >
            Dark
          </button>
        </div>
      </div>
      {error && <div className="theme-error">{error}</div>}
      <div className="theme-groups">
        {GROUPS.map((g) => {
          const items = shown.filter((t) => t.group === g.id)
          if (!items.length) return null
          const open = !collapsed[g.id]
          return (
            <section key={g.id}>
              <button className="theme-group-head" onClick={() => setCollapsed((c) => ({ ...c, [g.id]: open }))}>
                <span className={`chevron${open ? ' open' : ''}`}>
                  <Icon name="chevron" size={10} strokeWidth={2} />
                </span>
                {g.label}
                <span className="dim count">{items.length}</span>
              </button>
              {open &&
                items.map((t) => {
                  const raw = mode === 'dark' ? (t.dark ?? t.value) : t.value
                  const v = resolve(t)
                  const inherited = mode === 'dark' && t.dark === undefined
                  if (renaming === t.name)
                    return (
                      <input
                        key={t.name}
                        className="token-input"
                        autoFocus
                        defaultValue={short(t.name)}
                        onFocus={(e) => e.target.select()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                          if (e.key === 'Escape') setRenaming(null)
                        }}
                        onBlur={(e) => rename(t, e.target.value)}
                      />
                    )
                  if (editing === t.name)
                    return (
                      <div key={t.name} className="token-row editing">
                        {t.group === 'color' && <ColorPicker hex={toHex(v)} alpha={100} onChange={(h) => save(t, h)} />}
                        <span className="token-name">{short(t.name)}</span>
                        <input
                          className="token-value-input"
                          autoFocus
                          defaultValue={raw}
                          onFocus={(e) => e.target.select()}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                            if (e.key === 'Escape') setEditing(null)
                          }}
                          onBlur={(e) => save(t, e.target.value)}
                        />
                      </div>
                    )
                  return (
                    <div
                      key={t.name}
                      className={`token-row${inherited ? ' inherited' : ''}`}
                      title={`${t.name}: ${raw}${inherited ? ' (same as light)' : ''}`}
                      onClick={() => setEditing(t.name)}
                      onDoubleClick={() => setRenaming(t.name)}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        rowMenu(t, e.clientX, e.clientY)
                      }}
                    >
                      <Glyph t={t} value={v} />
                      <span className="token-name">{short(t.name)}</span>
                      <span className="token-value">{display(t, v)}</span>
                    </div>
                  )
                })}
            </section>
          )
        })}
        {!tokens.length && <div className="theme-empty dim">No tokens yet. Use + to add colors, radius, spacing and fonts.</div>}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  )
}

/** Visual board: what the tokens look like (palette, type scale, radius, spacing, shadows). */
export function TokenBoard({ mode }: { mode: ThemeMode }) {
  const { tokens } = useTokens()
  const resolve = useMemo(() => resolver(tokens, mode), [tokens, mode])
  const by = (g: TokenGroup) => tokens.filter((t) => t.group === g)
  const bg = tokens.find((t) => /^--(color-)?(bg|background)$/.test(t.name))
  const fg = tokens.find((t) => /^--(color-)?(text|foreground)$/.test(t.name))
  const font = by('font')[0]
  const stage = { background: bg ? resolve(bg) : mode === 'dark' ? '#111' : '#fff', color: fg ? resolve(fg) : mode === 'dark' ? '#eee' : '#111' }
  const fontFamily = font ? resolve(font) : undefined
  return (
    <div className="token-board">
      {by('color').length > 0 && (
        <section>
          <h3>Colors</h3>
          <div className="palette">
            {by('color').map((t) => (
              <div key={t.name} className="palette-card">
                <div className="palette-chip" style={{ background: resolve(t) }} />
                <div className="palette-meta">
                  <span>{short(t.name)}</span>
                  <span className="dim">{resolve(t)}</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {(by('fontSize').length > 0 || by('font').length > 0) && (
        <section>
          <h3>Type</h3>
          <div className="type-stage" style={{ ...stage, fontFamily }}>
            {by('font').map((t) => (
              <div key={t.name} className="type-family">
                <span className="dim">{short(t.name)}</span>
                <span style={{ fontFamily: resolve(t), fontSize: 22 }}>{resolve(t).split(',')[0].replace(/['"]/g, '')} — Aa Bb 0123</span>
              </div>
            ))}
            {[...by('fontSize')]
              .sort((a, b) => parseFloat(resolve(b)) - parseFloat(resolve(a)))
              .map((t) => (
                <div key={t.name} className="type-row">
                  <span className="dim type-label">
                    {short(t.name)} · {resolve(t)}
                  </span>
                  <span style={{ fontSize: resolve(t), lineHeight: 1.15 }}>Design with the agent</span>
                </div>
              ))}
          </div>
        </section>
      )}
      {by('radius').length > 0 && (
        <section>
          <h3>Radius</h3>
          <div className="radius-row">
            {by('radius').map((t) => (
              <div key={t.name} className="radius-card">
                <div className="radius-box" style={{ borderRadius: resolve(t) }} />
                <span>{short(t.name)}</span>
                <span className="dim">{resolve(t)}</span>
              </div>
            ))}
          </div>
        </section>
      )}
      {by('space').length > 0 && (
        <section>
          <h3>Spacing</h3>
          <div className="space-list">
            {by('space').map((t) => (
              <div key={t.name} className="space-row">
                <span className="space-label">{short(t.name)}</span>
                <span className="space-bar" style={{ width: resolve(t) }} />
                <span className="dim">{resolve(t)}</span>
              </div>
            ))}
          </div>
        </section>
      )}
      {by('shadow').length > 0 && (
        <section>
          <h3>Shadows</h3>
          <div className="shadow-row" style={stage}>
            {by('shadow').map((t) => (
              <div key={t.name} className="shadow-card" style={{ boxShadow: resolve(t), background: stage.background }}>
                {short(t.name)}
              </div>
            ))}
          </div>
        </section>
      )}
      {!tokens.length && <p className="dim">tokens.css has no variables yet.</p>}
    </div>
  )
}

/** Keeps a fresh copy of a value in a ref (for event handlers). */
export function useLatest<T>(v: T) {
  const r = useRef(v)
  r.current = v
  return r
}
