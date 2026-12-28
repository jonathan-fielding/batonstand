import { join } from 'node:path'
import { KEEP_AWAKE_SETTING } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from './db/index.ts'
import { fixtureDir } from './git/test-repos.ts'
import { createKeepAwake } from './power.ts'
import { createSidebarUpdates } from './sidebar-updates.ts'

const dir = fixtureDir()
let db: Database
const sidebarUpdates = createSidebarUpdates(0)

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

describe('keeping the Mac awake', () => {
  it('is asked for only while the setting is on and a chat is running', async () => {
    const repo = await db.write('createRepo', { name: 'demo', rootPath: dir.path('demo') })
    const workspace = await db.write('createWorkspace', {
      repoId: repo.id,
      name: 'oak',
      branch: 'oak',
      directoryPath: dir.path('oak'),
    })
    const { id } = await db.write('createSession', {
      workspaceId: workspace.id,
      agentType: 'claude',
    })
    const calls: unknown[] = []
    createKeepAwake({
      db,
      sidebarUpdates,
      host: {
        call: (async (_method: string, input: unknown) => {
          calls.push(input)
          return {}
        }) as never,
      },
    })
    const after = async (write: Promise<unknown>) => {
      await write
      sidebarUpdates.notify()
      await tick()
      return calls.splice(0)
    }
    const status = (status: 'running' | 'waiting_for_user' | 'idle') =>
      after(db.write('updateSession', { id, status }))
    const setting = (value: boolean) =>
      after(db.write('setSetting', { key: KEEP_AWAKE_SETTING, value }))

    expect(await status('running')).toEqual([])
    expect(await setting(true)).toEqual([{ on: true }])
    expect(await status('waiting_for_user')).toEqual([{ on: false }])
    expect(await status('running')).toEqual([{ on: true }])
    expect(await status('idle')).toEqual([{ on: false }])
    expect(await status('running')).toEqual([{ on: true }])
    expect(await setting(false)).toEqual([{ on: false }])
  })
})
