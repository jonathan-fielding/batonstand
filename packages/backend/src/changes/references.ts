import { existsSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { ProtocolError } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import type { changeReferences } from '../db/schema.ts'
import { git } from '../git/git.ts'
import { findRemote } from '../git/repository.ts'

type ReferenceRow = typeof changeReferences.$inferSelect

/** How long fetching the branch asked for may take before the copy uses what's already local. */
const FETCH_TIMEOUT_MS = 20_000

/** A folder name from a repository's name. */
function slug(name: string): string {
  return name.replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '') || 'repository'
}

/**
 * The repositories a change reads for context. Each is a detached worktree, at one commit, kept
 * in the change's own folder: away from the user's checkout, with no branch to name or to
 * clean up, and nothing that could be committed back. The agents get its folder to read.
 */
export function createReferenceService({
  db,
  changeFolder,
  notify = () => {},
}: {
  db: Database
  /** The folder a change's chats and notes are kept in. */
  changeFolder: (changeId: string) => string
  /** Called when a copy has been made or has failed, so windows read it again. */
  notify?: () => void
}) {
  /** Copies being made, by change, so a first message can wait for them. */
  const pending = new Map<string, Set<Promise<unknown>>>()

  const track = (changeId: string, work: Promise<unknown>) => {
    const set = pending.get(changeId) ?? new Set()
    pending.set(changeId, set)
    const done = work
      .catch(() => {})
      .finally(() => {
        set.delete(done)
        if (set.size === 0) pending.delete(changeId)
      })
    set.add(done)
  }

  /** Where the copy of `repoName` goes: a name no other reference of the change uses. */
  const pathFor = (changeId: string, repoId: string, repoName: string) => {
    const taken = new Set(
      db.reads
        .listChangeReferences()
        .filter((r) => r.changeId === changeId && r.repoId !== repoId)
        .map((r) => r.path),
    )
    const base = slug(repoName)
    for (let n = 1; ; n++) {
      const path = join(changeFolder(changeId), 'refs', n === 1 ? base : `${base}-${n}`)
      if (!taken.has(path)) return path
    }
  }

  /** The commit `target` is at, fetched if it can be; and why not when it can't be found. */
  async function resolveCommit(root: string, target: string): Promise<string> {
    const remote = await findRemote(root)
    const exists = async (rev: string) => {
      const found = await git(root, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])
      return found.ok ? found.stdout : undefined
    }
    if (remote) {
      const tracking = `refs/remotes/${remote.remote}/${target}`
      let fetched = await git(
        root,
        ['fetch', '--no-tags', remote.remote, `+refs/heads/${target}:${tracking}`],
        { timeoutMs: FETCH_TIMEOUT_MS },
      )
      if (!fetched.ok) {
        // Not a branch there: it may be a tag.
        fetched = await git(
          root,
          ['fetch', '--no-tags', remote.remote, `+refs/tags/${target}:refs/tags/${target}`],
          { timeoutMs: FETCH_TIMEOUT_MS },
        )
      }
      if (fetched.ok) {
        const commit = (await exists(tracking)) ?? (await exists(`refs/tags/${target}`))
        if (commit) return commit
      }
    }
    for (const rev of [
      ...(remote ? [`refs/remotes/${remote.remote}/${target}`] : []),
      `refs/heads/${target}`,
      `refs/tags/${target}`,
    ]) {
      const commit = await exists(rev)
      if (commit) return commit
    }
    throw new Error(`There is no branch or tag “${target}” in this repository.`)
  }

  /** Makes the copy of a reference, or moves it to the commit now asked for. */
  async function materialize(row: ReferenceRow): Promise<void> {
    const repo = db.reads.getRepo(row.repoId)
    try {
      if (!repo || !existsSync(repo.rootPath)) throw new Error('The repository isn’t there.')
      const commit = await resolveCommit(repo.rootPath, row.ref ?? repo.defaultBranch)
      if (existsSync(join(row.path, '.git'))) {
        const moved = await git(row.path, ['checkout', '--quiet', '--force', '--detach', commit])
        if (!moved.ok) throw new Error(`Couldn’t update the copy: ${moved.stderr}`)
        await git(row.path, ['clean', '-fdxq'])
      } else {
        await rm(row.path, { recursive: true, force: true })
        await mkdir(join(row.path, '..'), { recursive: true })
        const added = await git(repo.rootPath, ['worktree', 'add', '--detach', row.path, commit])
        // A failing post-checkout hook still leaves the worktree.
        if (!added.ok && !existsSync(join(row.path, '.git'))) {
          throw new Error(`Couldn’t make the copy: ${added.stderr}`)
        }
      }
      await db.write('updateChangeReference', {
        id: row.id,
        commit,
        error: null,
        fetchedAt: Date.now(),
      })
    } catch (error) {
      await db.write('updateChangeReference', { id: row.id, error: (error as Error).message })
    }
    notify()
  }

  /** Removes the copy's folder and its entry in the repository, keeping the reference itself. */
  async function dropCopy(row: ReferenceRow): Promise<void> {
    const repo = db.reads.getRepo(row.repoId)
    if (repo && existsSync(repo.rootPath)) {
      const removed = await git(repo.rootPath, [
        'worktree',
        'remove',
        '--force',
        '--force',
        row.path,
      ])
      if (!removed.ok) await rm(row.path, { recursive: true, force: true })
      await git(repo.rootPath, ['worktree', 'prune'])
    } else {
      await rm(row.path, { recursive: true, force: true })
    }
  }

  return {
    /** The folders a change's chats may read but not change: those whose copies exist. */
    folders(
      changeId: string,
    ): { repoId: string; path: string; repo: string; commit: string | null }[] {
      return db.reads
        .listChangeReferences()
        .filter((r) => r.changeId === changeId && r.commit !== null && existsSync(r.path))
        .map((r) => ({
          repoId: r.repoId,
          path: r.path,
          repo: db.reads.getRepo(r.repoId)?.name ?? 'unknown',
          commit: r.commit,
        }))
    },

    /**
     * Has a change read a repository. The reference is there at once; its copy is made after,
     * and `settled` says when. A repository it already reads, or has a workspace in, is refused.
     */
    async add(changeId: string, { repoId, ref }: { repoId: string; ref?: string }): Promise<void> {
      const repo = db.reads.getRepo(repoId)
      if (!repo) throw new ProtocolError('not_found', 'That repository no longer exists.')
      if (!db.reads.getChange(changeId)) {
        throw new ProtocolError('not_found', 'That change no longer exists.')
      }
      const live = db.reads.listChangeWorkspaces(changeId).filter((w) => w.archivedAt === null)
      if (live.some((w) => w.repoId === repoId)) {
        throw new ProtocolError(
          'invalid_input',
          `${repo.name} already has a workspace in this change, which can read it.`,
        )
      }
      const row = await db.write('addChangeReference', {
        id: crypto.randomUUID(),
        changeId,
        repoId,
        ref: ref ?? null,
        path: pathFor(changeId, repoId, repo.name),
      })
      if (!row) {
        throw new ProtocolError('invalid_input', `This change already reads ${repo.name}.`)
      }
      track(changeId, materialize(row))
    },

    /** Moves a copy to the latest commit of its branch or tag, or to another one. */
    async update(changeId: string, referenceId: string, ref?: string | null): Promise<void> {
      const row = db.reads.getChangeReference(referenceId)
      if (!row || row.changeId !== changeId) {
        throw new ProtocolError('not_found', 'That repository isn’t read by this change.')
      }
      const next =
        ref === undefined ? row : await db.write('updateChangeReference', { id: row.id, ref: ref })
      if (next) track(changeId, materialize(next))
    },

    /** Stops a change reading a repository, and deletes its copy. */
    async remove(changeId: string, referenceId: string): Promise<void> {
      const row = db.reads.getChangeReference(referenceId)
      if (!row || row.changeId !== changeId) {
        throw new ProtocolError('not_found', 'That repository isn’t read by this change.')
      }
      await this.settled(changeId)
      await dropCopy(row)
      await db.write('deleteChangeReference', { id: row.id })
    },

    /** Deletes the copies of every repository a change reads (it's archived); the list stays. */
    async release(changeId: string): Promise<void> {
      await this.settled(changeId)
      for (const row of db.reads.listChangeReferences()) {
        if (row.changeId !== changeId) continue
        await dropCopy(row)
        await db.write('updateChangeReference', { id: row.id, commit: null, fetchedAt: null })
      }
    },

    /** Makes the copies a change has the list of but not the files (it's restored). */
    async restore(changeId: string): Promise<void> {
      for (const row of db.reads.listChangeReferences()) {
        if (row.changeId === changeId && row.commit === null) track(changeId, materialize(row))
      }
    },

    /** Deletes the copies of every repository that's being removed from the app. */
    async removeForRepo(repoId: string): Promise<void> {
      for (const row of db.reads.listChangeReferences()) {
        if (row.repoId !== repoId) continue
        await this.settled(row.changeId)
        await dropCopy(row)
        await db.write('deleteChangeReference', { id: row.id })
      }
    },

    /** Resolves once the copies being made for a change have been made, or have failed. */
    async settled(changeId: string): Promise<void> {
      await Promise.all([...(pending.get(changeId) ?? [])])
    },
  }
}

export type ReferenceService = ReturnType<typeof createReferenceService>
