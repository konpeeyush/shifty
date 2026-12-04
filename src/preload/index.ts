import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { Artboard, DesignToken, EditOp, ExportFormat, ExportJob, FramePreset, Guides, Page, Project, ProjectStatus, RecentProject, Reference, Selection, Token, UpdateState } from '../shared/types'

type Result<T> = { ok?: T; error?: string }

type Asset = { path: string; width: number; height: number }

type UndoResult = { file: string | null; error?: string } | null

function listener<T extends unknown[]>(channel: string) {
  return (cb: (...args: T) => void) => {
    const l = (_e: IpcRendererEvent, ...args: unknown[]) => cb(...(args as T))
    ipcRenderer.on(channel, l)
    return () => {
      ipcRenderer.removeListener(channel, l)
    }
  }
}

const api = {
  platform: process.platform,
  getProject: (): Promise<Project | null> => ipcRenderer.invoke('project:get'),
  openProject: (): Promise<Project | null> => ipcRenderer.invoke('project:open'),
  openProjectPath: (root: string): Promise<{ error?: string }> => ipcRenderer.invoke('project:openPath', root),
  closeProject: (): Promise<void> => ipcRenderer.invoke('project:close'),
  createProject: (): Promise<{ project?: Project | null; error?: string }> => ipcRenderer.invoke('project:create'),
  listRecents: (): Promise<RecentProject[]> => ipcRenderer.invoke('recents:list'),
  removeRecent: (root: string): Promise<void> => ipcRenderer.invoke('recents:remove', root),
  revealInFinder: (root: string): Promise<void> => ipcRenderer.invoke('shell:reveal', root),
  listArtboards: (page: string): Promise<Artboard[]> => ipcRenderer.invoke('project:artboards', page),
  listPages: (): Promise<Page[]> => ipcRenderer.invoke('project:pages'),
  createPage: (name: string): Promise<Page | null> => ipcRenderer.invoke('page:create', name),
  trashPage: (id: string): Promise<{ frames?: number; error?: string }> => ipcRenderer.invoke('page:trash', id),
  renamePage: (id: string, name: string): Promise<{ id?: string; error?: string }> =>
    ipcRenderer.invoke('page:rename', id, name),
  createArtboard: (page: string, preset: FramePreset): Promise<string | null> =>
    ipcRenderer.invoke('artboard:create', page, preset),
  setSelection: (sel: Selection | Selection[] | null): Promise<void> => ipcRenderer.invoke('selection:set', sel),
  getGuides: (page: string): Promise<Guides> => ipcRenderer.invoke('guides:get', page),
  setGuides: (page: string, guides: Guides): Promise<void> => ipcRenderer.invoke('guides:set', page, guides),
  listTokens: (): Promise<Token[]> => ipcRenderer.invoke('tokens:list'),
  designTokens: (): Promise<{ tokens: DesignToken[]; hasDark: boolean; exists: boolean }> => ipcRenderer.invoke('design:tokens'),
  setToken: (name: string, value: string, mode: 'light' | 'dark'): Promise<Result<void>> =>
    ipcRenderer.invoke('design:setToken', name, value, mode),
  deleteToken: (name: string): Promise<Result<void>> => ipcRenderer.invoke('design:deleteToken', name),
  renameToken: (from: string, to: string): Promise<Result<{ files: number }>> => ipcRenderer.invoke('design:renameToken', from, to),
  readDesignMd: (): Promise<string | null> => ipcRenderer.invoke('design:readMd'),
  writeDesignMd: (text: string): Promise<Result<void>> => ipcRenderer.invoke('design:writeMd', text),
  createDesignMd: (): Promise<Result<string | null>> => ipcRenderer.invoke('design:createMd'),
  listRefs: (): Promise<Reference[]> => ipcRenderer.invoke('refs:list'),
  addRefImages: (paths: string[]): Promise<Result<Reference[]>> => ipcRenderer.invoke('refs:addImages', paths),
  pickRefImages: (): Promise<Result<Reference[]>> => ipcRenderer.invoke('refs:pickImages'),
  addRefLink: (url: string, title: string): Promise<Result<Reference>> => ipcRenderer.invoke('refs:addLink', url, title),
  updateRef: (id: string, patch: { title?: string; note?: string }): Promise<Result<void>> =>
    ipcRenderer.invoke('refs:update', id, patch),
  removeRef: (id: string): Promise<Result<void>> => ipcRenderer.invoke('refs:remove', id),
  pasteRefImage: (): Promise<Result<Reference[] | null>> => ipcRenderer.invoke('refs:clipboardImage'),
  applyEdits: (file: string, ops: EditOp[]): Promise<{ error?: string; index?: number; selector?: string }> =>
    ipcRenderer.invoke('edit:apply', file, ops),
  readSource: (file: string, selector: string): Promise<{ html?: string; error?: string }> =>
    ipcRenderer.invoke('edit:source', file, selector),
  clipboardWrite: (text: string): Promise<void> => ipcRenderer.invoke('clipboard:write', text),
  clipboardRead: (): Promise<string> => ipcRenderer.invoke('clipboard:read'),
  duplicateFrame: (file: string): Promise<string | null> => ipcRenderer.invoke('frame:duplicate', file),
  trashFrame: (file: string): Promise<boolean> => ipcRenderer.invoke('frame:trash', file),
  getLayout: (): Promise<Record<string, { x: number; y: number }>> => ipcRenderer.invoke('layout:get'),
  setLayout: (positions: Record<string, { x: number; y: number }>): Promise<void> =>
    ipcRenderer.invoke('layout:set', positions),
  undo: (): Promise<UndoResult> => ipcRenderer.invoke('edit:undo'),
  redo: (): Promise<UndoResult> => ipcRenderer.invoke('edit:redo'),
  projectStatus: (): Promise<ProjectStatus | null> => ipcRenderer.invoke('project:status'),
  scaffoldProject: (): Promise<string[]> => ipcRenderer.invoke('project:scaffold'),
  detectAgents: (): Promise<string[]> => ipcRenderer.invoke('agents:detect'),
  ptyStart: (id: string, cols: number, rows: number, agent?: string, prompt?: string): Promise<void> =>
    ipcRenderer.invoke('pty:start', id, cols, rows, agent, prompt),
  /** Absolute path of a dropped File (Electron removed File.path). */
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  importAssets: (paths: string[]): Promise<Asset[]> => ipcRenderer.invoke('assets:import', paths),
  pickImages: (): Promise<Asset[]> => ipcRenderer.invoke('assets:pick'),
  clipboardImage: (): Promise<Asset | null> => ipcRenderer.invoke('assets:clipboardImage'),
  ptyKill: (id: string) => ipcRenderer.send('pty:kill', id),
  ptyInput: (id: string, data: string) => ipcRenderer.send('pty:input', id, data),
  ptyResize: (id: string, cols: number, rows: number) => ipcRenderer.send('pty:resize', id, cols, rows),
  onPtyData: listener<[string, string]>('pty:data'),
  onPtyExit: listener<[string, number]>('pty:exit'),
  onProjectOpened: listener<[Project | null]>('project:opened'),
  /** Changed project paths; `app` = written by Shifty itself (not the agent). */
  onProjectChanged: listener<[{ path: string; app: boolean }[]?]>('project:changed'),
  onMenu: (name: 'undo' | 'redo', cb: () => void) => listener<[]>(`menu:${name}`)(cb),
  /** Undo/redo stack sizes, sent whenever they change. */
  onHistory: listener<[{ undo: number; redo: number }]>('edit:history'),
  githubStars: (): Promise<number | null> => ipcRenderer.invoke('github:stars'),
  /** Writes assets/shifty-shaders.js (the shader runtime) into the project. */
  installShaders: (): Promise<void> => ipcRenderer.invoke('shader:install'),
  googleFonts: (): Promise<{ family: string; category: string; weights: number[]; popularity: number }[]> => ipcRenderer.invoke('fonts:google'),
  /** A preview subset of a Google Font (data URI), or null offline. */
  fontPreview: (family: string): Promise<string | null> => ipcRenderer.invoke('fonts:preview', family),
  projectFonts: (): Promise<{ tokens: { name: string; value: string }[]; faces: string[] }> => ipcRenderer.invoke('fonts:project'),
  /** Downloads a Google Font into the project; returns its --font token. */
  installFont: (family: string): Promise<{ token?: string; error?: string }> => ipcRenderer.invoke('fonts:install', family),
  iconSets: (): Promise<{ id: string; label: string; license: string; count: number }[]> => ipcRenderer.invoke('icons:sets'),
  searchIcons: (set: string, query: string, limit = 200): Promise<{ name: string; svg: string }[]> =>
    ipcRenderer.invoke('icons:search', set, query, limit),
  iconSvg: (set: string, name: string, opts: { size?: number; stroke?: number; color?: string }): Promise<string | null> =>
    ipcRenderer.invoke('icons:svg', set, name, opts),
  projectIconSet: (): Promise<string> => ipcRenderer.invoke('icons:projectSet'),
  setProjectIconSet: (set: string): Promise<void> => ipcRenderer.invoke('icons:setProjectSet', set),
  exportPrefs: (): Promise<{ format: ExportFormat; scale: number }> => ipcRenderer.invoke('export:prefs'),
  /** Asks where to save, renders and writes the file. */
  exportRun: (job: ExportJob, name: string): Promise<{ path?: string; canceled?: boolean; error?: string }> =>
    ipcRenderer.invoke('export:run', job, name),
  exportPage: (page: string, format: ExportFormat, scale: number): Promise<{ count?: number; dir?: string; canceled?: boolean; error?: string }> =>
    ipcRenderer.invoke('export:page', page, format, scale),
  exportCode: (file: string, selector: string | null, tailwind: boolean): Promise<{ code?: string; error?: string }> =>
    ipcRenderer.invoke('export:code', file, selector, tailwind),
  showItem: (path: string): Promise<void> => ipcRenderer.invoke('shell:showItem', path),
  isFullScreen: (): Promise<boolean> => ipcRenderer.invoke('window:isFullScreen'),
  onFullScreen: listener<[boolean]>('window:fullscreen'),
  getUpdateState: (): Promise<UpdateState> => ipcRenderer.invoke('update:get'),
  checkForUpdates: (): Promise<void> => ipcRenderer.invoke('update:check'),
  /** Restarts into a downloaded update, or opens the release page where it can't self-install. */
  installUpdate: (): Promise<void> => ipcRenderer.invoke('update:install'),
  dismissUpdate: (): Promise<void> => ipcRenderer.invoke('update:dismiss'),
  onUpdateState: listener<[UpdateState]>('update:state')
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
