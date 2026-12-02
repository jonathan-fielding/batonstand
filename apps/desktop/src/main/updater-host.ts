import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, readdir, stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { UpdatePreferences, type UpdateStatus } from '@batonstand/protocol'
import { app, autoUpdater, BrowserWindow, ipcMain } from 'electron'
import { IpcChannel } from '../shared/ipc-channels.ts'
import { isTrustedSender } from './ipc.ts'
import { createUpdater, type Updater } from './updater.ts'

/**
 * The updater's work that needs macOS or Electron: whether this copy can update itself, the
 * code signature checks, and Squirrel.Mac (Electron's `autoUpdater`), which swaps the bundle when
 * the app quits. Squirrel downloads from a feed URL, so it's given one on this Mac that serves
 * the zip already downloaded and checked; it then checks the new app's signature against the
 * running one's itself.
 */

const run = promisify(execFile)

/**
 * Deletes `path` and all in it. Not `fs.rm`: in Electron's main process `fs` treats `.asar` files
 * as folders, so it can't delete the `app.asar` in a downloaded app and fails with ENOTEMPTY.
 */
async function removeAll(path: string): Promise<void> {
  await run('/bin/rm', ['-rf', path])
}

/** The running app's bundle, `…/Batonstand.app`. */
const runningBundle = () => resolve(app.getPath('exe'), '../../..')

/** The Developer ID team that signed an app, or undefined (ad-hoc or unsigned). */
async function teamOf(bundle: string): Promise<string | undefined> {
  // codesign describes the signature on stderr, and fails when there's none.
  const stderr = await run('codesign', ['-dv', '--verbose=2', bundle]).then(
    (done) => done.stderr,
    () => '',
  )
  const team = /^TeamIdentifier=(.+)$/m.exec(stderr)?.[1]?.trim()
  return team && team !== 'not set' ? team : undefined
}

async function whyUnavailable(): Promise<string | undefined> {
  if (!app.isPackaged) return 'Development builds don’t update themselves.'
  if (__BATON_DEBUG_BUILD__) return 'Test builds don’t update themselves.'
  if (process.platform !== 'darwin') return 'Updates are only for macOS.'
  const bundle = runningBundle()
  if (bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/')) {
    return 'Move Batonstand to your Applications folder, then open it from there to get updates.'
  }
  if (!(await teamOf(bundle))) {
    return 'This copy isn’t signed with a Developer ID, so it can’t update itself. New versions are on GitHub.'
  }
  return undefined
}

/**
 * Unzips the download and checks the app in it: its signature holds (`codesign --verify --deep
 * --strict`), Gatekeeper accepts it (so it's notarised), the same team signed it as the running
 * app, and it's the version the release says.
 */
async function verifyApp(zipPath: string, version: string): Promise<void> {
  const dir = await mkdtemp(join(dirname(zipPath), 'check-'))
  try {
    await run('ditto', ['-x', '-k', zipPath, dir])
    const apps = (await readdir(dir)).filter((name) => name.endsWith('.app'))
    if (apps.length !== 1 || !apps[0]) throw new Error('The download doesn’t hold one app')
    const bundle = join(dir, apps[0])
    await run('codesign', ['--verify', '--deep', '--strict', bundle]).catch((error: Error) => {
      throw new Error(`The new version’s code signature doesn’t hold: ${error.message}`)
    })
    await run('spctl', ['--assess', '--type', 'execute', bundle]).catch((error: Error) => {
      throw new Error(`Gatekeeper doesn’t accept the new version: ${error.message}`)
    })
    const [theirs, ours] = await Promise.all([teamOf(bundle), teamOf(runningBundle())])
    if (!theirs || theirs !== ours) {
      throw new Error(`The new version is signed by ${theirs ?? 'no team'}, not ${ours}`)
    }
    const plist = join(bundle, 'Contents/Info.plist')
    const { stdout } = await run('plutil', [
      '-extract',
      'CFBundleShortVersionString',
      'raw',
      '-o',
      '-',
      plist,
    ])
    if (stdout.trim() !== version) {
      throw new Error(`The download is version ${stdout.trim()}, not ${version}`)
    }
  } finally {
    // Left behind, it's deleted before the next download; it mustn't hide how the check went.
    await removeAll(dir).catch((error: Error) => {
      console.warn('[updates] couldn’t delete', dir, error.message)
    })
  }
}

/** Serves `zipPath` to Squirrel.Mac, on this Mac only, until it has downloaded it. */
async function stageWithSquirrel(zipPath: string): Promise<void> {
  const secret = randomBytes(16).toString('hex')
  const { size } = await stat(zipPath)
  let base = ''
  const server: Server = createServer((request, response) => {
    if (request.url === `/${secret}/feed`) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ url: `${base}/${secret}/update.zip` }))
    } else if (request.url === `/${secret}/update.zip`) {
      response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': size })
      createReadStream(zipPath).pipe(response)
    } else {
      response.writeHead(404).end()
    }
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    await new Promise<void>((done, fail) => {
      const finished = () => {
        autoUpdater.off('error', failed)
        autoUpdater.off('update-not-available', notOffered)
      }
      const downloaded = () => {
        finished()
        done()
      }
      const failed = (error: Error) => {
        finished()
        autoUpdater.off('update-downloaded', downloaded)
        fail(new Error(`macOS’s updater refused it: ${error.message}`))
      }
      const notOffered = () => failed(new Error('it saw no update'))
      autoUpdater.once('update-downloaded', downloaded)
      autoUpdater.once('error', failed)
      autoUpdater.once('update-not-available', notOffered)
      autoUpdater.setFeedURL({ url: `${base}/${secret}/feed`, serverType: 'json' })
      autoUpdater.checkForUpdates()
    })
  } finally {
    server.close()
  }
}

/** Sets up the updater and its IPC. `beforeInstall` lets the backend save its work first. */
export function startUpdater({
  allowedOrigin,
  beforeInstall,
}: {
  allowedOrigin: string
  beforeInstall: () => Promise<void>
}): Updater {
  // An error with no listener would be thrown; staging listens for its own.
  autoUpdater.on('error', (error) => console.error('[updates] macOS’s updater:', error.message))
  const updater = createUpdater({
    version: app.getVersion(),
    arch: process.arch,
    dir: join(app.getPath('userData'), 'updates'),
    remove: removeAll,
    unavailable: whyUnavailable,
    verify: verifyApp,
    stage: stageWithSquirrel,
    install: () => {
      void beforeInstall().finally(() => autoUpdater.quitAndInstall())
    },
    onStatus: (status: UpdateStatus) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcChannel.updatesStatus, status)
      }
    },
  })
  ipcMain.on(IpcChannel.updatesConfigure, (event, value: unknown) => {
    if (!isTrustedSender(event, allowedOrigin)) return
    const parsed = UpdatePreferences.safeParse(value)
    if (parsed.success) updater.configure(parsed.data)
  })
  ipcMain.handle(IpcChannel.updatesGetStatus, (event) =>
    isTrustedSender(event, allowedOrigin) ? updater.status : undefined,
  )
  ipcMain.on(IpcChannel.updatesCheck, (event) => {
    if (isTrustedSender(event, allowedOrigin)) void updater.check(true)
  })
  ipcMain.on(IpcChannel.updatesDownload, (event) => {
    if (isTrustedSender(event, allowedOrigin)) void updater.download()
  })
  ipcMain.on(IpcChannel.updatesInstall, (event) => {
    if (isTrustedSender(event, allowedOrigin)) updater.install()
  })
  return updater
}
