import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type ClientMessage,
  createClient,
  type HostCallMessage,
  type HostResultMessage,
  ProtocolError,
  type ServerMessage,
} from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { type Database, openDatabase } from './db/index.ts'
import { fixtureDir, initRepo } from './git/test-repos.ts'
import { countStream, createCommandHandlers } from './handlers.ts'
import type { Secrets } from './secrets.ts'
import { startBackend } from './server.ts'
import type { Transport } from './transport.ts'

let dir: string
let db: Database
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'baton-backend-'))
  db = await openDatabase({
    path: join(dir, 'test.db'),
    migrationsFolder: join(import.meta.dirname, '../drizzle'),
    workerPath: new URL('./db/worker.ts', import.meta.url),
  })
})
afterAll(async () => {
  await db.close()
  rmSync(dir, { recursive: true, force: true })
})

const memorySecrets = (): Secrets => {
  const store = new Map<string, string>()
  return {
    get: async (key) => store.get(key),
    set: async (key, value) => {
      store.set(key, value)
    },
    delete: async (key) => {
      store.delete(key)
    },
    status: async (key) => (store.has(key) ? 'set' : 'unset'),
  }
}

/** What main does with host calls, backed by memory. `failWith` makes every call fail. */
function fakeMain(failWith?: { code: 'internal'; message: string }) {
  const store = new Map<string, string>()
  return {
    store,
    answer(message: HostCallMessage): HostResultMessage {
      if (failWith)
        return { kind: 'host-result', id: message.id, result: { ok: false, error: failWith } }
      const { key, value } = message.input as { key: string; value?: string }
      const methods: Record<string, () => unknown> = {
        'secrets.get': () => ({ value: store.get(key) ?? null }),
        'secrets.set': () => {
          store.set(key, value as string)
          return {}
        },
        'secrets.delete': () => {
          store.delete(key)
          return {}
        },
        'secrets.status': () => ({ status: store.has(key) ? 'set' : 'unset' }),
      }
      const answer = methods[message.method]?.()
      return { kind: 'host-result', id: message.id, result: { ok: true, value: answer } }
    },
  }
}

/** Client and backend joined in memory. Messages are cloned, as a MessagePort would. */
function connect(
  options: Partial<Parameters<typeof startBackend>[1]> = {},
  main = fakeMain(),
  { answerHostCalls = true } = {},
) {
  const toClient: ((message: unknown) => void)[] = []
  const toBackend: ((message: unknown) => void)[] = []
  const closeHandlers: (() => void)[] = []
  const fromBackend: unknown[] = []
  const hostCalls: HostCallMessage[] = []
  const transport: Transport = {
    send: (message) => {
      fromBackend.push(message)
      const copy = structuredClone(message)
      if ((copy as { kind: string }).kind === 'host-call') {
        hostCalls.push(copy as HostCallMessage)
        if (answerHostCalls) sendRaw(main.answer(copy as HostCallMessage))
        return
      }
      queueMicrotask(() => {
        for (const handler of toClient) handler(copy)
      })
    },
    onMessage: (handler) => toBackend.push(handler),
    onClose: (handler) => closeHandlers.push(handler),
    close: () => {
      for (const handler of closeHandlers) handler()
    },
  }
  const sendRaw = (message: ClientMessage | unknown) => {
    const copy = structuredClone(message)
    queueMicrotask(() => {
      for (const handler of toBackend) handler(copy)
    })
  }
  const backend = startBackend(transport, { db, ...options })
  const client = createClient({ send: sendRaw, onMessage: (handler) => toClient.push(handler) })
  const nextServerMessage = () =>
    new Promise<ServerMessage>((resolve) => {
      const handler = (message: unknown) => {
        if ((message as { kind: string }).kind === 'ready') return
        toClient.splice(toClient.indexOf(handler), 1)
        resolve(message as ServerMessage)
      }
      toClient.push(handler)
    })
  return {
    client,
    backend,
    sendRaw,
    fromBackend,
    hostCalls,
    nextServerMessage,
    disconnect: transport.close,
  }
}

