import { open } from 'node:fs/promises'
import { type CommandOutput, MAX_FILE_BYTES, ProtocolError } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { insideWorkspace } from './inside.ts'

/** Looks this far for a NUL byte to tell a binary file, as git does. */
const SNIFF_BYTES = 8000

/** Reads one of a workspace's files for the viewer: only what's really inside it. */
export function createFileReader(db: Database) {
  return async function read(
    workspaceId: string,
    path: string,
  ): Promise<CommandOutput<'files.read'>> {
    const { real: file } = await insideWorkspace(db, workspaceId, path)
    const handle = await open(file, 'r')
    try {
      const info = await handle.stat()
      if (!info.isFile()) throw new ProtocolError('invalid_input', `${path} isn’t a file.`)
      const buffer = Buffer.alloc(Math.min(info.size, MAX_FILE_BYTES))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      const bytes = buffer.subarray(0, bytesRead)
      const binary = bytes.subarray(0, SNIFF_BYTES).includes(0)
      return {
        text: binary ? '' : bytes.toString('utf8'),
        binary,
        truncated: !binary && info.size > bytesRead,
        size: info.size,
      }
    } finally {
      await handle.close()
    }
  }
}
