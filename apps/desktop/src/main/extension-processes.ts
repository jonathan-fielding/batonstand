import { createLineWriter, type LogSink } from '@batonstand/logger'
import {
  MessageChannelMain,
  type MessagePortMain,
  type UtilityProcess,
  utilityProcess,
} from 'electron'

/**
 * The extension hosts: one `utilityProcess` per extension, made here because only
 * main can. Each gets a port to the backend, which does all the talking; main only starts,
 * stops and notices exits.
 */

/** What an extension's process starts with: no variable of the app's that may hold a secret. */
const KEPT = ['HOME', 'PATH', 'TMPDIR', 'USER', 'LANG', 'LC_ALL']

export interface ExtensionProcessesOptions {
  /** `out/main/extension-host.js`. */
  entryPath: string
  /** Sends to the backend, with ports; false if it isn't running. */
  toBackend: (message: unknown, ports?: MessagePortMain[]) => boolean
  /** Where their stdout and stderr go. */
  output?: LogSink
}

export function createExtensionProcesses({
  entryPath,
  toBackend,
  output,
}: ExtensionProcessesOptions) {
  const running = new Map<string, UtilityProcess>()

  return {
    start(key: string, name: string): void {
      if (running.has(key)) throw new Error('That extension process is already running.')
      const child = utilityProcess.fork(entryPath, [], {
        serviceName: 'Batonstand Extension',
        stdio: 'pipe',
        env: Object.fromEntries(
          KEPT.flatMap((name) => {
            const value = process.env[name]
            return value === undefined ? [] : [[name, value]]
          }),
        ),
      })
      running.set(key, child)
      const writers = (['stdout', 'stderr'] as const).map((stream) => {
        const writer = output && createLineWriter(output, `extension ${name} ${stream}`)
        child[stream]?.on('data', (chunk: Buffer) => writer?.push(chunk))
        return writer
      })
      child.once('exit', (code) => {
        for (const writer of writers) writer?.flush()
        // One stopped because the backend went is of no interest to the next.
        if (running.delete(key)) toBackend({ kind: 'extension-exit', key, code })
      })
      const { port1, port2 } = new MessageChannelMain()
      if (!toBackend({ kind: 'extension-port', key }, [port1])) {
        this.stop(key)
        throw new Error('The backend isn’t running.')
      }
      child.postMessage({ type: 'extension/connect' }, [port2])
    },
    stop(key: string): void {
      running.get(key)?.kill()
    },
    /** The backend has gone: its extensions go with it. */
    stopAll(): void {
      const children = [...running.values()]
      running.clear()
      for (const child of children) child.kill()
    },
  }
}
export type ExtensionProcesses = ReturnType<typeof createExtensionProcesses>
