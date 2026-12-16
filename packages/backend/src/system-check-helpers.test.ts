import { mkdirSync, writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { fixtureDir } from './git/test-repos.ts'
import { claudeSignedIn, repoHealth, setupSuggestion, suggestFolders } from './system-check.ts'

const dir = fixtureDir()
afterAll(() => dir.cleanup())
const never = async () => false

describe('claudeSignedIn', () => {
  it('counts an API key from Settings or the shell', async () => {
    const home = dir.path('home-a')
    mkdirSync(home)
    expect(await claudeSignedIn({ env: {}, home, hasSettingsKey: true, keychain: never })).toBe(
      true,
    )
    expect(
      await claudeSignedIn({
        env: { ANTHROPIC_API_KEY: 'x' },
        home,
        hasSettingsKey: false,
        keychain: never,
      }),
    ).toBe(true)
  })

  it('finds Claude Code’s own login, in its config or the keychain', async () => {
    const home = dir.path('home-b')
    mkdirSync(home)
    expect(await claudeSignedIn({ env: {}, home, hasSettingsKey: false, keychain: never })).toBe(
      false,
    )
    expect(
      await claudeSignedIn({ env: {}, home, hasSettingsKey: false, keychain: async () => true }),
    ).toBe(true)
    writeFileSync(`${home}/.claude.json`, JSON.stringify({ oauthAccount: { id: 1 } }))
    expect(await claudeSignedIn({ env: {}, home, hasSettingsKey: false, keychain: never })).toBe(
      true,
    )
  })
})

describe('suggestFolders', () => {
  it('lists repositories under the usual folders, less those added', () => {
    const home = dir.path('home-c')
    for (const name of ['one', 'two'])
      mkdirSync(`${home}/Projects/${name}/.git`, { recursive: true })
    mkdirSync(`${home}/Projects/plain`, { recursive: true })
    const names = suggestFolders(home, [`${home}/Projects/two`]).map((folder) => folder.name)
    expect(names).toEqual(['one'])
  })
})

describe('setup and health', () => {
  it('suggests an install from the lockfile', () => {
    const root = dir.path('app')
    mkdirSync(root)
    expect(setupSuggestion(root)).toBeNull()
    writeFileSync(`${root}/pnpm-lock.yaml`, '')
    expect(setupSuggestion(root)).toBe('pnpm install')
  })

  it('reports a folder with no commits, and no suggestion once a script is set', async () => {
    const root = dir.path('app')
    expect(await repoHealth(root, null)).toMatchObject({ hasCommits: false, hasRemote: false })
    expect((await repoHealth(root, 'make')).setupSuggestion).toBeNull()
  })
})
