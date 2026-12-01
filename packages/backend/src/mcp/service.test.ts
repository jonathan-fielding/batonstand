import { fileURLToPath } from 'node:url'
import { recordedQuery } from '@batonstand/agent-claude'
import type { McpServerInput } from '@batonstand/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { type FakeMcpServer, startFakeMcp } from './fake-server.ts'
import { createMcpService, type McpService, mcpSecretKey } from './service.ts'

/** The user's MCP servers, their secrets and how Claude Code is asked about them. */
let dir: ReturnType<typeof fixtureDir>
let db: Database
let mcp: McpService
let secrets: Map<string, string>
let repoId: string
const servers: FakeMcpServer[] = []

const fake = async (options?: Parameters<typeof startFakeMcp>[0]) => {
  const server = await startFakeMcp(options)
  servers.push(server)
  return server
}

const input = (change: Partial<McpServerInput> = {}): McpServerInput => ({
  name: 'tools',
  url: 'https://tools.example/mcp',
  transport: 'http',
  auth: 'none',
  ...change,
})

const signal = () => new AbortController().signal

beforeEach(async () => {
  dir = fixtureDir()
  db = await openDatabase({
    path: dir.path('app.db'),
    migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  const added = await db.write('addRepo', {
    name: 'repo',
    rootPath: dir.root,
    remoteUrl: null,
    defaultBranch: 'main',
  })
  repoId = added.repo.id
  secrets = new Map()
  mcp = createMcpService({
    db,
    secrets: {
      get: async (key) => secrets.get(key),
      set: async (key, value) => {
        secrets.set(key, value)
      },
      delete: async (key) => {
        secrets.delete(key)
      },
    },
    claude: async () => ({
      cwd: dir.root,
      query: recordedQuery([], { loop: true }).fake,
      pollMs: 5,
    }),
  })
})

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
  await db.close()
  dir.cleanup()
})

describe('saving servers', () => {
  it('keeps a token out of the database and out of what’s listed', async () => {
    const saved = await mcp.save(input({ auth: 'bearer', token: 'sekrit' }))
    expect(JSON.stringify(mcp.list())).not.toContain('sekrit')
    expect(JSON.stringify(db.reads.listMcpServers())).not.toContain('sekrit')
    expect(secrets.get(mcpSecretKey(saved.id))).toContain('sekrit')
    expect(await mcp.forSession(repoId)).toEqual({
      tools: {
        type: 'http',
        url: 'https://tools.example/mcp',
        headers: { Authorization: 'Bearer sekrit' },
      },
    })
  })

  it('keeps the stored token when it’s left out', async () => {
    const { id } = await mcp.save(input({ auth: 'bearer', token: 'sekrit' }))
    await mcp.save(input({ id, auth: 'bearer', url: 'https://tools.example/other' }))
    expect((await mcp.forSession(repoId)).tools?.headers).toEqual({
      Authorization: 'Bearer sekrit',
    })
  })

  it.each([
    ['another host', 'https://elsewhere.example/mcp'],
    ['another port', 'https://tools.example:8443/mcp'],
  ])('never sends a stored token to %s', async (_, url) => {
    const { id } = await mcp.save(input({ auth: 'bearer', token: 'sekrit' }))
    await expect(mcp.save(input({ id, auth: 'bearer', url }))).rejects.toThrow('enter the token')
    expect(mcp.list()[0]?.url).toBe('https://tools.example/mcp')

    const headers = await mcp.save(
      input({ id, auth: 'headers', headers: [{ name: 'X-Key', value: 'k' }] }),
    )
    await expect(
      mcp.save(input({ id: headers.id, auth: 'headers', url, headers: [{ name: 'X-Key' }] })),
    ).rejects.toThrow('X-Key')
  })

  it('keeps and drops header values by name', async () => {
    const { id } = await mcp.save(
      input({
        auth: 'headers',
        headers: [
          { name: 'X-Key', value: 'one' },
          { name: 'X-Team', value: 'two' },
        ],
      }),
    )
    const saved = await mcp.save(input({ id, auth: 'headers', headers: [{ name: 'X-Team' }] }))
    expect(saved.headerNames).toEqual(['X-Team'])
    expect((await mcp.forSession(repoId)).tools?.headers).toEqual({ 'X-Team': 'two' })
    expect(secrets.get(mcpSecretKey(id))).not.toContain('one')
  })

  it('forgets the secret when a server stops using one, or is removed', async () => {
    const { id } = await mcp.save(input({ auth: 'bearer', token: 'sekrit' }))
    await mcp.save(input({ id, auth: 'none' }))
    expect(secrets.size).toBe(0)
    // And it isn't remembered if asked for again.
    await expect(mcp.save(input({ id, auth: 'bearer' }))).rejects.toThrow('Enter the token')

    await mcp.save(input({ id, auth: 'bearer', token: 'again' }))
    await mcp.remove(id)
    expect(secrets.size).toBe(0)
    expect(mcp.list()).toEqual([])
  })

  it('refuses a name that’s taken, whatever its case', async () => {
    await mcp.save(input())
    await expect(mcp.save(input({ name: 'Tools' }))).rejects.toThrow('already a server')
  })
})

