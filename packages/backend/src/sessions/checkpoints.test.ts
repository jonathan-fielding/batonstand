import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type AgentRunner,
  pendingMessages,
  type RunnerListeners,
  type TurnRequest,
} from '@batonstand/protocol'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { restoreCheckpoint } from '../checkpoints/checkpointer.ts'
import { type TurnCheckpointer, turnCheckpointer, turnCheckpointId } from '../checkpoints/turns.ts'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createSessionLog, type SessionLog } from './log.ts'
import { createSessionService } from './service.ts'

/** Checkpoints around each turn, in a real checkout. */
class ScriptedRunner implements AgentRunner {
  readonly agentType = 'claude' as const
  status: 'idle' | 'working' = 'idle'
  readonly turns: TurnRequest[] = []
  closed = false
  constructor(readonly listeners: RunnerListeners) {}
  /** An assistant message, as Claude Code reports one. */
  say(uuid: string) {
    const turn = this.turns.at(-1)
    this.listeners.onOutput({
      rawPayload: { type: 'assistant', uuid, session_id: 'harness', message: { content: [] } },
      turnId: turn?.turnId,
      userMessageId: turn?.userMessageId,
    })
  }
  send(turn: TurnRequest) {
    this.turns.push(turn)
    this.status = 'working'
    this.listeners.onStatus('working')
  }
  steer() {
    return this.status === 'working' ? this.turns.at(-1)?.turnId : undefined
  }
  finish() {
    this.status = 'idle'
    this.listeners.onStatus('idle', this.turns.at(-1)?.turnId)
  }
  async interrupt() {}
  /** Like Claude Code's runner: a turn under way ends. */
  close() {
    this.closed = true
    if (this.status === 'working') this.finish()
  }
}

const dir = fixtureDir()
let db: Database
let log: SessionLog
let repoId: string
let count = 0
let cwd: string
let runner: ScriptedRunner
/** Where each runner was told to carry on from. */
let resumes: unknown[]
let sessions: ReturnType<typeof createSessionService>
let sessionId: string
let workspaceId: string

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  log = createSessionLog(db)
  repoId = (await db.write('createRepo', { name: 'demo', rootPath: dir.path('demo') })).id
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

async function setUp(checkpoint: TurnCheckpointer = turnCheckpointer()) {
  const name = `oak${++count}`
  cwd = initRepo(dir.path(name))
  resumes = []
  const workspace = await db.write('createWorkspace', {
    repoId,
    name,
    branch: 'main',
    directoryPath: cwd,
  })
  await db.write('updateWorkspace', { id: workspace.id, state: 'ready' })
  sessions = createSessionService({
    db,
    log,
    checkpoint,
    createRunner: async ({ resume }, listeners) => {
      resumes.push(resume)
      runner = new ScriptedRunner(listeners)
      return runner
    },
  })
  workspaceId = workspace.id
  sessionId = (await sessions.create(workspace.id)).id
}
beforeEach(() => setUp())

async function until(check: () => boolean) {
  for (let i = 0; i < 1000 && !check(); i++) await new Promise((r) => setTimeout(r, 10))
  expect(check()).toBe(true)
}
const status = () => db.reads.getSession(sessionId)?.status
const checkpoints = () => log.read(sessionId).filter((e) => e.type === 'checkpointCreated')
const file = (name: string) => join(cwd, name)

/** Sends a message and does what the agent would: wait, then change files. */
async function turn(message: string, change: () => void) {
  const { turnId } = await sessions.send(sessionId, { message })
  await runner.turns.at(-1)?.writesAllowed
  change()
  runner.finish()
  await until(() => status() === 'idle')
  return turnId as string
}

