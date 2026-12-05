import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentRunner, RunnerListeners, TurnRequest } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pruneCheckpoints } from '../checkpoints/prune.ts'
import { turnCheckpointer } from '../checkpoints/turns.ts'
import { type Database, openDatabase } from '../db/index.ts'
import { createDiffService } from '../diff/service.ts'
import { createFileSearch } from '../files/search.ts'
import { createFileLister } from '../files/tree.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createReviewService } from '../reviews/service.ts'
import { enrichMessage as enrich } from '../sessions/enrich.ts'
import { createSessionLog, type SessionLog } from '../sessions/log.ts'
import { nameAfterFirstMessage } from '../sessions/naming.ts'
import { createSessionService } from '../sessions/service.ts'
import { createArchiver } from './archive.ts'
import { checkoutsOf } from './checkouts.ts'
import { checkoutFolders, createWorkspace, type WorkspacePaths } from './create.ts'
import { createProject, updateProject } from './projects.ts'

/** The text alone: none of these messages runs a command. */
const enrichMessage = async (...args: Parameters<typeof enrich>) => (await enrich(...args)).prompt

/** One workspace with a checkout of each of a project's repositories. */
const dir = fixtureDir()
let db: Database
let log: SessionLog
let paths: WorkspacePaths
const shellEnv = async () => ({ PATH: '/usr/bin:/bin', HOME: dir.root })

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  log = createSessionLog(db)
  paths = {
    workspacesDir: dir.path('workspaces'),
    logsDir: dir.path('logs'),
    archiveDir: dir.path('archive'),
    draftsDir: dir.path('drafts'),
  }
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

let count = 0
async function addRepository(name: string, settings: Record<string, string> = {}) {
  const root = initRepo(dir.path(`${name}-root`, name))
  writeFileSync(join(root, '.gitignore'), '.env\n')
  writeFileSync(join(root, 'shared.txt'), `${name} one\n`)
  runGit(root, 'add', '.')
  runGit(root, 'commit', '--quiet', '-m', 'Files')
  writeFileSync(join(root, '.env'), `SECRET=${name}\n`)
  const { repo } = await db.write('addRepo', await inspectRepository(root))
  if (Object.keys(settings).length) await db.write('updateRepo', { id: repo.id, ...settings })
  return { root, repo }
}

/** A ready workspace of a new project of two repositories, `api-N` and `web-N`. */
async function setUp({ setup = false } = {}) {
  const n = ++count
  const script = 'printf "$BATONSTAND_WORKSPACE_PATH\\n$BATONSTAND_ROOT_PATH\\n" > .context-setup'
  const api = await addRepository(`api-${n}`, setup ? { setupScript: script } : {})
  const web = await addRepository(`web-${n}`)
  const project = await createProject(db, `shop-${n}`, [api.repo.id, web.repo.id])
  if (setup) {
    await db.write('updateRepo', {
      id: project.id,
      setupScript:
        'pwd > project-setup.txt; (printenv BATONSTAND_ROOT_PATH || echo none) >> project-setup.txt',
    })
  }
  const created = await createWorkspace(db, paths, { repoId: project.id }, { shellEnv })
  const workspace = await created.initialized
  const folder = workspace.directoryPath
  const at = (path: string) => join(folder, path)
  return { n, api, web, project, workspace, folder, at, a: `api-${n}`, w: `web-${n}` }
}

class Runner implements AgentRunner {
  readonly agentType = 'claude' as const
  status: 'idle' | 'working' = 'idle'
  readonly turns: TurnRequest[] = []
  constructor(readonly listeners: RunnerListeners) {}
  send(turn: TurnRequest) {
    this.turns.push(turn)
    this.status = 'working'
    this.listeners.onStatus('working')
  }
  steer() {
    return undefined
  }
  finish() {
    this.status = 'idle'
    this.listeners.onStatus('idle', this.turns.at(-1)?.turnId)
  }
  async interrupt() {}
  close() {}
}

