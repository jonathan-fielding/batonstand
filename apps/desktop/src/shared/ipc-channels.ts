/** IPC channel names shared by main and preload. */
export const IpcChannel = {
  backendGetStatus: 'backend:get-status',
  backendRestart: 'backend:restart',
  backendStatus: 'backend:status',
  /** Window → main: show the folder picker. */
  pickFolder: 'dialog:pick-folder',
  /** Window → main: show the file picker. */
  pickFiles: 'dialog:pick-files',
  /** Main → window: a menu item was chosen. */
  menuCommand: 'menu:command',
  /** Window → main: the user's keyboard shortcuts, for the menu. */
  setShortcuts: 'menu:shortcuts',
  /** Window → main: the workspace whose chat it shows. */
  setViewing: 'attention:viewing',
  /** Window → main: it listens for `openWorkspace`. */
  attentionReady: 'attention:ready',
  /** Window → main: play a sound. */
  previewSound: 'attention:preview',
  /** Main → window: a notification was clicked. */
  openWorkspace: 'attention:open',
  /** Window → main: get a workspace's browser preview ready. */
  previewAllow: 'preview:allow',
  /** Window → main: remove what a workspace's preview stored. */
  previewClear: 'preview:clear',
  /** Main → window: a previewed page asked for something. */
  previewEvent: 'preview:event',
  /** Window → main: the user has taken a preview back from its agent. */
  previewRelease: 'preview:release',
  /** Main → window: a question about the preview's tabs, for an agent; and its answer. */
  previewRequest: 'preview:request',
  previewReply: 'preview:reply',
  /** Window → main: the theme in use, for what macOS draws and the window's background. */
  setAppearance: 'appearance:set',
  /** Window → main: the update settings. */
  updatesConfigure: 'updates:configure',
  /** Window → main: what the updater is doing; main → window: it changed. */
  updatesGetStatus: 'updates:get-status',
  updatesStatus: 'updates:status',
  /** Window → main: look now, download what was found, restart into it. */
  updatesCheck: 'updates:check',
  updatesDownload: 'updates:download',
  updatesInstall: 'updates:install',
  /** Protocol messages, both ways. */
  protocol: 'protocol',
} as const
