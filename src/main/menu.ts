import { app, Menu, shell, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import { COFFEE_URL, REPO_URL, type MenuState } from '../shared/links'

const isMac = process.platform === 'darwin'

/**
 * The app menu. Items send `menu:command` to the window; the renderer runs the same code as the
 * keyboard shortcut. Shortcuts the renderer already handles are only displayed (not registered)
 * on Windows/Linux, so a key press runs once; on macOS the renderer drops a menu command that
 * follows a key it already handled.
 */
let state: MenuState = {
  canvas: false,
  project: false,
  leftSidebar: true,
  agentPanel: true,
  rulers: false,
  grids: false,
  links: false,
  animate: true,
  history: false,
  tool: 'move'
}

export function buildMenu(getWin: () => BrowserWindow | null, checkForUpdates: () => void) {
  /** `byKey`: a shortcut fired it (not a click), so the renderer may have handled the key already. */
  const send = (id: string, byKey = false) => getWin()?.webContents.send('menu:command', id, byKey)

  /** An item the renderer runs. `key` is shown, and registered only when the renderer doesn't handle it. */
  const cmd = (id: string, label: string, key?: string, opts: Partial<MenuItemConstructorOptions> & { own?: boolean; needs?: 'canvas' | 'project' } = {}): MenuItemConstructorOptions => {
    const { own, needs = 'canvas', ...rest } = opts
    return {
      id,
      label,
      accelerator: key,
      registerAccelerator: own ?? false,
      enabled: needs === 'canvas' ? state.canvas : state.project,
      click: (_item, _win, e) => send(id, !!e.triggeredByAccelerator),
      ...rest
    }
  }
  const toggle = (id: string, label: string, key: string | undefined, on: boolean, needs: 'canvas' | 'project' = 'canvas') =>
    cmd(id, label, key, { type: 'checkbox', checked: on, needs })
  const tool = (id: string, label: string, key: string) => cmd(`tool:${id}`, label, key, { type: 'radio', checked: state.tool === id })
  const sep: MenuItemConstructorOptions = { type: 'separator' }

  const help: MenuItemConstructorOptions[] = [
    { label: "What's New in Shifty", click: () => send('whatsNew') },
    sep,
    { label: 'Star Shifty on GitHub', click: () => shell.openExternal(REPO_URL) },
    { label: 'Buy Me a Coffee', click: () => shell.openExternal(COFFEE_URL) },
    { label: 'Report an Issue', click: () => shell.openExternal(`${REPO_URL}/issues`) },
    ...(isMac ? [] : [sep, { label: 'Check for Updates', click: checkForUpdates }])
  ]

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { label: "What's New…", click: () => send('whatsNew') },
              { label: 'Check for Updates…', click: checkForUpdates },
              sep,
              { role: 'services' },
              sep,
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              sep,
              { role: 'quit' }
            ] as MenuItemConstructorOptions[]
          }
        ]
      : []),
    {
      label: 'File',
      submenu: [
        cmd('newProject', 'New Project…', 'CmdOrCtrl+N', { own: true, enabled: true }),
        cmd('openProject', 'Open…', 'CmdOrCtrl+O', { own: true, enabled: true }),
        cmd('openGitHub', 'Open from GitHub…', undefined, { own: true, enabled: true }),
        sep,
        cmd('export', 'Export…', 'Shift+CmdOrCtrl+E'),
        cmd('exportAll', 'Export All Frames…'),
        sep,
        cmd('closeProject', 'Close Project', undefined, { needs: 'project' }),
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    {
      // Undo/redo go to the renderer, which decides between canvas history and text fields.
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => getWin()?.webContents.send('menu:undo') },
        { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', click: () => getWin()?.webContents.send('menu:redo') },
        sep,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        sep,
        cmd('duplicate', 'Duplicate', 'CmdOrCtrl+D'),
        cmd('rename', 'Rename', 'CmdOrCtrl+R'),
        cmd('delete', 'Delete', 'Backspace'),
        sep,
        cmd('copyStyles', 'Copy Styles', 'Alt+CmdOrCtrl+C'),
        cmd('pasteStyles', 'Paste Styles', 'Alt+CmdOrCtrl+V')
      ]
    },
    {
      label: 'View',
      submenu: [
        toggle('leftSidebar', 'Left Sidebar', undefined, state.leftSidebar, 'project'),
        toggle('agentPanel', 'Agent Panel', undefined, state.agentPanel, 'project'),
        toggle('history', 'Version History', undefined, state.history, 'project'),
        sep,
        toggle('rulers', 'Rulers', 'Shift+R', state.rulers),
        toggle('grids', 'Layout Grids', isMac ? 'Ctrl+G' : 'Ctrl+Shift+4', state.grids),
        toggle('links', 'Prototype Links', 'Shift+P', state.links),
        toggle('animate', 'Animated Fills', undefined, state.animate, 'project'),
        sep,
        cmd('zoomIn', 'Zoom In', 'CmdOrCtrl+='),
        cmd('zoomOut', 'Zoom Out', 'CmdOrCtrl+-'),
        cmd('zoomFit', 'Zoom to Fit', 'CmdOrCtrl+0'),
        cmd('zoom100', 'Zoom to 100%', 'CmdOrCtrl+1'),
        sep,
        cmd('present', 'Present', 'Alt+CmdOrCtrl+Enter'),
        sep,
        { role: 'togglefullscreen' },
        sep,
        // ⌘R is Rename on the canvas, so reload gets a less likely shortcut.
        { role: 'reload', accelerator: 'CmdOrCtrl+Alt+Shift+R' },
        { role: 'toggleDevTools' }
      ]
    },
    {
      label: 'Tools',
      submenu: [
        tool('move', 'Move', 'V'),
        tool('hand', 'Hand', 'H'),
        tool('frame', 'Frame', 'F'),
        tool('rect', 'Rectangle', 'R'),
        tool('text', 'Text', 'T'),
        tool('comment', 'Comment', 'C'),
        sep,
        cmd('placeImage', 'Place Image…', 'Shift+CmdOrCtrl+K')
      ]
    },
    {
      label: 'Object',
      submenu: [
        cmd('wrap', 'Wrap in Frame', 'Alt+CmdOrCtrl+G'),
        cmd('unwrap', 'Remove Wrapper', 'Shift+CmdOrCtrl+G'),
        cmd('autoLayout', 'Toggle Auto Layout', 'Shift+A'),
        cmd('flatten', 'Flatten / Convert to Path', 'CmdOrCtrl+E'),
        cmd('outlineStroke', 'Outline Stroke', 'Alt+CmdOrCtrl+O'),
        {
          label: 'Boolean',
          submenu: [
            cmd('bool:union', 'Union', 'Alt+Shift+U'),
            cmd('bool:subtract', 'Subtract', 'Alt+Shift+S'),
            cmd('bool:intersect', 'Intersect', 'Alt+Shift+I'),
            cmd('bool:exclude', 'Exclude', 'Alt+Shift+X')
          ]
        },
        sep,
        cmd('createComponent', 'Create Component', 'Alt+CmdOrCtrl+K'),
        cmd('detach', 'Detach Instance', 'Alt+CmdOrCtrl+B'),
        sep,
        cmd('bringToFront', 'Bring to Front', ']'),
        cmd('bringForward', 'Bring Forward', 'CmdOrCtrl+]'),
        cmd('sendBackward', 'Send Backward', 'CmdOrCtrl+['),
        cmd('sendToBack', 'Send to Back', '['),
        sep,
        {
          label: 'Align',
          submenu: [
            cmd('align:left', 'Left'),
            cmd('align:hcenter', 'Horizontal Centers'),
            cmd('align:right', 'Right'),
            sep,
            cmd('align:top', 'Top'),
            cmd('align:vcenter', 'Vertical Centers'),
            cmd('align:bottom', 'Bottom'),
            sep,
            cmd('align:hdistribute', 'Distribute Horizontal Spacing'),
            cmd('align:vdistribute', 'Distribute Vertical Spacing')
          ]
        },
        sep,
        cmd('lock', 'Lock / Unlock', 'Shift+CmdOrCtrl+L'),
        cmd('hide', 'Show / Hide', 'Shift+CmdOrCtrl+H')
      ]
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: help }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/** The renderer's latest toggles; rebuilds the menu when anything shown in it changed. */
export function updateMenuState(next: Partial<MenuState>, rebuild: () => void) {
  const merged = { ...state, ...next }
  if ((Object.keys(merged) as (keyof MenuState)[]).every((k) => merged[k] === state[k])) return
  state = merged
  rebuild()
}
