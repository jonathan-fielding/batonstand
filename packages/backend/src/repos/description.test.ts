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
const github = (description: string | null | Error, homepage: string | null = null) => {
  const asked: string[] = []
  const rest = async (_method: string, path: string) => {
    asked.push(path)
    if (description instanceof Error) throw description
    return { data: { description, homepage } }
  }
  return { asked, rest: rest as unknown as GitHubClient['rest'] }
}

describe('describing a repository', () => {
  it('takes the description GitHub has for a repository on it', async () => {
    packageJson({ description: 'From the package.' })
    const api = github('  What it\nis.  ')
    expect(
      await describeRepository({ rootPath: dir, remoteUrl: 'git@github.com:acme/atlas.git' }, api),
    ).toEqual({ description: { text: 'What it is.', source: 'github' }, homepage: null })
    expect(api.asked).toEqual(['/repos/acme/atlas'])
  })

  it('falls back to the package.json when GitHub has none, fails or isn’t signed in', async () => {
    packageJson({ name: 'atlas', description: 'From the package.' })
    const repo = { rootPath: dir, remoteUrl: 'https://github.com/acme/atlas' }
    const expected = {
      description: { text: 'From the package.', source: 'package.json' },
      homepage: null,
    }
    expect(await describeRepository(repo, github(null))).toEqual(expected)
    expect(await describeRepository(repo, github(new Error('offline')))).toEqual(expected)
    expect(await describeRepository(repo, undefined)).toEqual(expected)
  })

  it('asks GitHub nothing for a repository that isn’t on it', async () => {
    packageJson({ description: 'From the package.' })
    const api = github('Never read.')
    expect(
      await describeRepository({ rootPath: dir, remoteUrl: 'https://gitlab.com/acme/atlas' }, api),
    ).toEqual({
      description: { text: 'From the package.', source: 'package.json' },
      homepage: null,
    })
    expect(
      (await describeRepository({ rootPath: dir, remoteUrl: null }, api)).description,
    ).not.toBeNull()
    expect(api.asked).toEqual([])
  })

  it('has none without a description, or with a package.json that can’t be read', async () => {
    const repo = { rootPath: dir, remoteUrl: null }
    const none = { description: null, homepage: null }
    expect(await describeRepository(repo)).toEqual(none)
    packageJson({ name: 'atlas' })
    expect(await describeRepository(repo)).toEqual(none)
    packageJson({ description: '   ' })
    expect(await describeRepository(repo)).toEqual(none)
    packageJson({ description: 12 })
    expect(await describeRepository(repo)).toEqual(none)
    packageJson('{ not json')
    expect(await describeRepository(repo)).toEqual(none)
  })

  it('keeps it to a line of a sensible length', async () => {
    packageJson({ description: `${'word '.repeat(200)}` })
    const found = await describeRepository({ rootPath: dir, remoteUrl: null })
    expect(found.description?.text.length).toBeLessThanOrEqual(300)
    expect(found.description?.text.endsWith('…')).toBe(true)
  })

  it('gives the website GitHub lists, or the package.json’s, as a web address', async () => {
    const repo = { rootPath: dir, remoteUrl: 'https://github.com/acme/atlas' }
    expect((await describeRepository(repo, github('About.', 'atlas.example.com'))).homepage).toBe(
      'https://atlas.example.com/',
    )
    packageJson({ homepage: 'https://docs.example.com/atlas' })
    expect(await describeRepository(repo, github(null, ''))).toEqual({
      description: null,
      homepage: 'https://docs.example.com/atlas',
    })
    // Only web addresses are linked.
    expect((await describeRepository(repo, github('About.', 'javascript:alert(1)'))).homepage).toBe(
      'https://docs.example.com/atlas',
    )
    packageJson({})
    expect((await describeRepository(repo, github('About.', 'javascript:alert(1)'))).homepage).toBe(
      null,
    )
  })
})