describe('turn checkpoints', () => {
  it('saves the files before a turn may change them, and lists what it changed', async () => {
    writeFileSync(file('mine.txt'), 'before\n')
    const turnId = await turn('change things', () => {
      writeFileSync(file('mine.txt'), 'after\n')
      writeFileSync(file('new.txt'), 'a\nb\n')
    })
    const [start, end] = checkpoints()
    expect(start).toMatchObject({
      turnId,
      checkpointType: 'start',
      checkpointId: turnCheckpointId(sessionId, turnId, 'start'),
    })
    expect(end).toMatchObject({
      turnId,
      checkpointType: 'end',
      diff: [
        { path: 'mine.txt', status: 'M', linesAdded: 1, linesRemoved: 1, isBinary: false },
        { path: 'new.txt', status: 'A', linesAdded: 2, linesRemoved: 0, isBinary: false },
      ],
    })
    await restoreCheckpoint(cwd, turnCheckpointId(sessionId, turnId, 'start'))
    expect(readFileSync(file('mine.txt'), 'utf8')).toBe('before\n')
    expect(existsSync(file('new.txt'))).toBe(false)
  })

  it('checkpoints a turn Claude started by itself, so its changes can be undone', async () => {
    await turn('start the QA run', () => {})
    writeFileSync(file('report.txt'), 'before\n')
    // The QA run finished: Claude carries on by itself and writes the report.
    const writesAllowed = runner.listeners.onTurnStarted?.('own')
    runner.listeners.onOutput({
      rawPayload: { type: 'system', subtype: 'batonstand_turn_started' },
      turnId: 'own',
    })
    await until(() => status() === 'running')
    await writesAllowed
    writeFileSync(file('report.txt'), 'QA passed\n')
    runner.listeners.onOutput({ rawPayload: { type: 'result' }, turnId: 'own' })
    runner.listeners.onStatus('idle', 'own')
    await until(() => status() === 'idle' && checkpoints().length === 4)
    const own = checkpoints().filter((e) => e.turnId === 'own')
    expect(own.map((e) => e.type === 'checkpointCreated' && e.checkpointType)).toEqual([
      'start',
      'end',
    ])
    expect(own[1]).toMatchObject({ diff: [{ path: 'report.txt', status: 'M' }] })
    await sessions.undoFileChanges(sessionId, 'own', 'report.txt')
    expect(readFileSync(file('report.txt'), 'utf8')).toBe('before\n')
  })

  it('records an empty list for a turn that changed nothing', async () => {
    await turn('just talk', () => {})
    expect(checkpoints().at(-1)).toMatchObject({ checkpointType: 'end', diff: [] })
  })

  it('takes the end checkpoint before the next queued message starts', async () => {
    const first = (await sessions.send(sessionId, { message: 'one' })).turnId as string
    await sessions.send(sessionId, { message: 'two' })
    await runner.turns[0]?.writesAllowed
    writeFileSync(file('one.txt'), '1\n')
    runner.finish()
    // Still running while the end checkpoint is saved.
    expect(status()).toBe('running')
    await until(() => runner.turns.length === 2)
    const end = checkpoints().find((e) => e.turnId === first && e.checkpointType === 'end')
    expect(end).toMatchObject({ diff: [{ path: 'one.txt' }] })
    await runner.turns[1]?.writesAllowed
    writeFileSync(file('two.txt'), '2\n')
    runner.finish()
    await until(() => status() === 'idle' && checkpoints().length === 4)
    expect(checkpoints().at(-1)).toMatchObject({ diff: [{ path: 'two.txt' }] })
  })

  it('promoting a queued message as a turn ends leaves the new turn running', async () => {
    await sessions.send(sessionId, { message: 'one' })
    const queued = await sessions.send(sessionId, { message: 'two' })
    runner.finish()
    await sessions.steerQueued(sessionId, queued.userMessageId)
    await new Promise((r) => setTimeout(r, 300))
    expect(runner.turns).toHaveLength(2)
    expect(status()).toBe('running')
  })

  it('carries on without a checkpoint while a merge is in progress', async () => {
    const head = runGit(cwd, 'rev-parse', 'HEAD')
    writeFileSync(join(cwd, '.git/MERGE_HEAD'), `${head}\n`)
    await turn('resolve it', () => writeFileSync(file('a.txt'), 'a\n'))
    expect(checkpoints()).toEqual([])
    expect(status()).toBe('idle')
  })

  it('still ends the turn if saving throws', async () => {
    await setUp(async () => {
      throw new Error('boom')
    })
    await turn('hello', () => {})
    expect(checkpoints()).toEqual([])
    expect(status()).toBe('idle')
  })
})

const shown = () =>
  log.read(sessionId).flatMap((e) => (e.type === 'userMessage' ? [`${e.state} ${e.message}`] : []))
const content = (name: string) => readFileSync(file(name), 'utf8')

