import {
  describeZodError,
  type HostCallMessage,
  type HostCallName,
  type HostResultMessage,
  hostCalls,
} from '@batonstand/protocol'
import type { AttentionCenter, Notice } from './attention.ts'
import type { ExtensionPages } from './extension-pages.ts'
import type { ExtensionProcesses } from './extension-processes.ts'
import type { KeepAwake } from './keep-awake.ts'
import type { PreviewAgent } from './preview-agent.ts'
import type { SecretStore } from './secret-store.ts'

type Handlers = { [N in HostCallName]: (input: never) => unknown }

/** Answers the backend's host calls (work that needs Electron stays in main). */
export function createHostCallHandler(
  secrets: SecretStore,
  attention: AttentionCenter,
  preview: PreviewAgent,
  extensions: { processes: ExtensionProcesses; pages: ExtensionPages },
  keepAwake: KeepAwake,
) {
  const handlers = {
    'extensions.start': ({ key, name }: { key: string; name: string }) => {
      extensions.processes.start(key, name)
      return {}
    },
    'extensions.stop': ({ key }: { key: string }) => {
      extensions.processes.stop(key)
      return {}
    },
    'extensions.servePages': async ({ pages }: { pages: { id: string; root: string }[] }) => {
      await extensions.pages.serve(pages)
      return {}
    },
    'preview.agent': (input: Parameters<PreviewAgent['run']>[0]) => preview.run(input),
    'attention.notify': (input: Notice) => {
      attention.notify(input)
      return {}
    },
    'attention.badge': ({ count }: { count: number }) => {
      attention.badge(count)
      return {}
    },
    'power.keepAwake': ({ on }: { on: boolean }) => {
      keepAwake.set(on)
      return {}
    },
    'secrets.get': ({ key }: { key: string }) => ({ value: secrets.get(key) ?? null }),
    'secrets.set': ({ key, value }: { key: string; value: string }) => {
      secrets.set(key, value)
      return {}
    },
    'secrets.delete': ({ key }: { key: string }) => {
      secrets.delete(key)
      return {}
    },
    'secrets.status': ({ key }: { key: string }) => ({ status: secrets.status(key) }),
  } satisfies Handlers

  return (message: HostCallMessage): HostResultMessage | Promise<HostResultMessage> => {
    const reply = (result: HostResultMessage['result']): HostResultMessage => ({
      kind: 'host-result',
      id: message.id,
      result,
    })
    if (!Object.hasOwn(hostCalls, message.method)) {
      return reply({
        ok: false,
        error: { code: 'unknown_command', message: `Unknown host call: ${message.method}` },
      })
    }
    const method = message.method as HostCallName
    const input = hostCalls[method].input.safeParse(message.input)
    if (!input.success) {
      return reply({
        ok: false,
        error: { code: 'invalid_input', message: `${method}: ${describeZodError(input.error)}` },
      })
    }
    const failed = (error: unknown) => {
      // Never log the input: it may be the secret.
      const said = error instanceof Error ? error.message : String(error)
      console.error(`[host] ${method} failed:`, said)
      return reply({ ok: false, error: { code: 'internal', message: said } })
    }
    try {
      const handler = handlers[method] as (input: unknown) => unknown
      const value = handler(input.data)
      // Most answer at once; driving a preview takes a while.
      return value instanceof Promise
        ? value.then((done) => reply({ ok: true, value: done }), failed)
        : reply({ ok: true, value })
    } catch (error) {
      return failed(error)
    }
  }
}
