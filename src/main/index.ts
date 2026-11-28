import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell } from 'electron'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { promises as fs, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { execFile } from 'node:child_process'
import * as pty from 'node-pty'
import { watch, type FSWatcher } from 'chokidar'
import type { Artboard, FramePreset, Page, Project, Selection } from '../shared/types'
import { INSPECTOR_JS } from './inspector'
import { projectStatus, scaffoldProject } from './scaffold'

// Design files are served from the project folder via canvas://project/<relative path>,
// so relative links like ../tokens.css resolve the same way they do on disk.
protocol.registerSchemesAsPrivileged([
  { scheme: 'canvas', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

const AGENT_CANDIDATES = ['claude', 'codex', 'gemini', 'aider', 'opencode']
const DEFAULT_SIZE = { width: 1440, height: 900 }
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf'
}

let win: BrowserWindow | null = null
let project: Project | null = null
let watcher: FSWatcher | null = null
let term: pty.IPty | null = null

const userShell = () =>
  process.env.SHELL || (process.platform === 'win32' ? 'powershell.exe' : '/bin/zsh')

// ---------- settings ----------

const settingsPath = () => join(app.getPath('userData'), 'settings.json')

async function readSettings(): Promise<{ lastProject?: string }> {
  try {
    return JSON.parse(await fs.readFile(settingsPath(), 'utf8'))
  } catch {
    return {}
  }
}

async function writeSettings(s: { lastProject?: string }) {
  await fs.mkdir(dirname(settingsPath()), { recursive: true })
  await fs.writeFile(settingsPath(), JSON.stringify(s, null, 2))
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

// ---------- project ----------

async function setProject(root: string) {
  root = resolve(root)
  project = { root, name: basename(root) }
  await writeSettings({ lastProject: root })
  await watchProject(root)
  win?.setTitle(`${project.name} — driftcanvas`)
  win?.webContents.send('project:opened', project)
}

async function watchProject(root: string) {
  await watcher?.close()
  let timer: NodeJS.Timeout | undefined
  watcher = watch(root, {
    ignoreInitial: true,
    depth: 2, // design/<page>/<file>.html
    ignored: (p: string) => {
      const top = relative(root, p).split(sep)[0]
      return !!top && (top.startsWith('.') || top === 'node_modules')
    },
    awaitWriteFinish: { stabilityThreshold: 50, pollInterval: 20 }
  })
  watcher.on('all', (_event, p) => {
    if (project?.root !== root) return
    const rel = relative(root, p).split(sep).join('/')
    if (rel === 'tokens.css' || rel === 'design' || rel.startsWith('design/')) {
      clearTimeout(timer)
      timer = setTimeout(() => win?.webContents.send('project:changed'), 40)
    }
  })
}

async function mtime(p: string): Promise<number> {
  try {
    return (await fs.stat(p)).mtimeMs
  } catch {
    return 0
  }
}

/** Reads the artboard size from <meta name="artboard" content="1440x900">. */
function parseSize(head: string) {
  const tag = /<meta\b[^>]*\bname=["']artboard["'][^>]*>/i.exec(head)?.[0]
  const m = tag && /\bcontent=["']\s*(\d+)\s*[x×]\s*(\d+)\s*["']/i.exec(tag)
  return m ? { width: Number(m[1]), height: Number(m[2]) } : DEFAULT_SIZE
}

const numeric = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

/** Resolves a page id to its folder, refusing anything outside design/. */
function pageDir(page: string): string | null {
  if (!project) return null
  const design = join(project.root, 'design')
  const dir = resolve(design, page)
  return dir === design || (dir.startsWith(design + sep) && !page.includes('/')) ? dir : null
}

/**
 * Pages are subfolders of design/. Files directly in design/ form "Page 1", which is
 * also shown when there are no pages yet.
 */
async function listPages(): Promise<Page[]> {
  if (!project) return []
  let entries: import('node:fs').Dirent[] = []
  try {
    entries = await fs.readdir(join(project.root, 'design'), { withFileTypes: true })
  } catch {
    // no design/ yet
  }
  const pages = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort(numeric)
    .map((id) => ({ id, name: id }))
  const hasRootFiles = entries.some((e) => e.isFile() && e.name.toLowerCase().endsWith('.html'))
  return hasRootFiles || !pages.length ? [{ id: '', name: 'Page 1' }, ...pages] : pages
}

async function createPage(name: string): Promise<Page | null> {
  const id = name.trim().replace(/[\\/:*?"<>|]+/g, '-').replace(/^\.+/, '')
  const dir = id && pageDir(id)
  if (!dir) return null
  await fs.mkdir(dir, { recursive: true })
  return { id, name: id }
}

const slug = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'frame'

/** Creates design/<page>/NN-<preset>.html from a blank template. Returns its project path. */
async function createArtboard(page: string, preset: FramePreset): Promise<string | null> {
  const dir = pageDir(page)
  if (!dir) return null
  await fs.mkdir(dir, { recursive: true })
  const existing = (await fs.readdir(dir)).filter((f) => f.toLowerCase().endsWith('.html'))
  const n = Math.max(0, ...existing.map((f) => parseInt(f, 10)).filter((x) => !isNaN(x))) + 1
  let file = `${String(n).padStart(2, '0')}-${slug(preset.name)}.html`
  for (let i = 2; existing.includes(file); i++) file = `${String(n).padStart(2, '0')}-${slug(preset.name)}-${i}.html`
  const width = Math.max(1, Math.round(preset.width))
  const height = Math.max(1, Math.round(preset.height))
  const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="artboard" content="${width}x${height}" />
    <title>${preset.name} ${n}</title>
    <link rel="stylesheet" href="${page ? '../../' : '../'}tokens.css" />
  </head>
  <body>
    <div layer-name="${preset.name} ${n}" style="display: flex; flex-direction: column; height: 100%;"></div>
  </body>
</html>
`
  await fs.writeFile(join(dir, file), html, { flag: 'wx' })
  return `design/${page ? page + '/' : ''}${file}`
}

/** Writes .canvas/selection.json for the agent; removes it when nothing is selected. */
async function writeSelection(sel: Selection | null) {
  if (!project) return
  const p = join(project.root, '.canvas', 'selection.json')
  if (!sel) {
    await fs.rm(p, { force: true })
    return
  }
  const n = sel.node
  const out = n
    ? {
        file: sel.file,
        artboard: sel.artboard,
        selector: n.selector,
        layerPath: n.path,
        tag: n.tag,
        size: `${Math.round(n.rect.width)}x${Math.round(n.rect.height)}`,
        children: n.childCount,
        html: n.html
      }
    : { file: sel.file, artboard: sel.artboard, selector: null, note: 'Whole artboard selected' }
  await fs.mkdir(dirname(p), { recursive: true })
  await fs.writeFile(p, JSON.stringify(out, null, 2) + '\n')
}

async function listArtboards(page = ''): Promise<Artboard[]> {
  const dir = pageDir(page)
  if (!project || !dir) return []
  let entries: string[]
  try {
    entries = await fs.readdir(dir)
  } catch {
    return []
  }
  const tokensV = await mtime(join(project.root, 'tokens.css'))
  const files = entries
    .filter((f) => f.toLowerCase().endsWith('.html'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const boards = await Promise.all(
    files.map(async (f): Promise<Artboard | null> => {
      const p = join(dir, f)
      try {
        const [st, src] = await Promise.all([fs.stat(p), fs.readFile(p, 'utf8')])
        const head = src.slice(0, 8192)
        const title = /<title>([^<]*)<\/title>/i.exec(head)?.[1]?.trim()
        return {
          file: `design/${page ? page + '/' : ''}${f}`,
          name: title || basename(f, '.html'),
          ...parseSize(head),
          version: `${Math.round(st.mtimeMs)}-${Math.round(tokensV)}`
        }
      } catch {
        return null // deleted between readdir and read
      }
    })
  )
  return boards.filter((b): b is Artboard => b !== null)
}

function injectInspector(html: string) {
  const tag = `<script>${INSPECTOR_JS}</script>`
  const i = html.search(/<\/body>(?![\s\S]*<\/body>)/i)
  return i === -1 ? html + tag : html.slice(0, i) + tag + html.slice(i)
}

function registerCanvasProtocol() {
  protocol.handle('canvas', async (req) => {
    if (!project) return new Response('No project open', { status: 404 })
    const rel = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '')
    const abs = resolve(project.root, rel)
    if (abs !== project.root && !abs.startsWith(project.root + sep)) {
      return new Response('Forbidden', { status: 403 })
    }
    try {
      const raw = await fs.readFile(abs)
      const body: BodyInit = /^design\/.+\.html?$/i.test(rel)
        ? injectInspector(raw.toString('utf8'))
        : new Uint8Array(raw)
      return new Response(body, {
        headers: {
          'Content-Type': MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream',
          'Cache-Control': 'no-store'
        }
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}

// ---------- terminal ----------

function startPty(cols: number, rows: number) {
  term?.kill()
  const cwd = project?.root ?? homedir()
  const t = pty.spawn(userShell(), process.platform === 'win32' ? [] : ['-l'], {
    name: 'xterm-256color',
    cols: Math.max(cols, 2),
    rows: Math.max(rows, 2),
    cwd,
    env: {
      ...(process.env as Record<string, string>),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: 'driftcanvas'
    }
  })
  term = t
  t.onData((d) => {
    if (term === t) win?.webContents.send('pty:data', d)
  })
  t.onExit(({ exitCode }) => {
    if (term !== t) return // replaced by a newer shell
    term = null
    win?.webContents.send('pty:exit', exitCode)
  })
}

/** Finds installed agent CLIs using the user's interactive login shell PATH. */
function detectAgents(): Promise<string[]> {
  if (process.platform === 'win32') return Promise.resolve([])
  const script = AGENT_CANDIDATES.map((c) => `command -v ${c} >/dev/null 2>&1 && echo ${c}`).join('; ')
  return new Promise((done) => {
    execFile(userShell(), ['-ilc', script], { timeout: 6000 }, (_err, stdout) => {
      const found = new Set(String(stdout ?? '').split('\n').map((s) => s.trim()))
      done(AGENT_CANDIDATES.filter((c) => found.has(c)))
    })
  })
}

// ---------- IPC ----------

function registerIpc() {
  ipcMain.handle('project:get', () => project)
  ipcMain.handle('project:open', async () => {
    const res = await dialog.showOpenDialog(win!, {
      title: 'Open project folder',
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || !res.filePaths[0]) return project
    await setProject(res.filePaths[0])
    return project
  })
  ipcMain.handle('project:artboards', (_e, page: string) => listArtboards(page ?? ''))
  ipcMain.handle('project:pages', () => listPages())
  ipcMain.handle('page:create', (_e, name: string) => createPage(String(name ?? '')))
  ipcMain.handle('artboard:create', (_e, page: string, preset: FramePreset) => createArtboard(page ?? '', preset))
  ipcMain.handle('selection:set', (_e, sel: Selection | null) => writeSelection(sel))
  ipcMain.handle('project:status', () => (project ? projectStatus(project.root) : null))
  ipcMain.handle('project:scaffold', () => (project ? scaffoldProject(project.root) : []))
  ipcMain.handle('agents:detect', () => detectAgents())
  ipcMain.handle('pty:start', (_e, cols: number, rows: number) => startPty(cols, rows))
  ipcMain.on('pty:input', (_e, data: string) => term?.write(data))
  ipcMain.on('pty:resize', (_e, cols: number, rows: number) => {
    if (cols > 0 && rows > 0) term?.resize(cols, rows)
  })
}

// ---------- window ----------

function buildMenu() {
  // Custom menu without the default zoom roles, so Cmd +/-/0 zoom the canvas, not the UI.
  const isMac = process.platform === 'darwin'
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac ? [{ role: 'appMenu' as const }] : []),
      { role: 'fileMenu' },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }]
      },
      { role: 'windowMenu' }
    ])
  )
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    title: 'driftcanvas',
    backgroundColor: '#1e1e1e',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.on('closed', () => {
    win = null
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

async function initialProject(): Promise<string | undefined> {
  const flag = process.argv.find((a) => a.startsWith('--project='))?.slice('--project='.length)
  const candidates = [flag, process.env.DRIFTCANVAS_PROJECT, (await readSettings()).lastProject]
  return candidates.filter(Boolean).map((p) => resolve(p!)).find(isDir)
}

app.whenReady().then(async () => {
  registerCanvasProtocol()
  registerIpc()
  buildMenu()
  const root = await initialProject()
  if (root) await setProject(root)
  createWindow()
})

app.on('window-all-closed', () => {
  term?.kill()
  watcher?.close()
  app.quit()
})
