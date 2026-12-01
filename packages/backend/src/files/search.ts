import type { FoundFile } from '@batonstand/protocol'
import { ProtocolError } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { git } from '../git/git.ts'
import { type Checkout, checkoutsOf, inWorkspace } from '../workspaces/checkouts.ts'
import type { RawListing } from './rank.ts'
import { localRanker, type Ranker } from './ranker.ts'

/** Finding a workspace's files and folders by name: quick open and `@` mentions. */

/** One listing serves the keystrokes of a search. */
const FRESH_MS = 3000
/**
 * A listing longer than this takes long enough to make that typing doesn't wait for a new one:
 * the last is searched while it's made.
 */
const LARGE_LISTING = 500_000

export function createFileSearch(db: Database, ranker: Ranker = localRanker) {
  const lists = new Map<string, { at: number; listing: Promise<RawListing>; last?: RawListing }>()

  /** Tracked and untracked files, not ignored ones, and those gone from disk. */
  const list = async (cwd: string): Promise<RawListing> => {
    const run = (args: string[]) => git(cwd, ['ls-files', '-z', ...args], { raw: true })
    const [all, deleted] = await Promise.all([
      run(['--cached', '--others', '--exclude-standard', '--deduplicate']),
      run(['--deleted']),
    ])
    if (!all.ok) throw new ProtocolError('not_found', 'The workspace’s files can’t be listed.')
    return { all: all.stdout, deleted: deleted.stdout }
  }

  /** The files of each checkout, under the checkout's folder. */
  const listAll = async (checkouts: Pick<Checkout, 'folder' | 'path'>[]): Promise<RawListing> => {
    const found = await Promise.all(
      checkouts.map(async (checkout) => {
        const { all, deleted } = await list(checkout.path)
        if (!checkout.folder) return { all, deleted }
        const under = (listing: string) =>
          listing
            .split('\0')
            .filter(Boolean)
            .map((path) => `${inWorkspace(checkout, path)}\0`)
            .join('')
        return { all: under(all), deleted: under(deleted) }
      }),
    )
    return {
      all: found.map((listing) => listing.all).join(''),
      deleted: found.map((listing) => listing.deleted).join(''),
    }
  }

  /** The workspace's files, listed again if the last listing is old. */
  const listed = (
    workspaceId: string,
    checkouts: Pick<Checkout, 'folder' | 'path'>[],
  ): Promise<RawListing> => {
    const cached = lists.get(workspaceId)
    if (cached && Date.now() - cached.at <= FRESH_MS) {
      return cached.last ? Promise.resolve(cached.last) : cached.listing
    }
    const entry = { at: Date.now(), listing: listAll(checkouts), last: cached?.last }
    lists.set(workspaceId, entry)
    const previous = cached?.last
    const useful = previous !== undefined && previous.all.length > LARGE_LISTING
    entry.listing.then(
      (next) => {
        // Unchanged, it stays the same listing, which the ranker already holds.
        const same = previous?.all === next.all && previous.deleted === next.deleted
        entry.last = same ? previous : next
      },
      // A failure isn't worth remembering.
      () => lists.get(workspaceId) === entry && lists.delete(workspaceId),
    )
    if (useful) return Promise.resolve(previous)
    return entry.listing.then((next) =>
      previous?.all === next.all && previous.deleted === next.deleted ? previous : next,
    )
  }

  return async function search(
    workspaceId: string,
    query: string,
    { filesOnly = false }: { filesOnly?: boolean } = {},
  ): Promise<FoundFile[]> {
    const workspace = db.reads.getWorkspace(workspaceId)
    if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
    const listing = await listed(workspaceId, checkoutsOf(db, workspace))
    return ranker.rank(workspaceId, listing, query, filesOnly)
  }
}
