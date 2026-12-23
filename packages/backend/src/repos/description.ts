import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { githubRepo } from '../git/repository.ts'
import type { GitHubClient } from '../github/client.ts'

/** Where a repository's description came from. */
export type DescriptionSource = 'github' | 'package.json'

const MAX_LENGTH = 300

const GitHubRepo = z.object({ description: z.string().nullable() })
const PackageJson = z.object({ description: z.string().optional() })

/** One line, trimmed, and not endless; undefined when nothing is left. */
function tidy(text: string | null | undefined): string | undefined {
  const line = text?.replace(/\s+/g, ' ').trim()
  if (!line) return undefined
  return line.length > MAX_LENGTH ? `${line.slice(0, MAX_LENGTH - 1)}…` : line
}

/**
 * What a repository says it is: its description on GitHub, when its remote is there and the user
 * is signed in; else the `description` of the package.json in its folder. Nothing is asked of
 * GitHub for a repository that isn't on it, and a failure of either source is no error: the
 * other is tried, and then there is no description.
 */
export async function describeRepository(
  repo: { rootPath: string; remoteUrl: string | null },
  api?: Pick<GitHubClient, 'rest'>,
): Promise<{ description: string; source: DescriptionSource } | null> {
  const github = githubRepo(repo.remoteUrl)
  if (github && api) {
    const found = await api
      .rest('GET', `/repos/${github}`, { schema: GitHubRepo })
      .then(({ data }) => tidy(data.description))
      .catch(() => undefined)
    if (found) return { description: found, source: 'github' }
  }
  const packaged = await readFile(join(repo.rootPath, 'package.json'), 'utf8')
    .then((text) => tidy(PackageJson.parse(JSON.parse(text)).description))
    .catch(() => undefined)
  return packaged ? { description: packaged, source: 'package.json' } : null
}
