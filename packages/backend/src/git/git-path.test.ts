import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { git, waitForTools } from './git.ts'
import { inspectRepository } from './repository.ts'
import { fixtureDir } from './test-repos.ts'

const dir = fixtureDir()
const path = process.env.PATH

afterEach(() => {
  process.env.PATH = path
  waitForTools(Promise.resolve())
})
afterAll(() => dir.cleanup())

describe('finding git', () => {
  it('waits until the search path is widened, then runs the git found there', async () => {
    const bin = dir.path('bin')
    mkdirSync(bin)
    const fake = dir.path('bin/git')
    writeFileSync(fake, '#!/bin/sh\necho "the git in Homebrew’s folder"\n')
    chmodSync(fake, 0o755)

    // As in an app opened from the Dock: git isn't on the PATH it was started with.
    process.env.PATH = dir.path('nowhere')
    waitForTools(
      new Promise((resolve) =>
        setTimeout(() => {
          process.env.PATH = bin
          resolve(undefined)
        }, 100),
      ),
    )
    const result = await git(dir.root, ['anything'])
    expect(result.stdout).toBe('the git in Homebrew’s folder')
  })

  it('reports git as unavailable (code -1) when nothing on the path is git', async () => {
    process.env.PATH = dir.path('nowhere')
    expect((await git(dir.root, ['status'])).code).toBe(-1)
  })

  it('says why git couldn’t be run when adding a repository', async () => {
    process.env.PATH = dir.path('nowhere')
    await expect(inspectRepository(dir.root)).rejects.toThrow(/Git couldn’t be run \(ENOENT/)
  })
})
