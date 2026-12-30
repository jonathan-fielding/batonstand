import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach } from 'vitest'
import { CHECKPOINT_REFS } from '../checkpoints/checkpointer.ts'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createSpotlightService, type SpotlightService } from './service.ts'

/**
 * What the Spotlight tests share: a repository with a workspace, oak, made afresh for each test.
 * Importing this sets that up; the `let`s are live, so read them only inside a test.
 */
export let dir: ReturnType<typeof fixtureDir>
export let db: Database
export let spotlight: SpotlightService
/** The repository's own folder, and the workspaces' worktrees. */
export let root: string
export let tree: string
export let repoId: string
export let id: string
/** What a watched change would call, per folder; tests call it, or use `sync`. */
export let watched: Map<string, () => void>

export const write = (path: string, content: string, folder = tree) => {
  mkdirSync(dirname(join(folder, path)), { recursive: true })
  writeFileSync(join(folder, path), content)
}
export const read = (path: string, folder = root) => readFileSync(join(folder, path), 'utf8')
export const there = (path: string, folder = root) => existsSync(join(folder, path))
export const git = (folder: string, ...args: string[]) => String(runGit(folder, ...args)).trim()
export const tip = (branch: string) => git(root, 'rev-parse', `refs/heads/${branch}`)
export const status = () => git(root, 'status', '--porcelain')
export const headBranch = () => {
  try {
    return git(root, 'symbolic-ref', '--quiet', 'HEAD')
  } catch {
    return 'detached'
  }
}
export const lines = () =>
  spotlight
    .status(repoId)
    .lines.map((line) => line.text)
    .join('\n')
export const refs = (kind: string) =>
  git(root, 'for-each-ref', '--format=%(refname)', CHECKPOINT_REFS)
    .split('\n')
    .filter((ref) => ref.includes(`spotlight-${repoId}-${kind}`))
/** A file as a copy kept it. */
export const copied = (ref: string, path: string) => git(root, 'show', `${ref}:${path}`)

export const service = () =>
  createSpotlightService({
    db,
    watch: async (folder, onChange) => {
      watched.set(folder, onChange)
      return () => watched.delete(folder)
    },
  })

export async function addWorkspace(name: string) {
  const folder = dir.path(name)
  runGit(root, 'worktree', 'add', '--quiet', '-b', name, folder)
  const workspace = await db.write('createWorkspace', {
    repoId,
    name,
    branch: name,
    directoryPath: folder,
    targetBranch: 'main',
  })
  await db.write('updateWorkspace', { id: workspace.id, state: 'ready' })
  return { id: workspace.id, folder }
}

beforeEach(async () => {
  dir = fixtureDir()
  root = initRepo(dir.path('repo'))
  write('.gitignore', '.env\nnode_modules/\n', root)
  write('app.txt', 'app\n', root)
  write('old.txt', 'old\n', root)
  runGit(root, 'add', '.')
  runGit(root, 'commit', '--quiet', '-m', 'Files')
  write('.env', 'SECRET=root\n', root)
  write('node_modules/dep/index.js', 'dep\n', root)

  db = await openDatabase({
    path: dir.path('app.db'),
    migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  const added = await db.write('addRepo', {
    name: 'repo',
    rootPath: root,
    remoteUrl: null,
    defaultBranch: 'main',
  })
  repoId = added.repo.id
  await db.write('updateRepo', { id: repoId, spotlightTesting: true })
  ;({ id, folder: tree } = await addWorkspace('oak'))
  watched = new Map()
  spotlight = service()
})

afterEach(async () => {
  await spotlight.close()
  await db.close()
  dir.cleanup()
})

/** The folder with work of its own: committed, staged, unstaged and untracked. */
export function dirtyRoot() {
  write('app.txt', 'staged in root\n', root)
  runGit(root, 'add', 'app.txt')
  write('app.txt', 'unstaged in root\n', root)
  write('notes/mine.txt', 'untracked\n', root)
  rmSync(join(root, 'old.txt'))
}

export function work() {
  write('feature.txt', 'feature\n')
  runGit(tree, 'add', 'feature.txt')
  runGit(tree, 'commit', '--quiet', '-m', 'Feature')
  write('app.txt', 'changed in oak\n')
  write('fresh.txt', 'untracked in oak\n')
  write('.env', 'SECRET=oak\n')
}

export const rootState = () => ({
  head: headBranch(),
  commit: git(root, 'rev-parse', 'HEAD'),
  status: status(),
  staged: git(root, 'diff', '--cached'),
  unstaged: git(root, 'diff'),
})

/** A new service on the same database, as after the app restarts. */
export function restart() {
  spotlight = service()
  return spotlight
}
