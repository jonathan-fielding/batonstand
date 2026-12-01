import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SettingValue } from '@batonstand/protocol'
import { z } from 'zod'

/**
 * What the app keeps for each extension: its settings, its key-value storage, which secrets it
 * has and which addresses it was allowed, in a folder of its own that goes when it's removed.
 */

const MAX_VALUE = 1024 * 1024
const MAX_TOTAL = 5 * 1024 * 1024

const State = z.object({
  settings: z.record(z.string(), SettingValue).default({}),
  /** Values as JSON text. */
  kv: z.record(z.string(), z.string()).default({}),
  /** The secrets it has stored, to be deleted with it. */
  secretKeys: z.array(z.string()).default([]),
  /** Origins the user has allowed it to connect to, besides those it was installed with. */
  addresses: z.array(z.string()).default([]),
})
export type ExtensionState = z.infer<typeof State>

export function createExtensionStore(dir: string) {
  const home = (id: string) => join(dir, id)
  const file = (id: string) => join(home(id), 'state.json')
  /** One change at a time to each extension's state. */
  const queues = new Map<string, Promise<unknown>>()
  const alone = <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const before = queues.get(id) ?? Promise.resolve()
    const next = before.then(work, work)
    queues.set(
      id,
      next.catch(() => {}),
    )
    return next
  }

  async function read(id: string): Promise<ExtensionState> {
    let text: string
    try {
      text = await readFile(file(id), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return State.parse({})
      throw error
    }
    try {
      return State.parse(JSON.parse(text))
    } catch (error) {
      console.warn(`[extensions] ${file(id)} can’t be read; set aside as .bad:`, error)
      await rename(file(id), `${file(id)}.bad`)
      return State.parse({})
    }
  }

  return {
    read: (id: string) => alone(id, () => read(id)),
    update: (id: string, change: (state: ExtensionState) => ExtensionState) =>
      alone(id, async () => {
        const next = change(await read(id))
        let total = 0
        for (const [key, value] of Object.entries(next.kv)) {
          if (value.length > MAX_VALUE) throw new Error(`${key} is over 1 MB.`)
          total += key.length + value.length
        }
        if (total > MAX_TOTAL) throw new Error('The extension’s storage is full (5 MB).')
        await mkdir(home(id), { recursive: true })
        await writeFile(`${file(id)}.new`, JSON.stringify(next), { mode: 0o600 })
        await rename(`${file(id)}.new`, file(id))
        return next
      }),
    /** The folder it may keep files in. */
    async filesDir(id: string): Promise<string> {
      const path = join(home(id), 'files')
      await mkdir(path, { recursive: true })
      return path
    },
    remove: (id: string) => alone(id, () => rm(home(id), { recursive: true, force: true })),
  }
}
export type ExtensionStore = ReturnType<typeof createExtensionStore>
