import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { ExtensionManifest, manifestPermissions } from '@batonstand/protocol'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { Secrets } from '../secrets.ts'
import type { MessagePortLike } from '../transport.ts'
import { createUsage } from '../usage/usage.ts'
import { runExtensionHost } from './host/runtime.ts'
import { createExtensionManager } from './manager.ts'
import { createExtensionStore } from './store.ts'

/** The official usage plugin, run by the real manager and host, with its database limited. */

const PLUGIN = join(import.meta.dirname, '../../../../plugins/analytics')
const NAME = '@batonstand/analytics'

const like = (port: MessagePort): MessagePortLike => ({
  postMessage: (message) => port.postMessage(message),
  on: ((event: 'message' | 'close', listener: (value: never) => void) => {
    if (event === 'message') port.on('message', (data) => listener({ data } as never))
    else port.on('close', () => listener(undefined as never))
  }) as MessagePortLike['on'],
  start: () => port.start(),
  close: () => port.close(),
})

const root = mkdtempSync(join(tmpdir(), 'baton-analytics-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('the usage plugin', () => {
  it('hears usage from the start and shows it, then loses it all on removal', async () => {
    const manifest = JSON.parse(readFileSync(join(PLUGIN, 'package.json'), 'utf8')).batonstand
    writeFileSync(
      join(root, 'host.mjs'),
      `export * from ${JSON.stringify(join(PLUGIN, 'src/index.ts'))}`,
    )
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: NAME, batonstand: { ...manifest, main: './host.mjs' } }),
    )
    const granted = manifestPermissions(ExtensionManifest.parse(manifest))
    // No network, no secrets, nothing of the user's.
    expect(granted.filter((one) => !one.startsWith('table:'))).toEqual(['events:usage'])

    const secrets = new Map<string, string>()
    const keychain: Secrets = {
      get: async (key) => secrets.get(key),
      set: async (key, value) => void secrets.set(key, value),
      delete: async (key) => void secrets.delete(key),
      status: async () => 'unset' as never,
    }
    const usage = createUsage({ secrets: keychain, mcpLogging: () => undefined })
    let installed = [{ name: NAME, version: '1.0.0', folder: root, permissionsGranted: granted }]
    const manager = createExtensionManager({
      installed: async () => installed,
      spawn: async () => {
        const { port1, port2 } = new MessageChannel()
        runExtensionHost(like(port2))
        const exited = Promise.withResolvers<number>()
        return {
          port: like(port1),
          exited: exited.promise,
          kill: () => {
            port2.close()
            exited.resolve(0)
          },
        }
      },
      servePages: async () => {},
      onStarted: ({ extensions }) =>
        usage.launch({ version: '1.2.3', platform: 'darwin', extensionsOn: extensions }),
      store: createExtensionStore(join(root, 'data')),
      secrets: keychain,
    })
    usage.watch((name, event, scope) => manager.deliver(name, event, scope))
    await manager.reconcile()
    usage.uiUsed('find')
    usage.chatStarted({ sessionId: 's', workspaceId: 'w' }, 'claude-opus-5-5')
    await usage.settled()

    await vi.waitFor(async () => {
      const shown = await manager.pageRequest(NAME, 'analytics.dashboard', { type: 'summary' })
      expect(shown).toMatchObject({
        paused: false,
        totals: {
          launches: [{ dimension: '1.2.3', count: 1 }],
          surfaces: [{ dimension: 'find', count: 1 }],
          chats: [{ dimension: 'opus', count: 1 }],
        },
      })
    })

    installed = []
    await manager.forget(NAME)
    const { existsSync } = await import('node:fs')
    const { extensionId } = await import('./manager.ts')
    expect(existsSync(join(root, 'data', extensionId(NAME)))).toBe(false)
    await manager.close()
  })
})
