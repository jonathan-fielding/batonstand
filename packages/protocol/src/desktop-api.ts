import type { CompletionSound } from './attention.ts'
import type { BackendStatus } from './backend-lifecycle.ts'
import type { PreviewReply, PreviewRequest } from './browser-tools.ts'
import type { ProtocolClient } from './client.ts'
import type { PreviewEvent } from './preview.ts'
import type { MenuCommand, ShortcutOverrides } from './shortcuts.ts'
import type { WindowAppearance } from './themes.ts'
import type { UpdatePreferences, UpdateStatus } from './updates.ts'

/** What the preload script exposes to the renderer as `window.api`. */
export interface DesktopApi {
  readonly versions: {
    readonly electron: string
    readonly chrome: string
    readonly node: string
  }
  /** Sends a command to the backend. Never rejects: failures come back as `{ ok: false }`. */
  readonly invoke: ProtocolClient['invoke']
  /** Opens a stream from the backend. Returns an unsubscribe function. */
  readonly subscribe: ProtocolClient['subscribe']
  readonly backend: {
    getStatus(): Promise<BackendStatus>
    /** Calls `listener` on every status change. Returns an unsubscribe function. */
    onStatus(listener: (status: BackendStatus) => void): () => void
    /** Clears the crash history and starts the backend again. */
    restart(): Promise<void>
  }
  /** Shows the system folder picker. Resolves to the chosen folder, or null if cancelled. */
  pickFolder(options: { title: string }): Promise<string | null>
  /** Shows the system file picker. Resolves to the chosen files; none if cancelled. */
  pickFiles(options: { title: string }): Promise<string[]>
  /** Where a dropped or pasted `File` is on disk; '' if it's only in memory. */
  pathForFile(file: unknown): string
  /**
   * Which workspace's chat this window shows, or null. With the window focused, nothing is
   * announced about it.
   */
  setViewing(sessionId: string | null): void
  /** Gives the app menu the user's shortcuts. */
  setShortcuts(overrides: ShortcutOverrides): void
  /** Plays one of the app's sounds, to try it out. */
  previewSound(sound: CompletionSound): void
  /** Says which theme is in use: menus and dialogs follow, and the next launch opens in it. */
  setAppearance(appearance: WindowAppearance): void
  readonly preview: {
    /**
     * Gets a workspace's browser preview ready: `urls` are the sites besides this Mac its
     * pages may be on. Resolves before one may load.
     */
    allow(workspaceId: string, urls: string[]): Promise<void>
    /** Removes what a workspace's preview has stored: cookies, caches and the rest. */
    clearData(workspaceId: string): Promise<void>
    /** Calls `listener` when a previewed page asks for something. Returns an unsubscribe. */
    onEvent(listener: (event: PreviewEvent) => void): () => void
    /** The user has taken a workspace's preview back from its agent: they chose where it goes. */
    release(workspaceId: string): void
    /** Answers main's questions about the tabs, for the agent. Returns an unsubscribe. */
    onRequest(listener: (request: PreviewRequest) => Promise<PreviewReply>): () => void
  }
  /** The app's own updates, from GitHub Releases. */
  readonly updates: {
    /** Gives main the update settings; it doesn't look for updates until it has them. */
    configure(preferences: UpdatePreferences): void
    getStatus(): Promise<UpdateStatus>
    /** Calls `listener` on every status change. Returns an unsubscribe function. */
    onStatus(listener: (status: UpdateStatus) => void): () => void
    /** Looks now, as Check for Updates… does. */
    check(): void
    /** Downloads the update that was found. */
    download(): void
    /** Restarts into the downloaded update. Ask first if agents are working. */
    install(): void
  }
  /** Calls `listener` when a notification is clicked. Returns an unsubscribe function. */
  onOpenWorkspace(listener: (workspaceId: string, sessionId: string) => void): () => void
  /** Calls `listener` when a menu item for this window is chosen. Returns an unsubscribe function. */
  onMenuCommand(listener: (command: MenuCommand) => void): () => void
}
