import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, net, protocol, shell } from 'electron'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { existsSync, promises as fs, renameSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { execFile } from 'node:child_process'
import * as pty from 'node-pty'
import { watch, type FSWatcher } from 'chokidar'
import type { Artboard, Comment, EditOp, FramePreset, Guides, MergeChoice, MoveAcross, Page, Project, RecentProject, Selection, Snapshot, Token } from '../shared/types'
import { COMPONENTS_PAGE, FRAME_PRESETS } from '../shared/types'
import { parseLayoutGrid } from '../shared/grid'
import { applyEdits, moveAcrossFiles, onHistory, readSource, redo, resetHistory, serialized, undo } from './edits'
import * as components from './components'
import { addComment, moveCommentFiles, readComments, removeComment, updateComments } from './comments'
import * as csync from './commentsSync'
import * as history from './history'
import { listTemplates, templateFile, writeTemplate } from './templates'
import * as design from './design'
import { INSPECTOR_JS } from './inspector'
import { projectStatus, scaffoldProject } from './scaffold'
import { checkForUpdatesFromMenu, setupUpdater } from './updater'
import { buildMenu, updateMenuState } from './menu'
import { ensureNodeIds, findNode } from './nodes'
import type { MenuState } from '../shared/links'
import { exportName, FORMATS, renderExport, type ExportFormat, type ExportJob } from './export'
import { toReact } from './jsx'
import { getOuterHTML, stripNodeIds } from './patch'
import { SHADERS_JS } from './shaders'
import { readIconSet, startCli, writeIconSet, type CliEnv } from './cli'
import { iconSets, iconSvg, searchIcons } from './icons'
import { googleFonts, installGoogleFont, previewFont, projectFonts } from './fonts'
import { SHADER_SCRIPT } from '../shared/shaders'
import * as gh from './github'
import * as gitops from './git'
import * as pages from './pages'
import { highlightCss } from './layerMerge'


// Design files are served from the project folder via canvas://project/<relative path>,
// so relative links like ../tokens.css resolve the same way they do on disk.
protocol.registerSchemesAsPrivileged([
  { scheme: 'canvas', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

const AGENT_CANDIDATES = ['claude', 'codex', 'agy', 'gemini', 'aider', 'opencode']
/** Agents whose CLI takes the first prompt through a flag rather than as a bare argument. */
const PROMPT_FLAG: Record<string, string> = { agy: '-i' }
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
/** The `canvas` command for agents (local server + script on the terminals' PATH). */
let cli: CliEnv | null = null
let project: Project | null = null
let watcher: FSWatcher | null = null
/** Terminal sessions by id (one per agent tab in the sidebar). */
const terms = new Map<string, pty.IPty>()

const isWin = process.platform === 'win32'
const userShell = () =>
  isWin ? 'powershell.exe' : process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash')

// ---------- settings ----------

// Separate data folder (settings, recents, localStorage) for test runs next to a real install.
if (process.env.SHIFTY_USER_DATA) app.setPath('userData', resolve(process.env.SHIFTY_USER_DATA))

// One-time move of the pre-rename data folder (settings, recents, localStorage). Runs before
// app ready so Chromium hasn't opened the folder yet.
{
  const legacy = join(app.getPath('appData'), 'driftcanvas')
  const current = app.getPath('userData')
  // Electron may already have created an empty `current`, so test for our own file, not the folder.
  if (legacy !== current && existsSync(join(legacy, 'settings.json')) && !existsSync(join(current, 'settings.json'))) {
    try {
      rmSync(current, { recursive: true, force: true })
      renameSync(legacy, current)
    } catch {
      /* keep going with a fresh folder */
    }
  }
}

const settingsPath = () => join(app.getPath('userData'), 'settings.json')

interface Settings {
  lastProject?: string
  recents?: { root: string; openedAt: number }[]
}

async function readSettings(): Promise<Settings> {
  try {
    return JSON.parse(await fs.readFile(settingsPath(), 'utf8'))
  } catch {
    return {}
  }
}

/** Merges `patch` into settings.json. */
async function writeSettings(patch: Settings) {
  const s = { ...(await readSettings()), ...patch }
  await fs.mkdir(dirname(settingsPath()), { recursive: true })
  await fs.writeFile(settingsPath(), JSON.stringify(s, null, 2))
}

const MAX_RECENTS = 30
/** Roots behind canvas://recent-N/ preview URLs (index = N), refreshed by listRecents(). */
let recentRoots: string[] = []

async function touchRecent(root: string) {
  const recents = ((await readSettings()).recents ?? []).filter((r) => r.root !== root)
  recents.unshift({ root, openedAt: Date.now() })
  await writeSettings({ lastProject: root, recents: recents.slice(0, MAX_RECENTS) })
}

async function removeRecent(root: string) {
  const recents = ((await readSettings()).recents ?? []).filter((r) => r.root !== root)
  await writeSettings({ recents })
}

/** Cheap scan of a project for the Home screen: frames of its first page + edit time. */
async function scanProject(root: string, index: number, openedAt: number): Promise<RecentProject> {
  const design = join(root, 'design')
  const base: RecentProject = {
    host: `recent-${index}`, root, name: basename(root), exists: isDir(root), openedAt,
    editedAt: 0, pageCount: 0, frameCount: 0, frames: []
  }
  if (!base.exists) return base
  let entries: import('node:fs').Dirent[] = []
  try {
    entries = await fs.readdir(design, { withFileTypes: true })
  } catch {
    return base
  }
  const html = (n: string) => /\.html?$/i.test(n)
  const rootFiles = entries.filter((e) => e.isFile() && html(e.name)).map((e) => e.name)
  const pages = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort(numeric)
  base.pageCount = (rootFiles.length || !pages.length ? 1 : 0) + pages.length
  const all: string[] = rootFiles.map((f) => `design/${f}`)
  for (const p of pages) {
    const files = await fs.readdir(join(design, p)).catch(() => [] as string[])
    all.push(...files.filter(html).map((f) => `design/${p}/${f}`))
  }
  base.frameCount = all.length
  const stats = await Promise.all([...all, 'tokens.css'].map((f) => fs.stat(join(root, f)).catch(() => null)))
  base.editedAt = Math.max(0, ...stats.map((s) => s?.mtimeMs ?? 0))
  const first = rootFiles.length ? rootFiles.map((f) => `design/${f}`) : all.filter((f) => f.startsWith(`design/${pages[0]}/`))
  let layout: Record<string, { x: number; y: number }> = {}
  try {
    layout = JSON.parse(await fs.readFile(join(root, '.canvas', 'layout.json'), 'utf8'))
  } catch {
    // no saved positions
  }
  const tokensV = stats[stats.length - 1]?.mtimeMs ?? 0
  for (const f of first.sort(numeric).slice(0, 8)) {
    try {
      const [st, head] = await Promise.all([fs.stat(join(root, f)), fs.readFile(join(root, f), 'utf8').then((s) => s.slice(0, 8192))])
      const title = /<title>([^<]*)<\/title>/i.exec(head)?.[1]?.trim()
      base.frames.push({
        file: f,
        name: title || basename(f).replace(/\.html?$/i, ''),
        ...parseSize(head),
        ...(layout[f] ?? {}),
        version: `${Math.round(st.mtimeMs)}-${Math.round(tokensV)}`
      })
    } catch {
      // unreadable frame; skip
    }
  }
  return base
}

async function listRecents(): Promise<RecentProject[]> {
  const recents = (await readSettings()).recents ?? []
  recentRoots = recents.map((r) => r.root)
  return Promise.all(recents.map((r, i) => scanProject(r.root, i, r.openedAt)))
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
  resetHistory()
  await touchRecent(root)
  await watchProject(root)
  // The shader runtime is app-managed: bring an existing copy up to date with this version.
  if (existsSync(join(root, SHADER_SCRIPT))) installShaders(root).catch(() => undefined)
  win?.setTitle(`${project.name} — Shifty`)
  win?.webContents.send('project:opened', project)
  // A snapshot of how the project looked when opened (skipped when nothing changed since the last one).
  clearTimeout(snapTimer)
  agentPending = false
  history.snapshot(root, 'opened').catch(() => undefined)
  // A GitHub-linked project: fetch collaborators' comments (issues) in the background.
  csync.pull(root).catch(() => undefined)
}

async function closeProject() {
  await watcher?.close()
  watcher = null
  for (const t of terms.values()) t.kill()
  terms.clear()
  project = null
  resetHistory()
  win?.setTitle('Shifty')
  win?.webContents.send('project:opened', null)
}

/**
 * New project: pick a folder, copy the starter template into it (none = one empty Desktop frame),
 * scaffold the rest (rules, tokens) and open it.
 */
async function createProject(template?: string, github?: { private: boolean }): Promise<{ project: Project | null; warning?: string }> {
  const tpl = template ? listTemplates().find((t) => t.id === template) : undefined
  const res = await dialog.showSaveDialog(win!, {
    title: 'New project',
    buttonLabel: 'Create',
    nameFieldLabel: 'Project name',
    defaultPath: join(app.getPath('documents'), tpl ? tpl.name : 'Untitled design'),
    properties: ['createDirectory', 'showOverwriteConfirmation']
  })
  if (res.canceled || !res.filePath) return { project: null }
  const root = res.filePath
  // Check the account before writing anything, so a failed sign-in doesn't leave a half-made project.
  const ghUser = github ? await gh.currentUser() : null
  if (github && !ghUser) throw new Error('Sign in to GitHub first')
  if (isDir(root) && (await fs.readdir(root)).some((f) => !f.startsWith('.'))) {
    throw new Error(`"${basename(root)}" already exists and isn't empty. Use Open folder to open it.`)
  }
  await fs.mkdir(root, { recursive: true })
  // A template that uses shader fills gets the runtime right away (previews need it too).
  if (tpl && (await writeTemplate(tpl.id, root))) await installShaders(root)
  await scaffoldProject(root)
  await setProject(root)
  if (!tpl) await createArtboard('', FRAME_PRESETS[0])
  win?.webContents.send('project:changed')
  let warning: string | undefined
  if (github && ghUser) {
    // The project exists either way; if GitHub refuses (say, the name is taken), say so and keep it local.
    try {
      appWriteUntil = Date.now() + 5000
      const repo = await gh.createRepo(repoName(basename(root)), github.private, 'Designed with Shifty')
      await gitops.publish(root, repo.cloneUrl, ghUser)
    } catch (e) {
      warning = `Created on this computer, but not on GitHub: ${errorText(e)} Publish it from Source control.`
    }
  }
  return { project, warning }
}

/** A name GitHub accepts for a repository, from a folder name. */
const repoName = (name: string) =>
  name
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|-+$/g, '')
    .slice(0, 100) || 'design'

/** Open from GitHub: pick where to put it, clone the repository there and open it. */
async function cloneProject(fullName: string, cloneUrl: string, defaultBranch?: string): Promise<Project | null> {
  const res = await dialog.showOpenDialog(win!, {
    title: `Choose where to put ${fullName}`,
    buttonLabel: 'Download here',
    defaultPath: app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory']
  })
  if (res.canceled || !res.filePaths[0]) return null
  const root = join(res.filePaths[0], fullName.split('/')[1] || 'design')
  const existed = isDir(root)
  if (existed && (await fs.readdir(root)).length) {
    throw new Error(`"${basename(root)}" already exists in that folder. Pick another folder, or use Open folder to open it.`)
  }
  await fs.mkdir(root, { recursive: true })
  try {
    await gitops.clone(root, cloneUrl, defaultBranch || 'main')
  } catch (e) {
    // Remove what the clone made; an empty folder the user already had stays (emptied again).
    if (existed) for (const name of await fs.readdir(root).catch(() => [])) await fs.rm(join(root, name), { recursive: true, force: true })
    else await fs.rm(root, { recursive: true, force: true })
    throw e
  }
  await setProject(root)
  return project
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
  let batch: { path: string; app: boolean }[] = []
  watcher.on('all', (_event, p) => {
    if (project?.root !== root) return
    const rel = relative(root, p).split(sep).join('/')
    if (rel === 'tokens.css' || rel === 'DESIGN.md' || rel === 'design' || rel.startsWith('design/') || rel.startsWith('references') || rel === 'components' || rel.startsWith('components/') || rel.startsWith('assets/')) {
      // app = written by Shifty itself; otherwise by something else (usually the agent)
      const app = appWriting > 0 || Date.now() < appWriteUntil
      batch.push({ path: rel, app })
      if (/\.html?$/i.test(rel) || rel === 'tokens.css' || rel === 'DESIGN.md') scheduleSnapshot(root, app)
      if (components.isComponentFile(rel)) queueSync(root, { component: components.componentName(rel) })
      else if (/^design\/.+\.html?$/i.test(rel)) queueSync(root, { file: rel })
      // A frame now uses shader fills: make sure the runtime file exists next to the designs.
      if (/^design\/.+\.html?$/i.test(rel) && !existsSync(join(root, SHADER_SCRIPT))) {
        fs.readFile(p, 'utf8').then((h) => (h.includes('data-shader') ? installShaders(root) : undefined)).catch(() => undefined)
      }
      clearTimeout(timer)
      timer = setTimeout(() => {
        win?.webContents.send('project:changed', batch)
        batch = []
      }, 40)
    }
  })
}

// ---------- component instances (kept in sync with their main component) ----------

let syncTimer: NodeJS.Timeout | undefined
let syncWant: { components: Set<string>; files: Set<string> } = { components: new Set(), files: new Set() }

/**
 * After a main component changes, rebuilds its instances everywhere; after a frame changes, fills
 * in empty instances the agent wrote (`<div data-component="card"></div>`). Debounced and run in
 * the edit queue so it never races an in-app edit.
 */
function queueSync(root: string, what: { component?: string; file?: string }) {
  if (what.component) syncWant.components.add(what.component)
  if (what.file) syncWant.files.add(what.file)
  clearTimeout(syncTimer)
  syncTimer = setTimeout(() => {
    const want = syncWant
    syncWant = { components: new Set(), files: new Set() }
    serialized(async () => {
      if (project?.root !== root) return
      const changes = new Map<string, { before: string; after: string }>()
      if (want.components.size) for (const [f, c] of await components.planSync(root, { only: want.components })) changes.set(f, c)
      const files = [...want.files].filter((f) => !changes.has(f))
      if (files.length) for (const [f, c] of await components.planSync(root, { files, onlyEmpty: true })) changes.set(f, c)
      if (!changes.size) return
      appWriteUntil = Date.now() + 1500
      for (const [f, c] of changes) await fs.writeFile(join(root, f), c.after)
    }).catch(() => undefined)
  }, 120)
}

// ---------- version history (automatic snapshots) ----------

const EDIT_SNAPSHOT_EVERY = 3 * 60_000
let snapTimer: NodeJS.Timeout | undefined
let lastSnapAt = 0
/** An agent write is waiting for its snapshot (app writes meanwhile, like instance syncs, join it). */
let agentPending = false

/**
 * Agent writes: snapshot once they stop for a few seconds (one per agent run). In-app edits: at
 * most every few minutes, once editing pauses.
 */
function scheduleSnapshot(root: string, app: boolean) {
  if (!app) agentPending = true
  else if (agentPending) return
  clearTimeout(snapTimer)
  const agent = agentPending
  const wait = agent ? 4000 : Math.max(10_000, lastSnapAt + EDIT_SNAPSHOT_EVERY - Date.now())
  snapTimer = setTimeout(() => {
    agentPending = false
    if (project?.root !== root) return
    lastSnapAt = Date.now()
    history
      .snapshot(root, agent ? 'agent' : 'edits')
      .then((s) => s && win?.webContents.send('history:changed'))
      .catch(() => undefined)
  }, wait)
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

/** A prototype flow that starts at this frame: <meta name="flow-start" content="Onboarding">. */
function parseFlow(head: string) {
  const tag = /<meta\b[^>]*\bname=["']flow-start["'][^>]*>/i.exec(head)?.[0]
  const flow = tag && /\bcontent=["']([^"']*)["']/i.exec(tag)?.[1]?.trim()
  return flow ? { flow } : {}
}

/** Reads the frame's layout grid from <meta name="layout-grid" content="…">. */
function parseGrid(head: string) {
  const tag = /<meta\b[^>]*\bname=["']layout-grid["'][^>]*>/i.exec(head)?.[0]
  const grid = parseLayoutGrid(tag && /\bcontent=["']([^"']*)["']/i.exec(tag)?.[1])
  return grid ? { grid } : {}
}

const numeric = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

/** Resolves a page id to its folder, refusing anything outside design/. */
function pageDir(page: string): string | null {
  if (!project) return null
  if (page === COMPONENTS_PAGE) return join(project.root, components.COMPONENTS_DIR)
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
  const list = hasRootFiles || !pages.length ? [{ id: '', name: 'Page 1' }, ...pages] : pages
  // Main components get their own page once there are any.
  const comps = await fs.readdir(join(project.root, components.COMPONENTS_DIR)).catch(() => [] as string[])
  if (comps.some((f) => /\.html?$/i.test(f))) list.push({ id: COMPONENTS_PAGE, name: 'Components' })
  return list
}

async function createPage(name: string): Promise<Page | null> {
  const id = pageName(name)
  if (id.startsWith('@')) return null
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
  // Like a new Figma frame: no auto layout, so shapes drawn in it stay where they're drawn and
  // move freely (Layout → auto layout turns it on).
  const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="artboard" content="${width}x${height}" />
    <title>${preset.name} ${n}</title>
    <link rel="stylesheet" href="${page && page !== COMPONENTS_PAGE ? '../../' : '../'}tokens.css" />
  </head>
  <body>
    <div layer-name="${preset.name} ${n}" style="position: relative; height: 100%;"></div>
  </body>
</html>
`
  await fs.writeFile(join(dir, file), html, { flag: 'wx' })
  return `${pagePrefix(page)}${file}`
}

/** Project path prefix of a page's frame files. */
const pagePrefix = (page: string) => (page === COMPONENTS_PAGE ? `${components.COMPONENTS_DIR}/` : `design/${page ? page + '/' : ''}`)

/** Absolute path of a frame (design/**) or main component (components/*.html), else null. */
function designPath(file: string): string | null {
  if (!project) return null
  const p = resolve(project.root, file)
  const inside = p.startsWith(join(project.root, 'design') + sep) || dirname(p) === join(project.root, components.COMPONENTS_DIR)
  return inside && /\.html?$/i.test(p) ? p : null
}

/** Copies a frame file to the next free NN- name in the same page; returns its project path. */
async function duplicateFrame(file: string): Promise<string | null> {
  const src = designPath(file)
  if (!src || !project) return null
  const dir = dirname(src)
  const existing = (await fs.readdir(dir)).filter((f) => /\.html?$/i.test(f))
  const n = Math.max(0, ...existing.map((f) => parseInt(f, 10)).filter((x) => !isNaN(x))) + 1
  const base = basename(src).replace(/^\d+[-_ ]?/, '').replace(/\.html?$/i, '')
  let name = `${String(n).padStart(2, '0')}-${base}.html`
  for (let i = 2; existing.includes(name); i++) name = `${String(n).padStart(2, '0')}-${base}-${i}.html`
  const html = await fs.readFile(src, 'utf8')
  // A copy is new layers: it doesn't keep the original's node ids.
  const out = stripNodeIds(html).replace(/<title>([^<]*)<\/title>/i, (_m, t) => `<title>${t} copy</title>`)
  await fs.writeFile(join(dir, name), out, { flag: 'wx' })
  return relative(project.root, join(dir, name)).split(sep).join('/')
}

// ---------- frame positions (.canvas/layout.json; app state, not design source) ----------

type Positions = Record<string, { x: number; y: number }>
const layoutPath = () => join(project!.root, '.canvas', 'layout.json')

async function readLayout(): Promise<Positions> {
  if (!project) return {}
  try {
    return JSON.parse(await fs.readFile(layoutPath(), 'utf8'))
  } catch {
    return {}
  }
}

/** Merges positions for some frames into layout.json. */
async function writeLayout(positions: Positions) {
  if (!project) return
  const all = { ...(await readLayout()) }
  for (const [file, p] of Object.entries(positions)) {
    if (designPath(file)) all[file] = { x: Math.round(p.x), y: Math.round(p.y) }
  }
  await fs.mkdir(dirname(layoutPath()), { recursive: true })
  await fs.writeFile(layoutPath(), JSON.stringify(all, null, 2) + '\n')
}

// ---------- export (.canvas/export.json remembers the last format and scale) ----------

interface ExportPrefs {
  format: ExportFormat
  scale: number
}

const exportPrefsPath = () => join(project!.root, '.canvas', 'export.json')

async function readExportPrefs(): Promise<ExportPrefs> {
  const def: ExportPrefs = { format: 'png', scale: 2 }
  if (!project) return def
  try {
    const p = JSON.parse(await fs.readFile(exportPrefsPath(), 'utf8'))
    return { format: FORMATS.includes(p.format) ? p.format : def.format, scale: [1, 2, 3].includes(p.scale) ? p.scale : def.scale }
  } catch {
    return def
  }
}

async function writeExportPrefs(prefs: ExportPrefs) {
  if (!project) return
  await fs.mkdir(dirname(exportPrefsPath()), { recursive: true })
  await fs.writeFile(exportPrefsPath(), JSON.stringify(prefs, null, 2) + '\n')
}

const FILTERS: Record<ExportFormat, Electron.FileFilter> = {
  png: { name: 'PNG image', extensions: ['png'] },
  jpg: { name: 'JPEG image', extensions: ['jpg', 'jpeg'] },
  svg: { name: 'SVG image', extensions: ['svg'] },
  pdf: { name: 'PDF document', extensions: ['pdf'] },
  html: { name: 'HTML page', extensions: ['html'] }
}

const cleanJob = (job: ExportJob): ExportJob => ({
  file: String(job?.file ?? ''),
  selector: job?.selector ? String(job.selector) : null,
  format: FORMATS.includes(job?.format) ? job.format : 'png',
  scale: [1, 2, 3].includes(Number(job?.scale)) ? Number(job.scale) : 1
})

/** Exports one frame or layer to a file the user picks (default: <project>/exports/). */
async function exportOne(raw: ExportJob, name: string): Promise<{ path?: string; canceled?: boolean }> {
  if (!project) throw new Error('No project open')
  const job = cleanJob(raw)
  if (!designPath(job.file)) throw new Error('Not a design file')
  const dir = join(project.root, 'exports')
  await fs.mkdir(dir, { recursive: true })
  const res = await dialog.showSaveDialog(win!, {
    title: 'Export',
    buttonLabel: 'Export',
    defaultPath: join(dir, exportName(name, job)),
    filters: [FILTERS[job.format]]
  })
  if (res.canceled || !res.filePath) return { canceled: true }
  await fs.writeFile(res.filePath, await renderExport(project.root, job))
  await writeExportPrefs({ format: job.format, scale: job.scale })
  return { path: res.filePath }
}

/** Exports every frame of a page into a folder the user picks. */
async function exportPage(page: string, format: ExportFormat, scale: number): Promise<{ count?: number; dir?: string; canceled?: boolean }> {
  if (!project) throw new Error('No project open')
  const frames = await listArtboards(page)
  if (!frames.length) throw new Error('This page has no frames')
  const def = join(project.root, 'exports')
  await fs.mkdir(def, { recursive: true })
  const res = await dialog.showOpenDialog(win!, { title: 'Export all frames to…', buttonLabel: 'Export here', defaultPath: def, properties: ['openDirectory', 'createDirectory'] })
  if (res.canceled || !res.filePaths[0]) return { canceled: true }
  const dir = res.filePaths[0]
  const used = new Set<string>()
  for (const f of frames) {
    const job = cleanJob({ file: f.file, selector: null, format, scale })
    let name = exportName(f.name, job)
    for (let i = 2; used.has(name); i++) name = exportName(`${f.name} ${i}`, job)
    used.add(name)
    await fs.writeFile(join(dir, name), await renderExport(project.root, job))
  }
  const used0 = cleanJob({ file: '', selector: null, format, scale })
  await writeExportPrefs({ format: used0.format, scale: used0.scale })
  return { count: frames.length, dir }
}

/** "Copy as React": the layer (or the whole frame) as a component. */
async function exportCode(file: string, selector: string | null, tailwind: boolean): Promise<string> {
  const p = designPath(file)
  if (!p) throw new Error('Not a design file')
  const html = await fs.readFile(p, 'utf8')
  if (selector) return toReact(getOuterHTML(html, selector), { tailwind })
  const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? ''
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1]
  return toReact(body, { tailwind, name: title })
}

// ---------- ruler guides (.canvas/guides.json, per page; app state, not design source) ----------

const guidesPath = () => join(project!.root, '.canvas', 'guides.json')

async function readGuides(): Promise<Record<string, Guides>> {
  if (!project) return {}
  try {
    return JSON.parse(await fs.readFile(guidesPath(), 'utf8'))
  } catch {
    return {}
  }
}

async function writeGuides(page: string, guides: Guides) {
  if (!project) return
  const clean = (v: unknown) => (Array.isArray(v) ? v.map(Number).filter(Number.isFinite).map(Math.round) : [])
  const all = await readGuides()
  const g = { x: clean(guides?.x), y: clean(guides?.y) }
  if (g.x.length || g.y.length) all[page] = g
  else delete all[page]
  await fs.mkdir(dirname(guidesPath()), { recursive: true })
  await fs.writeFile(guidesPath(), JSON.stringify(all, null, 2) + '\n')
}

const pageName = (name: string) => name.trim().replace(/[\\/:*?"<>|]+/g, '-').replace(/^\.+/, '')

/**
 * Renames a page. A page is design/<name>/, so this renames the folder. "Page 1" (id '')
 * has its frames directly in design/: they move into design/<name>/ and their relative
 * links (../tokens.css, ../assets/…) get one more ../ so nothing breaks.
 * Saved frame positions follow the files.
 */
async function renamePage(id: string, name: string): Promise<{ id: string } | { error: string }> {
  if (!project) return { error: 'No project open' }
  if (id === COMPONENTS_PAGE) return { error: 'The Components page can’t be renamed.' }
  const next = pageName(name)
  const design = join(project.root, 'design')
  const target = next && pageDir(next)
  if (!next || !target || target === design) return { error: 'Use a different page name.' }
  if (next === id) return { id }
  if (isDir(target)) return { error: `A page called “${next}” already exists.` }
  const moves: [string, string][] = [] // project-relative [from, to]
  if (id) {
    const dir = pageDir(id)
    if (!dir || dir === design || !isDir(dir)) return { error: 'Unknown page' }
    const files = (await fs.readdir(dir)).filter((f) => /\.html?$/i.test(f))
    await fs.rename(dir, target)
    for (const f of files) moves.push([`design/${id}/${f}`, `design/${next}/${f}`])
  } else {
    const files = (await fs.readdir(design)).filter((f) => /\.html?$/i.test(f))
    await fs.mkdir(target)
    for (const f of files) {
      const html = await fs.readFile(join(design, f), 'utf8')
      // One folder deeper: every relative "../" link in src/href attributes needs another "../".
      const fixed = html.replace(/(\s(?:href|src)=["'])\.\.\//gi, '$1../../')
      await fs.writeFile(join(target, f), fixed, { flag: 'wx' })
      await fs.rm(join(design, f))
      moves.push([`design/${f}`, `design/${next}/${f}`])
    }
  }
  const layout = await readLayout()
  let changed = false
  for (const [from, to] of moves) {
    if (layout[from]) {
      layout[to] = layout[from]
      delete layout[from]
      changed = true
    }
  }
  if (changed) await fs.writeFile(layoutPath(), JSON.stringify(layout, null, 2) + '\n')
  await moveCommentFiles(project.root, moves)
  return { id: next }
}

/**
 * Deletes a page by moving it to the system Trash (recoverable): the design/<page> folder,
 * or for "Page 1" (id '') the frame files directly in design/. Drops their saved positions.
 */
async function trashPage(id: string): Promise<{ frames: number } | { error: string }> {
  if (id === COMPONENTS_PAGE) return { error: 'Delete components one by one (select a component and press Delete).' }
  const dir = pageDir(id)
  if (!project || !dir) return { error: 'Unknown page' }
  // A named page must be a real subfolder, never design/ itself (e.g. id ".").
  if (id && (dir === join(project.root, 'design') || !isDir(dir))) return { error: 'Unknown page' }
  const rel = (f: string) => relative(project!.root, f).split(sep).join('/')
  let removed: string[]
  if (id) {
    removed = (await fs.readdir(dir).catch(() => [] as string[])).filter((f) => /\.html?$/i.test(f)).map((f) => rel(join(dir, f)))
    await shell.trashItem(dir)
  } else {
    const files = (await fs.readdir(dir).catch(() => [] as string[])).filter((f) => /\.html?$/i.test(f))
    for (const f of files) await shell.trashItem(join(dir, f))
    removed = files.map((f) => rel(join(dir, f)))
  }
  const layout = await readLayout()
  if (removed.some((f) => f in layout)) {
    for (const f of removed) delete layout[f]
    await fs.writeFile(layoutPath(), JSON.stringify(layout, null, 2) + '\n')
  }
  return { frames: removed.length }
}

// ---------- assets (images inserted into designs) ----------

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|avif)$/i

async function uniqueAssetName(dir: string, name: string) {
  const ext = extname(name)
  const base = basename(name, ext).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'image'
  let out = `${base}${ext.toLowerCase()}`
  for (let i = 2; await fs.access(join(dir, out)).then(() => true, () => false); i++) out = `${base}-${i}${ext.toLowerCase()}`
  return out
}

/** Copies image files into <project>/assets/; returns project-relative paths + sizes. */
async function importAssets(paths: string[]): Promise<{ path: string; width: number; height: number }[]> {
  if (!project) return []
  const dir = join(project.root, 'assets')
  await fs.mkdir(dir, { recursive: true })
  const out: { path: string; width: number; height: number }[] = []
  for (const p of paths.filter((x) => IMAGE_EXT.test(x))) {
    const name = await uniqueAssetName(dir, basename(p))
    await fs.copyFile(p, join(dir, name))
    const size = nativeImage.createFromPath(join(dir, name)).getSize()
    out.push({ path: `assets/${name}`, width: size.width || 400, height: size.height || 300 })
  }
  return out
}

/** Saves an image on the clipboard (e.g. a screenshot) as assets/pasted-N.png. */
async function clipboardImageToAsset(folder = 'assets') {
  if (!project) return null
  // Electron's clipboard is the async web-style API: find an image item and read its blob.
  for (const item of await clipboard.read()) {
    const type = item.types.find((t) => t.startsWith('image/'))
    if (!type) continue
    const blob = await item.getType(type)
    if (!(blob instanceof Blob)) continue
    const bytes = Buffer.from(await blob.arrayBuffer())
    const img = nativeImage.createFromBuffer(bytes)
    if (img.isEmpty()) continue
    const dir = join(project.root, folder)
    await fs.mkdir(dir, { recursive: true })
    const name = await uniqueAssetName(dir, 'pasted.png')
    await fs.writeFile(join(dir, name), img.toPNG())
    const { width, height } = img.getSize()
    return { path: `${folder}/${name}`, width, height }
  }
  return null
}

/** Moves a frame file to the system Trash (recoverable). */
async function trashFrame(file: string): Promise<boolean> {
  const p = designPath(file)
  if (!p) return false
  await shell.trashItem(p)
  return true
}

/** The node id on an element's start tag, if it has one. */
const nodeIdIn = (html?: string) => (html ? /^<[^>]*\sdata-node=["']([^"']+)/i.exec(html)?.[1] : undefined)

/**
 * Writes .canvas/selection.json for the agent; removes it when nothing is selected.
 * One layer: its fields at the top level. Several: `{ count, items: [...] }`.
 */
async function writeSelection(sel: Selection | Selection[] | null) {
  if (!project) return
  const p = join(project.root, '.canvas', 'selection.json')
  const list = (Array.isArray(sel) ? sel : sel ? [sel] : []).filter(Boolean)
  if (!list.length) {
    await fs.rm(p, { force: true })
    return
  }
  const describe = (s: Selection) => {
    const n = s.node
    return n
      ? {
          file: s.file,
          artboard: s.artboard,
          selector: n.selector,
          layerPath: n.path,
          tag: n.tag,
          ...(nodeIdIn(n.html) ? { node: nodeIdIn(n.html) } : {}),
          size: `${Math.round(n.rect.width)}x${Math.round(n.rect.height)}`,
          children: n.childCount,
          ...(n.locked ? { locked: true } : {}),
          html: n.html
        }
      : { file: s.file, artboard: s.artboard, selector: null, note: 'Whole artboard selected' }
  }
  const out = list.length === 1 ? describe(list[0]) : { count: list.length, items: list.map(describe) }
  await fs.mkdir(dirname(p), { recursive: true })
  await fs.writeFile(p, JSON.stringify(out, null, 2) + '\n')
}

/** CSS variables declared in tokens.css, in file order. */
async function listTokens(): Promise<Token[]> {
  if (!project) return []
  const css = await fs.readFile(join(project.root, 'tokens.css'), 'utf8').catch(() => '')
  const out: Token[] = []
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    if (!out.some((t) => t.name === m[1])) out.push({ name: m[1], value: m[2].trim() })
  }
  return out
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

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
          file: `${pagePrefix(page)}${f}`,
          name: title || basename(f, '.html'),
          ...parseSize(head),
          ...parseGrid(head),
          ...parseFlow(head),
          version: `${Math.round(st.mtimeMs)}-${Math.round(tokensV)}`
        }
      } catch {
        return null // deleted between readdir and read
      }
    })
  )
  return boards.filter((b): b is Artboard => b !== null)
}

/** Writes the shader runtime into the project (always the app's current version). */
async function installShaders(root: string) {
  const p = join(root, SHADER_SCRIPT)
  if ((await fs.readFile(p, 'utf8').catch(() => null)) === SHADERS_JS) return
  await fs.mkdir(dirname(p), { recursive: true })
  await fs.writeFile(p, SHADERS_JS)
}

function injectInspector(html: string) {
  // data-shifty: the frame's own refresh (DOM patch after a file change) leaves this script alone.
  const tag = `<script data-shifty>${INSPECTOR_JS}</script>`
  const i = html.search(/<\/body>(?![\s\S]*<\/body>)/i)
  return i === -1 ? html + tag : html.slice(0, i) + tag + html.slice(i)
}

// Chromium doesn't cache responses of this custom scheme (it never sends If-None-Match, checked
// 2026-12-11), so the 3 MB shader runtime is fetched on every frame load. The fix is loading
// frames less: a file change patches the frame's DOM instead of reloading it (see `refresh`).
const scriptResponse = (body: string) => new Response(body, { headers: { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' } })

/**
 * Outlines layers in a preview frame: ?mark=<data-mid>,… (merge previews) and
 * ?hl=[{"s": selector, "k": "added" | "changed" | "removed"}] (changes, Compare).
 */
function withHighlights(html: string, url: URL): string {
  const marks = (url.searchParams.get('mark') ?? '').split(',').filter((m) => /^[\w-]+$/.test(m))
  let list: { s: string; k: string }[] = []
  try {
    list = JSON.parse(url.searchParams.get('hl') ?? '[]')
  } catch {
    list = []
  }
  const color: Record<string, string> = { added: '#22c55e', changed: '#f5a524', removed: '#ef4444' }
  const rules = list
    .filter((h) => typeof h?.s === 'string' && /^body( > [a-z0-9-]+:nth-child\(\d+\))*$/i.test(h.s) && h.s !== 'body')
    .map((h) => `${h.s}{outline:2px solid ${color[h.k] ?? color.changed} !important;outline-offset:1px !important;}`)
  let css = highlightCss(marks) + (rules.length ? `<style data-shifty-hl>${rules.join('')}</style>` : '')
  // ?measure=1: the frame answers {dc:'focusAsk', sel} with one box around those layers, so a
  // before/after view can zoom both sides to them without loading the frame again.
  if (url.searchParams.get('measure') === '1')
    css += `<script data-shifty-hl>{let ready=false,ask=null;const send=(sel)=>{let a=1/0,b=1/0,c=-1/0,d=-1/0;try{for(const e of document.querySelectorAll(sel)){const r=e.getBoundingClientRect();a=Math.min(a,r.left);b=Math.min(b,r.top);c=Math.max(c,r.right);d=Math.max(d,r.bottom)}}catch{}const f=a<1/0;parent.postMessage({dc:'focusRect',sel,found:f,x:f?a+scrollX:0,y:f?b+scrollY:0,w:f?c-a:0,h:f?d-b:0},'*')};addEventListener('load',()=>setTimeout(()=>{ready=true;if(ask)send(ask)},60));addEventListener('message',(m)=>{if(m.source!==parent||!m.data||m.data.dc!=='focusAsk'||typeof m.data.sel!=='string')return;if(ready)send(m.data.sel);else ask=m.data.sel})}</script>`
  if (!css) return html
  // Tells the viewer where the first outlined layer is, so it can scroll to it.
  const first = marks.length ? `[data-mid="${marks[0]}"]` : rules.length ? list[0].s : ''
  if (first)
    css += `<script data-shifty-hl>addEventListener('load',()=>{const e=document.querySelector(${JSON.stringify(first)});if(e){const r=e.getBoundingClientRect();parent.postMessage({dc:'markRect',href:location.href,y:r.top+scrollY,h:r.height},'*')}})</script>`
  const i = html.search(/<\/head>/i)
  return i === -1 ? css + html : html.slice(0, i) + css + html.slice(i)
}

/** A version of a file for a preview: frames get their highlights, the rest is sent as is. */
function previewResponse(body: Uint8Array | string, rel: string, url: URL) {
  const type = MIME[extname(rel).toLowerCase()] ?? 'application/octet-stream'
  const headers = { 'Content-Type': type, 'Cache-Control': 'no-store' }
  if (/\.html?$/i.test(rel)) return new Response(withHighlights(typeof body === 'string' ? body : Buffer.from(body).toString('utf8'), url), { headers })
  return new Response(typeof body === 'string' ? body : new Uint8Array(body), { headers })
}

function registerCanvasProtocol() {
  protocol.handle('canvas', async (req) => {
    // canvas://project/… = the open project; canvas://recent-N/… = Home screen previews.
    const url = new URL(req.url)
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '')
    const typeOf = (p: string) => MIME[extname(p).toLowerCase()] ?? 'application/octet-stream'
    const text = (body: string, p: string) => new Response(body, { headers: { 'Content-Type': typeOf(p), 'Cache-Control': 'no-store' } })
    // canvas://template-<id>/… = New project previews (bundled template files).
    const tpl = /^template-([a-z0-9-]+)$/.exec(url.hostname)
    if (tpl) {
      if (rel === SHADER_SCRIPT) return scriptResponse(SHADERS_JS)
      const body = templateFile(tpl[1], rel)
      if (body === null) return new Response('Not found', { status: 404 })
      return new Response(typeof body === 'string' ? body : new Uint8Array(body), { headers: { 'Content-Type': typeOf(rel), 'Cache-Control': 'no-store' } })
    }
    // canvas://history-<id>/… = a version-history snapshot (anything it doesn't have, e.g. images,
    // comes from the project as it is now). Present mode and the canvas inject the inspector.
    const hist = /^history-([\w-]+)$/.exec(url.hostname)
    if (hist && project) {
      const body = await history.snapshotFile(project.root, hist[1], rel)
      if (body !== null) return text(body, rel)
    }
    // canvas://githead/… = a file as it was at the last saved version (Source control's diff view);
    // anything that didn't change, e.g. images, comes from the project as it is now.
    if (url.hostname === 'githead' && project) {
      const body = await gitops.readBytesAtHead(project.root, rel)
      if (body !== null) return previewResponse(body, rel, url)
    }
    // canvas://merge-ours|theirs|result/… = the versions of a merge with conflicts (layers marked
    // with data-mid); canvas://ref-<oid>/… = a file at a version (Compare, pull requests).
    const mergeSide = /^merge-(ours|theirs|result)$/.exec(url.hostname)?.[1] as 'ours' | 'theirs' | 'result' | undefined
    if (mergeSide && project) {
      const body = await gitops.mergePreview(project.root, mergeSide, rel)
      if (body !== null) return previewResponse(body, rel, url)
    }
    const refOid = /^ref-([0-9a-f]{40})$/.exec(url.hostname)?.[1]
    if (refOid && project) {
      const body = await gitops.readBytesAt(project.root, refOid, rel)
      if (body !== null) return previewResponse(body, rel, url)
    }
    const recent = /^recent-(\d+)$/.exec(url.hostname)
    const fromProject = url.hostname === 'project' || url.hostname === 'githead' || !!mergeSide || !!refOid || hist
    const root = recent ? recentRoots[Number(recent[1])] : fromProject ? project?.root : undefined
    if (!root) return new Response('Not found', { status: 404 })
    const abs = resolve(root, rel)
    if (abs !== root && !abs.startsWith(root + sep)) {
      return new Response('Forbidden', { status: 403 })
    }
    // A frame that uses shader fills before the runtime was written (e.g. the agent added one):
    // serve the app's copy so it still renders.
    if (rel === SHADER_SCRIPT) return scriptResponse(existsSync(abs) ? await fs.readFile(abs, 'utf8').catch(() => SHADERS_JS) : SHADERS_JS)
    try {
      const raw = await fs.readFile(abs)
      const frameFile = /^(design\/.+|components\/[^/]+)\.html?$/i.test(rel)
      if (frameFile && url.hostname !== 'project' && !recent && !hist) return previewResponse(raw, rel, url)
      const body: BodyInit = !recent && !hist && frameFile ? injectInspector(withHighlights(raw.toString('utf8'), url)) : new Uint8Array(raw)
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

// ---------- components ----------

/**
 * "Create component": copies the layer into components/<name>.html (links rebased, placement
 * left on the instance) and turns the layer into the first instance of it.
 */
async function createComponent(file: string, selector: string, title: string, width: number, height: number) {
  if (!project) throw new Error('No project open')
  if (!designPath(file) || components.isComponentFile(file)) throw new Error('Select a layer in a frame first')
  const root = project.root
  const element = await readSource(root, file, selector)
  if (/\bdata-component=/.test(element.slice(0, element.indexOf('>')))) throw new Error('This layer is already a component instance')
  const name = await components.freeName(root, title)
  const main = components.asMainElement(components.rebaseLinks(element, components.depthOf(file), 1))
  await fs.mkdir(join(root, components.COMPONENTS_DIR), { recursive: true })
  await fs.writeFile(join(root, components.COMPONENTS_DIR, `${name}.html`), components.componentDocument(title, main, width, height), { flag: 'wx' })
  const r = await applyEdits(root, file, [{ kind: 'attr', selector, name: 'data-component', value: name }])
  return { name, ...r }
}

/** Detach (plain layers again) or reset overrides (rebuilt from the main) for one instance. */
async function rewriteInstance(file: string, selector: string, mode: 'detach' | 'reset') {
  if (!project) return { error: 'No project open' }
  try {
    const root = project.root
    const old = await readSource(root, file, selector)
    const name = /\bdata-component=["']([^"']+)["']/.exec(old.slice(0, old.indexOf('>')))?.[1]
    if (!name) return { error: 'Not a component instance' }
    const stripped = old.replace(/\s+data-override=(["'])[^"']*\1/g, '')
    let html: string
    if (mode === 'detach') html = stripped.replace(/^(<[a-z0-9-]+)\s+data-component=(["'])[^"']*\2/i, '$1')
    else {
      const main = (await components.readMains(root)).get(name)
      if (!main) return { error: `The main component “${name}” is missing (components/${name}.html)` }
      html = components.buildInstance(main, name, stripped, components.depthOf(file))
    }
    return await applyEdits(root, file, [{ kind: 'replace', selector, html }])
  } catch (e) {
    return { error: errorText(e) }
  }
}

// ---------- terminal ----------

/**
 * Starts (or restarts) terminal session `id`: the user's login shell in the project folder,
 * optionally launching an agent CLI in it. Only known agent names are accepted.
 */
const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
/** PowerShell single-quoted string: only ' needs escaping (doubled). */
const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`

function startPty(id: string, cols: number, rows: number, agent?: string, prompt?: string) {
  terms.get(id)?.kill()
  const cwd = project?.root ?? homedir()
  const sh = userShell()
  const launch = !!agent && AGENT_CANDIDATES.includes(agent)
  // Run the agent as the shell's command (no echoed keystrokes); drop into a normal
  // login shell when it exits so the tab stays usable.
  // An initial prompt is passed as the agent's first argument (claude "…", codex "…").
  // On Windows the agent runs inside PowerShell (-NoExit keeps the tab usable afterwards).
  const quote = isWin ? psQuote : shQuote
  const cmd = prompt ? [agent, PROMPT_FLAG[agent ?? ''], quote(prompt)].filter(Boolean).join(' ') : agent
  const args = isWin
    ? ['-NoLogo', ...(launch ? ['-NoExit', '-Command', `& ${cmd}`] : [])]
    : launch
      ? ['-ilc', `${cmd}; exec ${sh} -l`]
      : ['-l']
  const t = pty.spawn(sh, args, {
    name: 'xterm-256color',
    cols: Math.max(cols, 2),
    rows: Math.max(rows, 2),
    cwd,
    env: {
      ...(process.env as Record<string, string>),
      // `canvas icon …` etc. for the agent: the script dir goes first on PATH.
      ...(cli
        ? { PATH: `${cli.binDir}${isWin ? ';' : ':'}${process.env.PATH ?? ''}`, SHIFTY_URL: cli.url, SHIFTY_TOKEN: cli.token }
        : {}),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: 'shifty'
    }
  })
  terms.set(id, t)
  t.onData((d) => {
    if (terms.get(id) === t) win?.webContents.send('pty:data', id, d)
  })
  t.onExit(({ exitCode }) => {
    if (terms.get(id) !== t) return // replaced by a newer shell
    terms.delete(id)
    win?.webContents.send('pty:exit', id, exitCode)
  })
}

function killPty(id: string) {
  const t = terms.get(id)
  terms.delete(id)
  t?.kill()
}

/** Finds installed agent CLIs using the user's interactive login shell PATH. */
function detectAgents(): Promise<string[]> {
  if (isWin) {
    // where.exe exits non-zero if any name is missing but still prints the ones it found.
    return new Promise((done) => {
      execFile('where.exe', AGENT_CANDIDATES, { timeout: 6000 }, (_err, stdout) => {
        const found = new Set(
          String(stdout ?? '').split(/\r?\n/).map((p) => basename(p.trim()).replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase())
        )
        done(AGENT_CANDIDATES.filter((c) => found.has(c)))
      })
    })
  }
  const script = AGENT_CANDIDATES.map((c) => `command -v ${c} >/dev/null 2>&1 && echo ${c}`).join('; ')
  return new Promise((done) => {
    execFile(userShell(), ['-ilc', script], { timeout: 6000 }, (_err, stdout) => {
      const found = new Set(String(stdout ?? '').split('\n').map((s) => s.trim()))
      done(AGENT_CANDIDATES.filter((c) => found.has(c)))
    })
  })
}

// ---------- IPC ----------

/** Until when file changes count as the app's own writes (see the IPC wrapper below). */
let appWriteUntil = 0
/** Writing handlers still running (their writes count as the app's however long they take). */
let appWriting = 0
const MUTATING = /^(fonts:install|edit:(apply|undo|redo)|artboard:create|frame:|page:|design:(setToken|deleteToken|renameToken|writeMd|createMd)|project:(create|scaffold)|assets:|refs:|components:(create|detach|reset)|history:restore|nodes:ensure|git:(sync|publish|switch|discard|mergeFinish))/

/** The repo's star count, fetched once per launch (null when offline or rate-limited). */
let starsPromise: Promise<number | null> | null = null
const githubStars = () =>
  (starsPromise ??= net
    .fetch('https://api.github.com/repos/konpeeyush/shifty', { headers: { Accept: 'application/vnd.github+json' } })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => (typeof j?.stargazers_count === 'number' ? j.stargazers_count : null))
    .catch(() => null))

function registerIpc() {
  csync.onCommentsSynced((root, list, st) => {
    if (project?.root === root) win?.webContents.send('comments:synced', list, st)
  })
  // Wrap handlers that write project files so the watcher can tell app writes from agent writes.
  const handle = (channel: string, fn: (e: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown) =>
    ipcMain.handle(channel, async (e, ...args) => {
      const mutating = MUTATING.test(channel)
      // Open for the whole call (Sync can spend seconds on the network before it writes), then a moment more.
      if (mutating) appWriting++
      try {
        return await fn(e, ...args)
      } finally {
        if (mutating) {
          appWriting--
          appWriteUntil = Date.now() + 1500
        }
      }
    })
  handle('project:get', () => project)
  handle('project:open', async () => {
    const res = await dialog.showOpenDialog(win!, {
      title: 'Open project folder',
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || !res.filePaths[0]) return project
    await setProject(res.filePaths[0])
    return project
  })
  handle('recents:list', () => listRecents())
  handle('recents:remove', (_e, root: string) => removeRecent(String(root)))
  handle('project:openPath', async (_e, root: string) => {
    if (!isDir(String(root))) return { error: 'That folder no longer exists.' }
    await setProject(String(root))
    return {}
  })
  handle('project:close', () => closeProject())
  handle('project:create', async (_e, template?: string, github?: { private: boolean }) => {
    try {
      return await createProject(template ? String(template) : undefined, github ? { private: !!github.private } : undefined)
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('shell:reveal', (_e, root: string) => isDir(String(root)) && shell.showItemInFolder(String(root)))
  handle('project:artboards', (_e, page: string) => listArtboards(page ?? ''))
  handle('project:pages', () => listPages())
  handle('page:create', (_e, name: string) => createPage(String(name ?? '')))
  handle('page:trash', (_e, id: string) => trashPage(String(id ?? '')))
  handle('page:rename', async (_e, id: string, name: string) => {
    try {
      return await renamePage(String(id ?? ''), String(name ?? ''))
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('artboard:create', (_e, page: string, preset: FramePreset) => createArtboard(page ?? '', preset))
  handle('selection:set', (_e, sel: Selection | Selection[] | null) => writeSelection(sel))
  handle('guides:get', async (_e, page: string) => (await readGuides())[String(page ?? '')] ?? { x: [], y: [] })
  handle('guides:set', (_e, page: string, guides: Guides) => writeGuides(String(page ?? ''), guides))
  handle('tokens:list', () => listTokens())
  // ---------- components (#8) ----------
  handle('components:list', () => (project ? components.listComponents(project.root) : []))
  handle('components:create', async (_e, file: string, selector: string, title: string, width: number, height: number) => {
    try {
      return await createComponent(String(file), String(selector), String(title || 'Component'), Number(width) || 320, Number(height) || 200)
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('components:instance', async (_e, name: string, file: string) => {
    if (!project) return null
    const main = (await components.readMains(project.root)).get(String(name))
    return main ? components.buildInstance(main, String(name), null, components.depthOf(String(file))) : null
  })
  handle('components:detach', (_e, file: string, selector: string) => rewriteInstance(String(file), String(selector), 'detach'))
  handle('components:reset', (_e, file: string, selector: string) => rewriteInstance(String(file), String(selector), 'reset'))
  // ---------- prototype (#9) ----------
  handle('project:frames', async () => {
    if (!project) return []
    const out: { file: string; name: string; page: string; width: number; height: number; flow?: string }[] = []
    for (const p of await listPages()) {
      if (p.id === COMPONENTS_PAGE) continue
      for (const a of await listArtboards(p.id)) out.push({ file: a.file, name: a.name, page: p.name, width: a.width, height: a.height, flow: a.flow })
    }
    return out
  })
  handle('window:setFullScreen', (_e, on: boolean) => win?.setFullScreen(!!on))
  // ---------- comments (#10) ----------
  handle('comments:list', () => (project ? readComments(project.root) : []))
  // In a GitHub-linked project each change is mirrored to the comment's issue in the background;
  // the result arrives as 'comments:synced'.
  handle('comments:add', async (_e, c: Partial<Comment>) => {
    if (!project) return null
    const root = project.root
    const item = await addComment(root, c)
    csync.commentAdded(root, item).catch(() => undefined)
    return item
  })
  handle('comments:update', async (_e, patches: { id: string; patch: Partial<Comment> }[]) => {
    if (!project || !Array.isArray(patches)) return []
    const root = project.root
    const before = await readComments(root)
    const after = await updateComments(root, patches.map((p) => ({ id: String(p.id), patch: p.patch ?? {} })))
    csync.commentsPatched(root, before, after).catch(() => undefined)
    return after
  })
  handle('comments:remove', async (_e, id: string) => {
    if (!project) return []
    const root = project.root
    const gone = (await readComments(root)).find((c) => c.id === String(id))
    const list = await removeComment(root, String(id))
    if (gone) csync.commentRemoved(root, gone).catch(() => undefined)
    return list
  })
  // Ask: a picture of the selection as it looks on the canvas right now, for the Ask modal.
  handle('canvas:capture', async (e, r: { x: number; y: number; width: number; height: number }) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (!w || !(r?.width > 0) || !(r?.height > 0)) return null
    const rect = { x: Math.max(0, Math.round(r.x)), y: Math.max(0, Math.round(r.y)), width: Math.round(r.width), height: Math.round(r.height) }
    const img = await w.webContents.capturePage(rect)
    return img.isEmpty() ? null : img.toDataURL()
  })
  handle('comments:syncState', () => (project ? csync.syncState(project.root) : null))
  handle('comments:sync', () => (project ? csync.pull(project.root) : null))
  handle('comments:share', (_e, keep: boolean) => onRepo((root) => (keep ? csync.keepLocal(root) : csync.shareAll(root))))
  handle('comments:reply', (_e, id: string, body: string) => onRepo((root) => csync.reply(root, String(id), String(body ?? ''))))
  // ---------- version history (#14) ----------
  handle('history:list', () => (project ? history.listSnapshots(project.root) : []))
  handle('history:snapshot', async (_e, reason: Snapshot['reason'], name?: string) => {
    if (!project) return null
    const s = await history.snapshot(project.root, reason === 'before-agent' ? 'before-agent' : 'manual', name ? String(name).slice(0, 80) : undefined)
    if (s) win?.webContents.send('history:changed')
    return s
  })
  handle('history:rename', (_e, id: string, name: string) => (project ? history.renameSnapshot(project.root, String(id), String(name ?? '')) : []))
  handle('history:compare', (_e, id: string) => (project ? history.compareWithNow(project.root, String(id)) : null))
  handle('history:restore', async (_e, id: string, file?: string) => {
    if (!project) return { error: 'No project open' }
    try {
      const files = await history.restoreSnapshot(project.root, String(id), file ? String(file) : undefined)
      resetHistory() // the undo stack no longer matches the files
      win?.webContents.send('history:changed')
      return { files }
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  // ---------- templates (#15) ----------
  handle('templates:list', () => listTemplates())
  // ---------- design context (Design tab) ----------
  const inProject = <T,>(fn: (root: string) => Promise<T>) => async () => {
    if (!project) return { error: 'No project open' }
    try {
      return { ok: await fn(project.root) }
    } catch (e) {
      return { error: errorText(e) }
    }
  }
  handle('design:tokens', () => (project ? design.readTokens(project.root) : { tokens: [], hasDark: false, exists: false }))
  handle('design:setToken', (_e, name: string, value: string, mode: 'light' | 'dark') =>
    inProject((root) => design.editTokens(root, (css) => design.setTokenCss(css, String(name), String(value), mode)))()
  )
  handle('design:deleteToken', (_e, name: string) =>
    inProject((root) => design.editTokens(root, (css) => design.deleteTokenCss(css, String(name))))()
  )
  handle('design:renameToken', (_e, from: string, to: string) =>
    inProject((root) => design.renameToken(root, String(from), String(to)))()
  )
  handle('design:readMd', () => (project ? design.readDesignMd(project.root) : null))
  handle('design:writeMd', (_e, text: string) => inProject((root) => design.writeDesignMd(root, String(text)))())
  handle('design:createMd', () =>
    inProject(async (root) => {
      if ((await design.readDesignMd(root)) === null) await design.writeDesignMd(root, design.DESIGN_MD_TEMPLATE)
      return design.readDesignMd(root)
    })()
  )
  handle('refs:list', () => (project ? design.listReferences(project.root) : []))
  handle('refs:addImages', (_e, paths: string[]) => inProject((root) => design.addReferenceImages(root, paths.map(String)))())
  handle('refs:pickImages', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Add references',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif'] }]
    })
    return r.canceled ? { ok: [] } : inProject((root) => design.addReferenceImages(root, r.filePaths))()
  })
  handle('refs:addLink', (_e, url: string, title: string) => inProject((root) => design.addReferenceLink(root, String(url), String(title ?? '')))())
  handle('refs:update', (_e, id: string, p: { title?: string; note?: string }) =>
    inProject((root) => design.updateReference(root, String(id), { title: p?.title, note: p?.note }))()
  )
  handle('refs:remove', (_e, id: string) => inProject((root) => design.removeReference(root, String(id), (p) => shell.trashItem(p)))())
  handle('refs:clipboardImage', async () => {
    const a = await clipboardImageToAsset('references')
    return a ? inProject((root) => design.listReferences(root))() : { ok: null }
  })
  // Node ids for layers handed to the agent (see nodes.ts).
  // ---------- GitHub + source control ----------
  let signInCancelled = false
  // Rejects when GitHub can't be reached, so the window doesn't take that for a sign-out.
  handle('github:user', () => gh.checkUser())
  handle('github:deviceStart', async () => {
    signInCancelled = false
    try {
      return { code: await gh.startDeviceFlow() }
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('github:deviceFinish', async (_e, code: gh.DeviceCode) => {
    try {
      return { user: await gh.finishDeviceFlow(code, () => signInCancelled) }
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('github:deviceCancel', () => void (signInCancelled = true))
  handle('github:signOut', () => gh.signOut())
  handle('github:repos', async () => {
    try {
      return { repos: await gh.listRepos() }
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('project:clone', async (_e, fullName: string, cloneUrl: string, defaultBranch?: string) => {
    try {
      return { project: await cloneProject(String(fullName), String(cloneUrl), defaultBranch ? String(defaultBranch) : undefined) }
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('git:status', () => (project ? gitops.status(project.root) : null))
  handle('git:history', async () => {
    if (!project) return []
    const log = await gitops.history(project.root)
    const repo = await gitops.githubRepoOf(project.root)
    const avatars = await gh.commitAvatars(repo?.fullName, repo?.branch, log).catch(() => new Map<string, string>())
    return log.map((c) => ({ ...c, avatarUrl: avatars.get(c.oid) }))
  })
  /** Runs a source-control action that needs the signed-in user; errors come back as text. */
  const withUser = async <T,>(fn: (root: string, user: gh.GitHubUser) => Promise<T>) => {
    if (!project) return { error: 'No project open' }
    const user = await gh.currentUser()
    if (!user) return { error: 'Sign in to GitHub first' }
    try {
      return { ok: await fn(project.root, user) }
    } catch (e) {
      return { error: errorText(e) }
    }
  }
  handle('git:commit', (_e, message: string) => withUser((root, user) => gitops.commitAll(root, String(message ?? ''), user)))
  handle('git:sync', async () => {
    const r = await withUser((root, user) => gitops.sync(root, user))
    // Sync also brings collaborators' comments (GitHub issues).
    if (r.ok && project) csync.pull(project.root).catch(() => undefined)
    return r
  })
  /** Runs a source-control action on the open project; errors come back as text. */
  const onRepo = async <T,>(fn: (root: string) => Promise<T>) => {
    if (!project) return { error: 'No project open' }
    try {
      return { ok: await fn(project.root) }
    } catch (e) {
      return { error: errorText(e) }
    }
  }
  handle('git:layerChanges', () => (project ? gitops.layerChanges(project.root) : []))
  handle('git:merge', () => (project ? gitops.mergeSession(project.root) : null))
  handle('git:mergeChoose', (_e, id: string, choice: MergeChoice | null) => onRepo((root) => gitops.chooseInMerge(root, String(id), choice ?? null)))
  handle('git:mergeFinish', async () => {
    const r = await withUser((root, user) => gitops.finishMerge(root, user))
    if (r.ok && project) csync.pull(project.root).catch(() => undefined)
    return r
  })
  handle('git:mergeCancel', () => onRepo((root) => gitops.cancelMerge(root)))
  handle('git:fileAt', async (_e, oid: string, path: string) => {
    if (!project || !/^[0-9a-f]{40}$/.test(String(oid))) return null
    const b = await gitops.readBytesAt(project.root, String(oid), String(path))
    return b ? Buffer.from(b).toString('utf8') : null
  })
  handle('git:compare', (_e, from: string, to: string, sinceSplit?: boolean) => onRepo((root) => gitops.compareBranches(root, String(from), String(to), !!sinceSplit)))
  /** The current branch's pull request and the repo's default branch (pull requests go into it). */
  const defaultBranches = new Map<string, string>()
  handle('github:pull', async () => {
    if (!project) return { error: 'No project open' }
    const repo = await gitops.githubRepoOf(project.root)
    if (!repo?.branch) return { ok: null }
    try {
      if (!defaultBranches.has(repo.fullName)) defaultBranches.set(repo.fullName, (await gh.repoInfo(repo.fullName)).defaultBranch)
      const base = defaultBranches.get(repo.fullName)!
      const pr = repo.branch === base ? null : await gh.pullForBranch(repo.fullName, repo.branch)
      return { ok: { pr, defaultBranch: base, branch: repo.branch, repo: repo.fullName } }
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('github:createPull', (_e, opts: { title: string; body: string; base: string; draft: boolean }) =>
    withUser(async (root) => {
      const repo = await gitops.githubRepoOf(root)
      if (!repo) throw new Error('This project isn’t on GitHub')
      const head = await gitops.pushBranch(root)
      if (head === opts.base) throw new Error('Switch to the branch with your changes first')
      return gh.createPull(repo.fullName, { title: String(opts.title).trim() || head, body: String(opts.body ?? ''), head, base: String(opts.base), draft: !!opts.draft })
    })
  )
  // Publish preview (GitHub Pages): the latest saved version as a view-only site.
  handle('preview:info', async () => {
    if (!project) return { error: 'No project open' }
    // Another project may be opened while GitHub answers.
    const root = project.root
    const repo = await gitops.githubRepoOf(root)
    if (!repo) return { ok: null }
    try {
      const info = await pages.previewInfo(repo.fullName)
      csync.setPreviewUrl(root, info?.url ?? null)
      return { ok: info }
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('preview:publish', () =>
    withUser(async (root, user) => {
      const name = project?.root === root ? project.name : basename(root)
      const repo = await gitops.githubRepoOf(root)
      if (!repo) throw new Error('This project isn’t on GitHub')
      const info = await pages.publishPreview(root, user, repo, name)
      csync.setPreviewUrl(root, info.url)
      return info
    })
  )
  handle('git:branches', () => (project ? gitops.branches(project.root) : []))
  handle('git:switch', (_e, name: string) => onRepo((root) => gitops.switchBranch(root, String(name))))
  handle('git:createBranch', (_e, name: string) => onRepo((root) => gitops.createBranch(root, String(name ?? ''))))
  handle('git:discard', (_e, path: string) => onRepo((root) => gitops.discard(root, String(path))))
  /** A changed file's text at the last saved version and now (null = didn't exist), for the diff view. */
  handle('git:fileDiff', async (_e, path: string) => {
    if (!project) return null
    const rel = String(path)
    const abs = resolve(project.root, rel)
    if (!abs.startsWith(project.root + sep)) return null
    const now = await fs.readFile(abs, 'utf8').catch(() => null)
    return { before: await gitops.readAtHead(project.root, rel), after: now }
  })
  handle('git:publish', (_e, opts: { name: string; private: boolean }) =>
    withUser(async (root, user) => {
      const repo = await gh.createRepo(String(opts.name), !!opts.private, 'Designed with Shifty')
      await gitops.publish(root, repo.cloneUrl, user)
      return repo
    })
  )
  handle('nodes:html', async (_e, ids: string[]) => (project ? Promise.all(ids.map(async (id) => (await findNode(project!.root, id))[0]?.html ?? null)) : ids.map(() => null)))
  handle('nodes:ensure', async (_e, items: { file: string; selector: string }[]) => (project ? ensureNodeIds(project.root, items) : items.map(() => null)))
  handle('edit:apply', async (_e, file: string, ops: EditOp[]) => {
    if (!project) return { error: 'No project open' }
    try {
      return await applyEdits(project.root, file, ops)
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('edit:source', async (_e, file: string, selector: string) => {
    if (!project) return { error: 'No project open' }
    try {
      return { html: await readSource(project.root, file, selector) }
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('edit:moveAcross', async (_e, move: MoveAcross) => {
    if (!project) return { error: 'No project open' }
    try {
      return await moveAcrossFiles(project.root, move)
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('clipboard:write', (_e, text: string) => clipboard.writeText(String(text)))
  handle('clipboard:read', () => clipboard.readText())
  handle('frame:duplicate', (_e, file: string) => duplicateFrame(file))
  handle('frame:trash', (_e, file: string) => trashFrame(file))
  handle('layout:get', () => readLayout())
  handle('layout:set', (_e, positions: Positions) => writeLayout(positions))
  handle('edit:undo', () => (project ? undo(project.root).catch((e) => ({ file: null, error: errorText(e) })) : null))
  handle('edit:redo', () => (project ? redo(project.root).catch((e) => ({ file: null, error: errorText(e) })) : null))
  handle('project:status', () => (project ? projectStatus(project.root) : null))
  handle('project:scaffold', () => (project ? scaffoldProject(project.root) : []))
  handle('agents:detect', () => detectAgents())
  handle('pty:start', (_e, id: string, cols: number, rows: number, agent?: string, prompt?: string) =>
    startPty(String(id), cols, rows, agent, prompt ? String(prompt) : undefined)
  )
  handle('assets:import', (_e, paths: string[]) => importAssets(paths.map(String)))
  handle('assets:pick', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Insert image',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif'] }]
    })
    return r.canceled ? [] : importAssets(r.filePaths)
  })
  handle('assets:clipboardImage', () => clipboardImageToAsset('assets'))
  handle('github:stars', () => githubStars())
  handle('icons:sets', () => Object.values(iconSets()).map((s) => ({ id: s.id, label: s.label, license: s.license, count: s.names.length })))
  handle('icons:search', (_e, set: string, query: string, limit: number) =>
    searchIcons(String(set), String(query ?? ''), Math.min(20000, Number(limit) || 200)).map((name) => ({ name, svg: iconSvg(String(set), name)! }))
  )
  handle('icons:svg', (_e, set: string, name: string, opts: { size?: number; stroke?: number; color?: string }) =>
    iconSvg(String(set), String(name), { size: Number(opts?.size) || undefined, stroke: Number(opts?.stroke) || undefined, color: opts?.color ? String(opts.color) : undefined })
  )
  handle('icons:projectSet', () => (project ? readIconSet(project.root) : 'hugeicons'))
  handle('icons:setProjectSet', (_e, set: string) => (project && iconSets()[String(set)] ? writeIconSet(project.root, String(set)) : undefined))
  handle('fonts:google', () => googleFonts())
  handle('fonts:preview', (_e, family: string) => previewFont(String(family)))
  handle('fonts:project', () => (project ? projectFonts(project.root) : { tokens: [], faces: [] }))
  handle('fonts:install', async (_e, family: string) => {
    if (!project) return { error: 'No project open' }
    try {
      return await installGoogleFont(project.root, String(family))
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('shader:install', () => (project ? installShaders(project.root) : undefined))
  handle('export:prefs', () => readExportPrefs())
  handle('export:run', async (_e, job: ExportJob, name: string) => {
    try {
      return await exportOne(job, String(name ?? 'export'))
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('export:page', async (_e, page: string, format: ExportFormat, scale: number) => {
    try {
      return await exportPage(String(page ?? ''), format, Number(scale))
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('export:code', async (_e, file: string, selector: string | null, tailwind: boolean) => {
    try {
      return { code: await exportCode(String(file), selector ? String(selector) : null, !!tailwind) }
    } catch (e) {
      return { error: errorText(e) }
    }
  })
  handle('shell:showItem', (_e, p: string) => existsSync(String(p)) && shell.showItemInFolder(String(p)))
  handle('window:isFullScreen', () => win?.isFullScreen() ?? false)
  ipcMain.on('pty:kill', (_e, id: string) => killPty(String(id)))
  ipcMain.on('pty:input', (_e, id: string, data: string) => terms.get(id)?.write(data))
  ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) => {
    if (cols > 0 && rows > 0) terms.get(id)?.resize(cols, rows)
  })
}

// ---------- window ----------

const rebuildMenu = () => buildMenu(() => win, checkForUpdatesFromMenu)

// Packaged builds take the icon from build/icon.icns; in dev, point the dock/window at the PNG.
const DEV_ICON = join(__dirname, '../../build/icon.png')

function createWindow() {
  win = new BrowserWindow({
    ...(app.isPackaged ? {} : { icon: DEV_ICON }),
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    title: 'Shifty',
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
  // macOS hides the traffic lights in full screen; the renderer drops their title-bar inset.
  win.on('enter-full-screen', () => win?.webContents.send('window:fullscreen', true))
  win.on('leave-full-screen', () => win?.webContents.send('window:fullscreen', false))
  win.on('closed', () => {
    win = null
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

async function initialProject(): Promise<string | undefined> {
  const flag = process.argv.find((a) => a.startsWith('--project='))?.slice('--project='.length)
  // Start on Home unless a project was named explicitly (flag / env, e.g. npm run dev:demo).
  const candidates = [flag, process.env.SHIFTY_PROJECT]
  return candidates.filter(Boolean).map((p) => resolve(p!)).find(isDir)
}

app.whenReady().then(async () => {
  if (!app.isPackaged && process.platform === 'darwin') app.dock?.setIcon(DEV_ICON)
  registerCanvasProtocol()
  registerIpc()
  onHistory((h) => win?.webContents.send('edit:history', h))
  cli = await startCli(join(app.getPath('userData'), 'bin'), () => project?.root ?? null, async (svg, name) =>
    win && !win.isDestroyed()
      ? win.webContents.executeJavaScript(`window.__shiftySvgToLayers?.(${JSON.stringify(svg)}, ${JSON.stringify(name)}) ?? null`)
      : null
  ).catch(() => null)
  setupUpdater(() => win)
  rebuildMenu()
  ipcMain.on('menu:state', (_e, next: Partial<MenuState>) => updateMenuState(next, rebuildMenu))
  const root = await initialProject()
  if (root) await setProject(root)
  createWindow()
})

app.on('window-all-closed', () => {
  for (const t of terms.values()) t.kill()
  terms.clear()
  watcher?.close()
  app.quit()
})
