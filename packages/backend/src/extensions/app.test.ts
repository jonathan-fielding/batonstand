import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, symlinkSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import {
  type AgentRunner,
  awaitsExtensionPlan,
  EXTENSION_PLAN_SETTING,
  type ExtensionEvent,
  formatExtensionMention,
  messagePermission,
  pendingMessages,
  type RunnerListeners,
  type TurnRequest,
  toolPermission,
} from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createCommandHandlers } from '../handlers.ts'
import type { Secrets } from '../secrets.ts'
import { createSessionLog, type SessionLog } from '../sessions/log.ts'
import { createSessionService, type SessionService } from '../sessions/service.ts'
import { createSidebarUpdates, SIDEBAR_WRITES } from '../sidebar-updates.ts'
import type { MessagePortLike } from '../transport.ts'
import { createExtensionApp, type ExtensionApp } from './app.ts'
import { offIn, offInWorkspace } from './enabled.ts'
import { createAppEvents } from './events.ts'
import { runExtensionHost } from './host/runtime.ts'
import { createExtensionManager, type ExtensionManager, extensionId } from './manager.ts'
import { createExtensionStore } from './store.ts'

/**
 * What an extension may do to the app: a real extension in the real host,
 * against a real repository, the app's own commands and sessions, and a scripted agent.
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

/** Prompts the agents were given, and whether each was to be planned. */
const prompts: string[] = []
const planned: boolean[] = []

class AnsweringRunner implements AgentRunner {
  readonly agentType = 'claude' as const
  status: 'idle' | 'working' = 'idle'
  constructor(readonly listeners: RunnerListeners) {}
  send(turn: TurnRequest) {
    prompts.push(turn.prompt)
    planned.push(turn.planMode === true)
    this.status = 'working'
    this.listeners.onStatus('working')
    setTimeout(() => {
      this.status = 'idle'
      this.listeners.onStatus('idle', turn.turnId)
    }, 150)
  }
  steer() {
    return undefined
  }
  async interrupt() {}
  close() {}
}

/**
 * An extension that does as its page is asked: every part of its context, and a board and a
 * mention provider over a list it keeps.
 */
const EXTENSION = `
export function activate(ctx) {
  const heard = []
  let changed = () => {}
  const cards = [
    { id: 'AB-1', columnId: 'todo', title: 'Fix the thing', url: 'https://example.com/AB-1' },
  ]
  let grouping = 'none'
  ctx.boards.registerProvider('issues', {
    getColumns: () => [{ id: 'todo', title: 'To do' }, { id: 'done', title: 'Done', wipLimit: 3 }],
    getCards: async () =>
      Promise.all(cards.map(async (card) => ({
        ...card,
        linkedWorkspaceId: (await ctx.storage.kv.get(card.id)) ?? undefined,
        ...(grouping === 'kind' ? { laneId: 'bugs' } : {}),
      }))),
    getLanes: () =>
      grouping === 'kind'
        ? [{ id: 'bugs', title: 'Bugs', actions: [{ id: 'add', title: 'Add' }] }]
        : [],
    openSettings: async () => {
      await ctx.storage.kv.set('settings', 'opened')
    },
    runLaneAction: async (action, lane) => {
      await ctx.storage.kv.set('pressed', action + ' in ' + lane)
    },
    getOptions: () => [
      {
        id: 'group',
        title: 'Swimlanes',
        value: grouping,
        choices: [{ value: 'none', label: 'None' }, { value: 'kind', label: 'Kinds' }],
      },
    ],
    setOption: (id, value) => {
      if (id === 'group') grouping = value
    },
    moveCard: (id, columnId) => {
      cards.find((card) => card.id === id).columnId = columnId
      changed()
    },
    getCardDetails: (id) => {
      if (id === 'AB-404') return undefined
      if (id === 'AB-BAD') return { facts: [{ label: '', value: 'x' }] }
      return { facts: [{ label: 'Priority', value: 'High' }], body: '## About ' + id }
    },
    actions: [{ id: 'start', title: 'Start work', secret: 'not shown' }],
    runAction: async (action, id) => {
      const [repo] = await ctx.repositories.list()
      const answer = await ctx.ui.showDialog({
        title: 'Start ' + id,
        fields: [
          { id: 'message', label: 'Message', type: 'multiline', required: true },
          { id: 'size', label: 'Size', type: 'select', options: [{ value: 's', label: 'Small' }] },
          { id: 'owner', label: 'Owner', type: 'select', search: async (query) => [{ value: 'u-' + query, label: query }] },
        ],
      })
      if (!answer) return
      const made = await ctx.workspaces.create({
        repositoryId: repo.id,
        name: id.toLowerCase(),
        branch: 'work/' + id,
        firstSession: { message: answer.message, title: id },
        files: [{ path: 'ticket.md', contents: '# ' + id }],
      })
      await ctx.storage.kv.set(id, made.workspace.id)
    },
    onDidChange: (listener) => {
      changed = listener
      return { dispose() {} }
    },
  })
  ctx.mentions.registerProvider('issues', {
    search: (query) => cards.filter((c) => c.id.includes(query)).map((c) => ({ id: c.id, label: c.id, detail: c.title })),
    resolve: async (id) => {
      // A slow one, and one it doesn't have.
      if (id === 'AB-7') await new Promise((done) => setTimeout(done, 400))
      if (id === 'AB-404') return undefined
      return id === 'gone' ? undefined : { filename: id + '.md', contents: 'About ' + id }
    },
  })
  ctx.agentTools.register('find', async ({ q }, call) => q + ' in ' + call.workspaceId)
  ctx.agentTools.register('note', () => {
    throw new Error('No room.')
  })
  let refused
  try {
    for (const name of ['workspace.status', 'session.state']) {
      ctx.events.on(name, (event) => heard.push({ name, ...event }))
    }
    for (const name of [
      'change.created',
      'change.workspace.added',
      'change.workspace.removed',
      'change.status',
      'change.pullRequests',
      'change.archived',
    ]) {
      ctx.events.on(name, (event) => heard.push({ name, ...event }))
    }
  } catch (error) {
    refused = error.message
  }
  ctx.pages.register('probe', async ({ op, args = [] }) => {
    const ops = {
      repositories: () => ctx.repositories.list(),
      list: (filter) => ctx.workspaces.list(filter),
      get: (ids) => ctx.workspaces.get(ids),
      create: (input) => ctx.workspaces.create(input),
      setStatus: (id, status) => ctx.workspaces.setStatus(id, status),
      session: (input) => ctx.sessions.create(input),
      send: (id, text, options) => ctx.sessions.send(id, text, options),
      write: (id, path, text) => ctx.workspaceContext.writeFile(id, path, text),
      directory: () => ctx.workspaceContext.directory,
      open: (id) => ctx.ui.openWorkspace(id),
      heard: () => heard,
      refused: () => refused,
      pressed: () => ctx.storage.kv.get('pressed'),
      settings: () => ctx.storage.kv.get('settings'),
      ask: (request) => ctx.claude.ask(request),
      graphql: (query, variables) => ctx.github.graphql(query, variables),
      githubUser: () => ctx.github.user(),
      changes: (filter) => ctx.changes.list(filter),
      changeGet: (ids) => ctx.changes.get(ids),
      changeCreate: (input) => ctx.changes.create(input),
      changeAdd: (id, workspace) => ctx.changes.addWorkspace(id, workspace),
      changeStart: (ticket) => ctx.changes.start(ticket),
      changeNotes: (id, text) => ctx.changes.setNotes(id, text),
      changeLink: (id, refs) => ctx.changes.link(id, refs),
    }
    try {
      return { value: (await ops[op](...args)) ?? null }
    } catch (error) {
      return { error: error.message }
    }
  })
}
`

