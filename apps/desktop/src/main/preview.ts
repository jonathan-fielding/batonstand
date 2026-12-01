import {
  type PreviewEvent,
  previewAllows,
  previewPartition,
  siteElsewhere,
} from '@batonstand/protocol'
import {
  type Event,
  type Session,
  session,
  type WebContents,
  type WebPreferences,
  webContents,
} from 'electron'
import { IpcChannel } from '../shared/ipc-channels.ts'
import { openExternal } from './open-external.ts'

/**
 * The browser preview: a `<webview>` per tab, each workspace's in storage of its
 * own, sandboxed with nothing of the app's in it. A page may be on this Mac or on a site the
 * repository lists; an address elsewhere goes to the user's browser instead. This is the one
 * place that holds, whatever asked: a link, a redirect, a script or the window.
 */

interface Preview {
  workspaceId: string
  partition: string
  /** The sites besides this Mac its pages may be on. */
  urls: string[]
}

const previews = new Map<Session, Preview>()

const WORKSPACE_ID = /^[A-Za-z0-9-]{1,64}$/
/** All a previewed page may ask the system for: writing to the clipboard (Copy buttons). */
const PERMISSIONS = new Set(['clipboard-sanitized-write'])
/** A page that keeps leaving mustn't keep opening the browser. */
const REPEAT_MS = 2000
const lastAway = new Map<string, number>()

/** The window showing a preview hears what its page asked for. */
function tell(guest: WebContents | undefined, event: PreviewEvent): void {
  const host = guest?.hostWebContents
  if (host && !host.isDestroyed()) host.send(IpcChannel.previewEvent, event)
}

/** What's known of each preview's page. */
interface GuestState {
  /**
   * While an agent has the page: the sites elsewhere it may be on, the ones the user has said
   * yes to. The user taking the page back (typing or clicking in it, or choosing where it
   * goes) ends this.
   */
  held: Set<string> | undefined
  /** The agent is doing something to it now. */
  busy: boolean
  /** Addresses a held page tried that weren't opened, for the agent's call to report. */
  blocked: string[]
  /** What it has logged and what has failed to load, since it was last somewhere else. */
  console: { level: string; text: string }[]
  failures: { url: string; method: string; failure: string }[]
  /** The refs snapshots have given its elements (DOM node → ref), and the last number used. */
  refs: Map<number, string>
  lastRef: number
  hold(sites: readonly string[]): void
}

const MAX_KEPT = 30
const states = new WeakMap<WebContents, GuestState>()
/** Sites a workspace's pages are held to from the moment they're made. */
const holding = new Map<string, string[]>()

export function guestState(guest: WebContents): GuestState {
  let state = states.get(guest)
  if (!state) {
    const made: GuestState = {
      held: undefined,
      busy: false,
      blocked: [],
      console: [],
      failures: [],
      refs: new Map(),
      lastRef: 0,
      hold(sites) {
        made.held = new Set([...(made.held ?? []), ...sites])
      },
    }
    states.set(guest, made)
    state = made
  }
  return state
}

/** Holds pages a workspace makes until the returned function is called. */
export function holdNextGuests(workspaceId: string, sites: string[]): () => void {
  holding.set(workspaceId, sites)
  return () => holding.delete(workspaceId)
}

/** The workspace whose preview a page is, if it is one. */
export const previewWorkspace = (guest: WebContents) => previews.get(guest.session)?.workspaceId

/** The user has taken a workspace's pages back from its agent. */
export function releasePreview(workspaceId: string): void {
  const ses = session.fromPartition(previewPartition(workspaceId))
  for (const contents of webContents.getAllWebContents()) {
    if (contents.session === ses) guestState(contents).held = undefined
  }
}

/** Whether a page may go to an address now. */
function mayShow(guest: WebContents | undefined, { urls }: Preview, url: string): boolean {
  if (!previewAllows(url, urls)) return false
  const held = guest && states.get(guest)?.held
  const site = siteElsewhere(url)
  return !held || !site || held.has(site)
}

/**
 * An address the preview may not show: to the browser, if it's one the app hands over. A page
 * an agent holds hands nothing over, or the agent could send anything anywhere by opening it.
 */
function away(guest: WebContents | undefined, { workspaceId }: Preview, url: string): void {
  const state = guest && states.get(guest)
  if (state?.held) {
    state.blocked.push(url)
    tell(guest, { workspaceId, kind: 'held', url })
    return
  }
  const key = `${workspaceId} ${url}`
  const now = Date.now()
  if (now - (lastAway.get(key) ?? 0) < REPEAT_MS) return
  lastAway.set(key, now)
  const kind = openExternal(url) ? 'external' : 'blocked'
  tell(guest, { workspaceId, kind, url })
}

