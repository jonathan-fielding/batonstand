import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { createChangeLinker } from './linker.ts'

const dir = fixtureDir()
let db: Database
beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

describe('linking the pull requests of a change', () => {
  it('writes the block into each description once, keeping the text, and again when one merges', async () => {
    const change = await db.write('createChange', { title: 'Add billing' })
    const make = async (name: string, number: number) => {
      const repo = await db.write('createRepo', { name, rootPath: dir.path(name) })
      const workspace = await db.write('createWorkspace', {
        repoId: repo.id,
        changeId: change.id,
        name,
        branch: 'feat/billing',
        directoryPath: dir.path(`w-${name}`),
      })
      await db.write('updateWorkspace', { id: workspace.id, state: 'ready' })
      const pull = await db.write('linkPullRequest', {
        workspaceId: workspace.id,
        githubRepo: `acme/${name}`,
        number,
        url: `https://github.com/acme/${name}/pull/${number}`,
        linkedBy: 'branch',
      })
      await db.write('updatePullRequest', { id: pull.id, state: 'open' })
      return pull
    }
    const shop = await make('shop', 12)
    await make('api', 7)

    const bodies = new Map([
      ['/repos/acme/shop/pulls/12', 'Shop text'],
      ['/repos/acme/api/pulls/7', 'Api text'],
    ])
    const patched: string[] = []
    const api = {
      rest: async (method: string, path: string, options?: { body?: { body: string } }) => {
        if (method === 'PATCH') {
          bodies.set(path, options?.body?.body ?? '')
          patched.push(path)
          return { status: 200, data: {}, notModified: false }
        }
        return { status: 200, data: { body: bodies.get(path) ?? null }, notModified: false }
      },
    }
    const linker = createChangeLinker({ db, api: api as never, log: () => {} })
    await linker.sync(change.id)
    expect(patched.sort()).toEqual(['/repos/acme/api/pulls/7', '/repos/acme/shop/pulls/12'])
    expect(bodies.get('/repos/acme/shop/pulls/12')).toContain('Shop text')
    expect(bodies.get('/repos/acme/shop/pulls/12')).toContain('api [#7]')

    // Nothing changed: nothing is asked again.
    patched.length = 0
    await linker.sync(change.id)
    expect(patched).toEqual([])

    await db.write('updatePullRequest', { id: shop.id, state: 'merged' })
    await linker.sync(change.id)
    expect(bodies.get('/repos/acme/api/pulls/7')).toContain(
      'shop [#12](https://github.com/acme/shop/pull/12) (merged)',
    )
  })
})