const dir = fixtureDir()
const sidebarUpdates = createSidebarUpdates(5)
let db: Database
let log: SessionLog
let sessions: SessionService
let manager: ExtensionManager
let repoId: string
let events: ReturnType<typeof createAppEvents>
const emitted: ExtensionEvent[] = []

const KEY = 'AB-\\d+'
let commands: ReturnType<typeof createCommandHandlers>

const TOOLS = [
  {
    name: 'find',
    description: 'Find one',
    inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
    readOnly: true,
  },
  { name: 'note', description: 'Leave a note' },
]

const ALL = [
  'changes:read',
  'changes:create',
  'changes:update',
  'events:change.created',
  'events:change.workspace.added',
  'events:change.workspace.removed',
  'events:change.status',
  'events:change.pullRequests',
  'events:change.archived',
  'workspaces:read',
  'workspaces:create',
  'workspaces:update',
  'sessions:create',
  'sessions:send',
  'events:workspace.status',
  'events:session.state',
  'workspaceContext',
  'claude',
  'github',
  messagePermission(KEY),
  toolPermission({ name: 'find', readOnly: true }),
  toolPermission({ name: 'note', readOnly: false }),
]

/**
 * The app's GitHub sign-in, as the tests set it, and what GitHub was sent. Like the app's, its
 * status says "signed out" until GitHub's been asked.
 */
const gitHub = { token: 'gho_app' as string | undefined, unauthorized: 0, checked: false }
const gitHubStatus = () =>
  gitHub.checked && gitHub.token
    ? { state: 'connected', source: 'app' as const, login: 'sam' }
    : { state: 'signed_out', source: 'app' as const }
const toGitHub: { url: string; authorization: string | null; body: unknown }[] = []
const gitHubFetch = (async (url: string, init: RequestInit) => {
  const headers = new Headers(init.headers)
  toGitHub.push({
    url,
    authorization: headers.get('authorization'),
    body: JSON.parse(String(init.body)),
  })
  if (headers.get('authorization') !== 'Bearer gho_app') {
    return new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 })
  }
  return Response.json({
    data: { viewer: { login: 'sam' } },
    errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }],
  })
}) as typeof fetch

