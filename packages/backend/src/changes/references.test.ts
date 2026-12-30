import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createReferenceService, type ReferenceService } from './references.ts'

const dir = fixtureDir()
let db: Database
let references: ReferenceService
let changeId: string
let apiId: string
let webId: string

const folder = (id: string) => dir.path(`changes/${id}`)

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  references = createReferenceService({ db, changeFolder: folder })
  initRepo(dir.path('billing-api'))
  initRepo(dir.path('web'))
  apiId = (await db.write('createRepo', { name: 'billing-api', rootPath: dir.path('billing-api') }))
    .id
  webId = (await db.write('createRepo', { name: 'web', rootPath: dir.path('web') })).id
  // A change with a workspace in web.
  changeId = (
    await db.write('createWorkspace', {
      repoId: webId,
      name: 'oak',
      branch: 'feat/oak',
      directoryPath: dir.path('oak'),
    })
  ).id
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

const only = () => db.reads.listChangeReferences().filter((r) => r.changeId === changeId)

describe('references', () => {
  it('copies a repository at its default branch, away from the user’s checkout', async () => {
    await references.add(changeId, { repoId: apiId })
    await references.settled(changeId)
    const [row] = only()
    expect(row).toMatchObject({ repoId: apiId, ref: null, error: null })
    expect(row?.commit).toBe(runGit(dir.path('billing-api'), 'rev-parse', 'HEAD'))
    expect(row?.path).toBe(join(folder(changeId), 'refs', 'billing-api'))
    expect(readFileSync(join(row?.path ?? '', 'README.md'), 'utf8')).toContain('fixture')
    // A detached worktree: no branch for anyone to commit to.
    expect(runGit(row?.path ?? '', 'branch', '--show-current')).toBe('')
    expect(references.folders(changeId)).toEqual([
      { repoId: apiId, path: row?.path, repo: 'billing-api', commit: row?.commit },
    ])
  })

  it('refuses a repository twice, and one the change has a workspace in', async () => {
    await expect(references.add(changeId, { repoId: apiId })).rejects.toThrow(/already reads/)
    await expect(references.add(changeId, { repoId: webId })).rejects.toThrow(
      /already has a workspace/,
    )
  })

  it('moves the copy to the latest commit when updated', async () => {
    writeFileSync(dir.path('billing-api', 'invoice.ts'), 'export type Invoice = {}\n')
    runGit(dir.path('billing-api'), 'add', '.')
    runGit(dir.path('billing-api'), 'commit', '--quiet', '-m', 'Add invoice')
    const [before] = only()
    await references.update(changeId, before?.id ?? '')
    await references.settled(changeId)
    const [after] = only()
    expect(after?.commit).toBe(runGit(dir.path('billing-api'), 'rev-parse', 'HEAD'))
    expect(after?.commit).not.toBe(before?.commit)
    expect(existsSync(join(after?.path ?? '', 'invoice.ts'))).toBe(true)
  })

  it('can be pinned to a tag, and says why when there is no such branch or tag', async () => {
    runGit(dir.path('billing-api'), 'tag', 'v1')
    const [row] = only()
    await references.update(changeId, row?.id ?? '', 'v1')
    await references.settled(changeId)
    expect(only()[0]).toMatchObject({ ref: 'v1', error: null })

    await references.update(changeId, row?.id ?? '', 'nope')
    await references.settled(changeId)
    expect(only()[0]?.error).toMatch(/no branch or tag “nope”/)
  })

  it('deletes the copy and forgets the reference when removed', async () => {
    const [row] = only()
    await references.update(changeId, row?.id ?? '', null)
    await references.settled(changeId)
    await references.remove(changeId, row?.id ?? '')
    expect(only()).toEqual([])
    expect(existsSync(row?.path ?? '')).toBe(false)
    expect(runGit(dir.path('billing-api'), 'worktree', 'list')).not.toContain('refs')
  })

  it('keeps the list but drops the copies when a change is archived, and remakes them', async () => {
    await references.add(changeId, { repoId: apiId })
    await references.settled(changeId)
    const [row] = only()
    await references.release(changeId)
    expect(existsSync(row?.path ?? '')).toBe(false)
    expect(only()[0]).toMatchObject({ commit: null })
    expect(references.folders(changeId)).toEqual([])

    await references.restore(changeId)
    await references.settled(changeId)
    expect(existsSync(join(row?.path ?? '', 'README.md'))).toBe(true)
    expect(only()[0]?.commit).not.toBeNull()
  })

  it('deletes the copies of a repository that is removed from the app', async () => {
    const [row] = only()
    await references.removeForRepo(apiId)
    expect(only()).toEqual([])
    expect(existsSync(row?.path ?? '')).toBe(false)
  })
})
