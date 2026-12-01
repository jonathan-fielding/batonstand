import { execFile } from 'node:child_process'
import { appendFileSync, existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { type OpenApp, ProtocolError } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { insideWorkspace } from '../files/inside.ts'
import { KNOWN_APPS, type KnownApp } from './apps.ts'

/** Where macOS keeps apps. */
const APP_FOLDERS = [
  '/Applications',
  join(homedir(), 'Applications'),
  '/Applications/Utilities',
  '/System/Applications',
  '/System/Applications/Utilities',
  '/System/Library/CoreServices',
]

/** Runs macOS's `open`, without a shell. */
const macOpen = (args: string[]) =>
  new Promise<void>((resolve, reject) => {
    execFile('/usr/bin/open', args, { timeout: 20_000 }, (error, _stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message))
      else resolve()
    })
  })

export interface OpenInOptions {
  /** Where to look for apps. */
  folders?: readonly string[]
  /** Runs `open` with these arguments. */
  launch?: (args: string[]) => Promise<void>
}

/**
 * For debug builds' end-to-end tests: only the apps in this folder are found, and what would
 * have been opened is noted there. Nothing is started.
 */
export const recordedOpenIn = (folder: string): OpenInOptions => ({
  folders: [folder],
  launch: async (args) => {
    appendFileSync(join(folder, 'launched.log'), `${JSON.stringify(args)}\n`)
  },
})

/**
 * What `open` is asked to do for an app: always naming the app, so nothing in a workspace is
 * run by being opened, and a terminal is only ever given a folder.
 */
export function openArgs(
  known: KnownApp,
  appPath: string,
  { root, file }: { root: string; file?: string },
): string[] {
  if (known.kind === 'finder') return file ? ['-R', file] : ['-a', appPath, root]
  if (known.kind === 'git') return ['-a', appPath, root]
  if (known.kind === 'editor') return ['-a', appPath, file ?? root]
  const folder = file ? dirname(file) : root
  return known.startingIn
    ? ['-n', '-a', appPath, '--args', ...known.startingIn(folder)]
    : ['-a', appPath, folder]
}

export function createOpenIn(
  db: Database,
  { folders = APP_FOLDERS, launch = macOpen }: OpenInOptions = {},
) {
  /** Where an app is installed, if it is. */
  const installed = ({ bundles }: KnownApp) =>
    bundles
      .flatMap((bundle) => folders.map((folder) => join(folder, `${bundle}.app`)))
      .find((path) => existsSync(path))

  return {
    apps(): OpenApp[] {
      return KNOWN_APPS.filter(installed).map(({ id, name, kind }) => ({ id, name, kind }))
    },
    async open(workspaceId: string, appId: string, path?: string): Promise<void> {
      const known = KNOWN_APPS.find((app) => app.id === appId)
      const appPath = known && installed(known)
      if (!known || !appPath) {
        throw new ProtocolError('not_found', 'That app isn’t installed.')
      }
      const { root, real } = await insideWorkspace(db, workspaceId, path ?? '')
      const file = path && (await stat(real)).isFile() ? real : undefined
      // A folder inside the workspace is opened as the workspace is.
      const target = file ? { root, file } : { root: path ? real : root }
      await launch(openArgs(known, appPath, target)).catch((error: Error) => {
        throw new ProtocolError('internal', `${known.name} couldn’t be opened: ${error.message}`)
      })
    },
  }
}
