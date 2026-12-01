import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir, runGit } from '../git/test-repos.ts'
import { createFileLister } from './tree.ts'

/** One folder of the file tree. */

const dir = fixtureDir()
const root = dir.path('work')
const outside = dir.path('outside')
let db: Database
let workspaceId: string
let list: ReturnType<typeof createFileLister>

const write = (path: string, content = 'x\n') => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

beforeAll(async () => {
  mkdirSync(root)
  mkdirSync(outside)
  writeFileSync(join(outside, 'secret.txt'), 'x\n')
  runGit(root, 'init', '--quiet', '--initial-branch', 'main')
  write('.gitignore', 'build/\n*.log\n.env\n')
  write('src/file10.ts')
  write('src/file9.ts')
  write('src/deep/nested.ts')
  write('Zebra.md')
  write('apple.md')
  write('.env')
  write('debug.log')
  write('build/out.js')
  // Tracked files aren't ignored, whatever the rules say.
  write('kept.log')
  runGit(root, 'add', '-f', 'kept.log')
  symlinkSync(outside, join(root, 'away'))
  symlinkSync(join(root, 'src'), join(root, 'alias'))
  symlinkSync(join(root, 'nowhere'), join(root, 'broken'))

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
  list = createFileLister(db)
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

const names = async (path: string) => (await list(workspaceId, path)).entries.map((e) => e.name)

describe('listing a folder', () => {
  it('lists folders first, by name, without git’s own', async () => {
    expect(await names('')).toEqual([
      'alias',
      'away',
      'build',
      'src',
      '.env',
      '.gitignore',
      'apple.md',
      'broken',
      'debug.log',
      'kept.log',
      'Zebra.md',
    ])
    expect(await names('src')).toEqual(['deep', 'file9.ts', 'file10.ts'])
    expect((await list(workspaceId, 'src/deep')).entries).toEqual([
      { name: 'nested.ts', path: 'src/deep/nested.ts', kind: 'file', ignored: false },
    ])
  })

  it('marks what git ignores, inside ignored folders too', async () => {
    const ignored = (await list(workspaceId, '')).entries.filter((e) => e.ignored)
    expect(ignored.map((e) => e.name)).toEqual(['build', '.env', 'debug.log'])
    expect((await list(workspaceId, 'build')).entries).toMatchObject([
      { path: 'build/out.js', ignored: true },
    ])
  })

  it('follows a link inside the workspace, and none out of it', async () => {
    expect(await names('alias')).toEqual(['deep', 'file9.ts', 'file10.ts'])
    await expect(list(workspaceId, 'away')).rejects.toThrow('outside the workspace')
    await expect(list(workspaceId, '..')).rejects.toThrow('outside the workspace')
    await expect(list(workspaceId, outside)).rejects.toThrow('outside the workspace')
  })

  it('says when there’s no such folder, or no files at all', async () => {
    await expect(list(workspaceId, 'gone')).rejects.toThrow('isn’t there any more')
    await expect(list(workspaceId, 'apple.md')).rejects.toThrow('isn’t a folder')
    await expect(list('nobody', '')).rejects.toThrow('no files')
  })
})
