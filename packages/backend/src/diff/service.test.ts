import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DiffList, FileDiff } from '@batonstand/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { turnCheckpointer } from '../checkpoints/turns.ts'
import { type Database, openDatabase } from '../db/index.ts'
import { MAX_PATCH_LINES, parsePatch } from '../git/diff.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createSessionLog } from '../sessions/log.ts'
import { createDiffService, type DiffService } from './service.ts'

let dir: ReturnType<typeof fixtureDir>
let db: Database
let diffs: DiffService
let repo: string
/** The workspace's worktree. */
let tree: string
let id: string

const write = (path: string, content: string | Buffer, root = tree) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}
const numbered = (count: number, from = 1) =>
  Array.from({ length: count }, (_, i) => `line ${i + from}\n`).join('')

beforeEach(async () => {
  dir = fixtureDir()
  repo = initRepo(dir.path('repo'))
  write('.gitignore', '*.log\n', repo)
  write('app.ts', numbered(30), repo)
  write('old name.txt', numbered(8), repo)
  write('gone.txt', 'bye\n', repo)
  runGit(repo, 'add', '.')
  runGit(repo, 'commit', '--quiet', '-m', 'Files')
  tree = dir.path('worktree')
  runGit(repo, 'worktree', 'add', '--quiet', '-b', 'oak', tree)

  db = await openDatabase({
    path: dir.path('app.db'),
    migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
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
    targetBranch: 'main',
  })
  id = workspace.id
  await db.write('updateWorkspace', { id, state: 'ready' })
  diffs = createDiffService(db)
})

afterEach(async () => {
  await db.close()
  dir.cleanup()
})

const byPath = (list: DiffList) => Object.fromEntries(list.files.map((f) => [f.path, f]))
const patchOf = async (list: DiffList, path: string) =>
  diffs.file(id, {
    base: list.base,
    tree: list.tree,
    path,
    oldPath: byPath(list)[path]?.oldPath,
  })
const lines = (diff: FileDiff) =>
  diff.kind === 'text' ? diff.hunks.flatMap((hunk) => hunk.lines) : [diff.kind]

/** One committed change, one staged, one not, a new file, a rename, a deletion. */
function makeChanges() {
  write('committed.txt', 'in a commit\n')
  runGit(tree, 'add', 'committed.txt')
  runGit(tree, 'commit', '--quiet', '-m', 'Work')
  write('staged.txt', 'staged\n')
  runGit(tree, 'add', 'staged.txt')
  write('app.ts', numbered(30).replace('line 15\n', 'line fifteen\n'))
  write('dir/with space é.txt', 'new\n')
  renameSync(join(tree, 'old name.txt'), join(tree, 'new name.txt'))
  rmSync(join(tree, 'gone.txt'))
  write('noise.log', 'ignored\n')
}

