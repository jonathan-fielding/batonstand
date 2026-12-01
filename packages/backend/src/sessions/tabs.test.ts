import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentRunner, RunnerListeners, TurnRequest } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo } from '../git/test-repos.ts'
import { createCommandHandlers } from '../handlers.ts'
import type { Secrets } from '../secrets.ts'
import { createWorkspace, type WorkspacePaths } from '../workspaces/create.ts'
import { createSessionLog } from './log.ts'
import { createSessionService, type SessionService } from './service.ts'

/** Chat tabs: closing, reopening, what's unread and forking. */
const dir = fixtureDir()
const shellEnv = async () => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir.root })
let db: Database
let paths: WorkspacePaths
let repoId: string

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  paths = {
    workspacesDir: dir.path('workspaces'),
    logsDir: dir.path('logs'),
    archiveDir: dir.path('archive'),
    draftsDir: dir.path('drafts'),
  }
  const root = initRepo(dir.path('repo'))
  repoId = (await db.write('addRepo', await inspectRepository(root))).repo.id
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

/** A ready workspace, with agents whose turns end when the test says. */
async function setup() {
  const created = await createWorkspace(db, paths, { repoId }, { shellEnv })
  const workspace = await created.initialized
  const turns: (TurnRequest & { sessionId: string })[] = []
  const closed: string[] = []
  const ends = new Map<string, () => void>()
  const sessions: SessionService = createSessionService({
    db,
    log: createSessionLog(db),
    createRunner: async ({ session }, listeners: RunnerListeners): Promise<AgentRunner> => {
      let running: TurnRequest | undefined
      const end = (isError = false) => {
        const turn = running
        if (!turn) return
        running = undefined
        listeners.onOutput({
          rawPayload: { type: 'result', is_error: isError },
          turnId: turn.turnId,
          userMessageId: turn.userMessageId,
        })
        listeners.onStatus('idle', turn.turnId)
      }
      return {
        agentType: 'claude',
        status: 'idle',
        send(turn) {
          running = turn
          turns.push({ ...turn, sessionId: session.id })
          listeners.onStatus('working')
          ends.set(session.id, () => {
            listeners.onOutput({
              rawPayload: {
                type: 'assistant',
                message: {
                  content: [
                    { type: 'tool_use', id: 't', name: 'Read', input: { file_path: 'a.ts' } },
                    { type: 'text', text: `Answer to ${turn.prompt.split('\n').at(-1)}` },
                  ],
                },
              },
              turnId: turn.turnId,
              userMessageId: turn.userMessageId,
            })
            end()
          })
        },
        steer: () => undefined,
        interrupt: async () => end(true),
        close: () => {
          closed.push(session.id)
          end(true)
        },
      }
    },
  })
  const commands = createCommandHandlers({
    db,
    secrets: {} as Secrets,
    paths,
    sessions,
    shellEnv,
  })
  const get = (id: string) => sessions.list(workspace.id).find((chat) => chat.id === id)
  const idle = (id: string) => expect.poll(() => get(id)?.status).toBe('idle')
  /** Sends a message and ends its turn. */
  const exchange = async (id: string, message: string) => {
    await sessions.send(id, { message })
    await expect.poll(() => ends.has(id)).toBe(true)
    ends.get(id)?.()
    ends.delete(id)
    await idle(id)
  }
  return { workspace, sessions, commands, turns, closed, ends, get, idle, exchange }
}

