import type { FoundFile } from '@batonstand/protocol'
import fuzzysort from 'fuzzysort'

/** Ranking a workspace's paths against what was typed: quick open and `@`. */

export const MAX_FOUND = 50

/** The files, and the folders they're in, which end with `/`. */
export function withFolders(files: readonly string[]): string[] {
  const folders = new Set<string>()
  for (const file of files) {
    for (let slash = file.indexOf('/'); slash >= 0; slash = file.indexOf('/', slash + 1)) {
      folders.add(file.slice(0, slash + 1))
    }
  }
  return [...folders, ...files]
}

const depth = (path: string) => path.replace(/\/$/, '').split('/').length

/**
 * The best matches, best first. With nothing typed, what's nearest the top, folders first. A
 * match in the name itself beats one spread along the path, and a path typed in full comes
 * first.
 */
export function rankFiles(paths: readonly string[], query: string): FoundFile[] {
  if (!query) {
    const file = (path: string) => Number(!path.endsWith('/'))
    return paths
      .toSorted((a, b) => depth(a) - depth(b) || file(a) - file(b) || a.localeCompare(b))
      .slice(0, MAX_FOUND)
      .map((path) => ({ path, indices: [] }))
  }
  const matches = fuzzysort.go(query, paths, { limit: MAX_FOUND * 4 }).map((result) => {
    const path = result.target
    const nameAt = path.replace(/\/$/, '').lastIndexOf('/') + 1
    const inName = fuzzysort.single(query, path.slice(nameAt))
    const better = inName && inName.score >= result.score
    return {
      path,
      score: better ? inName.score + 1 : result.score,
      indices: better ? inName.indexes.map((i) => i + nameAt) : [...result.indexes],
    }
  })
  const wanted = query.toLowerCase()
  const exact = (path: string) => path.toLowerCase().replace(/\/$/, '') === wanted
  return matches
    .toSorted(
      (a, b) =>
        Number(exact(b.path)) - Number(exact(a.path)) ||
        b.score - a.score ||
        a.path.length - b.path.length,
    )
    .slice(0, MAX_FOUND)
    .map(({ path, indices }) => ({ path, indices: indices.toSorted((a, b) => a - b) }))
}

/** A workspace's paths as git listed them, NUL-separated. */
export interface RawListing {
  /** Tracked and untracked files, not ignored ones. */
  all: string
  /** Tracked files that are no longer on disk. */
  deleted: string
}

/** The paths to search: files alone, or with their folders. */
export function parseListing({ all, deleted }: RawListing) {
  const gone = new Set(deleted.split('\0'))
  const files = all.split('\0').filter((path) => path && !gone.has(path))
  return { files, paths: withFolders(files) }
}
