import { useEffect, useRef, useState } from 'react'
import { FRAME_PRESETS, type FramePreset } from '../shared/types'
import { Icon } from './icons'

export type Tool = 'move' | 'hand' | 'frame' | 'rect' | 'text'

interface Props {
  tool: Tool
  onTool: (t: Tool) => void
  preset: FramePreset
  onPreset: (p: FramePreset) => void
  onImage: () => void
}

export function Toolbar({ tool, onTool, preset, onPreset, onImage }: Props) {
  const [menu, setMenu] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menu) return
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setMenu(false)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [menu])

  const btn = (t: Tool, label: string, key: string) => (
    <button
      className={`tool${tool === t ? ' active' : ''}`}
      onClick={() => onTool(t)}
      title={`${label} (${key})`}
      aria-pressed={tool === t}
    >
      <Icon name={t === 'rect' ? 'rectTool' : t === 'text' ? 'textTool' : t} size={18} />
    </button>
  )

  return (
    <div className="toolbar" ref={ref}>
      {btn('move', 'Move', 'V')}
      {btn('hand', 'Hand tool', 'H · hold Space')}
      <div className="tool-group">
        {btn('frame', `Frame — ${preset.name} ${preset.width}×${preset.height}`, 'F')}
        <button className="tool caret" onClick={() => setMenu((m) => !m)} title="Frame size">
          <Icon name="caret" size={12} strokeWidth={2} />
        </button>
        {menu && (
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
                setMenu(false)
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
      {btn('rect', 'Rectangle', 'R')}
      {btn('text', 'Text', 'T')}
      <button className="tool" onClick={onImage} title="Image (⇧⌘K) — also drop or paste images">
        <Icon name="imageTool" size={18} />
      </button>
    </div>
  )
}
