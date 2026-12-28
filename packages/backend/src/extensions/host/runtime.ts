import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  AgentTools,
  BoardProvider,
  Disposable,
  Extension,
  ExtensionContext,
  HttpRequest,
  Json,
  MentionProvider,
  SettingValue,
  Workspace,
} from '@batonstand/extension-api'
import type { MessagePortLike } from '../../transport.ts'
import type { HostCall, ToHost } from '../wire.ts'
import { createDatabase } from './database.ts'

/**
 * Runs one extension in its own process: loads its module, gives it its context, and passes
 * what it asks for to the app, which decides whether it may.
 */

export type Load = (path: string) => Promise<unknown>

type GitHubUser = NonNullable<Awaited<ReturnType<ExtensionContext['github']['user']>>>

const load: Load = (path) => import(/* @vite-ignore */ pathToFileURL(path).href)

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** A value as it will read on the other side; undefined becomes null. */
function asJson(value: unknown): Json {
  const text = JSON.stringify(value ?? null)
  if (text === undefined) throw new Error('Only JSON values can be sent.')
  return JSON.parse(text) as Json
}

function register<T>(map: Map<string, T>, id: string, value: T): Disposable {
  if (map.has(id)) throw new Error(`${id} is already registered.`)
  map.set(id, value)
  return {
    dispose: () => {
      if (map.get(id) === value) map.delete(id)
    },
  }
}

/** The body as bytes or text, and the type that goes with it. */
function requestFor({ method, headers, body }: HttpRequest) {
  const sent = Object.fromEntries(new Headers(headers))
  if (body instanceof URLSearchParams) {
    sent['content-type'] ??= 'application/x-www-form-urlencoded;charset=UTF-8'
    return { method, headers: sent, body: body.toString() }
  }
  return { method, headers: sent, body }
}

interface Answer {
  url: string
  status: number
  statusText: string
  headers: [string, string][]
  body: Uint8Array
}

function responseFor({ url, status, statusText, headers, body }: Answer): Response {
  const empty = [101, 204, 205, 304].includes(status)
  const response = new Response(empty ? null : new Uint8Array(body), {
    status,
    statusText,
    headers,
  })
  Object.defineProperty(response, 'url', { value: url })
  return response
}

