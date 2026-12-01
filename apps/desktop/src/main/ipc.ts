import { existsSync, readFileSync } from 'node:fs'
import {
  CompletionSound,
  PreviewSites,
  readOverrides,
  type ShortcutOverrides,
} from '@batonstand/protocol'
import {
  BrowserWindow,
  dialog,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  type OpenDialogOptions,
  type WebContents,
} from 'electron'
import { IpcChannel } from '../shared/ipc-channels.ts'
import type { AttentionCenter } from './attention.ts'
import type { BackendHost } from './backend-host.ts'
import { isSameOrigin } from './origin.ts'
import { allowPreview, clearPreviewData, releasePreview } from './preview.ts'
import { windowReplied } from './preview-agent.ts'
import { Relay, type RendererLink } from './relay.ts'

/** Only the app's own top-level page may use IPC. */
export function isTrustedSender(
  event: IpcMainEvent | IpcMainInvokeEvent,
  allowedOrigin: string,
): boolean {
  const frame = event.senderFrame
  return !!frame && frame === event.sender.mainFrame && isSameOrigin(frame.url, allowedOrigin)
}

function assertTrustedSender(event: IpcMainInvokeEvent, allowedOrigin: string): void {
  if (!isTrustedSender(event, allowedOrigin)) {
    throw new Error(`Rejected IPC from untrusted frame: ${event.senderFrame?.url ?? 'unknown'}`)
  }
}

export function registerBackendIpc(host: BackendHost, allowedOrigin: string): void {
  ipcMain.handle(IpcChannel.backendGetStatus, (event) => {
    assertTrustedSender(event, allowedOrigin)
    return host.status
  })
  ipcMain.handle(IpcChannel.backendRestart, (event) => {
    assertTrustedSender(event, allowedOrigin)
    host.restart()
  })
  host.onStatus((status) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(IpcChannel.backendStatus, status)
    }
  })
}

/** Debug builds only: the folder the picker "chooses", from the file in BATON_TEST_PICK_FOLDER_FILE. */
function testPickedFolder(): string | undefined {
  const file = __BATON_DEBUG_BUILD__ ? process.env.BATON_TEST_PICK_FOLDER_FILE : undefined
  return file && existsSync(file) ? readFileSync(file, 'utf8').trim() : undefined
}

/** Debug builds only: the files the picker "chooses", one per line of BATON_TEST_PICK_FILES_FILE. */
function testPickedFiles(): string[] | undefined {
  const file = __BATON_DEBUG_BUILD__ ? process.env.BATON_TEST_PICK_FILES_FILE : undefined
  return file && existsSync(file)
    ? readFileSync(file, 'utf8').split('\n').filter(Boolean)
    : undefined
}

/** A system open panel, as a sheet on the asking window, with the title it asked for. */
async function showOpenPanel(
  sender: WebContents,
  options: unknown,
  fallback: string,
  properties: OpenDialogOptions['properties'],
): Promise<string[]> {
  const asked = (options as { title?: unknown } | undefined)?.title
  const title = typeof asked === 'string' ? asked.slice(0, 200) : fallback
  const window = BrowserWindow.fromWebContents(sender)
  const dialogOptions: OpenDialogOptions = { title, message: title, properties }
  const result = window
    ? await dialog.showOpenDialog(window, dialogOptions)
    : await dialog.showOpenDialog(dialogOptions)
  return result.canceled ? [] : result.filePaths
}

/** `window.api.pickFolder` and `pickFiles`. */
export function registerDialogIpc(allowedOrigin: string): void {
  ipcMain.handle(IpcChannel.pickFolder, async (event, options: unknown) => {
    assertTrustedSender(event, allowedOrigin)
    const picked = testPickedFolder()
    if (picked !== undefined) return picked
    const [folder] = await showOpenPanel(event.sender, options, 'Choose a folder', [
      'openDirectory',
      'createDirectory',
    ])
    return folder ?? null
  })
  ipcMain.handle(IpcChannel.pickFiles, async (event, options: unknown) => {
    assertTrustedSender(event, allowedOrigin)
    return (
      testPickedFiles() ??
      showOpenPanel(event.sender, options, 'Choose files', ['openFile', 'multiSelections'])
    )
  })
}

