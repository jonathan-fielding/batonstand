import { Worker } from 'node:worker_threads'
import type { FoundFile } from '@batonstand/protocol'
import { parseListing, type RawListing, rankFiles } from './rank.ts'

export type RankerRequest =
  | { kind: 'list'; workspaceId: string; listing: RawListing }
  | { kind: 'rank'; id: number; workspaceId: string; query: string; filesOnly: boolean }

export type RankerResponse = { id: number } & ({ files: FoundFile[] } | { error: string })

/** Ranks a workspace's paths against a query. */
export interface Ranker {
  rank(
    workspaceId: string,
    listing: RawListing,
    query: string,
    filesOnly: boolean,
  ): Promise<FoundFile[]>
}

/** Ranks on this thread: for tests of what's ranked. */
export const localRanker: Ranker = {
  async rank(_workspaceId, listing, query, filesOnly) {
    const { files, paths } = parseListing(listing)
    return rankFiles(filesOnly ? files : paths, query)
  },
}

/**
 * Ranks in a worker thread, started when first needed and again if it dies. Each workspace's
 * listing is sent once, when it changes.
 */
export function workerRanker(workerPath: string | URL): Ranker {
  let worker: Worker | undefined
  /** The listing the worker holds for each workspace. */
  const held = new Map<string, RawListing>()
  const waiting = new Map<
    number,
    { resolve: (files: FoundFile[]) => void; reject: (error: Error) => void }
  >()
  let ids = 0

  const start = () => {
    const started = new Worker(workerPath)
    const stopped = (error: Error) => {
      if (worker !== started) return
      worker = undefined
      held.clear()
      for (const { reject } of waiting.values()) reject(error)
      waiting.clear()
    }
    started.on('message', (response: RankerResponse) => {
      const entry = waiting.get(response.id)
      waiting.delete(response.id)
      if ('files' in response) entry?.resolve(response.files)
      else entry?.reject(new Error(response.error))
    })
    started.on('error', stopped)
    started.on('exit', () => stopped(new Error('The file search stopped')))
    // It doesn't keep the process running.
    started.unref()
    return started
  }

  return {
    rank(workspaceId, listing, query, filesOnly) {
      worker ??= start()
      const send = (request: RankerRequest) => worker?.postMessage(request)
      if (held.get(workspaceId) !== listing) {
        held.set(workspaceId, listing)
        send({ kind: 'list', workspaceId, listing })
      }
      const id = ++ids
      return new Promise<FoundFile[]>((resolve, reject) => {
        waiting.set(id, { resolve, reject })
        send({ kind: 'rank', id, workspaceId, query, filesOnly })
      })
    },
  }
}
