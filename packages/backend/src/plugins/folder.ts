import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { refused } from './refused.ts'
import { MAX_FILES, MAX_UNPACKED_BYTES, type PackageFile } from './tarball.ts'

/**
 * Reads an unpacked package from a folder on this Mac, for developing one. The
 * same limits hold as for a download. `node_modules` and names beginning with a dot are left
 * out.
 */
export async function readFolder(root: string): Promise<PackageFile[]> {
  const files: PackageFile[] = []
  let size = 0
  async function walk(within: string): Promise<void> {
    const entries = await readdir(join(root, within), { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const path = within ? `${within}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        await walk(path)
        continue
      }
      if (!entry.isFile()) {
        throw refused(`The folder has something that isn’t a plain file: ${JSON.stringify(path)}`)
      }
      // Asked before it's read: a huge file is never loaded.
      size += (await lstat(join(root, path))).size
      if (size > MAX_UNPACKED_BYTES) throw refused('The folder is too large.')
      const data = await readFile(join(root, path))
      if (files.push({ path, data }) > MAX_FILES) throw refused('The folder has too many files.')
    }
  }
  await walk('').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      throw refused(`There’s no folder to read at ${root}.`)
    }
    throw error
  })
  return files
}
