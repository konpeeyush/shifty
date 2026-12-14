import { useEffect, useRef, useState } from 'react'
import { FRAME_PRESETS, type FramePreset } from '../shared/types'
import { Icon, type IconName } from './icons'
import { SHAPES, type ShapeKind } from '../shared/shapes'

export type Tool = 'move' | 'scale' | 'hand' | 'frame' | ShapeKind | 'pen' | 'pencil' | 'text' | 'comment'
/** Tools that draw something by dragging (a click drops a default size). */
export const DRAW_TOOLS: Tool[] = ['rect', 'ellipse', 'line', 'arrow', 'polygon', 'star', 'text']
export const isShapeTool = (t: Tool): t is ShapeKind => SHAPES.some((s) => s.kind === t)
const TOOL_ICON: Partial<Record<Tool, IconName>> = {
  scale: 'scaleTool',
  rect: 'rectTool',
  ellipse: 'ellipseTool',
  line: 'lineTool',
  arrow: 'arrowTool',
  polygon: 'polygonTool',
  star: 'starTool',
  pen: 'penTool',
  pencil: 'pencilTool',
  text: 'textTool'
}

interface Props {
  tool: Tool
  onTool: (t: Tool) => void
  preset: FramePreset
  onPreset: (p: FramePreset) => void
  onImage: () => void
  /** Open comments (badge on the Comment tool) */
  openComments: number
}

export function Toolbar({ tool, onTool, preset, onPreset, onImage, openComments }: Props) {
  const [menu, setMenu] = useState<'move' | 'frame' | 'shape' | 'pen' | null>(null)
  /** What the first button does: Move, or Scale (the last one picked) */
  const [pointerTool, setPointerTool] = useState<'move' | 'scale'>('move')
  /** The shape the shape button draws: the last one picked */
  const [shape, setShape] = useState<ShapeKind>('rect')
  /** What the pen button does: Pen, or Pencil (the last one picked) */
  const [penTool, setPenTool] = useState<'pen' | 'pencil'>('pen')
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (isShapeTool(tool)) setShape(tool)
    if (tool === 'move' || tool === 'scale') setPointerTool(tool)
    if (tool === 'pen' || tool === 'pencil') setPenTool(tool)
  }, [tool])

  useEffect(() => {
    if (!menu) return
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setMenu(null)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [menu])

  const btn = (t: Tool, label: string, key: string) => (
    <button
      className={`tool${tool === t ? ' active' : ''}`}
      onClick={() => onTool(t)}
      title={key ? `${label} (${key})` : label}
      aria-pressed={tool === t}
    >
      <Icon name={TOOL_ICON[t] ?? (t as IconName)} size={18} />
      {t === 'comment' && openComments > 0 && <span className="tool-badge">{openComments > 99 ? '99+' : openComments}</span>}
    </button>
  )

  return (
    <div className="toolbar" ref={ref}>
      <div className="tool-group">
        {pointerTool === 'scale' ? btn('scale', 'Scale — resizes keeping the proportions', 'K') : btn('move', 'Move', 'V')}
        <button className="tool caret" onClick={() => setMenu((m) => (m === 'move' ? null : 'move'))} title="Move tools">
          <Icon name="caret" size={12} strokeWidth={2} />
        </button>
        {menu === 'move' && (
          <div className="menu toolbar-menu" role="menu">
            {([['move', 'Move', 'V'], ['scale', 'Scale', 'K']] as const).map(([t, label, key]) => (
              <button
                key={t}
                role="menuitemradio"
                aria-checked={pointerTool === t}
                className={`menu-item${pointerTool === t ? ' checked' : ''}`}
                onClick={() => {
                  onTool(t)
                  setMenu(null)
                }}
              >
                <span className="menu-icon-label">
                  <Icon name={t === 'move' ? 'move' : 'scaleTool'} size={14} />
                  {label}
                </span>
                <span className="dim">{key}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {btn('hand', 'Hand tool', 'H · hold Space')}
      <div className="tool-group">
        {btn('frame', `Frame — ${preset.name} ${preset.width}×${preset.height}`, 'F')}
        <button className="tool caret" onClick={() => setMenu((m) => (m === 'frame' ? null : 'frame'))} title="Frame size">
          <Icon name="caret" size={12} strokeWidth={2} />
        </button>
        {menu === 'frame' && (
        <div className="menu toolbar-menu" role="menu">
          <div className="menu-title">Frame size</div>
          {FRAME_PRESETS.map((p) => (
            <button
              key={p.name}
              role="menuitemradio"
              aria-checked={p.name === preset.name}
              className={`menu-item${p.name === preset.name ? ' checked' : ''}`}
              onClick={() => {
                onPreset(p)
                onTool('frame')
                setMenu(null)
              }}
            >
              <span>{p.name}</span>
              <span className="dim">
                {p.width}×{p.height}
              </span>
            </button>
          ))}
        </div>
        )}
      </div>
      <div className="tool-group">
        {btn(shape, SHAPES.find((s) => s.kind === shape)!.label, SHAPES.find((s) => s.kind === shape)!.key || 'drag to draw')}
        <button className="tool caret" onClick={() => setMenu((m) => (m === 'shape' ? null : 'shape'))} title="Shapes">
          <Icon name="caret" size={12} strokeWidth={2} />
        </button>
        {menu === 'shape' && (
          <div className="menu toolbar-menu" role="menu">
            <div className="menu-title">Shapes</div>
            {SHAPES.map((s) => (
              <button
                key={s.kind}
                role="menuitemradio"
                aria-checked={s.kind === shape}
                className={`menu-item${s.kind === shape ? ' checked' : ''}`}
                onClick={() => {
                  setShape(s.kind)
                  onTool(s.kind)
                  setMenu(null)
                }}
              >
                <span className="menu-icon-label">
                  <Icon name={TOOL_ICON[s.kind]!} size={14} />
                  {s.label}
                </span>
                <span className="dim">{s.key}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="tool-group">
        {penTool === 'pencil' ? btn('pencil', 'Pencil — draw freehand', '') : btn('pen', 'Pen — click for corners, drag for curves', 'P')}
        <button className="tool caret" onClick={() => setMenu((m) => (m === 'pen' ? null : 'pen'))} title="Pen tools">
          <Icon name="caret" size={12} strokeWidth={2} />
        </button>
        {menu === 'pen' && (
          <div className="menu toolbar-menu" role="menu">
            {([['pen', 'Pen', 'P'], ['pencil', 'Pencil', '']] as const).map(([t, label, key]) => (
              <button
                key={t}
                role="menuitemradio"
                aria-checked={penTool === t}
                className={`menu-item${penTool === t ? ' checked' : ''}`}
                onClick={() => {
                  onTool(t)
                  setMenu(null)
                }}
              >
                <span className="menu-icon-label">
                  <Icon name={TOOL_ICON[t]!} size={14} />
                  {label}
                </span>
                <span className="dim">{key}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {btn('text', 'Text', 'T')}
      <button className="tool" onClick={onImage} title="Image (⇧⌘K) — also drop or paste images">
        <Icon name="imageTool" size={18} />
      </button>
      <span className="tool-sep" />
      {btn('comment', 'Comment', 'C')}
    </div>
  )
}
