import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GitHubClient } from '../github/client.ts'
import { describeRepository } from './description.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'baton-describe-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const packageJson = (value: unknown) =>
  writeFileSync(
    join(dir, 'package.json'),
    typeof value === 'string' ? value : JSON.stringify(value),
  )
/** A GitHub that answers with `description`, and records what it was asked. */
const github = (description: string | null | Error) => {
  const asked: string[] = []
  const rest = async (_method: string, path: string) => {
    asked.push(path)
    if (description instanceof Error) throw description
    return { data: { description } }
  }
  return { asked, rest: rest as unknown as GitHubClient['rest'] }
}

describe('describing a repository', () => {
  it('takes the description GitHub has for a repository on it', async () => {
    packageJson({ description: 'From the package.' })
    const api = github('  What it\nis.  ')
    expect(
      await describeRepository({ rootPath: dir, remoteUrl: 'git@github.com:acme/atlas.git' }, api),
    ).toEqual({ description: 'What it is.', source: 'github' })
    expect(api.asked).toEqual(['/repos/acme/atlas'])
  })

  it('falls back to the package.json when GitHub has none, fails or isn’t signed in', async () => {
    packageJson({ name: 'atlas', description: 'From the package.' })
    const repo = { rootPath: dir, remoteUrl: 'https://github.com/acme/atlas' }
    const expected = { description: 'From the package.', source: 'package.json' }
    expect(await describeRepository(repo, github(null))).toEqual(expected)
    expect(await describeRepository(repo, github(new Error('offline')))).toEqual(expected)
    expect(await describeRepository(repo, undefined)).toEqual(expected)
  })

  it('asks GitHub nothing for a repository that isn’t on it', async () => {
    packageJson({ description: 'From the package.' })
    const api = github('Never read.')
    expect(
      await describeRepository({ rootPath: dir, remoteUrl: 'https://gitlab.com/acme/atlas' }, api),
    ).toEqual({ description: 'From the package.', source: 'package.json' })
    expect(await describeRepository({ rootPath: dir, remoteUrl: null }, api)).not.toBeNull()
    expect(api.asked).toEqual([])
  })

  it('has none without a description, or with a package.json that can’t be read', async () => {
    const repo = { rootPath: dir, remoteUrl: null }
    expect(await describeRepository(repo)).toBeNull()
    packageJson({ name: 'atlas' })
    expect(await describeRepository(repo)).toBeNull()
    packageJson({ description: '   ' })
    expect(await describeRepository(repo)).toBeNull()
    packageJson({ description: 12 })
    expect(await describeRepository(repo)).toBeNull()
    packageJson('{ not json')
    expect(await describeRepository(repo)).toBeNull()
  })

  it('keeps it to a line of a sensible length', async () => {
    packageJson({ description: `${'word '.repeat(200)}` })
    const found = await describeRepository({ rootPath: dir, remoteUrl: null })
    expect(found?.description.length).toBeLessThanOrEqual(300)
    expect(found?.description.endsWith('…')).toBe(true)
  })
})
