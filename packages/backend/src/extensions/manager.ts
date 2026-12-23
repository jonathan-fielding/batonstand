import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type AgentToolDeclaration,
  type AgentToolInput,
  BoardCardDetails,
  BoardData,
  CHOSEN_ADDRESSES,
  describeZodError,
  type ExtensionDialog,
  type ExtensionEvent,
  type ExtensionEventName,
  type ExtensionInfo,
  ExtensionManifest,
  type ExtensionMention,
  type ExtensionStatus,
  eventPermission,
  extensionServerName,
  isChangeEvent,
  MentionResult,
  messagePermission,
  ProtocolError,
  type SettingValue,
  type StartChangeAnswer,
  type StartChangeRequest,
  tablePermission,
  toolPermission,
} from '@batonstand/protocol'
import { z } from 'zod'
import type { Notices } from '../notices.ts'
import type { Secrets } from '../secrets.ts'
import type { GenerateText } from '../sessions/naming.ts'
import type { UsageScope } from '../usage/usage.ts'
import type { ExtensionApp } from './app.ts'
import { ContextFile, ContextPath, contextDirectory } from './context-files.ts'
import type { SpawnExtension } from './processes.ts'
import { type Asking, createRequestHandler, type ExtensionGitHub, secretName } from './requests.ts'
import type { ExtensionStore } from './store.ts'
import { typedMatches } from './typed.ts'
import { FromHost, type HostCall, type ToHost } from './wire.ts'

/**
 * The installed extensions: starts each in a process of its own when it's first
 * needed, answers what it asks for within what it was allowed, and stops it. One that crashes
 * or stops answering is stopped, and the others carry on.
 */

export interface InstalledExtension {
  name: string
  version: string
  folder: string
  permissionsGranted: string[]
  /** When this copy was installed: one loaded again from its folder may differ in nothing else. */
  installedAt?: number
}

export interface ExtensionTimeouts {
  /** For its module to load and `activate` to return. */
  activate: number
  /** For a command, a page's request or a board. */
  call: number
  /** For a mention's search. */
  search: number
  /** For what a mention holds. */
  resolve: number
  deactivate: number
  /** How often it's asked whether it's still there. */
  ping: number
  /** How many askings may go unanswered before it has stopped responding. */
  missed: number
}

const TIMEOUTS: ExtensionTimeouts = {
  activate: 10_000,
  call: 60_000,
  search: 5_000,
  resolve: 15_000,
  deactivate: 5_000,
  ping: 5_000,
  missed: 3,
}

export interface ExtensionManagerOptions {
  /** The installed extensions that are turned on. */
  installed: () => Promise<InstalledExtension[]>
  spawn: SpawnExtension
  /** Says which folder each one's pages are served from. */
  servePages: (pages: { id: string; root: string }[]) => Promise<void>
  /** The app's workspaces and chats; without it, requests for them are refused. */
  app?: () => ExtensionApp | undefined
  /** Awaited once what's installed has been read, before anything of it starts. */
  onLoaded?: () => Promise<void>
  /** Called after the first load, once those that start with the app are starting. */
  onStarted?: (running: { extensions: number }) => void
  /** Whether the user has turned an extension off in a repository. */
  offIn?: (name: string, repositoryId: string) => boolean
  /** The same for the repository of a workspace. */
  offInWorkspace?: (name: string, workspaceId: string) => boolean
  /** The tools offered to agents have changed: chats are to be given them anew. */
  onToolsChanged?: () => void
  store: ExtensionStore
  secrets: Secrets
  notices?: Notices
  fetch?: typeof fetch
  /** The app's GitHub sign-in; without it, extensions' GitHub requests are refused. */
  github?: ExtensionGitHub
  /** One answer from Claude; without it, extensions' questions are refused. */
  generate?: GenerateText
  timeouts?: Partial<ExtensionTimeouts>
}

/** How many things typed in one message are looked up. */
const MOST_TYPED = 10

/** As much of a tool's answer as an agent is given. */
const MOST_ANSWER = 100_000

/** An extension's tools, for one chat's agent. */
export interface OfferedTools {
  /** The MCP server's name. */
  server: string
  /** The package's name. */
  extension: string
  tools: {
    name: string
    description: string
    inputSchema: AgentToolInput
    readOnly: boolean
    run(
      input: Record<string, unknown>,
      caller: { workspaceId: string; sessionId: string },
    ): Promise<string>
  }[]
}

