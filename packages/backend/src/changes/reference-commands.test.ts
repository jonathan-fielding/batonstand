import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir, initRepo } from '../git/test-repos.ts'
import { createCommandHandlers } from '../handlers.ts'
import { createReferenceService } from './references.ts'

const dir = fixtureDir()
let db: Database
let commands: ReturnType<typeof createCommandHandlers>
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
  const secrets = {
    get: async () => undefined,
    set: async () => {},
    delete: async () => {},
    status: async () => 'unset' as const,
  }
  const references = createReferenceService({ db, changeFolder: folder })
  commands = createCommandHandlers({ db, secrets, changeFolder: folder, references })
  initRepo(dir.path('billing-api'))
  apiId = (await db.write('createRepo', { name: 'billing-api', rootPath: dir.path('billing-api') }))
    .id
  webId = (await db.write('createRepo', { name: 'web', rootPath: dir.path('web') })).id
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

describe('reading a repository for context', () => {
  it('lists it on the change, with no workspace of its own', async () => {
    const { change } = await commands['changes.addReference']({ changeId, repoId: apiId })
    expect(change.workspaceIds).toHaveLength(1)
    expect(change.references).toHaveLength(1)
    const [reference] = change.references
    expect(reference).toMatchObject({ repoId: apiId, repoName: 'billing-api', ref: null })
    expect(reference?.path).toBe(join(folder(changeId), 'refs', 'billing-api'))

    // The copy is made after the command answers: read the change again once it has been.
    await expect
      .poll(
        async () => (await commands['changes.get']({ id: changeId })).change.references[0]?.commit,
      )
      .toMatch(/^[0-9a-f]{40}$/)
    expect((await commands['changes.get']({ id: changeId })).change.references[0]).toMatchObject({
      error: null,
    })
  })

  it('refuses a repository the change already has a workspace in', async () => {
    await expect(commands['changes.addReference']({ changeId, repoId: webId })).rejects.toThrow(
      /already has a workspace/,
    )
  })

  it('stops reading it when removed', async () => {
    const reference = (await commands['changes.get']({ id: changeId })).change.references[0]
    const { change } = await commands['changes.removeReference']({
      changeId,
      referenceId: reference?.id ?? '',
    })
    expect(change.references).toEqual([])
  })

  it('refuses one the change doesn’t read, or a change that isn’t there', async () => {
    await expect(
      commands['changes.removeReference']({ changeId, referenceId: 'nope' }),
    ).rejects.toThrow(/isn’t read by this change/)
    await expect(
      commands['changes.addReference']({ changeId: 'nope', repoId: apiId }),
    ).rejects.toThrow(/no longer exists/)
  })
})
