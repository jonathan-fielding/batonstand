import {
  CHOSEN_ADDRESSES,
  ContributionId,
  describeZodError,
  ExtensionDialog,
  type ExtensionEvent,
  type ExtensionManifest,
  grantedNetwork,
  networkAllows,
  requestableOrigin,
  type StartChangeAnswer,
  type StartChangeRequest,
  storageKey,
  WORKSPACE_STATUSES,
} from '@batonstand/protocol'
import { z } from 'zod'
import type { Notices } from '../notices.ts'
import type { Secrets } from '../secrets.ts'
import { createRateLimiter } from '../sessions/control-tools.ts'
import type { GenerateText } from '../sessions/naming.ts'
import type { ExtensionApp } from './app.ts'
import { ContextFile, contextDirectory } from './context-files.ts'
import { guardedFetch, HttpRequestParams } from './http.ts'
import type { ExtensionStore } from './store.ts'

/**
 * What an extension asks of the app from its process, each checked against what it was allowed.
 * This is where permissions are enforced.
 */

/** Who's asking. */
export interface Asking {
  name: string
  id: string
  manifest: ExtensionManifest | undefined
  permissionsGranted: string[]
}

/** The app's GitHub sign-in, as extensions may use it: they're never given the token. */
export interface ExtensionGitHub {
  /** The token for whichever sign-in the user chose; undefined when signed out. */
  token(): Promise<string | undefined>
  status(): { state: string; source: 'app' | 'gh' | 'token'; login?: string }
  /** Asks GitHub about the sign-in: until something does, the status is "signed out". */
  check(): Promise<{ state: string; source: 'app' | 'gh' | 'token'; login?: string }>
  /** GitHub refused the token: the app checks it again, and asks the user to sign in if so. */
  reportUnauthorized(): void
  /** `https://api.github.com`; tests point it elsewhere. */
  api?: string
}

/** How long GitHub is waited for, within the time the extension's own call has. */
const GITHUB_TIMEOUT_MS = 30_000
/** The most of GitHub's answer passed on, as `http.fetch` allows. */
const GITHUB_MOST_BYTES = 10 * 1024 * 1024

export interface RequestContext {
  store: ExtensionStore
  secrets: Secrets
  notices?: Notices
  fetch?: typeof fetch
  /** The app's GitHub sign-in; without it, extensions' GitHub requests are refused. */
  github?: ExtensionGitHub
  generate?: GenerateText
  /** The app's workspaces and chats, once it can be asked. */
  app: () => ExtensionApp | undefined
  emit: (event: ExtensionEvent) => void
  /**
   * Shows a dialog for the extension, its own or the app's about it, and waits for the answer;
   * null if it was cancelled.
   */
  ask: (
    extension: Asking,
    dialog: ExtensionDialog,
    fromApp?: boolean,
  ) => Promise<Record<string, string> | null>
  /** Shows the start-a-change dialog for the extension's ticket; null if it was cancelled. */
  askStart: (extension: Asking, request: StartChangeRequest) => Promise<StartChangeAnswer | null>
}

const GITHUB_API = 'https://api.github.com'
const NOT_SIGNED_IN = 'Batonstand isn’t signed in to GitHub. Sign in under Settings → GitHub.'

export const secretName = (id: string, key: string) => `ext.${id}.${key}`

const id = z.string().min(1).max(100)
const text = z.string().trim().min(1).max(100_000)
const model = z.string().max(100).optional()
const title = z.string().trim().min(1).max(200).optional()
const status = z.enum(WORKSPACE_STATUSES)

const ref = z.object({
  kind: z.string().trim().min(1).max(50),
  key: z.string().trim().min(1).max(200),
  url: z
    .string()
    .max(2000)
    .refine((address) => /^https?:\/\/\S+$/i.test(address), 'must be an http or https address'),
  title: z.string().max(300).nullable().optional(),
})
const firstMessage = z.object({ message: text, model })

