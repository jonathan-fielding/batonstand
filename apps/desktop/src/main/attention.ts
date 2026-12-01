import type { CompletionSound, HostCallInput } from '@batonstand/protocol'

export type Notice = HostCallInput<'attention.notify'>

/** What the center needs from Electron, so its rules can be tested without it. */
export interface AttentionHost {
  /** The window, if there is one. */
  window(): { id: number; focused: boolean } | undefined
  /** Shows a macOS notification; `onClick` runs if the user clicks it. */
  show(notice: { title: string; body: string }, onClick: () => void): void
  play(sound: Exclude<CompletionSound, 'none'>): void
  setBadge(count: number): void
  /** Brings the window forward, making one if there is none. */
  reveal(): void
  /** Tells a window which workspace and chat to show. */
  open(windowId: number, workspaceId: string, sessionId: string): void
  /** A line for the app's log. */
  log(line: string): void
}

/** Enough of an id to tell chats apart in the log. */
const short = (id: string) => id.slice(0, 8)

/**
 * Notifications, sounds and the dock badge. A chat is announced unless
 * the user is looking at it: the window has the focus and shows that chat.
 */
export function createAttentionCenter(host: AttentionHost) {
  /** The chat each window shows. */
  const viewing = new Map<number, string>()
  /** Windows that listen for workspaces to open. */
  const ready = new Set<number>()
  /** A notification clicked while no window could show it. */
  let toOpen: { workspaceId: string; sessionId: string } | undefined

  function openChat(workspaceId: string, sessionId: string) {
    host.reveal()
    const window = host.window()
    if (window && ready.has(window.id)) host.open(window.id, workspaceId, sessionId)
    else toOpen = { workspaceId, sessionId }
  }

  return {
    isWatching(sessionId: string): boolean {
      const window = host.window()
      return window?.focused === true && viewing.get(window.id) === sessionId
    },

    setViewing(windowId: number, sessionId: string | null) {
      if (sessionId === null) viewing.delete(windowId)
      else viewing.set(windowId, sessionId)
    },

    windowReady(windowId: number) {
      ready.add(windowId)
      if (toOpen === undefined) return
      host.open(windowId, toOpen.workspaceId, toOpen.sessionId)
      toOpen = undefined
    },

    notify({ workspaceId, sessionId, title, body, notification, sound }: Notice) {
      const watching = this.isWatching(sessionId)
      // What was decided and why, for when it seems wrong. Ids only: nothing of the chat.
      const window = host.window()
      const showing = window && viewing.get(window.id)
      const state = window
        ? `window ${window.focused ? 'focused' : 'not focused'}, showing ${showing ? `chat ${short(showing)}` : 'no chat'}`
        : 'no window'
      host.log(
        `chat ${short(sessionId)}: ${watching ? 'on screen, silent' : 'announced'} (${state})`,
      )
      if (watching) return
      if (notification) host.show({ title, body }, () => openChat(workspaceId, sessionId))
      if (sound !== 'none') host.play(sound)
    },

    badge(count: number) {
      host.setBadge(count)
    },

    preview(sound: CompletionSound) {
      if (sound !== 'none') host.play(sound)
    },
  }
}

export type AttentionCenter = ReturnType<typeof createAttentionCenter>
