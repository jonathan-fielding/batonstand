import { join } from 'node:path'
import type { PullRequest } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { createSiblingNotifier } from './siblings.ts'

const dir = fixtureDir()
let db: Database
let api: string
let web: string
let docs: string

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  const repo = async (name: string) =>
    (await db.write('createRepo', { name, rootPath: dir.path(name) })).id
  const make = async (repoId: string, name: string, changeId?: string) => {
    const made = await db.write('createWorkspace', {
      repoId,
      name,
      branch: `feat/${name}`,
      directoryPath: dir.path(name),
      changeId,
    })
    await db.write('updateWorkspace', { id: made.id, state: 'ready' })
    return made.id
  }
  api = await make(await repo('api'), 'oak')
  web = await make(await repo('web'), 'elm', api)
  docs = await make(await repo('docs'), 'fir', api)
  await db.write('updateWorkspace', { id: web, dependsOn: api })
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

describe('a pull request merging in a change', () => {
  it('is told to the others’ agents and the coordinator, without changing anything', async () => {
    await db.write('updateChange', { id: api, coordinatorSessionId: 'coord' })
    const sent: [string, string][] = []
    const chats: Record<string, string> = { [web]: 'web-chat', [docs]: 'docs-chat' }
    const notify = createSiblingNotifier({
      db,
      sessions: {
        list: (workspaceId: string) =>
          chats[workspaceId] ? [{ id: chats[workspaceId], closedAt: null } as never] : [],
        openingChoice: () => ({}),
        send: async (id: string, { message }: { message: string }) => {
          sent.push([id, message])
          return { userMessageId: 'm', state: 'queued' as const }
        },
      },
    })
    await notify({ workspaceId: api, number: 212, baseRef: 'main' } as PullRequest)
    expect(sent).toEqual([
      [
        'web-chat',
        "api's pull request #212 merged into main. This workspace was meant to be released after it: pull the latest main (git pull) if you need what it added.",
      ],
      [
        'docs-chat',
        "api's pull request #212 merged into main. Pull the latest main if you need it; nothing was changed in your workspace.",
      ],
      ['coord', "api's pull request #212 merged into main."],
    ])
  })
})
