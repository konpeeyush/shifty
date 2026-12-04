import { SHADER_PRESET_DEFS } from './shaderPresets'

/** Shader fill presets for the UI (drawn by assets/shifty-shaders.js, see src/runtime/shaders.ts). */
export interface ShaderPreset {
  id: string
  name: string
  colors: string[]
}

export const SHADER_PRESETS: ShaderPreset[] = SHADER_PRESET_DEFS.map((p) => ({ id: p.id, name: p.name, colors: p.colors }))

export const SHADER_SCRIPT = 'assets/shifty-shaders.js'

/** The <canvas> that draws a shader behind its parent's content. */
export function shaderCanvas(p: ShaderPreset): string {
  return (
    `<canvas layer-name="${p.name}" data-shader="${p.id}" data-colors="${p.colors.join(', ')}" data-speed="1" ` +
    `style="position: absolute; inset: 0; width: 100%; height: 100%; z-index: -1; pointer-events: none; border-radius: inherit;"></canvas>`
  )
}
