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

  it('pins, moves into sections and orders workspaces; deleting a section frees them', async () => {
    const id = await workspace('placed')
    await commands['workspaces.place']({ id, pinned: true, sortOrder: 2 })
    expect(await find(id)).toMatchObject({ pinned: true, sortOrder: 2, sectionId: null })

    const { section } = await commands['sections.create']({ name: 'Bugs', icon: '🐛' })
    const { section: second } = await commands['sections.create']({ name: 'Later' })
    expect(second.sortOrder).toBeGreaterThan(section.sortOrder)
    await commands['workspaces.place']({ id, pinned: false, sectionId: section.id, sortOrder: 1 })
    expect(await find(id)).toMatchObject({ pinned: false, sectionId: section.id, sortOrder: 1 })
    await expect(
      Promise.resolve(commands['workspaces.place']({ id, sectionId: 'missing' })),
    ).rejects.toThrow('section no longer exists')

    await commands['sections.update']({ id: section.id, name: 'Bug fixes', collapsed: true })
    expect((await commands['sections.list']({})).sections[0]).toMatchObject({
      name: 'Bug fixes',
      icon: '🐛',
      collapsed: true,
    })
    await commands['sections.delete']({ id: section.id })
    expect((await commands['sections.list']({})).sections.map((s) => s.name)).toEqual(['Later'])
    expect((await find(id))?.sectionId).toBeNull()
  })

  it('groups and orders repositories; deleting a group ungroups them', async () => {
    const repo = async () => (await commands['repos.list']({})).repos.find((r) => r.id === repoId)
    expect(await repo()).toMatchObject({ groupId: null, groupSortOrder: 0 })

    const { group } = await commands['groups.create']({ name: 'Work', icon: '💼' })
    const { group: second } = await commands['groups.create']({ name: 'Side' })
    expect(second.sortOrder).toBeGreaterThan(group.sortOrder)
    await commands['repos.place']({ id: repoId, groupId: group.id, sortOrder: 3 })
    expect(await repo()).toMatchObject({ groupId: group.id, groupSortOrder: 3 })
    await commands['repos.place']({ id: repoId, sortOrder: 1.5 })
    expect(await repo()).toMatchObject({ groupId: group.id, groupSortOrder: 1.5 })
    await expect(
      Promise.resolve(commands['repos.place']({ id: repoId, groupId: 'missing' })),
    ).rejects.toThrow('group no longer exists')
    await expect(
      Promise.resolve(commands['repos.place']({ id: 'gone', groupId: null })),
    ).rejects.toThrow('repository no longer exists')

    await commands['groups.update']({ id: group.id, name: 'Client work', collapsed: true })
    expect((await commands['groups.list']({})).groups[0]).toMatchObject({
      name: 'Client work',
      icon: '💼',
      collapsed: true,
    })
    await commands['groups.delete']({ id: group.id })
    expect((await commands['groups.list']({})).groups.map((g) => g.name)).toEqual(['Side'])
    expect((await repo())?.groupId).toBeNull()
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
    await commands['sections.create']({ name: 'Signal' })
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
