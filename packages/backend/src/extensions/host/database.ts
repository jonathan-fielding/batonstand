import type { DatabaseSync } from 'node:sqlite'
import type { TableDeclaration } from '@batonstand/protocol'

/**
 * An extension's own database file. One that declares its tables gets a connection kept to
 * them: the app makes each table, and nothing else about the file can be read or changed
 * through it. This guards the connection only. Code that opens the file for itself isn't
 * stopped; it reaches nothing but the extension's own data.
 */

export interface DatabaseOptions {
  restrictTables: boolean
  /** The declared tables it was granted. */
  tables: readonly TableDeclaration[]
}

/** Methods that would lift the limits, or change what's behind them. */
const WITHHELD = [
  'setAuthorizer',
  'open',
  'applyChangeset',
  'createSession',
  'deserialize',
  'enableDefensive',
  'enableLoadExtension',
  'loadExtension',
] as const

const quoted = (name: string) => `"${name}"`

function createStatement({ name, columns, primaryKey = [] }: TableDeclaration): string {
  const parts = columns.map((column) => `${quoted(column.name)} ${column.type.toUpperCase()}`)
  if (primaryKey.length > 0) parts.push(`PRIMARY KEY (${primaryKey.map(quoted).join(', ')})`)
  return `CREATE TABLE IF NOT EXISTS ${quoted(name)} (${parts.join(', ')})`
}

export function createDatabase(path: string, { restrictTables, tables }: DatabaseOptions) {
  let opened: Promise<DatabaseSync> | undefined
  /** Puts the limits back after the app has done its own work on the connection. */
  let limit: (db: DatabaseSync) => void = () => {}
  let setAuthorizer: DatabaseSync['setAuthorizer'] | undefined

  function open(): Promise<DatabaseSync> {
    opened ??= import('node:sqlite').then(({ DatabaseSync, constants }) => {
      const db = new DatabaseSync(path)
      if (!restrictTables) return db
      const own = new Set(tables.map((table) => table.name))
      const anyTime = new Set<number>([
        constants.SQLITE_SELECT,
        constants.SQLITE_FUNCTION,
        constants.SQLITE_RECURSIVE,
        constants.SQLITE_TRANSACTION,
        constants.SQLITE_SAVEPOINT,
      ])
      const onTables = new Set<number>([
        constants.SQLITE_READ,
        constants.SQLITE_INSERT,
        constants.SQLITE_UPDATE,
        constants.SQLITE_DELETE,
      ])
      setAuthorizer = db.setAuthorizer.bind(db)
      limit = () =>
        setAuthorizer?.((action, table) =>
          anyTime.has(action) || (onTables.has(action) && table !== null && own.has(table))
            ? constants.SQLITE_OK
            : constants.SQLITE_DENY,
        )
      limit(db)
      for (const method of WITHHELD) {
        Object.defineProperty(db, method, {
          value: () => {
            throw new Error(`${method} isn’t available on a database with declared tables.`)
          },
        })
      }
      return db
    })
    return opened
  }

  async function createTable(name: string): Promise<void> {
    const table = tables.find((one) => one.name === name)
    if (!table) {
      throw new Error(`${name} isn’t a table this extension declared and was allowed.`)
    }
    const db = await open()
    // Nothing of the extension's runs until the limits are back: this is all at once.
    setAuthorizer?.(null)
    try {
      db.exec(createStatement(table))
      const there = db.prepare(`PRAGMA table_info(${quoted(name)})`).all() as { name: string }[]
      const missing = table.columns.filter((c) => !there.some((one) => one.name === c.name))
      if (missing.length > 0) {
        throw new Error(
          `${name} is there already without ${missing.map((c) => c.name).join(', ')}.`,
        )
      }
    } finally {
      limit(db)
    }
  }

  return { open, createTable }
}
