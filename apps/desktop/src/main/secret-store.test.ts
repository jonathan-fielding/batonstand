import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HostResultMessage } from '@batonstand/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AttentionCenter } from './attention.ts'
import { createHostCallHandler } from './host-calls.ts'
import type { PreviewAgent } from './preview-agent.ts'
import { type Encryptor, SecretStore } from './secret-store.ts'

/** Reversible stand-in for safeStorage: base64 of the reversed text, behind a marker. */
const fakeEncryptor = (available = true): Encryptor => ({
  isEncryptionAvailable: () => available,
  encryptString: (text) =>
    Buffer.concat([Buffer.from('ENC:'), Buffer.from([...text].reverse().join(''))]),
  decryptString: (buffer) => {
    const text = buffer.toString()
    if (!text.startsWith('ENC:')) throw new Error('Error while decrypting the ciphertext provided')
    return [...text.slice(4)].reverse().join('')
  },
})

let dir: string
let path: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'baton-secrets-'))
  path = join(dir, 'secrets.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('SecretStore', () => {
  it('stores secrets encrypted, in a file only the user can read, and reads them back after a restart', () => {
    new SecretStore(path, fakeEncryptor()).set('github.token', 'ghp_secret')
    expect(readFileSync(path, 'utf8')).not.toContain('ghp_secret')
    expect(statSync(path).mode & 0o777).toBe(0o600)

    const reopened = new SecretStore(path, fakeEncryptor())
    expect(reopened.get('github.token')).toBe('ghp_secret')
    expect(reopened.status('github.token')).toBe('set')
    expect(reopened.status('other')).toBe('unset')
  })

  it('deletes secrets', () => {
    const store = new SecretStore(path, fakeEncryptor())
    store.set('a', '1')
    store.set('b', '2')
    store.delete('a')
    expect(new SecretStore(path, fakeEncryptor()).get('a')).toBeUndefined()
    expect(new SecretStore(path, fakeEncryptor()).get('b')).toBe('2')
  })

  it('reports a secret that no longer decrypts as unreadable', () => {
    writeFileSync(
      path,
      JSON.stringify({ version: 1, entries: { k: Buffer.from('garbage').toString('base64') } }),
    )
    expect(new SecretStore(path, fakeEncryptor()).status('k')).toBe('unreadable')
  })

  it('refuses to store anything when encryption is unavailable', () => {
    const store = new SecretStore(path, fakeEncryptor(false))
    expect(() => store.set('k', 'v')).toThrow(/not available/)
    expect(store.status('k')).toBe('unset')
  })
})

describe('host call handler', () => {
  it('validates input and answers each call', () => {
    const badges: number[] = []
    const attention = { notify: () => {}, badge: (count: number) => badges.push(count) }
    const handle = createHostCallHandler(
      new SecretStore(path, fakeEncryptor()),
      attention as unknown as AttentionCenter,
      {} as PreviewAgent,
      {} as Parameters<typeof createHostCallHandler>[3],
      { set: () => {} },
    )
    // These answer at once.
    const call = (id: number, method: string, input: unknown) =>
      handle({ kind: 'host-call', id, method, input }) as HostResultMessage
    expect(call(1, 'secrets.set', { key: 'k', value: 'v' })).toEqual({
      kind: 'host-result',
      id: 1,
      result: { ok: true, value: {} },
    })
    expect(call(7, 'attention.badge', { count: 3 }).result).toEqual({ ok: true, value: {} })
    expect(badges).toEqual([3])
    expect(call(2, 'secrets.get', { key: 'k' }).result).toEqual({ ok: true, value: { value: 'v' } })
    expect(call(3, 'secrets.status', { key: 'missing' }).result).toEqual({
      ok: true,
      value: { status: 'unset' },
    })
    expect(call(4, 'secrets.set', { key: 'bad key', value: 'v' }).result).toMatchObject({
      ok: false,
      error: { code: 'invalid_input' },
    })
    expect(call(5, 'toString', {}).result).toMatchObject({
      ok: false,
      error: { code: 'unknown_command' },
    })
  })
})
