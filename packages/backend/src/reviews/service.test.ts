import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type AgentRunner,
  pendingMessages,
  type ReviewThread,
  type RunnerListeners,
  type TurnRequest,
} from '@batonstand/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { createDiffService } from '../diff/service.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createCommandHandlers } from '../handlers.ts'
import type { CommandHandlers } from '../rpc-server.ts'
import { createSessionLog, type SessionLog } from '../sessions/log.ts'
import { createSessionService } from '../sessions/service.ts'

/** Comments survive a restart and reach the agent as a review attachment. */

let dir: ReturnType<typeof fixtureDir>
let db: Database
let log: SessionLog
let tree: string
let workspaceId: string
let sessionId: string
let commands: CommandHandlers
const turns: TurnRequest[] = []
const steers: string[] = []
let finish: () => void

class Runner implements AgentRunner {
  readonly agentType = 'claude' as const
  status: 'idle' | 'working' = 'idle'
  constructor(private readonly listeners: RunnerListeners) {}
  send(turn: TurnRequest) {
    turns.push(turn)
    this.status = 'working'
    this.listeners.onStatus('working')
    finish = () => {
      this.status = 'idle'
      this.listeners.onStatus('idle', turn.turnId)
    }
  }
  steer({ prompt }: { prompt: string }) {
    if (this.status !== 'working') return undefined
    steers.push(prompt)
    return turns.at(-1)?.turnId
  }
  async interrupt() {}
  close() {}
}

const numbered = (count: number) =>
  Array.from({ length: count }, (_, i) => `const value${i + 1} = ${i + 1}\n`).join('')
const write = (path: string, content: string) => writeFileSync(join(tree, path), content)

