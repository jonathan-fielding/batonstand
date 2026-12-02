import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { type CommandOutput, MAX_PREVIEW_BYTES, ProtocolError } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { insideWorkspace } from './inside.ts'

type Image = NonNullable<CommandOutput<'files.image'>['image']>

const TYPES: Record<string, Image['type']> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

/**
 * Reads a picture an agent's message shows. Only one inside the workspace: the message is the
 * agent's to write, so it mustn't be a way to show what's elsewhere on the Mac.
 */
export function createImageReader(db: Database) {
  return async function image(
    workspaceId: string,
    path: string,
  ): Promise<CommandOutput<'files.image'>> {
    if (!TYPES[extname(path).toLowerCase()]) return { image: null }
    // Missing, or outside: nothing to show either way.
    const file = await insideWorkspace(db, workspaceId, path).then(
      ({ real }) => real,
      (error) => {
        if (error instanceof ProtocolError) return null
        throw error
      },
    )
    // What a link leads to must be a picture too.
    const type = file && TYPES[extname(file).toLowerCase()]
    if (!file || !type) return { image: null }
    const info = await stat(file)
    if (!info.isFile() || info.size > MAX_PREVIEW_BYTES) return { image: null }
    return { image: { type, data: (await readFile(file)).toString('base64') } }
  }
}