/** A turn the agent answers, writing `text` to `log.txt`. */
const answered = async (message: string, text: string) => {
  const { turnId, userMessageId } = await sessions.send(sessionId, { message })
  await runner.turns.at(-1)?.writesAllowed
  writeFileSync(file('log.txt'), text)
  writeFileSync(file(`${message}.txt`), text)
  runner.say(`answer-${message}`)
  runner.finish()
  await until(() => status() === 'idle')
  return { turnId: turnId as string, userMessageId }
}

describe('rewinding', () => {
  it('puts the files back, hides the later messages and carries on from there', async () => {
    await answered('one', '1\n')
    const two = await answered('two', '2\n')
    await answered('three', '3\n')
    const heard: unknown[] = []
    sessions.subscribe(sessionId, log.read(sessionId).at(-1)?.sessionIndex ?? -1, (item) =>
      heard.push(item),
    )
    const result = await sessions.rewind(sessionId, two.userMessageId, { resetFiles: true })
    expect(result).toEqual({ message: 'two' })
    expect(content('log.txt')).toBe('1\n')
    expect(existsSync(file('two.txt'))).toBe(false)
    expect(existsSync(file('three.txt'))).toBe(false)
    expect(content('one.txt')).toBe('1\n')
    expect(shown()).toEqual(['sent one'])
    expect(runner.closed).toBe(true)
    expect(status()).toBe('idle')
    const reverted = heard.find((item) => (item as { kind: string }).kind === 'reverted')
    expect((reverted as { events: unknown[] }).events.length).toBeGreaterThanOrEqual(6)
    // The files as they were just before are saved.
    const refs = runGit(cwd, 'for-each-ref', '--format=%(refname)', 'refs/batonstand-checkpoints')
    expect(refs).toContain(`session-${sessionId}-before-rewind-`)

    await sessions.send(sessionId, { message: 'again' })
    expect(resumes.at(-1)).toEqual({ sessionId: 'harness', at: 'answer-one' })
    // Not the first message: no second workspace introduction.
    expect(runner.turns.at(-1)?.prompt).toBe('again')
  })

  it('tells a subscriber what was reverted while it was away', async () => {
    await answered('one', '1\n')
    const two = await answered('two', '2\n')
    const held = log.read(sessionId).at(-1)?.sessionIndex ?? -1
    await sessions.rewind(sessionId, two.userMessageId, { resetFiles: false })
    const heard: { kind: string; events?: { sessionIndex: number }[] }[] = []
    sessions.subscribe(sessionId, held, (item) => heard.push(item))
    const sent = log
      .read(sessionId, { includeReverted: true })
      .find((e) => e.type === 'userMessage' && e.message === 'two')
    expect(heard.find((item) => item.kind === 'reverted')?.events?.[0]?.sessionIndex).toBe(
      sent?.sessionIndex,
    )
  })

  it('can leave the files, and rewinding the first message starts over', async () => {
    const one = await answered('one', '1\n')
    await sessions.rewind(sessionId, one.userMessageId, { resetFiles: false })
    expect(content('log.txt')).toBe('1\n')
    expect(shown()).toEqual([])
    await sessions.send(sessionId, { message: 'fresh' })
    expect(resumes.at(-1)).toEqual({})
    expect(runner.turns.at(-1)?.prompt).toContain('You are working in Batonstand')
  })

  it('stops a running turn, and nothing queued is sent', async () => {
    await answered('one', '1\n')
    const two = await sessions.send(sessionId, { message: 'two' })
    await sessions.send(sessionId, { message: 'queued' })
    await runner.turns.at(-1)?.writesAllowed
    writeFileSync(file('log.txt'), 'half done\n')
    const old = runner
    await sessions.rewind(sessionId, two.userMessageId, { resetFiles: true })
    expect(content('log.txt')).toBe('1\n')
    expect(shown()).toEqual(['sent one'])
    // Anything the stopped agent still says is ignored.
    const count = log.read(sessionId, { includeReverted: true }).length
    old.say('late')
    old.finish()
    await new Promise((r) => setTimeout(r, 200))
    expect(log.read(sessionId, { includeReverted: true })).toHaveLength(count)
    expect(old.turns).toHaveLength(2)
    expect(resumes).toHaveLength(1)
    expect(status()).toBe('idle')
  })

  it('takes a queued message that had been sent off the queue for good', async () => {
    await sessions.send(sessionId, { message: 'one' })
    await sessions.send(sessionId, { message: 'two' })
    runner.finish()
    await until(() => runner.turns.length === 2)
    runner.finish()
    await until(() => status() === 'idle')
    const two = runner.turns[1]?.userMessageId as string
    await sessions.rewind(sessionId, two, { resetFiles: false })
    expect(pendingMessages(log.read(sessionId))).toEqual([])
  })

  it('refuses to change files while another chat in the workspace works', async () => {
    const one = await answered('one', '1\n')
    const mine = sessionId
    const other = (await sessions.create(workspaceId)).id
    await sessions.send(other, { message: 'busy' })
    await expect(sessions.rewind(mine, one.userMessageId, { resetFiles: true })).rejects.toThrow(
      'A chat in this workspace is working',
    )
    expect(content('log.txt')).toBe('1\n')
    await expect(
      sessions.rewind(mine, one.userMessageId, { resetFiles: false }),
    ).resolves.toBeDefined()
  })

  it('keeps the chat as it was if the files can’t be put back', async () => {
    const one = await answered('one', '1\n')
    // Its checkpoint has gone.
    for (const ref of runGit(cwd, 'for-each-ref', '--format=%(refname)').split('\n')) {
      if (ref.endsWith(`turn-${one.turnId}-start`)) runGit(cwd, 'update-ref', '-d', ref)
    }
    await expect(
      sessions.rewind(sessionId, one.userMessageId, { resetFiles: true }),
    ).rejects.toThrow('The files couldn’t be put back')
    expect(shown()).toEqual(['sent one'])
    await expect(sessions.send(sessionId, { message: 'still works' })).resolves.toBeDefined()
  })

  it('won’t touch files during a rebase, and stops nothing', async () => {
    const one = await answered('one', '1\n')
    await sessions.send(sessionId, { message: 'working' })
    mkdirSync(join(cwd, '.git/rebase-merge'))
    await expect(
      sessions.rewind(sessionId, one.userMessageId, { resetFiles: true }),
    ).rejects.toThrow(
      'A rebase is in progress in this workspace. Finish or abort it before resetting its files.',
    )
    await expect(sessions.undoFileChanges(sessionId, one.turnId, 'one.txt')).rejects.toThrow(
      'Finish or abort it before undoing changes.',
    )
    expect(runner.closed).toBe(false)
    expect(status()).toBe('running')
    expect(content('log.txt')).toBe('1\n')
    // Rewinding the chat alone doesn't touch git.
    await expect(
      sessions.rewind(sessionId, one.userMessageId, { resetFiles: false }),
    ).resolves.toBeDefined()
  })

  it('only rewinds to a message that started a turn', async () => {
    await sessions.send(sessionId, { message: 'one' })
    const steered = await sessions.send(sessionId, { message: 'and', mode: 'steer' })
    await expect(
      sessions.rewind(sessionId, steered.userMessageId, { resetFiles: false }),
    ).rejects.toThrow('can’t be rewound')
  })
})

