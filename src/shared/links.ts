/** Outside links shown in the app and its menus. */
export const REPO_URL = 'https://github.com/konpeeyush/shifty'
export const RELEASES_URL = `${REPO_URL}/releases`
export const COFFEE_URL = 'https://buymeacoffee.com/konpeeyush'

/** Menu toggles and enablement the renderer reports to the app menu. */
export type MenuState = {
  /** A project is open and the canvas is showing (not Home, not Design). */
  canvas: boolean
  project: boolean
  leftSidebar: boolean
  agentPanel: boolean
  rulers: boolean
  grids: boolean
  links: boolean
  /** Shader fills animate (View → Animated Fills) */
  animate: boolean
  history: boolean
  tool: string
}
