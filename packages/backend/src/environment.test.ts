import { join } from 'node:path'
import { ENVIRONMENT_SETTING, repoEnvironmentSetting } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from './db/index.ts'
import { environmentFor } from './environment.ts'
import { fixtureDir } from './git/test-repos.ts'

const dir = fixtureDir()
let db: Database
beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../drizzle'),
    workerPath: new URL('./db/worker.ts', import.meta.url),
  })
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

describe('environmentFor', () => {
  it('is empty until something is set', () => {
    expect(environmentFor(db, 'none')).toEqual({})
  })

  it('gives everyone’s variables, and a repository’s own win', async () => {
    await db.write('setSetting', {
      key: ENVIRONMENT_SETTING,
      value: { SHARED: 'all', THEIRS: 'user' },
    })
    await db.write('setSetting', {
      key: repoEnvironmentSetting('repo-a'),
      value: { THEIRS: 'repo', ONLY_A: '1' },
    })
    expect(environmentFor(db, 'repo-a')).toEqual({ SHARED: 'all', THEIRS: 'repo', ONLY_A: '1' })
    expect(environmentFor(db, 'repo-b')).toEqual({ SHARED: 'all', THEIRS: 'user' })
  })

  it('leaves out names and values that can’t be used, and a stored value of another shape', async () => {
    await db.write('setSetting', {
      key: repoEnvironmentSetting('repo-c'),
      value: { OK: 'yes', 'bad name': 'x', BATONSTAND_PORT: '1', NUMBER: 3 },
    })
    expect(environmentFor(db, 'repo-c').OK).toBe('yes')
    expect(Object.keys(environmentFor(db, 'repo-c')).sort()).toEqual(['OK', 'SHARED', 'THEIRS'])
    await db.write('setSetting', { key: repoEnvironmentSetting('repo-d'), value: 'nonsense' })
    expect(environmentFor(db, 'repo-d')).toEqual({ SHARED: 'all', THEIRS: 'user' })
  })
})