const probe =
  (name: string) =>
  (op: string, ...args: unknown[]) =>
    // biome-ignore lint/suspicious/noExplicitAny: each operation answers its own shape
    manager.pageRequest(name, 'probe', { op, args }) as Promise<{ value?: any; error?: string }>

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
    onWrite: (op) => SIDEBAR_WRITES.has(op) && sidebarUpdates.notify(),
  })
  const paths = {
    workspacesDir: dir.path('workspaces'),
    logsDir: dir.path('logs'),
    archiveDir: dir.path('archive'),
    draftsDir: dir.path('drafts'),
  }
  const shellEnv = async () => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir.root })
  repoId = (await db.write('addRepo', await inspectRepository(initRepo(dir.path('widgets'))))).repo
    .id
  log = createSessionLog(db)
  sessions = createSessionService({
    db,
    log,
    createRunner: async (_, listeners) => new AnsweringRunner(listeners),
    changeFolder: (id) => dir.path('changes', id),
    extensionMention: (workspaceId, mention, typed) =>
      manager.resolveMention(workspaceId, mention, typed),
    typedMentions: (workspaceId, message) => manager.typedMentions(workspaceId, message),
  })
  const secrets: Secrets = {
    get: async () => undefined,
    set: async () => {},
    delete: async () => {},
    status: async () => 'unset',
  }
  commands = createCommandHandlers({
    db,
    secrets,
    paths,
    sessions,
    sidebarUpdates,
    shellEnv,
    changeFolder: (id) => dir.path('changes', id),
  })
  let app: ExtensionApp | undefined

  const folder = dir.path('package')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'host.mjs'), EXTENSION)
  await writeFile(
    join(folder, 'package.json'),
    JSON.stringify({
      name: 'tracker',
      batonstand: {
        kind: 'extension',
        main: './host.mjs',
        ui: './ui',
        permissions: { workspaceContext: true, agentTools: true },
        contributes: {
          agentTools: TOOLS,
          pages: [
            { id: 'probe', title: 'Probe' },
            { id: 'issues', title: 'Issues' },
          ],
          boards: [{ id: 'issues', provider: 'issues' }],
          mentions: [{ trigger: '#', provider: 'issues', pattern: KEY }],
        },
      },
    }),
  )
  manager = createExtensionManager({
    installed: async () => [
      { name: 'tracker', version: '1.0.0', folder, permissionsGranted: ALL },
      // The same code, allowed nothing, or only to begin things.
      { name: 'nobody', version: '1.0.0', folder, permissionsGranted: [] },
      {
        name: 'starter',
        version: '1.0.0',
        folder,
        permissionsGranted: ['workspaces:create', 'sessions:create'],
      },
      // What an extension that only starts changes has.
      {
        name: 'changer',
        version: '1.0.0',
        folder,
        permissionsGranted: ['changes:create', 'workspaceContext'],
      },
    ],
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
    generate: async ({ prompt, systemPrompt, model }) => `${model}: ${systemPrompt} ${prompt}`,
    fetch: gitHubFetch,
    github: {
      token: async () => gitHub.token,
      status: gitHubStatus,
      check: async () => {
        gitHub.checked = true
        return gitHubStatus()
      },
      reportUnauthorized: () => {
        gitHub.unauthorized += 1
      },
      api: 'https://api.github.test',
    },
    app: () => app,
    offIn: (name, id) => offIn(db, name, id),
    offInWorkspace: (name, id) => offInWorkspace(db, name, id),
    onLoaded: async () => events.refresh(),
    store: createExtensionStore(dir.path('data')),
    secrets,
  })
  app = createExtensionApp({ db, commands, sessions, paths, shellEnv })
  events = createAppEvents({
    db,
    sidebarUpdates,
    workspaces: async () => (await commands['workspaces.list']({})).workspaces,
    changes: async () => (await commands['changes.list']({})).changes,
    wanted: () => manager.wantsEvents(),
    emit: (name, event, members) => manager.deliver(name, event, undefined, members),
  })
  manager.watch((event) => emitted.push(event))
  await manager.reconcile()
})

afterAll(async () => {
  events.close()
  await manager.close()
  await sessions.closeAll()
  await db.close()
  vi.restoreAllMocks()
  dir.cleanup()
})

const asked = () =>
  vi.waitFor(
    () => {
      const dialog = manager.openDialogs()[0]
      if (dialog?.type !== 'dialog') throw new Error('No question yet')
      return dialog
    },
    { timeout: 15_000 },
  )

describe('asking Claude', () => {
  const request = { prompt: 'Hello', instructions: 'Greet.' }

  it('answers an extension that was allowed to, and no other', async () => {
    expect((await probe('tracker')('ask', request)).value).toBe('sonnet: Greet. Hello')
    expect((await probe('nobody')('ask', request)).error).toMatch(/claude permission/)
  })
})

describe('asking GitHub', () => {
  const query = 'query Me { viewer { login } }'

  it('signs in as the app does, for an extension that was allowed to, and no other', async () => {
    // Nothing's asked GitHub yet: asking who's signed in does.
    expect(gitHub.checked).toBe(false)
    expect((await probe('tracker')('githubUser')).value).toEqual({ login: 'sam', source: 'app' })
    expect((await probe('tracker')('graphql', query, { a: 1 })).value).toEqual({
      data: { viewer: { login: 'sam' } },
      errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }],
    })
    expect(toGitHub.at(-1)).toEqual({
      url: 'https://api.github.test/graphql',
      authorization: 'Bearer gho_app',
      body: { query, variables: { a: 1 } },
    })
    const sent = toGitHub.length
    expect((await probe('nobody')('graphql', query)).error).toMatch(/github permission/)
    expect((await probe('nobody')('githubUser')).error).toMatch(/github permission/)
    expect(toGitHub).toHaveLength(sent)
  })

  it('says when the app isn’t signed in, or GitHub refuses its sign-in', async () => {
    gitHub.token = 'expired'
    expect((await probe('tracker')('graphql', query)).error).toMatch(/Sign in again/)
    expect(gitHub.unauthorized).toBe(1)
    gitHub.token = undefined
    expect((await probe('tracker')('githubUser')).value).toBeNull()
    expect((await probe('tracker')('graphql', query)).error).toMatch(/isn’t signed in to GitHub/)
    gitHub.token = 'gho_app'
  })
})

