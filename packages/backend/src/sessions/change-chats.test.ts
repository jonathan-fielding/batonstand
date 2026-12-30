import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ClaudeRunner, type RecordedTurn, recordedQuery } from '@batonstand/agent-claude'
import { NEW_CHAT_AGENT_SETTING, type SessionStreamItem } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readNotes } from '../changes/notes.ts'
import { type Database, openDatabase } from '../db/index.ts'
import { settingWrite } from '../db/writes.ts'
import { fixtureDir } from '../git/test-repos.ts'
import type { ReferenceFolder } from './enrich.ts'
import { createSessionLog, type SessionLog } from './log.ts'
import { createSessionService, type RunnerFactory } from './service.ts'

const turns: RecordedTurn[] = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '../../../agent-claude/src/fixtures/claude-session.json'),
    'utf8',
  ),
).turns

const dir = fixtureDir()
let db: Database
let log: SessionLog
let changeId: string
let workspaceId: string

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  log = createSessionLog(db)
  const api = await db.write('createRepo', { name: 'api', rootPath: dir.path('api') })
  const web = await db.write('createRepo', { name: 'web', rootPath: dir.path('web') })
  const first = await db.write('createWorkspace', {
    repoId: api.id,
    name: 'oak',
    branch: 'feat/billing',
    directoryPath: dir.path('api-oak'),
  })
  await db.write('createWorkspace', {
    repoId: web.id,
    name: 'elm',
    branch: 'feat/billing',
    directoryPath: dir.path('web-elm'),
    changeId: first.id,
  })
  await db.write('updateChange', { id: first.id, title: 'Team billing', goal: 'Teams pay' })
  changeId = first.id
  workspaceId = first.id
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

/** The context each runner was made with, and every prompt it was sent. */
function service(folders: () => ReferenceFolder[] = () => []) {
  const made: Parameters<RunnerFactory>[0][] = []
  const prompts: string[] = []
  /** What each chat was sent, by chat. */
  const bySession = new Map<string, string[]>()
  const sessions = createSessionService({
    db,
    log,
    changeFolder: (id) => dir.path(`changes/${id}`),
    references: { folders },
    createRunner: async (context, listeners) => {
      made.push(context)
      const runner = new ClaudeRunner(
        { cwd: context.cwd, query: recordedQuery(turns, { loop: true }).fake },
        listeners,
      )
      const send = runner.send.bind(runner)
      runner.send = (input) => {
        prompts.push(input.prompt)
        bySession.set(context.session.id, [
          ...(bySession.get(context.session.id) ?? []),
          input.prompt,
        ])
        return send(input)
      }
      return runner
    },
  })
  return { sessions, made, prompts, bySession }
}

function untilIdle(sessions: ReturnType<typeof service>['sessions'], sessionId: string) {
  return new Promise<void>((resolve) => {
    let ran = false
    const stop = sessions.subscribe(sessionId, -1, (item: SessionStreamItem) => {
      if (item.kind === 'status' && item.status === 'running') ran = true
      if (item.kind === 'status' && item.status === 'idle' && ran) {
        stop()
        resolve()
      }
    })
  })
}

