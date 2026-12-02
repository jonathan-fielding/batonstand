import {
  type BackendStatus,
  createClient,
  type DesktopApi,
  type MenuCommand,
  type PreviewEvent,
  type PreviewRequest,
  type UpdateStatus,
} from '@batonstand/protocol'
import { contextBridge, type IpcRendererEvent, ipcRenderer, webUtils } from 'electron'
import { IpcChannel } from '../shared/ipc-channels.ts'

// Validates on this side of the bridge; the backend validates again on its side.
const client = createClient(
  {
    send: (message) => ipcRenderer.send(IpcChannel.protocol, message),
    onMessage: (handler) => {
      ipcRenderer.on(IpcChannel.protocol, (_event, message: unknown) => handler(message))
    },
  },
  {
    onInvalidMessage: (description) =>
      console.error(`[protocol] dropped invalid message: ${description}`),
  },
)

const api: DesktopApi = {
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  invoke: (command, input) => client.invoke(command, input),
  subscribe: (stream, input, handlers) => client.subscribe(stream, input, handlers),
  backend: {
    getStatus: () => ipcRenderer.invoke(IpcChannel.backendGetStatus),
    onStatus: (listener) => {
      const handler = (_event: IpcRendererEvent, status: BackendStatus) => listener(status)
      ipcRenderer.on(IpcChannel.backendStatus, handler)
      return () => {
        ipcRenderer.removeListener(IpcChannel.backendStatus, handler)
      }
    },
    restart: () => ipcRenderer.invoke(IpcChannel.backendRestart),
  },
  pickFolder: ({ title }) => ipcRenderer.invoke(IpcChannel.pickFolder, { title }),
  pickFiles: ({ title }) => ipcRenderer.invoke(IpcChannel.pickFiles, { title }),
  pathForFile: (file) => webUtils.getPathForFile(file as File),
  setViewing: (workspaceId) => ipcRenderer.send(IpcChannel.setViewing, workspaceId),
  setShortcuts: (overrides) => ipcRenderer.send(IpcChannel.setShortcuts, overrides),
  previewSound: (sound) => ipcRenderer.send(IpcChannel.previewSound, sound),
  setAppearance: (appearance) => ipcRenderer.send(IpcChannel.setAppearance, appearance),
  preview: {
    allow: (workspaceId, urls) => ipcRenderer.invoke(IpcChannel.previewAllow, workspaceId, urls),
    clearData: (workspaceId) => ipcRenderer.invoke(IpcChannel.previewClear, workspaceId),
    release: (workspaceId) => ipcRenderer.send(IpcChannel.previewRelease, workspaceId),
    onRequest: (listener) => {
      const handler = (_event: IpcRendererEvent, id: number, request: PreviewRequest) => {
        void listener(request)
          .catch((error: Error) => ({ tabs: [], error: error.message }))
          .then((reply) => ipcRenderer.send(IpcChannel.previewReply, id, reply))
      }
      ipcRenderer.on(IpcChannel.previewRequest, handler)
      return () => {
        ipcRenderer.removeListener(IpcChannel.previewRequest, handler)
      }
    },
    onEvent: (listener) => {
      const handler = (_event: IpcRendererEvent, event: PreviewEvent) => listener(event)
      ipcRenderer.on(IpcChannel.previewEvent, handler)
      return () => {
        ipcRenderer.removeListener(IpcChannel.previewEvent, handler)
      }
    },
  },
  updates: {
    configure: (preferences) => ipcRenderer.send(IpcChannel.updatesConfigure, preferences),
    getStatus: () => ipcRenderer.invoke(IpcChannel.updatesGetStatus),
    onStatus: (listener) => {
      const handler = (_event: IpcRendererEvent, status: UpdateStatus) => listener(status)
      ipcRenderer.on(IpcChannel.updatesStatus, handler)
      return () => {
        ipcRenderer.removeListener(IpcChannel.updatesStatus, handler)
      }
    },
    check: () => ipcRenderer.send(IpcChannel.updatesCheck),
    download: () => ipcRenderer.send(IpcChannel.updatesDownload),
    install: () => ipcRenderer.send(IpcChannel.updatesInstall),
  },
  onOpenWorkspace: (listener) => {
    const handler = (_event: IpcRendererEvent, workspaceId: string, sessionId: string) =>
      listener(workspaceId, sessionId)
    ipcRenderer.on(IpcChannel.openWorkspace, handler)
    ipcRenderer.send(IpcChannel.attentionReady)
    return () => {
      ipcRenderer.removeListener(IpcChannel.openWorkspace, handler)
    }
  },
  onMenuCommand: (listener) => {
    const handler = (_event: IpcRendererEvent, command: MenuCommand) => listener(command)
    ipcRenderer.on(IpcChannel.menuCommand, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannel.menuCommand, handler)
    }
  },
}

contextBridge.exposeInMainWorld('api', api)
