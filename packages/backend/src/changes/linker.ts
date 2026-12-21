import { z } from 'zod'
import type { Database } from '../db/index.ts'
import type { GitHubClient } from '../github/client.ts'
import { applyBlock, type LinkedPull, removeBlock, renderBlock } from './link-block.ts'

const Pull = z.object({ body: z.string().nullable() })

/**
 * Keeps the block in each pull request of a change current, through GitHub's API: when a pull
 * request of the change opens, closes or merges, the others' descriptions say so. Only the
 * block is written; a description edited by hand keeps its text. Failures are logged, never
 * thrown: linking is a courtesy, and the pull requests stand without it.
 */
export function createChangeLinker({
  db,
  api,
  log = (message) => console.error(message),
}: {
  db: Database
  api: Pick<GitHubClient, 'rest'>
  log?: (message: string) => void
}) {
  /** What was last written for each change, so nothing is asked of GitHub twice for no reason. */
  const written = new Map<string, string>()

  async function sync(changeId: string): Promise<void> {
    const change = db.reads.getChange(changeId)
    if (!change) return
    const live = db.reads.listChangeWorkspaces(changeId).filter((w) => w.archivedAt === null)
    const entries = live.flatMap((w) => {
      const repo = db.reads.getRepo(w.repoId)?.name ?? 'repository'
      const pull = db.reads
        .listPullRequests(w.id)
        .find((p) => p.state === 'open' || p.state === 'merged')
      return pull?.state
        ? [
            {
              w,
              repo,
              githubRepo: pull.githubRepo,
              pull: { repo, number: pull.number, url: pull.url, state: pull.state } as LinkedPull,
            },
          ]
        : []
    })
    // A change of one pull request has nothing to link, and nothing of ours to take out.
    if (entries.length < 2 && !written.has(changeId)) return
    const signature = JSON.stringify(entries.map((e) => [e.pull.url, e.pull.state]))
    if (written.get(changeId) === signature) return
    written.set(changeId, signature)
    const title = change.title ?? live[0]?.name ?? 'this change'
    // Each after the one it is released after.
    const order: string[] = []
    const place = (e: (typeof entries)[number], seen: Set<string>) => {
      if (order.includes(e.repo) || seen.has(e.w.id)) return
      const before = entries.find((o) => o.w.id === e.w.dependsOn)
      if (before) place(before, new Set([...seen, e.w.id]))
      if (!order.includes(e.repo)) order.push(e.repo)
    }
    for (const e of entries) place(e, new Set())
    for (const entry of entries) {
      const path = `/repos/${entry.githubRepo}/pulls/${entry.pull.number}`
      try {
        const { data } = await api.rest('GET', path, { schema: Pull })
        const body = data.body ?? ''
        const next =
          entries.length < 2
            ? removeBlock(body, changeId)
            : applyBlock(
                body,
                changeId,
                renderBlock(
                  changeId,
                  title ?? 'this change',
                  entries.map((e) => e.pull),
                  entry.pull,
                  order,
                ),
              )
        if (next !== body) await api.rest('PATCH', path, { body: { body: next } })
      } catch (error) {
        written.delete(changeId)
        log(`[changes] couldn’t link ${entry.githubRepo}#${entry.pull.number}: ${String(error)}`)
      }
    }
  }

  /** Every change that has pull requests, as when a link changes and which is not said. */
  async function syncAll(): Promise<void> {
    for (const change of db.reads.listChanges({})) await sync(change.id)
  }

  return { sync, syncAll }
}
