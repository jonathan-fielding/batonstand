import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import * as schema from './schema.ts'

export type Db = ReturnType<typeof drizzle<typeof schema>>

export interface Connection {
  db: Db
  sqlite: Database.Database
  close(): void
}

/**
 * Opens a connection with the settings every connection needs. WAL lets the reader on the
 * backend thread run while the writer worker writes.
 */
export function openConnection(path: string, { readonly = false } = {}): Connection {
  const sqlite = new Database(path, { readonly, fileMustExist: readonly })
  sqlite.pragma('busy_timeout = 5000')
  sqlite.pragma('foreign_keys = ON')
  if (!readonly) {
    sqlite.pragma('journal_mode = WAL')
    sqlite.pragma('synchronous = NORMAL')
  }
  return { db: drizzle(sqlite, { schema }), sqlite, close: () => sqlite.close() }
}
