import { join } from 'node:path'
import { NOTIFICATIONS_SETTING, SOUND_SETTING } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAttention } from './attention.ts'
import { type Database, openDatabase } from './db/index.ts'
import { fixtureDir } from './git/test-repos.ts'
import { createSidebarUpdates } from './sidebar-updates.ts'

const dir = fixtureDir()
let db: Database
const sidebarUpdates = createSidebarUpdates(0)
const calls: [string, unknown][] = []

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../drizzle'),
    workerPath: new URL('./db/worker.ts', import.meta.url),
  })
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

const tick = () => new Promise((resolve) => setTimeout(resolve, 10))

describe('attention', () => {
  it('describes what happened, as the settings ask, and keeps the badge’s count', async () => {
    const repo = await db.write('createRepo', { name: 'demo', rootPath: dir.path('demo') })
    const workspace = await db.write('createWorkspace', {
      repoId: repo.id,
      name: 'oak',
      branch: 'oak',
      directoryPath: dir.path('oak'),
    })
    const session = await db.write('createSession', {
      workspaceId: workspace.id,
      agentType: 'claude',
    })
    const attention = createAttention({
      db,
      sidebarUpdates,
      host: {
        call: (async (method: string, input: unknown) => {
          calls.push([method, input])
          return {}
        }) as never,
      },
    })
    expect(calls).toEqual([['attention.badge', { count: 0 }]])

    calls.length = 0
    attention.notify({ sessionId: session.id, kind: 'needs_input', request: 'plan' })
    expect(calls).toEqual([
      [
        'attention.notify',
        {
          workspaceId: workspace.id,
          sessionId: session.id,
          title: 'demo · oak',
          body: 'Claude has a plan for you to review.',
          notification: true,
          sound: 'chime',
        },
      ],
    ])

    await db.write('setSetting', { key: NOTIFICATIONS_SETTING, value: false })
    await db.write('setSetting', { key: SOUND_SETTING, value: 'knock' })
    calls.length = 0
    attention.notify({ sessionId: session.id, kind: 'finished' })
    expect(calls[0]?.[1]).toMatchObject({
      body: 'Claude has finished.',
      notification: false,
      sound: 'knock',
    })

    // Waiting for an answer, then news, then seen: counted once, until looked at.
    calls.length = 0
    await db.write('updateSession', { id: session.id, status: 'waiting_for_user' })
    sidebarUpdates.notify()
    await tick()
    await db.write('updateSession', { id: session.id, status: 'idle' })
    await db.write('updateWorkspace', { id: workspace.id, lastActivityAt: 100 })
    sidebarUpdates.notify()
    await tick()
    await db.write('updateWorkspace', { id: workspace.id, lastViewedAt: 200 })
    sidebarUpdates.notify()
    await tick()
    expect(calls).toEqual([
      ['attention.badge', { count: 1 }],
      ['attention.badge', { count: 0 }],
    ])
    attention.stop()
  })

  it('names the change first when a workspace is one of several', async () => {
    const repo = await db.write('createRepo', { name: 'web', rootPath: dir.path('web') })
    const change = await db.write('createChange', { title: 'Add team billing' })
    const make = async (name: string) => {
      const row = await db.write('createWorkspace', {
        repoId: repo.id,
        changeId: change.id,
        name,
        branch: name,
        directoryPath: dir.path(name),
      })
      return row
    }
    const first = await make('billing-a')
    await make('billing-b')
    const session = await db.write('createSession', { workspaceId: first.id, agentType: 'claude' })
    const sent: unknown[] = []
    const attention = createAttention({
      db,
      sidebarUpdates,
      host: {
        call: (async (method: string, input: unknown) => {
          if (method === 'attention.notify') sent.push(input)
          return {}
        }) as never,
      },
    })
    attention.notify({ sessionId: session.id, kind: 'needs_input', request: 'plan' })
    expect(sent).toMatchObject([{ title: 'Add team billing · web' }])
    attention.stop()
  })
})
