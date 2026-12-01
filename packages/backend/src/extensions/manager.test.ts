import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import type { ExtensionEvent, Notice } from '@batonstand/protocol'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createNotices } from '../notices.ts'
import type { Secrets } from '../secrets.ts'
import type { MessagePortLike } from '../transport.ts'
import { runExtensionHost } from './host/runtime.ts'
import {
  createExtensionManager,
  type ExtensionManagerOptions,
  extensionId,
  type InstalledExtension,
} from './manager.ts'
import type { ExtensionProcess } from './processes.ts'
import { createExtensionStore } from './store.ts'

/**
 * The extension manager with real extension modules and the real host runtime, in this process:
 * a port pair stands in for the `utilityProcess`.
 */

const like = (port: MessagePort): MessagePortLike => ({
  postMessage: (message) => port.postMessage(message),
  on: ((event: 'message' | 'close', listener: (value: never) => void) => {
    if (event === 'message') port.on('message', (data) => listener({ data } as never))
    else port.on('close', () => listener(undefined as never))
  }) as MessagePortLike['on'],
  start: () => port.start(),
  close: () => port.close(),
})

let root: string
let server: Server
let origin: string
const hits: string[] = []

beforeAll(async () => {
  server = createServer((request, response) => {
    hits.push(request.url ?? '')
    response.end('{"ok":true}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => server.close())

let installed: InstalledExtension[]
let secrets: Map<string, string>
let notices: Notice[]
let events: ExtensionEvent[]
let served: { id: string; root: string }[]
let processes: (ExtensionProcess & { killed: boolean; crash(): void })[]
let managers: ReturnType<typeof createExtensionManager>[]

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'baton-extensions-'))
  installed = []
  secrets = new Map()
  notices = []
  events = []
  served = []
  processes = []
  managers = []
  hits.length = 0
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  await Promise.all(managers.map((manager) => manager.close()))
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

/** A process running the host; `run: false` makes one that never answers. */
function spawner(run = true) {
  return async () => {
    const { port1, port2 } = new MessageChannel()
    if (run) runExtensionHost(like(port2))
    const exited = Promise.withResolvers<number>()
    const made = {
      port: like(port1),
      exited: exited.promise,
      killed: false,
      kill() {
        this.killed = true
        port2.close()
        exited.resolve(0)
      },
      crash: () => {
        port2.close()
        exited.resolve(1)
      },
    }
    processes.push(made)
    return made
  }
}

let files = 0
/** Writes an extension's package and lists it as installed. */
function install(
  name: string,
  main: string,
  manifest: Record<string, unknown> = {},
  permissionsGranted: string[] = [],
) {
  const folder = mkdtempSync(join(root, 'package-'))
  // A new file name each time, as modules are cached by theirs.
  const file = `host-${files++}.mjs`
  writeFileSync(join(folder, file), main)
  writeFileSync(
    join(folder, 'package.json'),
    JSON.stringify({ name, batonstand: { kind: 'extension', main: `./${file}`, ...manifest } }),
  )
  installed = [
    ...installed.filter((one) => one.name !== name),
    { name, version: `1.0.${files}`, folder, permissionsGranted },
  ]
}

async function started(options: Partial<ExtensionManagerOptions> = {}) {
  const store = createExtensionStore(join(root, 'data'))
  const posted = createNotices()
  posted.watch((notice) => notices.push(notice))
  const keychain: Secrets = {
    get: async (key) => secrets.get(key),
    set: async (key, value) => void secrets.set(key, value),
    delete: async (key) => void secrets.delete(key),
    status: async (key) => (secrets.has(key) ? 'set' : 'unset'),
  }
  const manager = createExtensionManager({
    installed: async () => installed,
    spawn: spawner(),
    servePages: async (pages) => {
      served = pages
    },
    store,
    secrets: keychain,
    notices: posted,
    ...options,
  })
  managers.push(manager)
  manager.watch((event) => events.push(event))
  await manager.reconcile()
  return manager
}

const statusOf = async (manager: ReturnType<typeof createExtensionManager>, name: string) =>
  (await manager.list()).extensions.find((one) => one.name === name)?.status

/** A page handler that does as it's asked and says what happened. */
const PROBE = `
export function activate(ctx) {
  ctx.pages.register('probe', async ({ op, args = [] }) => {
    const ops = {
      fetch: async (url, init) => {
        const answer = await ctx.http.fetch(url, init)
        return { status: answer.status, body: await answer.json() }
      },
      secretSet: (k, v) => ctx.secrets.set(k, v),
      secretGet: (k) => ctx.secrets.get(k),
      secretDelete: (k) => ctx.secrets.delete(k),
      set: (k, v) => ctx.storage.kv.set(k, v),
      get: (k) => ctx.storage.kv.get(k),
      keys: () => ctx.storage.kv.keys(),
      sql: async () => {
        const db = await ctx.storage.sqlite()
        db.exec('create table if not exists n (v integer)')
        db.prepare('insert into n values (?)').run(7)
        return db.prepare('select sum(v) as total from n').get().total
      },
      setting: (k) => ctx.settings.get(k),
      toast: (text) => ctx.ui.toast(text, { tone: 'success' }),
      open: (page) => ctx.ui.openPage(page),
      access: (address) => ctx.http.requestAccess(address),
      post: (page, message) => ctx.pages.post(page, message),
    }
    try {
      return { value: (await ops[op](...args)) ?? null }
    } catch (error) {
      return { error: error.message }
    }
  })
}
`
const probeManifest = {
  ui: './ui',
  contributes: {
    pages: [{ id: 'probe', title: 'Probe' }],
    settings: { site: { type: 'string', default: 'example.com' }, count: { type: 'number' } },
  },
}

const probe = (manager: ReturnType<typeof createExtensionManager>, name: string) => {
  return (op: string, ...args: unknown[]) =>
    manager.pageRequest(name, 'probe', { op, args }) as Promise<{ value?: unknown; error?: string }>
}

const TOOLS = `
export function activate(ctx) {
  ctx.agentTools.register('long', () => 'x'.repeat(100_001))
  ctx.agentTools.register('count', () => 7)
}
`
const toolsManifest = {
  permissions: { agentTools: true },
  contributes: {
    agentTools: ['long', 'count', 'gone', 'refused'].map((name) => ({ name, description: name })),
  },
}
const allowed = (...names: string[]) => names.map((name) => `agentTool:${name}`)

describe('tools for agents', () => {
  const caller = { workspaceId: 'w', sessionId: 's' }

  it('are those allowed, run by starting the extension', async () => {
    install('tools', TOOLS, toolsManifest, allowed('long', 'count', 'gone'))
    const manager = await started()
    const [offered] = await manager.agentTools('r')
    expect(offered?.tools.map((tool) => tool.name)).toEqual(['long', 'count', 'gone'])
    expect(processes).toEqual([])
    const [long, count, gone] = offered?.tools ?? []
    const answer = await long?.run({}, caller)
    expect(answer).toMatch(/^x{100000}\n\n\[Cut short/)
    await expect(count?.run({}, caller)).rejects.toThrow('A tool answers with text.')
    await expect(gone?.run({}, caller)).rejects.toThrow(/no handler for the tool gone/)
  })

  it('stop being run once they’re no longer offered', async () => {
    install('tools', TOOLS, toolsManifest, allowed('long'))
    const manager = await started()
    const [long] = (await manager.agentTools('r'))[0]?.tools ?? []
    installed = installed.map((one) => ({ ...one, permissionsGranted: [] }))
    await manager.reconcile()
    await expect(long?.run({}, caller)).rejects.toThrow('tools no longer offers long.')
    installed = []
    await manager.reconcile()
    await expect(long?.run({}, caller)).rejects.toThrow('tools no longer offers long.')
  })

  it('say when what’s offered has changed, and only then', async () => {
    const changed = vi.fn()
    install('plain', 'export function activate() {}')
    const manager = await started({ onToolsChanged: changed })
    expect(changed).not.toHaveBeenCalled()
    install('tools', TOOLS, toolsManifest, allowed('long'))
    await manager.reconcile()
    expect(changed).toHaveBeenCalledTimes(1)
    install('plain', 'export function activate() {}')
    await manager.reconcile()
    expect(changed).toHaveBeenCalledTimes(1)
    installed = []
    await manager.reconcile()
    expect(changed).toHaveBeenCalledTimes(2)
  })
})

describe('extensions at work', () => {
  it('doesn’t count the time a question of its waits for the user', async () => {
    install(
      'asker',
      `export function activate(ctx) {
        ctx.commands.register('ask', async () => {
          const answer = await ctx.ui.showDialog({ title: 'Sure?' })
          await new Promise((resolve) => setTimeout(resolve, 300))
          await ctx.ui.toast(answer ? 'Yes' : 'No')
        })
      }`,
      { contributes: { commands: [{ id: 'ask', title: 'Ask' }] } },
    )
    const manager = await started({ timeouts: { call: 500 } })
    const done = manager.runCommand('asker', 'ask')
    await expect.poll(() => manager.openDialogs()).toHaveLength(1)
    // Answered shortly before its time would have run out a second time over, with more
    // work left than that: it gets its full time again from the answer.
    await new Promise((resolve) => setTimeout(resolve, 900))
    const [open] = manager.openDialogs()
    manager.answerDialog(open?.type === 'dialog' ? open.id : '', {})
    await done
    expect(notices).toMatchObject([{ text: 'asker: Yes' }])
  })

  it('starts one when it’s needed, and only then', async () => {
    install('lazy', PROBE, probeManifest)
    install('eager', 'export function activate() {}', { activationEvents: ['onStartup'] })
    const manager = await started()
    await expect.poll(() => statusOf(manager, 'eager')).toBe('running')
    expect(await statusOf(manager, 'lazy')).toBe('stopped')
    expect(processes).toHaveLength(1)
    // Two needs at once make one process.
    const run = probe(manager, 'lazy')
    await Promise.all([run('keys'), run('keys'), manager.openPage('lazy', 'probe')])
    expect(processes).toHaveLength(2)
    expect(served).toEqual([{ id: extensionId('lazy'), root: expect.stringMatching(/ui$/) }])
  })

  it('refuses requests to one without the network permission', async () => {
    install('offline', PROBE, probeManifest)
    const manager = await started()
    const answer = await probe(manager, 'offline')('fetch', `${origin}/data`)
    expect(answer.error).toMatch(/no network permission/)
    expect(hits).toEqual([])
  })

  it('makes the requests it was allowed, whatever its manifest says now', async () => {
    // The manifest on disk asks for more than was granted: only the grant counts.
    install('online', PROBE, { ...probeManifest, permissions: { network: [origin] } }, [])
    install('allowed', PROBE, probeManifest, [`network:${origin}`])
    const manager = await started()
    expect((await probe(manager, 'online')('fetch', origin)).error).toMatch(/no network/)
    expect(hits).toEqual([])
    const answer = await probe(manager, 'allowed')('fetch', `${origin}/data`)
    expect(answer.value).toEqual({ status: 200, body: { ok: true } })
    expect(hits).toEqual(['/data'])
  })

  it('reaches an address the user allows it, until they take it back', async () => {
    install('asker', PROBE, probeManifest, ['network.ask'])
    install('plain', PROBE, probeManifest)
    const manager = await started()
    const asker = probe(manager, 'asker')
    expect((await probe(manager, 'plain')('access', origin)).error).toMatch(/network\.ask/)
    expect((await asker('access', 'http://example.com')).error).toMatch(/Only an https address/)
    expect((await asker('fetch', `${origin}/data`)).error).toMatch(/no network permission/)

    /** The question the app is asking, once it is. */
    const question = () =>
      vi.waitFor(
        () => {
          const [open] = manager.openDialogs()
          if (open?.type !== 'dialog') throw new Error('No question yet')
          return open
        },
        { timeout: 15_000 },
      )
    const refused = asker('access', `${origin}/jira/path`)
    const first = await question()
    // The app's own words, naming the origin: nothing of the extension's.
    expect(first).toMatchObject({ name: 'asker', fromApp: true, dialog: { fields: [] } })
    expect(first.dialog.message).toContain(`asker asks to connect to ${origin}\n`)
    manager.answerDialog(first.id, null)
    expect((await refused).value).toBe(false)
    expect((await asker('fetch', `${origin}/data`)).error).toBeDefined()
    expect(hits).toEqual([])

    const allowed = asker('access', origin)
    manager.answerDialog((await question()).id, {})
    expect((await allowed).value).toBe(true)
    expect((await asker('fetch', `${origin}/data`)).value).toMatchObject({ status: 200 })
    // Allowed already: nothing more is asked.
    expect((await asker('access', origin)).value).toBe(true)
    expect(manager.openDialogs()).toEqual([])
    const listed = async () =>
      (await manager.list()).extensions.find((one) => one.name === 'asker')?.addresses
    expect(await listed()).toEqual([origin])

    await manager.forgetAddress('asker', origin)
    expect(await listed()).toEqual([])
    expect((await asker('fetch', `${origin}/data`)).error).toBeDefined()
    expect(hits).toEqual(['/data'])
  })

  it('keeps secrets only with the permission, each extension its own', async () => {
    install('plain', PROBE, probeManifest)
    install('keeper', PROBE, probeManifest, ['secrets'])
    secrets.set('github.token', 'the app’s own')
    const manager = await started()
    const plain = probe(manager, 'plain')
    expect((await plain('secretSet', 'token', 'x')).error).toMatch(/secrets permission/)
    expect((await plain('secretGet', 'token')).error).toMatch(/secrets permission/)
    const keeper = probe(manager, 'keeper')
    await keeper('secretSet', 'token', 'abc')
    expect((await keeper('secretGet', 'token')).value).toBe('abc')
    // A name of the app's own reaches only the extension's.
    expect((await keeper('secretGet', 'github.token')).value).toBeNull()
    expect([...secrets.keys()]).toEqual(['github.token', `ext.${extensionId('keeper')}.token`])
  })

  it('stores values and a database, and deletes them and the secrets with it', async () => {
    install('keeper', PROBE, probeManifest, ['secrets'])
    const manager = await started()
    const run = probe(manager, 'keeper')
    await run('set', 'a', { nested: [1, 'two'] })
    expect((await run('get', 'a')).value).toEqual({ nested: [1, 'two'] })
    expect((await run('get', 'constructor')).value).toBeNull()
    expect((await run('keys')).value).toEqual(['a'])
    expect((await run('set', 'big', 'x'.repeat(1024 * 1024))).error).toMatch(/over 1 MB/)
    expect((await run('sql')).value).toBe(7)
    await run('secretSet', 'token', 'abc')
    const folder = join(root, 'data', extensionId('keeper'))
    expect(existsSync(join(folder, 'files/data.sqlite'))).toBe(true)

    installed = []
    await manager.forget('keeper')
    expect(existsSync(folder)).toBe(false)
    expect(secrets.size).toBe(0)
    expect(processes[0]?.killed).toBe(true)
    expect(served).toEqual([])
  })

  it('gives it its settings, as they change', async () => {
    install('set', PROBE, probeManifest)
    const manager = await started()
    const run = probe(manager, 'set')
    expect((await run('setting', 'site')).value).toBe('example.com')
    expect((await run('setting', 'count')).value).toBeNull()
    await manager.setSetting('set', 'site', 'acme.test')
    await manager.setSetting('set', 'count', 3)
    expect((await run('setting', 'site')).value).toBe('acme.test')
    expect((await run('setting', 'count')).value).toBe(3)
    await expect(manager.setSetting('set', 'count', 'three')).rejects.toThrow(/takes a number/)
    await expect(manager.setSetting('set', 'other', 1)).rejects.toThrow(/no setting/)
    await manager.setSetting('set', 'site', null)
    expect((await run('setting', 'site')).value).toBe('example.com')
    const listed = (await manager.list()).extensions[0]?.settings
    expect(listed).toMatchObject([
      { key: 'site', value: null, default: 'example.com' },
      { key: 'count', value: 3, default: null },
    ])
  })

  it('shows its words under its name, and only its own pages', async () => {
    install('talker', PROBE, probeManifest)
    const manager = await started()
    const run = probe(manager, 'talker')
    await run('toast', 'Done')
    expect(notices).toMatchObject([{ text: 'talker: Done', tone: 'success' }])
    await run('open', 'probe')
    await run('post', 'probe', { n: 1 })
    expect(events).toContainEqual({ type: 'openPage', name: 'talker', page: 'probe' })
    expect(events).toContainEqual({
      type: 'pageMessage',
      name: 'talker',
      page: 'probe',
      message: { n: 1 },
    })
    expect((await run('open', 'settings')).error).toMatch(/no page/)
  })

  it('runs its commands, and says when one fails', async () => {
    install(
      'doer',
      `export function activate(ctx) {
        ctx.commands.register('greet', () => ctx.ui.toast('Hello'))
        ctx.commands.register('break', () => { throw new Error('No luck') })
      }`,
      {
        contributes: {
          commands: [
            { id: 'greet', title: 'Greet' },
            { id: 'break', title: 'Break' },
            { id: 'missing', title: 'Missing' },
          ],
        },
      },
    )
    const manager = await started()
    await manager.runCommand('doer', 'greet')
    expect(notices.at(-1)?.text).toBe('doer: Hello')
    await expect(manager.runCommand('doer', 'break')).rejects.toThrow('No luck')
    expect(notices.at(-1)?.text).toBe('doer: break failed. No luck')
    await expect(manager.runCommand('doer', 'missing')).rejects.toThrow(/no handler/)
    await expect(manager.runCommand('doer', 'undeclared')).rejects.toThrow(/has no undeclared/)
    // One bad command doesn't stop it.
    expect(await statusOf(manager, 'doer')).toBe('running')
  })

  it('marks one that fails to start, and leaves the others', async () => {
    install('bad', 'export function activate() { throw new Error("Broken") }', {
      activationEvents: ['onStartup'],
    })
    install('good', 'export default { activate() {} }', { activationEvents: ['onStartup'] })
    const manager = await started()
    await expect.poll(() => statusOf(manager, 'bad')).toBe('failed')
    await expect.poll(() => statusOf(manager, 'good')).toBe('running')
    expect((await manager.list()).extensions[0]?.error).toBe('It failed to start: Broken')
    expect(notices).toMatchObject([{ tone: 'warning', plugins: true }])
  })

  it('marks one that crashes, and restarts it when asked', async () => {
    install('flaky', 'export function activate() {}', { activationEvents: ['onStartup'] })
    const manager = await started()
    await expect.poll(() => statusOf(manager, 'flaky')).toBe('running')
    processes[0]?.crash()
    await expect.poll(() => statusOf(manager, 'flaky')).toBe('failed')
    expect(notices.at(-1)?.text).toBe('flaky stopped working. It crashed.')
    await manager.restart('flaky')
    expect(await statusOf(manager, 'flaky')).toBe('running')
    expect(processes).toHaveLength(2)
  })

  it('stops one that doesn’t start, or stops answering', async () => {
    install('silent', 'export function activate() {}')
    const slow = await started({ spawn: spawner(false), timeouts: { activate: 50 } })
    await expect(slow.restart('silent')).rejects.toThrow('It took too long to start.')
    expect(await statusOf(slow, 'silent')).toBe('failed')
    expect(processes[0]?.killed).toBe(true)

    // One that activates, then answers no more.
    const mute = await started({
      timeouts: { ping: 20, missed: 2 },
      spawn: async () => {
        const process = await spawner(false)()
        return {
          ...process,
          port: {
            ...process.port,
            postMessage: () => {},
            on: ((event: 'message', listener: (event: { data: unknown }) => void) => {
              if (event === 'message') queueMicrotask(() => listener({ data: { type: 'ready' } }))
            }) as MessagePortLike['on'],
          },
        }
      },
    })
    await mute.restart('silent')
    await expect.poll(() => statusOf(mute, 'silent')).toBe('failed')
    expect(notices.at(-1)?.text).toBe('silent stopped working. It stopped responding.')
  })

  it('lets one finish when it’s turned off or replaced', async () => {
    const module = (version: string) => `
      let kept
      export function activate(ctx) { kept = ctx }
      export function deactivate() { return kept.storage.kv.set('left', '${version}') }
    `
    install('tidy', module('first'), { activationEvents: ['onStartup'] })
    const manager = await started()
    await expect.poll(() => statusOf(manager, 'tidy')).toBe('running')
    const state = () => createExtensionStore(join(root, 'data')).read(extensionId('tidy'))

    install('tidy', module('second'), { activationEvents: ['onStartup'] })
    await manager.reconcile()
    expect((await state()).kv.left).toBe('"first"')
    expect(processes[0]?.killed).toBe(true)
    await expect.poll(() => statusOf(manager, 'tidy')).toBe('running')

    installed = []
    await manager.reconcile()
    expect((await state()).kv.left).toBe('"second"')
    expect((await manager.list()).extensions).toEqual([])
    await expect(manager.runCommand('tidy', 'x')).rejects.toThrow(/isn’t turned on/)
    // Nothing is said of one that was meant to stop.
    expect(notices).toEqual([])
  })

  it('starts a fresh one when a folder’s package is loaded again', async () => {
    install('again', `export function activate() {}`, { activationEvents: ['onStartup'] })
    const manager = await started()
    await vi.waitFor(async () => expect(await statusOf(manager, 'again')).toBe('running'), {
      timeout: 15_000,
    })
    // Nothing but the time it was installed differs.
    installed = installed.map((one) => ({ ...one, installedAt: 2 }))
    await manager.reconcile()
    await vi.waitFor(() => expect(processes).toHaveLength(2), { timeout: 15_000 })
    expect(processes[0]?.killed).toBe(true)
  })

  it('shows one whose package.json can’t be used as failed', async () => {
    install('odd', '', { permissions: { workspaces: true } })
    const manager = await started()
    const [odd] = (await manager.list()).extensions
    expect(odd).toMatchObject({ status: 'failed', error: expect.stringMatching(/can’t be used/) })
    await expect(manager.restart('odd')).rejects.toThrow(/isn’t working/)
    expect(processes).toEqual([])
  })
})
