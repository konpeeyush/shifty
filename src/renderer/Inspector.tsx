import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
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
  type Trigger,
  type EditOp,
  type SvgInfo,
  type VectorPaint
} from '../shared/types'
import { DEFAULT_GRID, formatLayoutGrid } from '../shared/grid'
import type { AlignKind } from './useEditing'
import { SHADER_PRESETS, type ShaderPreset } from '../shared/shaders'
import { FontPicker } from './FontPicker'
import { Icon } from './icons'
import { Select, fitPopover } from './Select'
import { Checkbox, ColorPicker, Slider } from './controls'
import { PrototypePreview } from './PrototypePreview'
import { gradientFill, gradientFrom, gradientMarkup, newGradientId } from './svgGradient'
import { vectorRoot } from './bridge'
import { DEFAULT_GRADIENT, fillsChanges, gradientCss, readFills, stopAt, type Fill, type GradientFill, type GradientKind, type ImageFill, type ImageFit } from './fills'
import { cornerChanges, paddingChanges } from './cssBox'
import { polygonPoints, starPoints } from '../shared/shapes'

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
  onAttrLive: (name: string, value: string | null, child?: string) => void
  /** Styles on other elements of the selected layer's frame (the shapes inside an SVG) */
  onStylesAt: (items: { selector: string; changes: Changes }[]) => void
  /** Markup edits in the selected layer's frame, as one step (gradients in an SVG, swapping an icon) */
  onOps: (ops: EditOp[]) => void
  /** Start editing the selected shape's points on the canvas */
  onEditPoints: () => void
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
  /** A change built from each selected layer's own styles (composite values such as padding) */
  onStylePer: (fn: (st: NodeStyles) => Changes | null) => void
  /** Changes the tag of the selected layers */
  onRetag: (tag: string) => void
  /** Several attributes of the primary layer in one step */
  onAttrs: (changes: Record<string, string | null>) => void
  /** Code view: the layer's HTML from the file, and writing it back */
  readSource: () => Promise<string | null>
  onReplaceHtml: (html: string) => Promise<boolean>
  /** Picks images into assets/ (paths relative to the project) */
  onPickImages: () => Promise<{ path: string; width: number; height: number }[]>
  /** Adds a token to tokens.css; true when it worked */
  onCreateToken: (name: string, value: string) => Promise<boolean>
  /** A text layer is being edited on the canvas (selected words can be restyled) */
  editingText: boolean
  onFormat: (cmd: string, value?: string) => void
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

/**
 * Controls of an SVG shape (arrow, polygon, star): its colour (CSS `fill`, or `color` for an
 * arrow's stroke), the polygon's sides, the star's points and inner radius. The corners are written
 * into the <polygon> inside, so the file stays plain SVG.
 */
function ShapeSection({
  kind,
  data,
  inline,
  computed,
  tokens,
  onStyle,
  onAttr
}: {
  kind: string
  data: Record<string, string>
  inline: Record<string, string>
  computed: Record<string, string>
  tokens: Token[]
  onStyle: (changes: Changes) => void
  onAttr: (name: string, value: string | null, child?: string) => void
}) {
  const arrow = kind === 'arrow'
  const prop = arrow ? 'color' : 'fill'
  const count = Math.round(num(data[kind === 'star' ? 'points' : 'sides']) || (kind === 'star' ? 5 : 3))
  const ratio = Number.isFinite(parseFloat(data.ratio ?? '')) ? parseFloat(data.ratio!) : 0.38
  const setCount = (n: number) => {
    onAttr(kind === 'star' ? 'data-points' : 'data-sides', String(n))
    onAttr('points', kind === 'star' ? starPoints(n, ratio) : polygonPoints(n), 'polygon:nth-child(1)')
  }
  return (
    <section className="insp-section">
      <div className="insp-head">
        <span>{arrow ? 'Stroke' : kind === 'star' ? 'Star' : 'Polygon'}</span>
      </div>
      {arrow && <ColorField raw={inline[prop]} computed={computed[prop]} tokens={tokens} onCommit={(v) => onStyle({ [prop]: v })} />}
      {!arrow && (
        <div className="shader-slider">
          <span className="dim">{kind === 'star' ? 'Points' : 'Sides'}</span>
          <Slider min={3} max={kind === 'star' ? 20 : 12} step={1} value={count} onChange={(v) => setCount(Math.round(v))} />
          <span className="shader-value">{count}</span>
        </div>
      )}
      {kind === 'star' && (
        <div className="shader-slider">
          <span className="dim">Ratio</span>
          <Slider
            min={0.1}
            max={1}
            step={0.01}
            value={ratio}
            onChange={(v) => {
              const r = Math.round(v * 100) / 100
              onAttr('data-ratio', String(r))
              onAttr('points', starPoints(count, r), 'polygon:nth-child(1)')
            }}
          />
          <span className="shader-value">{Math.round(ratio * 100)}%</span>
        </div>
      )}
    </section>
  )
}

