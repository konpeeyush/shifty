import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { Artboard, FramePreset, Page, Project, ProjectStatus, Selection } from '../shared/types'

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
  listArtboards: (page: string): Promise<Artboard[]> => ipcRenderer.invoke('project:artboards', page),
  listPages: (): Promise<Page[]> => ipcRenderer.invoke('project:pages'),
  createPage: (name: string): Promise<Page | null> => ipcRenderer.invoke('page:create', name),
  createArtboard: (page: string, preset: FramePreset): Promise<string | null> =>
    ipcRenderer.invoke('artboard:create', page, preset),
  setSelection: (sel: Selection | null): Promise<void> => ipcRenderer.invoke('selection:set', sel),
  projectStatus: (): Promise<ProjectStatus | null> => ipcRenderer.invoke('project:status'),
  scaffoldProject: (): Promise<string[]> => ipcRenderer.invoke('project:scaffold'),
  detectAgents: (): Promise<string[]> => ipcRenderer.invoke('agents:detect'),
  ptyStart: (cols: number, rows: number): Promise<void> => ipcRenderer.invoke('pty:start', cols, rows),
  ptyInput: (data: string) => ipcRenderer.send('pty:input', data),
  ptyResize: (cols: number, rows: number) => ipcRenderer.send('pty:resize', cols, rows),
  onPtyData: listener<[string]>('pty:data'),
  onPtyExit: listener<[number]>('pty:exit'),
  onProjectOpened: listener<[Project]>('project:opened'),
  onProjectChanged: listener<[]>('project:changed')
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
