import { randomUUID } from 'node:crypto'
import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

/**
 * Files extensions put into a workspace, under `.context/ext/<id>/`, which git
 * ignores. A path stays inside that folder, whatever links an agent may have left there.
 */

export const MAX_CONTEXT_FILE = 5 * 1024 * 1024

/** A file's path within the extension's folder. */
export const ContextPath = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (path) =>
      !/[\\\0\n\r]/.test(path) &&
      path.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
    { message: 'must be a path inside the extension’s folder' },
  )

export const ContextFile = z.object({
  path: ContextPath,
  contents: z.string().max(MAX_CONTEXT_FILE),
})
export type ContextFile = z.infer<typeof ContextFile>

/** An extension's folder, from a workspace's: readable, and no two alike. */
export function contextDirectory(name: string, id: string): string {
  const readable = name
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 60)
  return `.context/ext/${readable || 'extension'}-${id.slice(0, 6)}`
}

const refused = (path: string) =>
  new Error(`${path} can’t be written: something other than a folder or file is in the way.`)

/**
 * Writes `directory/path` under a workspace's folder, which must exist. Returns that path, from
 * the workspace's folder.
 */
export async function writeContextFile(
  workspace: string,
  directory: string,
  path: string,
  contents: string,
): Promise<string> {
  const relative = `${directory}/${ContextPath.parse(path)}`
  const parts = relative.split('/')
  const file = parts.pop() as string
  let folder = workspace
  for (const part of parts) {
    folder = join(folder, part)
    await mkdir(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    // A link would lead elsewhere.
    if (!(await lstat(folder)).isDirectory()) throw refused(relative)
  }
  const target = join(folder, file)
  if ((await lstat(target).catch(() => undefined))?.isDirectory()) throw refused(relative)
  // Renamed over what's there, so a link in its place is replaced and not followed.
  const temporary = join(folder, `.${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, contents, { flag: 'wx' })
    await rename(temporary, target)
  } finally {
    await rm(temporary, { force: true })
  }
  return relative
}