export function runExtensionHost(port: MessagePortLike, loadModule: Load = load): void {
  let nextId = 0
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  const commands = new Map<string, () => unknown>()
  /** What the open dialog's searchable fields ask, by their ids. */
  const searches = new Map<string, (query: string) => Promise<{ value: string; label: string }[]>>()
  const pages = new Map<string, (message: Json) => unknown>()
  const boards = new Map<string, BoardProvider>()
  const mentions = new Map<string, MentionProvider>()
  const tools = new Map<string, Parameters<AgentTools['register']>[1]>()
  const listeners = new Map<string, Set<(event: never) => unknown>>()
  const watchers = new Set<(key: string) => void>()
  let settings: Record<string, SettingValue> = {}
  let extension: Partial<Extension> | undefined

  const request = <T>(method: string, params: unknown): Promise<T> => {
    const id = nextId++
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      port.postMessage({ type: 'request', id, method, params })
    })
  }
  const done = async (method: string, params: unknown) => {
    await request(method, params)
  }

  function contextFor(init: Extract<ToHost, { type: 'init' }>['extension']): ExtensionContext {
    const database = createDatabase(join(init.storageDir, 'data.sqlite'), init)
    return {
      name: init.name,
      version: init.version,
      commands: { register: (id, handler) => register(commands, id, handler) },
      settings: {
        get: (key) => (Object.hasOwn(settings, key) ? settings[key] : undefined),
        onDidChange: (handler) => {
          watchers.add(handler)
          return { dispose: () => watchers.delete(handler) }
        },
      },
      secrets: {
        get: async (key) => (await request<string | null>('secrets.get', { key })) ?? undefined,
        set: (key, value) => done('secrets.set', { key, value }),
        delete: (key) => done('secrets.delete', { key }),
      },
      storage: {
        kv: {
          get: async <T extends Json>(key: string) => {
            const found = await request<{ value: T } | null>('kv.get', { key })
            return found?.value
          },
          set: async (key, value) => done('kv.set', { key, value: asJson(value) }),
          delete: (key) => done('kv.delete', { key }),
          keys: () => request<string[]>('kv.keys', {}),
        },
        sqlite: database.open,
        createTable: database.createTable,
      },
      http: {
        fetch: async (url, wanted = {}) =>
          responseFor(await request('http.fetch', { url: String(url), ...requestFor(wanted) })),
        requestAccess: (address) => request('http.requestAccess', { address: String(address) }),
      },
      ui: {
        toast: (text, options) => done('ui.toast', { text, tone: options?.tone }),
        openPage: (id) => done('ui.openPage', { page: id }),
        openWorkspace: (id) => done('ui.openWorkspace', { workspaceId: id }),
        showDialog: async (dialog) => {
          // Functions don't cross: the app asks for a search by the field's id.
          searches.clear()
          const fields = dialog.fields?.map(({ search, ...field }) => {
            if (!search) return field
            searches.set(field.id, search)
            return { ...field, search: true }
          })
          try {
            return (
              (await request<Record<string, string> | null>('ui.showDialog', {
                ...dialog,
                fields,
              })) ?? undefined
            )
          } finally {
            searches.clear()
          }
        },
      },
      github: {
        graphql: (query, variables = {}) => request('github.graphql', { query, variables }),
        user: async () => (await request<GitHubUser | null>('github.user', {})) ?? undefined,
      },
      repositories: { list: () => request('repositories.list', {}) },
      workspaces: {
        list: (filter = {}) => request<Workspace[]>('workspaces.list', filter),
        get: (ids) => request<Workspace[]>('workspaces.get', { ids }),
        create: (workspace) => request('workspaces.create', workspace),
        setStatus: (id, status) => done('workspaces.setStatus', { workspaceId: id, status }),
      },
      changes: {
        list: (filter = {}) => request('changes.list', filter),
        get: (ids) => request('changes.get', { ids }),
        create: (change) => request('changes.create', change),
        addWorkspace: (changeId, workspace) =>
          request('changes.addWorkspace', { changeId, ...workspace }),
        start: async (ticket) => (await request('changes.start', ticket)) ?? undefined,
        setNotes: (changeId, text) => done('changes.setNotes', { changeId, text }),
        link: (changeId, refs) => request('changes.link', { changeId, refs }),
      },
      sessions: {
        create: (session) => request('sessions.create', session),
        send: (sessionId, text, options) =>
          done('sessions.send', { sessionId, text, mode: options?.mode }),
      },
      events: {
        on: (name, handler) => {
          const permission = `events:${name.startsWith('usage.') ? 'usage' : name}`
          if (!init.permissions.includes(permission)) {
            throw new Error(`This extension didn’t ask for the ${permission} permission.`)
          }
          if (name.startsWith('change.') && !init.permissions.includes('changes:read')) {
            throw new Error('This extension didn’t ask for the changes:read permission.')
          }
          const heard = listeners.get(name) ?? new Set()
          listeners.set(name, heard.add(handler))
          return { dispose: () => heard.delete(handler) }
        },
      },
      workspaceContext: {
        directory: init.contextDir,
        writeFile: (workspaceId, path, contents) =>
          request<string>('context.write', { workspaceId, path, contents }),
      },
      boards: {
        registerProvider: (id, provider) => {
          const registered = register(boards, id, provider)
          const watching = provider.onDidChange?.(() => {
            done('boards.changed', { provider: id }).catch((error) => console.error(error))
          })
          return {
            dispose: () => {
              watching?.dispose()
              registered.dispose()
            },
          }
        },
      },
      claude: {
        ask: ({ prompt, instructions }) => request('claude.ask', { prompt, instructions }),
      },
      mentions: { registerProvider: (id, provider) => register(mentions, id, provider) },
      agentTools: { register: (name, handler) => register(tools, name, handler) },
      pages: {
        register: (id, handler) => register(pages, id, handler),
        post: async (id, message) => done('pages.post', { page: id, message: asJson(message) }),
      },
    }
  }

  async function activate(init: Extract<ToHost, { type: 'init' }>['extension']) {
    settings = init.settings
    try {
      const module = (await loadModule(init.main)) as Partial<Extension> & {
        default?: Partial<Extension>
      }
      extension = typeof module.activate === 'function' ? module : module.default
      if (typeof extension?.activate !== 'function') {
        throw new Error('Its main module exports no activate function.')
      }
      await extension.activate(contextFor(init))
      port.postMessage({ type: 'ready' })
    } catch (error) {
      console.error(error)
      port.postMessage({ type: 'failed', error: said(error) })
    }
  }

  function registered<T>(map: Map<string, T>, id: string, what: string): T {
    const found = map.get(id)
    if (!found) throw new Error(`It registered no ${what} provider ${id}.`)
    return found
  }

  async function answer(call: HostCall): Promise<unknown> {
    switch (call.method) {
      case 'board': {
        const board = registered(boards, call.provider, 'board')
        return asJson({
          columns: await board.getColumns(),
          cards: await board.getCards(),
          lanes: (await board.getLanes?.()) ?? [],
          options: (await board.getOptions?.()) ?? [],
          actions: board.actions?.map(({ id, title }) => ({ id, title })) ?? [],
          movable: typeof board.moveCard === 'function',
          detailed: typeof board.getCardDetails === 'function',
          configurable: typeof board.openSettings === 'function',
        })
      }
      case 'moveCard': {
        const board = registered(boards, call.provider, 'board')
        if (!board.moveCard) throw new Error('Its cards can’t be moved.')
        await board.moveCard(call.cardId, call.columnId)
        return null
      }
      case 'cardDetails': {
        const board = registered(boards, call.provider, 'board')
        if (!board.getCardDetails) throw new Error('Its board shows no card’s details.')
        return asJson((await board.getCardDetails(call.cardId)) ?? null)
      }
      case 'cardAction': {
        const board = registered(boards, call.provider, 'board')
        if (!board.runAction) throw new Error('Its board runs no actions.')
        await board.runAction(call.actionId, call.cardId)
        return null
      }
      case 'laneAction': {
        const board = registered(boards, call.provider, 'board')
        if (!board.runLaneAction) throw new Error('Its board runs no actions on lanes.')
        await board.runLaneAction(call.actionId, call.laneId)
        return null
      }
      case 'setBoardOption': {
        const board = registered(boards, call.provider, 'board')
        if (!board.setOption) throw new Error('Its board offers no choices.')
        await board.setOption(call.optionId, call.value)
        return null
      }
      case 'boardSettings': {
        const board = registered(boards, call.provider, 'board')
        if (!board.openSettings) throw new Error('Its board has no settings.')
        await board.openSettings()
        return null
      }
      case 'searchMentions': {
        const provider = registered(mentions, call.provider, 'mention')
        return asJson((await provider.search(call.query)).slice(0, 20))
      }
      case 'resolveMention':
        return asJson(await registered(mentions, call.provider, 'mention').resolve(call.item))
      case 'agentTool': {
        const handler = tools.get(call.tool)
        if (!handler) throw new Error(`It registered no handler for the tool ${call.tool}.`)
        const answered = await handler(call.input as Record<string, Json>, call.caller)
        if (typeof answered !== 'string') throw new Error('A tool answers with text.')
        return answered
      }
      case 'command': {
        const handler = commands.get(call.command)
        if (!handler) throw new Error(`It registered no handler for ${call.command}.`)
        await handler()
        return null
      }
      case 'pageRequest': {
        const handler = pages.get(call.page)
        if (!handler) throw new Error(`It registered no handler for the page ${call.page}.`)
        return asJson(await handler(call.message as Json))
      }
      case 'dialogSearch': {
        const search = searches.get(call.field)
        if (!search) throw new Error(`The dialog has no search in ${call.field}.`)
        return asJson((await search(call.query)).slice(0, 50))
      }
      case 'deactivate':
        await extension?.deactivate?.()
        return null
    }
  }

  port.on('message', ({ data }) => {
    const message = data as ToHost
    switch (message.type) {
      case 'init':
        void activate(message.extension)
        break
      case 'call':
        void answer(message.call).then(
          (value) => port.postMessage({ type: 'result', id: message.id, ok: true, value }),
          (error) => {
            console.error(error)
            port.postMessage({ type: 'result', id: message.id, ok: false, error: said(error) })
          },
        )
        break
      case 'result': {
        const waiting = pending.get(message.id)
        pending.delete(message.id)
        if (message.ok) waiting?.resolve(message.value)
        else waiting?.reject(new Error(message.error))
        break
      }
      case 'settings':
        settings = message.settings
        for (const watcher of watchers) {
          try {
            watcher(message.changed)
          } catch (error) {
            console.error(error)
          }
        }
        break
      case 'event':
        for (const heard of listeners.get(message.name) ?? []) {
          void (async () => heard(message.event as never))().catch((error) => console.error(error))
        }
        break
      case 'ping':
        port.postMessage({ type: 'pong' })
        break
    }
  })
}