describe('an extension’s board', () => {
  it('is what its provider gives, with only what the app shows of its actions', async () => {
    expect(await manager.board('tracker', 'issues')).toEqual({
      columns: [
        { id: 'todo', title: 'To do' },
        { id: 'done', title: 'Done', wipLimit: 3 },
      ],
      cards: [
        {
          id: 'AB-1',
          columnId: 'todo',
          title: 'Fix the thing',
          url: 'https://example.com/AB-1',
        },
      ],
      lanes: [],
      options: [
        {
          id: 'group',
          title: 'Swimlanes',
          value: 'none',
          choices: [
            { value: 'none', label: 'None' },
            { value: 'kind', label: 'Kinds' },
          ],
        },
      ],
      actions: [{ id: 'start', title: 'Start work' }],
      movable: true,
      detailed: true,
      configurable: true,
    })
    await expect(manager.board('tracker', 'probe')).rejects.toThrow(/no board/)
  })

  it('makes a choice above the board, which puts its cards in swimlanes', async () => {
    await manager.setBoardOption('tracker', 'issues', 'group', 'kind')
    const board = await manager.board('tracker', 'issues')
    expect(board.lanes).toEqual([
      { id: 'bugs', title: 'Bugs', actions: [{ id: 'add', title: 'Add' }] },
    ])
    await manager.laneAction('tracker', 'issues', 'bugs', 'add')
    expect((await probe('tracker')('pressed')).value).toBe('add in bugs')
    expect(board.cards[0]?.laneId).toBe('bugs')
    expect(board.options[0]?.value).toBe('kind')
    await manager.setBoardOption('tracker', 'issues', 'group', 'none')
  })

  it('opens a board’s settings when asked', async () => {
    await manager.openBoardSettings('tracker', 'issues')
    expect((await probe('tracker')('settings')).value).toBe('opened')
  })

  it('reads what a card holds, and refuses what isn’t fit to show', async () => {
    expect(await manager.cardDetails('tracker', 'issues', 'AB-1')).toEqual({
      facts: [{ label: 'Priority', value: 'High' }],
      body: '## About AB-1',
    })
    expect(await manager.cardDetails('tracker', 'issues', 'AB-404')).toBeNull()
    await expect(manager.cardDetails('tracker', 'issues', 'AB-BAD')).rejects.toThrow(
      /card can’t be shown/,
    )
  })

  it('moves a card through the provider, and hears that it changed', async () => {
    await manager.moveCard('tracker', 'issues', 'AB-1', 'done')
    expect((await manager.board('tracker', 'issues')).cards[0]?.columnId).toBe('done')
    await expect
      .poll(() => emitted)
      .toContainEqual({ type: 'boardChanged', name: 'tracker', provider: 'issues' })
  })

  it('starts a workspace from a card, asking the user first', async () => {
    const done = manager.cardAction('tracker', 'issues', 'AB-1', 'start')
    const dialog = await asked()
    expect(dialog).toMatchObject({ name: 'tracker', dialog: { title: 'Start AB-1' } })
    expect(() => manager.answerDialog(dialog.id, { message: ' ' })).toThrow(/Message is needed/)
    expect(() => manager.answerDialog(dialog.id, { message: 'x', size: 'xl' })).toThrow(
      /isn’t one of its choices/,
    )
    // A search's findings may be chosen; nothing else outside the choices may.
    expect(() =>
      manager.answerDialog(dialog.id, { message: 'x', size: 's', owner: 'u-al' }),
    ).toThrow(/isn’t one of its choices/)
    expect(await manager.searchDialog(dialog.id, 'owner', 'al')).toEqual([
      { value: 'u-al', label: 'al' },
    ])
    await expect(manager.searchDialog(dialog.id, 'size', 'al')).rejects.toThrow(/can’t be searched/)
    manager.answerDialog(dialog.id, {
      message: 'Please fix it',
      size: 's',
      owner: 'u-al',
      extra: 'dropped',
    })
    await done
    expect(emitted).toContainEqual({ type: 'dialogClosed', id: dialog.id })
    expect(() => manager.answerDialog(dialog.id, null)).toThrow(/no longer stands/)

    const linked = (await manager.board('tracker', 'issues')).cards[0]?.linkedWorkspaceId ?? ''
    const workspace = db.reads.getWorkspace(linked)
    expect(workspace).toMatchObject({ name: 'ab-1', branch: 'work/AB-1' })
    const [session] = db.reads.listSessions(linked)
    expect(session?.title).toBe('AB-1')
    // Sent once the workspace is set up, as the extension's.
    await expect
      .poll(() =>
        log.read(session?.id ?? '').find((e) => e.type === 'userMessage' && e.state === 'sent'),
      )
      .toMatchObject({ message: 'Please fix it', senderExtension: 'tracker' })
    const file = `.context/ext/tracker-${extensionId('tracker').slice(0, 6)}/ticket.md`
    expect(readFileSync(join(workspace?.directoryPath ?? '', file), 'utf8')).toBe('# AB-1')
    expect(runGit(workspace?.directoryPath ?? '', 'status', '--porcelain')).toBe('')
  })

  it('drops the question of an extension that stops', async () => {
    const done = manager.cardAction('tracker', 'issues', 'AB-1', 'start')
    done.catch(() => {})
    const { id } = await asked()
    await manager.restart('tracker')
    expect(manager.openDialogs()).toEqual([])
    expect(emitted).toContainEqual({ type: 'dialogClosed', id })
    await expect(done).rejects.toThrow()
  })

  it('does nothing when the question is cancelled', async () => {
    const before = db.reads.listWorkspaces().length
    const done = manager.cardAction('tracker', 'issues', 'AB-1', 'start')
    manager.answerDialog((await asked()).id, null)
    await done
    expect(db.reads.listWorkspaces()).toHaveLength(before)
  })
})

