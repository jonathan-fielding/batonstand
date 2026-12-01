import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Browser, chromium, type Page } from 'playwright-core'

const appDir = join(import.meta.dirname, '..')
// electron-builder names the x64 output folder `mac`, and the arm64 one `mac-arm64`.
const platformDir = process.arch === 'arm64' ? 'mac-arm64' : 'mac'
const appPath = (output: string) => join(appDir, output, platformDir, 'Batonstand.app')

/** The packaged apps `pnpm test:e2e` builds: `release` (package:dir) and `debug` (package:debug). */
export const APP_PATHS = {
  release: appPath('release'),
  debug: appPath('release-debug'),
  releaseExecutable: join(appPath('release'), 'Contents/MacOS/Batonstand'),
}
const executable = join(APP_PATHS.debug, 'Contents/MacOS/Batonstand')

/**
 * `BATON_E2E_VISIBLE=1` shows the app's windows during tests (and allows the tests that press real
 * keys). Otherwise they run unseen: no dock icon, no window in front, no focus taken.
 */
export const VISIBLE = process.env.BATON_E2E_VISIBLE === '1'

export interface RunningApp {
  page: Page
  /** The main process. */
  pid: number
  /** The throwaway `--user-data-dir`. */
  userData: string
  /** Main process output so far. */
  output(): string
  /** Errors the page didn't catch, including unhandled promise rejections. */
  errors(): string[]
  /** Clicks a menu item by id through Electron (debug-build hook; needs no Accessibility access). */
  clickMenuItem(id: string): Promise<void>
  /** The shortcuts the app menu has now, by menu item id (debug-build hook). */
  menuShortcuts(): Promise<Record<string, string>>
  /** The folder the next folder picker "chooses" (debug-build hook). */
  setPickedFolder(path: string): Promise<void>
  /** The files the next file picker "chooses" (debug-build hook). */
  setPickedFiles(paths: string[]): Promise<void>
  /** What would have been announced so far: notifications, sounds and the dock badge. */
  attention(): Promise<Announcement[]>
  /** The links that would have opened in the browser so far. */
  opened(): Promise<string[]>
  /**
   * The folder apps are looked for in instead of the Mac's own (debug-build hook): a test
   * "installs" one by making `<name>.app` in it.
   */
  appsDir: string
  /** What would have been opened in other apps so far: the arguments to `open`. */
  launched(): Promise<string[][]>
  /** Says whether the window has the focus, as far as notifications go (focused until told). */
  setFocused(focused: boolean): Promise<void>
  close(): Promise<void>
}

export type Announcement =
  | { type: 'notification'; title: string; body: string }
  | { type: 'sound'; sound: string }
  | { type: 'badge'; count: number }

export interface LaunchOptions {
  env?: Record<string, string>
  /** Extra command-line switches. */
  args?: string[]
  /** Reuse this data folder (to test a restart) instead of a new one; it isn't deleted on close. */
  userData?: string
  /**
   * Use the login Keychain instead of Chromium's mock keychain. Ad-hoc test builds get a new
   * signature each build, and Chromium creates its "Safe Storage" item on first cookie use, so
   * only one-off manual checks should set this.
   */
  realKeychain?: boolean
}

/**
 * Starts the packaged debug build (`pnpm package:debug`) with a throwaway profile and connects
 * Playwright to it over the DevTools protocol.
 */
