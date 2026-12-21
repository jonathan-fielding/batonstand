import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from './db/index.ts'
import { fixtureDir } from './git/test-repos.ts'
import { createCommandHandlers, createStreamHandlers } from './handlers.ts'
import { createSidebarUpdates, SIDEBAR_WRITES } from './sidebar-updates.ts'

const dir = fixtureDir()
const sidebarUpdates = createSidebarUpdates(10)
let db: Database
let commands: ReturnType<typeof createCommandHandlers>
let repoId: string

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../drizzle'),
    workerPath: new URL('./db/worker.ts', import.meta.url),
    onWrite: (op) => SIDEBAR_WRITES.has(op) && sidebarUpdates.notify(),
  })
  const secrets = {
    get: async () => undefined,
    set: async () => {},
    delete: async () => {},
    status: async () => 'unset' as const,
  }
  commands = createCommandHandlers({ db, secrets, sidebarUpdates })
  repoId = (await db.write('createRepo', { name: 'demo', rootPath: dir.path('demo') })).id
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

async function workspace(name: string) {
  const row = await db.write('createWorkspace', {
    repoId,
    name,
    branch: name,
    directoryPath: dir.path(name),
  })
  await db.write('updateWorkspace', { id: row.id, state: 'ready' })
  return row.id
}
const list = async () => (await commands['workspaces.list']({})).workspaces
const find = async (id: string) => (await list()).find((w) => w.id === id)

describe('sidebar data', () => {
  it('renames a workspace, leaving its branch, and goes back to the usual name', async () => {
    const id = await workspace('oak')
    await commands['workspaces.rename']({ id, name: 'Checkout flow' })
    expect(await find(id)).toMatchObject({ name: 'Checkout flow', renamed: true, branch: 'oak' })
    await db.write('updateWorkspace', { id, branch: 'add-cart' })
    expect((await find(id))?.name).toBe('Checkout flow')
    await commands['workspaces.rename']({ id, name: null })
    expect(await find(id)).toMatchObject({ name: 'add-cart', renamed: false })
    await expect(commands['workspaces.rename']({ id: 'gone', name: 'x' })).rejects.toThrow(
      'no longer exists',
    )
  })

  it('shows each workspace’s busiest chat status', async () => {
    const id = await workspace('status')
    expect(await find(id)).toMatchObject({ activity: 'idle', sessionIds: [], unread: false })
    const a = await db.write('createSession', { workspaceId: id, agentType: 'claude' })
    const b = await db.write('createSession', { workspaceId: id, agentType: 'claude' })
    await db.write('updateSession', { id: a.id, status: 'error' })
    expect(await find(id)).toMatchObject({ activity: 'error', sessionIds: [a.id, b.id] })
    await db.write('updateSession', { id: b.id, status: 'waiting_for_user' })
    expect((await find(id))?.activity).toBe('waiting')
    await db.write('updateSession', { id: b.id, status: 'running' })
    expect((await find(id))?.activity).toBe('working')
  })

  it('marks a workspace unread when a turn ends after the user last looked', async () => {
    const id = await workspace('unread')
    await db.write('updateWorkspace', { id, lastActivityAt: 100, lastViewedAt: 100 })
    expect((await find(id))?.unread).toBe(false)
    await db.write('updateWorkspace', { id, lastActivityAt: 200 })
    expect(await find(id)).toMatchObject({ unread: true, lastActivityAt: 200 })
    await commands['workspaces.markViewed']({ id })
    expect((await find(id))?.unread).toBe(false)
  })

  it('keeps where the work stands: the user’s choice, or else worked out', async () => {
    const id = await workspace('standing')
    const status = async () => (await find(id))?.status
    expect(await status()).toBe('backlog')
    await db.write('updateWorkspace', { id, lastActivityAt: 100 })
    expect(await status()).toBe('in-progress')
    const link = await db.write('linkPullRequest', {
      workspaceId: id,
      githubRepo: 'acme/widgets',
      number: 7,
      url: 'https://github.com/acme/widgets/pull/7',
      linkedBy: 'user',
      state: 'open',
    })
    expect(await status()).toBe('in-review')
    await commands['workspaces.setStatus']({ id, status: 'canceled' })
    // The user's choice holds whatever GitHub says next.
    await db.write('updatePullRequest', { id: link.id, state: 'merged' })
    expect(await status()).toBe('canceled')
    await commands['workspaces.setStatus']({ id, status: null })
    expect(await status()).toBe('done')
    // Choosing what it would be anyway leaves it following.
    await commands['workspaces.setStatus']({ id, status: 'done' })
    await db.write('updatePullRequest', { id: link.id, state: 'open' })
    expect(await status()).toBe('in-review')
    await expect(
      Promise.resolve(commands['workspaces.setStatus']({ id: 'gone', status: 'done' })),
    ).rejects.toThrow('no longer exists')
  })

  it('signals changes on the sidebar.updated stream after writes', async () => {
    const stream = createStreamHandlers({ db, sidebarUpdates })['sidebar.updated']
    const items: number[] = []
    const controller = new AbortController()
    const done = stream({}, { next: (item) => items.push(item.at) > 0, signal: controller.signal })
    expect(items).toHaveLength(1) // straight away
    const id = await workspace('signal')
    await commands['workspaces.rename']({ id, name: 'Signal' })
    await expect.poll(() => items.length).toBe(2)
    controller.abort()
    await done
  })

  it('coalesces a burst of changes into one signal', async () => {
    const burst = createSidebarUpdates(10)
    let heard = 0
    burst.subscribe(() => heard++)
    burst.notify()
    burst.notify()
    burst.notify()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(heard).toBe(1)
  })
})
