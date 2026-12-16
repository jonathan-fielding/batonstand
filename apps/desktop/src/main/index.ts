import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, powerSaveBlocker, safeStorage, session } from 'electron'
import { createAppearance } from './appearance.ts'
import { handleArtifactScheme } from './artifacts.ts'
import { createAttentionCenter } from './attention.ts'
import { electronAttentionHost } from './attention-host.ts'
import { BackendHost } from './backend-host.ts'
import { createExtensionPages } from './extension-pages.ts'
import { createExtensionProcesses } from './extension-processes.ts'
import { createHostCallHandler } from './host-calls.ts'
import {
  registerAttentionIpc,
  registerBackendIpc,
  registerDialogIpc,
  registerMenuIpc,
  registerPreviewIpc,
  registerProtocolRelay,
} from './ipc.ts'
import { createKeepAwake } from './keep-awake.ts'
import { setUpMainLogging } from './logging.ts'
import { setApplicationMenu } from './menu.ts'
import { createPreviewAgent } from './preview-agent.ts'
import { optionHeld } from './safe-mode.ts'
import { SecretStore } from './secret-store.ts'
import {
  APP_ORIGIN,
  applyDevCsp,
  cutOffNetwork,
  denyPermissions,
  handleAppScheme,
  hardenAllWebContents,
  lockNavigation,
  refuseRemoteDebugging,
  registerAppScheme,
} from './security.ts'
import { startUpdater } from './updater-host.ts'

const devServerUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL

// Dev builds keep their own data, so trying things out never touches a packaged app's database.
// A `--user-data-dir` switch (used by the end-to-end tests) wins over both.
if (!app.isPackaged && !app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', join(app.getPath('appData'), 'Batonstand Dev'))
}

const logs = setUpMainLogging()

/**
 * Debug builds only: run unseen, for end-to-end tests while someone uses the Mac. No dock icon,
 * and the window is shown (so pages keep rendering) but fully transparent, never focused and
 * click-through.
 */
const runUnseen = __BATON_DEBUG_BUILD__ && process.env.BATON_TEST_BACKGROUND === '1'
if (runUnseen) app.dock?.hide()

/**
 * Debug builds only (e2e tests): replay a recorded agent session instead of Claude Code, talk to
 * a local fake GitHub, and note what would be opened in other apps instead of opening it.
 */
function testAgentArgs(): string[] {
  if (!__BATON_DEBUG_BUILD__) return []
  const recording = process.env.BATON_TEST_AGENT_RECORDING
  const delay = process.env.BATON_TEST_AGENT_DELAY_MS
  const github = process.env.BATON_TEST_GITHUB_URL
  const apps = process.env.BATON_TEST_APPS_DIR
  return [
    // The end-to-end tests start with no repository; the introduction would be in their way.
    ...(process.env.BATON_TEST_SHOW_INTRO === '1' ? [] : ['--test-skip-intro']),
    ...(recording ? [`--test-agent-recording=${recording}`] : []),
    ...(delay ? [`--test-agent-delay=${delay}`] : []),
    ...(github ? [`--test-github-url=${github}`] : []),
    ...(apps ? [`--test-apps-dir=${apps}`] : []),
  ]
}

/**
 * Worktrees go where people can find them: `~/Batonstand/workspaces`, or
 * `~/Batonstand Dev/workspaces` for dev builds. With `--user-data-dir` (the end-to-end tests),
 * they stay inside that folder.
 */
function workspacesDir(): string {
  if (app.commandLine.hasSwitch('user-data-dir')) return join(app.getPath('userData'), 'workspaces')
  return join(app.getPath('home'), app.isPackaged ? 'Batonstand' : 'Batonstand Dev', 'workspaces')
}

/**
 * Where bundled tools such as `gh` are: the app's Resources/bin, or in development the copy
 * `scripts/fetch-gh.mjs` downloaded, if it has been.
 */
function toolsDirArgs(): string[] {
  const dir = app.isPackaged
    ? join(process.resourcesPath, 'bin')
    : join(app.getAppPath(), '../../resources/gh', process.arch)
  return existsSync(join(dir, 'gh')) ? [`--tools-dir=${dir}`] : []
}

/** The built-in theme packages: Resources/themes, or the app's `themes` folder. */
function themesArg(): string {
  const dir = app.isPackaged
    ? join(process.resourcesPath, 'themes')
    : join(app.getAppPath(), 'themes')
  return `--themes-dir=${dir}`
}

/** The bundled ripgrep, for Search in files: Resources/bin, or the downloaded copy. */
function rgArgs(): string[] {
  const path = app.isPackaged
    ? join(process.resourcesPath, 'bin/rg')
    : join(app.getAppPath(), '../../resources/rg', process.arch, 'rg')
  return existsSync(path) ? [`--rg-path=${path}`] : []
}

refuseRemoteDebugging()
registerAppScheme()
const appOrigin = devServerUrl ? new URL(devServerUrl).origin : APP_ORIGIN
hardenAllWebContents(appOrigin)

if (!app.requestSingleInstanceLock()) {
  app.quit()
}

/**
 * Read at once, as the key may soon be let go. An unseen test run doesn't look unless it asks
 * to, so a key someone's holding while it starts changes nothing.
 */
