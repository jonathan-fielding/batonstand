import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { exportFileName, exportLogs } from '@batonstand/logger'
import {
  type MenuAction,
  type MenuCommand,
  type ShortcutOverrides,
  shortcutFor,
} from '@batonstand/protocol'
import { app, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions, shell } from 'electron'
import { IpcChannel } from '../shared/ipc-channels.ts'

/** Where Export Logs… saves without asking: a test hook that exists only in debug builds. */
function testSavePath(): string | undefined {
  return __BATON_DEBUG_BUILD__ ? process.env.BATON_TEST_SAVE_PATH : undefined
}

async function exportLogsInteractively(logsDir: string): Promise<void> {
  let zipPath = testSavePath()
  if (!zipPath) {
    const window = BrowserWindow.getFocusedWindow()
    const options = {
      title: 'Export Logs',
      defaultPath: join(app.getPath('downloads'), exportFileName()),
      filters: [{ name: 'Zip archive', extensions: ['zip'] }],
    }
    const result = window
      ? await dialog.showSaveDialog(window, options)
      : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return
    zipPath = result.filePath
  }
  try {
    const names = exportLogs({
      logsDir,
      zipPath,
      about: {
        App: `Batonstand ${app.getVersion()}${app.isPackaged ? '' : ' (dev)'}`,
        Electron: process.versions.electron,
        Chromium: process.versions.chrome,
        Node: process.versions.node,
        System: `${process.platform} ${process.getSystemVersion()} ${process.arch}`,
      },
    })
    console.log(`[logs] exported ${names.join(', ')} to ${zipPath}`)
    if (!testSavePath()) shell.showItemInFolder(zipPath)
  } catch (error) {
    console.error('[logs] export failed:', error)
    dialog.showErrorBox(
      'Couldn’t export logs',
      error instanceof Error ? error.message : String(error),
    )
  }
}

/** Sends a menu command to the focused window, or the only one when none has focus (tests). */
function sendToWindow(command: MenuAction): void {
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  window?.webContents.send(IpcChannel.menuCommand, command)
}