describe('what a chat is given', () => {
  it('leaves out servers that are off, excluded by the repository, or unreadable', async () => {
    const a = await mcp.save(input({ name: 'a' }))
    const b = await mcp.save(input({ name: 'b' }))
    const c = await mcp.save(input({ name: 'c', auth: 'bearer', token: 't' }))
    await mcp.save(input({ name: 'd', transport: 'sse' }))
    await mcp.setEnabled(a.id, false)
    await db.write('updateRepo', { id: repoId, excludedMcpServers: [b.id] })
    secrets.delete(mcpSecretKey(c.id))

    expect(await mcp.forSession(repoId)).toEqual({
      d: { type: 'sse', url: 'https://tools.example/mcp' },
    })
  })
})

describe('checking', () => {
  it('says which connect, with their tools, and why others don’t', async () => {
    const open = await fake()
    const locked = await fake({ headers: { authorization: 'Bearer right' } })
    await mcp.save(input({ name: 'open', url: open.url }))
    await mcp.save(input({ name: 'wrong', url: locked.url, auth: 'bearer', token: 'wrong' }))
    await mcp.save(input({ name: 'gone', url: 'http://127.0.0.1:1/mcp' }))
    const off = await mcp.save(input({ name: 'off', url: open.url }))
    await mcp.setEnabled(off.id, false)
    const lost = await mcp.save(input({ name: 'lost', auth: 'bearer', token: 't' }))
    secrets.delete(mcpSecretKey(lost.id))

    const statuses = await mcp.check()
    expect(statuses.map(({ name, state, source }) => [name, state, source])).toEqual([
      ['gone', 'failed', 'app'],
      ['lost', 'failed', 'app'],
      ['open', 'connected', 'app'],
      ['wrong', 'needs-auth', 'app'],
    ])
    expect(statuses.find((s) => s.name === 'open')?.tools).toEqual(['shout'])
    expect(statuses.find((s) => s.name === 'lost')?.error).toContain('enter them again')
  })
})

describe('signing in', () => {
  it('gives the page to approve, and finishes once the server connects', async () => {
    const server = await fake({ oauth: true })
    const { id } = await mcp.save(input({ url: server.url, auth: 'oauth' }))
    expect((await mcp.check())[0]?.state).toBe('needs-auth')
    const opened: string[] = []
    await mcp.signIn(id, {
      signal: signal(),
      onUrl: (url) => {
        opened.push(url)
        void fetch(url)
      },
    })
    expect(opened).toEqual([new URL('/authorize', server.url).href])
    expect((await mcp.check())[0]?.state).toBe('connected')

    await mcp.signOut(id)
    expect(server.approved()).toBe(false)
  })

  it('stops waiting when asked, and then can be tried again', async () => {
    const server = await fake({ oauth: true })
    const { id } = await mcp.save(input({ url: server.url, auth: 'oauth' }))
    const waiting = new AbortController()
    const attempt = mcp.signIn(id, { signal: waiting.signal, onUrl: () => waiting.abort() })
    await expect(attempt).rejects.toThrow()
    await mcp.signIn(id, { signal: signal(), onUrl: (url) => void fetch(url) })
  })

  it('signs out when the server is removed', async () => {
    const server = await fake({ oauth: true })
    const { id } = await mcp.save(input({ url: server.url, auth: 'oauth' }))
    await mcp.signIn(id, { signal: signal(), onUrl: (url) => void fetch(url) })
    await mcp.remove(id)
    expect(server.approved()).toBe(false)
  })

  it('is only for servers that use it', async () => {
    const { id } = await mcp.save(input())
    await expect(mcp.signIn(id, { signal: signal(), onUrl: () => {} })).rejects.toThrow('OAuth')
  })
})