const SecretKey = z.object({ key: storageKey.max(100) })
const KvKey = z.object({ key: z.string().min(1).max(200) })
const Params = {
  'secrets.get': SecretKey,
  'secrets.set': SecretKey.extend({
    value: z
      .string()
      .min(1)
      .max(64 * 1024),
  }),
  'secrets.delete': SecretKey,
  'kv.get': KvKey,
  'kv.set': KvKey.extend({ value: z.json() }),
  'kv.delete': KvKey,
  'kv.keys': z.object({}),
  'http.fetch': HttpRequestParams,
  'http.requestAccess': z.object({ address: z.string().min(1).max(2000) }),
  'ui.toast': z.object({
    text: z.string().min(1).max(500),
    tone: z.enum(['info', 'success', 'warning']).default('info'),
  }),
  'ui.openPage': z.object({ page: ContributionId }),
  'ui.openWorkspace': z.object({ workspaceId: id }),
  'ui.showDialog': ExtensionDialog,
  'pages.post': z.object({ page: ContributionId, message: z.json() }),
  'boards.changed': z.object({ provider: ContributionId }),
  'claude.ask': z.object({ prompt: text, instructions: z.string().trim().min(1).max(20_000) }),
  'repositories.list': z.object({}),
  'workspaces.list': z.object({
    repositoryId: id.optional(),
    statuses: z.array(status).optional(),
    includeArchived: z.boolean().optional(),
  }),
  'workspaces.get': z.object({ ids: z.array(id).max(100) }),
  'workspaces.create': z.object({
    repositoryId: id,
    changeId: id.optional(),
    name: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/, 'letters, digits, ".", "_" and "-"')
      .optional(),
    branch: z.string().min(1).max(200).optional(),
    baseBranch: z.string().min(1).max(255).optional(),
    firstSession: z.object({ message: text, model, title }),
    files: z.array(ContextFile).max(20).default([]),
  }),
  'workspaces.setStatus': z.object({ workspaceId: id, status }),
  'changes.list': z.object({ includeArchived: z.boolean().optional() }),
  'changes.get': z.object({ ids: z.array(id).max(100) }),
  'changes.create': z.object({
    title,
    goal: z.string().trim().min(1).max(10_000).optional(),
    branch: z.string().min(1).max(200).optional(),
    repositories: z
      .array(z.object({ repositoryId: id, baseBranch: z.string().min(1).max(255).optional() }))
      .min(1)
      .max(20),
    refs: z.array(ref).max(50).optional(),
    firstMessage,
    files: z.array(ContextFile).max(20).default([]),
  }),
  'changes.addWorkspace': z.object({
    changeId: id,
    repositoryId: id,
    baseBranch: z.string().min(1).max(255).optional(),
    firstMessage,
    files: z.array(ContextFile).max(20).default([]),
  }),
  'changes.start': z.object({
    title,
    goal: z.string().max(20_000).default(''),
    refs: z.array(ref).max(50).default([]),
    repositoryIds: z.array(id).max(20).default([]),
    changeId: id.optional(),
    firstMessage: z.object({ message: text.optional(), model }).default({}),
    files: z.array(ContextFile).max(20).default([]),
  }),
  'changes.setNotes': z.object({ changeId: id, text: z.string().max(1024 * 1024) }),
  'changes.link': z.object({ changeId: id, refs: z.array(ref).min(1).max(50) }),
  'sessions.create': z.object({ workspaceId: id, title, message: text.optional(), model }),
  'sessions.send': z.object({
    sessionId: id,
    text,
    mode: z.enum(['queue', 'steer']).optional(),
  }),
  'context.write': ContextFile.extend({ workspaceId: id }),
  'github.graphql': z.object({
    query: z.string().trim().min(1).max(100_000),
    variables: z.record(z.string(), z.json()).default({}),
  }),
  'github.user': z.object({}),
}
type Method = keyof typeof Params