describe('undoing a file’s changes', () => {
  it('puts the file back and tells the agent once', async () => {
    const one = await answered('one', '1\n')
    const two = await answered('two', '2\n')
    await sessions.undoFileChanges(sessionId, two.turnId, 'log.txt')
    expect(content('log.txt')).toBe('1\n')
    expect(content('two.txt')).toBe('2\n')
    await sessions.undoFileChanges(sessionId, one.turnId, 'one.txt')
    expect(existsSync(file('one.txt'))).toBe(false)
    await sessions.send(sessionId, { message: 'next' })
    const prompt = runner.turns.at(-1)?.prompt
    expect(prompt).toContain('The user undid changes to these files')
    expect(prompt).toContain('- log.txt\n- one.txt\n</system_instruction>\n\nnext')
    runner.finish()
    await until(() => status() === 'idle')
    await sessions.send(sessionId, { message: 'after' })
    expect(runner.turns.at(-1)?.prompt).toBe('after')
  })

  it('waits until the chat is idle, and only undoes what the turn changed', async () => {
    const one = await answered('one', '1\n')
    await expect(sessions.undoFileChanges(sessionId, one.turnId, 'README.md')).rejects.toThrow(
      'wasn’t saved',
    )
    await sessions.send(sessionId, { message: 'busy' })
    await expect(sessions.undoFileChanges(sessionId, one.turnId, 'log.txt')).rejects.toThrow(
      'A chat in this workspace is working',
    )
  })
})
