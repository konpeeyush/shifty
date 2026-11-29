import { app, ipcMain, shell, type BrowserWindow } from 'electron'
import electronUpdater from 'electron-updater'
import type { UpdateState } from '../shared/types'

const { autoUpdater } = electronUpdater

const RELEASES = 'https://github.com/konpeeyush/shifty/releases'
const CHECK_EVERY = 4 * 60 * 60 * 1000

// macOS only installs updates into apps signed with a Developer ID, and ours is ad-hoc signed,
// so on the Mac we just announce the new version and link to its release page.
const canInstall = process.platform !== 'darwin'

let state: UpdateState = { status: 'idle' }
let getWin: () => BrowserWindow | null = () => null
/** Set while a check started from the menu runs, so "no update" and errors are reported too. */
let manual = false

/** `quiet` records the state without showing it (a background download in progress). */
function set(next: UpdateState, quiet = false) {
  state = next
  if (!quiet) getWin()?.webContents.send('update:state', state)
}

async function check(fromMenu = false) {
  if (state.status === 'downloading' || state.status === 'ready') {
    manual ||= fromMenu
    return set(state)
  }
  manual = fromMenu
  if (fromMenu) set({ status: 'checking' })
  try {
    await autoUpdater.checkForUpdates()
  } catch {
    // Reported through the 'error' event.
  }
}

export function setupUpdater(win: () => BrowserWindow | null) {
  getWin = win
  // A background download isn't shown until it is ready.
  ipcMain.handle('update:get', () => (state.status === 'downloading' && !manual ? { status: 'idle' } : state))
  ipcMain.handle('update:check', () => check(true))
  ipcMain.handle('update:install', () => {
    if (state.status !== 'available' && state.status !== 'ready') return
    if (state.status === 'ready') autoUpdater.quitAndInstall()
    else shell.openExternal(`${RELEASES}/tag/v${state.version}`)
  })
  ipcMain.handle('update:dismiss', () => set({ status: 'idle' }))

  // Dev builds have no app-update.yml and nothing to update.
  if (!app.isPackaged) return

  autoUpdater.autoDownload = canInstall
  autoUpdater.autoInstallOnAppQuit = canInstall
  autoUpdater.logger = console

  autoUpdater.on('update-available', (info) => {
    if (canInstall) set({ status: 'downloading', version: info.version }, !manual)
    else set({ status: 'available', version: info.version })
  })
  autoUpdater.on('update-not-available', () => set(manual ? { status: 'latest' } : { status: 'idle' }))
  autoUpdater.on('download-progress', (p) => {
    if (manual && state.status === 'downloading') set({ ...state, percent: Math.round(p.percent) })
  })
  autoUpdater.on('update-downloaded', (info) => set({ status: 'ready', version: info.version }))
  autoUpdater.on('error', (err) => {
    console.error('[updater]', err)
    // Background checks fail quietly (offline, unsupported install such as a manual unzip).
    set(manual ? { status: 'error', message: 'Couldn’t check for updates. Try again later.' } : { status: 'idle' })
  })

  setTimeout(() => check(), 10_000)
  setInterval(() => check(), CHECK_EVERY)
}

/** For the app menu. */
export const checkForUpdatesFromMenu = () => (app.isPackaged ? check(true) : set({ status: 'latest' }))