/** The host of an extension's page addresses, and the name its data is kept under. */
export const extensionId = (name: string) =>
  createHash('sha256').update(name).digest('hex').slice(0, 32)

interface Running {
  /** Settles once it has activated, or failed to. */
  ready: Promise<void>
  fail(reason: string): void
  call(call: HostCall, timeout: number): Promise<unknown>
  send(message: ToHost): void
  stop(): Promise<void>
}

interface Extension extends InstalledExtension {
  id: string
  /** Undefined if its package.json can't be used; `error` says why. */
  manifest: ExtensionManifest | undefined
  status: ExtensionStatus
  error: string | null
  running: Running | undefined
  /** Events it's to hear once it has started. */
  waiting: ToHost[]
}

const DialogOptions = z
  .array(z.object({ value: z.string().max(500), label: z.string().max(200) }))
  .max(50)

async function readManifest(folder: string) {
  const text = await readFile(join(folder, 'package.json'), 'utf8')
  return ExtensionManifest.safeParse((JSON.parse(text) as { batonstand?: unknown }).batonstand)
}

export function createExtensionManager(options: ExtensionManagerOptions) {
  const { store, secrets, notices } = options
  const timeouts = { ...TIMEOUTS, ...options.timeouts }
  const extensions = new Map<string, Extension>()
  const listeners = new Set<(event: ExtensionEvent) => void>()
  let closed = false
  let started = false

  /** The tools it declared and was allowed. */
  const toolsOf = ({ manifest, permissionsGranted }: Extension): AgentToolDeclaration[] =>
    manifest?.contributes.agentTools.filter((tool) =>
      permissionsGranted.includes(toolPermission(tool)),
    ) ?? []
  /** What was last offered, to see when that changes. */
  let offered = '[]'

  const emit = (event: ExtensionEvent) => {
    for (const listener of listeners) listener(event)
  }
  const changed = () => emit({ type: 'changed' })

  const settingsOf = async ({ id, manifest }: Extension) => {
    const stored = (await store.read(id)).settings
    const values: Record<string, SettingValue> = {}
    for (const [key, setting] of Object.entries(manifest?.contributes.settings ?? {})) {
      const own = stored[key]
      // A value from before the setting changed its type doesn't count.
      const value = typeof own === setting.type ? own : setting.default
      if (value !== undefined) values[key] = value
    }
    return values
  }

  /** Questions waiting for the user, by id. */
  const dialogs = new Map<
    string,
    {
      extension: Asking
      dialog: ExtensionDialog
      fromApp: boolean
      answer: (values: Record<string, string> | null) => void
      /** What its searches have found, by field: those a search found may be chosen. */
      found: Map<string, Set<string>>
    }
  >()
  const asking = (extension: Asking) =>
    [...dialogs.values()].some((open) => open.extension === extension)
  /** How many of each one's questions have been closed. */
  const closedQuestions = new WeakMap<Asking, number>()
  const closedFor = (extension: Asking) => closedQuestions.get(extension) ?? 0

  function ask(extension: Asking, dialog: ExtensionDialog, fromApp = false) {
    if (asking(extension)) throw new Error('It already has a dialog open.')
    const id = randomUUID()
    return new Promise<Record<string, string> | null>((resolve) => {
      dialogs.set(id, {
        extension,
        dialog,
        fromApp,
        found: new Map(),
        answer: (values) => {
          dialogs.delete(id)
          closedQuestions.set(extension, closedFor(extension) + 1)
          emit({ type: 'dialogClosed', id })
          resolve(values)
        },
      })
      emit({ type: 'dialog', id, name: extension.name, dialog, ...(fromApp && { fromApp }) })
    })
  }

  /** Start-a-change dialogs waiting for the user, by id. */
  const starts = new Map<
    string,
    {
      extension: Asking
      request: StartChangeRequest
      answer: (answer: StartChangeAnswer | null) => void
    }
  >()

  function askStart(extension: Asking, request: StartChangeRequest) {
    if ([...starts.values()].some((open) => open.extension === extension)) {
      throw new Error('It already has a change being started.')
    }
    const id = randomUUID()
    return new Promise<StartChangeAnswer | null>((resolve) => {
      starts.set(id, {
        extension,
        request,
        answer: (answer) => {
          starts.delete(id)
          emit({ type: 'startChangeClosed', id })
          resolve(answer)
        },
      })
      emit({ type: 'startChange', id, name: extension.name, request })
    })
  }

  const handle = createRequestHandler({
    store,
    secrets,
    notices,
    fetch: options.fetch,
    github: options.github,
    generate: options.generate,
    app: () => options.app?.(),
    emit,
    ask,
    askStart,
  })

  const stale = (extension: Extension) => closed || extensions.get(extension.name) !== extension

  /** A process for an extension, made its `running` one and listened to. */
  async function start(extension: Extension): Promise<Running> {
    const process = await options.spawn(extension.name)
    if (stale(extension)) {
      process.port.close()
      process.kill()
      throw new ProtocolError('extension_failed', 'It was turned off.')
    }
    let nextId = 0
    /** Askings it hasn't answered. Counted, not timed: a sleeping Mac answers nothing. */
    let unanswered = 0
    let heartbeat: NodeJS.Timeout | undefined
    /** Set once this process is being stopped, on purpose or not. */
    let over = false
    const calls = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
    const activated = Promise.withResolvers<void>()
    activated.promise.catch(() => {})

    const send = (message: ToHost) => {
      if (!over) process.port.postMessage(message)
    }
    const end = (reason: string) => {
      over = true
      clearInterval(heartbeat)
      for (const open of dialogs.values()) {
        if (open.extension === extension) open.answer(null)
      }
      for (const open of starts.values()) {
        if (open.extension === extension) open.answer(null)
      }
      const error = new ProtocolError('extension_failed', reason)
      activated.reject(error)
      for (const waiting of calls.values()) waiting.reject(error)
      calls.clear()
      process.port.close()
      process.kill()
    }
    const fail = (reason: string) => {
      if (over) return
      end(reason)
      // One being turned off is allowed to go.
      if (extension.running !== running) return
      extension.running = undefined
      extension.status = 'failed'
      extension.error = reason
      console.warn(`[extensions] ${extension.name}: ${reason}`)
      notices?.post({
        tone: 'warning',
        text: `${extension.name} stopped working. ${reason}`,
        plugins: true,
      })
      changed()
    }
    const call = (wanted: HostCall, timeout: number) => {
      const id = nextId++
      const answer = Promise.withResolvers<unknown>()
      if (over) answer.reject(new ProtocolError('extension_failed', 'It has stopped.'))
      let timer: NodeJS.Timeout
      const wait = () => {
        const closed = closedFor(extension)
        timer = setTimeout(() => {
          // Time the user spends with its dialog isn't its own: once a question is closed,
          // it has its full time again.
          const questioned = asking(extension) || closedFor(extension) !== closed
          if (questioned && wanted.method !== 'deactivate') {
            wait()
            return
          }
          calls.delete(id)
          answer.reject(new ProtocolError('extension_failed', 'It took too long to answer.'))
        }, timeout)
      }
      wait()
      calls.set(id, answer)
      send({ type: 'call', id, call: wanted })
      return answer.promise.finally(() => clearTimeout(timer))
    }
    const running: Running = {
      ready: activated.promise,
      fail,
      call,
      send,
      async stop() {
        if (over) return
        await call({ method: 'deactivate' }, timeouts.deactivate).catch((error: Error) =>
          console.warn(`[extensions] ${extension.name} didn’t deactivate:`, error.message),
        )
        if (!over) end('It was turned off.')
      },
    }
    extension.running = running

    process.port.on('message', ({ data }) => {
      const parsed = FromHost.safeParse(data)
      if (over || !parsed.success) return
      const message = parsed.data
      switch (message.type) {
        case 'ready':
          activated.resolve()
          break
        case 'failed':
          fail(`It failed to start: ${message.error}`)
          break
        case 'pong':
          unanswered = 0
          break
        case 'result': {
          const waiting = calls.get(message.id)
          calls.delete(message.id)
          if (message.ok) waiting?.resolve(message.value)
          else {
            waiting?.reject(new ProtocolError('extension_failed', message.error ?? 'It failed.'))
          }
          break
        }
        case 'request':
          void handle(extension, message.method, message.params).then(
            (value) => send({ type: 'result', id: message.id, ok: true, value }),
            (error: Error) =>
              send({ type: 'result', id: message.id, ok: false, error: error.message }),
          )
          break
      }
    })
    process.port.on('close', () => fail('It crashed.'))
    void process.exited.then(() => fail('It crashed.'))
    process.port.start()

    heartbeat = setInterval(() => {
      if (unanswered >= timeouts.missed) {
        fail('It stopped responding.')
        return
      }
      unanswered += 1
      send({ type: 'ping' })
    }, timeouts.ping)
    heartbeat.unref?.()

    return running
  }

  /** Starts under way, so two needs of one extension make one process. */
  const starting = new Map<Extension, Promise<Running>>()

  async function boot(extension: Extension, manifest: ExtensionManifest): Promise<Running> {
    extension.status = 'starting'
    extension.error = null
    changed()
    try {
      const init: Extract<ToHost, { type: 'init' }>['extension'] = {
        name: extension.name,
        version: extension.version,
        main: join(extension.folder, manifest.main),
        storageDir: await store.filesDir(extension.id),
        settings: await settingsOf(extension),
        contextDir: contextDirectory(extension.name, extension.id),
        permissions: extension.permissionsGranted,
        // Declaring any keeps its database to them, whether or not they were granted.
        restrictTables: manifest.contributes.tables.length > 0,
        tables: manifest.contributes.tables.filter((table) =>
          extension.permissionsGranted.includes(tablePermission(table)),
        ),
      }
      const running = await start(extension)
      running.send({ type: 'init', extension: init })
      const timer = setTimeout(() => running.fail('It took too long to start.'), timeouts.activate)
      try {
        await running.ready
      } finally {
        clearTimeout(timer)
      }
      extension.status = 'running'
      changed()
      // What happened while it was starting.
      for (const missed of extension.waiting.splice(0)) running.send(missed)
      return running
    } catch (error) {
      // A process that failed has said why already.
      if (extension.status === 'starting') {
        extension.status = stale(extension) ? 'stopped' : 'failed'
        extension.error = stale(extension) ? null : (error as Error).message
        changed()
      }
      throw new ProtocolError('extension_failed', (error as Error).message)
    }
  }

  /** The extension running and activated, started if it isn't. */
  async function activate(extension: Extension): Promise<Running> {
    if (extension.status === 'failed' || !extension.manifest) {
      throw new ProtocolError(
        'extension_failed',
        `${extension.name} isn’t working. ${extension.error ?? ''} Restart it in Settings → Installed plugins.`,
      )
    }
    if (extension.running && extension.status === 'running') return extension.running
    let under = starting.get(extension)
    if (!under) {
      under = boot(extension, extension.manifest).finally(() => starting.delete(extension))
      starting.set(extension, under)
    }
    return under
  }

  async function stop(extension: Extension): Promise<void> {
    extension.waiting = []
    await starting.get(extension)?.catch(() => {})
    const { running } = extension
    extension.running = undefined
    extension.status = 'stopped'
    extension.error = null
    await running?.stop()
  }

  const find = (name: string) => {
    const extension = extensions.get(name)
    if (!extension) throw new ProtocolError('not_found', `${name} isn’t turned on.`)
    return extension
  }

  const declared = (extension: Extension, kind: 'pages' | 'commands', id: string) => {
    if (!extension.manifest?.contributes[kind].some((item) => item.id === id)) {
      throw new ProtocolError('not_found', `${extension.name} has no ${id}.`)
    }
  }

  async function boardOf(name: string, page: string) {
    await loading
    const extension = find(name)
    const board = extension.manifest?.contributes.boards.find((one) => one.id === page)
    if (!board) throw new ProtocolError('not_found', `${name} has no board ${page}.`)
    return { extension, provider: board.provider }
  }

  /** Brings what's loaded in line with what's installed. One at a time. */
  async function load(): Promise<void> {
    if (closed) return
    const wanted = await options.installed()
    const leaving = [...extensions.values()].filter((old) => {
      const now = wanted.find((one) => one.name === old.name)
      if (!now || now.version !== old.version || now.folder !== old.folder) return true
      if (now.installedAt !== old.installedAt) return true
      return now.permissionsGranted.join('\n') !== old.permissionsGranted.join('\n')
    })
    for (const old of leaving) extensions.delete(old.name)
    await Promise.all(leaving.map(stop))

    const arrived: Extension[] = []
    for (const one of wanted) {
      if (extensions.has(one.name)) continue
      let manifest: ExtensionManifest | undefined
      let error: string | null = null
      try {
        const read = await readManifest(one.folder)
        if (read.success) manifest = read.data
        else error = `Its package.json can’t be used: ${describeZodError(read.error)}`
      } catch (cause) {
        error = `Its package.json can’t be read: ${(cause as Error).message}`
      }
      const extension: Extension = {
        ...one,
        id: extensionId(one.name),
        manifest,
        status: manifest ? 'stopped' : 'failed',
        error,
        running: undefined,
        waiting: [],
      }
      extensions.set(one.name, extension)
      arrived.push(extension)
    }
    await options.servePages(
      [...extensions.values()].flatMap(({ id, folder, manifest }) =>
        manifest?.ui ? [{ id, root: join(folder, manifest.ui) }] : [],
      ),
    )
    changed()
    const offering = JSON.stringify(
      [...extensions.values()]
        .filter((one) => toolsOf(one).length > 0)
        .map((one) => [one.name, one.version, one.installedAt, toolsOf(one)])
        .sort(),
    )
    if (offering !== offered) {
      offered = offering
      options.onToolsChanged?.()
    }
    // Where things stand, before anything that may hear of changes to them starts.
    await options.onLoaded?.()
    for (const extension of arrived) {
      if (extension.manifest?.activationEvents.includes('onStartup')) {
        // Its failure shows on it.
        activate(extension).catch(() => {})
      }
    }
    if (!started) {
      started = true
      options.onStarted?.({ extensions: extensions.size })
    }
  }

  /** Runs one of the tools offered to an agent, if it's still offered where the agent is. */
  async function runTool(
    name: string,
    tool: AgentToolDeclaration,
    input: Record<string, unknown>,
    caller: { workspaceId: string; sessionId: string },
  ): Promise<string> {
    await loading
    const extension = extensions.get(name)
    // The permission says whether it asks first, so it must be the one the chat was given.
    if (!extension?.permissionsGranted.includes(toolPermission(tool))) {
      throw new Error(`${name} no longer offers ${tool.name}.`)
    }
    if (options.offInWorkspace?.(name, caller.workspaceId)) {
      throw new Error(`${name} is turned off in this repository.`)
    }
    const running = await activate(extension)
    const answer = await running.call(
      { method: 'agentTool', tool: tool.name, input, caller },
      timeouts.call,
    )
    const text = z.string().parse(answer)
    return text.length > MOST_ANSWER
      ? `${text.slice(0, MOST_ANSWER)}\n\n[Cut short: the rest is left out.]`
      : text
  }

  let loading: Promise<unknown> = Promise.resolve()
  const reconcile = (): Promise<void> => {
    const next = loading.then(load, load)
    loading = next.catch(() => {})
    return next
  }

  return {
    reconcile,
    async list(): Promise<{ extensions: ExtensionInfo[] }> {
      await loading
      const all = [...extensions.values()].sort((a, b) => a.name.localeCompare(b.name))
      return {
        extensions: await Promise.all(
          all.map(async (extension) => {
            const contributes = extension.manifest?.contributes
            const state = await store.read(extension.id)
            const stored = state.settings
            return {
              name: extension.name,
              version: extension.version,
              id: extension.id,
              status: extension.status,
              error: extension.error,
              pages: (contributes?.pages ?? []).map((page) => ({
                id: page.id,
                title: page.title,
                icon: page.icon ?? null,
                sidebar: contributes?.sidebar.some((s) => s.page === page.id) ?? false,
                board: contributes?.boards.some((b) => b.id === page.id) ?? false,
              })),
              mentions: (contributes?.mentions.length ?? 0) > 0,
              addresses: extension.permissionsGranted.includes(CHOSEN_ADDRESSES)
                ? state.addresses
                : [],
              commands: contributes?.commands ?? [],
              settings: Object.entries(contributes?.settings ?? {}).map(([key, setting]) => {
                const own = stored[key]
                return {
                  key,
                  type: setting.type,
                  title: setting.title ?? key,
                  description: setting.description ?? null,
                  value: own !== undefined && typeof own === setting.type ? own : null,
                  default: setting.default ?? null,
                }
              }),
            }
          }),
        ),
      }
    },
    async openPage(name: string, page: string): Promise<void> {
      await loading
      const extension = find(name)
      declared(extension, 'pages', page)
      await activate(extension)
    },
    async runCommand(name: string, command: string): Promise<void> {
      await loading
      const extension = find(name)
      declared(extension, 'commands', command)
      try {
        const running = await activate(extension)
        await running.call({ method: 'command', command }, timeouts.call)
      } catch (error) {
        // Run from the palette, which has closed: said where it'll be seen.
        notices?.post({
          tone: 'warning',
          text: `${name}: ${command} failed. ${(error as Error).message}`,
        })
        throw error
      }
    },
    async pageRequest(name: string, page: string, message: unknown): Promise<unknown> {
      await loading
      const extension = find(name)
      declared(extension, 'pages', page)
      const running = await activate(extension)
      return running.call({ method: 'pageRequest', page, message }, timeouts.call)
    },
    async setSetting(name: string, key: string, value: SettingValue | null): Promise<void> {
      await loading
      const extension = find(name)
      const setting = extension.manifest?.contributes.settings[key]
      if (!setting) throw new ProtocolError('not_found', `${name} has no setting ${key}.`)
      if (value !== null && typeof value !== setting.type) {
        throw new ProtocolError('invalid_input', `${key} takes a ${setting.type}.`)
      }
      await store.update(extension.id, (state) => {
        const { [key]: _old, ...settings } = state.settings
        return { ...state, settings: value === null ? settings : { ...settings, [key]: value } }
      })
      extension.running?.send({
        type: 'settings',
        settings: await settingsOf(extension),
        changed: key,
      })
      changed()
    },
    /** Takes back an address the user allowed: it's asked about again if it's wanted. */
    async forgetAddress(name: string, address: string): Promise<void> {
      await loading
      await store.update(find(name).id, (state) => ({
        ...state,
        addresses: state.addresses.filter((one) => one !== address),
      }))
      changed()
    },
    async restart(name: string): Promise<void> {
      await loading
      const extension = find(name)
      await stop(extension)
      changed()
      // One whose package.json can't be used stays failed.
      if (!extension.manifest) {
        extension.status = 'failed'
        extension.error = 'Its package.json can’t be used.'
        changed()
      }
      await activate(extension)
    },
    /** Whether any extension may hear of anything. */
    wantsEvents: () =>
      [...extensions.values()].some((extension) =>
        extension.permissionsGranted.some((p) => p.startsWith('events:')),
      ),
    /** Tells each extension allowed to hear it that's running, or starting. */
    deliver(
      name: ExtensionEventName,
      event: object,
      scope: UsageScope = event,
      /** A change's workspaces: turned off in all of them, it hears nothing of the change. */
      members?: string[],
    ): void {
      const { workspaceId, repoId } = scope
      for (const extension of extensions.values()) {
        if (!extension.permissionsGranted.includes(eventPermission(name))) continue
        // What happens to a change names its workspaces.
        if (isChangeEvent(name) && !extension.permissionsGranted.includes('changes:read')) continue
        if (workspaceId && options.offInWorkspace?.(extension.name, workspaceId)) continue
        if (repoId && options.offIn?.(extension.name, repoId)) continue
        if (
          members?.length &&
          members.every((member) => options.offInWorkspace?.(extension.name, member))
        ) {
          continue
        }
        const message: ToHost = { type: 'event', name, event }
        if (extension.status === 'running') extension.running?.send(message)
        else if (extension.status === 'starting' && extension.waiting.length < 100) {
          extension.waiting.push(message)
        }
      }
    },
    /** The questions still waiting, for a window that has just arrived. */
    openDialogs: (): ExtensionEvent[] => [
      ...[...dialogs].map(([id, { extension, dialog, fromApp }]) => ({
        type: 'dialog' as const,
        id,
        name: extension.name,
        dialog,
        ...(fromApp && { fromApp }),
      })),
      ...[...starts].map(([id, { extension, request }]) => ({
        type: 'startChange' as const,
        id,
        name: extension.name,
        request,
      })),
    ],
    answerStart(id: string, answer: StartChangeAnswer | null): void {
      const open = starts.get(id)
      if (!open) throw new ProtocolError('not_found', 'That question no longer stands.')
      open.answer(answer)
    },
    /** What an open dialog's searchable field offers for what's typed. */
    async searchDialog(id: string, field: string, query: string) {
      const open = dialogs.get(id)
      if (!open) throw new ProtocolError('not_found', 'That question no longer stands.')
      if (open.fromApp || !open.dialog.fields.some((one) => one.id === field && one.search)) {
        throw new ProtocolError('invalid_input', 'That field can’t be searched.')
      }
      const running = extensions.get(open.extension.name)?.running
      if (!running) throw new ProtocolError('extension_failed', 'The extension isn’t running.')
      const answer = DialogOptions.safeParse(
        await running.call({ method: 'dialogSearch', field, query }, timeouts.call),
      )
      if (!answer.success) {
        throw new ProtocolError(
          'extension_failed',
          `Its search gave ${describeZodError(answer.error)}`,
        )
      }
      const known = open.found.get(field) ?? new Set<string>()
      for (const { value } of answer.data) known.add(value)
      open.found.set(field, known)
      return answer.data
    },
    answerDialog(id: string, values: Record<string, string> | null): void {
      const open = dialogs.get(id)
      if (!open) throw new ProtocolError('not_found', 'That question no longer stands.')
      if (values === null) {
        open.answer(null)
        return
      }
      const answered: Record<string, string> = {}
      for (const field of open.dialog.fields) {
        const value = Object.hasOwn(values, field.id) ? (values[field.id] ?? '') : ''
        const known =
          field.options?.some((option) => option.value === value) ||
          open.found.get(field.id)?.has(value)
        if (field.required && value.trim() === '') {
          throw new ProtocolError('invalid_input', `${field.label} is needed.`)
        }
        if (field.type === 'select' && value !== '' && !known) {
          throw new ProtocolError('invalid_input', `${field.label} isn’t one of its choices.`)
        }
        answered[field.id] = value
      }
      open.answer(answered)
    },
    async board(name: string, page: string) {
      const { extension, provider } = await boardOf(name, page)
      const running = await activate(extension)
      const answer = await running.call({ method: 'board', provider }, timeouts.call)
      const board = BoardData.safeParse(answer)
      if (!board.success) {
        throw new ProtocolError(
          'extension_failed',
          `${name}’s board can’t be shown: ${describeZodError(board.error)}`,
        )
      }
      return board.data
    },
    async moveCard(name: string, page: string, cardId: string, columnId: string) {
      const { extension, provider } = await boardOf(name, page)
      const running = await activate(extension)
      await running.call({ method: 'moveCard', provider, cardId, columnId }, timeouts.call)
    },
    async cardDetails(name: string, page: string, cardId: string) {
      const { extension, provider } = await boardOf(name, page)
      const running = await activate(extension)
      const answer = await running.call({ method: 'cardDetails', provider, cardId }, timeouts.call)
      if (answer === null || answer === undefined) return null
      const details = BoardCardDetails.safeParse(answer)
      if (!details.success) {
        throw new ProtocolError(
          'extension_failed',
          `${name}’s card can’t be shown: ${describeZodError(details.error)}`,
        )
      }
      return details.data
    },
    async cardAction(name: string, page: string, cardId: string, actionId: string) {
      const { extension, provider } = await boardOf(name, page)
      const running = await activate(extension)
      await running.call({ method: 'cardAction', provider, cardId, actionId }, timeouts.call)
    },
    async laneAction(name: string, page: string, laneId: string, actionId: string) {
      const { extension, provider } = await boardOf(name, page)
      const running = await activate(extension)
      await running.call({ method: 'laneAction', provider, laneId, actionId }, timeouts.call)
    },
    async setBoardOption(name: string, page: string, optionId: string, value: string) {
      const { extension, provider } = await boardOf(name, page)
      const running = await activate(extension)
      await running.call({ method: 'setBoardOption', provider, optionId, value }, timeouts.call)
    },
    async openBoardSettings(name: string, page: string) {
      const { extension, provider } = await boardOf(name, page)
      const running = await activate(extension)
      await running.call({ method: 'boardSettings', provider }, timeouts.call)
    },
    /** The tools to give an agent working in a repository, by extension. */
    async agentTools(repositoryId: string): Promise<OfferedTools[]> {
      await loading
      return [...extensions.values()]
        .filter((one) => !options.offIn?.(one.name, repositoryId))
        .flatMap((one) => {
          const tools = toolsOf(one).map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            readOnly: tool.readOnly,
            run: (
              input: Record<string, unknown>,
              caller: { workspaceId: string; sessionId: string },
            ) => runTool(one.name, tool, input, caller),
          }))
          return tools.length > 0
            ? { server: extensionServerName(one.name, one.id), extension: one.name, tools }
            : []
        })
    },
    /** What every mention provider finds. One that fails or dawdles finds nothing. */
    async searchMentions(query: string, repositoryId?: string) {
      await loading
      const asked = [...extensions.values()]
        .filter((extension) => extension.status !== 'failed')
        .filter((one) => !(repositoryId && options.offIn?.(one.name, repositoryId)))
        .flatMap((extension) =>
          (extension.manifest?.contributes.mentions ?? []).map(({ provider }) => ({
            extension,
            provider,
          })),
        )
      const found = await Promise.all(
        asked.map(async ({ extension, provider }) => {
          try {
            const running = await activate(extension)
            const answer = await running.call(
              { method: 'searchMentions', provider, query },
              timeouts.search,
            )
            return z
              .array(MentionResult)
              .parse(answer)
              .map((result) => ({
                ...result,
                name: extension.name,
                extension: extension.id,
                provider,
              }))
          } catch (error) {
            console.warn(`[extensions] ${extension.name} couldn’t search:`, error)
            return []
          }
        }),
      )
      return { results: found.flat() }
    },
    /**
     * What a message mentions just by holding it: text matching a provider's `pattern`, for the
     * extensions allowed to be shown it.
     */
    async typedMentions(workspaceId: string, message: string): Promise<ExtensionMention[]> {
      await loading
      const found = [...extensions.values()]
        .filter((one) => one.status !== 'failed')
        .filter((one) => !options.offInWorkspace?.(one.name, workspaceId))
        .filter((one) => one.permissionsGranted.includes('workspaceContext'))
        .flatMap((one) =>
          (one.manifest?.contributes.mentions ?? []).flatMap(({ provider, pattern }) =>
            pattern && one.permissionsGranted.includes(messagePermission(pattern))
              ? typedMatches(pattern, message).map((item) => ({
                  extension: one.id,
                  provider,
                  item,
                }))
              : [],
          ),
        )
      return found.slice(0, MOST_TYPED)
    },
    /**
     * Saves what a mention points at into a workspace, for its agent. Returns the file's path
     * from the workspace's folder. A `typed` one may well be nothing of the extension's, so it
     * isn't waited for as long.
     */
    async resolveMention(
      workspaceId: string,
      { extension: id, provider, item }: ExtensionMention,
      typed = false,
    ) {
      await loading
      const extension = [...extensions.values()].find((one) => one.id === id)
      if (!extension?.manifest?.contributes.mentions.some((m) => m.provider === provider)) {
        throw new ProtocolError('not_found', 'The extension for it isn’t turned on.')
      }
      const app = options.app?.()
      if (!app || !extension.permissionsGranted.includes('workspaceContext')) {
        throw new ProtocolError('invalid_input', `${extension.name} may not add files.`)
      }
      if (options.offInWorkspace?.(extension.name, workspaceId)) {
        throw new ProtocolError(
          'invalid_input',
          `${extension.name} is turned off in this repository.`,
        )
      }
      const running = await activate(extension)
      const answer = await running.call(
        { method: 'resolveMention', provider, item },
        typed ? timeouts.search : timeouts.resolve,
      )
      const found = z.object({ filename: ContextPath, contents: ContextFile.shape.contents })
      const file = found.nullable().parse(answer)
      if (!file) throw new ProtocolError('not_found', `${extension.name} has no ${item}.`)
      return app.writeContext(extension.name, contextDirectory(extension.name, id), workspaceId, {
        path: file.filename,
        contents: file.contents,
      })
    },
    /** Deletes what was kept for an extension that has been removed. */
    async forget(name: string): Promise<void> {
      await reconcile()
      const id = extensionId(name)
      for (const key of (await store.read(id)).secretKeys) {
        await secrets.delete(secretName(id, key))
      }
      await store.remove(id)
    },
    watch(listener: (event: ExtensionEvent) => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    /** Deactivates every extension: the app is quitting. */
    async close(): Promise<void> {
      closed = true
      await Promise.all([...extensions.values()].map(stop))
    },
  }
}
export type ExtensionManager = ReturnType<typeof createExtensionManager>
