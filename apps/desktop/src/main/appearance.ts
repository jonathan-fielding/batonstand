import { readFileSync, writeFileSync } from 'node:fs'
import { DEFAULT_THEMES, WindowAppearance } from '@batonstand/protocol'
import { BrowserWindow, ipcMain, nativeTheme } from 'electron'
import { IpcChannel } from '../shared/ipc-channels.ts'
import { isTrustedSender } from './ipc.ts'

/**
 * A theme colour without any transparency: Electron would read the first digits of `#rrggbbaa`
 * as the transparency.
 */
const opaque = (color: string) => color.slice(0, color.length === 5 ? 4 : 7)

/**
 * Light or dark, for what macOS draws (menus, dialogs, scrollbars, `prefers-color-scheme`),
 * and the window's own background. The window says which theme is in use; it's remembered in
 * `file`, so the next launch doesn't flash another colour before the page paints.
 */
export function createAppearance(file: string) {
  let current: WindowAppearance = {
    mode: 'system',
    light: DEFAULT_THEMES.light.ui.bg,
    dark: DEFAULT_THEMES.dark.ui.bg,
  }
  try {
    current = WindowAppearance.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    // Never chosen, or unreadable: the window will say again.
  }

  const background = () => opaque(current[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'])
  const repaint = () => {
    for (const window of BrowserWindow.getAllWindows()) window.setBackgroundColor(background())
  }

  return {
    background,
    /** Call once the app is ready, before the first window. */
    start(allowedOrigin: string): void {
      nativeTheme.themeSource = current.mode
      nativeTheme.on('updated', repaint)
      ipcMain.on(IpcChannel.setAppearance, (event, value: unknown) => {
        if (!isTrustedSender(event, allowedOrigin)) return
        const parsed = WindowAppearance.safeParse(value)
        if (!parsed.success) return
        const changed = JSON.stringify(parsed.data) !== JSON.stringify(current)
        current = parsed.data
        nativeTheme.themeSource = current.mode
        repaint()
        if (!changed) return
        try {
          writeFileSync(file, JSON.stringify(current))
        } catch (error) {
          console.warn('[appearance] couldn’t remember the theme:', error)
        }
      })
    },
  }
}