const collect = (
  client: ReturnType<typeof connect>['client'],
  input: { from: number; to: number; intervalMs?: number },
) =>
  new Promise<{ items: number[]; error: unknown }>((resolve) => {
    const items: number[] = []
    client.subscribe('count', input, {
      onItem: ({ n }) => items.push(n),
      onEnd: (error) => resolve({ items, error }),
    })
  })

describe('backend startup', () => {
  it('announces itself as ready', () => {
    const { fromBackend } = connect()
    expect(fromBackend[0]).toEqual({ kind: 'ready', pid: process.pid, protocolVersion: 1 })
  })

  it('reports a disconnect from the host', () => {
    const onDisconnect = vi.fn()
    const { disconnect } = connect({ onDisconnect })
    disconnect()
    expect(onDisconnect).toHaveBeenCalledOnce()
  })
})

describe('commands', () => {
  it('answers ping', async () => {
    const { client } = connect()
    const result = await client.invoke('ping', { message: 'hello' })
    expect(result).toEqual({
      ok: true,
      value: { message: 'hello', receivedAt: expect.any(Number) },
    })
  })

  it('validates input on the backend too', async () => {
    const { sendRaw, nextServerMessage } = connect()
    const reply = nextServerMessage()
    sendRaw({ kind: 'request', id: 1, command: 'ping', input: { message: 42 } })
    expect(await reply).toMatchObject({
      id: 1,
      result: { ok: false, error: { code: 'invalid_input' } },
    })
  })

  it('rejects unknown commands, including inherited property names', async () => {
    const { sendRaw, nextServerMessage } = connect()
    for (const command of ['nope', 'toString', '__proto__']) {
      const reply = nextServerMessage()
      sendRaw({ kind: 'request', id: 1, command, input: {} })
      expect(await reply).toMatchObject({
        result: { ok: false, error: { code: 'unknown_command' } },
      })
    }
  })

  it('validates handler output', async () => {
    const onInternalError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = connect({
      commands: {
        ...createCommandHandlers({ db, secrets: memorySecrets() }),
        ping: () => ({ message: 'x' }) as never,
      },
    })
    const result = await client.invoke('ping', { message: 'x' })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_output' } })
    onInternalError.mockRestore()
  })

  it('passes ProtocolError codes through and hides nothing else', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = connect({
      commands: {
        ...createCommandHandlers({ db, secrets: memorySecrets() }),
        ping: ({ message }) => {
          if (message === 'protocol') throw new ProtocolError('invalid_input', 'nope')
          throw new Error('boom')
        },
      },
    })
    expect(await client.invoke('ping', { message: 'protocol' })).toEqual({
      ok: false,
      error: { code: 'invalid_input', message: 'nope' },
    })
    expect(await client.invoke('ping', { message: 'other' })).toEqual({
      ok: false,
      error: { code: 'internal', message: 'boom' },
    })
    expect(consoleError).toHaveBeenCalledOnce()
    consoleError.mockRestore()
  })
})

describe('settings', () => {
  it('stores settings through the writer and reads them back', async () => {
    const { client } = connect()
    expect(await client.invoke('settings.get', { key: 'ui.theme' })).toEqual({
      ok: true,
      value: { value: null, version: 0 },
    })
    expect(
      await client.invoke('settings.set', { key: 'ui.theme', value: { mode: 'dark' } }),
    ).toEqual({
      ok: true,
      value: { version: 1 },
    })
    expect(
      await client.invoke('settings.set', { key: 'ui.theme', value: { mode: 'light' } }),
    ).toEqual({
      ok: true,
      value: { version: 2 },
    })
    expect(await client.invoke('settings.get', { key: 'ui.theme' })).toEqual({
      ok: true,
      value: { value: { mode: 'light' }, version: 2 },
    })
  })

  it('refuses the wrong kind of value for one of the app’s settings', async () => {
    const { client } = connect()
    expect(
      await client.invoke('settings.set', { key: 'artifacts.enabled', value: 'false' }),
    ).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    expect(await client.invoke('settings.get', { key: 'artifacts.enabled' })).toMatchObject({
      value: { version: 0 },
    })
  })

  it('rejects keys outside the allowed characters', async () => {
    const { client } = connect()
    const result = await client.invoke('settings.set', { key: 'bad key!', value: 1 })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
  })
})