describe('chat tabs', { timeout: 30_000 }, () => {
  it('lists chats in the order they were made', async () => {
    const { workspace, sessions } = await setup()
    const made = []
    for (let i = 0; i < 5; i++) made.push((await sessions.create(workspace.id)).id)
    expect(sessions.list(workspace.id).map((chat) => chat.id)).toEqual(made)
  })

  it('closes a chat, keeping its messages, and reopens it', async () => {
    const t = await setup()
    const chat = await t.sessions.create(t.workspace.id)
    await t.exchange(chat.id, 'Hello')
    const listed = async () =>
      (await t.commands['workspaces.list']({})).workspaces.find((w) => w.id === t.workspace.id)
    expect((await listed())?.sessionIds).toEqual([chat.id])
    await t.commands['sessions.close']({ sessionId: chat.id, discard: true })
    expect((await listed())?.sessionIds).toEqual([])
    expect(t.get(chat.id)?.closedAt).toBeTypeOf('number')
    expect(t.closed).toEqual([chat.id])
    await t.commands['sessions.reopen']({ sessionId: chat.id })
    expect(t.get(chat.id)?.closedAt).toBeNull()
    expect(createSessionLog(db).read(chat.id).length).toBeGreaterThan(0)
  })

  it('removes a chat nothing was said in, if asked to', async () => {
    const { workspace, sessions, commands, get } = await setup()
    const kept = await sessions.create(workspace.id)
    const gone = await sessions.create(workspace.id)
    await commands['sessions.close']({ sessionId: kept.id })
    await commands['sessions.close']({ sessionId: gone.id, discard: true })
    expect(get(kept.id)?.closedAt).toBeTypeOf('number')
    expect(get(gone.id)).toBeUndefined()
  })

  it('stops a working chat when closing it, and its queue waits', async () => {
    const t = await setup()
    const chat = await t.sessions.create(t.workspace.id)
    await t.sessions.send(chat.id, { message: 'Work' })
    await t.sessions.send(chat.id, { message: 'And then this', mode: 'queue' })
    await t.sessions.close(chat.id)
    expect(t.get(chat.id)).toMatchObject({ status: 'idle', unread: false })
    expect(await t.sessions.sendQueued(t.workspace.id)).toBe(0)
    expect(t.turns).toHaveLength(1)
    // Still closed: nothing reopened it.
    expect(t.get(chat.id)?.closedAt).toBeTypeOf('number')
  })

  it('reopens a closed chat that is sent a message', async () => {
    const t = await setup()
    const chat = await t.sessions.create(t.workspace.id)
    await t.exchange(chat.id, 'Hello')
    await t.sessions.close(chat.id)
    await t.exchange(chat.id, 'Are you there?')
    expect(t.get(chat.id)?.closedAt).toBeNull()
  })

  it('marks a finished turn unread until the chat is viewed', async () => {
    const t = await setup()
    const chat = await t.sessions.create(t.workspace.id)
    const other = await t.sessions.create(t.workspace.id)
    await t.exchange(chat.id, 'Hello')
    expect(t.get(chat.id)?.unread).toBe(true)
    expect(t.get(other.id)?.unread).toBe(false)
    await t.commands['sessions.markViewed']({ sessionId: chat.id })
    expect(t.get(chat.id)?.unread).toBe(false)
  })

  it('sends a git header action to the chat on screen, if it’s open', async () => {
    const t = await setup()
    const first = await t.sessions.create(t.workspace.id)
    const second = await t.sessions.create(t.workspace.id)
    const act = async (sessionId?: string) =>
      (
        await t.commands['workspaces.agentAction']({
          workspaceId: t.workspace.id,
          action: 'commitAndPush',
          sessionId,
        })
      ).sessionId
    expect(await act(second.id)).toBe(second.id)
    expect(await act()).toBe(first.id)
    await t.sessions.close(first.id)
    expect(await act(first.id)).toBe(second.id)
    await t.sessions.close(second.id)
    // With none open, a new one.
    expect([first.id, second.id]).not.toContain(await act())
  })

  it('forks a chat, or the part up to a turn, into a new one with its transcript', async () => {
    const t = await setup()
    const chat = await t.sessions.create(t.workspace.id, { model: 'claude-haiku-5-5' })
    await expect(t.commands['sessions.fork']({ sessionId: chat.id })).rejects.toThrow(
      'nothing in this chat to fork',
    )
    expect(t.sessions.list(t.workspace.id)).toHaveLength(1)
    await db.write('updateSession', { id: chat.id, title: 'Add widgets' })
    await t.exchange(chat.id, 'First question')
    await t.exchange(chat.id, 'Second question')

    const read = (path: string) => readFileSync(join(t.workspace.directoryPath, path), 'utf8')
    const whole = await t.commands['sessions.fork']({ sessionId: chat.id })
    expect(whole.session).toMatchObject({
      title: 'Fork of Add widgets',
      model: 'claude-haiku-5-5',
      closedAt: null,
    })
    expect(whole.file.name).toBe('Transcript of Add widgets.md')
    const transcript = read(whole.file.path)
    expect(transcript).toContain('# Transcript of Add widgets')
    expect(transcript).toContain('## User\n\nFirst question')
    expect(transcript).toContain('## Claude\n\n_Used Read:_ `{"file_path":"a.ts"}`')
    expect(transcript).toContain('Answer to Second question')
    // The new chat says nothing until the user does.
    expect(createSessionLog(db).read(whole.session.id)).toEqual([])

    const turn = createSessionLog(db).turns(chat.id)[0]
    const part = await t.commands['sessions.fork']({ sessionId: chat.id, turnId: turn?.turnId })
    expect(read(part.file.path)).toContain('Answer to First question')
    expect(read(part.file.path)).not.toContain('Second question')
    await expect(
      t.commands['sessions.fork']({ sessionId: chat.id, turnId: 'nope' }),
    ).rejects.toThrow('no longer in the chat')
  })
})
