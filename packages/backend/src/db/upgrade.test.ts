import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDatabase } from './index.ts'

/**
 * An upgrade checked on a copy of a real profile's database: set BATON_UPGRADE_DB to a copy
 * (made with `sqlite3 <db> ".backup <copy>"`, so the original is only read). Without it this
 * is skipped. Only counts are checked, and the copy used here is deleted.
 */
const copy = process.env.BATON_UPGRADE_DB

describe.skipIf(!copy)('upgrading a populated database', () => {
  it('puts every workspace in a change of one, and keeps its chats', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'baton-upgrade-'))
    const path = join(dir, 'upgraded.db')
    copyFileSync(copy ?? '', path)
    try {
      const db = await openDatabase({
        path,
        migrationsFolder: join(import.meta.dirname, '../../drizzle'),
        workerPath: new URL('./worker.ts', import.meta.url),
      })
      const all = [...db.reads.listWorkspaces(), ...db.reads.listArchivedWorkspaces()]
      expect(all.length).toBeGreaterThan(0)
      for (const workspace of all) {
        const change = db.reads.getChange(workspace.changeId)
        expect(change, 'a change for every workspace').toBeDefined()
        expect(db.reads.listChangeWorkspaces(workspace.changeId).length).toBe(1)
      }
      // Its chats are still its own.
      for (const workspace of all) {
        for (const session of db.reads.listSessions(workspace.id)) {
          expect(session.workspaceId).toBe(workspace.id)
        }
      }
      await db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)
})
