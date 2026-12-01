import { Worker } from 'node:worker_threads'
import type { WriteArgs, WriteOpName, WriteResult } from './writes.ts'

export type WriterRequest =
  | { kind: 'write'; id: number; op: string; args: unknown }
  | { kind: 'close' }

export type WriterResponse =
  | { kind: 'ready' }
  | { kind: 'result'; id: number; ok: true; value: unknown }
  | { kind: 'result'; id: number; ok: false; error: { message: string; code?: string | undefined } }

/** A write that SQLite rejected. `code` is SQLite's, such as `SQLITE_CONSTRAINT_FOREIGNKEY`. */
export class DatabaseWriteError extends Error {
  readonly code: string | undefined

  constructor(message: string, code?: string) {
    super(message)
    this.name = 'DatabaseWriteError'
    this.code = code
  }
}

export interface Writer {
  write<N extends WriteOpName>(op: N, args: WriteArgs<N>): Promise<WriteResult<N>>
  close(): Promise<void>
}

export interface StartWriterOptions {
  /** The built worker entry (`db-worker.js`), or `worker.ts` when running from source. */
  workerPath: string | URL
  path: string
  /** The worker died without `close()`. The backend treats this as fatal. */
  onUnexpectedExit?(error: Error): void
}

/** Starts the writer thread and resolves once its connection is open. */
export function startWriter({
  workerPath,
  path,
  onUnexpectedExit,
}: StartWriterOptions): Promise<Writer> {
  const worker = new Worker(workerPath, { workerData: { path } })
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  let nextId = 0
  let closing = false
  let dead: Error | undefined

  const failAll = (error: Error) => {
    dead = error
    for (const request of pending.values()) request.reject(error)
    pending.clear()
  }

  return new Promise((resolve, reject) => {
    const onStartupError = (error: Error) => reject(error)
    worker.once('error', onStartupError)

    worker.on('message', (message: WriterResponse) => {
      if (message.kind === 'ready') {
        worker.off('error', onStartupError)
        worker.on('error', (error) => {
          failAll(error)
          if (!closing) onUnexpectedExit?.(error)
        })
        resolve(writer)
        return
      }
      const request = pending.get(message.id)
      if (!request) return
      pending.delete(message.id)
      if (message.ok) request.resolve(message.value)
      else request.reject(new DatabaseWriteError(message.error.message, message.error.code))
    })

    worker.on('exit', (code) => {
      const error = new Error(`Database writer exited with code ${code}`)
      failAll(error)
      if (!closing) {
        reject(error)
        onUnexpectedExit?.(error)
      }
    })

    const writer: Writer = {
      write(op, args) {
        if (dead) return Promise.reject(dead)
        const id = nextId++
        return new Promise((resolve, reject) => {
          pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
          worker.postMessage({ kind: 'write', id, op, args } satisfies WriterRequest)
        })
      },
      async close() {
        if (closing) return
        closing = true
        const exited = new Promise<void>((resolve) => worker.once('exit', () => resolve()))
        worker.postMessage({ kind: 'close' } satisfies WriterRequest)
        await exited
      },
    }
  })
}
