import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { createOpenIn } from './service.ts'

/** Opening a workspace in another app. Nothing is started: the arguments are looked at. */

const dir = fixtureDir()
const root = dir.path('work')
const apps = dir.path('Applications')
const more = dir.path('Utilities')
let db: Database
let workspaceId: string
const launched: string[][] = []
let openIn: ReturnType<typeof createOpenIn>

const appPath = (folder: string, name: string) => join(folder, `${name}.app`)

beforeAll(async () => {
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src/a.ts'), 'x\n')
  writeFileSync(dir.path('secret.txt'), 'x\n')
  symlinkSync(dir.path('secret.txt'), join(root, 'away'))
  for (const name of ['Visual Studio Code', 'Fork', 'WezTerm', 'iTerm2', 'Finder']) {
    mkdirSync(appPath(apps, name), { recursive: true })
  }
  mkdirSync(appPath(more, 'Terminal'), { recursive: true })
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  const repo = await db.write('createRepo', { name: 'demo', rootPath: root })
  const workspace = await db.write('createWorkspace', {
    repoId: repo.id,
    name: 'oak',
    branch: 'oak',
    directoryPath: root,
  })
  workspaceId = workspace.id
  await db.write('updateWorkspace', { id: workspaceId, state: 'ready' })
  openIn = createOpenIn(db, {
    folders: [apps, more],
    launch: async (args) => {
      launched.push(args)
    },
  })
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

const argsFor = async (appId: string, path?: string) => {
  await openIn.open(workspaceId, appId, path)
  return launched.at(-1)
}

describe('open in', () => {
  it('offers what’s installed, in order', () => {
    expect(openIn.apps().map((app) => app.id)).toEqual([
      'vscode',
      'fork',
      'terminal',
      'iterm',
      'wezterm',
      'finder',
    ])
  })

  it('opens the workspace, naming the app', async () => {
    expect(await argsFor('vscode')).toEqual(['-a', appPath(apps, 'Visual Studio Code'), root])
    expect(await argsFor('terminal')).toEqual(['-a', appPath(more, 'Terminal'), root])
    expect(await argsFor('finder')).toEqual(['-a', appPath(apps, 'Finder'), root])
    expect(await argsFor('wezterm')).toEqual([
      '-n',
      '-a',
      appPath(apps, 'WezTerm'),
      '--args',
      'start',
      '--cwd',
      root,
    ])
  })

  it('gives each kind of app what it can use for a file', async () => {
    const file = join(root, 'src/a.ts')
    expect(await argsFor('vscode', 'src/a.ts')).toEqual([
      '-a',
      appPath(apps, 'Visual Studio Code'),
      file,
    ])
    // Never the file itself to a terminal: it could be run.
    expect(await argsFor('iterm', 'src/a.ts')).toEqual([
      '-a',
      appPath(apps, 'iTerm2'),
      join(root, 'src'),
    ])
    expect(await argsFor('fork', 'src/a.ts')).toEqual(['-a', appPath(apps, 'Fork'), root])
    expect(await argsFor('finder', 'src/a.ts')).toEqual(['-R', file])
  })

  it('opens nothing outside the workspace, or in an app that isn’t there', async () => {
    const before = launched.length
    for (const path of ['../secret.txt', 'away', dir.path('secret.txt')]) {
      await expect(openIn.open(workspaceId, 'vscode', path)).rejects.toThrow(
        'outside the workspace',
      )
    }
    await expect(openIn.open(workspaceId, 'xcode')).rejects.toThrow('isn’t installed')
    await expect(openIn.open(workspaceId, '/bin/sh')).rejects.toThrow('isn’t installed')
    await expect(openIn.open(workspaceId, 'vscode', 'gone.ts')).rejects.toThrow(
      'isn’t there any more',
    )
    expect(launched).toHaveLength(before)
  })

  it('says why an app couldn’t be opened', async () => {
    const failing = createOpenIn(db, {
      folders: [apps],
      launch: () => Promise.reject(new Error('it is damaged')),
    })
    await expect(failing.open(workspaceId, 'vscode')).rejects.toThrow(
      'VS Code couldn’t be opened: it is damaged',
    )
  })
})