describe('repositories', () => {
  const fixtures = fixtureDir()
  afterAll(() => fixtures.cleanup())

  it('adds git repositories, lists them in order, and refuses anything else clearly', async () => {
    const { client } = connect()
    expect(await client.invoke('repos.list', {})).toEqual({ ok: true, value: { repos: [] } })

    const first = await client.invoke('repos.add', { path: initRepo(fixtures.path('a', 'app')) })
    expect(first).toMatchObject({
      ok: true,
      value: {
        repo: {
          name: 'app',
          rootPath: fixtures.path('a', 'app'),
          remoteUrl: null,
          defaultBranch: 'main',
        },
      },
    })
    // Another folder with the same name gets a distinct display name.
    const second = await client.invoke('repos.add', { path: initRepo(fixtures.path('b', 'app')) })
    expect(second).toMatchObject({ ok: true, value: { repo: { name: 'app-2' } } })

    expect(await client.invoke('repos.add', { path: fixtures.path('a', 'app') })).toEqual({
      ok: false,
      error: { code: 'already_exists', message: '“app” is already added.' },
    })
    mkdirSync(fixtures.path('notes'))
    expect(await client.invoke('repos.add', { path: fixtures.path('notes') })).toMatchObject({
      ok: false,
      error: { code: 'no_git_repository', message: expect.stringContaining('“notes”') },
    })
    // Asked to, it makes the folder a repository and adds it.
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
    vi.stubEnv('GIT_AUTHOR_NAME', 'Test')
    vi.stubEnv('GIT_AUTHOR_EMAIL', 'test@example.invalid')
    vi.stubEnv('GIT_COMMITTER_NAME', 'Test')
    vi.stubEnv('GIT_COMMITTER_EMAIL', 'test@example.invalid')
    try {
      expect(
        await client.invoke('repos.add', { path: fixtures.path('notes'), init: true }),
      ).toMatchObject({ ok: true, value: { repo: { name: 'notes' } } })
    } finally {
      vi.unstubAllEnvs()
    }

    const listed = await client.invoke('repos.list', {})
    expect(listed.ok && listed.value.repos.map((repo) => repo.name)).toEqual([
      'app',
      'app-2',
      'notes',
    ])
  })
})

describe('secrets', () => {
  it('stores secrets in main over the host channel, without a way to read them from a window', async () => {
    const main = fakeMain()
    const { client, backend, hostCalls } = connect({}, main)
    expect(await client.invoke('secrets.status', { key: 'github.token' })).toEqual({
      ok: true,
      value: { status: 'unset' },
    })
    expect(await client.invoke('secrets.set', { key: 'github.token', value: 'ghp_x' })).toEqual({
      ok: true,
      value: {},
    })
    expect(main.store.get('github.token')).toBe('ghp_x')
    expect(await client.invoke('secrets.status', { key: 'github.token' })).toMatchObject({
      value: { status: 'set' },
    })
    // The backend itself can read it.
    expect(await backend.secrets.get('github.token')).toBe('ghp_x')
    expect(hostCalls.map((c) => c.method)).toEqual([
      'secrets.status',
      'secrets.set',
      'secrets.status',
      'secrets.get',
    ])

    await client.invoke('secrets.delete', { key: 'github.token' })
    expect(await backend.secrets.get('github.token')).toBeUndefined()
    // @ts-expect-error there is no secrets.get command for windows
    const read = await client.invoke('secrets.get', { key: 'github.token' })
    expect(read).toMatchObject({ ok: false, error: { code: 'unknown_command' } })
  })

  it('passes errors from main back to the window', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = connect({}, fakeMain({ code: 'internal', message: 'Keychain unavailable' }))
    const result = await client.invoke('secrets.set', { key: 'k', value: 'v' })
    expect(result).toEqual({
      ok: false,
      error: { code: 'internal', message: 'Keychain unavailable' },
    })
    consoleError.mockRestore()
  })

  it('fails pending host calls when the connection closes', async () => {
    const { backend, disconnect } = connect({}, fakeMain(), { answerHostCalls: false })
    const pending = backend.secrets.get('k')
    await new Promise((resolve) => setTimeout(resolve, 5))
    disconnect()
    await expect(pending).rejects.toMatchObject({ code: 'backend_unavailable' })
  })
})

