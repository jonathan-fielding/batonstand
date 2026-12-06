import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { openConnection } from './connection.ts'
import { runMigrations } from './migrate.ts'
import { createReads, type Reads } from './reads.ts'
import { startWriter, type Writer } from './writer.ts'

export interface Database {
  /** Synchronous queries on the backend thread's read-only connection. */
  reads: Reads
  /** Writes, run in a transaction on the writer thread. */
  write: Writer['write']
  close(): Promise<void>
}

export interface OpenDatabaseOptions {
  path: string
  migrationsFolder: string
  workerPath: string | URL
  onWriterExit?(error: Error): void
  /** Called after each write commits, with its operation's name and arguments (change notifications). */
  onWrite?(op: string, args: unknown): void
}

/** Migrates the database, then starts the writer thread and opens the read connection. */
export async function openDatabase(options: OpenDatabaseOptions): Promise<Database> {
  mkdirSync(dirname(options.path), { recursive: true })
  runMigrations(options.path, options.migrationsFolder)
  const writer = await startWriter({
    workerPath: options.workerPath,
    path: options.path,
    ...(options.onWriterExit ? { onUnexpectedExit: options.onWriterExit } : {}),
  })
  const reader = openConnection(options.path, { readonly: true })
  return {
    reads: createReads(reader.db),
    write: async (op, args) => {
      const result = await writer.write(op, args)
      options.onWrite?.(op, args)
      return result
    },
    async close() {
      reader.close()
      await writer.close()
    },
  }
}

export { openConnection } from './connection.ts'
export { runMigrations } from './migrate.ts'
export { DatabaseWriteError } from './writer.ts'
