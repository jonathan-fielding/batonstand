import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ClaudeRunner, type RecordedTurn, recordedQuery } from '@batonstand/agent-claude'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { createSessionLog, type SessionLog } from '../sessions/log.ts'
import { createSessionService, type RunnerFactory } from '../sessions/service.ts'
import { createCoordinatorWaker } from './coordinator.ts'
import { readNotes } from './notes.ts'
import { type ChangeToolHandlers, createChangeTools } from './tools.ts'

const turns: RecordedTurn[] = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '../../../agent-claude/src/fixtures/claude-session.json'),
    'utf8',
  ),
).turns

const dir = fixtureDir()
const folder = (id: string) => dir.path(`changes/${id}`)
let db: Database
let log: SessionLog
let changeId: string
let api: string
let web: string

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  log = createSessionLog(db)
  const apiRepo = await db.write('createRepo', { name: 'api', rootPath: dir.path('api') })
  const webRepo = await db.write('createRepo', { name: 'web', rootPath: dir.path('web') })
  const first = await db.write('createWorkspace', {
    repoId: apiRepo.id,
    name: 'oak',
    branch: 'feat/billing',
    directoryPath: dir.path('api-oak'),
  })
  const second = await db.write('createWorkspace', {
    repoId: webRepo.id,
    name: 'elm',
    branch: 'feat/billing',
    directoryPath: dir.path('web-elm'),
    changeId: first.id,
  })
  for (const id of [first.id, second.id]) await db.write('updateWorkspace', { id, state: 'ready' })
  await db.write('updateChange', { id: first.id, title: 'Team billing' })
  changeId = first.id
  api = first.id
  web = second.id
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

/** One turn in which an agent says `text` and finishes. */
function scripted(text: string, session: string): RecordedTurn[] {
  return [
    {
      turnId: 't1',
      prompt: 'go',
      messages: [
        { type: 'system', subtype: 'init', session_id: session, uuid: `${session}-0`, cwd: '/w' },
        {
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text }] },
          parent_tool_use_id: null,
          session_id: session,
          uuid: `${session}-1`,
        },
        {
          type: 'result',
          subtype: 'success',
          is_error: false,
          duration_ms: 1,
          session_id: session,
          uuid: `${session}-2`,
        },
      ],
    },
  ] as unknown as RecordedTurn[]
}

/** Sessions with recorded agents, the change tools, and the waker on each turn's end. */
function setup(replies: Record<string, string> = {}) {
  const made: Parameters<RunnerFactory>[0][] = []
  let waker: ReturnType<typeof createCoordinatorWaker> | undefined
  const sessions = createSessionService({
    db,
    log,
    changeFolder: folder,
    onTurnEnd: (turn) => void waker?.afterTurn(turn),
    createRunner: async (context, listeners) => {
      made.push(context)
      // An agent with a part of its own says something of its own; the rest replay the recording.
      const own = context.workspace && replies[context.workspace.id]
      const script = own ? scripted(own, context.session.id) : turns
      return new ClaudeRunner(
        { cwd: context.cwd, query: recordedQuery(script, { loop: true }).fake },
        listeners,
      )
    },
  })
  const tools: ChangeToolHandlers = createChangeTools({ db, sessions, log, changeFolder: folder })
  waker = createCoordinatorWaker({ db, sessions })
  return { sessions, tools, made }
}