const safeMode = app.commandLine.hasSwitch('safe-mode')
  ? Promise.resolve(true)
  : runUnseen && process.env.BATON_TEST_KEY_CHECK !== '1'
    ? Promise.resolve(false)
    : optionHeld()

let mainWindow: BrowserWindow | undefined

// safeStorage's key is in the Keychain; it's usable once the app is ready, before any host call.
const secrets = new SecretStore(join(app.getPath('userData'), 'secrets.json'), safeStorage)

const appearance = createAppearance(join(app.getPath('userData'), 'appearance.json'))

const attention = createAttentionCenter(
  electronAttentionHost({
    window: () => mainWindow,
    reveal: () => {
      if (!mainWindow) openMainWindow()
      else if (!runUnseen) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        app.focus({ steal: true })
      }
    },
  }),
)

const keepAwake = createKeepAwake(powerSaveBlocker, (line) => console.log(`[power] ${line}`))

const extensions = {
  processes: createExtensionProcesses({
    entryPath: join(import.meta.dirname, 'extension-host.js'),
    toBackend: (message, ports) => backend.post(message, ports),
    output: logs.backend,
  }),
  pages: createExtensionPages(join(app.getPath('userData'), 'plugins'), appOrigin),
}

/** What the backend is started with; `--safe-mode` joins it before the first start. */
const backendArgs = [
  `--data-dir=${app.getPath('userData')}`,
  `--logs-dir=${logs.dir}`,
  `--workspaces-dir=${workspacesDir()}`,
  `--app-version=${app.getVersion()}`,
  ...toolsDirArgs(),
  ...rgArgs(),
  themesArg(),
  ...testAgentArgs(),
]

const backend: BackendHost = new BackendHost({
  entryPath: join(import.meta.dirname, 'backend.js'),
  args: backendArgs,
  output: logs.backend,
  echoOutput: !app.isPackaged,
  onHostCall: createHostCallHandler(
    secrets,
    attention,
    createPreviewAgent(() => mainWindow),
    extensions,
    keepAwake,
  ),
})
// A backend that goes takes its extensions with it; the next one starts its own. Its agents
// stop too, so the Mac may sleep.
backend.onStatus((status) => {
  if (status.state === 'running') return
  extensions.processes.stopAll()
  keepAwake.set(false)
})

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: 'Batonstand',
    // The renderer draws the title bar: the sidebar's top 32 px drag the window.
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 12, y: 10 },
    // The theme's background, so the window doesn't flash before the page paints.
    backgroundColor: appearance.background(),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      // For the browser preview alone (preview.ts decides what may attach).
      webviewTag: true,
      spellcheck: false,
      // An unseen test window may count as hidden; keep its timers and frames running.
      backgroundThrottling: !runUnseen,
    },
  })

  if (runUnseen) {
    window.setOpacity(0)
    window.setIgnoreMouseEvents(true)
    window.once('ready-to-show', () => window.showInactive())
  } else {
    window.once('ready-to-show', () => window.show())
  }
  lockNavigation(window, appOrigin)

  if (devServerUrl) {
    void window.loadURL(devServerUrl)
  } else {
    void window.loadURL(`${APP_ORIGIN}/index.html`)
  }
  return window
}

function openMainWindow() {
  mainWindow = createWindow()
  mainWindow.on('closed', () => {
    mainWindow = undefined
  })
}

app.on('second-instance', () => {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.focus()
})

app.whenReady().then(async () => {
  const ses = session.defaultSession
  // Before any page loads.
  await cutOffNetwork(ses, { loopback: devServerUrl !== undefined })
  denyPermissions(ses, appOrigin)
  handleArtifactScheme(ses, join(app.getPath('userData'), 'artifacts'), appOrigin)
  extensions.pages.handle(ses)
  if (devServerUrl) {
    applyDevCsp(ses, devServerUrl)
  } else {
    handleAppScheme(ses, join(import.meta.dirname, '../renderer'))
  }

  const updater = startUpdater({
    allowedOrigin: appOrigin,
    // The backend saves its work before the app quits into the new version.
    beforeInstall: async () => {
      await backend.shutdown()
      backendStopped = true
    },
  })
  /** Check for Updates…: the window says what was found. */
  const checkForUpdates = () => {
    if (!mainWindow) openMainWindow()
    void updater.check(true)
  }
  setApplicationMenu({ logsDir: logs.dir, checkForUpdates })
  registerMenuIpc(
    (shortcuts) => setApplicationMenu({ logsDir: logs.dir, shortcuts, checkForUpdates }),
    appOrigin,
  )
  registerBackendIpc(backend, appOrigin)
  registerProtocolRelay(backend, appOrigin)
  registerDialogIpc(appOrigin)
  registerAttentionIpc(attention, appOrigin)
  registerPreviewIpc(appOrigin)
  appearance.start(appOrigin)
  if (await safeMode) backendArgs.push('--safe-mode')
  backend.start()

  openMainWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openMainWindow()
  })
})

// Quitting waits, once, for the backend to save its work.
let backendStopped = false
app.on('before-quit', (event) => {
  if (backendStopped) return
  event.preventDefault()
  void backend.shutdown().finally(() => {
    backendStopped = true
    app.quit()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