describe('what an extension may do to changes', () => {
  const run = (op: string, ...args: unknown[]) => probe('tracker')(op, ...args)
  const first = { message: 'Start on it.' }

  it('refuses each request it didn’t ask permission for', async () => {
    const nobody = probe('nobody')
    for (const [permission, op, ...args] of [
      ['changes:read', 'changes'],
      ['changes:read', 'changeGet', ['x']],
      [
        'changes:create',
        'changeCreate',
        { repositories: [{ repositoryId: repoId }], firstMessage: first },
      ],
      ['changes:create', 'changeAdd', 'x', { repositoryId: repoId, firstMessage: first }],
      ['changes:update', 'changeNotes', 'x', 'notes'],
      [
        'changes:update',
        'changeLink',
        'x',
        [{ kind: 'jira', key: 'A-1', url: 'https://example.com/A-1' }],
      ],
    ] as const) {
      expect((await nobody(op, ...args)).error, op).toContain(`the ${permission} permission`)
    }
    // Starting workspaces isn't starting changes.
    const starter = probe('starter')
    expect(
      (
        await starter('changeCreate', {
          repositories: [{ repositoryId: repoId }],
          firstMessage: first,
        })
      ).error,
    ).toContain('changes:create permission')
  })

  it('makes a change, adds to it, writes its notes and tickets, and hears of each', async () => {
    const made = (
      await run('changeCreate', {
        title: 'Add billing',
        goal: 'Teams pay',
        repositories: [{ repositoryId: repoId }],
        refs: [{ kind: 'jira', key: 'PAY-1', url: 'https://example.com/PAY-1', title: 'Pay' }],
        firstMessage: first,
        files: [{ path: 'ticket.md', contents: '# PAY-1' }],
      })
    ).value
    expect(made.change).toMatchObject({
      title: 'Add billing',
      goal: 'Teams pay',
      archived: false,
      refs: [{ kind: 'jira', key: 'PAY-1' }],
    })
    expect(made.workspaces).toHaveLength(1)
    expect(made.workspaces[0].changeId).toBe(made.change.id)
    // Its agent gets the message once the workspace is set up, and the files are there.
    await expect
      .poll(() => prompts.some((p) => p.includes('Start on it.')), { timeout: 15_000 })
      .toBe(true)
    expect(
      existsSync(join(made.workspaces[0].path, (await run('directory')).value, 'ticket.md')),
    ).toBe(true)

    expect((await run('changes')).value.map((c: { id: string }) => c.id)).toContain(made.change.id)
    expect((await run('changeGet', [made.change.id, 'nothing'])).value).toHaveLength(1)

    const added = (
      await run('changeAdd', made.change.id, {
        repositoryId: repoId,
        firstMessage: { message: 'And the second part.' },
      })
    ).value
    expect(added.workspace.changeId).toBe(made.change.id)
    await expect
      .poll(() => prompts.some((p) => p.includes('And the second part.')), { timeout: 15_000 })
      .toBe(true)

    await run('changeNotes', made.change.id, 'The invoice API is v2.')
    expect((await commands['changes.notes']({ id: made.change.id })).text).toBe(
      'The invoice API is v2.',
    )
    const linked = (
      await run('changeLink', made.change.id, [
        { kind: 'jira', key: 'PAY-1', url: 'https://example.com/PAY-1' },
        { kind: 'jira', key: 'PAY-2', url: 'https://example.com/PAY-2' },
      ])
    ).value
    expect(linked.refs.map((r: { key: string }) => r.key).sort()).toEqual(['PAY-1', 'PAY-2'])
    expect(linked.workspaceIds).toHaveLength(2)

    await expect
      .poll(async () =>
        ((await run('heard')).value as { name: string; changeId?: string }[])
          .filter((e) => e.name.startsWith('change.') && e.changeId === made.change.id)
          .map((e) => e.name),
      )
      .toEqual(expect.arrayContaining(['change.created', 'change.workspace.added']))
  })

  it('makes a workspace as before, in a change of its own, or joins one', async () => {
    const [change] = (await run('changes')).value
    const alone = (await run('create', { repositoryId: repoId, firstSession: first })).value
    expect(alone.workspace.changeId).not.toBe(change.id)
    const joined = (
      await run('create', { repositoryId: repoId, changeId: change.id, firstSession: first })
    ).value
    expect(joined.workspace.changeId).toBe(change.id)
    expect(
      (await run('create', { repositoryId: repoId, changeId: 'nothing', firstSession: first }))
        .error,
    ).toMatch(/no change/)
  })

  it('starts a change from a ticket through the app’s dialog, or nothing if cancelled', async () => {
    const startAsked = async () => {
      await expect
        .poll(() => emitted.filter((e) => e.type === 'startChange').length)
        .toBeGreaterThan(0)
      return emitted.filter((e) => e.type === 'startChange').at(-1) as Extract<
        ExtensionEvent,
        { type: 'startChange' }
      >
    }
    const before = emitted.filter((e) => e.type === 'startChange').length
    const cancelled = run('changeStart', {
      title: 'PAY-9',
      goal: 'Teams pay',
      repositoryIds: [repoId],
    })
    await expect.poll(() => emitted.filter((e) => e.type === 'startChange').length).toBe(before + 1)
    const first1 = await startAsked()
    expect(first1.request).toMatchObject({
      title: 'PAY-9',
      goal: 'Teams pay',
      repositoryIds: [repoId],
    })
    manager.answerStart(first1.id, null)
    expect((await cancelled).value).toBeNull()
    expect(emitted).toContainEqual({ type: 'startChangeClosed', id: first1.id })

    const started = run('changeStart', {
      title: 'PAY-9',
      goal: 'Teams pay',
      refs: [{ kind: 'jira', key: 'PAY-9', url: 'https://example.com/PAY-9' }],
      files: [{ path: 'ticket.md', contents: '# PAY-9' }],
    })
    await expect.poll(() => emitted.filter((e) => e.type === 'startChange').length).toBe(before + 2)
    const second = await startAsked()
    manager.answerStart(second.id, {
      goal: 'Teams pay, edited',
      repositories: [{ repositoryId: repoId }],
    })
    const made = (await started).value
    expect(made.change).toMatchObject({ title: 'PAY-9', goal: 'Teams pay, edited' })
    expect(made.change.refs.map((r: { key: string }) => r.key)).toEqual(['PAY-9'])
    await expect
      .poll(() => prompts.some((p) => p.includes('Teams pay, edited')), { timeout: 15_000 })
      .toBe(true)
    expect(
      existsSync(join(made.workspaces[0].path, (await run('directory')).value, 'ticket.md')),
    ).toBe(true)
  })

  it('refuses a change that isn’t there, and a ticket that isn’t a web address', async () => {
    expect((await run('changeNotes', 'nothing', 'x')).error).toMatch(/no change/)
    expect(
      (await run('changeLink', 'x', [{ kind: 'jira', key: 'A', url: 'javascript:alert(1)' }]))
        .error,
    ).toMatch(/http or https/)
  })
})

