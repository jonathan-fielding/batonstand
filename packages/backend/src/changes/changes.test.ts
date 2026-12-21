import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { createCommandHandlers } from '../handlers.ts'

const dir = fixtureDir()
let db: Database
let commands: ReturnType<typeof createCommandHandlers>
let repoId: string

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
  commands = createCommandHandlers({
    db,
    secrets,
    changeFolder: (id) => dir.path(`changes/${id}`),
  })
  repoId = (await db.write('createRepo', { name: 'web', rootPath: dir.path('web') })).id
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

const workspace = (name: string, changeId?: string) =>
  db.write('createWorkspace', {
    repoId,
    name,
    branch: `feat/${name}`,
    directoryPath: dir.path(name),
    changeId,
  })

describe('changes', () => {
  it('lists each workspace in a change named after it, until the change is named', async () => {
    const oak = await workspace('oak')
    const elm = await workspace('elm', oak.id)
    const { changes } = await commands['changes.list']({})
    const change = changes.find((c) => c.id === oak.id)
    expect(change).toMatchObject({
      title: 'oak',
      named: false,
      branch: 'feat/oak',
      workspaceIds: [oak.id, elm.id],
      refs: [],
      archivedAt: null,
    })
    expect(changes.some((c) => c.id === elm.id)).toBe(false)

    await db.write('updateChange', { id: oak.id, title: 'Team billing', goal: 'Teams pay' })
    await db.write('addChangeRefs', {
      changeId: oak.id,
      refs: [
        { kind: 'jira', key: 'PAY-142', url: 'https://example.invalid/PAY-142' },
        { kind: 'jira', key: 'PAY-142', url: 'https://example.invalid/PAY-142' },
      ],
    })
    expect((await commands['changes.get']({ id: oak.id })).change).toMatchObject({
      title: 'Team billing',
      named: true,
      goal: 'Teams pay',
      refs: [{ kind: 'jira', key: 'PAY-142', url: 'https://example.invalid/PAY-142', title: null }],
    })
  })

  it('lists archived changes apart, and says when one is gone', async () => {
    const ash = await workspace('ash')
    await db.write('updateChange', { id: ash.id, archivedAt: 10 })
    expect((await commands['changes.list']({})).changes.map((c) => c.id)).not.toContain(ash.id)
    expect((await commands['changes.list']({ archived: true })).changes.map((c) => c.id)).toEqual([
      ash.id,
    ])
    await expect(commands['changes.get']({ id: 'missing' })).rejects.toThrow(
      'That change no longer exists.',
    )
  })

  it('shows each workspace’s change and place in it', async () => {
    const fir = await workspace('fir')
    const yew = await workspace('yew', fir.id)
    const { workspaces } = await commands['workspaces.list']({})
    expect(workspaces.find((w) => w.id === yew.id)).toMatchObject({
      changeId: fir.id,
      changePosition: 1,
      dependsOn: null,
    })
  })

  it('starts a joining workspace on the change’s branch, unless its repository has it', async () => {
    const api = (await db.write('createRepo', { name: 'api', rootPath: dir.path('api') })).id
    const join = (name: string, repo: string, changeId: string) =>
      db.write('insertWorkspace', {
        repoId: repo,
        candidates: [name],
        branchPrefix: 'alex/',
        parentDir: dir.path(name),
        targetBranch: 'main',
        changeId,
      })
    const first = await workspace('pine')
    expect((await join('pine-api', api, first.id))?.branch).toBe('feat/pine')
    // Another of the same repository can't have the branch checked out as well.
    expect((await join('pine-two', repoId, first.id))?.branch).toBe('alex/pine-two')
  })

  it('proposes the branch a change of one is renamed to, and keeps it once others join', async () => {
    const ash = await workspace('birch')
    await db.write('updateWorkspace', { id: ash.id, branch: 'fix/login-redirect' })
    expect(db.reads.getChange(ash.id)?.branch).toBe('fix/login-redirect')
    await workspace('hazel', ash.id)
    await db.write('updateWorkspace', { id: ash.id, branch: 'fix/login' })
    expect(db.reads.getChange(ash.id)?.branch).toBe('fix/login-redirect')
  })

  it('keeps notes the change’s workspaces share', async () => {
    const yew = await workspace('alder')
    expect((await commands['changes.notes']({ id: yew.id })).text).toBe('')
    await commands['changes.setNotes']({ id: yew.id, text: 'Amounts are in cents.' })
    expect((await commands['changes.notes']({ id: yew.id })).text).toBe('Amounts are in cents.')
  })
})
