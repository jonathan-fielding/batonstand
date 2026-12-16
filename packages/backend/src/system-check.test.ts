import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CLAUDE_EXECUTABLE_SETTING } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from './db/index.ts'
import { fixtureDir } from './git/test-repos.ts'
import { createCommandHandlers } from './handlers.ts'

const dir = fixtureDir()
let db: Database
let commands: ReturnType<typeof createCommandHandlers>

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../drizzle'),
    workerPath: new URL('./db/worker.ts', import.meta.url),
  })
  const secrets = {
    get: async () => undefined,
    set: async () => {},
    delete: async () => {},
    status: async () => 'unset' as const,
  }
  commands = createCommandHandlers({
    db,
    secrets,
    shellEnv: async () => ({ PATH: process.env.PATH ?? '' }),
  })
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

describe('system.check', () => {
  it('finds the Claude Code chosen in Settings and git', async () => {
    const fake = dir.path('claude')
    writeFileSync(fake, '#!/bin/sh\n')
    chmodSync(fake, 0o755)
    await db.write('setSetting', { key: CLAUDE_EXECUTABLE_SETTING, value: fake })
    const found = await commands['system.check']({})
    expect(found.claude).toMatchObject({ path: fake, problem: null })
    expect(found.git.version).toMatch(/^git version/)
  })

  it('says why a chosen Claude Code can’t be run', async () => {
    await db.write('setSetting', {
      key: CLAUDE_EXECUTABLE_SETTING,
      value: dir.path('missing'),
    })
    const found = await commands['system.check']({})
    expect(found.claude.path).toBeNull()
    expect(found.claude.problem).toContain('can’t be run')
  })

  it('saves a git name and email, and reports them', async () => {
    const home = dir.path('home')
    mkdirSync(home)
    const before = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL }
    process.env.HOME = home
    process.env.GIT_CONFIG_GLOBAL = join(home, '.gitconfig')
    try {
      expect((await commands['system.check']({})).git).toMatchObject({ name: null, email: null })
      await commands['system.setGitIdentity']({ name: 'Ada Lovelace', email: 'ada@example.com' })
      expect((await commands['system.check']({})).git).toMatchObject({
        name: 'Ada Lovelace',
        email: 'ada@example.com',
      })
    } finally {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
})