describe('what an extension may do to the app', () => {
  const run = (op: string, ...args: unknown[]) => probe('tracker')(op, ...args)
  const workspaceId = () => db.reads.listWorkspaces()[0]?.id ?? ''

  it('refuses each request it didn’t ask permission for', async () => {
    const nobody = probe('nobody')
    const id = workspaceId()
    const first = { message: 'Go' }
    for (const [permission, op, ...args] of [
      ['workspaces:read', 'repositories'],
      ['workspaces:read', 'list'],
      ['workspaces:read', 'get', [id]],
      ['workspaces:create', 'create', { repositoryId: repoId, firstSession: first }],
      ['workspaces:update', 'setStatus', id, 'done'],
      ['sessions:create', 'session', { workspaceId: id }],
      ['sessions:send', 'send', 'x', 'y'],
      ['workspaceContext', 'write', id, 'a', 'b'],
    ] as const) {
      expect((await nobody(op, ...args)).error, op).toContain(`the ${permission} permission`)
    }
    expect((await nobody('refused')).value).toMatch(/events:workspace\.status permission/)
    expect((await nobody('heard')).value).toEqual([])
  })

  it('asks for what else a request would do', async () => {
    const starter = probe('starter')
    const withFiles = {
      repositoryId: repoId,
      firstSession: { message: 'Go' },
      files: [{ path: 'a', contents: 'b' }],
    }
    expect((await starter('create', withFiles)).error).toMatch(/workspaceContext permission/)
    expect((await starter('session', { workspaceId: workspaceId(), message: 'Go' })).error).toMatch(
      /sessions:send permission/,
    )
    // Creating needs the repositories' names.
    expect((await starter('repositories')).value).toHaveLength(1)
    expect((await starter('list')).error).toMatch(/workspaces:read permission/)
  })

  it('lists repositories for an extension that only starts changes', async () => {
    const changer = probe('changer')
    expect((await changer('repositories')).value).toHaveLength(1)
    expect((await changer('list')).error).toMatch(/workspaces:read permission/)
  })

  it('reads repositories and workspaces', async () => {
    expect((await run('repositories')).value).toMatchObject([
      { id: repoId, name: 'widgets', kind: 'repository', defaultBranch: 'main' },
    ])
    const [first] = (await run('list')).value
    expect(first).toMatchObject({ id: workspaceId(), name: 'ab-1', branch: 'work/AB-1' })
    expect((await run('list', { statuses: ['done'] })).value).toEqual([])
    expect((await run('get', [workspaceId(), 'nothing'])).value).toHaveLength(1)
  })

  it('moves a workspace’s status, and hears of it', async () => {
    await run('setStatus', workspaceId(), 'in-review')
    expect(db.reads.getWorkspace(workspaceId())?.manualStatus).toBe('in-review')
    await expect
      .poll(async () => (await run('heard')).value)
      .toContainEqual(
        expect.objectContaining({
          name: 'workspace.status',
          workspaceId: workspaceId(),
          status: 'in-review',
        }),
      )
  })

  it('starts chats and sends to them, in its own name', async () => {
    const { sessionId } = (
      await run('session', { workspaceId: workspaceId(), message: 'Review it' })
    ).value
    await expect
      .poll(async () => (await run('heard')).value)
      .toContainEqual(expect.objectContaining({ name: 'session.state', sessionId, state: 'idle' }))
    await run('send', sessionId, 'And again')
    await expect
      .poll(() => log.read(sessionId).filter((e) => e.type === 'userMessage' && e.state === 'sent'))
      .toMatchObject([
        { message: 'Review it', senderExtension: 'tracker' },
        { message: 'And again', senderExtension: 'tracker' },
      ])
    expect((await run('send', 'nowhere', 'x')).error).toMatch(/no chat/)
  })

  it('has the agent plan for each of its messages, in a turn of its own', async () => {
    const { sessionId } = (await run('session', { workspaceId: workspaceId() })).value
    // Asked to steer it into a turn under way, which may not be planning: it waits instead.
    await sessions.send(sessionId, { message: 'Mine' })
    await run('send', sessionId, 'Theirs', { mode: 'steer' })
    await expect
      .poll(() => log.read(sessionId).filter((e) => e.type === 'userMessage' && e.state === 'sent'))
      .toMatchObject([{ message: 'Mine' }, { message: 'Theirs', planMode: true }])
    expect(awaitsExtensionPlan(log.read(sessionId))).toBe(true)
    // A message is stored as sent a moment before the agent is given it.
    await expect.poll(() => prompts.at(-1)).toBe('Theirs')
    expect(planned.slice(-2)).toEqual([false, true])
    // Not once the user turns that off.
    await db.write('setSetting', { key: EXTENSION_PLAN_SETTING, value: false })
    await expect.poll(() => db.reads.getSession(sessionId)?.status).toBe('idle')
    await run('send', sessionId, 'Go on')
    await expect.poll(() => prompts.at(-1)).toBe('Go on')
    expect(planned.at(-1)).toBe(false)
    expect(awaitsExtensionPlan(log.read(sessionId))).toBe(false)
    await db.write('setSetting', { key: EXTENSION_PLAN_SETTING, value: true })
  })

  it('opens a workspace that exists', async () => {
    await run('open', workspaceId())
    expect(emitted).toContainEqual({
      type: 'openWorkspace',
      name: 'tracker',
      workspaceId: workspaceId(),
    })
    expect((await run('open', randomUUID())).error).toMatch(/no workspace/)
  })

  it('numbers a name that’s taken, and refuses a branch git wouldn’t take', async () => {
    const input = { repositoryId: repoId, firstSession: { message: 'Go' } }
    expect((await run('create', { ...input, branch: 'a..b' })).error).toMatch(/isn’t a branch/)
    expect((await run('create', { ...input, baseBranch: 'main:x' })).error).toMatch(
      /isn’t a branch/,
    )
    expect((await run('create', { ...input, name: '../up' })).error).toMatch(/letters, digits/)
    const made = (await run('create', { ...input, name: 'ab-1' })).value.workspace
    expect(made.name).toBe('ab-1-2')
    await expect.poll(() => db.reads.getWorkspace(made.id)?.state).toBe('ready')
  })

  it('writes only inside its folder of the workspace', async () => {
    const folder = db.reads.getWorkspace(workspaceId())?.directoryPath ?? ''
    const directory = (await run('directory')).value
    const written = await run('write', workspaceId(), 'notes/one.md', 'one')
    expect(written.value).toBe(`${directory}/notes/one.md`)
    expect(await readFile(join(folder, written.value), 'utf8')).toBe('one')
    for (const path of ['../x', '/etc/x', 'a/../../x', 'a\\\\b', 'a//b', '.']) {
      expect((await run('write', workspaceId(), path, 'x')).error, path).toMatch(/path inside/)
    }
    // A link an agent left behind leads nowhere: a folder's is refused, a file's replaced.
    const outside = dir.path('outside')
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'kept'), 'kept')
    symlinkSync(outside, join(folder, directory, 'away'))
    expect((await run('write', workspaceId(), 'away/new', 'x')).error).toMatch(/in the way/)
    expect(existsSync(join(outside, 'new'))).toBe(false)
    symlinkSync(join(outside, 'kept'), join(folder, directory, 'link'))
    await run('write', workspaceId(), 'link', 'mine')
    expect(readFileSync(join(outside, 'kept'), 'utf8')).toBe('kept')
    expect(readFileSync(join(folder, directory, 'link'), 'utf8')).toBe('mine')
  })

  it('limits how often it creates', async () => {
    const input = { repositoryId: 'nowhere', firstSession: { message: 'Go' } }
    let refused: string | undefined
    for (let i = 0; i < 40 && !refused?.includes('Too many'); i++) {
      refused = (await run('create', input)).error
    }
    expect(refused).toMatch(/Too many/)
  })
})

