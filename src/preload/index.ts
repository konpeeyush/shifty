import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { Artboard, Comment, ComponentInfo, DesignToken, EditOp, MoveAcross, ExportFormat, ExportJob, FramePreset, Guides, Page, Project, ProjectStatus, RecentProject, Reference, Selection, Snapshot, TemplateInfo, Token, UpdateState, GitHubUser, DeviceCode, GitState, GitCommit, SyncResult, RepoInfo, CommentsSyncState, FileChanges, MergeSession, MergeChoice, CompareResult, PullRequestInfo, PreviewInfo } from '../shared/types'

import type { MenuState } from '../shared/links'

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
  /** New project (save dialog), from a starter template or empty */
  /** New project from a template; with `github`, also a GitHub repository (warning = made only locally) */
  createProject: (template?: string, github?: { private: boolean }): Promise<{ project?: Project | null; warning?: string; error?: string }> =>
    ipcRenderer.invoke('project:create', template, github),
  /** Open from GitHub: the repositories the account can push to */
  githubRepos: (): Promise<{ repos?: RepoInfo[]; error?: string }> => ipcRenderer.invoke('github:repos'),
  /** Download a repository into a folder the user picks, and open it */
  cloneProject: (fullName: string, cloneUrl: string, defaultBranch?: string): Promise<{ project?: Project | null; error?: string }> =>
    ipcRenderer.invoke('project:clone', fullName, cloneUrl, defaultBranch),
  listTemplates: (): Promise<TemplateInfo[]> => ipcRenderer.invoke('templates:list'),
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
  /** Moves (or copies) a layer into another frame file as one undo step; returns its new selector */
  moveAcross: (move: MoveAcross): Promise<{ selector?: string; error?: string }> => ipcRenderer.invoke('edit:moveAcross', move),
  clipboardWrite: (text: string): Promise<void> => ipcRenderer.invoke('clipboard:write', text),
  /** Source HTML of layers by node id (null where none has it) */
  nodeHtml: (ids: string[]): Promise<(string | null)[]> => ipcRenderer.invoke('nodes:html', ids),
  /** Node ids of layers (adds one where missing), for handing them to the agent */
  nodeIds: (items: { file: string; selector: string }[]): Promise<(string | null)[]> => ipcRenderer.invoke('nodes:ensure', items),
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
  /** App-menu items other than undo/redo (see src/main/menu.ts) */
  /** (id, byKey): byKey when a shortcut fired it rather than a click */
  onMenuCommand: listener<[string, boolean]>('menu:command'),
  /** Toggles and enablement shown in the app menu */
  menuState: (state: Partial<MenuState>) => ipcRenderer.send('menu:state', state),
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
  onUpdateState: listener<[UpdateState]>('update:state'),
  // ---------- components ----------
  listComponents: (): Promise<ComponentInfo[]> => ipcRenderer.invoke('components:list'),
  /** Turns a layer into a component (components/<name>.html) and makes it the first instance. */
  createComponent: (file: string, selector: string, title: string, width: number, height: number): Promise<{ name?: string; error?: string }> =>
    ipcRenderer.invoke('components:create', file, selector, title, width, height),
  /** Markup of a new instance of `name` for a frame file (links rebased for its folder). */
  componentInstance: (name: string, file: string): Promise<string | null> => ipcRenderer.invoke('components:instance', name, file),
  detachInstance: (file: string, selector: string): Promise<{ error?: string }> => ipcRenderer.invoke('components:detach', file, selector),
  resetInstance: (file: string, selector: string): Promise<{ error?: string }> => ipcRenderer.invoke('components:reset', file, selector),
  // ---------- prototype ----------
  /** Every frame of every page (link targets) */
  allFrames: (): Promise<{ file: string; name: string; page: string; width: number; height: number; flow?: string }[]> => ipcRenderer.invoke('project:frames'),
  setFullScreen: (on: boolean): Promise<void> => ipcRenderer.invoke('window:setFullScreen', on),
  // ---------- comments ----------
  listComments: (): Promise<Comment[]> => ipcRenderer.invoke('comments:list'),
  addComment: (c: Partial<Comment>): Promise<Comment | null> => ipcRenderer.invoke('comments:add', c),
  updateComments: (patches: { id: string; patch: Partial<Comment> }[]): Promise<Comment[]> => ipcRenderer.invoke('comments:update', patches),
  removeComment: (id: string): Promise<Comment[]> => ipcRenderer.invoke('comments:remove', id),
  /** Picture of a window area (CSS px), as a data URL */
  captureArea: (r: { x: number; y: number; width: number; height: number }): Promise<string | null> => ipcRenderer.invoke('canvas:capture', r),
  /** Comments ↔ GitHub Issues */
  commentsSyncState: (): Promise<CommentsSyncState | null> => ipcRenderer.invoke('comments:syncState'),
  syncComments: (): Promise<Comment[] | null> => ipcRenderer.invoke('comments:sync'),
  /** keep = false: share every local comment as an issue; true: keep them on this computer */
  shareComments: (keep: boolean): Promise<{ ok?: Comment[]; error?: string }> => ipcRenderer.invoke('comments:share', keep),
  replyComment: (id: string, body: string): Promise<{ ok?: Comment[]; error?: string }> => ipcRenderer.invoke('comments:reply', id, body),
  /** A background sync changed the comments (list) or only its state (list = null) */
  onCommentsSynced: listener<[Comment[] | null, CommentsSyncState]>('comments:synced'),
  // ---------- version history ----------
  listSnapshots: (): Promise<Snapshot[]> => ipcRenderer.invoke('history:list'),
  /** GitHub account (null when signed out) */
  githubUser: (): Promise<GitHubUser | null> => ipcRenderer.invoke('github:user'),
  /** Starts GitHub's device sign-in (opens github.com); then githubFinishSignIn waits for the user */
  githubStartSignIn: (): Promise<{ code?: DeviceCode; error?: string }> => ipcRenderer.invoke('github:deviceStart'),
  githubFinishSignIn: (code: DeviceCode): Promise<{ user?: GitHubUser; error?: string }> => ipcRenderer.invoke('github:deviceFinish', code),
  githubCancelSignIn: (): Promise<void> => ipcRenderer.invoke('github:deviceCancel'),
  githubSignOut: (): Promise<void> => ipcRenderer.invoke('github:signOut'),
  gitStatus: (): Promise<GitState | null> => ipcRenderer.invoke('git:status'),
  gitHistory: (): Promise<GitCommit[]> => ipcRenderer.invoke('git:history'),
  /** What changed since the last saved version, per layer for design files */
  gitLayerChanges: (): Promise<FileChanges[]> => ipcRenderer.invoke('git:layerChanges'),
  /** The open merge (a Sync that stopped on conflicts), or null */
  gitMerge: (): Promise<MergeSession | null> => ipcRenderer.invoke('git:merge'),
  /** Choose ours / theirs for a conflict (or per property); null clears the choice */
  gitMergeChoose: (id: string, choice: MergeChoice | null): Promise<{ ok?: MergeSession | null; error?: string }> => ipcRenderer.invoke('git:mergeChoose', id, choice),
  /** Write the merge with the choices made and send it to GitHub */
  gitMergeFinish: (): Promise<{ ok?: { pushed: number }; error?: string }> => ipcRenderer.invoke('git:mergeFinish'),
  gitMergeCancel: (): Promise<{ ok?: void; error?: string }> => ipcRenderer.invoke('git:mergeCancel'),
  /** A file's text at a version (null: not there) */
  gitFileAt: (oid: string, path: string): Promise<string | null> => ipcRenderer.invoke('git:fileAt', oid, path),
  /** What differs between two branches (sinceSplit: only what `to` changed since it left `from`) */
  gitCompare: (from: string, to: string, sinceSplit?: boolean): Promise<{ ok?: CompareResult; error?: string }> => ipcRenderer.invoke('git:compare', from, to, sinceSplit),
  /** This branch's pull request (null: none yet) and the branch pull requests go into */
  githubPull: (): Promise<{ ok?: { pr: PullRequestInfo | null; defaultBranch: string; branch: string; repo: string } | null; error?: string }> => ipcRenderer.invoke('github:pull'),
  /** Sends this branch to GitHub and opens a pull request for it */
  githubCreatePull: (opts: { title: string; body: string; base: string; draft: boolean }): Promise<{ ok?: PullRequestInfo; error?: string }> => ipcRenderer.invoke('github:createPull', opts),
  /** The published preview (GitHub Pages) of this repo, null when there is none */
  previewInfo: (): Promise<{ ok?: PreviewInfo | null; error?: string }> => ipcRenderer.invoke('preview:info'),
  /** Publishes the latest saved version as a view-only site on GitHub Pages */
  previewPublish: (): Promise<{ ok?: PreviewInfo; error?: string }> => ipcRenderer.invoke('preview:publish'),
  gitBranches: (): Promise<{ name: string; remoteOnly: boolean }[]> => ipcRenderer.invoke('git:branches'),
  gitSwitch: (name: string): Promise<{ ok?: void; error?: string }> => ipcRenderer.invoke('git:switch', name),
  gitCreateBranch: (name: string): Promise<{ ok?: string; error?: string }> => ipcRenderer.invoke('git:createBranch', name),
  /** Throw away one file's unsaved changes */
  gitDiscard: (path: string): Promise<{ ok?: void; error?: string }> => ipcRenderer.invoke('git:discard', path),
  /** A changed file at the last saved version and now (null = didn't exist) */
  gitFileDiff: (path: string): Promise<{ before: string | null; after: string | null } | null> => ipcRenderer.invoke('git:fileDiff', path),
  /** Save version: commit every change */
  gitCommit: (message: string): Promise<{ ok?: string; error?: string }> => ipcRenderer.invoke('git:commit', message),
  /** Fetch, merge and push */
  gitSync: (): Promise<{ ok?: SyncResult; error?: string }> => ipcRenderer.invoke('git:sync'),
  /** Create a GitHub repo for this project and push it */
  gitPublish: (opts: { name: string; private: boolean }): Promise<{ ok?: RepoInfo; error?: string }> => ipcRenderer.invoke('git:publish', opts),
  /** Snapshot now: 'manual' (optionally named) or 'before-agent' */
  snapshot: (reason: 'manual' | 'before-agent', name?: string): Promise<Snapshot | null> => ipcRenderer.invoke('history:snapshot', reason, name),
  renameSnapshot: (id: string, name: string): Promise<Snapshot[]> => ipcRenderer.invoke('history:rename', id, name),
  compareSnapshot: (id: string): Promise<{ files: string[]; changed: Snapshot['changed'] } | null> => ipcRenderer.invoke('history:compare', id),
  /** Restores the whole project, or one file */
  restoreSnapshot: (id: string, file?: string): Promise<{ files?: string[]; error?: string }> => ipcRenderer.invoke('history:restore', id, file),
  onHistoryChanged: listener<[]>('history:changed')
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