async function chat(workspaceId: string) {
  let runner: Runner | undefined
  const sessions = createSessionService({
    db,
    log,
    checkpoint: turnCheckpointer(),
    createRunner: async (_, listeners) => {
      runner = new Runner(listeners)
      return runner
    },
  })
  const sessionId = (await sessions.create(workspaceId)).id
  const idle = async () => {
    for (let i = 0; i < 1000 && db.reads.getSession(sessionId)?.status !== 'idle'; i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(db.reads.getSession(sessionId)?.status).toBe('idle')
  }
  /** Sends a message and does what the agent would: wait, then change files. */
  const turn = async (message: string, change: () => void) => {
    const sent = await sessions.send(sessionId, { message })
    await runner?.turns.at(-1)?.writesAllowed
    change()
    runner?.finish()
    await idle()
    return { turnId: sent.turnId as string, userMessageId: sent.userMessageId }
  }
  return { sessions, sessionId, turn, prompt: () => runner?.turns.at(-1)?.prompt ?? '' }
}

describe('a project’s workspace', () => {
  it('holds a worktree of each repository, on branches of one name', async () => {
    const t = await setUp()
    expect(t.workspace).toMatchObject({ state: 'ready', warnings: [] })
    expect(t.folder).toBe(join(paths.workspacesDir, `shop-${t.n}`, t.workspace.name))
    expect(existsSync(t.at('.git'))).toBe(false)
    expect(readFileSync(t.at('.context/.gitignore'), 'utf8')).toBe('*\n')
    for (const [name, root] of [
      [t.a, t.api.root],
      [t.w, t.web.root],
    ] as const) {
      expect(runGit(t.at(name), 'branch', '--show-current')).toBe(t.workspace.branch)
      expect(readFileSync(t.at(`${name}/.env`), 'utf8')).toBe(`SECRET=${name}\n`)
      expect(runGit(root, 'worktree', 'list')).toContain(t.at(name))
    }
    expect(checkoutsOf(db, t.workspace).map((c) => c.folder)).toEqual([t.a, t.w])
  })

  it('runs each repository’s setup script in its folder, then the project’s', async () => {
    const t = await setUp({ setup: true })
    expect(t.workspace.state).toBe('ready')
    expect(readFileSync(t.at(`${t.a}/.context-setup`), 'utf8')).toBe(
      `${t.at(t.a)}\n${t.api.root}\n`,
    )
    expect(readFileSync(t.at('project-setup.txt'), 'utf8')).toBe(`${t.folder}\nnone\n`)
  })

  it('compares, browses and searches every checkout, with paths from the workspace', async () => {
    const t = await setUp()
    writeFileSync(t.at(`${t.a}/shared.txt`), 'api two\n')
    writeFileSync(t.at(`${t.w}/new.txt`), 'new\n')
    writeFileSync(t.at('.context/note.md'), 'a note\n')
    const diffs = createDiffService(db)
    const list = await diffs.list(t.workspace.id, 'all')
    expect(list.files.map((f) => [f.path, f.status])).toEqual([
      [`${t.a}/shared.txt`, 'M'],
      [`${t.w}/new.txt`, 'A'],
    ])
    expect(list.base.split(',')).toHaveLength(2)
    const file = await diffs.file(t.workspace.id, { ...list, path: `${t.w}/new.txt` })
    expect(file).toMatchObject({ kind: 'text', hunks: [{ lines: ['+new'] }] })

    const reviews = createReviewService(db)
    await reviews.add({
      workspaceId: t.workspace.id,
      ...list,
      path: `${t.a}/shared.txt`,
      side: 'old',
      startLine: 1,
      endLine: 1,
      body: 'why change it?',
    })
    expect(await reviews.list(t.workspace.id, list)).toMatchObject([
      { path: `${t.a}/shared.txt`, code: [`api-${t.n} one`], location: { startLine: 1 } },
    ])

    const tree = createFileLister(db)
    const top = await tree(t.workspace.id, '')
    expect(top.entries.map((e) => [e.path, e.ignored])).toEqual([
      ['.context', true],
      [t.a, false],
      [t.w, false],
    ])
    const inside = await tree(t.workspace.id, t.a)
    expect(inside.entries.find((e) => e.name === '.env')?.ignored).toBe(true)
    expect(inside.entries.find((e) => e.name === 'shared.txt')?.ignored).toBe(false)

    const found = await createFileSearch(db)(t.workspace.id, 'shared', { filesOnly: true })
    expect(found.map((f) => f.path).sort()).toEqual([`${t.a}/shared.txt`, `${t.w}/shared.txt`])
  })

  it('checkpoints every checkout around a turn, and rewinds them together', async () => {
    const t = await setUp()
    const c = await chat(t.workspace.id)
    const first = await c.turn('change both', () => {
      writeFileSync(t.at(`${t.a}/shared.txt`), 'api two\n')
      writeFileSync(t.at(`${t.w}/shared.txt`), 'web two\n')
    })
    expect(c.prompt()).toContain(`- api-${t.n} in api-${t.n}/, on branch ${t.workspace.branch}`)
    const end = log
      .read(c.sessionId)
      .find((e) => e.type === 'checkpointCreated' && e.checkpointType === 'end')
    expect(end).toMatchObject({
      diff: [{ path: `${t.a}/shared.txt` }, { path: `${t.w}/shared.txt` }],
    })
    const turn = await createDiffService(db).list(t.workspace.id, 'all', {
      sessionId: c.sessionId,
      turnId: first.turnId,
    })
    expect(turn.files.map((f) => f.path)).toEqual([`${t.a}/shared.txt`, `${t.w}/shared.txt`])

    // One file of a turn is put back in its checkout.
    await c.sessions.undoFileChanges(c.sessionId, first.turnId, `${t.w}/shared.txt`)
    expect(readFileSync(t.at(`${t.w}/shared.txt`), 'utf8')).toBe(`web-${t.n} one\n`)
    expect(readFileSync(t.at(`${t.a}/shared.txt`), 'utf8')).toBe('api two\n')

    writeFileSync(t.at(`${t.w}/later.txt`), 'later\n')
    await c.sessions.rewind(c.sessionId, first.userMessageId, { resetFiles: true })
    expect(readFileSync(t.at(`${t.a}/shared.txt`), 'utf8')).toBe(`api-${t.n} one\n`)
    expect(existsSync(t.at(`${t.w}/later.txt`))).toBe(false)
  })

  it('saves no checkpoint while any checkout is mid-merge', async () => {
    const t = await setUp()
    const c = await chat(t.workspace.id)
    const gitDir = runGit(t.at(t.w), 'rev-parse', '--git-dir')
    writeFileSync(join(gitDir, 'MERGE_HEAD'), `${runGit(t.at(t.w), 'rev-parse', 'HEAD')}\n`)
    await c.turn('resolve it', () => {})
    expect(log.read(c.sessionId).filter((e) => e.type === 'checkpointCreated')).toEqual([])
  })

  it('keeps the checkpoints of each repository when old ones are pruned', async () => {
    const t = await setUp()
    const c = await chat(t.workspace.id)
    await c.turn('change', () => writeFileSync(t.at(`${t.a}/shared.txt`), 'x\n'))
    const refs = () =>
      [t.api.root, t.web.root].map(
        (root) =>
          runGit(root, 'for-each-ref', '--format=%(refname)', 'refs/batonstand-checkpoints')
            .split('\n')
            .filter(Boolean).length,
      )
    const before = refs()
    expect(before[0]).toBeGreaterThan(0)
    await pruneCheckpoints({ db, log, now: Date.now() + 365 * 86_400_000 })
    expect(refs()).toEqual(before)
  })

  it('renames the branch in every checkout', async () => {
    const t = await setUp()
    const session = await db.write('createSession', {
      workspaceId: t.workspace.id,
      agentType: 'claude',
    })
    await nameAfterFirstMessage({
      db,
      session,
      workspace: t.workspace,
      message: 'Add a cart',
      generate: async () => 'branch: add-a-cart\ntitle: Add a cart',
    })
    for (const name of [t.a, t.w]) {
      expect(runGit(t.at(name), 'branch', '--show-current')).toBe('add-a-cart')
    }
    const now = db.reads.getWorkspace(t.workspace.id)
    expect(now?.branch).toBe('add-a-cart')
    expect(db.reads.listCheckouts(t.workspace.id).map((c) => c.branch)).toEqual([
      'add-a-cart',
      'add-a-cart',
    ])
  })

  it('is archived and restored with every checkout’s work, and files beside them', async () => {
    const t = await setUp()
    runGit(t.at(t.a), 'commit', '--quiet', '--allow-empty', '-m', 'Work')
    const head = runGit(t.at(t.a), 'rev-parse', 'HEAD')
    writeFileSync(t.at(`${t.a}/shared.txt`), 'uncommitted\n')
    writeFileSync(t.at(`${t.w}/new.txt`), 'untracked\n')
    writeFileSync(t.at('.context/plan.md'), '# Plan\n')
    writeFileSync(t.at('loose.md'), 'beside the checkouts\n')
    mkdirSync(t.at('scratch'))
    writeFileSync(t.at('scratch/data'), '1\n')
    const archiver = createArchiver({
      db,
      paths,
      users: { agentsRunning: () => false, actionsRunning: () => false, stop: async () => {} },
      shellEnv,
    })
    await (await archiver.archive(t.workspace.id)).finished
    expect(db.reads.getWorkspace(t.workspace.id)).toMatchObject({
      state: 'archived',
      warnings: [],
    })
    expect(existsSync(t.folder)).toBe(false)

    const restored = await archiver.restore(t.workspace.id)
    if ('conflict' in restored) throw new Error(restored.conflict.reason)
    await restored.initialized
    expect(db.reads.getWorkspace(t.workspace.id)).toMatchObject({ state: 'ready', warnings: [] })
    expect(runGit(t.at(t.a), 'rev-parse', 'HEAD')).toBe(head)
    expect(readFileSync(t.at(`${t.a}/shared.txt`), 'utf8')).toBe('uncommitted\n')
    expect(readFileSync(t.at(`${t.w}/new.txt`), 'utf8')).toBe('untracked\n')
    expect(readFileSync(t.at('.context/plan.md'), 'utf8')).toBe('# Plan\n')
    expect(readFileSync(t.at('loose.md'), 'utf8')).toBe('beside the checkouts\n')
    expect(readFileSync(t.at('scratch/data'), 'utf8')).toBe('1\n')
    expect(db.reads.listCheckouts(t.workspace.id).map((c) => c.archive)).toEqual([null, null])
  })

  it('says which repository stops it coming back, and comes back on new branches', async () => {
    const t = await setUp()
    const archiver = createArchiver({
      db,
      paths,
      users: { agentsRunning: () => false, actionsRunning: () => false, stop: async () => {} },
      shellEnv,
    })
    await (await archiver.archive(t.workspace.id)).finished
    runGit(t.web.root, 'branch', '-D', t.workspace.branch)
    expect(await archiver.restore(t.workspace.id)).toEqual({
      conflict: { reason: 'branchDeleted', branch: t.workspace.branch, repository: t.w },
    })
    // Nothing was made for the one that could come back.
    expect(existsSync(t.folder)).toBe(false)
    const restored = await archiver.restore(t.workspace.id, { newBranch: true })
    if ('conflict' in restored) throw new Error(restored.conflict.reason)
    await restored.initialized
    const name = `${t.workspace.branch}-restored`
    for (const folder of [t.a, t.w]) {
      expect(runGit(t.at(folder), 'branch', '--show-current')).toBe(name)
    }
  })

  it('keeps its repositories when the project changes', async () => {
    const t = await setUp()
    const extra = await addRepository(`docs-${t.n}`)
    await updateProject(db, t.project.id, { repoIds: [t.web.repo.id, extra.repo.id] })
    expect(checkoutsOf(db, t.workspace).map((c) => c.folder)).toEqual([t.a, t.w])
    const next = await createWorkspace(db, paths, { repoId: t.project.id }, { shellEnv })
    expect(checkoutsOf(db, await next.initialized).map((c) => c.folder)).toEqual([
      t.w,
      `docs-${t.n}`,
    ])
  })

  it('refuses a project in a project, a name in use and a branch to start from', async () => {
    const t = await setUp()
    await expect(createProject(db, 'other', [t.project.id, t.api.repo.id])).rejects.toThrow(
      'can’t hold another project',
    )
    await expect(
      createProject(db, t.a.toUpperCase(), [t.api.repo.id, t.web.repo.id]),
    ).rejects.toThrow('already')
    await expect(
      createWorkspace(db, paths, { repoId: t.project.id, targetBranch: 'main' }),
    ).rejects.toThrow('default branch')
  })
})

describe('checkout folders', () => {
  it('are the repositories’ names, told apart', () => {
    expect(checkoutFolders(['api', 'API', '.context', 'a,b', '..'])).toEqual([
      'api',
      'API-2',
      'context',
      'a-b',
      'repository',
    ])
  })
})

describe('the first message in a project’s workspace', () => {
  it('says the folder is no repository and gives each repository’s commands', async () => {
    const text = await enrichMessage({
      message: 'go',
      first: true,
      workspace: {
        directory: '/w/oak',
        repoRoot: '',
        branch: 'oak',
        placeholderBranch: true,
        targetBranch: 'main',
        checkouts: [
          {
            name: 'api',
            folder: 'api',
            repoRoot: '/code/api',
            branch: 'oak',
            targetBranch: 'main',
            remote: 'origin',
          },
        ],
      },
    })
    expect(text).toContain('not a git repository')
    expect(text).toContain('`git -C api diff origin/main...`')
    expect(text).toContain('`gh pr create --base main`, run in api/')
  })
})
