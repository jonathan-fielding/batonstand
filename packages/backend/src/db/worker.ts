// Entry point of the database writer thread. It owns the only write connection; the backend
// thread sends it write ops and reads through its own read-only connection.
import { parentPort, workerData } from 'node:worker_threads'
import { openConnection } from './connection.ts'
import type { WriterRequest, WriterResponse } from './writer.ts'
import { runWrite, type WriteOpName, writeOps } from './writes.ts'

if (!parentPort) throw new Error('The database writer must run in a worker thread')
const port = parentPort
const { path } = workerData as { path: string }
const connection = openConnection(path)

port.on('message', (message: WriterRequest) => {
  if (message.kind === 'close') {
    connection.close()
    port.close()
    return
  }
  const reply = (response: WriterResponse) => port.postMessage(response)
  if (!Object.hasOwn(writeOps, message.op)) {
    reply({
      kind: 'result',
      id: message.id,
      ok: false,
      error: { message: `Unknown write op: ${message.op}` },
    })
    return
  }
  try {
    const value = runWrite(connection.db, message.op as WriteOpName, message.args as never)
    reply({ kind: 'result', id: message.id, ok: true, value })
  } catch (error) {
    const { message: text, code } = error as { message?: string; code?: string }
    reply({
      kind: 'result',
      id: message.id,
      ok: false,
      error: { message: text ?? String(error), code },
    })
  }
})

port.postMessage({ kind: 'ready' } satisfies WriterResponse)