describe('the diff of a workspace', () => {
  it('lists everything since the branch left its target, or only what isn’t committed', async () => {
    makeChanges()
    const all = await diffs.list(id, 'all')
    expect(all.files.map((f) => [f.status, f.path, f.linesAdded, f.linesRemoved])).toEqual([
      ['M', 'app.ts', 1, 1],
      ['A', 'committed.txt', 1, 0],
      ['A', 'dir/with space é.txt', 1, 0],
      ['D', 'gone.txt', 0, 1],
      ['R', 'new name.txt', 0, 0],
      ['A', 'staged.txt', 1, 0],
    ])
    expect(byPath(all)['new name.txt']?.oldPath).toBe('old name.txt')
    expect(all).toMatchObject({ total: 6, linesAdded: 4, linesRemoved: 2 })
    expect(all.base).toBe(runGit(repo, 'rev-parse', 'main'))

    const uncommitted = await diffs.list(id, 'uncommitted')
    expect(uncommitted.files.map((f) => f.path)).not.toContain('committed.txt')
    expect(uncommitted.files).toHaveLength(5)
  })

  it('shows one file’s changes with their line numbers, a rename’s and a deletion’s too', async () => {
    makeChanges()
    const list = await diffs.list(id, 'all')
    expect(await patchOf(list, 'app.ts')).toEqual({
      kind: 'text',
      hunks: [
        {
          oldStart: 12,
          oldLines: 7,
          newStart: 12,
          newLines: 7,
          section: 'line 11',
          lines: [
            ' line 12',
            ' line 13',
            ' line 14',
            '-line 15',
            '+line fifteen',
            ' line 16',
            ' line 17',
            ' line 18',
          ],
        },
      ],
    })
    expect(lines(await patchOf(list, 'dir/with space é.txt'))).toEqual(['+new'])
    expect(lines(await patchOf(list, 'gone.txt'))).toEqual(['-bye'])
    expect(await patchOf(list, 'new name.txt')).toEqual({ kind: 'text', hunks: [] })
  })

  it('compares with where the branch left the target, not where the target is now', async () => {
    write('later.txt', 'on main\n', repo)
    runGit(repo, 'add', '.')
    runGit(repo, 'commit', '--quiet', '-m', 'Main moves on')
    write('mine.txt', 'mine\n')
    expect((await diffs.list(id, 'all')).files.map((f) => f.path)).toEqual(['mine.txt'])
  })

  it('prefers the remote’s copy of the target branch', async () => {
    const remote = dir.path('remote.git')
    runGit(dir.root, 'init', '--quiet', '--bare', remote)
    runGit(repo, 'remote', 'add', 'origin', remote)
    write('pushed.txt', 'pushed\n')
    runGit(tree, 'add', '.')
    runGit(tree, 'commit', '--quiet', '-m', 'Pushed to main')
    runGit(tree, 'push', '--quiet', 'origin', 'oak:main')
    write('mine.txt', 'mine\n')
    // The local `main` doesn't have that commit; origin/main does.
    expect((await diffs.list(id, 'all')).files.map((f) => f.path)).toEqual(['mine.txt'])
  })

  it('says when the target branch is gone, or shares no history', async () => {
    await db.write('updateWorkspace', { id, targetBranch: 'missing' })
    await expect(diffs.list(id, 'all')).rejects.toThrow('“missing” doesn’t exist')
    runGit(repo, 'checkout', '--quiet', '--orphan', 'unrelated')
    runGit(repo, 'commit', '--quiet', '-m', 'Unrelated')
    await db.write('updateWorkspace', { id, targetBranch: 'unrelated' })
    await expect(diffs.list(id, 'all')).rejects.toThrow('no history in common')
  })

  it('leaves the index, HEAD and status untouched', async () => {
    makeChanges()
    const state = () => [
      runGit(tree, 'ls-files', '--stage'),
      runGit(tree, 'rev-parse', 'HEAD'),
      runGit(tree, 'status', '--porcelain=v1', '--untracked-files=all'),
    ]
    const before = state()
    await diffs.list(id, 'all')
    expect(state()).toEqual(before)
  })

  it('calls binary files binary, and huge diffs too large', async () => {
    write('image.bin', Buffer.from([0, 1, 2, 3, 0, 255]))
    write('huge.txt', numbered(MAX_PATCH_LINES + 1))
    write('long.txt', numbered(4000))
    const list = await diffs.list(id, 'all')
    expect(byPath(list)['image.bin']).toMatchObject({ isBinary: true, linesAdded: 0 })
    expect(await patchOf(list, 'image.bin')).toEqual({ kind: 'binary' })
    expect(await patchOf(list, 'huge.txt')).toEqual({ kind: 'too_large' })
    expect(lines(await patchOf(list, 'long.txt'))).toHaveLength(4000)
  })

  it('shows a link as where it points', async () => {
    symlinkSync('app.ts', join(tree, 'link'))
    const list = await diffs.list(id, 'all')
    expect(lines(await patchOf(list, 'link'))).toEqual(['+app.ts', '\\ No newline at end of file'])
  })

  it('takes paths literally', async () => {
    write('*.txt', 'star\n')
    write('other.txt', 'other\n')
    const list = await diffs.list(id, 'all')
    expect(lines(await patchOf(list, '*.txt'))).toEqual(['+star'])
  })

  it('keeps a viewed mark until the file changes again', async () => {
    makeChanges()
    const file = async () => byPath(await diffs.list(id, 'all'))['app.ts']
    const version = (await file())?.version as string
    await diffs.setViewed(id, 'app.ts', version)
    expect((await file())?.viewed).toBe(true)
    // The same file in the other scope, at the same content.
    expect(byPath(await diffs.list(id, 'uncommitted'))['app.ts']?.viewed).toBe(true)
    write('app.ts', 'different\n')
    expect((await file())?.viewed).toBe(false)
    write('app.ts', numbered(30).replace('line 15\n', 'line fifteen\n'))
    expect((await file())?.viewed).toBe(true)
    await diffs.setViewed(id, 'app.ts', null)
    expect((await file())?.viewed).toBe(false)
  })

  describe('watching', () => {
    let heard = 0
    let stop: () => void
    const settle = () => new Promise((resolve) => setTimeout(resolve, 900))
    const hears = async (change: () => unknown) => {
      const before = heard
      await change()
      await expect.poll(() => heard, { timeout: 5000 }).toBeGreaterThan(before)
      await settle()
    }

    beforeEach(async () => {
      heard = 0
      stop = await diffs.watch(id, () => heard++)
      await settle()
      heard = 0
    })
    afterEach(() => stop())

    it('hears edits, staging, commits and the target branch moving', async () => {
      await hears(() => write('deep/er/new.txt', 'x\n'))
      await hears(() => runGit(tree, 'add', '.'))
      await hears(() => runGit(tree, 'commit', '--quiet', '-m', 'Done'))
      await hears(() => runGit(repo, 'commit', '--quiet', '--allow-empty', '-m', 'Main'))
      await hears(() => runGit(repo, 'pack-refs', '--all'))
    }, 30_000)

    it('isn’t set off by listing the diff, which would never end', async () => {
      write('new.txt', 'x\n')
      await settle()
      await settle()
      heard = 0
      await diffs.list(id, 'all')
      await diffs.list(id, 'uncommitted')
      await settle()
      expect(heard).toBe(0)
    }, 15_000)

    it('stops', async () => {
      stop()
      write('after.txt', 'x\n')
      await settle()
      expect(heard).toBe(0)
    })
  })
})

