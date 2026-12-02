import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { createImageReader } from './image.ts'

/** Pictures an agent's message shows, read from its workspace. */

const dir = fixtureDir()
const root = dir.path('work')
const outside = dir.path('outside')
const PNG = Buffer.from('89504e470d0a1a0a', 'hex')
let db: Database
let workspaceId: string
let read: ReturnType<typeof createImageReader>

beforeAll(async () => {
  mkdirSync(join(root, '.context'), { recursive: true })
  mkdirSync(outside)
  writeFileSync(join(root, '.context/shot.png'), PNG)
  writeFileSync(join(root, 'notes.txt'), 'x\n')
  writeFileSync(join(outside, 'secret.png'), PNG)
  symlinkSync(join(outside, 'secret.png'), join(root, 'away.png'))
  symlinkSync(join(root, 'notes.txt'), join(root, 'notes.png'))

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
  read = createImageReader(db)
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

describe('files.image', () => {
  const shown = { image: { type: 'image/png', data: PNG.toString('base64') } }

  it('reads a picture by its path in the workspace, or its full path', async () => {
    expect(await read(workspaceId, '.context/shot.png')).toEqual(shown)
    expect(await read(workspaceId, join(root, '.context/shot.png'))).toEqual(shown)
  })

  it('shows nothing outside the workspace, through .. or a link', async () => {
    expect(await read(workspaceId, join(outside, 'secret.png'))).toEqual({ image: null })
    expect(await read(workspaceId, '../outside/secret.png')).toEqual({ image: null })
    expect(await read(workspaceId, 'away.png')).toEqual({ image: null })
  })

  it('shows nothing that isn’t a picture, or isn’t there', async () => {
    expect(await read(workspaceId, 'notes.txt')).toEqual({ image: null })
    expect(await read(workspaceId, 'notes.png')).toEqual({ image: null })
    expect(await read(workspaceId, 'gone.png')).toEqual({ image: null })
  })
})