const unpainted = (v: string) => !v || v === 'none' || /^url\(/.test(v)

/**
 * Fill and Stroke of an SVG's shapes (an icon's paths, a polygon), written on each shape, so an
 * icon whose paths carry their own stroke="…" changes too. Only shapes already painted that way
 * change; + paints every shape. `nonScaling`: drawn shapes, whose viewBox stretches with the box,
 * keep the stroke width in pixels.
 */
/**
 * Points of a path, polygon or line: a button that starts editing them and, while editing, the
 * selected point's type (corner / smooth). The canvas reports the point with `shifty:point` and
 * changes it on `shifty:point-type`.
 */
/**
 * Round corners (the selected point, else every corner between straight sides) and Simplify
 * (fewer points). The canvas does both, on `shifty:round-corners` and `shifty:simplify`.
 */
function PathTools() {
  const [r, setR] = useState('8')
  const round = () => {
    const v = parseFloat(r)
    if (v > 0) window.dispatchEvent(new CustomEvent('shifty:round-corners', { detail: v }))
  }
  return (
    <>
      <div className="grid2">
        <label className="field" title="Corner radius (px)">
          <span className="field-label">
            <Icon name="radiusCorner" size={12} />
          </span>
          <input value={r} inputMode="decimal" onChange={(e) => setR(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && round()} />
        </label>
        <button className="btn ghost" onClick={round} title="Rounds the selected point, or every corner between two straight sides">
          Round corners
        </button>
      </div>
      <button className="btn ghost full" onClick={() => window.dispatchEvent(new Event('shifty:simplify'))} title="Redraws the path with fewer points">
        Simplify
      </button>
    </>
  )
}

const BOOLEANS = [
  { op: 'union', label: 'Union', key: '⌥⇧U', icon: 'boolUnion' },
  { op: 'subtract', label: 'Subtract', key: '⌥⇧S', icon: 'boolSubtract' },
  { op: 'intersect', label: 'Intersect', key: '⌥⇧I', icon: 'boolIntersect' },
  { op: 'exclude', label: 'Exclude', key: '⌥⇧X', icon: 'boolExclude' }
] as const

/** Several vectors or shapes selected: combine them (the App does it, on `shifty:vector-op`). */
function BooleanSection() {
  const run = (op: string) => window.dispatchEvent(new CustomEvent('shifty:vector-op', { detail: op }))
  return (
    <Section title="Boolean">
      <div className="bool-row">
        {BOOLEANS.map((b) => (
          <button key={b.op} className="btn ghost icon" title={`${b.label} (${b.key})`} aria-label={b.label} onClick={() => run(b.op)}>
            <Icon name={b.icon} size={16} />
          </button>
        ))}
        <button className="btn ghost" title="Combine into one path, overlaps kept (⌘E)" onClick={() => run('flatten')}>
          Flatten
        </button>
      </div>
      <div className="hint wrap">The result is one path, painted like the bottom-most shape. Subtract takes the others away from it.</div>
    </Section>
  )
}

function PointsControl({ onEditPoints }: { onEditPoints: () => void }) {
  const [point, setPoint] = useState<{ type: 'corner' | 'smooth' | null; curves: boolean; open?: boolean } | null>(null)
  useEffect(() => {
    const on = (e: Event) => setPoint((e as CustomEvent<{ type: 'corner' | 'smooth' | null; curves: boolean; open?: boolean } | null>).detail)
    window.addEventListener('shifty:point', on)
    window.dispatchEvent(new Event('shifty:point-ask'))
    return () => window.removeEventListener('shifty:point', on)
  }, [])
  const set = (type: 'corner' | 'smooth') => window.dispatchEvent(new CustomEvent('shifty:point-type', { detail: type }))
  if (!point)
    return (
      <>
        <button className="btn ghost full" onClick={onEditPoints}>
          <Icon name="lineTool" size={13} /> Edit points
        </button>
        <div className="hint">Or double-click it, or press Enter.</div>
        <PathTools />
      </>
    )
  const can = point.curves && !!point.type
  return (
    <>
      <div className="seg" title={point.curves ? (point.type ? undefined : 'Select a point first') : 'Polygons and lines only have corner points'}>
        <button className={point.type === 'corner' ? 'on' : ''} disabled={!can} onClick={() => set('corner')}>Corner</button>
        <button className={point.type === 'smooth' ? 'on' : ''} disabled={!can} onClick={() => set('smooth')}>Smooth</button>
      </div>
      {point.open && (
        <button className="btn ghost full" onClick={() => window.dispatchEvent(new Event('shifty:close-path'))}>
          Close path
        </button>
      )}
      <PathTools />
      <div className="hint">
        Drag an end point onto the other end to join them. Click the outline to add a point. Double-click a point to switch corner and smooth. Drag a point (⇧ keeps it straight), ⌥-drag a handle to move it on its own, Delete removes a point, Esc finishes.
      </div>
    </>
  )
}

const CAPS = [
  { value: 'butt', label: 'Butt cap' },
  { value: 'round', label: 'Round cap' },
  { value: 'square', label: 'Square cap' }
]
const JOINS = [
  { value: 'miter', label: 'Miter join' },
  { value: 'round', label: 'Round join' },
  { value: 'bevel', label: 'Bevel join' }
]
/** A dash pattern ("4px, 2px") as numbers. */
const dashes = (v: string) => (v.match(/-?[\d.]+/g) ?? []).map(Number)
const dashStyle = (v: string): 'solid' | 'dashed' | 'dotted' => {
  const d = dashes(v)
  return !d.length || d.every((n) => n === 0) ? 'solid' : d[0] === 0 ? 'dotted' : 'dashed'
}

/**
 * Fill and Stroke of an SVG's shapes (or of one shape in it): colour or gradient, stroke width,
 * caps, joins and dashes. `svg` is the <svg> a new gradient goes into.
 */
function VectorPaintSection({
  parts,
  tokens,
  onStyles,
  onOps,
  svg,
  nonScaling
}: {
  parts: VectorPaint[]
  tokens: Token[]
  onStyles: (items: { selector: string; changes: Changes }[]) => void
  onOps: (ops: EditOp[]) => void
  svg: string
  nonScaling: boolean
}) {
  const filled = parts.filter((p) => !unpainted(p.fill) || !!p.gradient)
  const stroked = parts.filter((p) => !unpainted(p.stroke))
  const each = (list: VectorPaint[], changes: Changes) => onStyles(list.map((p) => ({ selector: p.selector, changes })))
  const own = (v: string) => (v && v !== 'currentColor' && v !== 'currentcolor' ? v : undefined)
  const width = stroked.length ? stroked[0].strokeWidth : 0
  const grad = filled[0]?.gradient
  const scaling: Changes = nonScaling ? { 'vector-effect': 'non-scaling-stroke' } : {}
  /** Writes a gradient fill: in place when it is one of ours used only here, else as a new one. */
  const setGradient = (f: GradientFill) => {
    const mine = !!grad && grad.id.startsWith('sg-') && grad.uses <= filled.length
    if (mine && grad) return onOps([{ kind: 'replace', selector: grad.selector, html: gradientMarkup(grad.id, f) }])
    const id = newGradientId()
    onOps([
      { kind: 'append', selector: svg, html: `<defs>${gradientMarkup(id, f)}</defs>` },
      ...filled.map((p) => ({ kind: 'style' as const, selector: p.selector, changes: { fill: `url(#${id})` } }))
    ])
  }
  /** Back to one colour (the first stop); a gradient of ours that nothing else uses goes away. */
  const toSolid = (g: NonNullable<typeof grad>) => {
    const color = gradientFill(g).stops[0].color
    const mine = g.id.startsWith('sg-') && g.uses <= filled.length
    onOps([
      ...filled.map((p) => ({ kind: 'style' as const, selector: p.selector, changes: { fill: color } })),
      ...(mine ? [{ kind: 'remove' as const, selector: g.defs ?? g.selector }] : [])
    ])
  }
  const style = stroked.length ? dashStyle(stroked[0].dasharray) : 'solid'
  const [dash, gap] = stroked.length ? dashes(stroked[0].dasharray) : []
  const setStyle = (v: 'solid' | 'dashed' | 'dotted') => {
    const w = Math.max(1, width)
    if (v === 'solid') each(stroked, { 'stroke-dasharray': null })
    else if (v === 'dashed') each(stroked, { 'stroke-dasharray': `${r1(w * 3)} ${r1(w * 2)}` })
    else each(stroked, { 'stroke-dasharray': `0 ${r1(w * 2)}`, 'stroke-linecap': 'round' })
  }
  return (
    <>
      <Section title="Fill" open={filled.length > 0} onAdd={() => each(parts, { fill: '#000000' })} onRemove={() => each(filled, { fill: 'none' })}>
        {filled.length > 0 && (
          <>
            <Select<'solid' | 'gradient'>
              className="full"
              value={grad ? 'gradient' : 'solid'}
              onChange={(v) => (v === 'gradient' ? setGradient(gradientFrom(filled[0].fill)) : grad && toSolid(grad))}
              options={[
                { value: 'solid', label: 'Solid' },
                { value: 'gradient', label: 'Gradient' }
              ]}
            />
            {grad ? (
              <GradientEditor fill={gradientFill(grad)} tokens={tokens} kinds={['linear', 'radial']} onChange={setGradient} />
            ) : (
              <ColorField
                raw={own(filled[0].ownFill)}
                computed={filled[0].fill}
                mixed={filled.some((p) => p.fill !== filled[0].fill)}
                tokens={tokens}
                onCommit={(v) => each(filled, { fill: v })}
              />
            )}
          </>
        )}
      </Section>
      <Section
        title="Stroke"
        open={stroked.length > 0}
        onAdd={() => each(parts, { stroke: '#000000', 'stroke-width': '1', ...scaling })}
        onRemove={() => each(stroked, { stroke: 'none' })}
      >
        {stroked.length > 0 && (
          <>
            <ColorField
              raw={own(stroked[0].ownStroke)}
              computed={stroked[0].stroke}
              mixed={stroked.some((p) => p.stroke !== stroked[0].stroke)}
              tokens={tokens}
              onCommit={(v) => each(stroked, { stroke: v })}
            />
            <div className="grid2">
              <Num
                label={<Icon name="strokeWidth" size={12} />}
                title="Stroke width"
                value={r1(width)}
                min={0}
                mixed={stroked.some((p) => p.strokeWidth !== width)}
                onCommit={(v) => each(stroked, { 'stroke-width': v === null ? null : String(num(v)), ...scaling })}
              />
              <Select<'solid' | 'dashed' | 'dotted'>
                value={style}
                onChange={setStyle}
                options={[
                  { value: 'solid', label: 'Solid' },
                  { value: 'dashed', label: 'Dashed' },
                  { value: 'dotted', label: 'Dotted' }
                ]}
              />
            </div>
            {style !== 'solid' && (
              <div className="grid2">
                {style === 'dashed' && <Num label="Dash" value={r1(dash ?? 0)} min={0} unit="" onCommit={(v) => each(stroked, { 'stroke-dasharray': `${r1(num(v))} ${r1(gap ?? dash ?? 1)}` })} />}
                <Num label="Gap" value={r1(gap ?? 0)} min={0} unit="" onCommit={(v) => each(stroked, { 'stroke-dasharray': `${style === 'dotted' ? 0 : r1(dash ?? 1)} ${r1(num(v))}` })} />
                {style === 'dotted' && <span />}
              </div>
            )}
            <div className="grid2">
              <Select className="full" value={stroked[0].linecap} onChange={(v) => each(stroked, { 'stroke-linecap': v })} options={CAPS} />
              <Select className="full" value={stroked[0].linejoin} onChange={(v) => each(stroked, { 'stroke-linejoin': v })} options={JOINS} />
            </div>
            <button className="btn ghost full" title="Turns the stroke into a filled shape (⌥⌘O)" onClick={() => window.dispatchEvent(new CustomEvent('shifty:vector-op', { detail: 'outline' }))}>
              <Icon name="outlineStroke" size={13} /> Outline stroke
            </button>
          </>
        )}
      </Section>
    </>
  )
}

const FITS = [
  { value: '', label: 'Fit' },
  { value: 'xMidYMid slice', label: 'Fill' },
  { value: 'none', label: 'Stretch' }
]

/** An <svg>'s viewBox (which part of its drawing it shows) and how that fits its box. */
function ViewBoxSection({ info, onAttr }: { info: SvgInfo; onAttr: (name: string, value: string | null) => void }) {
  const vb = (info.viewBox ?? '').split(/[\s,]+/).filter(Boolean).map(Number)
  const [x = 0, y = 0, w = 0, h = 0] = vb.length === 4 ? vb : []
  const set = (i: number, v: number) => {
    const next = [x, y, w, h]
    next[i] = v
    onAttr('viewBox', next.map(r1).join(' '))
  }
  const par = info.par && info.par !== 'xMidYMid meet' && info.par !== 'xMidYMid' ? info.par : ''
  return (
    <Section title="View box" open={vb.length === 4}>
      <div className="grid4">
        <Num label="X" value={r1(x)} unit="" onCommit={(v) => set(0, num(v))} />
        <Num label="Y" value={r1(y)} unit="" onCommit={(v) => set(1, num(v))} />
        <Num label="W" value={r1(w)} unit="" min={0} onCommit={(v) => set(2, num(v))} />
        <Num label="H" value={r1(h)} unit="" min={0} onCommit={(v) => set(3, num(v))} />
      </div>
      <div className="grid2">
        <Select className="full" value={FITS.some((f) => f.value === par) ? par : ''} onChange={(v) => onAttr('preserveAspectRatio', v || null)} options={FITS} />
        <button
          className="btn ghost"
          title="Show exactly what the SVG draws"
          disabled={!info.bbox || !info.bbox.width || !info.bbox.height}
          onClick={() => info.bbox && onAttr('viewBox', [info.bbox.x, info.bbox.y, info.bbox.width, info.bbox.height].map(r1).join(' '))}
        >
          Fit to content
        </button>
      </div>
    </Section>
  )
}

/** Replaces an icon with another one from the project's icon set, keeping its size, colour and stroke. */
function SwapIcon({ parts, onSwap }: { parts: VectorPaint[]; onSwap: (name: string, svg: string) => void }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [set, setSet] = useState<string | null>(null)
  const [results, setResults] = useState<{ name: string; svg: string }[]>([])
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    if (!set) window.api.projectIconSet().then(setSet)
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [open, set])
  useEffect(() => {
    if (!open || !set) return
    const t = window.setTimeout(async () => setResults(await window.api.searchIcons(set, query, 48)), query ? 120 : 0)
    return () => window.clearTimeout(t)
  }, [open, set, query])
  const pick = async (name: string) => {
    if (!set) return
    // Keep the stroke the icon has now (its own colour and width, when its shapes set them).
    const stroked = parts.find((p) => !unpainted(p.stroke))
    const width = stroked && (parseFloat(stroked.ownStrokeWidth) || stroked.strokeWidth)
    const color = stroked && stroked.ownStroke && !/currentcolor/i.test(stroked.ownStroke) ? stroked.ownStroke : undefined
    const svg = await window.api.iconSvg(set, name, { stroke: width || undefined, color })
    if (svg) onSwap(name, svg)
    setOpen(false)
  }
  return (
    <div className="swap-icon" ref={ref}>
      <button className="btn ghost full" onClick={() => setOpen((o) => !o)}>
        <Icon name="refresh" size={13} /> Swap icon
      </button>
      {open && (
        <div className="menu swap-icon-menu">
          <label className="icon-search">
            <Icon name="search" size={13} />
            <input autoFocus placeholder="Search icons" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)} />
          </label>
          <div className="swap-icon-grid">
            {results.map((r) => (
              <button key={r.name} className="swap-icon-cell" title={r.name} onClick={() => pick(r.name)} dangerouslySetInnerHTML={{ __html: r.svg }} />
            ))}
            {!results.length && <div className="hint">No icons match.</div>}
          </div>
        </div>
      )}
    </div>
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
function CodeSection({ frame, onCopyCode, editor }: { frame: boolean; onCopyCode: (tailwind: boolean) => Promise<boolean>; editor?: ReactNode }) {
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
      {editor}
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
const BORDER_CLEAR: Changes = { border: null, 'border-top': null, 'border-right': null, 'border-bottom': null, 'border-left': null, 'border-width': null, 'border-color': null, 'border-style': null, 'border-top-width': null, 'border-right-width': null, 'border-bottom-width': null, 'border-left-width': null }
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

/** "Create token from value" (colour and number fields); null when unavailable. */
const CreateTokenCtx = createContext<((name: string, value: string) => Promise<boolean>) | null>(null)

/** A "+" next to a value: name it, and it becomes a token in tokens.css that the field then uses. */
function CreateToken({ value, kind, onUse }: { value: string; kind: 'color' | 'size'; onUse: (name: string) => void }) {
  const create = useContext(CreateTokenCtx)
  const [naming, setNaming] = useState(false)
  if (!create) return null
  if (naming)
    return (
      <input
        className="token-name-input"
        autoFocus
        placeholder={kind === 'color' ? 'color-brand' : 'space-4'}
        onKeyDown={async (e) => {
          if (e.key === 'Escape') setNaming(false)
          if (e.key !== 'Enter') return
          const name = '--' + (e.target as HTMLInputElement).value.trim().replace(/^-+/, '').replace(/[^\w-]+/g, '-')
          setNaming(false)
          if (name.length > 2 && (await create(name, value))) onUse(name)
        }}
        onBlur={() => setNaming(false)}
      />
    )
  return (
    <button className="icon-btn create-token" title="Create a token from this value" onClick={(e) => (e.preventDefault(), setNaming(true))}>
      <Icon name="plus" size={11} />
    </button>
  )
}

interface NumProps {
  label: ReactNode
  /** Several layers with different values: shows "Mixed" */
  mixed?: boolean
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
function Num({ label, mixed, raw, value, unit = 'px', step = 1, min, max, disabled, title, tokens, onCommit }: NumProps) {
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
          placeholder={mixed ? 'Mixed' : undefined}
          value={draft ?? (mixed ? '' : String(r1(value)))}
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
      {tokens && !disabled && !token && !mixed && unit === 'px' && <CreateToken kind="size" value={`${r1(value)}px`} onUse={(n) => onCommit(`var(${n})`)} />}
    </label>
  )
}

function ColorField({
  raw,
  computed,
  tokens,
  mixed,
  onCommit,
  onRemove
}: {
  raw?: string
  computed: string
  tokens: Token[]
  mixed?: boolean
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
          placeholder={mixed ? 'Mixed' : undefined}
          value={draft ?? (mixed ? '' : hex.replace('#', '').toUpperCase())}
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
      {!token && !mixed && <CreateToken kind="color" value={withAlpha(hex, alpha)} onUse={(n) => onCommit(`var(${n})`)} />}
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

// ---------- fills (#36): solid colour + gradient and image layers ----------

const KIND_LABEL: Record<GradientKind, string> = { linear: 'Linear', radial: 'Radial', conic: 'Angular' }
const FIT_LABEL: Record<ImageFit, string> = { cover: 'Fill', contain: 'Fit', tile: 'Tile', stretch: 'Stretch' }
const POSITIONS = ['center', 'top', 'bottom', 'left', 'right', 'top left', 'top right', 'bottom left', 'bottom right']

/** A colour that may be a token: picker + token menu (gradient stops). */
function StopColor({ color, tokens, onChange }: { color: string; tokens: Token[]; onChange: (c: string) => void }) {
  const token = tokenOf(color)
  const resolved = token ? (tokens.find((t) => t.name === token)?.value ?? '#888888') : color
  return (
    <span className="stop-color">
      <ColorPicker hex={toHex(resolved)} alpha={alphaOf(resolved)} onChange={(h, a) => onChange(withAlpha(h, a))} />
      {token ? (
        <span className="chip grow" title={color}>
          {token.replace(/^--/, '')}
          <button className="chip-x" title="Detach token" onClick={() => onChange(toHex(resolved))}>
            ×
          </button>
        </span>
      ) : (
        <span className="mono stop-hex">{toHex(resolved).replace('#', '').toUpperCase()}</span>
      )}
      <TokenMenu tokens={tokens.filter(isColorToken)} onPick={(n) => onChange(`var(${n})`)} />
    </span>
  )
}

function GradientEditor({ fill, tokens, onChange, kinds }: { fill: GradientFill; tokens: Token[]; onChange: (f: GradientFill) => void; kinds?: GradientKind[] }) {
  const stops = fill.stops
  const setStop = (i: number, patch: Partial<{ color: string; at: number | null }>) =>
    onChange({ ...fill, stops: stops.map((s, k) => (k === i ? { ...s, ...patch } : s)) })
  return (
    <div className="fill-editor">
      <div className="grid2">
        <Select<GradientKind> value={fill.kind} onChange={(kind) => onChange({ ...fill, kind, shape: '' })} options={(kinds ?? (Object.keys(KIND_LABEL) as GradientKind[])).map((k) => ({ value: k, label: KIND_LABEL[k] }))} />
        {fill.kind !== 'radial' && <Num label={<Icon name="rotate" size={12} />} title="Angle" value={fill.angle} unit="" onCommit={(v) => onChange({ ...fill, angle: Math.round(num(v)) % 360 })} />}
      </div>
      <div className="gradient-bar" style={{ background: gradientCss({ ...fill, kind: 'linear', angle: 90, shape: '' }) }}>
        {stops.map((_, i) => (
          <span key={i} className="gradient-stop-mark" style={{ left: `${stopAt(stops, i)}%` }} />
        ))}
      </div>
      {stops.map((st, i) => (
        <div key={i} className="stop-row">
          <StopColor color={st.color} tokens={tokens} onChange={(color) => setStop(i, { color })} />
          <Num label="" title="Position" value={r1(stopAt(stops, i))} unit="" min={0} max={100} onCommit={(v) => setStop(i, { at: v === null ? null : Math.min(100, Math.max(0, num(v))) })} />
          <span className="dim">%</span>
          {stops.length > 2 && (
            <button className="icon-btn" title="Remove stop" onClick={() => onChange({ ...fill, stops: stops.filter((_, k) => k !== i) })}>
              <Icon name="minus" size={12} />
            </button>
          )}
        </div>
      ))}
      <div className="fill-actions">
        <button
          className="btn ghost text-btn"
          onClick={() => {
            // A new stop halfway between the last two, in the colour of the last one.
            const a = stopAt(stops, stops.length - 2)
            const b = stopAt(stops, stops.length - 1)
            const next = [...stops.map((s, k) => ({ ...s, at: stopAt(stops, k) }))]
            next.splice(stops.length - 1, 0, { color: stops[stops.length - 1].color, at: r1((a + b) / 2) })
            onChange({ ...fill, stops: next })
          }}
        >
          <Icon name="plus" size={12} /> Stop
        </button>
        <button className="btn ghost text-btn" title="Reverse the stops" onClick={() => onChange({ ...fill, stops: [...stops].reverse().map((s, k, arr) => ({ ...s, at: r1(100 - stopAt(arr.slice().reverse(), arr.length - 1 - k)) })) })}>
          Reverse
        </button>
      </div>
    </div>
  )
}

function ImageFillEditor({ fill, onChange, onPick }: { fill: ImageFill; onChange: (f: ImageFill) => void; onPick: () => Promise<string | null> }) {
  return (
    <div className="fill-editor">
      <div className="image-src-row">
        <TextField value={fill.url} placeholder="../assets/photo.jpg" onCommit={(url) => url && onChange({ ...fill, url })} />
        <button className="btn ghost text-btn" onClick={async () => {
          const url = await onPick()
          if (url) onChange({ ...fill, url })
        }}>
          Choose…
        </button>
      </div>
      <div className="grid2">
        <Select<ImageFit> value={fill.fit} onChange={(fit) => onChange({ ...fill, fit })} options={(Object.keys(FIT_LABEL) as ImageFit[]).map((f) => ({ value: f, label: FIT_LABEL[f] }))} />
        <Select value={POSITIONS.includes(fill.position) ? fill.position : 'center'} onChange={(position) => onChange({ ...fill, position })} options={POSITIONS.map((p) => ({ value: p, label: cap(p) }))} />
      </div>
    </div>
  )
}

/** One row of the fill list: preview swatch, name, open / remove. */
function FillRow({ fill, open, onToggle, onRemove, children }: { fill: Fill; open: boolean; onToggle: () => void; onRemove: () => void; children: ReactNode }) {
  const preview = fill.type === 'gradient' ? gradientCss(fill) : `center / cover no-repeat url("${fill.url}")`
  return (
    <div className={`fill-row${open ? ' open' : ''}`}>
      <div className="fill-head">
        <button className="fill-toggle" onClick={onToggle} aria-expanded={open}>
          <span className="fill-swatch" style={fill.type === 'gradient' ? { background: preview } : undefined}>
            {fill.type === 'image' && <Icon name="layerImage" size={12} />}
          </span>
          <span>{fill.type === 'gradient' ? `${KIND_LABEL[fill.kind]} gradient` : (fill.url.split('/').pop() || 'Image')}</span>
        </button>
        <button className="icon-btn" title="Remove fill" onClick={onRemove}>
          <Icon name="minus" size={13} />
        </button>
      </div>
      {open && children}
    </div>
  )
}

// ---------- shadows (a list) ----------

function ShadowList({ shadows, tokens, onChange }: { shadows: Shadow[]; tokens: Token[]; onChange: (list: Shadow[]) => void }) {
  const set = (i: number, s: Shadow | null) => onChange(s ? shadows.map((x, k) => (k === i ? s : x)) : shadows.filter((_, k) => k !== i))
  return (
    <>
      {shadows.map((s, i) => (
        <div key={i} className="shadow-item">
          <div className="shadow-head">
            <Select<'drop' | 'inner'>
              className="full"
              value={s.inset ? 'inner' : 'drop'}
              onChange={(v) => set(i, { ...s, inset: v === 'inner' })}
              options={[
                { value: 'drop', label: 'Drop shadow' },
                { value: 'inner', label: 'Inner shadow' }
              ]}
            />
            {/* One shadow is removed with the section's own button. */}
            {shadows.length > 1 && (
              <button className="icon-btn" title="Remove this shadow" onClick={() => set(i, null)}>
                <Icon name="minus" size={13} />
              </button>
            )}
          </div>
          <div className="grid2">
            <Num label="X" title="Horizontal offset" value={s.x} onCommit={(v) => set(i, { ...s, x: num(v) })} />
            <Num label="Y" title="Vertical offset" value={s.y} onCommit={(v) => set(i, { ...s, y: num(v) })} />
            <Num label="Blur" value={s.blur} min={0} onCommit={(v) => set(i, { ...s, blur: num(v) })} />
            <Num label="Spread" value={s.spread} onCommit={(v) => set(i, { ...s, spread: num(v) })} />
          </div>
          <ColorField raw={s.color} computed={s.color.startsWith('var(') ? (tokens.find((t) => t.name === tokenOf(s.color))?.value ?? 'rgba(0,0,0,0.25)') : s.color} tokens={tokens} onCommit={(col) => set(i, { ...s, color: col })} />
        </div>
      ))}
    </>
  )
}

// ---------- filters ----------

const FILTERS = [
  { fn: 'blur', label: 'Blur', unit: 'px', none: 0, max: 200 },
  { fn: 'brightness', label: 'Bright', unit: '%', none: 100, max: 300 },
  { fn: 'contrast', label: 'Contrast', unit: '%', none: 100, max: 300 },
  { fn: 'saturate', label: 'Saturate', unit: '%', none: 100, max: 300 },
  { fn: 'grayscale', label: 'Gray', unit: '%', none: 0, max: 100 }
] as const
/** filter: "blur(4px) brightness(1.2)" → { blur: 4, brightness: 120, … } plus the functions it doesn't know. */
function parseFilter(v: string) {
  const out: Record<string, number> = {}
  const other: string[] = []
  for (const m of (v && v !== 'none' ? v : '').matchAll(/([a-z-]+)\(([^)]*)\)/gi)) {
    const f = FILTERS.find((x) => x.fn === m[1])
    if (!f) other.push(m[0])
    else out[f.fn] = f.unit === '%' ? (m[2].trim().endsWith('%') ? num(m[2]) : num(m[2]) * 100) : num(m[2])
  }
  return { values: out, other }
}
const filterCss = (values: Record<string, number>, other: string[]) => {
  const parts = FILTERS.filter((f) => values[f.fn] !== undefined && values[f.fn] !== f.none).map((f) => `${f.fn}(${r1(values[f.fn])}${f.unit})`)
  const all = [...parts, ...other]
  return all.length ? all.join(' ') : null
}

// ---------- code view ----------

/** The layer's HTML (inline CSS included) as text: edit it and Apply writes it back. */
function CodeEditor({ read, onApply }: { read: () => Promise<string | null>; onApply: (html: string) => Promise<boolean> }) {
  const [text, setText] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const apply = async () => {
    if (busy || text === null) return
    setBusy(true)
    const ok = await onApply(text)
    setBusy(false)
    if (ok) setText(null)
  }
  if (text === null)
    return (
      <button className="btn ghost full" onClick={async () => setText((await read()) ?? '')}>
        <Icon name="code" size={13} />
        Edit HTML
      </button>
    )
  return (
    <div className="code-editor">
      <textarea
        className="mono"
        spellCheck={false}
        value={text}
        rows={Math.min(18, Math.max(6, text.split('\n').length + 1))}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') setText(null)
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), apply())
        }}
      />
      <div className="grid2">
        <button className="btn ghost" onClick={() => setText(null)}>Cancel</button>
        <button
          className="btn primary"
          disabled={busy}
          onClick={apply}
          title="⌘↵"
        >
          Apply
        </button>
      </div>
    </div>
  )
}

