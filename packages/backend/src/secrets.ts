import type { SecretStatus } from '@batonstand/protocol'
import type { HostClient } from './host-client.ts'

/**
 * Secret storage (API keys, tokens). Main implements it with Electron's safeStorage; the backend
 * reaches it over the host channel, so it never sees the Keychain or Electron.
 */
export interface Secrets {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
  status(key: string): Promise<SecretStatus>
}

export function hostSecrets(host: HostClient): Secrets {
  return {
    get: async (key) => (await host.call('secrets.get', { key })).value ?? undefined,
    set: async (key, value) => {
      await host.call('secrets.set', { key, value })
    },
    delete: async (key) => {
      await host.call('secrets.delete', { key })
    },
    status: async (key) => (await host.call('secrets.status', { key })).status,
  }
}