/** The menus, with the user's shortcuts where they have their own. */
function menus(
  shortcuts: ShortcutOverrides,
  logsDir: string,
  checkForUpdates: () => void,
): MenuItemConstructorOptions[] {
  /** A menu item whose work happens in the window; its shortcut is the registry's. */
  const item = (id: MenuCommand, label: string): MenuItemConstructorOptions => ({
    id,
    label,
    accelerator: shortcutFor(id, shortcuts),
    click: () => sendToWindow(id),
  })
  const separator: MenuItemConstructorOptions = { type: 'separator' }
  const workspaces = ([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) =>
    item(`workspace-${n}`, `Workspace ${n}`),
  )
  return [
    // The standard macOS app menu, with Settings… (⌘,).
    {
      role: 'appMenu',
      submenu: [
        { role: 'about' },
        { id: 'check-for-updates', label: 'Check for Updates…', click: checkForUpdates },
        separator,
        item('open-settings', 'Settings…'),
        separator,
        { role: 'services' },
        separator,
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        separator,
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        item('new-workspace', 'New Workspace…'),
        item('new-workspace-from', 'New Workspace From…'),
        // While the keyboard is in the terminals, ⌘T and ⌘W are theirs.
        item('new-chat', 'New Chat Tab'),
        item('reopen-tab', 'Reopen Closed Tab'),
        item('add-repository', 'Add Repository…'),
        item('archive-workspace', 'Archive Workspace'),
        separator,
        item('open-in', 'Open in App'),
        item('open-in-menu', 'Open In…'),
        separator,
        item('commit-and-push', 'Commit and Push'),
        item('create-pull-request', 'Create Pull Request'),
        item('open-pull-request', 'Open Pull Request'),
        item('merge-pull-request', 'Merge Pull Request…'),
        item('fix-errors', 'Fix Errors'),
        item('pull-latest', 'Pull Latest from Target'),
        item('review', 'Review the Diff'),
        separator,
        item('close-tab', 'Close Tab'),
        { role: 'close', label: 'Close Window', accelerator: 'Shift+CmdOrCtrl+W' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        // In the terminals, ⌘K clears instead.
        item('command-palette', 'Command Palette…'),
        item('quick-open', 'Quick Open File…'),
        item('search-files', 'Search in Files…'),
        separator,
        item('toggle-sidebar', 'Toggle Sidebar'),
        item('toggle-right-panel', 'Toggle Right Panel'),
        item('zen-mode', 'Zen Mode'),
        item('toggle-diff', 'Diff'),
        item('next-comment', 'Next Comment'),
        item('previous-comment', 'Previous Comment'),
        item('toggle-terminal', 'Terminal'),
        item('toggle-big-terminal', 'Big Terminal'),
        item('toggle-run', 'Run or Stop'),
        item('open-localhost', 'Open Preview'),
        separator,
        // ⌘R is Run's, and ⇧⌘R the review's.
        { role: 'reload', accelerator: 'Alt+CmdOrCtrl+R' },
        { role: 'forceReload', accelerator: 'Alt+Shift+CmdOrCtrl+R' },
        { role: 'toggleDevTools' },
        separator,
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        separator,
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Go',
      submenu: [
        item('navigate-back', 'Back'),
        item('navigate-forward', 'Forward'),
        item('open-dashboard', 'Dashboard'),
        separator,
        item('next-tab', 'Next Tab'),
        item('previous-tab', 'Previous Tab'),
        item('next-attention', 'Next Chat Needing Attention'),
        separator,
        item('previous-workspace', 'Previous Workspace'),
        item('next-workspace', 'Next Workspace'),
        ...workspaces,
      ],
    },
    {
      label: 'Chat',
      submenu: [
        item('focus-chat', 'Focus Message Box'),
        item('find-in-chat', 'Find in Chat…'),
        item('add-attachment', 'Add Attachment…'),
        item('model-picker', 'Model and Effort…'),
        item('cycle-effort', 'Next Effort Level'),
        item('stop-chat', 'Stop Claude'),
        separator,
        item('fork-chat', 'Fork Chat to New Tab'),
      ],
    },
    {
      label: 'Plugins',
      submenu: [
        { id: 'find-plugins', label: 'Find Plugins…', click: () => sendToWindow('find-plugins') },
        {
          id: 'update-plugins',
          label: 'Update Plugins…',
          click: () => sendToWindow('update-plugins'),
        },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        {
          id: 'show-introduction',
          label: 'Welcome to Batonstand…',
          click: () => sendToWindow('show-introduction'),
        },
        item('shortcuts-help', 'Keyboard Shortcuts'),
        {
          label: 'Logs',
          submenu: [
            {
              id: 'open-logs-folder',
              label: 'Open Logs Folder',
              click: () => void shell.openPath(logsDir),
            },
            {
              id: 'export-logs',
              label: 'Export Logs…',
              click: () => void exportLogsInteractively(logsDir),
            },
          ],
        },
      ],
    },
  ]
}

/**
 * Sets the app menu, again when shortcuts change. Help → Logs opens or exports the log folder;
 * nothing is uploaded.
 */
export function setApplicationMenu({
  logsDir,
  shortcuts = {},
  checkForUpdates,
}: {
  logsDir: string
  shortcuts?: ShortcutOverrides
  checkForUpdates: () => void
}): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(menus(shortcuts, logsDir, checkForUpdates)))
  if (__BATON_DEBUG_BUILD__) {
    noteShortcuts()
    clickMenuItemOnSignal()
  }
}

/**
 * Debug builds only: writes each menu item's shortcut, by id, to the file named by
 * BATON_TEST_MENU_FILE, for the end-to-end tests to read.
 */
function noteShortcuts(): void {
  const file = process.env.BATON_TEST_MENU_FILE
  if (!file) return
  const items = (menu: Electron.Menu): [string, string][] =>
    menu.items.flatMap((item) => [
      ...(item.id && item.accelerator ? [[item.id, item.accelerator] as [string, string]] : []),
      ...(item.submenu ? items(item.submenu) : []),
    ])
  const menu = Menu.getApplicationMenu()
  if (menu) writeFileSync(file, JSON.stringify(Object.fromEntries(items(menu))))
}

/**
 * Debug builds only: on SIGUSR2, click the menu item whose id is in the file named by
 * BATON_TEST_MENU_ITEM_FILE. Lets the end-to-end tests use the menu where they can't drive it
 * through macOS Accessibility (CI).
 */
function clickMenuItemOnSignal(): void {
  // Once, however often the menu is set.
  if (process.listenerCount('SIGUSR2') > 0) return
  process.on('SIGUSR2', () => {
    const file = process.env.BATON_TEST_MENU_ITEM_FILE
    const id = file && existsSync(file) ? readFileSync(file, 'utf8').trim() : undefined
    const item = id ? Menu.getApplicationMenu()?.getMenuItemById(id) : undefined
    if (!item) {
      console.error(`[test] no menu item with id ${id ?? '(unset)'}`)
      return
    }
    item.click()
  })
}
