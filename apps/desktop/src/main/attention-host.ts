import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, type BrowserWindow, Notification } from 'electron'
import { IpcChannel } from '../shared/ipc-channels.ts'
import type { AttentionHost } from './attention.ts'
import { soundFile } from './sounds.ts'

/**
 * Debug builds only: end-to-end tests record what would be announced, so nothing reaches the
 * Mac's user, and say which window has the focus (the files named by the variables below).
 */
function testRecord(entry: object): boolean {
  const file = __BATON_DEBUG_BUILD__ ? process.env.BATON_TEST_ATTENTION_FILE : undefined
  if (file) appendFileSync(file, `${JSON.stringify(entry)}\n`)
  return file !== undefined
}

function testFocus(): boolean | undefined {
  const file = __BATON_DEBUG_BUILD__ ? process.env.BATON_TEST_FOCUS_FILE : undefined
  if (!file) return undefined
  return !existsSync(file) || readFileSync(file, 'utf8').trim() !== 'blurred'
}

/** The attention center's Electron side. */
export function electronAttentionHost({
  window,
  reveal,
}: {
  window: () => BrowserWindow | undefined
  reveal: () => void
}): AttentionHost {
  /** Kept until they're gone, or a click would find nobody listening. */
  const shown = new Set<Notification>()
  return {
    window() {
      const current = window()
      if (!current) return undefined
      const focused = testFocus() ?? (current.isFocused() && !current.isMinimized())
      return { id: current.webContents.id, focused }
    },
    show({ title, body }, onClick) {
      if (testRecord({ type: 'notification', title, body })) return
      // Silent: the sound is the one chosen in settings, played separately.
      const notification = new Notification({ title, body, silent: true })
      shown.add(notification)
      notification.once('click', () => {
        shown.delete(notification)
        onClick()
      })
      notification.once('close', () => shown.delete(notification))
      notification.show()
    },
    play(sound) {
      if (testRecord({ type: 'sound', sound })) return
      const folder = join(app.getPath('userData'), 'sounds')
      const file = join(folder, `${sound}.wav`)
      try {
        mkdirSync(folder, { recursive: true })
        writeFileSync(file, soundFile(sound))
      } catch (error) {
        console.error('[attention] couldn’t write the sound:', error)
        return
      }
      execFile('/usr/bin/afplay', [file], (error) => {
        if (error) console.error('[attention] couldn’t play the sound:', error.message)
      })
    },
    setBadge(count) {
      if (testRecord({ type: 'badge', count })) return
      app.dock?.setBadge(count > 0 ? String(count) : '')
    },
    reveal,
    log: (line) => console.log(`[attention] ${line}`),
    open(windowId, workspaceId, sessionId) {
      const current = window()
      if (current?.webContents.id === windowId) {
        current.webContents.send(IpcChannel.openWorkspace, workspaceId, sessionId)
      }
    },
  }
}