describe('an extension’s mentions', () => {
  it('are found by what’s typed after #', async () => {
    expect((await manager.searchMentions('AB')).results).toContainEqual({
      id: 'AB-1',
      label: 'AB-1',
      detail: 'Fix the thing',
      name: 'tracker',
      extension: extensionId('tracker'),
      provider: 'issues',
    })
  })

  it('become a file the agent is told to read', async () => {
    const workspace = db.reads.listWorkspaces()[0]
    const { id } = await sessions.create(workspace?.id ?? '')
    const mention = { extension: extensionId('tracker'), provider: 'issues', item: 'AB-1' }
    const message = `Look at ${formatExtensionMention(mention, 'AB-1')}`
    await sessions.send(id, { message })
    const file = `.context/ext/tracker-${extensionId('tracker').slice(0, 6)}/AB-1.md`
    expect(prompts.at(-1)).toContain(`Look at [AB-1](${file})`)
    expect(prompts.at(-1)).toContain(`- ${file} (10 B)`)
    expect(readFileSync(join(workspace?.directoryPath ?? '', file), 'utf8')).toBe('About AB-1')
    // The chat keeps what was typed.
    expect(pendingMessages(log.read(id))).toEqual([])
    expect(log.read(id).find((e) => e.type === 'userMessage')).toMatchObject({ message })
  })

  it('are what a message names in words its pattern matches', async () => {
    const workspace = db.reads.listWorkspaces()[0]
    const { id } = await sessions.create(workspace?.id ?? '')
    await sessions.send(id, { message: 'Is AB-2 like #AB-3, UTF-8 or AB-404?' })
    const folder = `.context/ext/tracker-${extensionId('tracker').slice(0, 6)}`
    const prompt = prompts.at(-1) ?? ''
    // The words stay; the files are listed for the agent to read.
    expect(prompt).toContain('Is AB-2 like #AB-3, UTF-8 or AB-404?')
    expect(prompt).toContain(`- ${folder}/AB-2.md (10 B)\n- ${folder}/AB-3.md (10 B)`)
    expect(prompt).not.toContain('AB-404.md')
    expect(prompt).not.toContain('couldn’t be fetched')
  })

  it('are fetched for a message steered into a turn', async () => {
    const { id } = await sessions.create(db.reads.listWorkspaces()[0]?.id ?? '')
    await sessions.send(id, { message: 'Start' })
    // The scripted agent takes nothing mid-turn, so it waits, and is fetched when sent.
    await sessions.send(id, { message: 'And AB-5', mode: 'steer' })
    await expect.poll(() => prompts.at(-1)).toContain('AB-5.md')
  })

  it('don’t let a second message overtake one still being fetched', async () => {
    const { id } = await sessions.create(db.reads.listWorkspaces()[0]?.id ?? '')
    const [first, second] = await Promise.all([
      sessions.send(id, { message: 'Slow AB-7' }),
      sessions.send(id, { message: 'Quick' }),
    ])
    expect([first.state, second.state]).toEqual(['sent', 'queued'])
    await expect.poll(() => prompts.at(-1)).toBe('Quick')
  })

  it('fetch nothing when an extension wrote them', async () => {
    const [workspace] = db.reads.listWorkspaces()
    const { id } = await sessions.create(workspace?.id ?? '')
    const mention = { extension: extensionId('tracker'), provider: 'issues', item: 'AB-9' }
    await probe('tracker')('send', id, `${formatExtensionMention(mention, 'AB-9')} AB-8`)
    expect(prompts.at(-1)?.split('\n').at(-1)).toBe('AB-9 AB-8')
    const file = `.context/ext/tracker-${extensionId('tracker').slice(0, 6)}/AB-9.md`
    expect(existsSync(join(workspace?.directoryPath ?? '', file))).toBe(false)
    expect(existsSync(join(workspace?.directoryPath ?? '', file.replace('9', '8')))).toBe(false)
  })

  it('say so when they can’t be fetched', async () => {
    const { id } = await sessions.create(db.reads.listWorkspaces()[0]?.id ?? '')
    const mention = { extension: extensionId('tracker'), provider: 'issues', item: 'gone' }
    await sessions.send(id, { message: formatExtensionMention(mention, 'gone') })
    expect(prompts.at(-1)).toContain('gone (its details couldn’t be fetched)')
  })
})

