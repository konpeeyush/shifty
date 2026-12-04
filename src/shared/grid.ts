import type { LayoutGrid } from './types'

/** Defaults for a new layout grid (Figma's 12-column grid). */
export const DEFAULT_GRID: LayoutGrid = { columns: 12, gutter: 24, margin: 80, rows: 0, rowGutter: 0 }

/** Reads `columns: 12; gutter: 24; margin: 80; rows: 0; row-gutter: 0` (missing keys are 0). */
export function parseLayoutGrid(content: string | null | undefined): LayoutGrid | undefined {
  if (!content) return undefined
  const get = (key: string) => {
    const m = new RegExp(`(?:^|;)\\s*${key}\\s*:\\s*([\\d.]+)`, 'i').exec(content)
    return m ? Math.max(0, Number(m[1])) : 0
  }
  const grid = { columns: Math.round(get('columns')), gutter: get('gutter'), margin: get('margin'), rows: Math.round(get('rows')), rowGutter: get('row-gutter') }
  return grid.columns || grid.rows ? grid : undefined
}

export const formatLayoutGrid = (g: LayoutGrid) =>
  `columns: ${g.columns}; gutter: ${g.gutter}; margin: ${g.margin}; rows: ${g.rows}; row-gutter: ${g.rowGutter}`

/** Column and row edges of a grid in a frame of the given size (frame-local px). */
export function gridLines(g: LayoutGrid, width: number, height: number) {
  const span = (count: number, size: number, gutter: number, margin: number) => {
    if (count <= 0) return [] as [number, number][]
    const cell = (size - margin * 2 - gutter * (count - 1)) / count
    if (cell <= 0) return []
    return Array.from({ length: count }, (_, i) => [margin + i * (cell + gutter), margin + i * (cell + gutter) + cell] as [number, number])
  }
  return { columns: span(g.columns, width, g.gutter, g.margin), rows: span(g.rows, height, g.rowGutter, g.margin) }
}
