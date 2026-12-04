import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icons'

/**
 * Font picker for the Text section: project fonts (tokens / @font-face) and recent ones first,
 * then fonts on this computer and Google Fonts, each previewed in its own face. Picking a Google
 * Font downloads it into the project (assets/fonts + tokens.css) so it works offline.
 */

type Kind = 'project' | 'recent' | 'local' | 'google'
interface Row {
  kind: Kind
  label: string
  /** Family to preview with */
  family: string
  /** CSS value written to font-family (Google fonts get theirs after installing) */
  value?: string
  hint?: string
}

const RECENT_KEY = 'recentFonts'
const recent = (): Row[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
  } catch {
    return []
  }
}
const pushRecent = (r: Row) => {
  const list = [{ ...r, kind: 'recent' as const }, ...recent().filter((x) => x.value !== r.value)].slice(0, 6)
  localStorage.setItem(RECENT_KEY, JSON.stringify(list))
}

const quote = (f: string) => (/^[\w-]+$/.test(f) ? f : `'${f.replace(/'/g, "\\'")}'`)
const firstFamily = (v: string) => v.split(',')[0].trim().replace(/^['"]|['"]$/g, '')

let localCache: Promise<string[]> | null = null
/** Families installed on this computer (Local Font Access API), [] if unavailable. */
function localFamilies(): Promise<string[]> {
  return (localCache ??= (async () => {
    try {
      const q = (window as unknown as { queryLocalFonts?: () => Promise<{ family: string }[]> }).queryLocalFonts
      if (!q) return []
      const fonts = await q()
      return [...new Set(fonts.map((f) => f.family))].filter((f) => !f.startsWith('.')).sort((a, b) => a.localeCompare(b))
    } catch {
      localCache = null
      return []
    }
  })())
}

let googleCache: Promise<{ family: string; category: string }[]> | null = null
const googleList = () =>
  (googleCache ??= window.api.googleFonts().then((list) => {
    if (!list.length) googleCache = null // offline: try again next time
    return list
  }))

/** Loads a preview subset of a Google font once and returns the family name to use for it. */
const previewed = new Map<string, Promise<string | null>>()
function previewFamily(family: string): Promise<string | null> {
  if (!previewed.has(family)) {
    previewed.set(
      family,
      window.api.fontPreview(family).then((uri) => {
        if (!uri) {
          previewed.delete(family) // offline: try again next time
          return null
        }
        const name = `shifty-preview-${family.replace(/\W+/g, '-')}`
        const style = document.createElement('style')
        style.textContent = `@font-face { font-family: '${name}'; src: url(${uri}) format('woff2'); }`
        document.head.appendChild(style)
        return name
      })
    )
  }
  return previewed.get(family)!
}

function GooglePreview({ family }: { family: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [face, setFace] = useState<string | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect()
        previewFamily(family).then(setFace)
      }
    })
    io.observe(el)
    return () => io.disconnect()
  }, [family])
  return (
    <span ref={ref} className="font-name" style={face ? { fontFamily: `'${face}'` } : undefined}>
      {family}
    </span>
  )
}

interface Props {
  /** Authored font-family (may be a var()) */
  raw?: string
  /** Computed font-family */
  computed: string
  onPick: (css: string) => void
}

export function FontPicker({ raw, computed, onPick }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<{ project: Row[]; local: Row[]; google: Row[] }>({ project: [], local: [], google: [] })
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [pos, setPos] = useState({ left: 0, top: 0, width: 260 })
  const btn = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const current = raw?.startsWith('var(') ? raw.replace(/^var\(\s*--|\s*\)$/g, '') : firstFamily(raw || computed)

  useEffect(() => {
    if (!open) return
    setError('')
    let alive = true
    Promise.all([window.api.projectFonts(), localFamilies(), googleList()]).then(([proj, local, google]) => {
      if (!alive) return
      const project: Row[] = [
        ...proj.tokens.map((t) => ({ kind: 'project' as const, label: t.name.replace(/^--/, ''), family: firstFamily(t.value), value: `var(${t.name})`, hint: firstFamily(t.value) })),
        ...proj.faces
          .filter((f) => !proj.tokens.some((t) => firstFamily(t.value) === f))
          .map((f) => ({ kind: 'project' as const, label: f, family: f, value: `${quote(f)}, sans-serif` }))
      ]
      setRows({
        project,
        local: local.map((f) => ({ kind: 'local', label: f, family: f, value: `${quote(f)}, sans-serif` })),
        google: google.map((g) => ({ kind: 'google', label: g.family, family: g.family, hint: g.category }))
      })
    })
    return () => {
      alive = false
    }
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const r = btn.current!.getBoundingClientRect()
    const width = Math.max(r.width, 280)
    const left = Math.min(r.left, window.innerWidth - width - 8)
    const height = 420
    const top = r.bottom + 4 + height > window.innerHeight - 8 ? Math.max(8, r.top - 4 - height) : r.bottom + 4
    setPos({ left, top, width })
  }, [open])

  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (!pop.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', key)
    }
  }, [open])

  const q = query.trim().toLowerCase()
  const match = (r: Row) => !q || r.label.toLowerCase().includes(q) || (r.hint ?? '').toLowerCase().includes(q)
  const sections = useMemo(() => {
    const rec = recent().filter(match)
    return [
      { title: 'Project', items: rows.project.filter(match) },
      { title: 'Recent', items: rec },
      { title: 'On this computer', items: rows.local.filter(match).slice(0, 150) },
      { title: 'Google Fonts', items: rows.google.filter(match).slice(0, 150) }
    ].filter((s) => s.items.length)
  }, [rows, q])

  const pick = async (r: Row) => {
    setError('')
    if (r.kind === 'google' || (r.kind === 'recent' && !r.value)) {
      setBusy(r.family)
      const res = await window.api.installFont(r.family)
      setBusy(null)
      if (res.error || !res.token) return setError(res.error ?? 'Could not add that font')
      const row = { ...r, value: `var(${res.token})`, label: r.family }
      pushRecent(row)
      onPick(row.value)
    } else if (r.value) {
      pushRecent(r)
      onPick(r.value)
    }
    setOpen(false)
  }

  return (
    <>
      <button ref={btn} className="select-trigger font-trigger" onClick={() => setOpen((o) => !o)} title="Font family">
        <span className="font-current">{current || 'Font'}</span>
        <Icon name="caret" size={12} strokeWidth={2} />
      </button>
      {open &&
        createPortal(
          <div ref={pop} className="font-picker" style={{ left: pos.left, top: pos.top, width: pos.width }}>
            <label className="icon-search font-search">
              <Icon name="search" size={13} />
              <input autoFocus placeholder="Search fonts" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
            {error && <div className="font-error">{error}</div>}
            <div className="font-list">
              {sections.map((s) => (
                <div key={s.title}>
                  <div className="font-section">{s.title}</div>
                  {s.items.map((r) => (
                    <button key={`${s.title}|${r.label}`} className="font-row" onClick={() => pick(r)} disabled={!!busy}>
                      {r.kind === 'google' ? (
                        <GooglePreview family={r.family} />
                      ) : (
                        <span className="font-name" style={{ fontFamily: `${quote(r.family)}, var(--font-ui, sans-serif)` }}>
                          {r.label}
                        </span>
                      )}
                      <span className="dim font-hint">{busy === r.family ? 'Downloading…' : r.kind === 'google' ? r.hint : r.hint && r.hint !== r.label ? r.hint : ''}</span>
                    </button>
                  ))}
                </div>
              ))}
              {!sections.length && <div className="layer-empty">No fonts match “{query}”</div>}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}