describe('a chat about a whole change', () => {
  it('works in the change’s own folder, told of its workspaces, with no repository’s', async () => {
    const { sessions, made, prompts } = service()
    const chat = await sessions.createChat(changeId)
    expect(chat).toMatchObject({ workspaceId: null, changeId })
    const idle = untilIdle(sessions, chat.id)
    await sessions.send(chat.id, { message: 'What is left?' })
    await idle

    const folder = dir.path(`changes/${changeId}`)
    expect(existsSync(folder)).toBe(true)
    expect(made[0]).toMatchObject({ cwd: folder })
    expect(made[0]?.workspace).toBeUndefined()
    expect(made[0]?.repo).toBeUndefined()
    expect(prompts[0]).toContain('This chat is about a change, "Team billing"')
    expect(prompts[0]).toContain('What it is for: Teams pay')
    expect(prompts[0]).toContain(`- api: ${dir.path('api-oak')}, on the branch feat/billing`)
    expect(prompts[0]).toContain(`- web: ${dir.path('web-elm')}, on the branch feat/billing`)
    await expect.poll(() => db.reads.getSession(chat.id)?.unread).toBe(true)
    // It isn't one of a workspace's chats.
    expect(sessions.list(workspaceId).map((s) => s.id)).not.toContain(chat.id)
    expect(db.reads.listChangeSessions(changeId).map((s) => s.id)).toEqual([chat.id])
  })

  it('refuses what changes a workspace’s files', async () => {
    const { sessions } = service()
    const chat = await sessions.createChat(changeId)
    const idle = untilIdle(sessions, chat.id)
    const { userMessageId, turnId } = await sessions.send(chat.id, { message: 'Hello' })
    await idle
    await expect(sessions.rewind(chat.id, userMessageId, { resetFiles: true })).rejects.toThrow(
      'This chat is about a whole change, so it has no files of its own to put back.',
    )
    await expect(sessions.undoFileChanges(chat.id, turnId ?? '', 'a.ts')).rejects.toThrow()
  })

  it('waits while its change is archived', async () => {
    const { sessions } = service()
    const chat = await sessions.createChat(changeId)
    await db.write('updateChange', { id: changeId, archivedAt: Date.now() })
    try {
      await expect(sessions.send(chat.id, { message: 'Hi' })).rejects.toThrow(
        'Restore the change first.',
      )
      await expect(sessions.createChat(changeId)).rejects.toThrow('Restore the change first.')
    } finally {
      await db.write('updateChange', { id: changeId, archivedAt: null })
    }
  })

  it('tells a workspace’s agent of the others, with the notes they share linked in', async () => {
    const { sessions, prompts } = service()
    const second = db.reads.listChangeWorkspaces(changeId)[1]
    if (!second) throw new Error('The change has two workspaces')
    await db.write('updateWorkspace', { id: workspaceId, state: 'ready' })
    const chat = await sessions.create(workspaceId)
    const idle = untilIdle(sessions, chat.id)
    await sessions.send(chat.id, { message: 'Add the endpoint' })
    await idle
    expect(prompts[0]).toContain('This workspace is part of a change, "Team billing"')
    expect(prompts[0]).toContain(`- web: ${dir.path('web-elm')}, on the branch feat/billing.`)
    expect(prompts[0]).toContain('Notes shared by all of them are in .context/change-notes.md')

    const folder = dir.path(`changes/${changeId}`)
    const link = join(dir.path('api-oak'), '.context/change-notes.md')
    expect(realpathSync(link)).toBe(realpathSync(join(folder, 'NOTES.md')))
    expect(readNotes(folder)).toBe('# Shared notes\n\nTeams pay\n\n')
    writeFileSync(link, 'Amounts are in cents.')
    expect(readNotes(folder)).toBe('Amounts are in cents.')
  })
})

describe('the agent of a change’s chats', () => {
  it('is the one the user picked: Copilot makes a Copilot coordinator and chats', async () => {
    await db.write('setSetting', settingWrite(NEW_CHAT_AGENT_SETTING, 'copilot'))
    try {
      const { sessions } = service()
      expect((await sessions.coordinator(changeId)).agentType).toBe('copilot')
      expect((await sessions.createChat(changeId)).agentType).toBe('copilot')
      expect((await sessions.createChat(changeId, { agent: 'claude' })).agentType).toBe('claude')
    } finally {
      await db.write('setSetting', settingWrite(NEW_CHAT_AGENT_SETTING, 'claude'))
    }
  })
})