/** The database and everything on it, as a start of the app opens them. */
async function start() {
  db = await openDatabase({
    path: dir.path('app.db'),
    migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  log = createSessionLog(db)
  const sessions = createSessionService({
    db,
    log,
    createRunner: async (_, listeners) => new Runner(listeners),
  })
  commands = createCommandHandlers({
    db,
    secrets: { get: async () => undefined } as never,
    sessions,
  })
}

beforeEach(async () => {
  dir = fixtureDir()
  turns.length = 0
  steers.length = 0
  const repo = initRepo(dir.path('repo'))
  writeFileSync(join(repo, 'app.ts'), numbered(20))
  runGit(repo, 'add', '.')
  runGit(repo, 'commit', '--quiet', '-m', 'App')
  tree = dir.path('worktree')
  runGit(repo, 'worktree', 'add', '--quiet', '-b', 'oak', tree)
  mkdirSync(join(tree, '.context'))
  writeFileSync(join(tree, '.context/.gitignore'), '*\n')
  write('app.ts', numbered(20).replace('value10 = 10', 'value10 = 100'))
  await start()
  const { repo: row } = await db.write('addRepo', {
    name: 'repo',
    rootPath: repo,
    remoteUrl: null,
    defaultBranch: 'main',
  })
  const workspace = await db.write('createWorkspace', {
    repoId: row.id,
    name: 'oak',
    branch: 'oak',
    directoryPath: tree,
  })
  workspaceId = workspace.id
  await db.write('updateWorkspace', { id: workspaceId, state: 'ready' })
  sessionId = (await commands['sessions.create']({ workspaceId })).session.id
})

afterEach(async () => {
  await db.close()
  dir.cleanup()
})

const compared = async () => {
  const { base, tree: now } = await createDiffService(db).list(workspaceId, 'all')
  return { workspaceId, base, tree: now }
}
const threads = async (): Promise<ReviewThread[]> =>
  (await commands['reviews.list'](await compared())).threads
const only = async () => {
  const [thread, ...others] = await threads()
  expect(others).toEqual([])
  if (!thread) throw new Error('no thread')
  return thread
}
const comment = async (
  startLine: number,
  body: string,
  { side = 'new' as 'old' | 'new', endLine = startLine } = {},
) =>
  (
    await commands['reviews.add']({
      ...(await compared()),
      path: 'app.ts',
      side,
      startLine,
      endLine,
      body,
    })
  ).threadId

describe('review comments', () => {
  it('survive a restart, with replies and their resolved state', async () => {
    const threadId = await comment(10, 'Why a hundred?')
    await commands['reviews.reply']({ threadId, body: 'It was ten.' })
    await commands['reviews.resolve']({ threadId, resolved: true })
    await db.close()
    await start()
    expect(await only()).toMatchObject({
      id: threadId,
      path: 'app.ts',
      side: 'new',
      code: ['const value10 = 100'],
      location: { startLine: 10, endLine: 10 },
      resolved: true,
      comments: [{ body: 'Why a hundred?', sent: false }, { body: 'It was ten.' }],
    })
  })

  it('follow their lines, and become outdated when the lines change', async () => {
    await comment(10, 'Here', { endLine: 11 })
    write('app.ts', `// header\n${numbered(20).replace('value10 = 10', 'value10 = 100')}`)
    expect((await only()).location).toEqual({ startLine: 11, endLine: 12 })
    write('app.ts', numbered(20))
    expect(await only()).toMatchObject({ location: null, startLine: 10, endLine: 11 })
  })

  it('can be about removed lines, which stay where they were', async () => {
    await comment(10, 'Keep this', { side: 'old' })
    expect(await only()).toMatchObject({
      side: 'old',
      code: ['const value10 = 10'],
      location: { startLine: 10, endLine: 10 },
    })
  })

  it('refuse lines the file doesn’t have', async () => {
    await expect(comment(21, 'Nothing there')).rejects.toThrow('aren’t in the file')
  })

  it('can be edited and deleted; deleting the first takes the replies too', async () => {
    const threadId = await comment(3, 'One')
    await commands['reviews.reply']({ threadId, body: 'Two' })
    const [, reply] = (await only()).comments
    await commands['reviews.edit']({ commentId: reply?.id ?? '', body: 'Two, again' })
    expect((await only()).comments.map((c) => c.body)).toEqual(['One', 'Two, again'])
    await commands['reviews.delete']({ commentId: threadId })
    expect(await threads()).toEqual([])
  })

  it('reach the agent as an attached file, and are then marked sent', async () => {
    const second = await comment(12, 'Second, by line')
    const first = await comment(2, 'First, by line')
    const result = await commands['sessions.send']({
      sessionId,
      message: 'Please address these.',
      reviewThreadIds: [second, first],
    })
    expect(result.state).toBe('sent')
    const [path] = /\.context\/attachments\/comments\/review-[\w-]+\.md/.exec(
      turns[0]?.prompt ?? '',
    ) ?? ['']
    expect(turns[0]?.prompt).toMatch(
      /The user attached these files[^\n]*\n- \.context\/attachments\/comments\/review-[\w-]+\.md \(\d+ B\)/,
    )
    expect(turns[0]?.prompt).toContain('Please address these.')
    const document = readFileSync(join(tree, path), 'utf8')
    expect(document.indexOf('First, by line')).toBeLessThan(document.indexOf('Second, by line'))
    expect(document).toContain('## app.ts, line 12')
    expect(document).toContain('const value12 = 12')
    // The transcript keeps the message as typed, with the attachment beside it.
    expect(log.read(sessionId).find((e) => e.type === 'userMessage')).toMatchObject({
      message: 'Please address these.',
      attachments: [{ kind: 'review', path, threads: 2 }],
    })
    expect((await threads()).flatMap((t) => t.comments.map((c) => c.sent))).toEqual([true, true])
    // Changing one makes it new to the agent again.
    await commands['reviews.edit']({ commentId: first, body: 'Reworded' })
    expect((await threads()).map((t) => t.comments[0]?.sent)).toContain(false)
  })

  it('stay attached through the queue, and when steered into a turn', async () => {
    const threadId = await comment(2, 'Queued one')
    await commands['sessions.send']({ sessionId, message: 'First' })
    await commands['sessions.send']({
      sessionId,
      message: 'Queued',
      mode: 'queue',
      reviewThreadIds: [threadId],
    })
    expect(pendingMessages(log.read(sessionId))[0]?.attachments).toHaveLength(1)
    await commands['sessions.send']({
      sessionId,
      message: 'Steered',
      mode: 'steer',
      reviewThreadIds: [threadId],
    })
    expect(steers[0]).toContain('.context/attachments/comments/review-')
    finish()
    await expect.poll(() => turns.length).toBe(2)
    expect(turns[1]?.prompt).toContain('.context/attachments/comments/review-')
    expect(turns[1]?.prompt).toContain('Queued')
  })

  it('aren’t sent if one of them has gone', async () => {
    const threadId = await comment(2, 'Here')
    await expect(
      Promise.resolve(
        commands['sessions.send']({
          sessionId,
          message: 'Go',
          reviewThreadIds: [threadId, 'missing'],
        }),
      ),
    ).rejects.toThrow('no longer exist')
    expect(turns).toEqual([])
  })
})

describe('applying a suggestion', () => {
  const apply = (commentId: string, index = 0) =>
    commands['reviews.applySuggestion']({ commentId, index })
  const suggestion = (...lines: string[]) => ['```suggestion', ...lines, '```'].join('\n')
  const content = () => readFileSync(join(tree, 'app.ts'), 'utf8')

  it('replaces the lines where they are now, and resolves the thread', async () => {
    const id = await comment(10, `Two lines:\n${suggestion('const a = 1', 'const b = 2')}`)
    // The lines have moved down since.
    write('app.ts', `// new\n${content()}`)
    const before = content()
    await apply(id)
    expect(content()).toBe(before.replace('const value10 = 100\n', 'const a = 1\nconst b = 2\n'))
    expect((await only()).resolved).toBe(true)
  })

  it('takes the one asked for, from a reply too, and can remove lines', async () => {
    const id = await comment(3, 'Which?', { endLine: 4 })
    await commands['reviews.reply']({
      threadId: id,
      body: `${suggestion('first')}\nor\n${suggestion()}`,
    })
    const reply = (await only()).comments[1]?.id as string
    await expect(apply(reply, 2)).rejects.toThrow('no longer has that suggestion')
    const before = content()
    await apply(reply, 1)
    expect(content()).toBe(before.replace('const value3 = 3\nconst value4 = 4\n', ''))
  })

  it('keeps Windows line endings and a missing final newline', async () => {
    write('app.ts', 'first line\r\nsecond line\r\nlast line')
    const middle = await comment(2, suggestion('2a', '2b'))
    await apply(middle)
    expect(content()).toBe('first line\r\n2a\r\n2b\r\nlast line')
    const end = await comment(4, suggestion('4a', '4b'))
    await apply(end)
    expect(content()).toBe('first line\r\n2a\r\n2b\r\n4a\r\n4b')
  })

  it('refuses once the lines have changed', async () => {
    const id = await comment(10, suggestion('x'))
    write('app.ts', content().replace('value10 = 100', 'value10 = 5'))
    await expect(apply(id)).rejects.toThrow('have changed')
    expect(content()).toContain('value10 = 5')
    expect((await only()).resolved).toBe(false)
  })

  it('refuses removed lines, a link out of the workspace, and while a chat works', async () => {
    const removed = await comment(10, suggestion('x'), { side: 'old' })
    await expect(apply(removed)).rejects.toThrow('Removed lines')
    const id = await comment(10, suggestion('x'))
    await commands['sessions.send']({ sessionId, message: 'work' })
    await expect(apply(id)).rejects.toThrow('is working')
    finish()
    for (let i = 0; i < 1500 && db.reads.getSession(sessionId)?.status !== 'idle'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const outside = dir.path('outside.ts')
    writeFileSync(outside, content())
    rmSync(join(tree, 'app.ts'))
    symlinkSync(outside, join(tree, 'app.ts'))
    await expect(apply(id)).rejects.toThrow('isn’t a file in the workspace')
    expect(readFileSync(outside, 'utf8')).toContain('value10 = 100')
  })
})
