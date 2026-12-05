import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { TableDeclaration } from '@batonstand/protocol'
import { afterAll, describe, expect, it } from 'vitest'
import { createDatabase } from './database.ts'

const root = mkdtempSync(join(tmpdir(), 'baton-database-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const daily: TableDeclaration = {
  name: 'daily',
  columns: [
    { name: 'day', type: 'text' },
    { name: 'count', type: 'integer' },
  ],
  primaryKey: ['day'],
}

let files = 0
function database(restrictTables = true, tables = [daily]) {
  const path = join(root, `${files++}.sqlite`)
  const before = new DatabaseSync(path)
  before.exec('CREATE TABLE other (secret TEXT)')
  before.close()
  return { path, ...createDatabase(path, { restrictTables, tables }) }
}

describe('an extension’s database', () => {
  it('lets one with declared tables make them and use them', async () => {
    const { open, createTable } = database()
    await createTable('daily')
    await createTable('daily')
    const db = await open()
    const add = db.prepare(
      'INSERT INTO daily VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET count = count + 1',
    )
    add.run('mon')
    add.run('mon')
    db.exec("BEGIN; DELETE FROM daily WHERE day = 'tue'; COMMIT")
    expect(db.prepare('SELECT count FROM daily').all()).toEqual([{ count: 2 }])
  })

  it.each([
    'SELECT * FROM other',
    'SELECT count(*) FROM other',
    "INSERT INTO other VALUES ('x')",
    'DELETE FROM other',
    'DROP TABLE daily',
    'CREATE TABLE more (a)',
    'ALTER TABLE daily ADD COLUMN more',
    'SELECT * FROM sqlite_master',
    'PRAGMA table_info(daily)',
    "ATTACH ':memory:' AS elsewhere",
  ])('refuses: %s', async (sql) => {
    const { open, createTable } = database()
    await createTable('daily')
    const db = await open()
    expect(() => db.exec(sql)).toThrow(/not authorized|prohibited/)
  })

  it('makes only what was declared and allowed', async () => {
    const { createTable, open } = database(true, [])
    await expect(createTable('daily')).rejects.toThrow(/declared/)
    const db = await open()
    expect(() => db.exec('CREATE TABLE daily (day)')).toThrow(/not authorized/)
  })

  it('doesn’t hand over what would lift the limits', async () => {
    const db = await database().open()
    expect(() => db.setAuthorizer(null)).toThrow(/isn’t available/)
    expect(() => db.open()).toThrow(/isn’t available/)
  })

  it('says when a table is there with fewer columns, and stays limited', async () => {
    const { createTable, open } = database(true, [
      { name: 'other', columns: [{ name: 'added', type: 'text' }] },
    ])
    await expect(createTable('other')).rejects.toThrow(/without added/)
    const db = await open()
    expect(() => db.exec('DROP TABLE other')).toThrow(/not authorized/)
  })

  it('leaves one that declares none as it was', async () => {
    const db = await database(false, []).open()
    db.exec('CREATE TABLE more (a)')
    expect(db.prepare('SELECT * FROM other').all()).toEqual([])
  })
})