describe('the rule that each part stands alone', () => {
  const RULE = 'each workspace’s part must work and ship on its own'
  const times = (prompts: string[] | undefined) =>
    (prompts ?? []).filter((prompt) => prompt.includes(RULE)).length

  it('reaches each workspace’s agent once, across messages, a restart and a late joiner', async () => {
    const [first, second] = db.reads.listChangeWorkspaces(changeId)
    if (!first || !second) throw new Error('The change has two workspaces')
    for (const w of [first, second]) await db.write('updateWorkspace', { id: w.id, state: 'ready' })

    const one = service()
    const a = await one.sessions.create(first.id)
    const b = await one.sessions.create(second.id)
    for (const chat of [a, b]) {
      for (const message of ['Start', 'Carry on']) {
        const idle = untilIdle(one.sessions, chat.id)
        await one.sessions.send(chat.id, { message })
        await idle
      }
    }
    expect(one.bySession.get(a.id)).toHaveLength(2)
    expect(times(one.bySession.get(a.id))).toBe(1)
    expect(times(one.bySession.get(b.id))).toBe(1)

    // After a restart: a new service on the same data tells it no more.
    const again = service()
    const idle = untilIdle(again.sessions, a.id)
    await again.sessions.send(a.id, { message: 'And after a restart' })
    await idle
    expect(times(again.bySession.get(a.id))).toBe(0)

    // A workspace that joins later is told once, on its own first message, and the others aren't told again.
    const docs = await db.write('createRepo', { name: 'docs', rootPath: dir.path('docs') })
    const late = await db.write('createWorkspace', {
      repoId: docs.id,
      name: 'ash',
      branch: 'feat/billing',
      directoryPath: dir.path('docs-ash'),
      changeId,
    })
    await db.write('updateWorkspace', { id: late.id, state: 'ready' })
    const joined = await again.sessions.create(late.id)
    for (const message of ['Document it', 'More']) {
      const done = untilIdle(again.sessions, joined.id)
      await again.sessions.send(joined.id, { message })
      await done
    }
    expect(times(again.bySession.get(joined.id))).toBe(1)
    expect(again.bySession.get(joined.id)?.[0]).toContain('- web:')
    expect(times(again.bySession.get(a.id))).toBe(0)
  })
})

describe('a change that reads repositories for context', () => {
  const copy = (name: string): ReferenceFolder => ({
    repoId: `id-${name}`,
    repo: name,
    path: `/copies/${name}`,
    commit: 'abcdef0123456789',
  })

  it('starts its chats with the copies to read, tells them first, and tells them again when they change', async () => {
    let now: ReferenceFolder[] = [copy('billing-api')]
    const { sessions, made, bySession } = service(() => now)
    const chat = await sessions.createChat(changeId)

    let idle = untilIdle(sessions, chat.id)
    await sessions.send(chat.id, { message: 'Plan it' })
    await idle
    expect(made[0]?.readOnlyDirectories).toEqual(['/copies/billing-api'])
    const first = bySession.get(chat.id)?.[0] ?? ''
    expect(first).toContain('- billing-api: /copies/billing-api, at the commit abcdef0.')

    // Nothing new to say while they stay the same.
    idle = untilIdle(sessions, chat.id)
    await sessions.send(chat.id, { message: 'Go on' })
    await idle
    expect(bySession.get(chat.id)?.[1]).toBe('Go on')

    now = [copy('billing-api'), copy('design-tokens')]
    idle = untilIdle(sessions, chat.id)
    await sessions.send(chat.id, { message: 'And now' })
    await idle
    const third = bySession.get(chat.id)?.[2] ?? ''
    expect(third).toContain('The repositories this change reads for context have changed.')
    expect(third).toContain('- design-tokens: /copies/design-tokens')
  })

  it('gives a chat of a change that reads nothing no read-only folders', async () => {
    const { sessions, made } = service()
    const chat = await sessions.createChat(changeId)
    const idle = untilIdle(sessions, chat.id)
    await sessions.send(chat.id, { message: 'Hi' })
    await idle
    expect(made[0]?.readOnlyDirectories).toBeUndefined()
  })
})