const TAGS = ['div', 'section', 'header', 'nav', 'main', 'footer', 'article', 'aside', 'figure', 'button', 'a', 'label', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'blockquote', 'ul', 'ol', 'li']
const INPUT_TYPES = ['text', 'email', 'password', 'search', 'number', 'tel', 'url', 'checkbox', 'radio', 'range', 'date', 'submit']
const OBJECT_POS = ['50% 50%', '50% 0%', '50% 100%', '0% 50%', '100% 50%']
const OBJECT_POS_LABEL: Record<string, string> = { '50% 50%': 'Centre', '50% 0%': 'Top', '50% 100%': 'Bottom', '0% 50%': 'Left', '100% 50%': 'Right' }
const CURSORS = ['auto', 'default', 'pointer', 'text', 'move', 'grab', 'not-allowed', 'crosshair', 'zoom-in']

type HConstraint = 'left' | 'right' | 'both' | 'center' | 'scale'
type VConstraint = 'top' | 'bottom' | 'both' | 'center' | 'scale'
const H_LABEL: Record<HConstraint, string> = { left: 'Left', right: 'Right', both: 'Left and right', center: 'Centre', scale: 'Scale' }
const V_LABEL: Record<VConstraint, string> = { top: 'Top', bottom: 'Bottom', both: 'Top and bottom', center: 'Centre', scale: 'Scale' }