describe('an extension’s agent tools', () => {
  const caller = () => ({ workspaceId: db.reads.listWorkspaces()[0]?.id ?? '', sessionId: 's' })
  const tool = async (name: string) => {
    const [offered] = await manager.agentTools(repoId)
    const found = offered?.tools.find((one) => one.name === name)
    if (!found) throw new Error(`No tool ${name}`)
    return found
  }

  it('are offered by those allowed to give them', async () => {
    expect(await manager.agentTools(repoId)).toMatchObject([
      {
        server: `ext_tracker_${extensionId('tracker').slice(0, 6)}`,
        extension: 'tracker',
        tools: [
          { name: 'find', description: 'Find one', readOnly: true },
          { name: 'note', readOnly: false, inputSchema: { type: 'object', properties: {} } },
        ],
      },
    ])
  })

  it('are answered by the extension, told which chat asks', async () => {
    const asking = caller()
    expect(await (await tool('find')).run({ q: 'AB-1' }, asking)).toBe(
      `AB-1 in ${asking.workspaceId}`,
    )
    await expect((await tool('note')).run({}, asking)).rejects.toThrow('No room.')
  })
})

describe('an extension turned off in a repository', () => {
  const run = (op: string, ...args: unknown[]) => probe('tracker')(op, ...args)
  const turn = (excludedExtensions: string[]) =>
    db.write('updateRepo', { id: repoId, excludedExtensions })

  it('sees nothing of it and changes nothing in it', async () => {
    const workspace = db.reads.listWorkspaces()[0]?.id ?? ''
    const { sessionId } = (await run('session', { workspaceId: workspace })).value
    const [offered] = await manager.agentTools(repoId)
    const mention = { extension: extensionId('tracker'), provider: 'issues', item: 'AB-1' }
    await turn(['tracker'])

    expect((await run('repositories')).value).toEqual([])
    expect((await run('list', { includeArchived: true })).value).toEqual([])
    expect((await run('get', [workspace])).value).toEqual([])
    const input = { repositoryId: repoId, firstSession: { message: 'Go' } }
    for (const [op, ...args] of [
      ['create', input],
      ['setStatus', workspace, 'done'],
      ['session', { workspaceId: workspace }],
      ['send', sessionId, 'Hello'],
      ['write', workspace, 'a', 'b'],
      ['open', workspace],
    ] as const) {
      // `create` may have used up its allowance in the tests above.
      expect((await run(op, ...args)).error, op).toMatch(/turned off in that|Too many/)
    }

    // The others run the same code, and are still on.
    const found = (await manager.searchMentions('AB', repoId)).results.map((one) => one.name)
    expect(new Set(found)).toEqual(new Set(['nobody', 'starter', 'changer']))
    expect(await manager.typedMentions(workspace, 'AB-1')).toEqual([])
    await expect(manager.resolveMention(workspace, mention)).rejects.toThrow(/turned off/)
    expect(await manager.agentTools(repoId)).toEqual([])
    // Nor does a chat that was given its tools before.
    await expect(offered?.tools[0]?.run({ q: 'x' }, caller())).rejects.toThrow(/turned off/)

    const before = (await run('heard')).value.length
    await commands['workspaces.setStatus']({ id: workspace, status: 'backlog' })
    await events.refresh()
    await commands['workspaces.setStatus']({ id: workspace, status: 'done' })
    await events.refresh()
    expect((await run('heard')).value).toHaveLength(before)

    // Others are as they were, and it is again once switched back.
    await turn([])
    expect((await run('repositories')).value).toHaveLength(1)
    expect(await manager.typedMentions(workspace, 'AB-1')).toHaveLength(1)
    expect(await manager.agentTools(repoId)).toHaveLength(1)
  })

  const caller = () => ({ workspaceId: db.reads.listWorkspaces()[0]?.id ?? '', sessionId: 's' })
})

describe('a change an extension makes in several repositories', () => {
  const run = (op: string, ...args: unknown[]) => probe('changer')(op, ...args)

  it('gives the coordinator what it asks of a change in several repositories', async () => {
    const other = (
      await db.write('addRepo', await inspectRepository(initRepo(dir.path('gadgets'))))
    ).repo.id
    const answer = await run('changeCreate', {
      title: 'Across both',
      repositories: [{ repositoryId: repoId }, { repositoryId: other }],
      firstMessage: { message: 'Start on both.' },
      files: [{ path: 'both.md', contents: '# Both' }],
    })
    expect(answer.error).toBeUndefined()
    const made = answer.value
    expect(made.workspaces).toHaveLength(2)
    const directory = (await run('directory')).value
    const said = (sessionId: string) =>
      log
        .read(sessionId)
        .flatMap((e) => (e.type === 'userMessage' && e.state === 'sent' ? [e.message] : []))
    await expect
      .poll(() => {
        const coordinator = db.reads.getChange(made.change.id)?.coordinatorSessionId
        return coordinator ? said(coordinator) : []
      })
      .toEqual([
        `Start on both.\n\nFiles given with it, in each workspace at the same path:\n- ${directory}/both.md`,
      ])
    // Each workspace has its files and a chat that waits for the coordinator.
    for (const workspace of made.workspaces) {
      expect(existsSync(join(workspace.path, directory, 'both.md'))).toBe(true)
      const chats = sessions.list(workspace.id)
      expect(chats).toHaveLength(1)
      expect(said(chats[0]?.id ?? '')).toEqual([])
    }
  })
})
