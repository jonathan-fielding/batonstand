import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { InstalledPlugin, NpmName } from '@batonstand/protocol'
import semver from 'semver'
import { z } from 'zod'

/** `plugins/plugins.lock.json`: what's installed, exactly. */

const Entry = InstalledPlugin.extend({
  name: NpmName,
  // It names a folder.
  version: z.string().refine((version) => semver.valid(version) === version),
  integrity: z.string(),
  // Lockfiles from before folders could be loaded don't say.
  folder: InstalledPlugin.shape.folder.default(null),
  installedAt: z.number(),
})
export type LockEntry = z.infer<typeof Entry>

const Lockfile = z.object({
  version: z.literal(1),
  /** When the registry was last asked about updates. */
  checkedAt: z.number().nullable(),
  plugins: z.array(Entry),
})
export type Lockfile = z.infer<typeof Lockfile>

export function createLockfile(dir: string) {
  const path = join(dir, 'plugins.lock.json')
  return {
    async read(): Promise<Lockfile> {
      const empty: Lockfile = { version: 1, checkedAt: null, plugins: [] }
      let text: string
      try {
        text = await readFile(path, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty
        throw error
      }
      try {
        return Lockfile.parse(JSON.parse(text))
      } catch (error) {
        // Kept to be looked at: nothing in it is trusted.
        console.warn('[plugins] the lockfile can’t be read; set aside as .bad:', error)
        await rename(path, `${path}.bad`)
        return empty
      }
    },
    async write(lockfile: Lockfile): Promise<void> {
      await mkdir(dir, { recursive: true })
      // All or nothing: a half-written lockfile would lose what's installed.
      await writeFile(`${path}.new`, `${JSON.stringify(lockfile, null, 2)}\n`)
      await rename(`${path}.new`, path)
    },
  }
}