export function createRequestHandler(context: RequestContext) {
  const { store, secrets, notices, emit } = context
  /** The same limits agents' tools have, for each extension. */
  const limit = createRateLimiter()

  return async function handle(extension: Asking, method: string, raw: unknown): Promise<unknown> {
    if (!Object.hasOwn(Params, method)) throw new Error(`This version has no ${method}.`)
    const parsed = Params[method as Method].safeParse(raw)
    if (!parsed.success) throw new Error(`${method}: ${describeZodError(parsed.error)}`)
    const params = parsed.data as never
    const { id, manifest, name, permissionsGranted: granted } = extension

    /** One of these permissions, or the request is refused. */
    const needs = (...permissions: string[]) => {
      if (!permissions.some((permission) => granted.includes(permission))) {
        throw new Error(`This extension didn’t ask for the ${permissions[0]} permission.`)
      }
    }
    const ownPage = (page: string) => {
      if (!manifest?.contributes.pages.some((p) => p.id === page)) {
        throw new Error(`It has no page ${page}.`)
      }
    }
    const app = () => {
      const found = context.app()
      if (!found) throw new Error('Workspaces aren’t available.')
      return found
    }
    const signedIn = () => {
      if (!context.github) throw new Error('GitHub isn’t available.')
      return context.github
    }
    const directory = contextDirectory(name, id)
    /** Where it may connect: what it was installed with, and what the user has allowed since. */
    const reachable = async () => [
      ...grantedNetwork(granted),
      ...(granted.includes(CHOSEN_ADDRESSES) ? (await store.read(id)).addresses : []),
    ]

    const handlers: { [M in Method]: (input: z.output<(typeof Params)[M]>) => unknown } = {
      'secrets.get': async ({ key }) => {
        needs('secrets')
        return (await secrets.get(secretName(id, key))) ?? null
      },
      'secrets.set': async ({ key, value }) => {
        needs('secrets')
        // Noted first, so it can't be left behind when the extension is removed.
        await store.update(id, (state) => ({
          ...state,
          secretKeys: [...new Set([...state.secretKeys, key])],
        }))
        await secrets.set(secretName(id, key), value)
        return null
      },
      'secrets.delete': async ({ key }) => {
        needs('secrets')
        await secrets.delete(secretName(id, key))
        return null
      },
      'kv.get': async ({ key }) => {
        const { kv } = await store.read(id)
        const found = Object.hasOwn(kv, key) ? kv[key] : undefined
        return found === undefined ? null : { value: JSON.parse(found) }
      },
      'kv.set': async ({ key, value }) => {
        await store.update(id, (state) => ({
          ...state,
          kv: { ...state.kv, [key]: JSON.stringify(value) },
        }))
        return null
      },
      'kv.delete': async ({ key }) => {
        await store.update(id, (state) => {
          const { [key]: _gone, ...kv } = state.kv
          return { ...state, kv }
        })
        return null
      },
      'kv.keys': async () => Object.keys((await store.read(id)).kv),
      'http.fetch': async (request) => guardedFetch(await reachable(), request, context.fetch),
      'http.requestAccess': async ({ address }) => {
        needs(CHOSEN_ADDRESSES)
        const origin = requestableOrigin(address)
        if (!origin) {
          throw new Error('Only an https address, or http on this Mac, can be asked for.')
        }
        if (networkAllows(await reachable(), origin)) return true
        const dialog = ExtensionDialog.parse({
          title: 'Allow a connection?',
          message: `${name} asks to connect to ${origin}\n\nIt could send that address anything it has access to. Allow it only if you know the address.`,
          confirmLabel: 'Allow',
        })
        if ((await context.ask(extension, dialog, true)) === null) return false
        await store.update(id, (state) => ({
          ...state,
          addresses: [...new Set([...state.addresses, origin])],
        }))
        emit({ type: 'changed' })
        return true
      },
      'ui.toast': ({ text, tone }) => {
        // Named, so it can't pass for the app's own words.
        notices?.post({ tone, text: `${name}: ${text}` })
        return null
      },
      'ui.openPage': ({ page }) => {
        ownPage(page)
        emit({ type: 'openPage', name, page })
        return null
      },
      'ui.openWorkspace': async ({ workspaceId }) => {
        await app().workspace(name, workspaceId)
        emit({ type: 'openWorkspace', name, workspaceId })
        return null
      },
      'ui.showDialog': (dialog) => context.ask(extension, dialog),
      'pages.post': ({ page, message }) => {
        ownPage(page)
        emit({ type: 'pageMessage', name, page, message })
        return null
      },
      'boards.changed': ({ provider }) => {
        if (!manifest?.contributes.boards.some((board) => board.provider === provider)) {
          throw new Error(`It has no board from ${provider}.`)
        }
        emit({ type: 'boardChanged', name, provider })
        return null
      },
      'claude.ask': async ({ prompt, instructions }) => {
        needs('claude')
        const { generate } = context
        if (!generate) throw new Error('Claude isn’t available.')
        limit(id, 'SendSessionMessage')
        return generate({
          prompt,
          systemPrompt: instructions,
          // A folder of its own: nothing of the user's is where Claude starts.
          cwd: await store.filesDir(id),
          model: 'sonnet',
          // Within the time the extension's own call has.
          timeoutMs: 50_000,
        })
      },
      'repositories.list': () => {
        needs('workspaces:read', 'workspaces:create', 'changes:read', 'changes:create')
        return app().repositories(name)
      },
      'workspaces.list': async ({ repositoryId, statuses, includeArchived = false }) => {
        needs('workspaces:read')
        limit(id, 'ListWorkspaces')
        return (await app().workspaces(name, includeArchived)).filter(
          (workspace) =>
            (!repositoryId || workspace.repositoryId === repositoryId) &&
            (!statuses || statuses.includes(workspace.status)),
        )
      },
      'workspaces.get': async ({ ids }) => {
        needs('workspaces:read')
        limit(id, 'GetWorkspaces')
        return (await app().workspaces(name, true)).filter((workspace) =>
          ids.includes(workspace.id),
        )
      },
      'workspaces.create': (input) => {
        needs('workspaces:create')
        if (input.files.length > 0) needs('workspaceContext')
        limit(id, 'CreateWorkspace')
        return app().createWorkspace(name, directory, input)
      },
      'workspaces.setStatus': async ({ workspaceId, status }) => {
        needs('workspaces:update')
        await app().setStatus(name, workspaceId, status)
        return null
      },
      'changes.list': async ({ includeArchived = false }) => {
        needs('changes:read')
        limit(id, 'ListWorkspaces')
        return app().changes(name, includeArchived)
      },
      'changes.get': async ({ ids }) => {
        needs('changes:read')
        limit(id, 'GetWorkspaces')
        return (await app().changes(name, true)).filter((change) => ids.includes(change.id))
      },
      'changes.create': (input) => {
        needs('changes:create')
        if (input.files.length > 0) needs('workspaceContext')
        limit(id, 'CreateWorkspace')
        return app().createChange(name, directory, input)
      },
      'changes.addWorkspace': (input) => {
        needs('changes:create')
        if (input.files.length > 0) needs('workspaceContext')
        limit(id, 'CreateWorkspace')
        return app().addWorkspace(name, directory, input)
      },
      'changes.start': async (input) => {
        needs('changes:create')
        if (input.files.length > 0) needs('workspaceContext')
        const answer = await context.askStart(extension, {
          ...(input.title && { title: input.title }),
          goal: input.goal,
          refs: input.refs,
          repositoryIds: input.repositoryIds,
          ...(input.changeId && { changeId: input.changeId }),
        })
        if (!answer) return null
        limit(id, 'CreateWorkspace')
        // What the user settled on; the first message is the goal they left.
        const message = input.firstMessage.message ?? (answer.goal.trim() || input.goal.trim())
        if (message === '') throw new Error('There is nothing to tell the agents.')
        const firstMessage = {
          message,
          ...(input.firstMessage.model && { model: input.firstMessage.model }),
        }
        if (answer.changeId) {
          const added = []
          const failed = []
          for (const { repositoryId, baseBranch } of answer.repositories) {
            try {
              added.push(
                (
                  await app().addWorkspace(name, directory, {
                    changeId: answer.changeId,
                    repositoryId,
                    ...(baseBranch && { baseBranch }),
                    firstMessage,
                    files: input.files,
                  })
                ).workspace,
              )
            } catch (error) {
              failed.push({
                repositoryId,
                message: error instanceof Error ? error.message : String(error),
              })
            }
          }
          if (input.refs.length > 0) await app().link(name, answer.changeId, input.refs)
          const change = (await app().changes(name, true)).find((c) => c.id === answer.changeId)
          if (!change) throw new Error('That change is gone.')
          return { change, workspaces: added, failed }
        }
        return app().createChange(name, directory, {
          ...((answer.title ?? input.title) && { title: answer.title ?? input.title }),
          ...(answer.goal.trim() && { goal: answer.goal.trim() }),
          repositories: answer.repositories,
          refs: input.refs,
          firstMessage,
          files: input.files,
        })
      },
      'changes.setNotes': async ({ changeId, text }) => {
        needs('changes:update')
        await app().setNotes(name, changeId, text)
        return null
      },
      'changes.link': ({ changeId, refs }) => {
        needs('changes:update')
        return app().link(name, changeId, refs)
      },
      'sessions.create': (input) => {
        needs('sessions:create')
        if (input.message !== undefined) {
          needs('sessions:send')
          limit(id, 'SendSessionMessage')
        }
        limit(id, 'CreateSession')
        return app().createSession(name, input)
      },
      'sessions.send': async ({ sessionId, text, mode }) => {
        needs('sessions:send')
        limit(id, 'SendSessionMessage')
        await app().send(name, sessionId, text, mode)
        return null
      },
      'context.write': ({ workspaceId, path, contents }) => {
        needs('workspaceContext')
        return app().writeContext(name, directory, workspaceId, { path, contents })
      },
      'github.graphql': async ({ query, variables }) => {
        needs('github')
        const github = signedIn()
        const token = await github.token()
        if (!token) throw new Error(NOT_SIGNED_IN)
        let response: Response
        try {
          response = await (context.fetch ?? fetch)(`${github.api ?? GITHUB_API}/graphql`, {
            method: 'POST',
            headers: {
              Accept: 'application/vnd.github+json',
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
              'User-Agent': 'Batonstand',
            },
            body: JSON.stringify({ query, variables }),
            signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
          })
        } catch {
          throw new Error('Couldn’t reach GitHub. Check your connection.')
        }
        if (response.status === 401) {
          github.reportUnauthorized()
          throw new Error(
            'GitHub no longer accepts Batonstand’s sign-in. Sign in again under Settings → GitHub.',
          )
        }
        const text = await response.text()
        if (text.length > GITHUB_MOST_BYTES) throw new Error('GitHub’s answer is too long.')
        const body = (() => {
          try {
            return JSON.parse(text) as { data?: unknown; errors?: unknown; message?: unknown }
          } catch {
            return undefined
          }
        })()
        if (!response.ok || !body) {
          const said = typeof body?.message === 'string' ? `: ${body.message.slice(0, 300)}` : '.'
          throw new Error(`GitHub answered ${response.status}${said}`)
        }
        return { data: body.data ?? null, ...(body.errors ? { errors: body.errors } : {}) }
      },
      'github.user': async () => {
        needs('github')
        const github = signedIn()
        // Nothing may have asked GitHub yet, since the app started or since it went offline.
        const status =
          github.status().state === 'connected' ? github.status() : await github.check()
        const { state, login, source } = status
        return state === 'connected' && login ? { login, source } : null
      },
    }
    return (handlers[method as Method] as (input: unknown) => unknown)(params)
  }
}