/** Gets a workspace's preview session ready, with the sites its pages may be on. */
export function allowPreview(workspaceId: string, urls: string[]): void {
  if (!WORKSPACE_ID.test(workspaceId)) throw new Error('Not a workspace id')
  const partition = previewPartition(workspaceId)
  const ses = session.fromPartition(partition)
  const known = previews.get(ses)
  if (known) {
    known.urls = urls
    return
  }
  const preview: Preview = { workspaceId, partition, urls }
  previews.set(ses, preview)
  ses.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(PERMISSIONS.has(permission)),
  )
  ses.setPermissionCheckHandler((_contents, permission) => PERMISSIONS.has(permission))
  // Every page load, however it was asked for.
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (
      details.resourceType !== 'mainFrame' ||
      mayShow(details.webContents, preview, details.url)
    ) {
      callback({})
      return
    }
    callback({ cancel: true })
    away(details.webContents, preview, details.url)
  })
  // What fails to load, for an agent reading the page.
  const failed = (guest: WebContents | undefined, url: string, method: string, why: string) => {
    if (!guest) return
    const { failures } = guestState(guest)
    failures.push({ url: url.slice(0, 500), method, failure: why })
    if (failures.length > MAX_KEPT) failures.shift()
  }
  ses.webRequest.onErrorOccurred((details) => {
    if (details.error === 'net::ERR_ABORTED') return
    failed(details.webContents, details.url, details.method, details.error)
  })
  ses.webRequest.onCompleted((details) => {
    if (details.statusCode < 400) return
    failed(details.webContents, details.url, details.method, `HTTP ${details.statusCode}`)
  })
}

export async function clearPreviewData(workspaceId: string): Promise<void> {
  if (!WORKSPACE_ID.test(workspaceId)) throw new Error('Not a workspace id')
  const ses = session.fromPartition(previewPartition(workspaceId))
  await ses.clearStorageData()
  await ses.clearCache()
  await ses.clearAuthCache()
}

/**
 * Whether the app's window may attach a webview: only a prepared preview, on an address it may
 * show. Whatever the element asked for, its page gets a sandbox and nothing else.
 */
export function attachPreview(
  preferences: WebPreferences,
  params: Record<string, string>,
): boolean {
  const preview = [...previews.values()].find((p) => p.partition === params.partition)
  if (!preview) return false
  const src = params.src
  if (src && src !== 'about:blank' && !previewAllows(src, preview.urls)) return false
  delete preferences.preload
  delete preferences.enableBlinkFeatures
  Object.assign(preferences, {
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
  } satisfies WebPreferences)
  return true
}

/** Keeps a preview's page where it may be, and turns the windows it opens into tabs. */
export function watchPreview(guest: WebContents): void {
  const preview = previews.get(guest.session)
  if (!preview) return
  const state = guestState(guest)
  const sites = holding.get(preview.workspaceId)
  if (sites) state.hold(sites)
  const stay = (event: Event, url: string) => {
    if (mayShow(guest, preview, url)) return
    // The page stays where it is, rather than showing an error.
    event.preventDefault()
    away(guest, preview, url)
  }
  guest.on('will-navigate', (event) => stay(event, event.url))
  guest.on('will-redirect', (event) => {
    if (event.isMainFrame) stay(event, event.url)
  })
  guest.setWindowOpenHandler(({ url }) => {
    if (mayShow(guest, preview, url)) {
      tell(guest, { workspaceId: preview.workspaceId, kind: 'new-tab', url })
    } else away(guest, preview, url)
    return { action: 'deny' }
  })
  // The user's own click or key: the page is theirs again.
  guest.on('input-event', (_event, input) => {
    if (!state.busy && ['mouseDown', 'keyDown', 'rawKeyDown'].includes(input.type)) {
      state.held = undefined
    }
  })
  // A new page starts its own record, and its elements their own refs.
  guest.on('did-start-navigation', (event) => {
    if (!event.isMainFrame || event.isSameDocument) return
    state.console.length = 0
    state.failures.length = 0
    state.refs.clear()
  })
  guest.on('console-message', ({ level, message }) => {
    state.console.push({ level, text: message.slice(0, 1000) })
    if (state.console.length > MAX_KEPT) state.console.shift()
  })
  // Nothing an agent does saves a file.
  guest.session.removeAllListeners('will-download')
  guest.session.on('will-download', (event, _item, contents) => {
    if (states.get(contents)?.busy) event.preventDefault()
  })
}