export async function launchApp({
  env = {},
  args = [],
  userData: reuse,
  realKeychain = false,
}: LaunchOptions = {}): Promise<RunningApp> {
  if (!existsSync(executable)) {
    throw new Error(`${executable} not found; run \`pnpm package:debug\` first`)
  }
  const userData = reuse ?? (await mkdtemp(join(tmpdir(), 'batonstand-e2e-')))
  const menuItemFile = join(userData, 'test-menu-item')
  const menuFile = join(userData, 'test-menu')
  const pickedFolderFile = join(userData, 'test-picked-folder')
  const pickedFilesFile = join(userData, 'test-picked-files')
  const attentionFile = join(userData, 'test-attention')
  const focusFile = join(userData, 'test-focus')
  const openedFile = join(userData, 'test-opened')
  const appsDir = join(userData, 'test-apps')
  await mkdir(join(appsDir, 'Finder.app'), { recursive: true })
  const child: ChildProcess = spawn(
    executable,
    [
      `--user-data-dir=${userData}`,
      '--remote-debugging-port=0',
      ...(realKeychain ? [] : ['--use-mock-keychain']),
      ...args,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        BATON_TEST_MENU_ITEM_FILE: menuItemFile,
        BATON_TEST_MENU_FILE: menuFile,
        BATON_TEST_PICK_FOLDER_FILE: pickedFolderFile,
        BATON_TEST_PICK_FILES_FILE: pickedFilesFile,
        // Always set: no test notifies the Mac's user or touches the dock.
        BATON_TEST_ATTENTION_FILE: attentionFile,
        BATON_TEST_FOCUS_FILE: focusFile,
        // Nor opens a browser.
        BATON_TEST_OPEN_FILE: openedFile,
        // Nor another app.
        BATON_TEST_APPS_DIR: appsDir,
        // Unseen unless asked: tests then run while someone uses the Mac.
        ...(VISIBLE ? {} : { BATON_TEST_BACKGROUND: '1' }),
        ...env,
      },
    },
  )
  let output = ''
  child.stdout?.on('data', (chunk) => (output += chunk))
  child.stderr?.on('data', (chunk) => (output += chunk))

  const kill = async () => {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve))
      child.kill('SIGKILL')
      await exited
    }
    if (!reuse) await rm(userData, { recursive: true, force: true })
  }

  let browser: Browser
  let page: Page
  try {
    const endpoint = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`App didn't open DevTools:\n${output}`)),
        20_000,
      )
      child.stderr?.on('data', () => {
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(output)
        if (match?.[1]) {
          clearTimeout(timer)
          resolve(match[1])
        }
      })
      child.once('exit', (code) => reject(new Error(`App exited with ${code}:\n${output}`)))
    })
    browser = await chromium.connectOverCDP(endpoint)
    const context = browser.contexts()[0]
    if (!context) throw new Error('No browser context')
    page = context.pages()[0] ?? (await context.waitForEvent('page', { timeout: 15_000 }))
    // DevTools can be up while main has failed, so wait for the preload's API too.
    await page.waitForFunction(() => 'api' in window, undefined, { timeout: 15_000 })
  } catch (error) {
    // Don't leave a half-started app behind: a main-process error dialog keeps it running.
    await kill()
    throw new Error(`${error instanceof Error ? error.message : error}\nApp output:\n${output}`)
  }

  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return {
    page,
    errors: () => [...errors],
    pid: child.pid ?? -1,
    userData,
    output: () => output,
    async clickMenuItem(id) {
      await writeFile(menuItemFile, id)
      process.kill(child.pid ?? -1, 'SIGUSR2')
    },
    async menuShortcuts() {
      const text = await readFile(menuFile, 'utf8').catch(() => '{}')
      return JSON.parse(text) as Record<string, string>
    },
    async setPickedFolder(path) {
      await writeFile(pickedFolderFile, path)
    },
    async setPickedFiles(paths) {
      await writeFile(pickedFilesFile, paths.join('\n'))
    },
    async attention() {
      const text = await readFile(attentionFile, 'utf8').catch(() => '')
      return text
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Announcement)
    },
    async opened() {
      const noted = await readFile(openedFile, 'utf8').catch(() => '')
      return noted.split('\n').filter(Boolean)
    },
    appsDir,
    async launched() {
      const noted = await readFile(join(appsDir, 'launched.log'), 'utf8').catch(() => '')
      return noted
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[])
    },
    async setFocused(focused) {
      await writeFile(focusFile, focused ? 'focused' : 'blurred')
    },
    async close() {
      await browser.close().catch(() => {})
      if (child.exitCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve))
        child.kill()
        await exited
      }
      await kill()
    },
  }
}

/** Waits until the backend reports `running` and returns its pid. */
export async function backendPid(page: Page, timeoutMs = 15_000): Promise<number> {
  // Polled from here: `page.waitForFunction` doesn't await an async predicate.
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const status = await page.evaluate(() => window.api.backend.getStatus())
    if (status.state === 'running') return status.pid
    if (Date.now() > deadline) throw new Error(`Backend not running: ${JSON.stringify(status)}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