describe('streams', () => {
  it('counts from..to, then ends', async () => {
    const { client } = connect()
    expect(await collect(client, { from: 1, to: 5 })).toEqual({
      items: [1, 2, 3, 4, 5],
      error: undefined,
    })
  })

  it('numbers items from 0 and puts the item count on the end marker', async () => {
    const { client, fromBackend } = connect()
    await collect(client, { from: 10, to: 12 })
    expect(fromBackend.slice(1)).toEqual([
      { kind: 'stream-item', channel: 0, index: 0, item: { n: 10 } },
      { kind: 'stream-item', channel: 0, index: 1, item: { n: 11 } },
      { kind: 'stream-item', channel: 0, index: 2, item: { n: 12 } },
      { kind: 'stream-end', channel: 0, index: 3 },
    ])
  })

  it('stops the handler on unsubscribe', async () => {
    const { client, fromBackend } = connect()
    const items: number[] = []
    let unsubscribe = () => {}
    await new Promise<void>((resolve) => {
      unsubscribe = client.subscribe(
        'count',
        { from: 0, to: 1000, intervalMs: 5 },
        {
          onItem: ({ n }) => {
            items.push(n)
            if (n === 2) {
              unsubscribe()
              resolve()
            }
          },
        },
      )
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(items).toEqual([0, 1, 2])
    const sent = fromBackend.filter((m) => (m as ServerMessage).kind === 'stream-item')
    expect(sent.length).toBeLessThanOrEqual(4) // at most one item was in flight
    expect(fromBackend.some((m) => (m as ServerMessage).kind === 'stream-end')).toBe(false)
  })

  it('ends with the handler error', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = connect({
      streams: {
        count: async (_input, sink) => {
          sink.next({ n: 1 })
          throw new Error('broke')
        },
      },
    })
    expect(await collect(client, { from: 0, to: 3 })).toEqual({
      items: [1],
      error: { code: 'internal', message: 'broke' },
    })
    consoleError.mockRestore()
  })

  it('ends with invalid_output when the handler sends a bad item', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = connect({
      streams: {
        count: async (_input, sink) => {
          sink.next({ n: 1 })
          sink.next({ n: 'two' } as never)
          sink.next({ n: 3 })
        },
      },
    })
    const { items, error } = await collect(client, { from: 0, to: 3 })
    expect(items).toEqual([1])
    expect(error).toMatchObject({ code: 'invalid_output' })
    consoleError.mockRestore()
  })

  it('cancels open streams when the connection closes', async () => {
    let signal: AbortSignal | undefined
    const { client, disconnect } = connect({
      streams: {
        count: async (input, sink) => {
          signal = sink.signal
          await countStream(input, sink)
        },
      },
    })
    client.subscribe('count', { from: 0, to: 1000, intervalMs: 50 }, { onItem: () => {} })
    await new Promise((resolve) => setTimeout(resolve, 10))
    disconnect()
    expect(signal?.aborted).toBe(true)
  })

  it('refuses a second subscribe on an open channel without closing the first', async () => {
    const { sendRaw, fromBackend } = connect()
    sendRaw({
      kind: 'subscribe',
      channel: 7,
      stream: 'count',
      input: { from: 0, to: 100, intervalMs: 20 },
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    sendRaw({ kind: 'subscribe', channel: 7, stream: 'count', input: { from: 0, to: 1 } })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const ends = fromBackend.filter((m) => (m as ServerMessage).kind === 'stream-end')
    expect(ends).toEqual([
      {
        kind: 'stream-end',
        channel: 7,
        index: 0,
        error: expect.objectContaining({ code: 'invalid_request' }),
      },
    ])
    sendRaw({ kind: 'unsubscribe', channel: 7 })
  })
})
