import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  DEFAULT_DURATION,
  DIRECTIONS,
  EASINGS,
  FRAME_PRESETS,
  OVERLAY_POSITIONS,
  TRANSITIONS,
  TRIGGERS,
  type Artboard,
  type ComponentInfo,
  type Direction,
  type Easing,
  type ExportFormat,
  type Interaction,
  type LayoutGrid,
  type NodeStyles,
  type OverlayPosition,
  type Rect,
  type Selection,
  type SizeMode,
  type Token,
  type Transition,
  type Trigger
} from '../shared/types'
import { DEFAULT_GRID, formatLayoutGrid } from '../shared/grid'
import type { AlignKind } from './useEditing'
import { SHADER_PRESETS, type ShaderPreset } from '../shared/shaders'
import { FontPicker } from './FontPicker'
import { Icon } from './icons'
import { Select, fitPopover } from './Select'
import { Checkbox, ColorPicker, Slider } from './controls'
import { PrototypePreview } from './PrototypePreview'

const cap = (s: string) => s[0].toUpperCase() + s.slice(1)
const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity']

type Changes = Record<string, string | null>

interface Props {
  selection: Selection
  artboard: Artboard | null
  styles: NodeStyles | null
  tokens: Token[]
  /** Style edit on the selected element (or on `selector` when given, e.g. its parent). */
  onStyle: (changes: Changes, selector?: string) => void
  onAttr: (name: string, value: string | null) => void
  onFrameSize: (width: number, height: number) => void
  onFrameTitle: (title: string) => void
  /** Sets or removes a <meta> of the frame (layout grid) */
  onFrameMeta: (name: string, content: string | null) => void
  /** How many layers / frames are selected (edits apply to all of them) */
  count: number
  onAlign: (kind: AlignKind) => void
  /** Last export settings of this project */
  exportPrefs: { format: ExportFormat; scale: number }
  onExport: (format: ExportFormat, scale: number) => void
  /** Every frame on the page (frame inspector only) */
  onExportAll: (format: ExportFormat, scale: number) => void
  /** Resolves to true once the code is on the clipboard */
  onCopyCode: (tailwind: boolean) => Promise<boolean>
  /** data-* change with live preview (shader settings) */
  onAttrLive: (name: string, value: string | null) => void
  onAddShader: (preset: ShaderPreset) => void
  /** Removes the shader fill at this <canvas> selector */
  onRemoveShader: (selector: string) => void
  /** Select another layer of this frame (e.g. the shader fill) */
  onSelectLayer: (selector: string) => void
  /** Frames a layer can link to (Prototype) */
  linkTargets: { file: string; name: string; page: string; width: number; height: number }[]
  /** Sets (or with null removes) the selected layer's prototype link */
  onLink: (changes: Record<string, string | null>) => void
  /** Present mode, starting at this frame */
  onPresent: (file: string) => void
  /** The project's components (titles, instance counts) */
  components: ComponentInfo[]
  onCreateComponent: () => void
  onGoToMain: (name: string) => void
  onDetachInstance: (selector: string) => void
  onResetInstance: (selector: string) => void
}

const TRIGGER_LABEL: Record<Trigger, string> = { click: 'On click', hover: 'On hover', press: 'On press', delay: 'After delay' }
const TRANSITION_LABEL: Record<Transition, string> = { instant: 'Instant', dissolve: 'Dissolve', push: 'Push', 'move-in': 'Move in', smart: 'Smart animate' }
const DIRECTION_LABEL: Record<Direction, string> = { right: 'From right', left: 'From left', bottom: 'From bottom', top: 'From top' }
const EASING_LABEL: Record<Easing, string> = { 'ease-out': 'Ease out', 'ease-in-out': 'Ease in and out', 'ease-in': 'Ease in', linear: 'Linear', spring: 'Spring' }
const POSITION_LABEL: Record<OverlayPosition, string> = { center: 'Centre', bottom: 'Bottom sheet', top: 'Top', left: 'Left side', right: 'Right side' }
const PREVIEW_PREF = 'shifty.protoPreview'
type Action = 'navigate' | 'overlay' | 'back' | 'close' | 'url'
const ACTION_LABEL: Record<Action, string> = { navigate: 'Navigate to', overlay: 'Open overlay', back: 'Back', close: 'Close overlay', url: 'Open URL' }
const actionOf = (l: Interaction): Action =>
  l.to === 'back' ? 'back' : l.to === 'close' ? 'close' : /^(https?:|mailto:)/i.test(l.to) ? 'url' : l.overlay ? 'overlay' : 'navigate'

/** Text field that commits on Enter or blur. */
function TextField({ value, placeholder, onCommit }: { value: string; placeholder?: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      className="text-field"
      value={draft ?? value}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null && draft.trim() !== value) onCommit(draft.trim())
        setDraft(null)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') setDraft(null)
      }}
    />
  )
}

/**
 * Prototype interaction of a layer (#24): trigger, action (navigate, overlay, back, close, URL),
 * destination and animation. Stored as data-* attributes; defaults are left out of the file.
 */