describe('reading a patch', () => {
  it('keeps lines that look like headers, and carriage returns', () => {
    const patch = [
      'diff --git a/x b/x',
      'index 111..222 100644',
      '--- a/x',
      '+++ b/x',
      '@@ -1,2 +1,2 @@',
      '--- a rule\r',
      '+++ another\r',
      '',
      '',
    ].join('\n')
    expect(parsePatch(patch)).toMatchObject({
      kind: 'text',
      hunks: [{ oldLines: 2, newLines: 2, lines: ['--- a rule\r', '+++ another\r', ' '] }],
    })
  })
})

describe('one turn’s changes', () => {
  /** A turn that changes files with `work`, checkpointed as a chat's turns are. */
  async function turn(sessionId: string, message: string, work: () => void, ends = true) {
    const log = createSessionLog(db)
    const turnId = randomUUID()
    await log.append(sessionId, [
      {
        type: 'userMessage',
        eventId: randomUUID(),
        id: randomUUID(),
        message,
        state: 'sent',
        turnId,
      },
    ])
    const take = turnCheckpointer()
    const checkpoint = async (type: 'start' | 'end') => {
      const event = await take({ cwd: tree, sessionId, turnId, type })
      await log.append(sessionId, [event])
    }
    await checkpoint('start')
    work()
    if (ends) await checkpoint('end')
    return { sessionId, turnId }
  }

  it('lists the turns that changed files, and shows each on its own', async () => {
    const { id: session } = await db.write('createSession', {
      workspaceId: id,
      agentType: 'claude',
    })
    write('before.txt', 'there already\n')
    const first = await turn(session, 'write one', () => write('one.txt', '1\n'))
    await turn(session, 'just talk', () => {})
    const second = await turn(session, 'change it', () => write('one.txt', 'changed\n'))
    write('after.txt', 'by hand\n')

    expect(diffs.turns(id).map((t) => [t.message, t.files, t.running])).toEqual([
      ['change it', 1, false],
      ['write one', 1, false],
    ])
    const one = await diffs.list(id, 'all', first)
    expect(one.files.map((f) => [f.path, f.status])).toEqual([['one.txt', 'A']])
    const two = await diffs.list(id, 'all', second)
    expect(two.files.map((f) => [f.path, f.status])).toEqual([['one.txt', 'M']])
    expect(lines(await patchOf(two, 'one.txt'))).toEqual(['-1', '+changed'])
  })

  it('shows a running turn’s changes as they stand', async () => {
    const { id: session } = await db.write('createSession', {
      workspaceId: id,
      agentType: 'claude',
    })
    await db.write('updateSession', { id: session, status: 'running' })
    const running = await turn(session, 'working', () => write('now.txt', 'so far\n'), false)
    expect(diffs.turns(id)).toMatchObject([{ running: true }])
    const list = await diffs.list(id, 'all', running)
    expect(list.files.map((f) => f.path)).toEqual(['now.txt'])
    // Stopped without an end checkpoint, there is nothing to show.
    await db.write('updateSession', { id: session, status: 'idle' })
    expect(diffs.turns(id)).toEqual([])
    await expect(diffs.list(id, 'all', running)).rejects.toThrow('wasn’t saved')
  })

  it('is only for this workspace’s chats', async () => {
    await expect(
      diffs.list(id, 'all', { sessionId: randomUUID(), turnId: randomUUID() }),
    ).rejects.toThrow('wasn’t saved')
  })
})
