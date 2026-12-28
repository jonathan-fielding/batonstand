import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { githubRepo } from '../git/repository.ts'
import type { GitHubClient } from '../github/client.ts'

/** Where a repository's description came from. */
export type DescriptionSource = 'github' | 'package.json'

const MAX_LENGTH = 300

const GitHubRepo = z.object({
  description: z.string().nullable(),
  homepage: z.string().nullable().optional(),
})
const PackageJson = z.object({
  description: z.string().optional(),
  homepage: z.string().optional(),
})

/** One line, trimmed, and not endless; undefined when nothing is left. */
function tidy(text: string | null | undefined): string | undefined {
  const line = text?.replace(/\s+/g, ' ').trim()
  if (!line) return undefined
  return line.length > MAX_LENGTH ? `${line.slice(0, MAX_LENGTH - 1)}…` : line
}

/** A web address to link to; GitHub's field is free text, and may leave out the scheme. */
function web(text: string | null | undefined): string | undefined {
  const value = text?.trim()
  if (!value) return undefined
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

export interface RepositoryAbout {
  description: { text: string; source: DescriptionSource } | null
  /** The website the repository says it has. */
  homepage: string | null
}

/**
 * What a repository says it is: its description and website on GitHub, when its remote is there
 * and the user is signed in; else the package.json in its folder. Nothing is asked of GitHub for
 * a repository that isn't on it, and a failure of either source is no error: the other is
 * tried, and then there is nothing to say.
 */
export async function describeRepository(
  repo: { rootPath: string; remoteUrl: string | null },
  api?: Pick<GitHubClient, 'rest'>,
): Promise<RepositoryAbout> {
  const github = githubRepo(repo.remoteUrl)
  const online =
    github && api
      ? await api
          .rest('GET', `/repos/${github}`, { schema: GitHubRepo })
          .then(({ data }) => ({ text: tidy(data.description), homepage: web(data.homepage) }))
          .catch(() => undefined)
      : undefined
  const packaged =
    online?.text && online.homepage
      ? undefined
      : await readFile(join(repo.rootPath, 'package.json'), 'utf8')
          .then((text) => PackageJson.parse(JSON.parse(text)))
          .then((json) => ({ text: tidy(json.description), homepage: web(json.homepage) }))
          .catch(() => undefined)
  const text = online?.text
    ? { text: online.text, source: 'github' as const }
    : packaged?.text
      ? { text: packaged.text, source: 'package.json' as const }
      : null
  return { description: text, homepage: online?.homepage ?? packaged?.homepage ?? null }
}