function PrototypeSection({ link, fixed, targets, self, layer, hotspot, onLink, onFixed }: {
  link: Interaction | null | undefined
  /** The selected layer (selector and frame coordinates), for the Preview */
  layer: string
  hotspot: Rect
  fixed: 'top' | 'bottom' | null | undefined
  targets: Props['linkTargets']
  self: string
  onLink: Props['onLink']
  onFixed: (v: 'top' | 'bottom' | null) => void
}) {
  const first = targets.find((t) => t.file !== self)
  const known = !link || ['back', 'close'].includes(link.to) || /^(https?:|mailto:)/i.test(link.to) || targets.some((t) => t.file === link.to)
  const all = { 'data-link': null, 'data-open': null, 'data-trigger': null, 'data-delay': null, 'data-position': null, 'data-transition': null, 'data-direction': null, 'data-duration': null, 'data-easing': null }
  const action = link ? actionOf(link) : 'navigate'
  const frameTargets = [
    ...(!known && link ? [{ value: link.to, label: link.to.split('/').pop() ?? link.to, hint: 'missing' }] : []),
    ...targets.map((t) => ({ value: t.file, label: t.name, hint: t.file === self ? 'this frame' : t.page }))
  ]
  const setAction = (a: Action) => {
    if (!link) return
    const frame = action === 'navigate' || action === 'overlay' ? link.to : (first?.file ?? link.to)
    if (a === 'back' || a === 'close') return onLink({ 'data-link': a, 'data-open': null, 'data-position': null })
    if (a === 'url') return onLink({ 'data-link': 'https://', 'data-open': null, 'data-position': null, 'data-transition': null, 'data-direction': null, 'data-duration': null, 'data-easing': null })
    if (a === 'overlay') return onLink({ 'data-link': frame, 'data-open': 'overlay', 'data-transition': link.transition === 'push' || link.transition === 'smart' ? 'move-in' : null })
    onLink({ 'data-link': frame, 'data-open': null, 'data-position': null })
  }
  const animated = link && link.transition !== 'instant' && action !== 'url' && action !== 'close'
  const [preview, setPreview] = useState(() => localStorage.getItem(PREVIEW_PREF) !== 'off')
  const showPreview = (on: boolean) => {
    localStorage.setItem(PREVIEW_PREF, on ? 'on' : 'off')
    setPreview(on)
  }
  const fromFrame = targets.find((t) => t.file === self)
  const toFrame = link && (action === 'navigate' || action === 'overlay') ? targets.find((t) => t.file === link.to) : undefined
  const transitions: Transition[] = action === 'overlay' ? ['instant', 'dissolve', 'move-in'] : TRANSITIONS
  return (
    <Section
      title="Prototype"
      open={!!link || !!fixed}
      onAdd={() => onLink({ ...all, 'data-link': first?.file ?? 'back', 'data-transition': 'dissolve' })}
      onRemove={() => {
        onLink(all)
        if (fixed) onFixed(null)
      }}
    >
      {link ? (
        <>
          <div className="proto-row">
            <span className="field-label">Trigger</span>
            <Select<Trigger>
              className="full"
              value={link.trigger}
              onChange={(t) => onLink({ 'data-trigger': t === 'click' ? null : t, 'data-delay': t === 'delay' ? String(link.delay) : null })}
              options={TRIGGERS.map((t) => ({ value: t, label: TRIGGER_LABEL[t] }))}
            />
          </div>
          {link.trigger === 'delay' && (
            <div className="proto-row">
              <span className="field-label">Delay</span>
              <Num label="ms" value={link.delay} unit="" step={100} min={0} onCommit={(v) => onLink({ 'data-delay': v ? String(Math.round(num(v))) : null })} />
            </div>
          )}
          <div className="proto-row">
            <span className="field-label">Action</span>
            <Select<Action> className="full" value={action} onChange={setAction} options={(Object.keys(ACTION_LABEL) as Action[]).map((a) => ({ value: a, label: ACTION_LABEL[a] }))} />
          </div>
          {(action === 'navigate' || action === 'overlay') && (
            <div className="proto-row">
              <span className="field-label">To</span>
              <Select className="full" value={link.to} onChange={(to) => onLink({ 'data-link': to })} options={frameTargets} />
            </div>
          )}
          {action === 'url' && (
            <div className="proto-row">
              <span className="field-label">URL</span>
              <TextField value={link.to} placeholder="https://" onCommit={(v) => v && onLink({ 'data-link': v })} />
            </div>
          )}
          {action === 'overlay' && (
            <div className="proto-row">
              <span className="field-label">Position</span>
              <Select<OverlayPosition>
                className="full"
                value={link.position}
                onChange={(p) => onLink({ 'data-position': p === 'center' ? null : p })}
                options={OVERLAY_POSITIONS.map((p) => ({ value: p, label: POSITION_LABEL[p] }))}
              />
            </div>
          )}
          {action !== 'url' && action !== 'close' && (
            <div className="proto-row">
              <span className="field-label">Animation</span>
              <Select<Transition>
                className="full"
                value={transitions.includes(link.transition) ? link.transition : 'dissolve'}
                onChange={(tr) => onLink({ 'data-transition': tr === 'instant' ? null : tr })}
                options={transitions.map((t) => ({ value: t, label: TRANSITION_LABEL[t] }))}
              />
            </div>
          )}
          {animated && action !== 'overlay' && (link.transition === 'push' || link.transition === 'move-in') && (
            <div className="proto-row">
              <span className="field-label">Direction</span>
              <Select<Direction>
                className="full"
                value={link.direction}
                onChange={(d) => onLink({ 'data-direction': d === 'right' ? null : d })}
                options={DIRECTIONS.map((d) => ({ value: d, label: DIRECTION_LABEL[d] }))}
              />
            </div>
          )}
          {animated && (
            <div className="proto-row">
              <span className="field-label">Timing</span>
              <div className="proto-pair">
                <Select<Easing>
                  className="full"
                  value={link.easing}
                  onChange={(e) => onLink({ 'data-easing': e === 'ease-out' ? null : e })}
                  options={EASINGS.map((e) => ({ value: e, label: EASING_LABEL[e] }))}
                />
                <Num
                  label="ms"
                  value={link.duration}
                  unit=""
                  step={50}
                  min={0}
                  max={5000}
                  onCommit={(v) => onLink({ 'data-duration': !v || Math.round(num(v)) === DEFAULT_DURATION ? null : String(Math.round(num(v))) })}
                />
              </div>
            </div>
          )}
          {link.transition === 'smart' && action === 'navigate' && (
            <div className="hint wrap">Layers with the same name in both frames move and resize into place; the rest fade in.</div>
          )}
          {fromFrame && toFrame && (
            <div className="proto-preview-wrap">
              <button className="proto-preview-head" aria-expanded={preview} onClick={() => showPreview(!preview)}>
                <Icon name="caret" size={12} className={preview ? '' : 'closed'} />
                Preview
              </button>
              {preview && <PrototypePreview from={fromFrame} to={toFrame} link={link} hotspot={hotspot} layer={layer} />}
            </div>
          )}
        </>
      ) : null}
      <div className="proto-fixed">
        <Check checked={!!fixed} label="Fixed when scrolling" onChange={(on) => onFixed(on ? 'top' : null)} />
        {fixed && (
          <div className="seg">
            {(['top', 'bottom'] as const).map((v) => (
              <button key={v} className={fixed === v ? 'on' : ''} onClick={() => onFixed(v)}>
                {cap(v)}
              </button>
            ))}
          </div>
        )}
      </div>
      {link && <div className="hint wrap">Press ⌥⌘↵ to present.</div>}
    </Section>
  )
}

/** Settings of a <canvas data-shader> (all stored as data-* attributes). */
function ShaderSection({ data, onAttr, onRemove }: { data: Record<string, string>; onAttr: (name: string, value: string | null) => void; onRemove: () => void }) {
  const preset = SHADER_PRESETS.find((p) => p.id === data.shader) ?? SHADER_PRESETS[0]
  const own = (data.colors ?? '').split(',').map((c) => c.trim()).filter(Boolean)
  const colors = preset.colors.map((d, i) => own[i] ?? d)
  const speed = Number.isFinite(parseFloat(data.speed ?? '')) ? parseFloat(data.speed!) : 1
  return (
    <section className="insp-section">
      <div className="insp-head">
        <span>Shader</span>
        <button className="icon-btn" title="Remove shader fill" onClick={onRemove}>
          <Icon name="minus" size={14} />
        </button>
      </div>
      <Select
        className="full"
        value={preset.id}
        onChange={(id) => {
          const p = SHADER_PRESETS.find((x) => x.id === id)
          if (!p) return
          onAttr('data-shader', id)
          onAttr('data-colors', p.colors.join(', '))
          onAttr('layer-name', p.name)
        }}
        options={SHADER_PRESETS.map((p) => ({
          value: p.id,
          label: (
            <span className="shader-option">
              <span className="shader-swatch" style={{ background: `linear-gradient(135deg, ${p.colors.join(', ')})` }} />
              {p.name}
            </span>
          )
        }))}
      />
      <div className="shader-colors">
        {colors.map((c, i) => (
          <ColorPicker
            key={i}
            hex={toHex(c)}
            alpha={100}
            onChange={(h) => {
              const next = [...colors]
              next[i] = h
              onAttr('data-colors', next.join(', '))
            }}
          />
        ))}
      </div>
      <div className="shader-slider">
        <span className="dim">Speed</span>
        <Slider min={0} max={3} step={0.05} value={speed} onChange={(v) => onAttr('data-speed', String(Math.round(v * 100) / 100))} />
        <span className="shader-value">{speed.toFixed(2).replace(/\.?0+$/, '') || '0'}</span>
      </div>
      <div className="hint">Speed 0 (or reduced motion) shows a still frame. Exports capture one frame.</div>
    </section>
  )
}

