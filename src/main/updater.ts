import { app, ipcMain, shell, type BrowserWindow } from 'electron'
import electronUpdater, { type UpdateInfo } from 'electron-updater'
import type { UpdateState } from '../shared/types'
import { downloadMacUpdate, installMacUpdate, macInstallTarget } from './macUpdater'

const { autoUpdater } = electronUpdater

const RELEASES = 'https://github.com/konpeeyush/shifty/releases'
const CHECK_EVERY = 4 * 60 * 60 * 1000
const isMac = process.platform === 'darwin'

let state: UpdateState = { status: 'idle' }
let getWin: () => BrowserWindow | null = () => null
/** Set while a check started from the menu runs, so "no update" and errors are reported too. */
let manual = false

// macOS: electron-updater only checks; macUpdater downloads and swaps the bundle (Squirrel.Mac needs a
// Developer ID). Null target = the app can't be replaced in place, so we link to the release instead.
let macTarget: string | null = null
let macStaged: { version: string; app: string } | null = null
let macInstalling = false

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

async function downloadForMac(info: UpdateInfo) {
  if (macStaged?.version === info.version) return set({ status: 'ready', version: info.version })
  set({ status: 'downloading', version: info.version }, !manual)
  try {
    const staged = await downloadMacUpdate(info, (percent) => {
      if (manual && state.status === 'downloading') set({ ...state, percent })
    })
    macStaged = { version: info.version, app: staged }
    set({ status: 'ready', version: info.version })
  } catch (err) {
    console.error('[updater] mac download failed', err)
    // Fall back to the release page.
    set({ status: 'available', version: info.version })
  }
}

function installForMac(relaunch: boolean) {
  if (!macTarget || !macStaged || macInstalling) return false
  macInstalling = true
  installMacUpdate(macTarget, macStaged.app, relaunch)
  return true
}

export async function setupUpdater(win: () => BrowserWindow | null) {
  getWin = win
  // A background download isn't shown until it is ready.
  ipcMain.handle('update:get', () => (state.status === 'downloading' && !manual ? { status: 'idle' } : state))
  ipcMain.handle('update:check', () => check(true))
  ipcMain.handle('update:install', () => {
    if (state.status === 'available') return shell.openExternal(`${RELEASES}/tag/v${state.version}`)
    if (state.status !== 'ready') return
    if (!isMac) return autoUpdater.quitAndInstall()
    if (installForMac(true)) app.quit()
  })
  ipcMain.handle('update:dismiss', () => set({ status: 'idle' }))

  // Dev builds have no app-update.yml and nothing to update.
  if (!app.isPackaged) return

  if (isMac) {
    macTarget = await macInstallTarget()
    // Like Windows/Linux: a downloaded update installs when the app quits.
    app.on('will-quit', () => installForMac(false))
  }
  autoUpdater.autoDownload = !isMac
  autoUpdater.autoInstallOnAppQuit = !isMac
  autoUpdater.logger = console

  autoUpdater.on('update-available', (info) => {
    if (!isMac) set({ status: 'downloading', version: info.version }, !manual)
    else if (macTarget) void downloadForMac(info)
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