// ---------- inspector ----------

export function Inspector(props: Props) {
  const { selection, artboard, styles, tokens, onStyle, onAttr, onFrameSize, onFrameTitle, onFrameMeta, count, onAlign } = props
  const exportSection = (frame: boolean) => (
    <>
      <ExportSection prefs={props.exportPrefs} frame={frame} onExport={props.onExport} onExportAll={props.onExportAll} />
      <CodeSection
        frame={frame}
        onCopyCode={props.onCopyCode}
        editor={!frame && count === 1 && !selection.node?.instance ? <CodeEditor key={selection.node?.selector} read={props.readSource} onApply={props.onReplaceHtml} /> : undefined}
      />
    </>
  )
  const node = selection.node
  /** Radius: one value, or each corner on its own (also shown when the corners differ) */
  const [perCorner, setPerCorner] = useState(false)
  /** Fill list: the layer whose editor is open */
  const [openFill, setOpenFill] = useState<number | null>(null)
  /** Stroke: one width, or each side on its own */
  const [perSide, setPerSide] = useState(false)
  /** Size: min / max fields shown */
  const [minMax, setMinMax] = useState(false)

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
  /** Several layers: do these properties differ between them? */
  const mx = (...keys: string[]) => !!styles.mixed && keys.some((k) => styles.mixed!.includes(k))
  /** A composite value (padding, corners, border, fills, shadows) built from each layer's own styles. */
  const setPer = (fn: (st: NodeStyles) => Changes | null) => {
    if (count > 1) return props.onStylePer(fn)
    const ch = fn(styles)
    if (ch) set(ch)
  }
  const depthUp = '../'.repeat(selection.file.split('/').length - 1)
  const pickImage = async () => {
    const [a] = await props.onPickImages()
    return a ? depthUp + a.path : null
  }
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
      mixed={mx(axis)}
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
  const setPad = (i: number, v: string | null) => setPer((st) => paddingChanges(st.inline, st.computed, i, v))

  // ----- fill / border / outline / shadows -----
  /** An SVG shape (arrow, polygon, star) is coloured by its own Fill section, not a background. */
  const svgShape = node.tag === 'svg' && /^(arrow|polygon|star)$/.test(styles.data.shape ?? '') ? styles.data.shape : null
  const vectorSvg = node.tag === 'svg'
  const hasFill = !isTransparent(c['background-color']) || (c['background-image'] && c['background-image'] !== 'none')
  const fills = readFills(inline, c)
  const hasColor = !isTransparent(c['background-color'])
  const bgColorRaw = inline['background-color'] ?? (inline.background && !/gradient|url\(/.test(inline.background) ? inline.background : undefined)
  /** Writes the fill layers over the colour (each layer keeps its own tokens). */
  const writeFills = (list: Fill[], color: string | null = bgColorRaw ?? (hasColor ? c['background-color'] : null)) => set(fillsChanges(list, color))
  const borderW = ['top', 'right', 'bottom', 'left'].map((s) => num(c[`border-${s}-width`]))
  const hasBorder = borderW.some((w) => w > 0) && c['border-top-style'] !== 'none'
  const borderColorRaw = inline['border-color'] ?? (inline.border ? splitTop(inline.border).find((p) => /^(#|rgb|hsl|var\()/.test(p)) : undefined)
  const sidesDiffer = borderW.some((w) => w !== borderW[0])
  const showSides = perSide || sidesDiffer
  /** Stroke as longhands (width per side, style, colour), built per layer so each keeps its other parts. */
  const setBorderPart = (part: { width?: number; side?: number; style?: string; color?: string }) =>
    setPer((st) => {
      const cs = st.computed
      const w = ['top', 'right', 'bottom', 'left'].map((x) => num(cs[`border-${x}-width`]))
      const widths = part.width === undefined ? w : part.side === undefined ? w.map(() => part.width!) : w.map((x, k) => (k === part.side ? part.width! : x))
      const [t, r, b, l] = widths.map((x) => `${r1(x)}px`)
      const style = part.style ?? (cs['border-top-style'] === 'none' ? 'solid' : cs['border-top-style'])
      const colorRaw = st.inline['border-color'] ?? (st.inline.border ? splitTop(st.inline.border).find((p) => /^(#|rgb|hsl|var\()/.test(p)) : undefined)
      const color = part.color ?? colorRaw ?? cs['border-top-color']
      if (widths.every((x) => x === 0)) return BORDER_CLEAR
      return { ...BORDER_CLEAR, 'border-width': t === b && r === l ? (t === r ? t : `${t} ${r}`) : `${t} ${r} ${b} ${l}`, 'border-style': style, 'border-color': color }
    })
  const hasOutline = c['outline-style'] !== 'none' && num(c['outline-width']) > 0
  const shadows = parseShadows(inline['box-shadow'] ?? c['box-shadow'])
  const setShadows = (list: Shadow[]) => set({ 'box-shadow': list.length ? list.map(shadowCss).join(', ') : null })
  const filter = parseFilter(inline.filter ?? c.filter)
  const blurOf = (v: string) => num(/blur\(([^)]*)\)/.exec(v)?.[1])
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
  const setCorner = (i: number, v: string | null) => setPer((st) => cornerChanges(st.inline, st.computed, i, v))
  const setRadius = (v: string | null) => set({ 'border-radius': v, ...Object.fromEntries(CORNERS.map((k) => [`border-${k}-radius`, null])) })
  const rotation = num(c.rotate === 'none' ? '0' : c.rotate)
  // ----- aspect ratio, flip, min / max -----
  const ratioLocked = !!inline['aspect-ratio'] && inline['aspect-ratio'] !== 'auto'
  const scaleParts = (c.scale && c.scale !== 'none' ? c.scale : '1 1').split(/\s+/).map(num)
  const flipX = scaleParts[0] < 0
  const flipY = (scaleParts[1] ?? scaleParts[0]) < 0
  const setFlip = (fx: boolean, fy: boolean) => {
    const sx = Math.abs(scaleParts[0] || 1) * (fx ? -1 : 1)
    const sy = Math.abs((scaleParts[1] ?? scaleParts[0]) || 1) * (fy ? -1 : 1)
    set({ scale: sx === 1 && sy === 1 ? null : `${sx} ${sy}` })
  }
  const showMinMax = minMax || ['min-width', 'max-width', 'min-height', 'max-height'].some((k) => inline[k])
  // ----- constraints (absolute layers) -----
  const pw = pr?.width ?? 0
  const ph = pr?.height ?? 0
  const hasIn = (k: string) => inline[k] !== undefined && inline[k] !== 'auto'
  const hCon: HConstraint = /%/.test(inline.left ?? '') && /%/.test(inline.width ?? '') ? 'scale' : /calc\(50%/.test(inline.left ?? '') ? 'center' : hasIn('left') && hasIn('right') ? 'both' : hasIn('right') && !hasIn('left') ? 'right' : 'left'
  const vCon: VConstraint = /%/.test(inline.top ?? '') && /%/.test(inline.height ?? '') ? 'scale' : /calc\(50%/.test(inline.top ?? '') ? 'center' : hasIn('top') && hasIn('bottom') ? 'both' : hasIn('bottom') && !hasIn('top') ? 'bottom' : 'top'
  const pct = (v: number, of: number) => `${r1(of ? (v / of) * 100 : 0)}%`
  /** calc(50% + 12px) / calc(50% - 12px): the offset from the parent's centre */
  const fromCentre = (v: number) => `calc(50% ${v < 0 ? '-' : '+'} ${r1(Math.abs(v))}px)`
  const setH = (k: HConstraint) => {
    const w = rect.width
    const base = { left: null, right: null } as Changes
    if (k === 'left') set({ ...base, left: `${r1(x)}px`, width: `${r1(w)}px` })
    else if (k === 'right') set({ ...base, right: `${r1(pw - x - w)}px`, width: `${r1(w)}px` })
    else if (k === 'both') set({ ...base, left: `${r1(x)}px`, right: `${r1(pw - x - w)}px`, width: null })
    else if (k === 'center') set({ ...base, left: fromCentre(x - pw / 2), width: `${r1(w)}px` })
    else set({ ...base, left: pct(x, pw), width: pct(w, pw) })
  }
  const setV = (k: VConstraint) => {
    const h = rect.height
    const base = { top: null, bottom: null } as Changes
    if (k === 'top') set({ ...base, top: `${r1(y)}px`, height: `${r1(h)}px` })
    else if (k === 'bottom') set({ ...base, bottom: `${r1(ph - y - h)}px`, height: `${r1(h)}px` })
    else if (k === 'both') set({ ...base, top: `${r1(y)}px`, bottom: `${r1(ph - y - h)}px`, height: null })
    else if (k === 'center') set({ ...base, top: fromCentre(y - ph / 2), height: `${r1(h)}px` })
    else set({ ...base, top: pct(y, ph), height: pct(h, ph) })
  }
  // ----- text overflow -----
  const clampN = num(c['-webkit-line-clamp'])
  const truncation = clampN > 0 && clampN !== 1 ? `clamp-${clampN}` : c['text-overflow'] === 'ellipsis' || clampN === 1 ? 'ellipsis' : 'none'
  const truncateChanges = (v: string): Changes => {
    // A line clamp needs display: -webkit-box; undoing it brings back flex when the layer still has flex settings.
    const wasFlex = ['align-items', 'justify-content', 'gap', 'flex-direction', 'flex-wrap'].some((k) => inline[k])
    const clear = { 'text-overflow': null, 'white-space': null, overflow: null, '-webkit-line-clamp': null, '-webkit-box-orient': null, display: inline.display === '-webkit-box' ? (wasFlex ? 'flex' : null) : inline.display ?? null }
    if (v === 'ellipsis') return { ...clear, 'text-overflow': 'ellipsis', 'white-space': 'nowrap', overflow: 'hidden' }
    if (v.startsWith('clamp-')) return { ...clear, display: '-webkit-box', '-webkit-line-clamp': v.slice(6), '-webkit-box-orient': 'vertical', overflow: 'hidden' }
    return clear
  }
  const attrs = styles.attrs ?? {}
  // Elements whose tag carries behaviour of its own (or that hold no children) keep their tag.
  const canRetag = !/^(img|input|textarea|select|svg|canvas|video|iframe|br|hr|body|html)$/.test(node.tag) && !node.instance
  const hasText = styles.isText
  const canShader = !styles.isText && !/^(canvas|img|svg|input|video)$/.test(node.tag)

  return (
    <CreateTokenCtx.Provider value={props.onCreateToken}>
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
      {count > 1 && (node.tag === 'svg' || node.vectorPart || !!styles.data.shape) && <BooleanSection />}

      {node.vectorPart ? (
        <>
          {node.vectorEditable && count === 1 && (
            <Section title="Points">
              <PointsControl onEditPoints={props.onEditPoints} />
            </Section>
          )}
          {styles.vector && <VectorPaintSection parts={styles.vector} tokens={tokens} onStyles={props.onStylesAt} onOps={props.onOps} svg={vectorRoot(node.selector)} nonScaling={false} />}
          <Section title="Layer">
            <div className="grid2">
              <Num label={<Icon name="opacity" size={12} />} title="Opacity" mixed={mx('opacity')} value={r1(num(c.opacity) * 100)} unit="%" min={0} max={100} onCommit={(v) => set({ opacity: v === null || num(v) >= 100 ? null : String(num(v) / 100) })} />
            </div>
          </Section>
          {exportSection(false)}
        </>
      ) : (
      <>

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
        <div className="size-tools">
          <button
            className={`icon-btn${ratioLocked ? ' on' : ''}`}
            title={ratioLocked ? `Aspect ratio ${inline['aspect-ratio'] ?? c['aspect-ratio']} (click to unlock)` : 'Lock aspect ratio (height follows width)'}
            aria-pressed={ratioLocked}
            onClick={() =>
              ratioLocked
                ? set({ 'aspect-ratio': null, height: `${r1(rect.height)}px` })
                : set({ 'aspect-ratio': `${r1(rect.width)} / ${r1(rect.height)}`, height: null })
            }
          >
            <Icon name={ratioLocked ? 'lock' : 'unlock'} size={13} />
          </button>
          <button className={`icon-btn${flipX ? ' on' : ''}`} title="Flip horizontally" onClick={() => setFlip(!flipX, flipY)}>
            <span className="flip-glyph">⇋</span>
          </button>
          <button className={`icon-btn${flipY ? ' on' : ''}`} title="Flip vertically" onClick={() => setFlip(flipX, !flipY)}>
            <span className="flip-glyph rot">⇋</span>
          </button>
          <button className={`btn ghost text-btn${showMinMax ? ' on' : ''}`} onClick={() => setMinMax(!showMinMax)} title="Minimum and maximum width / height">
            Min / max
          </button>
        </div>
        {showMinMax && (
          <div className="grid2">
            {(['min-width', 'max-width', 'min-height', 'max-height'] as const).map((k) => (
              <Num
                key={k}
                label={k.replace('-width', ' W').replace('-height', ' H').replace('min', 'Min').replace('max', 'Max')}
                title={k}
                raw={inline[k]}
                value={/px$/.test(c[k]) ? num(c[k]) : 0}
                min={0}
                mixed={mx(k)}
                tokens={tokens}
                onCommit={(v) => set({ [k]: v && num(v) === 0 && !/var\(/.test(v) ? null : v })}
              />
            ))}
          </div>
        )}
        <div className="sub-label">Padding</div>
        <div className="grid2">
          <Num label={<Icon name="padLeft" size={12} />} title="Padding left" mixed={mx('padding-left')} raw={pad[3].raw} value={pad[3].value} min={0} tokens={tokens} onCommit={(v) => setPad(3, v)} />
          <Num label={<Icon name="padTop" size={12} />} title="Padding top" mixed={mx('padding-top')} raw={pad[0].raw} value={pad[0].value} min={0} tokens={tokens} onCommit={(v) => setPad(0, v)} />
          <Num label={<Icon name="padRight" size={12} />} title="Padding right" mixed={mx('padding-right')} raw={pad[1].raw} value={pad[1].value} min={0} tokens={tokens} onCommit={(v) => setPad(1, v)} />
          <Num label={<Icon name="padBottom" size={12} />} title="Padding bottom" mixed={mx('padding-bottom')} raw={pad[2].raw} value={pad[2].value} min={0} tokens={tokens} onCommit={(v) => setPad(2, v)} />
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
              mixed={mx('row-gap', 'column-gap')}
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

      {absolute && count === 1 && (
        <Section title="Constraints">
          <div className="proto-row">
            <span className="field-label">Horizontal</span>
            <Select<HConstraint> className="full" value={hCon} onChange={setH} options={(Object.keys(H_LABEL) as HConstraint[]).map((k) => ({ value: k, label: H_LABEL[k] }))} />
          </div>
          <div className="proto-row">
            <span className="field-label">Vertical</span>
            <Select<VConstraint> className="full" value={vCon} onChange={setV} options={(Object.keys(V_LABEL) as VConstraint[]).map((k) => ({ value: k, label: V_LABEL[k] }))} />
          </div>
          <div className="grid2">
            <Num label="Z" title="Stacking order (z-index)" value={num(c['z-index'] === 'auto' ? '0' : c['z-index'])} unit="" step={1} onCommit={(v) => set({ 'z-index': v === null || num(v) === 0 ? null : String(Math.round(num(v))) })} />
          </div>
          <div className="hint wrap">How the layer follows its parent when the parent changes size.</div>
        </Section>
      )}

      {/* An SVG's drawing isn't rounded by a corner radius: only shown when it has a background or a border, which the radius does round. */}
      {(!vectorSvg || hasFill || hasBorder) && (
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
      )}

      <Section title="Blending">
        <div className="grid2">
          <Num label={<Icon name="opacity" size={12} />} title="Opacity" mixed={mx('opacity')} value={r1(num(c.opacity) * 100)} unit="%" min={0} max={100} onCommit={(v) => set({ opacity: v === null || num(v) >= 100 ? null : String(num(v) / 100) })} />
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
            <Num label={<Icon name="fontSize" size={12} />} title="Font size" mixed={mx('font-size')} raw={inline['font-size']} value={num(c['font-size'])} min={1} tokens={tokens} onCommit={(v) => set({ 'font-size': v })} />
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
          <ColorField raw={inline.color} computed={c.color} mixed={mx('color')} tokens={tokens} onCommit={(v) => set({ color: v })} />
          <div className="text-style-row">
            <div className="seg">
              <button className={c['font-style'] === 'italic' ? 'on' : ''} title="Italic" onClick={() => set({ 'font-style': c['font-style'] === 'italic' ? null : 'italic' })}>
                <i>I</i>
              </button>
              <button className={/underline/.test(c['text-decoration-line']) ? 'on' : ''} title="Underline" onClick={() => set({ 'text-decoration': /underline/.test(c['text-decoration-line']) ? null : 'underline', 'text-decoration-line': null })}>
                <u>U</u>
              </button>
              <button className={/line-through/.test(c['text-decoration-line']) ? 'on' : ''} title="Strikethrough" onClick={() => set({ 'text-decoration': /line-through/.test(c['text-decoration-line']) ? null : 'line-through', 'text-decoration-line': null })}>
                <s>S</s>
              </button>
            </div>
            <div className="seg">
              {([['none', 'Aa', 'As typed'], ['uppercase', 'AA', 'Uppercase'], ['lowercase', 'aa', 'Lowercase'], ['capitalize', 'Ab', 'Capitalize']] as const).map(([v, l, t]) => (
                <button key={v} className={(c['text-transform'] || 'none') === v ? 'on' : ''} title={t} onClick={() => set({ 'text-transform': v === 'none' ? null : v })}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <div className="grid2">
            <Select<string>
              value={truncation}
              title="When the text doesn't fit"
              onChange={(v) => set(truncateChanges(v))}
              options={[
                { value: 'none', label: 'Show all' },
                { value: 'ellipsis', label: 'Truncate', hint: '1 line…' },
                ...[2, 3, 4, 5].map((n) => ({ value: `clamp-${n}`, label: `${n} lines`, hint: 'then …' }))
              ]}
            />
            <Check checked={c['white-space'] === 'nowrap'} label="No wrap" onChange={(on) => set({ 'white-space': on ? 'nowrap' : null })} />
          </div>
          {props.editingText && (
            <div className="text-format" onMouseDown={(e) => e.preventDefault()}>
              <span className="sub-label">Selected text</span>
              <div className="seg">
                <button title="Bold (⌘B)" onClick={() => props.onFormat('bold')}><b>B</b></button>
                <button title="Italic (⌘I)" onClick={() => props.onFormat('italic')}><i>I</i></button>
                <button title="Underline (⌘U)" onClick={() => props.onFormat('underline')}><u>U</u></button>
                <button title="Strikethrough (⇧⌘X)" onClick={() => props.onFormat('strikeThrough')}><s>S</s></button>
              </div>
              <ColorPicker hex={toHex(c.color)} alpha={100} onChange={(h) => props.onFormat('foreColor', h)} />
            </div>
          )}
        </Section>
      )}

      {styles.data.shader !== undefined && node.tag === 'canvas' && (
        <ShaderSection data={styles.data} onAttr={props.onAttrLive} onRemove={() => props.onRemoveShader(node.selector)} />
      )}

      {svgShape && (
        <ShapeSection kind={svgShape} data={styles.data} inline={inline} computed={c} tokens={tokens} onStyle={set} onAttr={props.onAttrLive} />
      )}

      {/* An icon (a 24-unit drawing, as the icon sets make them) can be swapped for another. */}
      {vectorSvg && !svgShape && count === 1 && styles.vector && /^0[\s,]+0[\s,]+24[\s,]+24$/.test(styles.svg?.viewBox ?? '') && (
        <Section title="Icon">
          <SwapIcon
            parts={styles.vector}
            onSwap={(name, svg) => {
              const inner = svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>'))
              const ops: EditOp[] = [{ kind: 'text', selector: node.selector, html: inner }]
              // An icon still named after its icon takes the new icon's name.
              if (/^[a-z0-9]+(-[a-z0-9]+)*$/.test(node.name)) ops.push({ kind: 'attr', selector: node.selector, name: 'layer-name', value: name })
              props.onOps(ops)
            }}
          />
        </Section>
      )}

      {/* An SVG with one shape edits that shape's points (e.g. a path drawn with the pen). */}
      {vectorSvg && node.vectorEditable && count === 1 && styles.data.shape !== 'arrow' && (
        <Section title="Points">
          <PointsControl onEditPoints={props.onEditPoints} />
        </Section>
      )}

      {vectorSvg && styles.vector && styles.data.shape !== 'arrow' && (
        <VectorPaintSection parts={styles.vector} tokens={tokens} onStyles={props.onStylesAt} onOps={props.onOps} svg={node.selector} nonScaling={!!svgShape} />
      )}

      {vectorSvg && !svgShape && count === 1 && styles.svg && <ViewBoxSection info={styles.svg} onAttr={(n, v) => props.onAttrLive(n, v)} />}

      {/* On an SVG, the CSS background and border are kept apart from the shapes' fill and stroke. */}
      {(!vectorSvg || hasFill || !!styles.shaderChild) && <Section
        title={vectorSvg ? 'Background' : 'Fill'}
        open={!!hasFill || !!styles.shaderChild}
        onAdd={() => set({ 'background-color': '#ffffff' })}
        onRemove={() => {
          if (hasFill) set({ background: null, 'background-color': null, 'background-image': null, 'background-size': null, 'background-position': null, 'background-repeat': null })
          if (styles.shaderChild) props.onRemoveShader(styles.shaderChild)
        }}
      >
        {fills.map((f, i) => (
          <FillRow
            key={i}
            fill={f}
            open={openFill === i}
            onToggle={() => setOpenFill(openFill === i ? null : i)}
            onRemove={() => {
              setOpenFill(null)
              writeFills(fills.filter((_, k) => k !== i))
            }}
          >
            {f.type === 'gradient' ? (
              <GradientEditor fill={f} tokens={tokens} onChange={(g) => writeFills(fills.map((x, k) => (k === i ? g : x)))} />
            ) : (
              <ImageFillEditor fill={f} onPick={pickImage} onChange={(im) => writeFills(fills.map((x, k) => (k === i ? im : x)))} />
            )}
          </FillRow>
        ))}
        {hasColor && (
          <ColorField
            raw={bgColorRaw}
            computed={c['background-color']}
            mixed={mx('background-color')}
            tokens={tokens}
            onCommit={(v) => set({ background: null, ...fillsChanges(fills, v) })}
            onRemove={fills.length ? () => writeFills(fills, null) : undefined}
          />
        )}
        <div className="fill-actions">
          {!hasColor && (
            <button className="btn ghost text-btn" onClick={() => writeFills(fills, '#ffffff')}>
              <Icon name="plus" size={12} /> Colour
            </button>
          )}
          <button
            className="btn ghost text-btn"
            title="Add a gradient on top"
            onClick={() => {
              setOpenFill(0)
              writeFills([{ ...DEFAULT_GRADIENT, stops: [{ color: toHex(c['background-color'] && hasColor ? c['background-color'] : '#ffffff'), at: 0 }, { color: '#000000', at: 100 }] }, ...fills])
            }}
          >
            <Icon name="plus" size={12} /> Gradient
          </button>
          <button
            className="btn ghost text-btn"
            title="Add an image on top"
            onClick={async () => {
              const url = await pickImage()
              if (!url) return
              setOpenFill(0)
              writeFills([{ type: 'image', url, fit: 'cover', position: 'center' }, ...fills])
            }}
          >
            <Icon name="plus" size={12} /> Image
          </button>
        </div>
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
      </Section>}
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

      {(!vectorSvg || hasBorder) && <Section
        title={vectorSvg ? 'Border' : 'Stroke'}
        open={hasBorder}
        onAdd={() => setPer(() => ({ ...BORDER_CLEAR, 'border-width': '1px', 'border-style': 'solid', 'border-color': '#000000' }))}
        onRemove={() => setPer(() => BORDER_CLEAR)}
      >
        <ColorField raw={borderColorRaw} computed={c['border-top-color']} mixed={mx('border-top-color')} tokens={tokens} onCommit={(v) => setBorderPart({ color: v })} />
        <div className={`stroke-row${showSides ? ' split' : ''}`}>
          {showSides ? (
            <div className="grid2 corners">
              {(['top', 'right', 'bottom', 'left'] as const).map((side, i) => (
                <Num
                  key={side}
                  label={<Icon name={(['padTop', 'padRight', 'padBottom', 'padLeft'] as const)[i]} size={12} />}
                  title={`${cap(side)} width`}
                  value={borderW[i]}
                  min={0}
                  mixed={mx(`border-${side}-width`)}
                  onCommit={(v) => setBorderPart({ side: i, width: num(v) })}
                />
              ))}
            </div>
          ) : (
            <>
              <Num label={<Icon name="strokeWidth" size={12} />} title="Width" value={Math.max(...borderW)} min={0} mixed={mx('border-top-width')} onCommit={(v) => setBorderPart({ width: num(v) })} />
              <Select
                value={c['border-top-style'] === 'none' ? 'solid' : c['border-top-style']}
                onChange={(style) => setBorderPart({ style })}
                options={['solid', 'dashed', 'dotted', 'double'].map((v) => ({
                  value: v,
                  label: (
                    <span className="stroke-style">
                      <span className="stroke-sample" style={{ borderTopStyle: v as 'solid' }} />
                      {cap(v)}
                    </span>
                  )
                }))}
              />
            </>
          )}
          <button
            className={`icon-btn corner-toggle${showSides ? ' on' : ''}`}
            title={showSides ? 'Same width on every side' : 'Width per side'}
            aria-pressed={showSides}
            onClick={() => {
              if (showSides) {
                setPerSide(false)
                if (sidesDiffer) setBorderPart({ width: Math.max(...borderW) })
              } else setPerSide(true)
            }}
          >
            <Icon name="padTop" size={14} />
          </button>
        </div>
      </Section>}

      <Section
        title="Shadows"
        open={shadows.length > 0}
        onAdd={() => setShadows([{ inset: false, x: 0, y: 4, blur: 12, spread: 0, color: 'rgba(0, 0, 0, 0.15)' }])}
        onRemove={() => setShadows([])}
      >
        <ShadowList shadows={shadows} tokens={tokens} onChange={setShadows} />
        <button className="btn ghost text-btn" onClick={() => setShadows([...shadows, { inset: false, x: 0, y: 8, blur: 24, spread: 0, color: 'rgba(0, 0, 0, 0.12)' }])}>
          <Icon name="plus" size={12} /> Shadow
        </button>
      </Section>

      <Section
        title="Filters"
        open={Object.keys(filter.values).length > 0 || bgBlur > 0}
        onAdd={() => set({ filter: 'blur(4px)' })}
        onRemove={() => set({ filter: null, 'backdrop-filter': null })}
      >
        <div className="grid2">
          {FILTERS.map((f) => (
            <Num
              key={f.fn}
              label={f.label}
              title={f.fn}
              value={filter.values[f.fn] ?? f.none}
              unit=""
              min={0}
              max={f.max}
              mixed={mx('filter')}
              onCommit={(v) => set({ filter: filterCss({ ...filter.values, [f.fn]: v === null ? f.none : num(v) }, filter.other) })}
            />
          ))}
          <Num label="BG" title="Background blur" value={bgBlur} min={0} onCommit={(v) => set({ 'backdrop-filter': num(v) > 0 ? `blur(${num(v)}px)` : null })} />
        </div>
      </Section>

      {node.tag === 'img' && count === 1 && (
        <Section title="Image">
          <div className="image-src-row">
            <TextField value={attrs.src ?? ''} placeholder="Image URL or path" onCommit={(v) => onAttr('src', v || null)} />
            <button
              className="btn ghost text-btn"
              onClick={async () => {
                const url = await pickImage()
                if (url) onAttr('src', url)
              }}
            >
              Choose…
            </button>
          </div>
          <div className="proto-row">
            <span className="field-label">Alt text</span>
            <TextField value={attrs.alt ?? ''} placeholder="Describe the image" onCommit={(v) => onAttr('alt', v || null)} />
          </div>
          <div className="grid2">
            <Select<string>
              title="How the image fills its box (object-fit)"
              value={c['object-fit'] || 'fill'}
              onChange={(v) => set({ 'object-fit': v === 'fill' ? null : v })}
              options={[
                { value: 'cover', label: 'Fill (crop)' },
                { value: 'contain', label: 'Fit' },
                { value: 'fill', label: 'Stretch' },
                { value: 'none', label: 'Original size' },
                { value: 'scale-down', label: 'Shrink to fit' }
              ]}
            />
            <Select<string>
              title="Which part stays visible when cropped (object-position)"
              value={OBJECT_POS.includes(inline['object-position'] ?? '') ? inline['object-position'] : '50% 50%'}
              onChange={(v) => set({ 'object-position': v === '50% 50%' ? null : v })}
              options={OBJECT_POS.map((v) => ({ value: v, label: OBJECT_POS_LABEL[v] }))}
            />
          </div>
        </Section>
      )}

      {count === 1 && (
        <Section title="Element">
          {canRetag && (
            <div className="proto-row">
              <span className="field-label">Tag</span>
              <Select<string>
                className="full"
                title="The HTML element this layer is written as"
                value={node.tag}
                onChange={(t) => t !== node.tag && props.onRetag(t)}
                options={(TAGS.includes(node.tag) ? TAGS : [node.tag, ...TAGS]).map((t) => ({ value: t, label: `<${t}>` }))}
              />
            </div>
          )}
          {node.tag === 'a' && (
            <>
              <div className="proto-row">
                <span className="field-label">Link</span>
                <TextField value={attrs.href ?? ''} placeholder="https://…" onCommit={(v) => onAttr('href', v || null)} />
              </div>
              <Check
                checked={attrs.target === '_blank'}
                label="Open in a new tab"
                onChange={(on) => props.onAttrs(on ? { target: '_blank', rel: 'noopener' } : { target: null, rel: null })}
              />
            </>
          )}
          {node.tag === 'input' && (
            <>
              <div className="proto-row">
                <span className="field-label">Type</span>
                <Select<string>
                  className="full"
                  value={attrs.type || 'text'}
                  onChange={(v) => onAttr('type', v === 'text' ? null : v)}
                  options={(INPUT_TYPES.includes(attrs.type || 'text') ? INPUT_TYPES : [attrs.type, ...INPUT_TYPES]).map((t) => ({ value: t, label: t }))}
                />
              </div>
              <div className="proto-row">
                <span className="field-label">Placeholder</span>
                <TextField value={attrs.placeholder ?? ''} placeholder="Shown while empty" onCommit={(v) => onAttr('placeholder', v || null)} />
              </div>
            </>
          )}
          <div className="proto-row">
            <span className="field-label">Tooltip</span>
            <TextField value={attrs.title ?? ''} placeholder="title attribute" onCommit={(v) => onAttr('title', v || null)} />
          </div>
          <div className="proto-row">
            <span className="field-label">Label</span>
            <TextField value={attrs['aria-label'] ?? ''} placeholder="For screen readers" onCommit={(v) => onAttr('aria-label', v || null)} />
          </div>
          <div className="proto-row">
            <span className="field-label">Cursor</span>
            <Select<string>
              className="full"
              value={CURSORS.includes(c.cursor) ? c.cursor : 'auto'}
              onChange={(v) => set({ cursor: v === 'auto' ? null : v })}
              options={CURSORS.map((v) => ({ value: v, label: v }))}
            />
          </div>
          <Check checked={c['user-select'] === 'none'} label="Text can't be selected" onChange={(on) => set({ 'user-select': on ? 'none' : null })} />
        </Section>
      )}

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
      </>
      )}
    </aside>
    </CreateTokenCtx.Provider>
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
