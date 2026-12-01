import { randomUUID } from 'node:crypto'
import { ExtensionProcessMessage } from '@batonstand/protocol'
import type { HostClient } from '../host-client.ts'
import type { MessagePortLike } from '../transport.ts'

/** A running extension host: the port to it, and when it has gone. */
export interface ExtensionProcess {
  port: MessagePortLike
  /** Resolves with its exit code. */
  exited: Promise<number>
  kill(): void
}

/** Starts a process to run the named extension in. */
export type SpawnExtension = (name: string) => Promise<ExtensionProcess>

const START_TIMEOUT_MS = 10_000

/** Extension processes as main runs them: only it can make a `utilityProcess`. */
export function createMainProcesses(host: HostClient) {
  const waiting = new Map<string, (port: MessagePortLike) => void>()
  const exits = new Map<string, (code: number) => void>()

  const spawn: SpawnExtension = async (name) => {
    const key = randomUUID()
    const exited = new Promise<number>((resolve) => exits.set(key, resolve))
    let timer: NodeJS.Timeout | undefined
    const port = new Promise<MessagePortLike>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Its process didn’t start.')), START_TIMEOUT_MS)
      waiting.set(key, resolve)
    })
    const kill = () => {
      void host.call('extensions.stop', { key }).catch(() => {})
    }
    try {
      const [, connected] = await Promise.all([host.call('extensions.start', { key, name }), port])
      return { port: connected, exited, kill }
    } catch (error) {
      kill()
      throw error
    } finally {
      clearTimeout(timer)
      waiting.delete(key)
    }
  }

  return {
    spawn,
    /** Returns true if the message was about an extension's process. */
    handle(raw: unknown, ports: readonly MessagePortLike[]): boolean {
      const parsed = ExtensionProcessMessage.safeParse(raw)
      if (!parsed.success) return false
      const message = parsed.data
      if (message.kind === 'extension-port') {
        const port = ports[0]
        const resolve = waiting.get(message.key)
        if (port && resolve) resolve(port)
        else port?.close()
      } else {
        exits.get(message.key)?.(message.code)
        exits.delete(message.key)
      }
      return true
    },
  }
}