/** "+ Shader" menu in the Fill section. */
function ShaderAdd({ onAdd }: { onAdd: (p: ShaderPreset) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [open])
  return (
    <div className="shader-add" ref={ref}>
      <button className="btn ghost full" onClick={() => setOpen((o) => !o)}>
        <Icon name="sparkles" size={13} />
        Add shader fill
      </button>
      {open && (
        <div className="menu shader-menu">
          {SHADER_PRESETS.map((p) => (
            <button
              key={p.id}
              className="menu-item"
              onClick={() => {
                setOpen(false)
                onAdd(p)
              }}
            >
              <span className="shader-swatch" style={{ background: `linear-gradient(135deg, ${p.colors.join(', ')})` }} />
              <span>{p.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const FORMAT_LABELS: Record<ExportFormat, string> = { png: 'PNG', jpg: 'JPG', svg: 'SVG', pdf: 'PDF', html: 'HTML' }

/** Export: scale (images only), format, Export button; frames also get "Export all frames". */
function ExportSection({ prefs, frame, onExport, onExportAll }: {
  prefs: { format: ExportFormat; scale: number }
  frame: boolean
  onExport: (format: ExportFormat, scale: number) => void
  onExportAll: (format: ExportFormat, scale: number) => void
}) {
  const [format, setFormat] = useState(prefs.format)
  const [scale, setScale] = useState(prefs.scale)
  useEffect(() => {
    setFormat(prefs.format)
    setScale(prefs.scale)
  }, [prefs.format, prefs.scale])
  const raster = format === 'png' || format === 'jpg'
  return (
    <section className="insp-section">
      <div className="insp-head">
        <span>Export</span>
      </div>
      <div className="export-row">
        {raster && (
          <Select<string>
            className="export-scale"
            value={String(scale)}
            onChange={(v) => setScale(Number(v))}
            options={[1, 2, 3].map((n) => ({ value: String(n), label: `${n}x` }))}
          />
        )}
        <Select<ExportFormat>
          className="export-format"
          value={format}
          onChange={setFormat}
          options={(Object.keys(FORMAT_LABELS) as ExportFormat[]).map((f) => ({
            value: f,
            label: FORMAT_LABELS[f],
            hint: f === 'html' ? 'one file' : f === 'svg' ? 'HTML inside' : undefined
          }))}
        />
      </div>
      <button className="btn secondary full" onClick={() => onExport(format, scale)} title="⇧⌘E">
        Export {frame ? 'frame' : 'layer'}
      </button>
      {frame && (
        <button className="btn ghost full" onClick={() => onExportAll(format, scale)}>
          Export all frames on this page
        </button>
      )}
    </section>
  )
}

/** Code: the layer (or frame) as a React component, copied to the clipboard. */
function CodeSection({ frame, onCopyCode }: { frame: boolean; onCopyCode: (tailwind: boolean) => Promise<boolean> }) {
  return (
    <section className="insp-section">
      <div className="insp-head">
        <span>Code</span>
      </div>
      <div className="grid2">
        <CopyButton icon="react" label="Copy React" title="React component with inline style objects" onCopy={() => onCopyCode(false)} />
        <CopyButton icon="code" label="Copy Tailwind" title="React component with Tailwind classes" onCopy={() => onCopyCode(true)} />
      </div>
      <div className="hint">{frame ? 'Copies the whole frame' : 'Copies this layer'} as a component.</div>
    </section>
  )
}

/** A copy button that shows its progress: Copying… → Copied (or Failed), then resets. */
function CopyButton({ icon, label, title, onCopy }: { icon: 'react' | 'code'; label: string; title: string; onCopy: () => Promise<boolean> }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle')
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const run = async () => {
    if (state === 'busy') return
    window.clearTimeout(timer.current)
    setState('busy')
    const ok = await onCopy().catch(() => false)
    setState(ok ? 'done' : 'failed')
    timer.current = window.setTimeout(() => setState('idle'), 1600)
  }
  return (
    <button className={`btn secondary code-btn ${state}`} onClick={run} title={title} aria-live="polite" disabled={state === 'busy'}>
      <Icon name={state === 'done' ? 'check' : state === 'failed' ? 'close' : icon} size={14} />
      {state === 'busy' ? 'Copying…' : state === 'done' ? 'Copied' : state === 'failed' ? 'Failed' : label}
    </button>
  )
}

const CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'] as const
const ALIGN: { kind: AlignKind; icon: 'alignLeft' | 'alignHCenter' | 'alignRight' | 'alignTop' | 'alignVCenter' | 'alignBottom'; title: string }[] = [
  { kind: 'left', icon: 'alignLeft', title: 'Align left' },
  { kind: 'hcenter', icon: 'alignHCenter', title: 'Align horizontal centers' },
  { kind: 'right', icon: 'alignRight', title: 'Align right' },
  { kind: 'top', icon: 'alignTop', title: 'Align top' },
  { kind: 'vcenter', icon: 'alignVCenter', title: 'Align vertical centers' },
  { kind: 'bottom', icon: 'alignBottom', title: 'Align bottom' }
]

// ---------- value helpers ----------

const num = (v: string | undefined | null) => {
  const n = parseFloat(v ?? '')
  return Number.isFinite(n) ? n : 0
}
const r1 = (n: number) => Math.round(n * 10) / 10
const tokenOf = (v: string | undefined) => /^var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)$/.exec(v?.trim() ?? '')?.[1] ?? null

/** Splits on top-level whitespace (keeps "var(--a, 1px)" together). */
function splitTop(v: string, sep = /\s/): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of v) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (depth === 0 && sep.test(ch)) {
      if (cur.trim()) out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

/** "a b" → [t, r, b, l] as written (box shorthand rules). */
function expandBox(v: string): [string, string, string, string] {
  const p = splitTop(v)
  const [t, r = t, b = t, l = r] = p
  return [t, r, b, l]
}

function rgbaOf(c: string): [number, number, number, number] | null {
  const m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?\s*\)/.exec(c)
  if (!m) return null
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? num(m[4]) / 100 : num(m[4])
  return [num(m[1]), num(m[2]), num(m[3]), a]
}
const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, '0')
const toHex = (c: string) => {
  const v = rgbaOf(c)
  return v ? `#${hex2(v[0])}${hex2(v[1])}${hex2(v[2])}` : c.startsWith('#') ? c.slice(0, 7) : '#000000'
}
const alphaOf = (c: string) => Math.round((rgbaOf(c)?.[3] ?? 1) * 100)
const isTransparent = (c: string) => !c || c === 'transparent' || (rgbaOf(c)?.[3] ?? 1) === 0
function withAlpha(hex: string, alpha: number) {
  if (alpha >= 100) return hex
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${r1(alpha / 100)})`
}
/** Tokens a number field can use: lengths and numbers (not colours or font stacks). */
const isSizeToken = (t: Token) => /^(-?[\d.]|calc\(|clamp\(|min\(|max\()/i.test(t.value.trim())
const isColorToken = (t: Token) => /^(#|rgb|hsl|oklch|lab|color\()/i.test(t.value) || /color/i.test(t.name)

interface Shadow {
  inset: boolean
  x: number
  y: number
  blur: number
  spread: number
  color: string
}
function parseShadows(v: string): Shadow[] {
  if (!v || v === 'none') return []
  return splitTop(v, /,/).map((s) => {
    const color = /(rgba?\([^)]*\)|hsla?\([^)]*\)|#[0-9a-f]{3,8}\b|var\([^)]*\))/i.exec(s)?.[0] ?? 'rgba(0, 0, 0, 0.25)'
    const rest = s.replace(color, ' ')
    const lens = splitTop(rest).filter((p) => /^-?[\d.]/.test(p)).map(num)
    return { inset: /\binset\b/.test(rest), x: lens[0] ?? 0, y: lens[1] ?? 0, blur: lens[2] ?? 0, spread: lens[3] ?? 0, color }
  })
}
const shadowCss = (s: Shadow) => `${s.inset ? 'inset ' : ''}${s.x}px ${s.y}px ${s.blur}px ${s.spread}px ${s.color}`

// ---------- small controls ----------

function TokenMenu({ tokens, onPick }: { tokens: Token[]; onPick: (name: string) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      const t = e.target as Node
      if (!ref.current?.contains(t) && !list.current?.contains(t)) setOpen(false)
    }
    const onScroll = (e: Event) => !list.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('pointerdown', close, true)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open])
  // In a portal (fixed, kept inside the window) so the inspector's scrolling and borders never clip it.
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect()
    if (open && list.current && r) fitPopover(list.current, r, 'right')
  }, [open])
  if (!tokens.length) return null
  return (
    <span className={`token-menu${open ? ' open' : ''}`} ref={ref}>
      <button
        className="icon-btn"
        title="Use a token from tokens.css"
        onClick={(e) => {
          e.preventDefault()
          setOpen((o) => !o)
        }}
      >
        <Icon name="token" size={13} />
      </button>
      {open &&
        createPortal(
          <div className="menu token-list" ref={list}>
            {tokens.map((t) => (
              <button
                key={t.name}
                className="menu-item"
                onClick={() => {
                  onPick(t.name)
                  setOpen(false)
                }}
              >
                <span className="token-name">
                  {isColorToken(t) && <span className="swatch tiny" style={{ background: t.value }} />}
                  {t.name.replace(/^--/, '')}
                </span>
                <span className="dim">{t.value}</span>
              </button>
            ))}
          </div>,
          document.body
        )}
    </span>
  )
}

interface NumProps {
  label: ReactNode
  /** Authored value (may be a token) */
  raw?: string
  value: number
  unit?: string
  step?: number
  min?: number
  max?: number
  disabled?: boolean
  title?: string
  tokens?: Token[]
  onCommit: (css: string | null) => void
}

/** Numeric field: type + Enter, ↑/↓ (⇧ ×10), drag the label to scrub, or bind a token. */
function Num({ label, raw, value, unit = 'px', step = 1, min, max, disabled, title, tokens, onCommit }: NumProps) {
  const token = tokenOf(raw)
  const [draft, setDraft] = useState<string | null>(null)
  const scrub = useRef<{ x: number; v: number } | null>(null)
  const clampV = (v: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v))
  const css = (v: number) => `${r1(clampV(v))}${unit}`
  const commitText = (t: string) => {
    setDraft(null)
    const s = t.trim()
    if (!s) return onCommit(null)
    if (/^var\(|^--/.test(s)) return onCommit(s.startsWith('--') ? `var(${s})` : s)
    if (/^-?[\d.]+$/.test(s)) return onCommit(css(num(s)))
    onCommit(s) // e.g. "auto", "2em"
  }
  return (
    <label className={`field${disabled ? ' disabled' : ''}`} title={title}>
      <span
        className="field-label"
        onPointerDown={(e) => {
          if (disabled) return
          e.currentTarget.setPointerCapture(e.pointerId)
          scrub.current = { x: e.clientX, v: value }
        }}
        onPointerMove={(e) => {
          const s = scrub.current
          if (s) onCommit(css(s.v + Math.round((e.clientX - s.x) / 2) * step))
        }}
        onPointerUp={() => (scrub.current = null)}
      >
        {label}
      </span>
      {token ? (
        <span className="chip" title={raw}>
          {token.replace(/^--/, '')}
          <button className="chip-x" title="Detach token" onClick={() => onCommit(css(value))}>
            ×
          </button>
        </span>
      ) : (
        <input
          disabled={disabled}
          value={draft ?? String(r1(value))}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={() => draft !== null && commitText(draft)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
            if (e.key === 'Escape') setDraft(null)
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              const d = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)
              onCommit(css(value + d))
            }
          }}
        />
      )}
      {tokens && !disabled && <TokenMenu tokens={tokens.filter(isSizeToken)} onPick={(n) => onCommit(`var(${n})`)} />}
    </label>
  )
}

function ColorField({
  raw,
  computed,
  tokens,
  onCommit,
  onRemove
}: {
  raw?: string
  computed: string
  tokens: Token[]
  onCommit: (css: string) => void
  onRemove?: () => void
}) {
  const token = tokenOf(raw)
  const hex = toHex(computed)
  const alpha = alphaOf(computed)
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <div className="color-row">
      <ColorPicker hex={hex} alpha={alpha} onChange={(h, a) => onCommit(withAlpha(h, a))} />
      {token ? (
        <span className="chip grow" title={raw}>
          {token.replace(/^--/, '')}
          <button className="chip-x" title="Detach token" onClick={() => onCommit(withAlpha(hex, alpha))}>
            ×
          </button>
        </span>
      ) : (
        <input
          className="hex"
          value={draft ?? hex.replace('#', '').toUpperCase()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft !== null && /^#?[0-9a-f]{6}$/i.test(draft.trim())) onCommit(withAlpha(`#${draft.trim().replace('#', '')}`, alpha))
            setDraft(null)
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      )}
      {!token && (
        <span className="alpha">
          <input
            value={alpha}
            onChange={(e) => onCommit(withAlpha(hex, Math.min(100, Math.max(0, num(e.target.value)))))}
          />
          %
        </span>
      )}
      <TokenMenu tokens={tokens.filter(isColorToken)} onPick={(n) => onCommit(`var(${n})`)} />
      {onRemove && (
        <button className="icon-btn" title="Remove" onClick={onRemove}>
          <Icon name="minus" size={13} />
        </button>
      )}
    </div>
  )
}

function Section({
  title,
  children,
  onAdd,
  onRemove,
  open = true
}: {
  title: string
  children?: ReactNode
  onAdd?: () => void
  onRemove?: () => void
  open?: boolean
}) {
  return (
    <section className="insp-section">
      <div className="insp-head">
        <span className={open ? '' : 'dim'}>{title}</span>
        {!open && onAdd && (
          <button className="icon-btn" title={`Add ${title.toLowerCase()}`} onClick={onAdd}>
            <Icon name="plus" size={14} />
          </button>
        )}
        {open && onRemove && (
          <button className="icon-btn" title={`Remove ${title.toLowerCase()}`} onClick={onRemove}>
            <Icon name="minus" size={14} />
          </button>
        )}
      </div>
      {open && children}
    </section>
  )
}

const Check = Checkbox

// ---------- inspector ----------

export function Inspector(props: Props) {
  const { selection, artboard, styles, tokens, onStyle, onAttr, onFrameSize, onFrameTitle, onFrameMeta, count, onAlign } = props
  const exportSection = (frame: boolean) => (
    <>
      <ExportSection prefs={props.exportPrefs} frame={frame} onExport={props.onExport} onExportAll={props.onExportAll} />
      <CodeSection frame={frame} onCopyCode={props.onCopyCode} />
    </>
  )
  const node = selection.node
  /** Radius: one value, or each corner on its own (also shown when the corners differ) */
  const [perCorner, setPerCorner] = useState(false)

  if (!node) {
    if (!artboard) return null
    return (
      <aside className="inspector">
        <div className="insp-title">
          <Icon name="frame" size={14} />
          <input
            className="name-input"
            defaultValue={artboard.name}
            key={artboard.file + artboard.name}
            onBlur={(e) => e.target.value.trim() && e.target.value !== artboard.name && onFrameTitle(e.target.value.trim())}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </div>
        <Section title="Frame">
          <Select
            className="full"
            value={FRAME_PRESETS.find((p) => p.width === artboard.width && p.height === artboard.height)?.name ?? ''}
            onChange={(name) => {
              const p = FRAME_PRESETS.find((x) => x.name === name)
              if (p) onFrameSize(p.width, p.height)
            }}
            options={[
              { value: '', label: 'Custom', hint: `${artboard.width}×${artboard.height}` },
              ...FRAME_PRESETS.map((p) => ({ value: p.name, label: p.name, hint: `${p.width}×${p.height}` }))
            ]}
          />
          <div className="grid2">
            <Num label="W" value={artboard.width} unit="" min={1} onCommit={(v) => v && onFrameSize(num(v), artboard.height)} />
            <Num label="H" value={artboard.height} unit="" min={1} onCommit={(v) => v && onFrameSize(artboard.width, num(v))} />
          </div>
          <div className="hint">{artboard.file}</div>
        </Section>
        {count > 1 && <div className="hint multi-hint">{count} frames selected</div>}
        <Section
          title="Layout grid"
          open={!!artboard.grid}
          onAdd={() => onFrameMeta('layout-grid', formatLayoutGrid(DEFAULT_GRID))}
          onRemove={() => onFrameMeta('layout-grid', null)}
        >
          {artboard.grid && <GridFields grid={artboard.grid} onChange={(g) => onFrameMeta('layout-grid', formatLayoutGrid(g))} />}
        </Section>
        {artboard.file.startsWith('components/') ? (
          <Section title="Main component">
            <div className="comp-info">
              <Icon name="component" size={14} />
              <span>
                {(() => {
                  const n = props.components.find((c) => c.file === artboard.file)?.instances ?? 0
                  return n ? `Used ${n} time${n === 1 ? '' : 's'}` : 'Not used yet'
                })()}
              </span>
            </div>
            <div className="hint wrap">Edit it here: every instance updates. Text and styles changed in an instance are kept.</div>
          </Section>
        ) : (
          <Section title="Prototype">
            <Check
              checked={!!artboard.flow}
              label="Flow starting point"
              onChange={(on) => onFrameMeta('flow-start', on ? artboard.name || 'Flow' : null)}
            />
            {artboard.flow && (
              <div className="proto-row">
                <span className="field-label">Flow</span>
                <TextField value={artboard.flow} onCommit={(v) => onFrameMeta('flow-start', v || null)} />
              </div>
            )}
            <button className="btn full" onClick={() => props.onPresent(artboard.file)}>
              <Icon name="play" size={12} />
              Present from here
            </button>
          </Section>
        )}
        {exportSection(true)}
      </aside>
    )
  }

  if (!styles) return <aside className="inspector" />

  const { inline, computed: c, parent } = styles
  const set = (changes: Changes) => onStyle(changes)
  const flexParent = /flex/.test(parent.display)
  const parentRow = parent.flexDirection.startsWith('row')
  const isFlex = /flex/.test(c.display)
  const row = c['flex-direction'].startsWith('row')
  const absolute = c.position === 'absolute' || c.position === 'fixed'
  const rect = node.rect
  const pr = node.parentRect
  const x = pr ? rect.x - pr.x : rect.x
  const y = pr ? rect.y - pr.y : rect.y

  // ----- sizing -----
  const setSize = (axis: 'width' | 'height', mode: SizeMode, px?: number) => {
    const mainAxis = flexParent && parentRow === (axis === 'width')
    const cur = axis === 'width' ? rect.width : rect.height
    const ch: Changes = {}
    if (mode === 'fixed') {
      ch[axis] = `${r1(px ?? cur)}px`
      if (mainAxis) Object.assign(ch, { 'flex-grow': null, flex: null })
    } else if (mode === 'fit') {
      ch[axis] = flexParent || axis === 'height' ? null : 'fit-content'
      if (mainAxis) Object.assign(ch, { 'flex-grow': null, flex: null })
      else if (flexParent) ch['align-self'] = 'flex-start'
    } else {
      ch[axis] = flexParent ? null : '100%'
      if (mainAxis) ch['flex-grow'] = '1'
      else if (flexParent) ch['align-self'] = 'stretch'
    }
    set(ch)
  }

  const sizeField = (axis: 'width' | 'height', label: string) => (
    <Num
      label={label}
      raw={inline[axis]}
      value={axis === 'width' ? rect.width : rect.height}
      min={0}
      tokens={tokens}
      onCommit={(v) => (v && /^-?[\d.]+px$/.test(v) ? setSize(axis, 'fixed', num(v)) : set({ [axis]: v }))}
    />
  )
  /** Fixed / Fit / Fill, on its own row under W and H so the numbers keep the full width. */
  const sizeMode = (axis: 'width' | 'height') => (
    <Select<SizeMode>
      className="full size-mode"
      value={node.sizing[axis]}
      onChange={(m) => setSize(axis, m)}
      title={`${axis === 'width' ? 'Width' : 'Height'}: fixed, hug contents or fill container`}
      options={[
        { value: 'fixed', label: 'Fixed', hint: `${r1(axis === 'width' ? rect.width : rect.height)}` },
        { value: 'fit', label: 'Fit', hint: 'Hug contents' },
        { value: 'fill', label: 'Fill', hint: 'Fill container' }
      ]}
    />
  )

  // ----- flex alignment (3×3 grid) -----
  const norm = (v: string) => (/end|right|bottom/.test(v) ? 'end' : /center/.test(v) ? 'center' : 'start')
  const ax = norm(row ? c['justify-content'] : c['align-items'])
  const ay = norm(row ? c['align-items'] : c['justify-content'])
  const align = (h: string, v: string) => {
    const val = (s: string) => (s === 'start' ? 'flex-start' : s === 'end' ? 'flex-end' : 'center')
    set(row ? { 'justify-content': val(h), 'align-items': val(v) } : { 'align-items': val(h), 'justify-content': val(v) })
  }

  // ----- padding (written back as one shorthand, keeping tokens per side) -----
  const padRaw = inline.padding ? expandBox(inline.padding) : null
  const pad = ['top', 'right', 'bottom', 'left'].map((s, i) => ({
    raw: inline[`padding-${s}`] || padRaw?.[i],
    value: num(c[`padding-${s}`])
  }))
  const setPad = (i: number, v: string | null) => {
    const sides = pad.map((p) => p.raw || `${r1(p.value)}px`)
    sides[i] = v ?? '0px'
    const [t, r, b, l] = sides
    const short = t === b && r === l ? (t === r ? t : `${t} ${r}`) : `${t} ${r} ${b} ${l}`
    set({ padding: short, 'padding-top': null, 'padding-right': null, 'padding-bottom': null, 'padding-left': null })
  }

  // ----- fill / border / outline / shadows -----
  const hasFill = !isTransparent(c['background-color']) || (c['background-image'] && c['background-image'] !== 'none')
  const borderW = ['top', 'right', 'bottom', 'left'].map((s) => num(c[`border-${s}-width`]))
  const hasBorder = borderW.some((w) => w > 0) && c['border-top-style'] !== 'none'
  const borderSide = borderW.every((w) => w === borderW[0]) ? 'all' : (['top', 'right', 'bottom', 'left'][borderW.findIndex((w) => w > 0)] ?? 'all')
  const borderColorRaw = inline['border-color'] ?? (inline.border ? splitTop(inline.border).find((p) => /^(#|rgb|hsl|var\()/.test(p)) : undefined)
  const setBorder = (width: number, side: string, color: string) => {
    const decl = `${width}px solid ${color}`
    const clear = { border: null, 'border-top': null, 'border-right': null, 'border-bottom': null, 'border-left': null, 'border-width': null, 'border-color': null, 'border-style': null }
    set(side === 'all' ? { ...clear, border: decl } : { ...clear, [`border-${side}`]: decl })
  }
  const borderColor = borderColorRaw ?? c['border-top-color']
  const hasOutline = c['outline-style'] !== 'none' && num(c['outline-width']) > 0
  const shadows = parseShadows(inline['box-shadow'] ?? c['box-shadow'])
  const drop = shadows.find((s) => !s.inset)
  const inner = shadows.find((s) => s.inset)
  const setShadow = (inset: boolean, s: Shadow | null) => {
    const others = shadows.filter((x) => x.inset !== inset)
    const list = s ? [...others, s] : others
    set({ 'box-shadow': list.length ? list.map(shadowCss).join(', ') : null })
  }
  const shadowFields = (s: Shadow, inset: boolean) => (
    <>
      <div className="grid4">
        <Num label="X" value={s.x} onCommit={(v) => setShadow(inset, { ...s, x: num(v) })} />
        <Num label="Y" value={s.y} onCommit={(v) => setShadow(inset, { ...s, y: num(v) })} />
        <Num label="B" title="Blur" value={s.blur} min={0} onCommit={(v) => setShadow(inset, { ...s, blur: num(v) })} />
        <Num label="S" title="Spread" value={s.spread} onCommit={(v) => setShadow(inset, { ...s, spread: num(v) })} />
      </div>
      <ColorField raw={s.color} computed={s.color.startsWith('var(') ? 'rgba(0,0,0,0.25)' : s.color} tokens={tokens} onCommit={(col) => setShadow(inset, { ...s, color: col })} />
    </>
  )
  const blurOf = (v: string) => num(/blur\(([^)]*)\)/.exec(v)?.[1])
  const layerBlur = blurOf(c.filter)
  const bgBlur = blurOf(c['backdrop-filter'])
  const radius = num(c['border-top-left-radius'])
  // Per-corner radius keeps tokens per corner (from longhands or the shorthand as written).
  const radiusRaw = inline['border-radius'] && !inline['border-radius'].includes('/') ? expandBox(inline['border-radius']) : null
  const corners = CORNERS.map((k, i) => ({
    raw: inline[`border-${k}-radius`] || (radiusRaw ? [radiusRaw[0], radiusRaw[1], radiusRaw[2], radiusRaw[3]][i] : undefined),
    value: num(c[`border-${k}-radius`])
  }))
  const cornersDiffer = corners.some((k) => k.value !== corners[0].value || (k.raw ?? '') !== (corners[0].raw ?? ''))
  const showCorners = perCorner || cornersDiffer
  const setCorner = (i: number, v: string | null) => {
    const vals = corners.map((k) => k.raw || `${r1(k.value)}px`)
    vals[i] = v ?? '0px'
    const clear = Object.fromEntries(CORNERS.map((k) => [`border-${k}-radius`, null]))
    if (vals.every((x) => x === vals[0])) set({ ...clear, 'border-radius': vals[0] === '0px' ? null : vals[0] })
    else set({ 'border-radius': null, ...Object.fromEntries(CORNERS.map((k, j) => [`border-${k}-radius`, vals[j]])) })
  }
  const setRadius = (v: string | null) => set({ 'border-radius': v, ...Object.fromEntries(CORNERS.map((k) => [`border-${k}-radius`, null])) })
  const rotation = num(c.rotate === 'none' ? '0' : c.rotate)
  const hasText = styles.isText
  const canShader = !styles.isText && !/^(canvas|img|svg|input|video)$/.test(node.tag)

  return (
    <aside className="inspector">
      <div className="insp-title">
        <Icon name={styles.isText ? 'layerText' : 'layerBox'} size={14} />
        {node.locked && (
          <span className="insp-lock" title="Locked: can't be picked or moved on the canvas (⇧⌘L to unlock)">
            <Icon name="lock" size={12} />
          </span>
        )}
        <input
          className="name-input"
          key={node.selector + node.name}
          defaultValue={node.name}
          title="Layer name (layer-name attribute)"
          onBlur={(e) => {
            const v = e.target.value.trim()
            if (v !== node.name) onAttr('layer-name', v || null)
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <span className="dim tag">{node.tag}</span>
      </div>
      {count > 1 && <div className="insp-multi">{count} layers selected · edits apply to all</div>}

      {(count > 1 || absolute) && (
        <Section title="Align">
          <div className="align-row">
            {ALIGN.map((a) => (
              <button key={a.kind} className="icon-btn" title={a.title} onClick={() => onAlign(a.kind)}>
                <Icon name={a.icon} size={14} />
              </button>
            ))}
            {count > 2 && (
              <>
                <button className="icon-btn" title="Distribute horizontal spacing" onClick={() => onAlign('hdistribute')}>
                  <Icon name="distributeH" size={14} />
                </button>
                <button className="icon-btn" title="Distribute vertical spacing" onClick={() => onAlign('vdistribute')}>
                  <Icon name="distributeV" size={14} />
                </button>
              </>
            )}
          </div>
          <div className="hint">
            {count > 1 ? 'Moves absolutely positioned layers; others keep their flex position.' : 'Aligns inside the parent.'}
          </div>
        </Section>
      )}

      {(() => {
        const inst = node.instance
        if (!inst) {
          return selection.file.startsWith('components/') || count > 1 ? null : (
            <Section title="Component" open={false} onAdd={props.onCreateComponent} />
          )
        }
        const title = props.components.find((c) => c.name === inst.name)?.title ?? inst.name
        const root = inst.selector === node.selector
        return (
          <Section title="Component">
            <div className="comp-info">
              <Icon name="component" size={14} />
              <span>
                {root ? 'Instance of' : 'Inside'} <b>{title}</b>
              </span>
            </div>
            <div className="comp-actions">
              <button className="btn" onClick={() => props.onGoToMain(inst.name)} title="Open the main component on the Components page">
                Go to main
              </button>
              <button className="btn" onClick={() => props.onResetInstance(inst.selector)} title="Drop this instance’s text and style changes">
                Reset
              </button>
              <button className="btn" onClick={() => props.onDetachInstance(inst.selector)} title="Turn the instance into plain layers (⌥⌘B)">
                Detach
              </button>
            </div>
          </Section>
        )
      })()}
      {count === 1 && !selection.file.startsWith('components/') && (
        <PrototypeSection
          link={node.link}
          fixed={node.fixed}
          targets={props.linkTargets}
          self={selection.file}
          layer={node.selector}
          hotspot={node.rect}
          onLink={props.onLink}
          onFixed={(v) => props.onAttr('data-fixed', v)}
        />
      )}
      <Section title="Layout">
        <div className="grid3">
          <Num label="X" value={x} disabled={!absolute} title={absolute ? 'left' : 'Turn on Absolute position to move freely'} onCommit={(v) => set({ left: v })} />
          <Num label="Y" value={y} disabled={!absolute} title={absolute ? 'top' : 'Turn on Absolute position to move freely'} onCommit={(v) => set({ top: v })} />
          <Num label={<Icon name="rotate" size={12} />} title="Rotation" value={rotation} unit="deg" onCommit={(v) => set({ rotate: v && num(v) !== 0 ? v : null })} />
        </div>
        <div className="grid2">
          {sizeField('width', 'W')}
          {sizeField('height', 'H')}
        </div>
        <div className="grid2">
          {sizeMode('width')}
          {sizeMode('height')}
        </div>
        <div className="sub-label">Padding</div>
        <div className="grid2">
          <Num label={<Icon name="padLeft" size={12} />} title="Padding left" raw={pad[3].raw} value={pad[3].value} min={0} tokens={tokens} onCommit={(v) => setPad(3, v)} />
          <Num label={<Icon name="padTop" size={12} />} title="Padding top" raw={pad[0].raw} value={pad[0].value} min={0} tokens={tokens} onCommit={(v) => setPad(0, v)} />
          <Num label={<Icon name="padRight" size={12} />} title="Padding right" raw={pad[1].raw} value={pad[1].value} min={0} tokens={tokens} onCommit={(v) => setPad(1, v)} />
          <Num label={<Icon name="padBottom" size={12} />} title="Padding bottom" raw={pad[2].raw} value={pad[2].value} min={0} tokens={tokens} onCommit={(v) => setPad(2, v)} />
        </div>
      </Section>

      <Section
        title="Flex"
        open={isFlex}
        onAdd={() => set({ display: 'flex', 'flex-direction': 'column', gap: '8px' })}
        onRemove={() => set({ display: null, 'flex-direction': null, 'justify-content': null, 'align-items': null, gap: null, 'flex-wrap': null })}
      >
        <div className="flex-grid">
          <div className="align-grid" title="Alignment">
            {['start', 'center', 'end'].map((v) =>
              ['start', 'center', 'end'].map((h) => (
                <button
                  key={h + v}
                  className={`align-dot${ax === h && ay === v ? ' on' : ''}`}
                  onClick={() => align(h, v)}
                  title={`${v} ${h}`}
                />
              ))
            )}
          </div>
          <div className="flex-col">
            <div className="seg">
              <button className={!row ? 'on' : ''} title="Vertical (column)" onClick={() => set({ 'flex-direction': 'column' })}>
                <Icon name="arrowDown" size={14} />
              </button>
              <button className={row ? 'on' : ''} title="Horizontal (row)" onClick={() => set({ 'flex-direction': 'row' })}>
                <Icon name="arrowRightLong" size={14} />
              </button>
              <button
                className={c['flex-wrap'] === 'wrap' ? 'on' : ''}
                title="Wrap"
                onClick={() => set({ 'flex-wrap': c['flex-wrap'] === 'wrap' ? null : 'wrap' })}
              >
                <Icon name="wrap" size={14} />
              </button>
            </div>
            <Num
              label={<Icon name="gap" size={12} />}
              title="Gap"
              raw={inline.gap ?? inline['row-gap']}
              value={num(row ? c['column-gap'] : c['row-gap'])}
              min={0}
              tokens={tokens}
              onCommit={(v) => set({ gap: v, 'row-gap': null, 'column-gap': null })}
            />
          </div>
        </div>
      </Section>

      <section className="insp-section">
        <Check
          checked={absolute}
          label="Absolute position"
          onChange={(on) => {
            if (on) {
              onStyle({ position: 'absolute', left: `${r1(x)}px`, top: `${r1(y)}px` })
              if (pr && node.selector.includes(' > ')) {
                onStyle({ position: 'relative' }, node.selector.slice(0, node.selector.lastIndexOf(' > ')))
              }
            } else set({ position: null, left: null, top: null })
          }}
        />
        <Check checked={c.overflow === 'hidden' || c.overflow === 'clip'} label="Clip content" onChange={(on) => set({ overflow: on ? 'hidden' : null })} />
      </section>

      <Section title="Radius">
        <div className={`slider-row with-toggle${showCorners ? ' split' : ''}`}>
          {showCorners ? (
            <div className="grid2 corners">
              {CORNERS.map((k, i) => (
                <Num
                  key={k}
                  label={<span className={`corner-glyph ${k}`} />}
                  title={`${cap(k.replace('-', ' '))} radius`}
                  raw={corners[i].raw}
                  value={corners[i].value}
                  min={0}
                  tokens={tokens}
                  onCommit={(v) => setCorner(i, v)}
                />
              ))}
            </div>
          ) : (
            <>
              <Slider min={0} max={64} value={Math.min(64, radius)} onChange={(v) => setRadius(`${v}px`)} />
              <Num label="" raw={inline['border-radius']} value={radius} min={0} tokens={tokens} onCommit={setRadius} />
            </>
          )}
          <button
            className={`icon-btn corner-toggle${showCorners ? ' on' : ''}`}
            title={showCorners ? 'Same radius for all corners' : 'Independent corners'}
            aria-pressed={showCorners}
            onClick={() => {
              if (showCorners) {
                setPerCorner(false)
                if (cornersDiffer) setRadius(corners[0].raw || `${r1(corners[0].value)}px`)
              } else setPerCorner(true)
            }}
          >
            <Icon name="corners" size={14} />
          </button>
        </div>
      </Section>

      <Section title="Blending">
        <div className="grid2">
          <Num label={<Icon name="opacity" size={12} />} title="Opacity" value={r1(num(c.opacity) * 100)} unit="%" min={0} max={100} onCommit={(v) => set({ opacity: v === null || num(v) >= 100 ? null : String(num(v) / 100) })} />
          <Select
            value={c['mix-blend-mode']}
            onChange={(m) => set({ 'mix-blend-mode': m === 'normal' ? null : m })}
            options={BLEND_MODES.map((m) => ({ value: m, label: cap(m.replace('-', ' ')) }))}
          />
        </div>
      </Section>

      {hasText && (
        <Section title="Text">
          <FontPicker raw={inline['font-family']} computed={c['font-family']} onPick={(v) => set({ 'font-family': v })} />
          <div className="grid2">
            <Select
              value={String(num(c['font-weight']))}
              onChange={(w) => set({ 'font-weight': w })}
              options={(['Thin', 'Extra light', 'Light', 'Regular', 'Medium', 'Semibold', 'Bold', 'Extra bold', 'Black'] as const).map((n, i) => ({
                value: String((i + 1) * 100),
                label: n,
                hint: String((i + 1) * 100)
              }))}
            />
            <Num label={<Icon name="fontSize" size={12} />} title="Font size" raw={inline['font-size']} value={num(c['font-size'])} min={1} tokens={tokens} onCommit={(v) => set({ 'font-size': v })} />
            <Num label={<Icon name="lineHeight" size={12} />} title="Line height" raw={inline['line-height']} value={c['line-height'] === 'normal' ? r1(num(c['font-size']) * 1.2) : num(c['line-height'])} min={0} onCommit={(v) => set({ 'line-height': v })} />
            <Num label={<Icon name="letterSpacing" size={12} />} title="Letter spacing" raw={inline['letter-spacing']} value={c['letter-spacing'] === 'normal' ? 0 : num(c['letter-spacing'])} step={0.1} onCommit={(v) => set({ 'letter-spacing': v })} />
          </div>
          <div className="seg">
            {(['left', 'center', 'right', 'justify'] as const).map((a) => (
              <button key={a} className={c['text-align'] === a || (a === 'left' && c['text-align'] === 'start') ? 'on' : ''} title={`Align ${a}`} onClick={() => set({ 'text-align': a === 'left' ? null : a })}>
                <Icon name={`align_${a}`} size={14} />
              </button>
            ))}
          </div>
          <ColorField raw={inline.color} computed={c.color} tokens={tokens} onCommit={(v) => set({ color: v })} />
        </Section>
      )}

      {styles.data.shader !== undefined && node.tag === 'canvas' && (
        <ShaderSection data={styles.data} onAttr={props.onAttrLive} onRemove={() => props.onRemoveShader(node.selector)} />
      )}

      <Section
        title="Fill"
        open={!!hasFill || !!styles.shaderChild}
        onAdd={() => set({ 'background-color': '#ffffff' })}
        onRemove={() => {
          if (hasFill) set({ background: null, 'background-color': null, 'background-image': null })
          if (styles.shaderChild) props.onRemoveShader(styles.shaderChild)
        }}
      >
        {c['background-image'] && c['background-image'] !== 'none' && <div className="hint mono">{inline['background-image'] ?? inline.background ?? c['background-image']}</div>}
{hasFill && (
        <ColorField
          raw={inline['background-color'] ?? (inline.background && !/gradient|url\(/.test(inline.background) ? inline.background : undefined)}
          computed={c['background-color']}
          tokens={tokens}
          onCommit={(v) => set({ background: null, 'background-color': v })}
        />
        )}
        {styles.shaderChild ? (
          <div className="shader-row">
            <button className="btn ghost shader-edit" onClick={() => props.onSelectLayer(styles.shaderChild!)}>
              <Icon name="sparkles" size={13} />
              Edit shader fill
            </button>
            <button className="icon-btn" title="Remove shader fill" onClick={() => props.onRemoveShader(styles.shaderChild!)}>
              <Icon name="trash" size={13} />
            </button>
          </div>
        ) : (
          canShader && <ShaderAdd onAdd={props.onAddShader} />
        )}
      </Section>
      {!hasFill && !styles.shaderChild && canShader && (
        <div className="insp-section tight">
          <ShaderAdd onAdd={props.onAddShader} />
        </div>
      )}

      <Section
        title="Outline"
        open={hasOutline}
        onAdd={() => set({ outline: '1px solid #000000' })}
        onRemove={() => set({ outline: null, 'outline-offset': null, 'outline-width': null, 'outline-color': null, 'outline-style': null })}
      >
        <div className="grid2">
          <Num label="W" title="Outline width" value={num(c['outline-width'])} min={0} onCommit={(v) => set({ 'outline-width': v })} />
          <Num label="O" title="Outline offset" value={num(c['outline-offset'])} onCommit={(v) => set({ 'outline-offset': v })} />
        </div>
        <ColorField raw={inline['outline-color']} computed={c['outline-color']} tokens={tokens} onCommit={(v) => set({ 'outline-color': v })} />
      </Section>

      <Section title="Border" open={hasBorder} onAdd={() => setBorder(1, 'all', '#000000')} onRemove={() => setBorder(0, 'all', 'transparent')}>
        <div className="grid2">
          <Num label={<Icon name="strokeWidth" size={12} />} title="Border width" value={Math.max(...borderW)} min={0} onCommit={(v) => setBorder(num(v), borderSide, borderColor)} />
          <Select
            value={borderSide}
            onChange={(side) => setBorder(Math.max(...borderW), side, borderColor)}
            options={['all', 'top', 'right', 'bottom', 'left'].map((s) => ({ value: s, label: s === 'all' ? 'All sides' : cap(s) }))}
          />
        </div>
        <ColorField raw={borderColorRaw} computed={c['border-top-color']} tokens={tokens} onCommit={(v) => setBorder(Math.max(...borderW), borderSide, v)} />
      </Section>

      <Section title="Shadow" open={!!drop} onAdd={() => setShadow(false, { inset: false, x: 0, y: 4, blur: 12, spread: 0, color: 'rgba(0, 0, 0, 0.15)' })} onRemove={() => setShadow(false, null)}>
        {drop && shadowFields(drop, false)}
      </Section>

      <Section title="Inner shadow" open={!!inner} onAdd={() => setShadow(true, { inset: true, x: 0, y: 2, blur: 4, spread: 0, color: 'rgba(0, 0, 0, 0.15)' })} onRemove={() => setShadow(true, null)}>
        {inner && shadowFields(inner, true)}
      </Section>

      <Section
        title="Filters"
        open={layerBlur > 0 || bgBlur > 0}
        onAdd={() => set({ filter: 'blur(4px)' })}
        onRemove={() => set({ filter: null, 'backdrop-filter': null })}
      >
        <div className="grid2">
          <Num label="Blur" title="Layer blur" value={layerBlur} min={0} onCommit={(v) => set({ filter: num(v) > 0 ? `blur(${num(v)}px)` : null })} />
          <Num label="BG" title="Background blur" value={bgBlur} min={0} onCommit={(v) => set({ 'backdrop-filter': num(v) > 0 ? `blur(${num(v)}px)` : null })} />
        </div>
      </Section>

      {styles.colors.length > 0 && (
        <Section title="Selection colors">
          {styles.colors.map((col) => {
            const tok = tokens.find((t) => isColorToken(t) && toHex(t.value).toLowerCase() === toHex(col).toLowerCase())
            return (
              <div key={col} className="sel-color">
                <span className="swatch" style={{ background: col }} />
                <span>{tok ? tok.name.replace(/^--/, '') : toHex(col).toUpperCase()}</span>
                <span className="dim">{alphaOf(col)}%</span>
              </div>
            )
          })}
        </Section>
      )}
      {exportSection(false)}
    </aside>
  )
}

/** Columns / gutter / margin / rows of a frame's layout grid. */
function GridFields({ grid, onChange }: { grid: LayoutGrid; onChange: (g: LayoutGrid) => void }) {
  const field = (label: string, key: keyof LayoutGrid, title: string) => (
    <Num
      label={label}
      title={title}
      value={grid[key]}
      unit=""
      min={0}
      onCommit={(v) => onChange({ ...grid, [key]: Math.max(0, key === 'columns' || key === 'rows' ? Math.round(num(v)) : num(v)) })}
    />
  )
  return (
    <div className="grid2">
      {field('Col', 'columns', 'Columns')}
      {field('Gut', 'gutter', 'Column gutter')}
      {field('Mar', 'margin', 'Margin (left/right, and top/bottom for rows)')}
      {field('Row', 'rows', 'Rows (0 = none)')}
    </div>
  )
}