/** The window's keyboard shortcuts, which the menu shows and listens for. */
export function registerMenuIpc(
  apply: (overrides: ShortcutOverrides) => void,
  allowedOrigin: string,
): void {
  ipcMain.on(IpcChannel.setShortcuts, (event, overrides: unknown) => {
    if (isTrustedSender(event, allowedOrigin)) apply(readOverrides(overrides))
  })
}

/**
 * Calls `gone` when a window's page is no more: it loaded another, or it crashed or closed. Not
 * for a navigation that was only tried, such as a blocked one: that page carries on.
 */
function onPageGone(contents: WebContents, gone: () => void): void {
  // In the main frame, once the new page is in: before any of its messages.
  contents.on('did-navigate', gone)
  contents.on('render-process-gone', gone)
  contents.once('destroyed', gone)
}

/** What windows say about what they show, for notifications. */
export function registerAttentionIpc(center: AttentionCenter, allowedOrigin: string): void {
  const watched = new Set<number>()
  ipcMain.on(IpcChannel.setViewing, (event, sessionId: unknown) => {
    if (!isTrustedSender(event, allowedOrigin)) return
    const { sender } = event
    if (!watched.has(sender.id)) {
      watched.add(sender.id)
      onPageGone(sender, () => center.setViewing(sender.id, null))
    }
    center.setViewing(sender.id, typeof sessionId === 'string' ? sessionId : null)
  })
  ipcMain.on(IpcChannel.attentionReady, (event) => {
    if (isTrustedSender(event, allowedOrigin)) center.windowReady(event.sender.id)
  })
  ipcMain.on(IpcChannel.previewSound, (event, sound: unknown) => {
    if (!isTrustedSender(event, allowedOrigin)) return
    const known = CompletionSound.safeParse(sound)
    if (known.success) center.preview(known.data)
  })
}

/** `window.api.preview`: the browser preview's sessions. */
export function registerPreviewIpc(allowedOrigin: string): void {
  ipcMain.handle(IpcChannel.previewAllow, (event, workspaceId: unknown, urls: unknown) => {
    assertTrustedSender(event, allowedOrigin)
    const sites = PreviewSites.parse(urls)
    allowPreview(String(workspaceId), sites)
  })
  ipcMain.on(IpcChannel.previewRelease, (event, workspaceId: unknown) => {
    if (isTrustedSender(event, allowedOrigin)) releasePreview(String(workspaceId))
  })
  ipcMain.on(IpcChannel.previewReply, (event, id: unknown, reply: unknown) => {
    if (isTrustedSender(event, allowedOrigin)) windowReplied(id, reply)
  })
  ipcMain.handle(IpcChannel.previewClear, (event, workspaceId: unknown) => {
    assertTrustedSender(event, allowedOrigin)
    return clearPreviewData(String(workspaceId))
  })
}

/** Relays `window.api.invoke` / `subscribe` traffic between windows and the backend. */
export function registerProtocolRelay(host: BackendHost, allowedOrigin: string): void {
  const relay = new Relay(host, (description) =>
    console.error(`[relay] dropped invalid message ${description}`),
  )
  const links = new Map<number, RendererLink>()

  const linkFor = (contents: WebContents): RendererLink => {
    let link = links.get(contents.id)
    if (link) return link
    const id = contents.id
    link = {
      id,
      send: (message) => {
        if (!contents.isDestroyed()) contents.send(IpcChannel.protocol, message)
      },
    }
    links.set(id, link)
    // A reload or navigation starts a new client whose ids restart at 0.
    onPageGone(contents, () => relay.rendererGone(id))
    contents.once('destroyed', () => links.delete(id))
    return link
  }

  ipcMain.on(IpcChannel.protocol, (event, message: unknown) => {
    if (!isTrustedSender(event, allowedOrigin)) {
      console.error(
        `[relay] rejected message from untrusted frame: ${event.senderFrame?.url ?? 'unknown'}`,
      )
      return
    }
    relay.fromRenderer(linkFor(event.sender), message)
  })
  host.onMessage((message) => relay.fromBackend(message))
  host.onStatus((status) => {
    if (status.state !== 'running') relay.backendDown()
  })
}