describe('the change tools', () => {
  it('let the coordinator message a workspace, hear back, and keep the notes', async () => {
    const { sessions, tools, made } = setup()
    const coordinator = await sessions.coordinator(changeId)
    expect(db.reads.getChange(changeId)?.coordinatorSessionId).toBe(coordinator.id)
    expect((await sessions.coordinator(changeId)).id).toBe(coordinator.id)
    const caller = { sessionId: coordinator.id, changeId, role: 'coordinator' as const }

    const read = JSON.parse(await tools.ReadChange({}, caller))
    expect(read).toMatchObject({
      title: 'Team billing',
      workspaces: [{ workspace: 'api' }, { workspace: 'web' }],
    })

    expect(
      await tools.MessageWorkspace({ workspace: 'WEB', message: 'Build the page' }, caller),
    ).toBe('Sent to web. WaitForWorkspaces to hear back.')
    const chat = sessions.list(web)[0]
    if (!chat) throw new Error('A chat was made for web')
    const sent = log.read(chat.id).find((e) => e.type === 'userMessage')
    expect(sent).toMatchObject({
      message: 'A message from the change’s coordinator:\n\nBuild the page',
      senderSessionId: coordinator.id,
    })
    const waited = JSON.parse(
      await tools.WaitForWorkspaces({ workspaces: ['web'], timeoutSeconds: 20 }, caller),
    )
    expect(waited.timedOut).toBe(false)
    expect(waited.workspaces[0].lastReply).toEqual(expect.any(String))
    // The workspace's agent works with the tools of a workspace in a change of several.
    expect(made.find((m) => m.session.id === chat.id)?.change).toEqual({
      id: changeId,
      role: 'workspace',
    })

    // Woken with web's reply, as a message from web's chat.
    await expect
      .poll(() =>
        log
          .read(coordinator.id)
          .some(
            (e) =>
              e.type === 'userMessage' &&
              e.senderSessionId === chat.id &&
              e.message.startsWith("web's agent has finished what you asked."),
          ),
      )
      .toBe(true)
    expect(made.find((m) => m.session.id === coordinator.id)?.change).toEqual({
      id: changeId,
      role: 'coordinator',
    })

    await tools.UpdateNotes({ text: 'Amounts are in cents.' }, caller)
    expect(readNotes(folder(changeId))).toBe('Amounts are in cents.')
  })

  it('let the coordinator hear each workspace’s own reply, when several agents answer', async () => {
    const { sessions, tools } = setup({
      [api]: 'API: the invoices endpoint is in.',
      [web]: 'WEB: the invoices page is built.',
    })
    const coordinator = await sessions.coordinator(changeId)
    const caller = { sessionId: coordinator.id, changeId, role: 'coordinator' as const }
    await tools.MessageWorkspace({ workspace: 'api', message: 'Add the endpoint' }, caller)
    await tools.MessageWorkspace({ workspace: 'web', message: 'Build the page' }, caller)
    const woken = () =>
      log
        .read(coordinator.id)
        .flatMap((e) =>
          e.type === 'userMessage' && e.state === 'sent' && e.senderSessionId ? [e.message] : [],
        )
    await expect
      .poll(() => woken().filter((m) => m.includes('the invoices')).length, { timeout: 20_000 })
      .toBe(2)
    const said = woken().join('\n')
    expect(said).toContain(
      "api's agent has finished what you asked. It said:\n\nAPI: the invoices endpoint is in.",
    )
    expect(said).toContain(
      "web's agent has finished what you asked. It said:\n\nWEB: the invoices page is built.",
    )
  })

  it('name only the change’s other workspaces', async () => {
    const { tools } = setup()
    const caller = { sessionId: 's', changeId, workspaceId: api, role: 'workspace' as const }
    await expect(
      tools.MessageWorkspace({ workspace: 'api', message: 'Hi' }, caller),
    ).rejects.toThrow('That is your own workspace.')
    await expect(
      tools.MessageWorkspace({ workspace: 'docs', message: 'Hi' }, caller),
    ).rejects.toThrow('No workspace “docs” in this change. Its workspaces: api, web.')
  })

  it('record a part that can’t work alone, once, until the user clears it', async () => {
    const { tools } = setup()
    const own = { sessionId: 's', changeId, workspaceId: web, role: 'workspace' as const }
    const said = await tools.ReportBreakingChange(
      { reason: 'It calls /invoices', releaseFirst: 'api' },
      own,
    )
    expect(said).toContain(
      "The user is told that web can't work alone and that api must be released first",
    )
    expect(said).toContain('maintenance mode')
    await tools.ReportBreakingChange(
      { reason: 'It calls /invoices, which is new', releaseFirst: 'api' },
      own,
    )
    const notices = () => db.reads.getChange(changeId)?.breaking ?? []
    expect(notices()).toMatchObject([
      {
        workspaceId: web,
        reason: 'It calls /invoices, which is new',
        releaseFirstWorkspaceId: api,
      },
    ])
    expect(JSON.parse(await tools.ReadChange({}, own)).workspaces[1]).toMatchObject({
      cantWorkAlone: true,
    })

    // An agent reports its own part; the coordinator names one.
    await expect(
      tools.ReportBreakingChange({ reason: 'x', workspace: 'api' }, own),
    ).rejects.toThrow('You can only report your own part.')
    await expect(
      tools.ReportBreakingChange({ reason: 'x', releaseFirst: 'web' }, own),
    ).rejects.toThrow('A part can’t be released before itself.')
    const notice = notices()[0]
    if (!notice) throw new Error('Reported above')
    await db.write('clearBreakingNotice', { changeId, noticeId: notice.id })
    expect(notices()).toEqual([])
  })
})
